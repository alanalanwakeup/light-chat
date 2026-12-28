"""同步工具的离线单元测试。"""

from pathlib import Path
import unittest
from unittest.mock import patch

import sync_receiver as receiver
import sync_source as client


class SyncTests(unittest.TestCase):
    def test_web_sources(self):
        for name in ("index.html", "package.json", "package-lock.json", "vite.config.ts",
                     "tsconfig.json", "src/main.tsx", "src/style.css", "src/scene.svg",
                     "src/App.test.tsx", "src/client.test.ts", "src/data.ts"):
            with self.subTest(name=name):
                self.assertTrue(receiver.allowed("web/" + name))

    def test_desktop_only_syncs_sources(self):
        for name in ("main.cjs", "preload.cjs", "routes.cjs", "routes.test.js"):
            self.assertTrue(receiver.allowed("web/desktop/" + name))
        for name in ("config.json", "local.cjs", "LightChat.exe", "dist/index.html", "profile/settings"):
            self.assertFalse(receiver.allowed("web/desktop/" + name))

    def test_qt_assets_are_explicit(self):
        self.assertTrue(receiver.allowed("web/src/qt/figure_mainwindow.jpg"))
        self.assertTrue(receiver.allowed("web/src/qt/chat_icon.png"))
        for name in ("web/src/qt/head_6.jpg", "web/src/qt/new.png", "web/src/head_1.jpg",
                     "web/src/qt/../head_1.jpg", "web/src/qt/config.ts"):
            with self.subTest(name=name):
                self.assertFalse(receiver.allowed(name))

    def test_only_original_assets_can_be_synced(self):
        name = "web/src/qt/chat_icon.png"
        image = b"\x89PNG\0example"
        expected = receiver.digest(image)
        with patch.dict(receiver.QT_ASSETS, {name: expected}):
            client.check_content(name, image)
            with self.assertRaises(ValueError):
                client.check_content(name, image + b"changed")
            with self.assertRaises(ValueError):
                client.check_content("web/src/style.css", image)
            with self.assertRaises(ValueError):
                receiver.plan(Path("src"), {}, {name: receiver.digest(b"changed")})

    def test_web_exclusions(self):
        for name in (".env", ".npmrc", "package.local.json", "private.json", "config.ts",
                     "src/config.ts", "src/secret.ts", "src/local.ts", "src/data.private.ts",
                     "src/../x.ts", "src/a.sql", "src/users.json", "src/auth.js",
                     "node_modules/test/index.ts", "dist/index.html", "coverage/index.html"):
            with self.subTest(name=name):
                self.assertFalse(receiver.allowed("web/" + name))

    def test_development_paths(self):
        for name in ("CMakeLists.txt", "proto/message.proto", "tests/fixtures/tcp_frames.json",
                     "sql/schema.sql", "sql/upgrade.sql", "sql/seed.sql", "tests/fixtures/legacy.sql",
                     "server/FileServer/Avatar.cpp", "server/VerifyServer/Mail.cpp",
                     "server/ChatServer/NewFile.cpp", "server/common/ConfigMgr.h",
                     "tests/unit/frame_test.cpp", "server/GateServer/CMakeLists.txt"):
            with self.subTest(name=name):
                self.assertTrue(receiver.allowed(name))

    def test_exclusions(self):
        for name in (".git/config", ".codex/hooks.json", "AGENTS.md", "docs/PROGRESS.md",
                     "sql/dump.sql", "sql/local.sql", "sql/data.sql", "tests/fixtures/private.sql",
                     "docs/ROADMAP.md", "server/ChatServer/config.ini", "server/FileServer/avatar.png",
                     "server/FileServer/config.ini", "server/VerifyServer/config.ini", ".env", "test.pem",
                     "server/common/secrets.h", "server/common/config_local.h",
                     "server/common/id_ed25519.h", "server/common/credentials.cpp",
                     "server/ChatServer/.env.h", "proto/message.pb.h", "tests/data.json",
                     "tests/fixtures/users.json", "build/CMakeLists.txt", "logs/debug.log",
                     "tests/../config.ini", "server/common/../../tests/test.cpp",
                     "/tests/test.cpp", "tests\\test.cpp", "scripts/sync_receiver.py"):
            with self.subTest(name=name):
                self.assertFalse(receiver.allowed(name))

    def test_empty_or_unsafe_inventory(self):
        for old, new in (({}, {}), ({"../config.ini": "x"}, {"tests/A.cpp": "x"}),
                         ({}, {"/tests/A.cpp": "x"})):
            with self.assertRaises(ValueError):
                receiver.plan(Path("src"), old, new)

    def test_ssh_options(self):
        command = client.ssh_command("wnds-server")
        for option in ("BatchMode=yes", "IdentitiesOnly=yes", "ForwardAgent=no",
                       "StrictHostKeyChecking=yes", "UpdateHostKeys=no", "ConnectTimeout=8"):
            self.assertIn(option, command)
        for host in ("-A", "", "x -p 23", "user@other"):
            with self.assertRaises(ValueError):
                client.ssh_command(host)

    @patch.dict("os.environ", {}, clear=True)
    @patch("sync_source.subprocess.check_output", return_value="sample-host\n")
    def test_host_override_is_local(self, command):
        self.assertEqual(client.configured_host(), "sample-host")
        self.assertIn("--local", command.call_args.args[0])
        with patch.dict("os.environ", {"LIGHTCHAT_SSH_HOST": "another-host"}):
            self.assertEqual(client.configured_host(), "another-host")
        command.assert_called_once()

    @patch.dict("os.environ", {"LIGHTCHAT_SSH_HOST": "sample-host"})
    @patch("sync_source.subprocess.check_output", return_value=b"other\n")
    def test_wrong_identity(self, command):
        with self.assertRaises(ValueError):
            client.connect()
        self.assertEqual(command.call_count, 1)

    @patch("sync_source.subprocess.check_output", return_value=b"tests/A.cpp\0docs/PROGRESS.md\0")
    @patch.object(Path, "is_symlink", return_value=False)
    @patch.object(Path, "is_junction", return_value=False)
    @patch.object(Path, "exists", return_value=True)
    @patch("sync_receiver.check_file")
    @patch.object(Path, "read_bytes")
    def test_filter_before_read_and_reject_sensitive_content(self, read, *_):
        read.return_value = b"int a;\n"
        self.assertEqual(client.snapshot(Path("repo")), {"tests/A.cpp": read.return_value})
        read.assert_called_once()
        for sample in (b"\x00", b'password = "synthetic"', b"-----BEGIN OPENSSH PRIVATE KEY-----"):
            read.return_value = sample
            with self.assertRaises(ValueError):
                client.snapshot(Path("repo"))

    @patch("sync_source.subprocess.check_output", return_value=b"server/common/A.h\0")
    @patch.object(Path, "is_symlink", return_value=True)
    @patch.object(Path, "read_bytes")
    def test_local_link_never_read(self, read, *_):
        with self.assertRaises(ValueError):
            client.snapshot(Path("repo"))
        read.assert_not_called()


if __name__ == "__main__":
    unittest.main()
