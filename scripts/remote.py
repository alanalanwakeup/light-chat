"""同步源码，在远端构建、联调、运行回归或查看日志。"""

import argparse
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading

import sync_receiver
import sync_source


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for action, help_text in (("build", "同步并编译"), ("test", "同步、编译并执行 CTest"),
                              ("auth", "编译后用临时存储运行三服务鉴权回归"),
                              ("protocol", "运行单节点协议与消息持久化验收"),
                              ("cluster", "运行双节点分配、跨节点私聊和重复登录验收"),
                              ("websocket", "验证 WebSocket 适配、节点选择和会话隔离"),
                              ("browser", "构建前后端并在隔离浏览器中验证登录和会话")):
        command = commands.add_parser(action, help=help_text)
        command.add_argument("--config", choices=["Debug", "Release"], default="Debug")
        command.add_argument("--fresh", action="store_true", help="使用新的构建目录，保留已有目录")
        if action == "browser":
            command.add_argument("--two-nodes", action="store_true",
                                 help="启动两个聊天节点并核对两个浏览器的 WebSocket 路径")
            command.add_argument("--tunnel", action="store_true",
                                 help="通过本机 SSH 回环转发验证浏览器访问")
            command.add_argument("--check-idle", action="store_true",
                                 help="另等 62 秒，验证双账号空闲心跳与连接保活")
        if action == "test":
            command.add_argument("-R", "--filter", help="按 CTest 正则表达式筛选用例")
        if action == "websocket":
            command.add_argument("--check-idle", action="store_true",
                                 help="另等 62 秒，检查网关空闲后的首次握手")

    desktop = commands.add_parser("desktop", help="打包 Windows 和 Linux x64 客户端并在 Linux 上双节点验收")
    desktop.set_defaults(config="Release", two_nodes=True)
    desktop.add_argument("--fresh", action="store_true", help="另建空的 Release 构建目录")
    desktop.add_argument("--test-no-sandbox", action="store_true",
                         help="仅用于不支持 Chromium 沙箱的隔离测试环境，不写入发行包")

    serve = commands.add_parser("serve", help="在本机回环地址打开双节点测试环境，回车停止")
    serve.set_defaults(config="Release", two_nodes=True)
    serve.add_argument("--fresh", action="store_true", help="另建空的 Release 构建目录")
    verify = commands.add_parser("verify", help="全新 Release 构建，串行验收存储、协议和浏览器")
    verify.set_defaults(config="Release", fresh=True)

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
    action = options["action"]
    suites = ("protocol", "websocket", "cluster", "browser")
    if action in (*suites, "auth", "verify", "serve", "desktop"):
        for name in ("storage_runner.py", "storage_checks.py", "auth_checks.py"):
            code += Path(__file__).with_name(name).read_text(encoding="utf-8") + "\n"
    if action in ("auth", "browser", "verify", "serve", "desktop"):
        code += Path(__file__).with_name("mail_checks.py").read_text(encoding="utf-8") + "\n"
    if action == "serve":
        code += Path(__file__).with_name("serve_preview.py").read_text(encoding="utf-8") + "\n"
    if action == "desktop":
        script = Path(__file__).with_name("desktop_checks.mjs").read_text(encoding="utf-8")
        code += f"DESKTOP_CHECKS = {script!r}\n"
        code += Path(__file__).with_name("desktop_checks.py").read_text(encoding="utf-8") + "\n"
    if action in ("browser", "verify"):
        script = Path(__file__).with_name("browser_checks.mjs").read_text(encoding="utf-8")
        code += f"BROWSER_CHECKS = {script!r}\n"
    for suite in suites:
        if action in (suite, "verify"):
            name = suite + "_checks.py"
            code += Path(__file__).with_name(name).read_text(encoding="utf-8") + "\n"
    code += f"raise SystemExit(remote_main(sys.modules[__name__], {options!r}, {hashes!r}))\n"
    sys.stdout.flush()
    if action == "serve":
        return run_foreground(ssh, code.encode())
    result = subprocess.run([*ssh, "python3 -IB -"], input=code.encode())
    return result.returncode


def serve_input(line, interactive):
    if not line:
        return b""
    if interactive and line in ("7", "8", "c"):
        return line.encode()
    return None


def run_foreground(ssh, code):
    # 只执行指定长度的脚本，标准输入余下的字节用作控制信号。关闭管道即停止。
    command = f"python3 -IB -c 'import sys; exec(sys.stdin.buffer.read({len(code)}))'"
    interactive = sys.stdin.isatty() and sys.stdout.isatty()
    with subprocess.Popen([*ssh, command], stdin=subprocess.PIPE) as process:
        process.stdin.write(code)
        process.stdin.flush()

        def relay():
            try:
                while True:
                    # 直接读取文件描述符，远端提前退出时不阻塞解释器关闭。
                    line = os.read(sys.stdin.fileno(), 4096).decode(errors="replace").strip()
                    signal = serve_input(line, interactive)
                    if signal is None:
                        continue
                    if not signal:
                        break
                    process.stdin.write(signal)
                    process.stdin.flush()
            except (OSError, ValueError):
                pass
            finally:
                process.stdin.close()

        threading.Thread(target=relay, daemon=True).start()
        try:
            return process.wait()
        except KeyboardInterrupt:
            process.stdin.close()
            return process.wait()


def serve_tunnel(ssh):
    probe = ("python3 -IB -c 'import socket; s=socket.socket(); "
             's.bind(("127.0.0.1",0)); print(s.getsockname()[1])\'')
    preview = int(subprocess.check_output([*ssh, probe]))
    if not 1024 <= preview <= 65535:
        raise ValueError("预览端口无效")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        local = sock.getsockname()[1]
    command = ssh.copy()
    command[command.index("ClearAllForwardings=yes")] = "ExitOnForwardFailure=yes"
    command[1:1] = ["-L", f"127.0.0.1:{local}:127.0.0.1:{preview}"]
    return command, (local, preview)


def browser_tunnel(ssh):
    # Chromium 也在远端。经本机的临时回环端口访问 Vite，两条转发随本次 SSH 一起退出。
    probe = ("python3 -IB -c 'import socket; a,b=socket.socket(),socket.socket(); "
             'a.bind(("127.0.0.1",0)); b.bind(("127.0.0.1",0)); '
             "print(a.getsockname()[1],b.getsockname()[1])'")
    entry, preview = map(int, subprocess.check_output([*ssh, probe]).split())
    if not (1024 <= entry <= 65535 and 1024 <= preview <= 65535 and entry != preview):
        raise ValueError("浏览器验收端口无效")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        local = sock.getsockname()[1]
    command = ssh.copy()
    command[command.index("ClearAllForwardings=yes")] = "ExitOnForwardFailure=yes"
    command[1:1] = ["-L", f"127.0.0.1:{local}:127.0.0.1:{preview}",
                    "-R", f"127.0.0.1:{entry}:127.0.0.1:{local}"]
    return command, (entry, preview)


def main(argv):
    args = parse_args(argv)
    try:
        if args.action == "logs":
            ssh, hashes = sync_source.connect(), None
        else:
            ssh, hashes = sync_source.run(dry_run=False)
        if args.action == "verify" or (args.action == "browser" and args.tunnel):
            ssh, args.ports = browser_tunnel(ssh)
        if args.action == "serve":
            ssh, args.ports = serve_tunnel(ssh)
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
