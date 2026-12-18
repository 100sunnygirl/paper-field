"""Checks that every file that carries the app version agrees, and optionally a release tag.

Usage: python3 scripts/check_version.py [--tag vX.Y.Z] [--root DIR]

The updater manifest takes its version from the tag, while the installed app reports
the version in tauri.conf.json. If the two differ, the app keeps offering the same
"new" version after every install, so a tag must match every file below.
"""
import argparse
import json
import pathlib
import re
import sys


def read_versions(root):
    versions = {}
    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    versions["package.json"] = package.get("version")
    lock = json.loads((root / "package-lock.json").read_text(encoding="utf-8"))
    versions["package-lock.json"] = lock.get("version")
    versions["package-lock.json (packages[''])"] = lock.get("packages", {}).get("", {}).get("version")
    conf = json.loads((root / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    versions["src-tauri/tauri.conf.json"] = conf.get("version")

    cargo = (root / "src-tauri/Cargo.toml").read_text(encoding="utf-8")
    package_table = re.search(r"^\[package\]\s*$(.*?)(?=^\[|\Z)", cargo, re.M | re.S)
    match = package_table and re.search(r'^version\s*=\s*"([^"]+)"', package_table.group(1), re.M)
    versions["src-tauri/Cargo.toml"] = match.group(1) if match else None

    cargo_lock = (root / "src-tauri/Cargo.lock").read_text(encoding="utf-8")
    match = re.search(r'^name = "paper-field"\nversion = "([^"]+)"', cargo_lock, re.M)
    versions["src-tauri/Cargo.lock"] = match.group(1) if match else None
    return versions


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--tag")
    parser.add_argument("--root", default=".")
    args = parser.parse_args(argv)

    versions = read_versions(pathlib.Path(args.root))
    for name, version in versions.items():
        print(f"{name}: {version}")

    problems = []
    missing = [name for name, version in versions.items() if not version]
    if missing:
        problems.append("No version found in: " + ", ".join(missing))
    distinct = {version for version in versions.values() if version}
    if len(distinct) > 1:
        problems.append("The version files disagree: " + ", ".join(sorted(distinct)))
    if args.tag is not None:
        if not args.tag.startswith("v"):
            problems.append(f"Release tags start with v; got {args.tag}.")
        elif len(distinct) == 1 and args.tag[1:] not in distinct:
            problems.append(
                f"Tag {args.tag} does not match the app version. Bump every file above to "
                f"{args.tag[1:]} on main before tagging."
            )

    for problem in problems:
        print(f"::error::{problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
