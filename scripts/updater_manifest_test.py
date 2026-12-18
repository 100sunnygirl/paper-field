"""Tests the updater manifest that a tagged release publishes."""
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).with_name("updater_manifest.py")
BASE = "https://github.com/owner/repo/releases/download/v1.2.3/"


class UpdaterManifestTest(unittest.TestCase):
    def build(self, *names, notes=None):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = pathlib.Path(directory.name)
        for name in names:
            (root / name).write_text(f"contents of {name}\n", encoding="utf-8")
        args = [sys.executable, SCRIPT, root, "v1.2.3", "owner/repo"]
        if notes is not None:
            notes_path = pathlib.Path(directory.name + "-notes.md")
            notes_path.write_text(notes, encoding="utf-8")
            self.addCleanup(notes_path.unlink)
            args.append(notes_path)
        result = subprocess.run(args, capture_output=True, text=True)
        return root, result

    def test_signed_release_lists_every_platform_under_its_published_name(self):
        root, result = self.build(
            "Paper Field.app.tar.gz",
            "Paper Field.app.tar.gz.sig",
            "Paper Field_1.2.3_x64-setup.exe",
            "Paper Field_1.2.3_x64-setup.exe.sig",
            "Paper Field_1.2.3_universal.dmg",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads((root / "latest.json").read_text(encoding="utf-8"))
        mac = {
            "signature": "contents of Paper Field.app.tar.gz.sig",
            "url": BASE + "Paper.Field.app.tar.gz",
        }
        self.assertEqual(manifest["version"], "1.2.3")
        self.assertEqual(
            manifest["platforms"],
            {
                "darwin-aarch64": mac,
                "darwin-x86_64": mac,
                "windows-x86_64": {
                    "signature": "contents of Paper Field_1.2.3_x64-setup.exe.sig",
                    "url": BASE + "Paper.Field_1.2.3_x64-setup.exe",
                },
            },
        )
        self.assertEqual(
            sorted(path.name for path in root.iterdir()),
            [
                "Paper.Field.app.tar.gz",
                "Paper.Field.app.tar.gz.sig",
                "Paper.Field_1.2.3_universal.dmg",
                "Paper.Field_1.2.3_x64-setup.exe",
                "Paper.Field_1.2.3_x64-setup.exe.sig",
                "latest.json",
            ],
        )

    def test_release_signed_for_only_some_platforms_fails(self):
        root, result = self.build(
            "Paper Field.app.tar.gz",
            "Paper Field.app.tar.gz.sig",
            "Paper Field_1.2.3_x64-setup.exe",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("windows-x86_64", result.stderr)
        self.assertFalse((root / "latest.json").exists())

    def test_unsigned_release_has_no_manifest(self):
        root, result = self.build("Paper Field_1.2.3_x64-setup.exe", "Paper Field_1.2.3_universal.dmg")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((root / "latest.json").exists())


    def test_without_generated_notes_the_note_is_the_release_name(self):
        root, result = self.build("Paper Field.app.tar.gz",
            "Paper Field.app.tar.gz.sig",
            "Paper Field_1.2.3_x64-setup.exe",
            "Paper Field_1.2.3_x64-setup.exe.sig",)
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads((root / "latest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["notes"], "Paper Field v1.2.3")

    def test_generated_notes_become_a_plain_list_of_titles(self):
        generated = "\n".join([
            "<!-- Release notes generated using configuration in .github/release.yml at main -->",
            "",
            "## What's Changed",
            "### Features",
            "* feat(reading): undo a batch status change by @someone in https://github.com/owner/repo/pull/37",
            "* fix(release): write updater URLs that exist for every platform by @someone in https://github.com/owner/repo/pull/36",
            "",
            "## New Contributors",
            "* @newcomer made their first contribution in https://github.com/owner/repo/pull/30",
            "",
            "**Full Changelog**: https://github.com/owner/repo/compare/v1.2.2...v1.2.3",
        ])
        root, result = self.build("Paper Field.app.tar.gz",
            "Paper Field.app.tar.gz.sig",
            "Paper Field_1.2.3_x64-setup.exe",
            "Paper Field_1.2.3_x64-setup.exe.sig", notes=generated)
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads((root / "latest.json").read_text(encoding="utf-8"))
        self.assertEqual(
            manifest["notes"],
            "Paper Field v1.2.3\n\n"
            "- feat(reading): undo a batch status change\n"
            "- fix(release): write updater URLs that exist for every platform",
        )

    def test_empty_generated_notes_keep_the_release_name(self):
        root, result = self.build("Paper Field.app.tar.gz",
            "Paper Field.app.tar.gz.sig",
            "Paper Field_1.2.3_x64-setup.exe",
            "Paper Field_1.2.3_x64-setup.exe.sig", notes="**Full Changelog**: https://github.com/owner/repo/compare/a...b")
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads((root / "latest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["notes"], "Paper Field v1.2.3")


    def test_missing_notes_file_keeps_the_release_name(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = pathlib.Path(directory.name)
        for name in ["Paper Field.app.tar.gz", "Paper Field.app.tar.gz.sig",
                     "Paper Field_1.2.3_x64-setup.exe", "Paper Field_1.2.3_x64-setup.exe.sig"]:
            (root / name).write_text(f"contents of {name}\n", encoding="utf-8")
        result = subprocess.run(
            [sys.executable, SCRIPT, root, "v1.2.3", "owner/repo", root.parent / "no-such-notes.md"],
            capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads((root / "latest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["notes"], "Paper Field v1.2.3")

    def test_long_notes_are_cut_to_twenty_titles(self):
        generated = "\n".join(f"* change {i} by @someone in https://github.com/owner/repo/pull/{i}" for i in range(1, 26))
        root, result = self.build("Paper Field.app.tar.gz",
            "Paper Field.app.tar.gz.sig",
            "Paper Field_1.2.3_x64-setup.exe",
            "Paper Field_1.2.3_x64-setup.exe.sig", notes=generated)
        self.assertEqual(result.returncode, 0, result.stderr)
        notes = json.loads((root / "latest.json").read_text(encoding="utf-8"))["notes"].splitlines()
        self.assertEqual(notes[2], "- change 1")
        self.assertEqual(notes[21], "- change 20")
        self.assertEqual(notes[22], "- … 另有 5 项变更 / and 5 more")
        self.assertEqual(len(notes), 23)

if __name__ == "__main__":
    unittest.main()
