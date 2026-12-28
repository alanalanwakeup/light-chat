"""同步两端共用的路径规则和远端接收逻辑。接收端由 SSH 从内存执行。"""

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile


SOURCE = Path("/home/light/experiments/lightchat/src")
MANIFEST = ".lightchat-sync.json"
RESERVE = 20 * 1024**3
SQL_FILES = {"sql/schema.sql", "sql/seed.sql", "sql/upgrade.sql", "tests/fixtures/legacy.sql"}
WEB_FILES = {
    "web/index.html", "web/package.json", "web/package-lock.json",
    "web/tsconfig.json", "web/vite.config.ts",
    "web/desktop/main.cjs", "web/desktop/preload.cjs",
    "web/desktop/routes.cjs", "web/desktop/routes.test.js",
}
# 只同步旧版 88e31d7 中确认过的界面素材，不能按扩展名放行任意图片。
QT_ASSETS = {
    "web/src/qt/add_friend_normal.png": "6e54d497823cb7c88cd746633928427a238ea8b40cf1f2203decef1b3803a061",
    "web/src/qt/chat_icon.png": "a3e7bb250b9c25aabdc092db31365b9fc1d844590d58b83621386eb7c3995692",
    "web/src/qt/chat_icon_hover.png": "a9da6762ac8184c88d04b46586c7daaa38fab93bf6db069a5dded1b7732d8a03",
    "web/src/qt/chat_icon_press.png": "9505122f95aea728dbfe4d93369be5b7e615b3eae1f2f390b060a9ae495115b7",
    "web/src/qt/contact_list.png": "16e30a9096b11e0ca9914503bd825126c9432befc8bbaeabe3f56209af844dbb",
    "web/src/qt/contact_list_hover.png": "e7e916a7b199368267ff57f4355908f1c04f0aecb6fdcf0c067a0a265f878565",
    "web/src/qt/contact_list_press.png": "0395e9d9dacf539a6376eb546d96d07c0dd69799309a0769ee1e35aa19a81bcd",
    "web/src/qt/figure_mainwindow.jpg": "14eef6ceab649d79394d9fc4950ffd99d3e246fdc6ed33d41f5433bc2693f5c3",
    "web/src/qt/filedir.png": "1f5dd5c7961aeb020d99a379576e98164f6ca21c910085a9082c8de20a9ef506",
    "web/src/qt/head_1.jpg": "f1e9f254484f1d23fe05d9ed050716bed716f3da039c1e6757b7bcf4169b0a22",
    "web/src/qt/head_2.jpg": "c5d8da49aa9326c6ebcb14bb8cfd83903f4f0e28c998d6741f5e53c30c49721f",
    "web/src/qt/head_3.jpg": "a1195a77e9bada1e39c708cfd1a80f51a01dfa59015c985d562859a2e2c420c5",
    "web/src/qt/head_4.jpg": "90b9dd2f0a57a8d46d60314288cf9520578e9041f48316b6c6f2afd8fc370235",
    "web/src/qt/head_5.jpg": "117125a2a395fb6e8b012e29ad55e95d0a92438b104907fbb114702bfcc6a391",
    "web/src/qt/msg_chat_normal.png": "a284c9d81d1f497885e7a8301b0f756aaec54605309d2ae45d544650b50e467b",
    "web/src/qt/readed.png": "aff3b2f2a00d25c1a70249c956f1a117897738082fe5bbbbec033d1c920baa3a",
    "web/src/qt/search.png": "8668a4a02ed32f77c774510253e8f6290e858ec13f354bcc871687258a1ab778",
    "web/src/qt/settings.png": "776ccc24f6639e4ec4bc81238b70c2079b9b8a7a0d7b0346d313426651e6b6b1",
    "web/src/qt/settings_hover.png": "3c6e547cfda410a0fe2518ef997afe2a4c288d125a975b5b96364951c9babeac",
    "web/src/qt/smile.png": "3dca39a21a6e3446dc54729d41a9e34aafa8ea40d0c501e9e98c023a570bc65a",
    "web/src/qt/video_chat_normal.png": "ffd4cf3d4eb5fe9b245008ad4f494e45eb71b9607885d62b116aa8e01e41cba6",
    "web/src/qt/voice_chat_normal.png": "4e6fdf1d424769f2e1965198988355146daf18bbc8179d8cb44bb04f5951d66d",
}
CODE_DIRS = {
    "server/GateServer", "server/FileServer", "server/VerifyServer", "server/StatusServer", "server/ChatServer", "server/common",
    "tests", "tests/unit",
}


