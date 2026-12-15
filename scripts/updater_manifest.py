"""Write latest.json for the Tauri updater.

Usage: python3 scripts/updater_manifest.py <assets-dir> <tag> <owner/repo>
"""
import datetime
import json
import pathlib
import sys
import urllib.parse

UPDATER_ASSETS = {
    "darwin-aarch64": "*.app.tar.gz",
    "darwin-x86_64": "*.app.tar.gz",
    "windows-x86_64": "*-setup.exe",
}


def main(directory, tag, repo):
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
        "notes": f"Paper Field {tag}",
        "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }
    (root / "latest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:])
