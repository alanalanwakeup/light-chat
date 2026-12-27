"""双节点实测。原私聊 9 的消息编号与审批初始消息交错，输出仅记录检查名称。"""

import time


def verify_cluster(db, connect, ticket, check, marker):
    db.sql("ALTER TABLE chat_message AUTO_INCREMENT=41", "lightchat")
    counts = "HMGET logincount node_a node_b"
    clients = {}
    tickets = {}
    expected = []

    def wait_for(label, commands, values):
        # TCP 断开、移除路由和释放节点计数分别发生，等三者都完成再申请新节点。
        deadline = time.monotonic() + 8
        while db.redis(commands) != values:
            if time.monotonic() >= deadline:
                raise RuntimeError(f"等待超时 {label}")
            time.sleep(0.05)
        check(label, True)

    def login(uid, node, *, reconnect=False):
        auth = tickets[uid] if reconnect else ticket(uid, {7: "seven", 8: "eight", 10: "ten"}[uid], node)
        sock = connect(node)
        reply = request(sock, 1005, auth)
        check(f"{uid} 在 {node} 登录并登记路由",
              reply.get("error") == 0 and reply.get("uid") == uid
              and db.redis(f"GET uip_{uid}\nEXISTS usession_{uid}") == [node, "1"])
        clients[uid], tickets[uid] = sock, auth
        return reply

    def replace(uid, old_node, new_node):
        old, previous = clients[uid], tickets[uid]
        original = db.redis(f"GET usession_{uid}")
        login(uid, new_node)
        label = f"{uid} 从 {old_node} 到 {new_node}"
        check(f"{label} 旧连接收到下线通知", response(old, 1021) == {"error": 0, "uid": uid})
        # 1021 后旧连接可能仍在等待下一次读取。它不能再处理心跳。
        try:
            old.sendall(frame(1023, {"fromuid": uid}))
            closed = old.recv(1) == b""
        except (ConnectionResetError, BrokenPipeError):
            closed = True
        old.close()
        check(f"{label} 旧连接已失效", closed)
        with connect(old_node) as stale:
            check(f"{label} 旧令牌失效", request(stale, 1005, previous) == {"error": 1010})
        current = db.redis(f"GET usession_{uid}")
        check(f"{label} 新会话仍可用", current != original and len(current) == 1 and current[0]
              and db.redis(f"GET uip_{uid}") == [new_node]
              and request(clients[uid], 1023, {"fromuid": uid}) == {"error": 0})

    def send(mid, uid, peer):
        text = {"unique_id": f"m{mid}", "content": f"{marker}合成🌙{mid}"}
        route = {"fromuid": uid, "touid": peer, "thread_id": 9}
        ack = request(clients[uid], 1017, {**route, "text_array": [text]})
        rows = ack.get("chat_datas", [])
        check(f"消息 {mid} 发送确认", len(rows) == 1 and rows[0].get("chat_time")
              and ack == {**route, "error": 0, "chat_datas": [
                  {**text, "message_id": mid, "status": 2, "chat_time": rows[0]["chat_time"]}]})
        if peer in clients:
            check(f"跨节点推送 {uid} 到 {peer} 与确认一致", response(clients[peer], 1019) == ack)
        expected.append((mid, uid, peer, text["unique_id"], text["content"], rows[0]["chat_time"]))

    def history(uid, cursor):
        page = request(clients[uid], 1029, {"thread_id": 9, "message_id": cursor})
        rows = page.get("chat_datas", [])
        check(f"{uid} 从游标 {cursor} 补拉历史", page.get("error") == 0 and page["thread_id"] == 9
              and page["last_message_id"] == expected[-1][0] and page["load_more"] is False
              and [(m["msg_id"], m["sender"], m["msg_content"], m["chat_time"], m.get("client_id"))
                   for m in rows] == [(mid, sender, text, stamp, key if sender == uid else None)
                                       for mid, sender, _, key, text, stamp in expected if mid > cursor])

    def mark(mid):
        body = {"uid": 8, "thread_id": 9, "last_read_message_id": mid}
        check(f"八号已读至 {mid}", request(clients[8], 1039, body) == {**body, "error": 0})

    def unread(count):
        reply = request(clients[8], 1025, {"uid": 8, "thread_id": 0})
        check(f"八号未读 {count} 条", reply.get("error") == 0 and
              [(r["thread_id"], r["latest_message_id"], r["unread_count"])
               for r in reply.get("threads", [])] == [(9, 43, count)])

    check("两节点初始计数为零", db.redis(counts) == ["0", "0"])
    login(7, "node_a")
    login(8, "node_b")
    check("各节点一条连接", db.redis(counts) == ["1", "1"])
    send(41, 7, 8)
    send(42, 8, 7)
    mark(42)

    clients.pop(8).close()
    wait_for("八号下线后仅七号在线", f"EXISTS uip_8 usession_8\nGET uip_7\n{counts}",
             ["0", "node_a", "1", "0"])
    send(43, 7, 8)
    # 轮转下标此时指向 A，B 的负载更低，应优先分配 B。
    login(8, "node_b")
    unread(1)
    history(8, 42)
    mark(43)
    unread(0)

    # 负载相同时按 A、B 轮转。先在同节点替换，再跨节点交换两人的位置。
    replace(7, "node_a", "node_a")
    check("同节点替换未重复计数", db.redis(counts) == ["1", "1"])
    replace(7, "node_a", "node_b")
    check("跨节点替换转移连接计数", db.redis(counts) == ["0", "2"])
    replace(8, "node_b", "node_a")
    check("交换后各节点一条连接", db.redis(counts) == ["1", "1"])
    # 与浏览器的断线重连相同，沿用原令牌和节点，不再次请求网关预留名额。
    clients.pop(8).close()
    wait_for("八号断线后释放 A 的计数", f"EXISTS uip_8 usession_8\n{counts}", ["0", "0", "1"])
    login(8, "node_a", reconnect=True)
    check("原令牌重连立即恢复节点计数", db.redis(counts) == ["1", "1"])

    # 此时同负载轮到 B。若漏计 A 上的重连，StatusServer 会再次选 A。
    login(10, "node_b")
    check("第三个账号按轮转分配，原连接未漏计", db.redis(counts) == ["1", "2"])
    for desc in ("我是 Ten", "第二次"):
        body = {"uid": 10, "touid": 8, "applyname": desc, "remark": marker}
        check("跨节点申请确认", request(clients[10], 1009, body) == {"error": 0})
        check("跨节点通知只含公开资料和最新验证消息", response(clients[8], 1011) == {
            "error": 0, "applyuid": 10, "name": "Ten", "desc": desc,
            "lightchat_id": "demoten", "sex": 0, "icon": "",
        })
    clients.pop(10).close()
    wait_for("第三个账号退出不影响私聊双方", f"EXISTS uip_10 usession_10\n{counts}", ["0", "1", "1"])
    # 先模拟正常离线，再模拟残留路由指向没有目标会话的 B。心跳保证推送尝试已经结束。
    for stale, desc in [(False, "离线申请"), (True, "更新申请")]:
        if stale:
            db.redis("SET uip_10 node_b")
        body = {"uid": 8, "touid": 10, "applyname": desc, "remark": marker}
        check("离线或推送失败仍确认申请", request(clients[8], 1009, body) == {"error": 0})
        check("节点继续响应且已保存最新申请",
              request(clients[8], 1023, {"fromuid": 8}) == {"error": 0}
              and db.sql("SELECT descs FROM friend_apply WHERE from_uid=8 AND to_uid=10 AND status=0",
                         "lightchat") == [desc])
    db.redis("DEL uip_10")
    entries = login(10, "node_b", reconnect=True).get("apply_list", [])
    check("推送失败后重新登录只取最新申请且不含私人备注", len(entries) == 1
          and entries[0]["uid"] == 8 and entries[0]["desc"] == "更新申请"
          and entries[0]["status"] == 0 and "remark" not in entries[0] and "request_remark" not in entries[0])
    # 两个节点都持有对方的待处理申请。先发送两份审批，再读应答，不预设谁先提交。
    for recipient, applicant in [(8, 10), (10, 8)]:
        clients[recipient].sendall(frame(1013, {"fromuid": recipient, "touid": applicant, "remark": "球友"}))
    # 跨节点推送可以早于本节点的审批应答。
    replies, notices = {}, {}
    for uid in (8, 10):
        code, data = receive_frame(clients[uid])
        if code == 1015:
            notices[uid] = data
            code, data = receive_frame(clients[uid])
        if code != 1014:
            raise RuntimeError("相互审批应答编号异常")
        replies[uid] = data
    check("双节点相互审批仅一次成功", sorted(reply["error"] for reply in replies.values()) == [0, 1017])
    winner = 8 if replies[8]["error"] == 0 else 10
    peer = 10 if winner == 8 else 8
    check("重复审批只返回失效状态，成功方只收到本方备注", replies[peer] == {"error": 1017}
          and replies[winner].get("uid") == peer and replies[winner].get("remark") == "球友"
          and marker not in str(replies))
    if peer not in notices:
        notices[peer] = response(clients[peer], 1015)
    profile = ("八号", "demoeight") if winner == 8 else ("Ten", "demoten")
    check("跨节点通过通知只发给原申请人，备注分离且消息时间一致", notices == {peer: {
        "error": 0, "fromuid": winner, "touid": peer, "name": profile[0], "lightchat_id": profile[1],
        "icon": "", "sex": 0, "remark": marker, "thread_id": replies[winner]["thread_id"],
        "chat_datas": replies[winner]["chat_datas"],
    }})
    for uid in (winner, peer):
        check("相互审批没有多余通知", request(clients[uid], 1023, {"fromuid": uid}) == {"error": 0})
    remarks = {winner: "球友", peer: marker}
    check("相互审批仅处理成功的一条申请，双方备注来自同一笔事务", db.sql("""
        SELECT to_uid FROM friend_apply WHERE status=1;
        SELECT self_id,friend_id,remark FROM friend
        WHERE (self_id,friend_id) IN ((8,10),(10,8)) AND status=1 ORDER BY self_id;
    """, "lightchat") == [str(winner), f"8\t10\t{remarks[8]}", f"10\t8\t{remarks[10]}"])
    clients.pop(10).close()
    wait_for("重新登录后退出释放路由", f"EXISTS uip_10 usession_10\n{counts}", ["0", "1", "1"])
    desc = "第二次" if peer == 10 else "更新申请"
    check("相互审批只建一条私聊，初始消息取自成功的申请", db.sql("""
        SELECT thread_id FROM private_chat WHERE user1_id=8 AND user2_id=10;
        SELECT message_id,sender_id,recv_id,content FROM chat_message WHERE thread_id<>9 ORDER BY message_id;
    """, "lightchat") == [str(replies[winner]["thread_id"]), f"44\t{peer}\t{winner}\t{desc}",
                           f"45\t{winner}\t{peer}\tWe are friends now!"])
    send(46, 7, 8)
    send(47, 8, 7)
    history(7, 0)
    history(8, 0)
    rows = db.sql("""
        SELECT message_id,sender_id,recv_id,unique_id,content,created_at
        FROM chat_message WHERE thread_id=9 ORDER BY message_id
    """, "lightchat", "lightchat_app")
    check("五条消息逐条匹配 MySQL", rows == ["\t".join(map(str, row)) for row in expected])
    # 用临时库模拟关系失效后的新一轮申请，十号仍处于离线状态。
    tid = replies[winner]["thread_id"]
    for stale in (False, True):
        db.sql("""
            UPDATE friend SET status=0 WHERE self_id=10 AND friend_id=8;
            INSERT INTO friend_apply(from_uid,to_uid,descs,request_remark) VALUES (10,8,'重新申请','队友');
        """, "lightchat")
        if stale:
            db.redis("SET uip_10 node_b")
        result = request(clients[8], 1013, {"fromuid": 8, "touid": 10, "remark": "同学"})
        check("申请人离线或残留路由投递失败不撤销审批",
              result.get("error") == 0 and result.get("thread_id") == tid
              and request(clients[8], 1023, {"fromuid": 8}) == {"error": 0})
        db.redis("DEL uip_10")
        info = login(10, "node_b", reconnect=True)
        check("重连补回联系人和反向申请已添加状态",
              [p["remark"] for p in info["friend_list"] if p["uid"] == 8 and p["relation_active"]] == ["队友"]
              and [r["status"] for r in info["apply_list"] if r["uid"] == 8] == [1])
        threads = request(clients[10], 1025, {"uid": 10, "thread_id": 0})["threads"]
        page = request(clients[10], 1029, {"thread_id": tid, "message_id": 0})
        count = 3 if stale else 2
        check("重连后历史和未读各只统计一次",
              [(r["unread_count"], r["latest_message_id"]) for r in threads if r["thread_id"] == tid]
              == [(count, result["chat_datas"][-1]["msg_id"])]
              and len(page["chat_datas"]) == count * 2
              and page["chat_datas"][-2:] == [{**m, "unique_id": 0} for m in result["chat_datas"]])
        if stale:
            # 两个节点都在线时，旧版空验证申请只有一条确认消息。
            db.sql("""
                UPDATE friend SET status=0 WHERE self_id=10 AND friend_id=8;
                INSERT INTO friend_apply(from_uid,to_uid,descs,request_remark) VALUES (10,8,'','旧友');
            """, "lightchat")
            confirmation = request(clients[8], 1013, {"fromuid": 8, "touid": 10, "remark": "同学"})
            notice = response(clients[10], 1015)
            check("空验证申请跨节点仅通知一条确认消息",
                  notice["thread_id"] == tid and notice["remark"] == "旧友"
                  and notice["chat_datas"] == confirmation["chat_datas"]
                  and [(m["sender"], m["msg_content"]) for m in notice["chat_datas"]] == [(8, "We are friends now!")])
        clients.pop(10).close()
        wait_for("补取后释放路由", f"EXISTS uip_10 usession_10\n{counts}", ["0", "1", "1"])
    # 两个节点先各发一次修改，再读回两份应答，不依赖提交顺序。
    handles = {7: "demoseven", 8: "demoeight"}
    for uid in handles:
        clients[uid].sendall(frame(1037, {"uid": uid, "lightchat_id": "shared007"}))
    changes = {uid: response(clients[uid], 1038) for uid in handles}
    owner, other = (7, 8) if changes[7].get("error") == 0 else (8, 7)
    check("两节点争用同一 ID 时一方成功，另一方返回占用",
          changes[owner].get("error") == 0 and changes[owner].get("uid") == owner
          and changes[owner].get("lightchat_id") == "shared007" and changes[other] == {"error": 1016})
    check("争用后仅成功方变更 ID 和日期，旧缓存仅移除成功方的", db.sql("""
        SELECT uid,lightchat_id,lightchat_id_updated_at=CURDATE() FROM user WHERE lightchat_id='shared007';
        SELECT uid,lightchat_id,lightchat_id_updated_at IS NULL FROM user WHERE uid IN (7,8)
            AND lightchat_id<>'shared007';
    """, "lightchat") == [f"{owner}\tshared007\t1", f"{other}\t{handles[other]}\t1"]
          and db.redis(f"EXISTS lightchatidinfo_{handles[owner]}\n"
                       f"EXISTS lightchatidinfo_shared007 lightchatidinfo_{handles[other]}") == ["0", "2"])
    check("另一节点按新 ID 能找到原好友", request(clients[other], 1007, {"uid": "shared007"}).get("uid") == owner)
    for client in clients.values():
        client.close()
    wait_for("两端退出后会话、路由和计数清零",
             f"EXISTS usession_7 usession_8 uip_7 uip_8\n{counts}", ["0", "0", "0"])
