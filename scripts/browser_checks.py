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
    "主动退出无断线提示，随后错误登录无旧账号信息",
    "重连期间退出清空旧账号信息且不报断线",
    "切换账号后清空草稿与搜索",
    "重复登录后旧浏览器收到 1021 并提示账号已在别处登录，新浏览器恢复完整历史",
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
    "桌面验证窗口按公开名字预填，取消及 Esc 不改变待处理数",
    "窄屏验证失败保留输入和待处理数，重试后进入联系人资料",
    "通过后双处角标同步减少，已有联系人不重复，1014 只返回本方备注",
    "通过后显示确认消息，两个导航角标对齐且分别为 1 和 9，后台历史与 1014 一致",
    "申请人在线收到 1015，搜索词不变，列表显示本方备注和一条未读",
    "反向申请同步为已添加，待处理角标消失，未收到对方备注",
    "通过人刷新后保留备注和一条未读，续页恢复已添加状态",
    "申请人重新登录只看到自己的备注，确认消息未读",
    "双方从联系人打开同一私聊，初始消息顺序和方向正确，读后角标消失",
    "退出和换号清空申请",
    "删除方搜索后已发申请，保留方仍能读原私聊但不能发送",
    "失效资料页手动打开重新添加，公开名字和旧备注分开，取消不提交",
    "窄屏写库失败保留输入，重试后仍为单向关系和旧备注",
    "在线通过后双方恢复各自备注、原私聊编号和已读位置",
    "原未读与新消息一起计数，历史只显示一次，保留方原草稿仍能发出",
    "删除确认默认取消，回车和 Esc 均保留联系人及未读",
    "删除写库失败保留关系和未读，原备注仍可修改",
    "窄屏删除成功，1044 匹配本方和目标，联系人、私聊及角标消失",
    "保留方重新打开原私聊仍能查看历史，但不能发信或修改备注",
    "删除方重新登录后通讯录和会话列表仍不含已删除联系人",
    "个人信息按原版显示，取消编辑不提交且资料不变",
    "空白、超长名字和资料写入失败均可在原窗口修正",
    "修改名字只提交名字，资料页和齿轮菜单同步更新",
    "窄屏可将性别改为未知再改为女，原会话草稿和新署名正确",
    "好友刷新公开资料看到新名字和性别，原备注仍在",
    "改名账号重新登录后名字和性别保留，ID 与两个账号的备注不变",
    "LightChat ID 取消、格式校验和同值保存均不改变修改日期",
    "ID 占用可重试，格式化保存后窄屏只读并提示下次日期",
    "好友刷新保留备注，旧 ID 未命中，新 ID 进入原私聊并保留历史",
    "本人重新登录后保留新 ID、下次日期、好友备注和历史",
    "注册页校验邮箱，获取后开始倒计时，响应不含验证码",
    "窄屏忘记密码页显示拒收及成功提示，不回填验证码",
    "倒计时十秒后可重发，修改邮箱清空旧输入，返回登录仍可用",
    "注册表单校验名字和确认密码，窄屏两处口令可独立显隐",
    "错误验证码清空后可重试，写库失败保留表单",
    "回车提交成功，等待五秒回到登录页，只有邮箱预填",
    "新账号登录后没有会话，个人信息与注册的随机 ID、头像一致",
    "重置表单核对 ID 和新密码，窄屏可收码并切换显隐",
    "身份不匹配保留表单，改正后回车重置并主动返回登录",
    "旧口令被拒绝，新口令可登录，名字与 ID 保持不变",
    "头像预览、坏图、五种扩展名、拖动、缩放和取消均不上传",
    "窄屏 JPEG 转方形 PNG，四角保留，上传失败不修改本人头像",
    "重试只保存一次，资料、侧栏和预览立即显示新头像",
    "重新登录后头像地址、名字、ID 和性别保持一致",
    "资料、联系人、会话和多条消息共享同一张已解码的好友头像",
    "好友重新登录时携带缓存标记，权限通过后收到 304 并显示原图",
    "换图后刷新资料，缺图时显示默认图，重新打开私聊可重试并显示新图",
    "本人重新登录后侧栏、消息、资料与预览共用新图，两个账号分别请求",
    "多选附件和取消不改草稿，图片按比例缩放，文件大小与顺序正确",
    "窄屏切换私聊隔离草稿，重新打开后可移除并再次选择相同附件",
    "忽略路径，拖入空文件和坏图时保留有效附件，移除后恢复文字发送且无文件请求",
    "分块上传首块已写但应答丢失，重试从服务端确认的进度开始",
    "窄屏切换私聊保留进度，另一附件独立上传，末块丢失应答后可以重试",
    "已完成时不重复传输，手动上传不发送，移除单个附件保留文字",
    "同时发送文字和两个文件，自动上传图片，双方均按文件气泡显示",
    "丢失首份文件确认后重试，仅重发消息，两端各保留一份并更新会话摘要",
    "两端重新登录后恢复文件历史，窄屏显示完整且不展示原始 JSON",
    "接收方下载在线收到的图片，浏览器建议名和字节与原图一致",
    "重看历史时另存为可取消，按已写入字节显示进度，下载中不能重复启动",
    "第二块失败不改已有文件，窄屏从已保存位置重试并逐字节核对",
    "再次下载重新选择保存位置并从头读取，原有连接不变",
    "上传已写入第二块但未确认时暂停，继续先初始化，再按服务端实际位置传末块",
    "暂停下载时保留原文件，返回私聊后从已写位置继续，不重复写入或选择保存位置",
    "桌面登录显示空会话和未打开的文字预览，只请求当前会话的历史",
    "窄屏登录同时显示三个会话的文字、文件名与时间，没有历史或已读请求",
    "停在列表重连时用离线文字更新文件预览，打开后才补取历史并确认已读",
    "四十五条记录分五页同步，窄屏重新登录后只渲染最近二十条并停在底部",
    "上滚分两批补全长文字和文件，气泡保持原位，顶部重复滚动不请求历史",
    "阅读旧消息时收到推送不跳到底部，回到底部补齐已读，再次来信跟随",
    "桌面切换后重开首屏恢复二十条，前插后仍保留草稿和阅读位置",
    "窄屏多会话合计一百条未读，筛选和切到桌面联系人仍显示 99+",
    "读完两条的会话后总数回到 98，退出后清空",
    "普通断线后五次重连失败，窄屏登录页面只提示连接已断开",
    "浏览器无页面异常",
]


