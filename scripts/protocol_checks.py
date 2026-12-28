"""复用鉴权检查的服务和协议客户端，核对单节点收发、持久化和重连。"""

import secrets
import struct
import time


def verify_protocol(db, connect, ticket, check, sensitive, log):
    db.sql("ALTER TABLE chat_message AUTO_INCREMENT=41", "lightchat")

    def login(uid):
        credentials = ticket(uid, {7: "seven", 8: "eight", 10: "ten"}[uid])
        sock = connect()
        login_frame = frame(1005, credentials)
        # 多次写入一个帧。实际 TCP 分段不确定，任意切分由离线单测验证。
        for chunk in (login_frame[:1], login_frame[1:4], login_frame[4:8], login_frame[8:]):
            sock.sendall(chunk)
        reply = response(sock, 1006)
        check(f"分段发送登录帧 {uid}", reply.get("error") == 0 and reply.get("uid") == uid)
        return sock

    def thread(sock, uid):
        reply = request(sock, 1025, {"uid": uid, "thread_id": 0})
        rows = reply.get("threads", [])
        if reply.get("error") != 0 or len(rows) != 1 or rows[0]["thread_id"] != 9:
            raise RuntimeError("未找到唯一私聊")
        return rows[0]

    def check_closed(data, label):
        with connect() as sock:
            sock.sendall(data)
            try:
                closed = sock.recv(1) == b""
            except ConnectionResetError:
                closed = True
            check(label, closed)

    for msg, size in [(1023, 0), (1023, 32001), (1023, 65535), (32001, 2)]:
        check_closed(struct.pack("!HH", msg, size), f"非法帧头立即断开 {msg}/{size}")

    a, b = login(7), login(8)
    a.sendall(frame(1023, {"fromuid": 7}) + frame(1029, {"thread_id": 9, "message_id": 0}))
    check("合并写入后先收到心跳", response(a, 1024) == {"error": 0})
    empty = response(a, 1030)
    check("随后收到空历史", empty.get("error") == 0 and not empty.get("chat_datas")
          and empty.get("last_message_id") == 0 and empty.get("load_more") is False)

    start = thread(a, 7)
    check("空会话没有末条预览", start["latest_message_id"] == 0 and "preview" not in start)
    expected = []
    # 序列化器可能转义中文。用独立的 ASCII 标记检查进程输出是否包含正文。
    marker = secrets.token_hex(12)
    sensitive.append(marker)

    def send(sender, receiver, uid, ids):
        peer = 8 if uid == 7 else 7
        texts = [{"unique_id": "m1" if mid in (41, 42) else f"m{mid}",
                  "content": f"{marker}合成消息🌙{mid}"} for mid in ids]
        body = {"fromuid": uid, "touid": peer, "thread_id": 9, "text_array": texts}
        if len(ids) > 1:
            texts[-1]["content"] += "x" * 4096
            check("批量请求超过单次读取缓冲区", len(frame(1017, body)) > 4096)
        ack = request(sender, 1017, body)
        rows = ack.get("chat_datas", [])
        check(f"发送确认 {ids[0]} 至 {ids[-1]}",
              ack.get("error") == 0 and ack.get("fromuid") == uid and ack.get("touid") == peer
              and ack.get("thread_id") == 9 and len(rows) == len(ids)
              and all(row["message_id"] == mid and row["status"] == 2 and row["chat_time"]
                      and row["content"] == text["content"] and row["unique_id"] == text["unique_id"]
                      for mid, text, row in zip(ids, texts, rows)))
        check(f"在线推送与确认一致 {uid} 到 {peer}", response(receiver, 1019) == ack)
        expected.extend((row["message_id"], uid, peer, row["unique_id"], row["content"],
                         row["chat_time"], row["status"]) for row in rows)
        return body

    first = send(a, b, 7, [41])
    check("双方列表只返回末条正文和时间",
          all(thread(sock, uid).get("preview") == {"text": expected[-1][4], "chat_time": expected[-1][5]}
              for sock, uid in ((a, 7), (b, 8))))
    send(b, a, 8, [42])
    send(a, b, 7, list(range(43, 52)))
    retry = request(a, 1017, first)
    check("重试确认复用首条消息 ID", retry.get("error") == 0 and
          [row["message_id"] for row in retry.get("chat_datas", [])] == [41])
    # 旧版会再次推送。发送心跳作为有序响应的边界，不靠睡眠推断是否有推送。
    b.sendall(frame(1023, {"fromuid": 8}))
    msg, body = receive_frame(b)
    if msg == 1019:
        if body != retry:
            raise RuntimeError("重试推送和确认不一致")
        log("观察到重试再次推送同一消息 ID")
        msg, body = receive_frame(b)
    check("重试后连接可用", msg == 1024 and body == {"error": 0})

    rows = db.sql("""
        SELECT message_id,sender_id,recv_id,unique_id,content,created_at,status
        FROM chat_message WHERE thread_id=9 ORDER BY message_id
    """, "lightchat", "lightchat_app")
    check("重试仅落库一次且双方同名消息键独立",
          rows == ["\t".join(map(str, row)) for row in expected])
    check("未读数只计算对方消息", thread(a, 7)["unread_count"] == 1
          and thread(b, 8)["unread_count"] == 10)
    for cursor in (50, 41):
        mark = {"uid": 8, "thread_id": 9, "last_read_message_id": cursor}
        check(f"已读回显 {cursor}", request(b, 1039, mark) == {"error": 0, **mark})
        check(f"提交 {cursor} 后游标保持 50", db.sql("""
            SELECT user_id,last_read_message_id FROM chat_thread_read_state
            WHERE thread_id=9 ORDER BY user_id
        """, "lightchat", "lightchat_app") == ["7\t0", "8\t50"])

    a.close()
    b.close()
    deadline = time.monotonic() + 8
    while db.redis("EXISTS usession_7 usession_8 uip_7 uip_8") != ["0"]:
        if time.monotonic() >= deadline:
            raise RuntimeError("旧连接映射未清理")
        time.sleep(0.05)

    a, b = login(7), login(8)
    threads = [thread(a, 7), thread(b, 8)]
    check("重连后未读数和最新消息正确",
          all(row["unread_count"] == 1 and row["latest_message_id"] == 51 for row in threads))

    preview = {"text": expected[-1][4].encode()[:384].decode() + "…", "chat_time": expected[-1][5]}
    check("重试旧消息不回退预览，重连后长文本只返回前缀",
          all(row.get("preview") == preview for row in threads))

    def history(sock, uid):
        messages = []
        cursor = 40
        for size, last, more in [(10, 50, True), (1, 51, False), (0, 51, False)]:
            page = request(sock, 1029, {"thread_id": 9, "message_id": cursor})
            batch = page.get("chat_datas", [])
            check(f"账号 {uid} 从 {cursor} 加载 {size} 条", page.get("error") == 0
                  and page["thread_id"] == 9 and page["last_message_id"] == last
                  and page["load_more"] is more and len(batch) == size)
            messages.extend(batch)
            cursor = last
        return messages

    left, right = history(a, 7), history(b, 8)
    check("仅发送方历史附带客户端标识，保留旧版数字零",
          all(m["unique_id"] == 0 and m.get("client_id") == (item[3] if item[1] == uid else None)
              for uid, batch in ((7, left), (8, right)) for m, item in zip(batch, expected)))
    check("双方全部历史一致且匹配数据库",
          [{k: v for k, v in m.items() if k != "client_id"} for m in left]
          == [{k: v for k, v in m.items() if k != "client_id"} for m in right] and
          [(m["msg_id"], m["sender"], m["msg_content"], m["chat_time"], m["status"], m["thread_id"])
           for m in left] == [(mid, uid, text, stamp, status, 9)
                              for mid, uid, _, _, text, stamp, status in expected])
    outsider = login(10)
    check("非成员不能读取双方历史",
          request(outsider, 1029, {"thread_id": 9, "message_id": 0}) == {"error": 1011})

    # 单条能正常收发，三条的 UTF-8 正文相加已超过一个 TCP 帧。
    long_texts = []
    for n in range(3):
        text = {"unique_id": f"long-{n}", "content": marker + str(n) + "晴" * 4000}
        ack = request(a, 1017, {"fromuid": 7, "touid": 8, "thread_id": 9, "text_array": [text]})
        check(f"长文本 {n + 1} 收发一致", ack.get("error") == 0 and response(b, 1019) == ack)
        long_texts.append((ack["chat_datas"][0]["message_id"], text["content"]))
    cursor = 51
    restored = []
    for _ in long_texts:
        page = request(b, 1029, {"thread_id": 9, "message_id": cursor})
        rows = page.get("chat_datas", [])
        if (not rows or page.get("error") != 0 or page["last_message_id"] != rows[-1]["msg_id"]
                or page["last_message_id"] <= cursor):
            raise RuntimeError("长文本历史页游标无效")
        restored.extend((row["msg_id"], row["msg_content"]) for row in rows)
        cursor = page["last_message_id"]
        if not page["load_more"]:
            break
    check("长文本按帧容量分页且游标无遗漏", restored == long_texts and not page["load_more"])

    # 十一条可见的新增会话跨两页。25 在本方已删除，31 模拟旧库中收发人与成员不符。
    users = ",".join(f"({n},'样本{n}','preview{n}','preview{n}@example.invalid','','','')"
                     for n in range(20, 32))
    db.sql(f"""
        INSERT INTO user (uid,name,lightchat_id,email,pwd,icon,`desc`) VALUES {users};
        INSERT INTO friend (self_id,friend_id,status)
            SELECT 7,uid,uid<>25 FROM user WHERE uid BETWEEN 20 AND 31;
        INSERT INTO chat_thread (thread_id) SELECT uid FROM user WHERE uid BETWEEN 20 AND 31;
        INSERT INTO private_chat (thread_id,user1_id,user2_id)
            SELECT uid,7,uid FROM user WHERE uid BETWEEN 20 AND 31;
        INSERT INTO chat_message (thread_id,sender_id,recv_id,content,status,created_at)
            SELECT uid,IF(uid=31,8,uid),7,CONCAT('第',uid,'条'),2,'2000-01-01 09:20:00'
            FROM user WHERE uid BETWEEN 20 AND 31;
    """, "lightchat")
    first = request(a, 1025, {"uid": 7, "thread_id": 0})
    second = request(a, 1025, {"uid": 7, "thread_id": first["next_last_id"]})
    check("会话游标跨页且不包含本方已删除的私聊",
          first["load_more"] is True and first["next_last_id"] == 29
          and second["load_more"] is False and second["next_last_id"] == 31
          and [row["thread_id"] for row in first["threads"]] == [9, 20, 21, 22, 23, 24, 26, 27, 28, 29]
          and [row["thread_id"] for row in second["threads"]] == [30, 31])
    rows = first["threads"][1:] + second["threads"]
    check("每个预览匹配本行私聊，成员不符的旧消息省略预览",
          all(row["unread_count"] == 1 and row["preview"] == {
              "text": f"第{row['thread_id']}条", "chat_time": "2000-01-01 09:20:00",
          } for row in rows[:-1]) and "preview" not in rows[-1])
    other = request(outsider, 1025, {"uid": 10, "thread_id": 0})
    check("其他账号未收到这些预览", other.get("error") == 0 and not other.get("threads"))
