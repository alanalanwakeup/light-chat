"""从本机同步源码、构建、运行 CTest、Vitest 或查看某次运行的日志。"""

import argparse
from pathlib import Path
import subprocess
import sys

import sync_receiver
import sync_source


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for action, help_text in (("build", "同步并编译"), ("test", "同步、编译并执行 CTest"),
                              ("auth", "编译后用临时存储运行三服务鉴权回归"),
                              ("protocol", "运行单节点协议与消息持久化验收"),
                              ("websocket", "验证 WebSocket 适配、节点选择和会话隔离")):
        command = commands.add_parser(action, help=help_text)
        command.add_argument("--config", choices=["Debug", "Release"], default="Debug")
        command.add_argument("--fresh", action="store_true", help="使用新的构建目录，保留已有目录")
        if action == "test":
            command.add_argument("-R", "--filter", help="按 CTest 正则表达式筛选用例")
        if action == "websocket":
            command.add_argument("--check-idle", action="store_true",
                                 help="另等 62 秒，检查网关空闲后的首次握手")

    web = commands.add_parser("web", help="同步并构建前端，运行 Vitest")
    web.set_defaults(config="Web", fresh=True)
    logs = commands.add_parser("logs", help="读取最近一次或指定运行的日志")
    logs.add_argument("run_id", nargs="?", default="latest")
    logs.add_argument("--tail", type=int, default=80, help="显示末尾行数，默认 80")
    args = parser.parse_args(argv)
    if args.action == "logs" and not 1 <= args.tail <= 10000:
        logs.error("--tail 需在 1 到 10000 之间")
    return args


def runner_source():
    # 与同步工具共用目录校验和文件锁。
    receiver = Path(sync_receiver.__file__).read_text(encoding="utf-8")
    runner = Path(__file__).with_name("remote_runner.py").read_text(encoding="utf-8")
    return receiver + "\n" + runner + "\n"


def invoke(ssh, options, hashes):
    # 参数随标准输入发送，不拼入 Shell 命令。
    code = runner_source()
    if options["action"] in ("auth", "protocol", "websocket"):
        for name in ("storage_runner.py", "storage_checks.py", "auth_checks.py"):
            code += Path(__file__).with_name(name).read_text(encoding="utf-8") + "\n"
    if options["action"] in ("protocol", "websocket"):
        name = options["action"] + "_checks.py"
        code += Path(__file__).with_name(name).read_text(encoding="utf-8") + "\n"
    code += f"raise SystemExit(remote_main(sys.modules[__name__], {options!r}, {hashes!r}))\n"
    sys.stdout.flush()
    result = subprocess.run([*ssh, "python3 -IB -"], input=code.encode())
    return result.returncode


def main(argv):
    args = parse_args(argv)
    try:
        if args.action == "logs":
            ssh, hashes = sync_source.connect(), None
        else:
            ssh, hashes = sync_source.run(dry_run=False)
        code = invoke(ssh, vars(args), hashes)
        if code == 255:
            print("SSH 连接失败或中断", file=sys.stderr)
            return 1
        return code
    except subprocess.CalledProcessError as error:
        print(f"连接或同步失败，子进程退出码 {error.returncode}", file=sys.stderr)
    except (ValueError, OSError) as error:
        print(f"远端调用失败: {error}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    raise SystemExit(main(sys.argv[1:]))
