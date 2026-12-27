"""仅用于前台联调，读取当前 SSH 的控制信号，退出时关闭本次 Vite。"""

import http.client
import os
import select
import subprocess
import sys
import time


def preview_ready(port):
    # 同时确认静态页面和登录代理可用。使用不含账号信息的非法 JSON 检查网关。
    client = http.client.HTTPConnection(HOST, port, timeout=2)
    try:
        client.request("GET", "/")
        reply = client.getresponse()
        return (reply.status == 200 and b'id="root"' in reply.read()
                and gateway(port, b"{") == {"error": 1001})
    except (OSError, http.client.HTTPException):
        return False
    finally:
        client.close()


def wait_for_stop(stream, processes, keys, origin, *, display=print, deliveries=()):
    display(f"双节点已就绪，请在本机打开 {origin}", flush=True)
    display("回车停止并删除临时数据，最长运行 60 分钟。交互终端输入 7 或 8 并回车可查看临时口令。", flush=True)
    display("隔离收件箱不外发。交互终端输入 c 并回车查看 sample@example.invalid 的最近一封验证码。", flush=True)
    deadline = time.monotonic() + 3600
    while time.monotonic() < deadline:
        if any(proc.poll() is not None for proc in processes):
            raise RuntimeError("联调服务提前退出")
        if not select.select([stream], [], [], 1)[0]:
            continue
        command = stream.read(1)
        if not command:
            return
        # 本机入口只允许交互终端显式请求合成账号，禁止经过运行日志。
        if command in (b"7", b"8"):
            name, key = ("seven", "user7") if command == b"7" else ("eight", "user8")
            display(f"{name}@example.invalid  {keys[key]}", flush=True)
        elif command == b"c":
            code = next((code for address, code in reversed(deliveries)
                         if address == "sample@example.invalid"), None)
            display(f"sample@example.invalid  {code or '暂无邮件'}", flush=True)
    display("联调时间已到，正在关闭服务", flush=True)


def serve_preview(db, gate, file_port, origin, port, work, processes, deliveries=()):
    env = dict(db.env, LIGHTCHAT_GATE_PORT=str(gate), LIGHTCHAT_FILE_PORT=str(file_port))
    env.pop("LD_LIBRARY_PATH", None)
    command = ["nice", "-n", "10", "node", "node_modules/vite/bin/vite.js", "preview",
               "--host", HOST, "--port", str(port), "--strictPort", "--logLevel", "silent"]
    preview = subprocess.Popen(command, cwd=work, env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        deadline = time.monotonic() + 20
        while not preview_ready(port):
            if preview.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError("Vite 或网关代理启动失败")
            time.sleep(0.1)
        wait_for_stop(sys.stdin.buffer, [*processes, preview], db.keys, origin, deliveries=deliveries)
    finally:
        if preview.poll() is None:
            preview.terminate()
        try:
            preview.wait(timeout=10)
        except subprocess.TimeoutExpired:
            preview.kill()
            preview.wait()
