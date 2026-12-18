"""Write latest.json for the Tauri updater.

Usage: python3 scripts/updater_manifest.py <assets-dir> <tag> <owner/repo> [generated-notes.md]

generated-notes.md is GitHub's generated release notes (Markdown). The app shows the
manifest's notes as plain text, so only the change titles are kept.
"""
import datetime
import json
import pathlib
import re
import sys
import urllib.parse

UPDATER_ASSETS = {
    "darwin-aarch64": "*.app.tar.gz",
    "darwin-x86_64": "*.app.tar.gz",
    "windows-x86_64": "*-setup.exe",
}
# The app shows the notes in the update dialog; keep a long release readable.
MAX_NOTES = 20


def plain_notes(markdown):
    """Turn GitHub's generated notes into a short plain-text list of change titles."""
    lines = []
    in_new_contributors = False
    for raw in markdown.splitlines():
        line = raw.strip()
        if line.startswith("#"):
            in_new_contributors = "new contributor" in line.lower()
            continue
        if in_new_contributors or not line.startswith(("* ", "- ")):
            continue
        title = line[2:]
        # "<title> by @someone in https://github.com/.../pull/12"
        title = re.sub(r"\s+by @\S+(?:\s+in\s+\S+)?\s*$", "", title)
        title = re.sub(r"\s+in\s+https?://\S+\s*$", "", title)
        if title:
            lines.append(f"- {title}")
    if len(lines) > MAX_NOTES:
        rest = len(lines) - MAX_NOTES
        lines = lines[:MAX_NOTES] + [f"- … 另有 {rest} 项变更 / and {rest} more"]
    return "\n".join(lines)


def notes_for(tag, notes_file):
    heading = f"Paper Field {tag}"
    if not notes_file:
        return heading
    path = pathlib.Path(notes_file)
    changes = plain_notes(path.read_text(encoding="utf-8")) if path.is_file() else ""
    return f"{heading}\n\n{changes}" if changes else heading


def main(directory, tag, repo, notes_file=None):
    root = pathlib.Path(directory)
    # GitHub publishes "Paper Field.dmg" as "Paper.Field.dmg".
    for path in list(root.iterdir()):
        path.rename(path.with_name(path.name.replace(" ", ".")))

    platforms = {}
    for platform, pattern in UPDATER_ASSETS.items():
        for asset in root.glob(pattern):
            signature = asset.with_name(asset.name + ".sig")
            if signature.is_file():
                platforms[platform] = {
                    "signature": signature.read_text(encoding="utf-8").strip(),
                    "url": f"https://github.com/{repo}/releases/download/"
                    f"{urllib.parse.quote(tag)}/{urllib.parse.quote(asset.name)}",
                }
    if not platforms:
        return
    missing = sorted(UPDATER_ASSETS.keys() - platforms.keys())
    if missing:
        sys.exit(f"No signed updater asset for: {', '.join(missing)}")

    manifest = {
        "version": tag.removeprefix("v"),
        "notes": notes_for(tag, notes_file),
        "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }
    (root / "latest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:])
