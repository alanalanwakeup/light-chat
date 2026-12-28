"""用临时目录和小型样本检查桌面打包边界，不执行客户端。"""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import desktop_checks as desktop


class DesktopPackages(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work = Path(directory.name).resolve()
        for name in ("desktop", "dist/assets", "src/qt"):
            (self.work / name).mkdir(parents=True)
        (self.work / "package.json").write_text('{"version":"1.2.3"}')
        for name in (*desktop.ENTRY_FILES, "routes.test.js", "config.json"):
            (self.work / "desktop" / name).write_text("fixture")
        (self.work / "src/qt/chat_icon_press.png").write_bytes(b"icon")
        (self.work / "dist/index.html").write_text("<html></html>")
        (self.work / "dist/assets/main-1.js").write_text("void 0")
        self.runtime = self.work / f"electron-v{desktop.ELECTRON}-win32-x64.zip"
        self.output = self.work / "app.zip"
        with zipfile.ZipFile(self.runtime, "x") as src:
            for name in ("LICENSE", "LICENSES.chromium.html", "electron.exe", "resources/default_app.asar"):
                src.writestr(name, b"runtime")

    def build(self):
        with patch.dict(desktop.RUNTIMES, win32=desktop.file_hash(self.runtime)):
            desktop.pack_desktop(self.work, self.work, self.output, "win32")

    def test_packaged_files(self):
        self.build()
        with zipfile.ZipFile(self.output) as bundle:
            self.assertEqual(set(bundle.namelist()), {
                "LightChat.exe", "LICENSE", "LICENSES.chromium.html", "resources/app/package.json",
                "resources/app/main.cjs", "resources/app/routes.cjs", "resources/app/preload.cjs",
                "resources/app/icon.png", "resources/app/dist/index.html", "resources/app/dist/assets/main-1.js",
            })
            entry = json.loads(bundle.read("resources/app/package.json"))
            self.assertEqual(entry["main"], "main.cjs")
            self.assertEqual(entry["version"], "1.2.3")

    def test_hash_mismatch_stops_before_packaging(self):
        with self.assertRaisesRegex(ValueError, "摘要不符"):
            desktop.pack_desktop(self.work, self.work, self.output, "win32")
        self.assertFalse(self.output.exists())

    def test_unexpected_assets_block_publication(self):
        (self.work / "dist/assets/config.json").write_text("{}")
        with self.assertRaisesRegex(ValueError, "资源清单"):
            self.build()

    def test_incomplete_runtime(self):
        with zipfile.ZipFile(self.runtime, "w") as src:
            src.writestr("electron.exe", b"runtime")
        with self.assertRaisesRegex(ValueError, "不完整"):
            self.build()
