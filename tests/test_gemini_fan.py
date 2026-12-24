"""Unit and security test suite for Gemini Fan."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from gemini_fan import ActivityJournal, ShellPolicy, WorkspaceSandbox, WorkspaceService


class GeminiFanSecurityAndToolTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.ws = Path(self._tmp.name).resolve()
        (self.ws / "notes.txt").write_text("alpha\nbeta\ngamma\nbeta\n", encoding="utf-8")
        (self.ws / "app.py").write_text("VERSION = '1.0.0'\nprint('hello')\n", encoding="utf-8")
        (self.ws / ".env").write_text("SECRET_KEY=do-not-read\n", encoding="utf-8")
        (self.ws / ".env.production").write_text("PROD_TOKEN=do-not-read\n", encoding="utf-8")
        (self.ws / "blob.bin").write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00IHDR")
        git_dir = self.ws / ".git"
        git_dir.mkdir()
        (git_dir / "config").write_text("[core]\n\tbare = false\n", encoding="utf-8")

        self.journal = ActivityJournal(self.ws / "_journal.jsonl")
        self.sandbox = WorkspaceSandbox((self.ws,))
        self.shell_enabled = ShellPolicy(allow_shell=True)
        self.service = WorkspaceService(self.sandbox, self.shell_enabled, self.journal)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_inspect_directory_redacts_secrets_and_hides_git(self) -> None:
        tree = self.service.inspect_directory(str(self.ws), depth=3)
        self.assertIn("app.py", tree)
        self.assertIn(".env [redacted]", tree)
        self.assertIn(".env.production [redacted]", tree)
        self.assertNotIn(".git/", tree)

    def test_view_file_reads_lines_and_blocks_secrets_and_binary(self) -> None:
        content = self.service.view_file(str(self.ws / "app.py"), 1, 10)
        self.assertIn("L0001: VERSION = '1.0.0'", content)

        with self.assertRaises(ValueError):
            self.service.view_file(str(self.ws / ".env"))
        with self.assertRaises(ValueError):
            self.service.view_file(str(self.ws / ".env.production"))
        with self.assertRaises(ValueError):
            self.service.view_file(str(self.ws / "blob.bin"))
        with self.assertRaises(ValueError):
            self.service.view_file(str(self.ws.parent / "outside.txt"))

    def test_find_in_files_supports_case_insensitive_and_never_leaks_env(self) -> None:
        hits = self.service.find_in_files("version", str(self.ws), case_sensitive=False)
        self.assertIn("app.py:1:", hits)

        env_hits = self.service.find_in_files("do-not-read", str(self.ws))
        self.assertIn("no matches", env_hits)

    def test_apply_patches_atomic_snapshot_and_blocks_git_and_ambiguous(self) -> None:
        app_py = self.ws / "app.py"
        original = app_py.read_text(encoding="utf-8")
        patches = [
            {"file": str(app_py), "find": "1.0.0", "replace": "1.1.0"},
            {"file": str(app_py), "find": "1.1.0", "replace": "2.0.0"},
        ]
        report = json.loads(self.service.apply_patches(json.dumps(patches)))
        self.assertEqual(report["applied"], 2)
        self.assertIn("2.0.0", app_py.read_text(encoding="utf-8"))

        # Original pre-batch snapshot must remain untouched
        snap_path = Path(report["results"][0]["snapshot"])
        self.assertEqual(snap_path.read_text(encoding="utf-8"), original)

        # Ambiguous match must fail without editing
        ambig = json.loads(
            self.service.apply_patches(
                json.dumps([{"file": str(self.ws / "notes.txt"), "find": "beta", "replace": "BETA"}])
            )
        )
        self.assertEqual(ambig["applied"], 0)
        self.assertIn("ambiguous", ambig["results"][0]["error"])

        # Writing to .git/config must be rejected
        with self.assertRaises(ValueError):
            self.service.apply_patches(
                json.dumps([{"file": str(self.ws / ".git" / "config"), "find": "[core]", "replace": "[x]"}])
            )

    def test_exec_shell_policy_sanitization_and_timeout(self) -> None:
        # Disabled by default
        locked_svc = WorkspaceService(self.sandbox, ShellPolicy(allow_shell=False), self.journal)
        with self.assertRaises(ValueError):
            locked_svc.exec_shell("echo hi", str(self.ws))

        # Allowlist enforcement
        restricted = WorkspaceService(
            self.sandbox, ShellPolicy(allow_shell=True, allowlist=("echo",)), self.journal
        )
        ok_res = json.loads(restricted.exec_shell("echo HELLO_FAN", str(self.ws), timeout=5))
        self.assertEqual(ok_res["exit_code"], 0)
        self.assertIn("HELLO_FAN", ok_res["output"])
        with self.assertRaises(ValueError):
            restricted.exec_shell("python --version", str(self.ws))

        # Secret environment scrubbing
        os.environ["TEST_DUMMY_API_KEY"] = "leak-me-not"
        try:
            clean_env = ShellPolicy.clean_environment()
            self.assertNotIn("TEST_DUMMY_API_KEY", clean_env)
        finally:
            os.environ.pop("TEST_DUMMY_API_KEY", None)

        # Cross-platform timeout kills child and releases lock
        sleep_cmd = f'"{sys.executable}" -c "import time; time.sleep(20)"'
        timed = json.loads(self.service.exec_shell(sleep_cmd, str(self.ws), timeout=1))
        self.assertTrue(timed["timed_out"])

        after = json.loads(self.service.exec_shell("echo UNLOCKED", str(self.ws), timeout=5))
        self.assertIn("UNLOCKED", after["output"])


if __name__ == "__main__":
    unittest.main()