def allowed(name):
    directory, _, filename = name.rpartition("/")
    if name in WEB_FILES or name in QT_ASSETS:
        return True
    if name in SQL_FILES or name == "tests/fixtures/tcp_frames.json" or name == "CMakeLists.txt":
        return True
    if filename == "CMakeLists.txt":
        return directory in CODE_DIRS | {"server", "proto"}
    if re.search(r"secret|credential|password|passwd|private[_-]?key|^id_(rsa|ed25519)|"
                 r"^config[_.-]|^local[_.-]|localconfig|[_.-](local|private)\.", filename, re.I):
        return False
    if directory == "web/src":
        return bool(re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*\.(?:css|svg|(?:test\.)?tsx?)", filename))
    if directory not in CODE_DIRS | {"proto"}:
        return False
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*\.(cpp|h|proto)", filename):
        return False
    return (directory == "proto") == filename.endswith(".proto")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_file(path):
    """逐段检查，避免经链接读写同步目录外的文件。"""
    for part in (*reversed(path.parents), path):
        if part.is_symlink():
            raise ValueError(f"拒绝符号链接: {part}")
        if part != path and part.exists() and not part.is_dir():
            raise ValueError(f"父目录被文件占用: {part}")
    if path.exists():
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError(f"拒绝特殊文件或硬链接: {path}")


def preflight(src, size):
    for path in (src.parent.parent, src.parent, src):
        if path.is_symlink() or path.resolve() != path:
            raise ValueError(f"远端路径不符: {path}")
        if path.exists() and (not path.is_dir() or path.stat().st_uid != os.getuid()):
            raise ValueError(f"远端目录或所有者不符: {path}")
    existing = next(p for p in (src, src.parent, src.parent.parent) if p.exists())
    free = shutil.disk_usage(existing).free
    if free < RESERVE + size:
        raise ValueError("远端磁盘余量不足，需预留 20 GiB")
    return free


def replace_file(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        temp_path = Path(tmp.name)
        try:
            tmp.write(data)
            tmp.close()
            os.replace(temp_path, path)
        finally:
            temp_path.unlink(missing_ok=True)


def plan(src, previous, current):
    if not current:
        raise ValueError("拒绝空同步清单")
    changes = {"add": [], "update": [], "remove": []}
    for name in sorted(previous.keys() | current.keys()):
        if not allowed(name):
            raise ValueError("清单包含非开发路径")
        if name in QT_ASSETS and name in current and current[name] != QT_ASSETS[name]:
            raise ValueError(f"界面素材摘要不符: {name}")
        path = src / name
        check_file(path)
        if path.exists():
            if name not in previous or digest(path.read_bytes()) != previous[name]:
                raise ValueError(f"远端文件未受管理或已被修改: {name}")
            if name not in current:
                changes["remove"].append(name)
            elif current[name] != previous[name]:
                changes["update"].append(name)
        elif name in current:
            changes["add"].append(name)
    return changes


def sync(src, current, files, size, baseline=None):
    # files 为 None 表示预览。写入前检查全部冲突，删除仅限旧清单中的原始文件。
    free = preflight(src, size)
    manifest = src / MANIFEST
    check_file(manifest)
    raw = manifest.read_bytes() if manifest.exists() else b"{}"
    previous = json.loads(raw)
    if not isinstance(previous, dict) or not isinstance(current, dict):
        raise ValueError("清单格式错误")
    if files is not None and baseline != digest(raw):
        raise ValueError("预览后远端清单已变更，请重新同步")
    changes = plan(src, previous, current)
    if files is not None:
        writes = changes["add"] + changes["update"]
        if set(writes) != files.keys() or any(digest(files[n]) != current[n] for n in writes):
            raise ValueError("预览后同步计划或文件内容发生变化，请重新同步")
        for name in writes:
            replace_file(src / name, files[name])
        for name in changes["remove"]:
            (src / name).unlink()
        if previous != current:
            replace_file(manifest, json.dumps(current, sort_keys=True).encode())
    return {"src": str(src), "free": free, "baseline": digest(raw),
            "changed": previous != current or any(changes.values()), **changes}


def receive():
    import fcntl

    os.umask(0o077)
    request = json.load(sys.stdin.buffer)
    files = request.get("files")
    if files is not None:
        files = {n: base64.b64decode(v, validate=True) for n, v in files.items()}
    size = request["size"]
    if files is None:
        result = sync(SOURCE, request["hashes"], None, size)
    else:
        preflight(SOURCE, size)
        SOURCE.mkdir(parents=True, exist_ok=True)
        fd = os.open(SOURCE, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            result = sync(SOURCE, request["hashes"], files, size, request["baseline"])
        finally:
            os.close(fd)
    print(json.dumps(result))
