"""在 wnds-server 的一次性目录里验证接收端，不改动正式 src。"""

import inspect
from pathlib import Path
import subprocess

import sync_receiver
from sync_source import connect


def remote_checks(api):
    import json
    import os
    import tempfile
    import unittest
    from unittest.mock import patch

    os.umask(0o077)
    api.preflight(api.SOURCE, 0)
    project = api.SOURCE.parent
    project.mkdir(exist_ok=True)

    class RemoteChecks(unittest.TestCase):
        def setUp(self):
            tmp = tempfile.TemporaryDirectory(dir=project, prefix=".sync-check-")
            self.addCleanup(tmp.cleanup)
            self.root = api.Path(tmp.name)
            self.src = self.root / "src"
            self.name = "tests/First.cpp"
            self.path = self.src / self.name
            self.original = {self.name: b"int first;\n"}

        def apply(self, files):
            hashes = {name: api.digest(data) for name, data in files.items()}
            size = sum(map(len, files.values()))
            plan = api.sync(self.src, hashes, None, size)
            payload = {name: files[name] for name in plan["add"] + plan["update"]}
            return api.sync(self.src, hashes, payload, size, plan["baseline"])

        def test_preview_add_update_rename_repeat(self):
            plan = api.sync(self.src, {self.name: api.digest(b"a")}, None, 1)
            self.assertEqual(plan["add"], [self.name])
            self.assertFalse(self.src.exists())
            self.assertEqual(self.apply(self.original)["add"], [self.name])
            self.assertEqual(self.path.read_bytes(), self.original[self.name])
            self.assertEqual(self.apply({self.name: b"int next;\n"})["update"], [self.name])
            self.assertEqual(self.path.read_bytes(), b"int next;\n")
            renamed = {"tests/Second.cpp": b"int next;\n"}
            result = self.apply(renamed)
            self.assertEqual(result["remove"], [self.name])
            self.assertFalse(self.path.exists())
            self.assertEqual((self.src / "tests/Second.cpp").read_bytes(), b"int next;\n")
            self.assertFalse(self.apply(renamed)["changed"])

        def test_siblings_and_unmanaged_files(self):
            markers = ("config/config.ini", "data/state", "build/out", "logs/log", "deps/lib",
                       "src/config.ini", "src/tests/Unmanaged.cpp")
            for name in markers:
                path = self.root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"keep")
            self.apply(self.original)
            self.apply({"tests/Second.cpp": b"int next;\n"})
            for name in markers:
                self.assertEqual((self.root / name).read_bytes(), b"keep")

        def test_unmanaged_collision(self):
            self.path.parent.mkdir(parents=True)
            self.path.write_bytes(b"keep")
            with self.assertRaises(ValueError):
                self.apply(self.original)
            self.assertEqual(self.path.read_bytes(), b"keep")

        def test_remote_edits_block_update_and_delete(self):
            self.apply(self.original)
            self.path.write_bytes(b"remote edit")
            for files in (self.original, {"tests/Other.cpp": b"new"}):
                with self.assertRaises(ValueError):
                    self.apply(files)
            self.assertEqual(self.path.read_bytes(), b"remote edit")
            self.assertFalse((self.src / "tests/Other.cpp").exists())

        def test_symlink_escape(self):
            self.src.mkdir()
            (self.src / "tests").symlink_to(self.root)
            with self.assertRaises(ValueError):
                self.apply(self.original)
            self.assertFalse((self.root / "First.cpp").exists())
            with self.assertRaises(ValueError):
                api.preflight(self.src / "tests", 0)

        def test_manifest_traversal(self):
            self.src.mkdir()
            (self.src / api.MANIFEST).write_text(json.dumps({"../config.ini": "x"}))
            with self.assertRaises(ValueError):
                self.apply(self.original)
            self.assertFalse(self.path.exists())

        def test_disk_reserve(self):
            with patch.object(api.shutil, "disk_usage") as usage:
                usage.return_value.free = api.RESERVE
                with self.assertRaises(ValueError):
                    self.apply(self.original)
            self.assertFalse(self.src.exists())

        def test_stale_preview_and_invalid_payload(self):
            hashes = {self.name: api.digest(b"a")}
            plan = api.sync(self.src, hashes, None, 1)
            with self.assertRaises(ValueError):
                api.sync(self.src, hashes, {self.name: b"b"}, 1, plan["baseline"])
            self.assertFalse(self.src.exists())
            self.apply(self.original)
            with self.assertRaises(ValueError):
                api.sync(self.src, hashes, {self.name: b"a"}, 1, plan["baseline"])
            self.assertEqual(self.path.read_bytes(), self.original[self.name])

    suite = unittest.defaultTestLoader.loadTestsFromTestCase(RemoteChecks)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    raise SystemExit(0 if result.wasSuccessful() else 1)


if __name__ == "__main__":
    code = Path(sync_receiver.__file__).read_text(encoding="utf-8")
    code += "\n" + inspect.getsource(remote_checks) + "\nremote_checks(sys.modules[__name__])\n"
    result = subprocess.run([*connect(), "python3 -IB -"], input=code.encode())
    raise SystemExit(result.returncode)
