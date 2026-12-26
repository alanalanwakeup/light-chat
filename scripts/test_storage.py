"""只测参数、凭证边界与错误处理。实际数据库检查由 storage.py check 执行。"""

import contextlib
import io
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import Mock, patch

import storage
import storage_runner as runner


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.values = {name: f"{i:048x}" for i, name in enumerate(
            ("admin", "app", "redis", "user7", "user8"), 1)}
        self.db = runner.Storage(Path("project"), Path("state"), self.values)

    def test_server_options(self):
        command = runner.server_command(self.db.base, self.db.state)
        for option in ("--no-defaults", "--skip-networking", "--mysqlx=OFF", "--skip-log-bin",
                       "--secure-file-priv=NULL", f"--socket={self.db.state / 'mysql.sock'}"):
            self.assertIn(option, command)

    @patch("storage_runner.os.getuid", return_value=15, create=True)
    def test_private_file(self, _):
        path = Mock()
        path.is_symlink.return_value = False
        path.stat.return_value = Mock(st_nlink=1, st_mode=0o600, st_uid=15)
        path.read_text.return_value = json.dumps(self.values)
        self.assertEqual(runner.load_credentials(path), self.values)
        path.stat.return_value.st_mode = 0o644
        with self.assertRaises(ValueError):
            runner.load_credentials(path)
        path.read_text.assert_called_once()

    @patch("storage_runner.os.getuid", return_value=15, create=True)
    def test_invalid_credentials_rejected(self, _):
        path = Mock()
        path.is_symlink.return_value = False
        path.stat.return_value = Mock(st_nlink=1, st_mode=0o600, st_uid=15)
        for values in ({}, {**self.values, "app": "invalid\noption"}, []):
            path.read_text.return_value = json.dumps(values)
            with self.assertRaises(ValueError):
                runner.load_credentials(path)

    @patch("storage_runner.subprocess.run")
    def test_redis_uses_socket_and_stdin(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, b"OK\nPONG\n")
        self.assertEqual(self.db.redis("PING"), ["PONG"])
        command = run.call_args.args[0]
        self.assertIn(str(self.db.state / "redis.sock"), command)
        self.assertNotIn(self.values["redis"], str(command))
        self.assertNotIn(self.values["redis"], str(run.call_args.kwargs["env"]))
        self.assertIn(self.values["redis"].encode(), run.call_args.kwargs["input"])

    @patch("storage_runner.subprocess.run")
    def test_redis_auth_error(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, b"WRONGPASS\n")
        with self.assertRaisesRegex(RuntimeError, "Redis"):
            self.db.redis("PING")

    @patch("storage_runner.subprocess.run")
    def test_mysql_redacts_statement(self, run):
        run.return_value = subprocess.CompletedProcess(
            [], 1, b"", b"private\nERROR 1062 (23000) at line 8: private")
        with self.assertRaises(RuntimeError) as error:
            self.db.sql("private", user=None)
        self.assertNotIn("private", str(error.exception))
        self.assertIn("1062", str(error.exception))
        self.assertIn("8", str(error.exception))
        self.assertIn("--protocol=SOCKET", run.call_args.args[0])
        self.assertEqual(self.db.sql("private", user=None, expect_error=1062), 1062)

    @patch("storage_runner.subprocess.run")
    def test_expected_error_must_occur(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, b"", b"")
        with self.assertRaisesRegex(RuntimeError, "1062"):
            self.db.sql("SELECT 1", user=None, expect_error=1062)

    @patch("storage.sync_source.run", return_value=(["ssh"], {}))
    @patch("storage.subprocess.run")
    def test_incomplete_snapshot_stops_before_launch(self, run, _):
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(storage.main(["prepare"]), 1)
        run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
