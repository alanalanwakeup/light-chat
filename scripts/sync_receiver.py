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
}
CODE_DIRS = {
    "server/GateServer", "server/StatusServer", "server/ChatServer", "server/common",
    "tests", "tests/unit",
}


def allowed(name):
    directory, _, filename = name.rpartition("/")
    if name in WEB_FILES:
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
