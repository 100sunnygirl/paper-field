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
    def build(self, *names):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = pathlib.Path(directory.name)
        for name in names:
            (root / name).write_text(f"contents of {name}\n", encoding="utf-8")
        result = subprocess.run(
            [sys.executable, SCRIPT, root, "v1.2.3", "owner/repo"], capture_output=True, text=True
        )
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


if __name__ == "__main__":
    unittest.main()
