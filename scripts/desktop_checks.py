"""用已校验的 Electron 运行时打包，并从 Linux 发行包启动双节点验收。"""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import zipfile


ELECTRON = "45.8.2"
# 来自 npm 官方 electron 同版本包中的 checksums.json。
RUNTIMES = {
    "linux": "fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3",
    "win32": "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3",
}
ENTRY_FILES = ("main.cjs", "routes.cjs", "preload.cjs")


def file_hash(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def pack_desktop(deps, work, target, platform):
    runtime = deps / f"electron-v{ELECTRON}-{platform}-x64.zip"
    if runtime.resolve() != runtime or file_hash(runtime) != RUNTIMES[platform]:
        raise ValueError(f"Electron {platform} 运行包路径或摘要不符")
    suffix = ".exe" if platform == "win32" else ""
    binary = "LightChat" + suffix
    package = {"name": "lightchat", "productName": "LightChat", "main": "main.cjs",
               "version": json.loads((work / "package.json").read_bytes())["version"]}
    app = "resources/app/"
    with zipfile.ZipFile(runtime) as src, zipfile.ZipFile(target, "x", zipfile.ZIP_DEFLATED, compresslevel=1) as dst:
        for info in src.infolist():
            if info.filename == "resources/default_app.asar" or info.is_dir():
                continue
            name = binary if info.filename == "electron" + suffix else info.filename
            entry = zipfile.ZipInfo(name)
            entry.external_attr = info.external_attr
            entry.compress_type = zipfile.ZIP_DEFLATED
            with src.open(info) as reader, dst.open(entry, "w") as writer:
                shutil.copyfileobj(reader, writer, 1024 * 1024)
        dst.writestr(app + "package.json", json.dumps(package))
        for name in ENTRY_FILES:
            dst.write(work / "desktop" / name, app + name)
        dst.write(work / "src/qt/chat_icon_press.png", app + "icon.png")
        dst.write(work / "dist/index.html", app + "dist/index.html")
        for asset in sorted((work / "dist/assets").iterdir()):
            if not re.fullmatch(r"[\w-]+\.(js|css|png|jpg|svg)", asset.name):
                raise ValueError("前端构建产物不在桌面资源清单内")
            dst.write(asset, app + "dist/assets/" + asset.name)

    with zipfile.ZipFile(target) as bundle:
        required = {binary, "LICENSE", "LICENSES.chromium.html", app + "dist/index.html", app + "package.json"}
        if not required.issubset(bundle.namelist()) or bundle.testzip() is not None:
            raise ValueError("桌面包文件不完整")
        if platform == "linux":
            output = work / "unpacked"
            output.mkdir()
            for info in bundle.infolist():
                path = Path(bundle.extract(info, output))
                if (info.external_attr >> 16) & 0o111:
                    path.chmod(0o700)


def check_desktop(root, bin_dir, log, options, work):
    deps = root / "deps/desktop"
    if deps.resolve() != deps:
        raise ValueError("拒绝重定向桌面依赖目录")
    os.nice(10)
    output = work / "packages"
    output.mkdir()
    for platform in RUNTIMES:
        log(f"打包 {platform} x64，Electron {ELECTRON}")
        pack_desktop(deps, work, output / f"LightChat-{platform}-x64.zip", platform)
    if options["test_no_sandbox"]:
        log("仅本轮隔离联调禁用 Chromium 沙箱，发行包不含该选项")
    code = run_integration(root, bin_dir, log, {**options, "work": work})
    if not code:
        dest = Path(tempfile.mkdtemp(dir=root / "build", prefix="desktop-"))
        screenshots = Path(tempfile.mkdtemp(dir=root / "build", prefix="review-"))
        for name in ("login.png", "chat.png"):
            (work / name).rename(screenshots / name)
        log(f"界面截图 {screenshots}")
        for package in sorted(output.iterdir()):
            artifact = package.rename(dest / package.name)
            log(f"SHA256 {file_hash(artifact)}  {artifact}")
    return code


DESKTOP_STEPS = (
    "离线启动，核对登录、注册、忘记密码和演示聊天窗口尺寸与滚动范围",
    "退出演示返回登录页并关闭最后一个窗口",
    "七号从程序旁读取端口，八号使用参数，分别进入两个节点",
    "七号发送，八号实时收到",
    "八号回复，双方历史一致",
    "关闭已登录的七号窗口，桌面进程正常退出",
    "重开同一份客户端先显示登录页，重新登录后两条历史顺序正确",
    "主动退出回到登录页，两个客户端正常退出且无页面异常",
)


def verify_desktop(db, gate, file_port, options, check, sensitive):
    root, work = db.state.parent, options["work"]
    review = root / "deps/web-review"
    display = root / "deps/desktop/xvfb/usr/bin"
    for path in (review / "node_modules/playwright", display / "xvfb-run", display / "Xvfb"):
        if path.resolve() != path or not path.exists():
            raise RuntimeError("请先准备私有 Playwright 和 Xvfb")
    messages = ["周六见", "好，上午见"]
    sensitive.extend(messages)
    payload = {
        "app": str(work / "unpacked/LightChat"), "review": str(review),
        "gate": gate, "filePort": file_port, "messages": messages,
        "seven": db.keys["user7"], "eight": db.keys["user8"],
        "testNoSandbox": options["test_no_sandbox"], "screens": str(work),
    }
    env = dict(db.env, PATH=str(display) + ":" + db.env["PATH"])
    env.pop("LD_LIBRARY_PATH", None)
    command = ["nice", "-n", "10", "xvfb-run", "-a", "-s", "-screen 0 1440x1080x24",
               "node", "--input-type=module", "-e", DESKTOP_CHECKS]
    # 账号和消息只通过标准输入传递。截取步骤编号，不回显子进程输出。
    with subprocess.Popen(command, cwd=work, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, start_new_session=True) as proc:
        try:
            stdout, _ = proc.communicate(json.dumps(payload).encode(), timeout=180)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            raise RuntimeError("桌面联调超时") from None
    steps = stdout.splitlines()
    for number, label in enumerate(DESKTOP_STEPS, 1):
        check(label, steps[number - 1:number] == [f"STEP {number}".encode()])
    check("桌面联调退出码正常且步骤完整", proc.returncode == 0 and len(steps) == len(DESKTOP_STEPS))
    check("数据库仅有两条跨节点消息", db.sql(
        "SELECT sender_id,recv_id,content FROM chat_message WHERE thread_id=9 ORDER BY message_id", "lightchat"
    ) == [f"7\t8\t{messages[0]}", f"8\t7\t{messages[1]}"])
