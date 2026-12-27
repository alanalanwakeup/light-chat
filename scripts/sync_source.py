"""将本地 LightChat 开发文件单向同步到 wnds-server。"""

import argparse
import base64
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys

import sync_receiver as receiver


REPO = Path(__file__).resolve().parents[1]
USER = receiver.SOURCE.parts[2]
SECRET = re.compile(
    rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_)[\w]{20,}|"
    rb"\b(?:passwd|password|secret|token|api_key|pwd)\s*=\s*['\"][^'\"\r\n]+['\"]", re.I
)


def check_content(name, data):
    if name in receiver.QT_ASSETS:
        if receiver.digest(data) != receiver.QT_ASSETS[name]:
            raise ValueError(f"界面素材摘要不符: {name}")
    elif b"\0" in data or SECRET.search(data):
        raise ValueError(f"拒绝二进制或疑似包含凭证的文件: {name}")


def snapshot(repo):
    # 本地可能尚无提交。既要带上新增文件，也要跳过已从工作树移除的文件。
    paths = subprocess.check_output([
        "git", "ls-files", "-z", "--cached", "--others", "--exclude-standard",
        "--", "CMakeLists.txt", "server", "proto", "tests", "sql", "web",
    ], cwd=repo)
    files = {}
    for name in sorted(set(paths.decode("utf-8").split("\0"))):
        if not receiver.allowed(name):
            continue
        path = repo / name
        for part in (path, *path.parents):
            if part == repo:
                break
            if part.is_symlink() or part.is_junction():
                raise ValueError(f"拒绝本地链接: {name}")
        if not path.exists():
            continue
        receiver.check_file(path)
        data = path.read_bytes()
        check_content(name, data)
        files[name] = data
    if not files:
        raise ValueError("未找到开发文件，已停止同步")
    return files


def ssh_command(host):
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]*", host):
        raise ValueError("LIGHTCHAT_SSH_HOST 只接受主机名或 IPv4 地址")
    return [
        "ssh", "-T", "-i", str(Path.home() / ".ssh/id_ed25519"),
        "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "ForwardAgent=no",
        "-o", "StrictHostKeyChecking=yes", "-o", "UpdateHostKeys=no",
        "-o", "ConnectTimeout=8", "-o", "ClearAllForwardings=yes", "-l", USER, host,
    ]


def configured_host():
    if "LIGHTCHAT_SSH_HOST" in os.environ:
        return os.environ["LIGHTCHAT_SSH_HOST"]
    return subprocess.check_output([
        "git", "config", "--local", "--default", "wnds-server", "--get", "lightchat.sshHost",
    ], cwd=REPO, text=True).strip()


def connect():
    command = ssh_command(configured_host())
    if subprocess.check_output([*command, "whoami"]).decode().strip() != USER:
        raise ValueError("远端身份不符")
    return command


def transfer(ssh, request):
    code = Path(receiver.__file__).read_text(encoding="utf-8") + "\nreceive()\n"
    result = subprocess.check_output(
        [*ssh, "python3 -IB -c " + shlex.quote(code)], input=json.dumps(request).encode()
    )
    report = json.loads(result)
    if report["src"] != receiver.SOURCE.as_posix():
        raise ValueError("远端同步目录不符")
    return report


def run(dry_run):
    files = snapshot(REPO)
    request = {
        "hashes": {n: receiver.digest(data) for n, data in files.items()},
        "size": sum(map(len, files.values())),
    }
    ssh = connect()
    report = transfer(ssh, request)
    print(f"远端 {report['src']}，可用 {report['free'] / 1024**3:.1f} GiB，本地 {len(files)} 个文件")
    for key, label in (("add", "新增"), ("update", "修改"), ("remove", "移除")):
        for name in report[key]:
            print(label, name)
    writes = report["add"] + report["update"]
    if not report["changed"]:
        print("没有变化")
    elif dry_run:
        print("仅预览，未写入")
    else:
        request["baseline"] = report["baseline"]
        request["files"] = {n: base64.b64encode(files[n]).decode() for n in writes}
        transfer(ssh, request)
        print(f"同步完成，写入 {len(writes)} 个，移除 {len(report['remove'])} 个")
    return ssh, request["hashes"]


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="查看变更，不创建目录或写文件")
    try:
        run(parser.parse_args().dry_run)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        # CalledProcessError 包含整段接收端命令，不将它写入日志。
        detail = f"子进程退出码 {error.returncode}" if isinstance(error, subprocess.CalledProcessError) else error
        sys.exit(f"同步失败: {detail}")
