"""Tests the version check that runs before a tagged release."""
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest

REPO = pathlib.Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "check_version.py"
FILES = ["package.json", "package-lock.json", "src-tauri/tauri.conf.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"]


class CheckVersionTest(unittest.TestCase):
    def copy_repo_files(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = pathlib.Path(directory.name)
        for name in FILES:
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(REPO / name, root / name)
        return root

    def run_check(self, root, *args):
        return subprocess.run(
            [sys.executable, SCRIPT, "--root", root, *args], capture_output=True, text=True
        )

    def current_version(self):
        return json.loads((REPO / "package.json").read_text(encoding="utf-8"))["version"]

    def test_repository_files_agree(self):
        result = self.run_check(self.copy_repo_files())
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_matching_tag_passes(self):
        result = self.run_check(self.copy_repo_files(), "--tag", "v" + self.current_version())
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_tag_ahead_of_files_fails(self):
        result = self.run_check(self.copy_repo_files(), "--tag", "v999.0.0")
        self.assertEqual(result.returncode, 1)
        self.assertIn("does not match", result.stdout)

    def test_tag_without_v_fails(self):
        result = self.run_check(self.copy_repo_files(), "--tag", self.current_version())
        self.assertEqual(result.returncode, 1)

    def test_half_bumped_version_fails(self):
        root = self.copy_repo_files()
        conf = root / "src-tauri/tauri.conf.json"
        data = json.loads(conf.read_text(encoding="utf-8"))
        data["version"] = "999.0.0"
        conf.write_text(json.dumps(data), encoding="utf-8")
        result = self.run_check(root)
        self.assertEqual(result.returncode, 1)
        self.assertIn("disagree", result.stdout)

    def test_dependency_version_in_cargo_toml_is_ignored(self):
        root = self.copy_repo_files()
        cargo = root / "src-tauri/Cargo.toml"
        cargo.write_text(cargo.read_text(encoding="utf-8") + '\n[dependencies.extra]\nversion = "0.0.1"\n', encoding="utf-8")
        result = self.run_check(root)
        self.assertEqual(result.returncode, 0, result.stdout)


    def test_lockfiles_out_of_step_fail(self):
        version = self.current_version()
        for name in ["package-lock.json", "src-tauri/Cargo.lock"]:
            with self.subTest(file=name):
                root = self.copy_repo_files()
                path = root / name
                text = path.read_text(encoding="utf-8")
                if name.endswith(".json"):
                    data = json.loads(text)
                    data["version"] = "999.0.0"
                    path.write_text(json.dumps(data), encoding="utf-8")
                else:
                    marker = 'name = "paper-field"\nversion = "%s"' % version
                    self.assertIn(marker, text)
                    path.write_text(text.replace(marker, 'name = "paper-field"\nversion = "999.0.0"'), encoding="utf-8")
                result = self.run_check(root)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("disagree", result.stdout)

if __name__ == "__main__":
    unittest.main()
