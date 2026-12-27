"""在私有项目目录中启动浏览器，限定输出为固定的检查项目。"""

import time


BROWSER_STEPS = [
    "两个独立浏览器上下文打开首页",
    "真实登录及双向好友备注",
    "双方联系人和当前用户身份",
    "无会话好友及备注为空时的名称",
    "从联系人资料进入对应私聊",
    "窄屏返回列表及布局",
    "退出后错误登录无旧账号信息",
    "一端断开后登录页无旧状态",
    "切换账号后清空草稿与搜索",
    "浏览器无页面异常",
]


def verify_browser(db, gate, origin, preview, work, check, sensitive):
    root = db.state.parent
    review = root / "deps/web-review"
    if review.resolve() != review or not (review / "node_modules/playwright").is_dir():
        raise RuntimeError("未安装私有 Playwright 依赖")
    screenshots = Path(tempfile.mkdtemp(dir=root / "build", prefix="review-"))
    env = dict(db.env, LIGHTCHAT_GATE_PORT=str(gate),
               PLAYWRIGHT_BROWSERS_PATH=str(review / "browsers"))
    env.pop("LD_LIBRARY_PATH", None)
    payload = {
        "origin": origin, "port": preview, "review": str(review), "screens": str(screenshots),
        "seven": db.keys["user7"], "eight": db.keys["user8"],
    }
    # 不把凭证放在命令行、测试报告或 Playwright 的错误详情里。
    result = subprocess.run(["nice", "-n", "10", "node", "--input-type=module", "-e", BROWSER_CHECKS],
                            input=json.dumps(payload).encode(), cwd=work, env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=100)
    for step, label in enumerate(BROWSER_STEPS, start=1):
        check(label, f"STEP {step}".encode() in result.stdout.splitlines())
    check("Vite 和 Chromium 正常退出", result.returncode == 0)
    sensitive.extend(value for value in db.redis("GET utoken_7\nGET utoken_8") if value)
    deadline = time.monotonic() + 8
    while db.redis("EXISTS usession_7 usession_8 uip_7 uip_8") != ["0"]:
        if time.monotonic() >= deadline:
            raise RuntimeError("浏览器结束后旧会话未清理")
        time.sleep(0.05)
    check("浏览器退出后两条会话已清理", True)
    print(f"界面截图 {screenshots}", flush=True)
