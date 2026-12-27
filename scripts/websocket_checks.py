"""在临时三服务和回环测试端点上验证 GateServer 的 WebSocket 适配。"""

from contextlib import closing
import time


def verify_websocket(db, gate, origin, probe, ticket, check, sensitive, check_idle):
    import websocket

    def connect(path, **options):
        return closing(websocket.create_connection(
            f"ws://{HOST}:{gate}{path}", timeout=8, http_no_proxy=[HOST],
            redirect_limit=0, **options))

    def send(ws, message, body):
        ws.send(json.dumps({"id": message, "body": body}, ensure_ascii=False))

    def receive(ws, expected):
        value = ws.recv()
        if not isinstance(value, str):
            raise RuntimeError("未收到 WebSocket 文本")
        envelope = json.loads(value)
        if (not isinstance(envelope, dict) or set(envelope) != {"id", "body"} or
                envelope["id"] != expected or not isinstance(envelope["body"], dict)):
            raise RuntimeError(f"WebSocket 响应格式错误，预期编号 {expected}")
        return envelope["body"]

    def closed(ws, expected_code=None):
        # recv() 会自动回写 Close。对方因超限已关闭时，回写可能触发 BrokenPipe。
        try:
            closing_frame = ws.recv_frame()
        except (websocket.WebSocketConnectionClosedException, ConnectionResetError):
            return expected_code is None
        ws.shutdown()
        return (closing_frame.opcode == websocket.ABNF.OPCODE_CLOSE and
                (expected_code is None or closing_frame.data[:2] == struct.pack("!H", expected_code)))

    if check_idle:
        # GateServer 在接受 TCP 连接前已经创建 HttpConnection。
        time.sleep(62)
        with connect("/ws/probe", origin=origin) as ws, probe.accept()[0] as tcp:
            tcp.settimeout(8)
            send(ws, 1023, {"fromuid": 7})
            check("空闲 62 秒后首次握手及转发", receive_frame(tcp) == (1023, {"fromuid": 7}))

    for path, opts, label in [
        ("/ws/unknown", {"origin": origin}, "未知节点"),
        ("/ws/node_a?port=1", {"origin": origin}, "附加查询参数"),
        ("/ws/node_a", {"origin": "https://example.invalid"}, "错误来源"),
        ("/ws/node_a", {"suppress_origin": True}, "缺少来源"),
    ]:
        try:
            with connect(path, **opts):
                raise RuntimeError("意外接受无效的 WebSocket 握手")
        except websocket.WebSocketBadStatusException as error:
            check("拒绝" + label, error.status_code == 403)

    with connect("/ws/probe", origin=origin) as ws, probe.accept()[0] as tcp:
        tcp.settimeout(8)
        # 一条 WebSocket 消息拆成两帧，随后连续发另一条完整消息。
        ws.send_frame(websocket.ABNF.create_frame('{"id":1023,', websocket.ABNF.OPCODE_TEXT, fin=0))
        ws.send_frame(websocket.ABNF.create_frame('"body":{"fromuid":7}}', websocket.ABNF.OPCODE_CONT))
        send(ws, 1025, {"uid": 7, "thread_id": 0})
        check("WebSocket 分片重组和连续请求按序编码",
              receive_frame(tcp) == (1023, {"fromuid": 7}) and
              receive_frame(tcp) == (1025, {"uid": 7, "thread_id": 0}))
        first = frame(1024, {"error": 0})
        tcp.sendall(first[:2])
        tcp.sendall(first[2:] + frame(1026, {"threads": []}))
        check("TCP 分段和合并输入映射为独立消息",
              receive(ws, 1024) == {"error": 0} and receive(ws, 1026) == {"threads": []})
        tcp.shutdown(socket.SHUT_WR)
        check("上游关闭传播到 WebSocket", closed(ws))

    for label, data in [("非法帧头", struct.pack("!HH", 1024, 32001)),
                        ("无效正文", frame(1024, b"[]"))]:
        with connect("/ws/probe", origin=origin) as ws, probe.accept()[0] as tcp:
            tcp.sendall(data)
            check("拒绝上游" + label, closed(ws))

    for label, value, expected_code in [
        ("二进制消息", b"{}", 1003),
        ("非法 JSON", "{", 1008),
        ("超长消息", "x" * 33000, 1009),
        ("非请求编号", '{"id":1019,"body":{}}', 1008),
    ]:
        with connect("/ws/probe", origin=origin) as ws, probe.accept()[0] as tcp:
            tcp.settimeout(8)
            if isinstance(value, bytes):
                ws.send_binary(value)
            else:
                ws.send(value)
            check(f"拒绝{label}，关闭码 {expected_code} 且未转发",
                  closed(ws, expected_code) and tcp.recv(1) == b"")

    path_a, a = ticket(7, "seven")
    path_b, b = ticket(8, "eight")
    with connect(path_a, origin=origin) as left, connect(path_b, origin=origin) as right:
        send(left, 1005, a)
        send(right, 1005, b)
        for ws, uid in [(right, 8), (left, 7)]:
            result = receive(ws, 1006)
            check(f"独立会话登录 {uid}", result.get("uid") == uid and result["error"] == 0)
        send(left, 1025, {"uid": 7, "thread_id": 0})
        send(right, 1023, {"fromuid": 8})
        check("交错请求各自返回", receive(right, 1024) == {"error": 0}
              and [row["thread_id"] for row in receive(left, 1026)["threads"]] == [9])
        marker = secrets.token_hex(16)
        sensitive.append(marker)
        send(left, 1017, {"fromuid": 7, "touid": 8, "thread_id": 9,
                          "text_array": [{"unique_id": "ws-test", "content": marker + "晴🌙"}]})
        ack = receive(left, 1018)
        check("发送者收到确认，接收者收到独立推送",
              ack.get("error") == 0 and ack["chat_datas"][0]["content"] == marker + "晴🌙"
              and receive(right, 1019) == ack)
        left.close()
        deadline = time.monotonic() + 8
        while db.redis("EXISTS usession_7 uip_7") != ["0"]:
            if time.monotonic() >= deadline:
                raise RuntimeError("WebSocket 关闭后未释放原 TCP 会话")
            time.sleep(0.05)
        check("一端断开仅清理自己的会话", db.redis("EXISTS usession_8 uip_8") == ["2"])
        send(right, 1023, {"fromuid": 8})
        check("另一端仍可心跳", receive(right, 1024) == {"error": 0})
