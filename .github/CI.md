# CI: first-phase validation

`.github/workflows/ci.yml` runs for every pull request, pushes to `main`, and
manual dispatches. There are no path filters and no provider/signing secrets.
Its stable aggregate check is **CI Gate**.

## Coverage

| Job | Runner | What it checks |
| --- | --- | --- |
| Frontend | `ubuntu-24.04` | `npm ci`, ESLint hook rules, Vitest unit tests, TypeScript checking and Vite build |
| Browser journeys | `ubuntu-24.04` | `npm run verify -- all` in Chromium; uploads screenshots and traces |
| Rust (Windows x64) | `windows-2022` | `cargo fmt --check` (once, here), native `x86_64-pc-windows-msvc` tests, string-slice and dead-code lint |
| Rust (macOS arm64) | `macos-15` | Native `aarch64-apple-darwin` tests, string-slice and dead-code lint |
| Rust (macOS Intel) | `macos-15-intel` | Native `x86_64-apple-darwin` tests, string-slice and dead-code lint |

The frontend is built once within this workflow. Its real `dist` artifact is
passed to each Rust job for the Tauri context; Rust jobs do not install Node or
rebuild the UI. Ubuntu runs only frontend checks, so it needs no Linux Tauri
native libraries. Each Rust job verifies the compiler host before running the
native tests; cross-compilation alone is not execution coverage.

Node 24 follows the existing Desktop workflow. Rust is pinned to one version in
`rust-toolchain.toml` (with clippy, rustfmt and the three targets), so CI, the
native smoke and release builds all use the same compiler; bump it there by hand.
The clippy scope is `--all-targets -- -A clippy::all -D clippy::string_slice
-D dead_code -D unused_imports`, not an all-warnings policy. Cargo uses `--locked`.
Frontend caching is keyed by setup-node's OS/architecture and package lock;
Rust caching separates OS, architecture, target, compiler and Cargo lock inputs.
Actions are pinned to the same full commit SHAs used by Desktop. Permissions
are read-only, checkout credentials are not persisted, jobs have timeouts, and
new runs cancel obsolete runs for the same ref. Matrix fail-fast is disabled
so one platform failure does not hide the other platform results.

`CI Gate` runs even after a dependency failure and accepts only `success` from
Frontend, Browser journeys and the complete Rust matrix. Failed, canceled, or skipped
prerequisites do not pass. A canceled workflow itself is not a successful gate.
Keep this job name stable when configuring branch protection. Adding this file
**does not change branch protection**; only adopt this check after it has run
successfully, and do not remove existing required checks prematurely.

## Intentionally unchanged / not yet covered

- `desktop.yml` keeps its PR/main/manual installer builds, existing tests and
  tag-only signing secrets. A tag push no longer publishes: it saves the release
  as a draft after the install-and-launch jobs pass, and someone publishes it on
  GitHub. Re-running a tag whose release is already published fails instead of
  turning it back into a draft. `release-published.yml` then downloads every
  public file, checks it against `SHA256SUMS.txt`, and fails if
  `releases/latest` doesn't serve the new version.
- The install test uses the CI artifact, which has no quarantine flag or
  Mark-of-the-Web, so it doesn't show whether Gatekeeper or SmartScreen would
  stop a user's first launch. Staying alive 20 seconds is a smoke signal; a
  blank or frozen window would still pass.
- Desktop's **Install and launch** jobs install each built installer (silent
  NSIS install on Windows, `.dmg` copy on Apple-silicon and Intel macOS) and
  check that the app is still running 20 seconds after launch. Native dialogs,
  updater behavior and interactive keychain access remain untested.
  `native-smoke.yml` covers the real Tauri webview, SQLite persistence and
  process restart.
- Frontend tests run in Vitest and Chromium, not a real desktop webview. Native Rust unit and
  local mock HTTP tests do not prove a real provider is available or compatible.
- Optional live-provider tests are **not enabled**. PR validation must not need
  API keys, paid services, or external provider uptime. A future opt-in live
  test workflow needs a separate security/cost policy and must not become a
  required PR check.

## Local equivalents

```sh
npm ci
npm run lint
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --all --check   # drop --check to fix the formatting
npx playwright install chromium
npm run verify -- all
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -A clippy::all -D clippy::string_slice -D dead_code -D unused_imports
```

Run the Rust commands on a supported native Windows/macOS development machine
with the prerequisites in the README. CI adds an explicit native `--target` to
both Cargo commands. A local pass on one OS does not replace the three CI runs.

## Dependency audit

`.github/workflows/audit.yml` runs weekly, on PRs and `main` pushes that change a
manifest or lockfile, and by hand. `npm audit --omit=dev` fails on high or
critical advisories in packages the app ships; dev tooling is reported only.
`cargo audit` (RustSec) fails on any advisory in `src-tauri/Cargo.lock` and
prints unmaintained or yanked crates as warnings. Seven known advisories with no
fix inside current version limits are ignored by ID in `audit.yml`, each with
its reason: six in `zip` 4.6.1 (pulled in by `tauri-plugin-updater`) and one in
`libsqlite3-sys` (pinned by `sqlx` 0.8). Drop each ID once its fix lands.

This is detection after the fact, on purpose: the audit is not part of CI Gate
and not a required check, so a new advisory never blocks unrelated PRs, and a PR
that adds a vulnerable dependency can still be merged while its audit is red.
Look at the audit result on any PR that changes a lockfile. Nothing opens an
issue or sends a notice beyond GitHub's usual failed-run email.

`cargo audit` checks the whole lockfile, including Linux-only crates (GTK,
glib) that the macOS and Windows builds don't ship, so an advisory there can
turn the job red without affecting a release.