def verify_browser(db, gate, file_port, origin, preview, work, check, sensitive, inbox, check_idle, two_nodes):
    root = db.state.parent
    review = root / "deps/web-review"
    if review.resolve() != review or not (review / "node_modules/playwright").is_dir():
        raise RuntimeError("未安装私有 Playwright 依赖")
    screenshots = Path(tempfile.mkdtemp(dir=root / "build", prefix="review-"))
    env = dict(db.env, LIGHTCHAT_GATE_PORT=str(gate), LIGHTCHAT_FILE_PORT=str(file_port),
               PLAYWRIGHT_BROWSERS_PATH=str(review / "browsers"))
    env.pop("LD_LIBRARY_PATH", None)
    marker = secrets.token_hex(12)
    eleven = secrets.token_hex(24)
    twenty = secrets.token_hex(24)
    signup = secrets.token_hex(7)
    reset = secrets.token_hex(6) + "!@"
    sensitive.extend([signup, reset])
    sensitive.extend([marker, eleven, twenty, "明天见", "到时联系", "再联系", "旧消息甲", "旧消息乙", "保留草稿", "收到回复", "明天再看"])
    messages = [marker + suffix for suffix in ("合成文本🌙", "回复\n第二行", "再次发送")]
    messages.extend(f"{marker}分页文本{index}" for index in range(10))
    # 两条回复会同时出现在窄屏列表里，短句和长句分别核对完整显示和省略。
    messages.extend([marker + "离线文本", "刚连上，收到了"])
    first_messages = [marker + "首次来信", "周六下午两点在图书馆门口见，我把上次那本书带上。"]
    sensitive.extend([messages[-1], first_messages[-1]])
    # 私聊 12 已有十条记录。双方再轮流发送 35 条，最后两条用于检查上滚时的推送。
    history = [
        "照片是在哪儿拍的？", "城西的湖边，上周日去的。", "那边现在能骑车吗？", "可以，沿湖有条小路。",
        "周六去一趟？", "周六上午有空。", "我来看看路线。", "最好从北门进。", "北门近一点。", "带相机吗？",
        "带上吧，湖边能看见水鸟。", "那我带长焦。", "我把路线记下来了。", "发来看看。",
        "从北门进去沿着湖岸往东走，到第一个岔路口转弯。\n" + "穿过小桥就能看到观景台，路边有一排木椅。" * 8,
        "这段路我好像走过。", "上次去的时候桥还在修。", "现在已经修好了。", "那就按这条路走。", "要不要早一点出发？",
        "七点怎么样？", "那会儿天已经亮了。", "人少，拍照也方便。", "好，我先查一下公交。",
        "车站就在北门旁边。", "那我坐第一班车过去。", "记得带水。", "我还会带点面包。", "我带两杯咖啡。",
        "要不要带个野餐垫？", "可以，湖边有草地。", "我找找上次那张。", "天气预报说周六晴天。",
        "正好能拍日出后的湖面。", "那就周六早上七点见。", "还有，别忘了带三脚架。", "我把备用电池也装好了。",
    ]
    sensitive.extend(history)
    # 只改本轮临时库，十号和七号互为好友，十号单方保留八号。
    # 十号先有十位申请人，八号的申请落在第二页。七号的双向关系覆盖旧待处理状态。
    fixtures = ",".join(f"({uid},'样本{uid}','sample{uid}','sample{uid}@example.invalid','','','')"
                        for uid in range(20, 29))
    # 二十号在窄屏登录时有 100 条未读，只读完第二个会话后剩 98 条。
    unread = ",".join(["(13,21,20,'明天见',2)"] * 98 + ["(14,22,20,'到时联系',2)"] * 2)
    db.sql(f"""
        INSERT INTO user (uid,name,lightchat_id,email,pwd,icon,`desc`)
        VALUES (11,'十一号','00000008','eleven@example.invalid','{eleven}','','');
        -- 七号和十一号互为好友，七号留一条未读。由浏览器确认删除后核对双方可见范围。
        INSERT INTO friend (self_id,friend_id,remark,status,deleted_at)
        VALUES (7,11,'旧备注',1,NULL),(11,7,'老同学',1,NULL);
        INSERT INTO chat_thread (thread_id) VALUES (12);
        INSERT INTO private_chat (thread_id,user1_id,user2_id) VALUES (12,7,11);
        INSERT INTO chat_message (message_id,thread_id,sender_id,recv_id,content,status)
        VALUES (1,12,7,11,'旧消息甲',2),(2,12,11,7,'旧消息乙',2);
        INSERT INTO chat_thread_read_state (user_id,thread_id,last_read_message_id) VALUES (7,12,1),(11,12,2);
        INSERT INTO user (uid,name,lightchat_id,email,pwd,icon,`desc`) VALUES {fixtures};
        UPDATE user SET pwd='{twenty}' WHERE uid=20;
        INSERT INTO friend (self_id,friend_id,remark)
        VALUES (20,21,'小雨'),(21,20,''),(20,22,'小林'),(22,20,'');
        INSERT INTO chat_thread (thread_id) VALUES (13),(14);
        INSERT INTO private_chat (thread_id,user1_id,user2_id) VALUES (13,20,21),(14,20,22);
        INSERT INTO chat_message (thread_id,sender_id,recv_id,content,status) VALUES {unread};
        INSERT INTO chat_thread_read_state (user_id,thread_id) VALUES (20,13),(20,14);
        INSERT INTO friend_apply (from_uid,to_uid,descs,request_remark) VALUES (7,10,'你好','旧备注'),(10,8,'反向申请','反向备注');
        INSERT INTO friend_apply (from_uid,to_uid,descs,request_remark)
        SELECT uid,10,'请求添加你为好友','旧备注' FROM user WHERE uid BETWEEN 20 AND 28 ORDER BY uid;
        INSERT INTO friend (self_id,friend_id) VALUES (10,8);
        UPDATE user SET sex=1 WHERE uid=7;
        UPDATE user SET sex=2 WHERE uid=8;
        DELIMITER $$
        CREATE TRIGGER reject_registration BEFORE INSERT ON user FOR EACH ROW
        BEGIN
            IF NEW.name='模拟注册失败' THEN
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';
            END IF;
        END$$
        CREATE TRIGGER reject_profile BEFORE UPDATE ON user FOR EACH ROW
        BEGIN
            IF NEW.name='模拟资料失败' THEN
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';
            END IF;
        END$$
        CREATE TRIGGER reject_sample BEFORE INSERT ON friend_apply FOR EACH ROW
        BEGIN
            IF NEW.descs='模拟写入失败' THEN
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';
            END IF;
        END$$
        CREATE TRIGGER reject_approval BEFORE UPDATE ON friend FOR EACH ROW
        BEGIN
            IF NEW.remark='模拟验证失败' OR (NEW.status=0 AND NEW.remark='旧备注') THEN
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';
            END IF;
        END$$
        DELIMITER ;
    """, "lightchat")
    payload = {
        "origin": origin, "port": preview, "review": str(review), "screens": str(screenshots),
        "seven": db.keys["user7"], "eight": db.keys["user8"], "ten": db.keys["user10"],
        "signup": signup, "reset": reset, "eleven": eleven, "twenty": twenty, "firstMessages": first_messages,
        "messages": messages, "history": history, "idle": check_idle, "twoNodes": two_nodes,
    }
    # 不把凭证放在命令行、测试报告或 Playwright 的错误详情里。
    sender, reader = socket.socketpair()
    with sender, reader:
        def forward(address, code):
            if address == "sample@example.invalid":
                sender.sendall(code.encode("ascii"))

        inbox.forward = forward
        payload["mailFd"] = reader.fileno()
        try:
            result = subprocess.run(["nice", "-n", "10", "node", "--input-type=module", "-e", BROWSER_CHECKS],
                                    input=json.dumps(payload).encode(), cwd=work, env=env,
                                    pass_fds=(reader.fileno(),), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    timeout=255 if check_idle else 185)
        finally:
            inbox.forward = None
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
    check("七号资料与 ID 日期已更新，十一号不变，旧缓存已删除", db.sql("""
        SELECT uid,name,sex,lightchat_id,lightchat_id_updated_at <=> IF(uid=7,CURDATE(),NULL) FROM user
        WHERE uid IN (7,11) ORDER BY uid;
    """, "lightchat", "lightchat_app") == ["7\t晨光 🌙\t2\tnewid007\t1", "11\t十一号\t0\t00000008\t1"]
          and db.redis("EXISTS lightchatidinfo_demoseven") == ["0"]
          and db.redis("EXISTS lightchatidinfo_newid007 ubaseinfo_7") == ["2"])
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
    check("重发只更新原申请，只有通过的申请建立好友关系", db.sql("""
        SELECT COUNT(*) FROM friend_apply;
        SELECT from_uid,to_uid,descs,request_remark,status FROM friend_apply
        WHERE (from_uid,to_uid) IN ((7,11),(8,10),(11,7)) ORDER BY from_uid;
    """, "lightchat", "lightchat_app") == [
        "14", "7\t11\t你好 🌙\t同桌\t0", "8\t10\t第二次申请\t私人备注\t1", "11\t7\t再联系\t搭档\t1"])
    check("重新添加恢复双向状态并清除删除时间，使用双方新备注", db.sql("""
        SELECT self_id,friend_id,remark,status,deleted_at IS NULL FROM friend
        WHERE (self_id,friend_id) IN ((7,11),(11,7)) ORDER BY self_id;
    """, "lightchat", "lightchat_app") == ["7\t11\t同事\t1\t1", "11\t7\t搭档\t1\t1"])
    check("重新申请沿用私聊和旧历史，追加两条初始消息及双方回复", db.sql("""
        SELECT sender_id,recv_id,content FROM chat_message WHERE thread_id=12 ORDER BY message_id LIMIT 6;
        SELECT user_id FROM chat_thread_read_state rs WHERE thread_id=12 AND NOT EXISTS (
            SELECT 1 FROM chat_message m WHERE m.thread_id=12 AND m.recv_id=rs.user_id
            AND m.message_id>rs.last_read_message_id
        ) ORDER BY user_id;
    """, "lightchat", "lightchat_app") == [
        "7\t11\t旧消息甲", "11\t7\t旧消息乙", "11\t7\t再联系", "7\t11\tWe are friends now!",
        "11\t7\t保留草稿", "7\t11\t收到回复", "7", "11"])
    check("双方各自的备注与关系状态一致", db.sql("""
        SELECT self_id,friend_id,remark,status FROM friend
        WHERE (self_id,friend_id) IN ((8,10),(10,8)) ORDER BY self_id
    """, "lightchat", "lightchat_app") == ["8\t10\t私人备注\t1", "10\t8\t球友\t1"])
    check("首次发消息和通过申请各新增一条私聊", db.sql("""
        SELECT user1_id, user2_id FROM private_chat ORDER BY thread_id
    """, "lightchat", "lightchat_app") == ["7\t8", "7\t11", "20\t21", "20\t22", "7\t10", "8\t10"])
    check("二十号只确认打开的私聊，另一会话仍有 98 条未读", db.sql("""
        SELECT rs.thread_id, COUNT(*), SUM(m.message_id > rs.last_read_message_id)
        FROM chat_thread_read_state rs JOIN chat_message m ON m.thread_id=rs.thread_id AND m.recv_id=rs.user_id
        WHERE rs.user_id=20 GROUP BY rs.thread_id ORDER BY rs.thread_id
    """, "lightchat", "lightchat_app") == ["13\t98\t98", "14\t2\t0"])
    check("初始消息各入库一次，双方已读至确认消息", db.sql("""
        SELECT sender_id,recv_id,content,unique_id IS NULL FROM chat_message JOIN private_chat USING(thread_id)
        WHERE user1_id=8 AND user2_id=10 ORDER BY message_id;
        SELECT user_id,last_read_message_id=(
            SELECT MAX(message_id) FROM chat_message m WHERE m.thread_id=p.thread_id
        ) FROM chat_thread_read_state JOIN private_chat p USING(thread_id)
        WHERE user1_id=8 AND user2_id=10 ORDER BY user_id;
    """, "lightchat", "lightchat_app") == [
        "8\t10\t第二次申请\t1", "10\t8\tWe are friends now!\t1", "8\t1", "10\t1"])
    check("新会话的首条消息与回复各入库一次", db.sql("""
        SELECT m.sender_id, m.recv_id, HEX(m.content)
        FROM chat_message m JOIN private_chat p ON p.thread_id=m.thread_id
        WHERE p.user1_id=7 AND p.user2_id=10 ORDER BY m.message_id
    """, "lightchat", "lightchat_app") == [
        pair + text.encode().hex().upper()
        for pair, text in zip(["10\t7\t", "7\t10\t"], first_messages, strict=True)])
    registered = db.sql("SELECT uid FROM user WHERE email='sample@example.invalid' AND name='新朋友'", "lightchat")
    check("浏览器注册只写入一位新用户", len(registered) == 1 and registered[0].isdigit())
    uid = registered[0]
    icons = set(db.sql(f"SELECT icon FROM user WHERE uid IN (7,{uid})", "lightchat"))
    files = {f"media://avatar/{p.stem}" for p in (db.state / "FileServer" / "avatars").glob("*.png")}
    check("两个账号的当前头像分别落盘，另保留换图前的文件", len(icons) == 2 and icons < files and len(files) == 3)
    uploads = db.state / "FileServer" / "uploads"
    saved = {}
    for path in uploads.glob("*.bin"):
        meta = json.loads((uploads / (path.stem + ".meta.json")).read_text())
        saved[meta["file_name"]] = (meta["uid"], meta["file_size"], path.read_bytes())
    image = saved["湖面.PNG"]
    check("合成图片也走文件上传，内容为原始 PNG", image[0] == 7 and image[1] == len(image[2])
          and image[2].startswith(b"\x89PNG\r\n\x1a\n"))
    check("三个附件归上传者所有，实际内容逐字节相同且无临时块",
          len(list(uploads.iterdir())) == 6 and saved == {
              "湖面.PNG": image,
              "分块记录.bin": (7, 32771, b"A" * 16384 + b"B" * 16384 + b"\x00\xffA"),
              "小文件.txt": (7, 1, b"x"),
          })
    sent = [line.split("\t") for line in db.sql("""
        SELECT sender_id,recv_id,unique_id,HEX(content) FROM chat_message
        WHERE thread_id=12 ORDER BY message_id LIMIT 100 OFFSET 6;
    """, "lightchat", "lightchat_app")]
    check("长会话新增消息只写入一次且顺序与收发方一致",
          len(sent) == 4 + len(history) and all(
              row[:2] == (["11", "7"] if i < 35 and i % 2 else ["7", "11"])
              and bytes.fromhex(row[3]).decode() == text
              for i, (row, text) in enumerate(zip(sent[4:], history, strict=True))))
    sent = sent[:4]
    check("重连时预览的离线文字只写入一次",
          len(sent) == 4 and sent[-1][:2] == ["7", "11"] and bytes.fromhex(sent[-1][3]).decode() == "明天再看")
    sent = sent[:-1]
    check("仅增加一条文字与两个文件，顺序与草稿一致，移除的附件未发送",
          len(sent) == 3 and all(row[:2] == ["7", "11"] for row in sent)
          and bytes.fromhex(sent[0][3]).decode() == "先看这两张图，记录在文件里。")
    for row, name in zip(sent[1:], ["分块记录.bin", "湖面.PNG"], strict=True):
        check("文件消息编号、名称、大小和内容与落盘文件一致 " + ("图片" if name.endswith("PNG") else "普通文件"),
              json.loads(bytes.fromhex(row[3])) == {"msg_type": "file", "file_name": name, "file_id": row[2],
                                                   "file_size": saved[name][1]}
              and re.fullmatch("[0-9a-f-]{36}", row[2]) and (uploads / (row[2] + ".bin")).read_bytes() == saved[name][2])
    sensitive.extend(value for value in db.redis(f"GET utoken_{uid}\nGET utoken_7\nGET utoken_8\nGET utoken_10\nGET utoken_11\nGET utoken_20") if value)
    deadline = time.monotonic() + 8
    while db.redis(f"EXISTS usession_{uid} uip_{uid} usession_7 usession_8 usession_10 usession_11 usession_20 uip_7 uip_8 uip_10 uip_11 uip_20") != ["0"]:
        if time.monotonic() >= deadline:
            raise RuntimeError("浏览器结束后旧会话未清理")
        time.sleep(0.05)
    check("浏览器退出后六个账号的会话已清理", True)
    print(f"界面截图 {screenshots}", flush=True)
