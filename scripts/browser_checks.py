"""在私有项目目录中启动浏览器，限定输出为固定的检查项目。"""

import secrets
import time


BROWSER_STEPS = [
    "两个独立浏览器上下文打开首页",
    "真实登录及双向好友备注",
    "双方联系人和当前用户身份",
    "无会话好友及备注为空时的名称",
    "从联系人资料进入对应私聊",
    "窄屏返回列表及布局",
    "暂扣首个 ACK 时对方已收到文本",
    "确认超时后原地重试和迟到确认",
    "双向收发后双方各显示三条消息且无重复",
    "收到两次同一消息 ID 的推送，后续按历史游标增量同步",
    "窄屏列表累计十条未读",
    "刷新重新登录后恢复未读和完整历史",
    "按十条和三条分两页同步，返回列表后未读清零",
    "浏览器心跳收到成功应答",
    "仅八号断线，七号的离线消息已获服务端确认",
    "重连后按断线前游标补拉，保留草稿且无重复消息",
    "重连后双方能继续对话，已读状态同步",
    "退出后错误登录无旧账号信息",
    "重连期间退出清空旧账号信息",
    "切换账号后清空草稿与搜索",
    "重复登录后旧浏览器收到 1021 并返回登录页，新浏览器恢复完整历史",
    "浏览器无页面异常",
]


def verify_browser(db, gate, origin, preview, work, check, sensitive, check_idle, two_nodes):
    root = db.state.parent
    review = root / "deps/web-review"
    if review.resolve() != review or not (review / "node_modules/playwright").is_dir():
        raise RuntimeError("未安装私有 Playwright 依赖")
    screenshots = Path(tempfile.mkdtemp(dir=root / "build", prefix="review-"))
    env = dict(db.env, LIGHTCHAT_GATE_PORT=str(gate),
               PLAYWRIGHT_BROWSERS_PATH=str(review / "browsers"))
    env.pop("LD_LIBRARY_PATH", None)
    marker = secrets.token_hex(12)
    sensitive.append(marker)
    messages = [marker + suffix for suffix in ("合成文本🌙", "回复\n第二行", "再次发送")]
    messages.extend(f"{marker}分页文本{index}" for index in range(10))
    messages.extend([marker + "离线文本", marker + "重连回复"])
    payload = {
        "origin": origin, "port": preview, "review": str(review), "screens": str(screenshots),
        "seven": db.keys["user7"], "eight": db.keys["user8"],
        "messages": messages, "idle": check_idle, "twoNodes": two_nodes,
    }
    # 不把凭证放在命令行、测试报告或 Playwright 的错误详情里。
    result = subprocess.run(["nice", "-n", "10", "node", "--input-type=module", "-e", BROWSER_CHECKS],
                            input=json.dumps(payload).encode(), cwd=work, env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180 if check_idle else 110)
    for step, label in enumerate(BROWSER_STEPS, start=1):
        check(label, f"STEP {step}".encode() in result.stdout.splitlines())
    if two_nodes:
        check("登录、刷新和断线重连后两个浏览器均分属不同节点",
              b"NODES OK" in result.stdout.splitlines())
    if check_idle:
        check("空闲 62 秒期间双方各收到至少三次心跳应答且原连接未断开",
              b"IDLE OK" in result.stdout.splitlines())
    check("Vite 和 Chromium 正常退出", result.returncode == 0)
    rows = db.sql("""
        SELECT sender_id, recv_id, HEX(content) FROM chat_message
        WHERE thread_id=9 ORDER BY message_id
    """, "lightchat", "lightchat_app")
    check("双方消息与数据库逐条匹配，重试只落库一次",
          rows == [("8\t7\t" if i in (1, len(messages) - 1) else "7\t8\t") + text.encode().hex().upper()
                   for i, text in enumerate(messages)])
    check("双方已读游标覆盖对方最后一条消息", db.sql("""
        SELECT rs.user_id, COUNT(m.message_id) FROM chat_thread_read_state rs
        LEFT JOIN chat_message m ON m.thread_id = rs.thread_id AND m.recv_id = rs.user_id
            AND m.message_id > rs.last_read_message_id
        WHERE rs.thread_id=9 GROUP BY rs.user_id ORDER BY rs.user_id
    """, "lightchat", "lightchat_app") == ["7\t0", "8\t0"])
    sensitive.extend(value for value in db.redis("GET utoken_7\nGET utoken_8") if value)
    deadline = time.monotonic() + 8
    while db.redis("EXISTS usession_7 usession_8 uip_7 uip_8") != ["0"]:
        if time.monotonic() >= deadline:
            raise RuntimeError("浏览器结束后旧会话未清理")
        time.sleep(0.05)
    check("浏览器退出后两条会话已清理", True)
    print(f"界面截图 {screenshots}", flush=True)
