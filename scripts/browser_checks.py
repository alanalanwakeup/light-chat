"""在私有项目目录中启动浏览器，限定输出为固定的检查项目。"""

import secrets
import time


BROWSER_STEPS = [
    "两个独立浏览器上下文打开首页",
    "真实登录及双向好友备注",
    "输入保留本地过滤，改词后迟到的好友应答不覆盖未命中结果",
    "查询本人提示，数字 ID 优先于编号，陌生人只展示公开资料",
    "申请预填验证消息和备注，取消后重新打开，超长与写库失败均保留表单",
    "修改验证消息后按回车重试，确认成功才关闭表单",
    "按带前导零的编号找到已有好友并跳转到备注对应的私聊",
    "资料页区分双方备注与公开名字，显示性别和 LightChat ID",
    "无会话好友的空备注回退与未知性别",
    "拒绝空白和超长备注，修改后联系人与资料同步且对方不变",
    "从资料进入私聊时标题和列表使用新备注",
    "窄屏 Esc 取消，清空两项后确认使用默认消息和备注",
    "窄屏从联系人查找陌生人和好友，跳转后清空搜索",
    "窄屏按 Esc 取消备注编辑、返回列表及布局",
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
    "七号重新登录后仍能看到自己修改的备注",
    "十号与七号没有会话，单向好友无法发起私聊或修改备注",
    "十号查找单向好友不跳转，查找七号发起首次私聊，资料页复用同一会话",
    "七号在线收到首条消息，保留原会话及草稿，新会话未读为一",
    "首次私聊的双方能互相回复，历史和推送合并后无重复",
    "十号登录收到八号验证消息，单向关系仍待处理且不包含对方备注",
    "在线收到通知，私聊和草稿不变，长名字不挤掉提示文字",
    "窄屏资料页重复申请更新原提示，关闭后仍可返回原私聊继续编辑",
    "两次 1011 仅含公开字段和对应验证消息",
    "展开两组时合并十一人，七号已添加，八号单向待处理，角标为十",
    "重复在线申请更新窄屏详情，关闭提示不清除角标",
    "刷新登录后续页仍为最新消息，退出和换号清空申请",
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
    first_messages = [marker + "首次来信", marker + "首次回复"]
    # 只改本轮临时库，十号和七号互为好友，十号单方保留八号。
    # 十号先有十位申请人，八号的申请落在第二页。七号的双向关系覆盖旧待处理状态。
    fixtures = ",".join(f"({uid},'样本{uid}','sample{uid}','sample{uid}@example.invalid','','','')"
                        for uid in range(20, 29))
    db.sql(f"""
        INSERT INTO user (uid,name,lightchat_id,email,pwd,icon,`desc`)
        VALUES (11,'十一号','00000008','eleven@example.invalid','','','');
        INSERT INTO user (uid,name,lightchat_id,email,pwd,icon,`desc`) VALUES {fixtures};
        INSERT INTO friend_apply (from_uid,to_uid,descs,request_remark) VALUES (7,10,'你好','旧备注');
        INSERT INTO friend_apply (from_uid,to_uid,descs,request_remark)
        SELECT uid,10,'请求添加你为好友','旧备注' FROM user WHERE uid BETWEEN 20 AND 28 ORDER BY uid;
        INSERT INTO friend (self_id,friend_id) VALUES (10,8);
        UPDATE user SET sex=1 WHERE uid=7;
        UPDATE user SET sex=2 WHERE uid=8;
        DELIMITER $$
        CREATE TRIGGER reject_sample BEFORE INSERT ON friend_apply FOR EACH ROW
        BEGIN
            IF NEW.descs='模拟写入失败' THEN
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';
            END IF;
        END$$
        DELIMITER ;
    """, "lightchat")
    payload = {
        "origin": origin, "port": preview, "review": str(review), "screens": str(screenshots),
        "seven": db.keys["user7"], "eight": db.keys["user8"], "ten": db.keys["user10"],
        "firstMessages": first_messages,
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
    check("只有修改者的备注改变，取消编辑不写库", db.sql("""
        SELECT self_id,friend_id,remark FROM friend
        WHERE (self_id,friend_id) IN ((7,8),(8,7)) ORDER BY self_id
    """, "lightchat", "lightchat_app") == ["7\t8\t同桌 🌙", "8\t7\t乙"])
    check("重发只更新原申请，只新增两条记录且不自动加好友", db.sql("""
        SELECT COUNT(*) FROM friend_apply;
        SELECT from_uid,to_uid,descs,request_remark,status FROM friend_apply
        WHERE (from_uid,to_uid) IN ((7,11),(8,10)) ORDER BY from_uid;
        SELECT COUNT(*) FROM friend WHERE (self_id,friend_id) IN ((7,11),(11,7),(8,10));
    """, "lightchat", "lightchat_app") == ["12", "7\t11\t你好 🌙\t同桌\t0", "8\t10\t第二次申请\t私人备注\t0", "0"])
    check("新增且仅新增七号和十号的一条私聊", db.sql("""
        SELECT user1_id, user2_id FROM private_chat ORDER BY thread_id
    """, "lightchat", "lightchat_app") == ["7\t8", "7\t10"])
    check("新会话的首条消息与回复各入库一次", db.sql("""
        SELECT m.sender_id, m.recv_id, HEX(m.content)
        FROM chat_message m JOIN private_chat p ON p.thread_id=m.thread_id
        WHERE p.user1_id=7 AND p.user2_id=10 ORDER BY m.message_id
    """, "lightchat", "lightchat_app") == [
        pair + text.encode().hex().upper()
        for pair, text in zip(["10\t7\t", "7\t10\t"], first_messages, strict=True)])
    sensitive.extend(value for value in db.redis("GET utoken_7\nGET utoken_8\nGET utoken_10") if value)
    deadline = time.monotonic() + 8
    while db.redis("EXISTS usession_7 usession_8 usession_10 uip_7 uip_8 uip_10") != ["0"]:
        if time.monotonic() >= deadline:
            raise RuntimeError("浏览器结束后旧会话未清理")
        time.sleep(0.05)
    check("浏览器退出后三个账号的会话已清理", True)
    print(f"界面截图 {screenshots}", flush=True)
