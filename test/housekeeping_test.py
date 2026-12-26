"""Exercise the real cleanup policy against disposable fixtures only."""
import importlib.util
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("housekeeping", Path(__file__).resolve().parents[1] / "scripts/housekeeping.py")
hk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hk)


class Cleanup(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.opened = {}
        self.messages = []
        self.now = time.time() + 4 * hk.DAY
        self.run_dir = self.root / "linecall-run-Ab1234"
        (self.run_dir / "running").mkdir(parents=True)
        for attr, value in dict(TMP=self.root, activity=lambda: (self.opened, ""),
                                worktrees=lambda _: [], scratchpads=lambda: []).items():
            context = patch.object(hk, attr, value)
            context.start()
            self.addCleanup(context.stop)

    def sweep(self, apply=True):
        hk.sweep(self.root, apply, self.messages.append, now=self.now)

    def test_preview_age_and_screenshot(self):
        screenshot = self.root / "linecall-safari-1234567890123.png"
        screenshot.write_bytes(b"\x89PNG\r\n\x1a\n")
        self.sweep(False)
        self.assertTrue(self.run_dir.exists())
        self.sweep()
        self.assertFalse(self.run_dir.exists())
        self.assertTrue(screenshot.exists())
        self.now += 30 * hk.DAY
        self.sweep()
        self.assertFalse(screenshot.exists())

    def test_active_or_recent(self):
        self.opened[100] = [str(self.run_dir / "running")]
        self.sweep()
        self.opened.clear()
        self.now = time.time()
        self.sweep()
        self.assertTrue(self.run_dir.exists())

    def test_protected_and_unrecognized(self):
        secret = self.run_dir / "season-123456" / ".env.local"
        secret.parent.mkdir()
        secret.touch()
        other = self.root / "linecall-experiment-12345678"
        other.mkdir()
        link = self.root / "linecall-run-987654"
        link.symlink_to(self.run_dir)
        self.sweep()
        self.assertTrue(secret.exists() and other.exists() and link.is_symlink())

    def test_nested_symlink_never_traversed(self):
        other = self.root / "private"
        other.mkdir()
        (self.run_dir / "browser-123456").symlink_to(other)
        self.sweep()
        self.assertTrue(other.exists())
        self.assertFalse(self.run_dir.exists())

    def test_report_window_and_live_pid(self):
        self.assertFalse(hk.ready("clean", 100, 99))
        self.assertFalse(hk.ready("status", 100, 101))
        self.assertFalse(hk.ready("nightly", None, 101))
        self.assertTrue(hk.ready("nightly", 100, 100))
        (self.run_dir / "running" / str(os.getpid())).touch()
        self.sweep()
        self.assertTrue(self.run_dir.exists())

    def test_registered_experiment_and_build(self):
        exp = self.root / "linecall-experiment-12345678"
        exp.mkdir()
        (exp / ".disposable").write_text("linecall experiment v1")
        scratch = self.root / "session" / "scratchpad"
        build = scratch / "app" / ".next"
        build.mkdir(parents=True)
        (build / "BUILD_ID").touch()
        with patch.object(hk, "SCRATCH", self.root), patch.object(hk, "scratchpads", lambda: [scratch]):
            self.sweep()
        self.assertFalse(exp.exists() or build.exists())
        self.assertTrue(scratch.exists())

    def test_cap(self):
        (self.run_dir / "safari").write_text("12345")
        with patch.object(hk, "LIMIT", 4):
            self.sweep()
        self.assertTrue(self.run_dir.exists())
        self.assertIn("held by limit", self.messages[0])

    def test_real_worktree_removal(self):
        repo = self.root / "main"
        repo.mkdir()
        hk.git(repo, "init", "-q", "-b", "main")
        hk.git(repo, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
               "commit", "--allow-empty", "-qm", "base")
        hk.git(repo, "update-ref", "refs/remotes/origin/main", "HEAD")
        other = self.root / "other"
        hk.git(repo, "worktree", "add", "-q", "--detach", str(other))
        with patch.object(hk, "worktrees", lambda _: [other]):
            future = self.now + 7 * hk.DAY
            draft = other / "draft"
            draft.write_text("keep")
            hk.sweep(repo, True, self.messages.append, future)
            self.assertEqual(draft.read_text(), "keep")
            draft.unlink()
            hk.sweep(repo, True, self.messages.append, future)
            self.assertFalse(other.exists())
            self.assertTrue(repo.exists())

    def test_unmerged_or_dirty(self):
        with patch.object(hk, "git", side_effect=["", "1", " M src/app/page.tsx", "", "0"]):
            self.assertFalse(hk.merged_clean(self.root))
            self.assertFalse(hk.merged_clean(self.root))
            self.assertTrue(hk.merged_clean(self.root))

    def test_orphan_requires_ownership_parent_age_and_program(self):
        opened = {123: [str(self.run_dir / "season-123456/db/data")]}
        with patch.object(hk, "command", side_effect=[
                f"{hk.UID} 1 01:02:03 next-server (v16.5.0)", f"{hk.UID} 7 01:02:03 firefox",
                f"{hk.UID} 1 04:00 firefox", f"{hk.UID} 1 01:02:03 Safari"]):
            self.assertFalse(hk.orphan(123, self.run_dir, {}))
            self.assertTrue(hk.orphan(123, self.run_dir, opened))
            for _ in range(3):
                self.assertFalse(hk.orphan(123, self.run_dir, opened))


if __name__ == "__main__":
    unittest.main()
