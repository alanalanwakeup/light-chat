"""在一次性私有目录运行网关、状态服务和聊天节点。诊断输出只在内存里做泄漏检查。"""

from contextlib import ExitStack, contextmanager
import base64
import http.client
import json
import os
import re
import secrets
import socket
import struct
import subprocess
import tempfile
import threading
import zlib


HOST = "127.0.0.1"


def ports(count):
    with ExitStack() as stack:
        sockets = [stack.enter_context(socket.socket()) for _ in range(count)]
        for sock in sockets:
            sock.bind((HOST, 0))
        return [sock.getsockname()[1] for sock in sockets]


def node_list(nodes):
    # 网关和状态服务共用 TCP 端点，列表顺序决定首次同负载分配。
    return "[chatservers]\nName=" + ",".join(nodes) + "\n" + "".join(
        f"[{name}]\nName={name}\nHost={HOST}\nPort={port}\n" for name, port in nodes.items())


def chat_config(state, nodes, name):
    peers = [peer for peer in nodes if peer != name]
    return (f"[SelfServer]\nName={name}\nHost={HOST}\nPort={nodes[name]}\n"
            f"RPCSocket={state}/{name}.sock\n[PeerServer]\nServers={','.join(peers)}\n" +
            "".join(f"[{peer}]\nName={peer}\nRPCSocket={state}/{peer}.sock\n" for peer in peers))


@contextmanager
def backend(bin_dir, db, name, config, ready, output, instance=None):
    cwd = db.state / (instance or name)
    cwd.mkdir(mode=0o700)
    if name == "FileServer":
        (cwd / "avatars").mkdir(mode=0o700)
        (cwd / "uploads").mkdir(mode=0o700)
    (cwd / "config.ini").write_text(config)
    env = dict(db.env, LD_LIBRARY_PATH=os.environ["LD_LIBRARY_PATH"])
    proc = subprocess.Popen(["nice", "-n", "10", str(bin_dir / name)], cwd=cwd, env=env,
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    started = threading.Event()

    def drain():
        for line in proc.stdout:
            output.append(line)
            if line.startswith(ready):
                started.set()

    reader = threading.Thread(target=drain)
    reader.start()
    try:
        if not started.wait(15) or proc.poll() is not None:
            raise RuntimeError(f"{name} 启动失败")
        yield proc
    finally:
        if proc.poll() is None:
            proc.terminate()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        reader.join()
        proc.stdout.close()
        if proc.returncode:
            raise RuntimeError(f"{name} 退出码 {proc.returncode}")


def gateway(port, body, path="/user_login", expected=200):
    client = http.client.HTTPConnection(HOST, port, timeout=12)
    try:
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        client.request("POST", path, data, {"Content-Type": "application/json"})
        response = client.getresponse()
        if response.status not in (expected if isinstance(expected, tuple) else (expected,)):
            raise RuntimeError("HTTP 状态异常")
        return json.loads(response.read())
    finally:
        client.close()


def frame(message, body):
    data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
    if not (0 <= message <= 32000 and 1 <= len(data) <= 32000):
        raise ValueError("请求超出帧边界")
    return struct.pack("!HH", message, len(data)) + data


def receive_frame(sock):
    def receive(length):
        data = bytearray()
        while len(data) < length:
            part = sock.recv(length - len(data))
            if not part:
                raise RuntimeError("响应提前断开")
            data.extend(part)
        return data

    reply, size = struct.unpack("!HH", receive(4))
    if reply > 32000 or not 1 <= size <= 32000:
        raise RuntimeError("响应帧头无效")
    return reply, json.loads(receive(size))


def response(sock, expected):
    reply, body = receive_frame(sock)
    if reply != expected:
        raise RuntimeError(f"响应编号错误，预期 {expected}，收到 {reply}")
    return body


def request(sock, message, body):
    sock.sendall(frame(message, body))
    return response(sock, message + 1)


def verify_services(db, bin_dir, log, options):
    action = options["action"]
    passed = 0

    def check(label, condition):
        nonlocal passed
        if not condition:
            raise RuntimeError(f"检查失败 {label}")
        passed += 1
        log("PASS " + label)

    two_nodes = action == "cluster" or options.get("two_nodes", False)
    names = ("node_a", "node_b") if two_nodes else ("node_a",)
    local_preview = action == "browser" and "ports" not in options
    gate, file_port, *chat_ports = ports(2 + len(names) + int(local_preview))
    if local_preview:
        entry = preview = chat_ports.pop()
    nodes = dict(zip(names, chat_ports, strict=True))
    state = db.state
    keys = db.keys
    keys["user10"] = secrets.token_hex(24)
    marker = secrets.token_hex(16)
    db.sql(f"""
        INSERT INTO user (uid,name,lightchat_id,email,pwd,icon,`desc`)
        VALUES (10,'Ten','demoten','ten@example.invalid','{keys["user10"]}','','');
        INSERT INTO friend (self_id,friend_id) VALUES (7,10),(10,7);
    """, "lightchat")
    if action == "auth":
        db.sql(f"""
            INSERT INTO chat_message (message_id,thread_id,sender_id,recv_id,content,status)
            VALUES (41,9,7,8,'{marker}',2);
        """, "lightchat")

    redis = f"[Redis]\nSocket={state}/redis.sock\nPasswd={keys['redis']}\n"
    mysql = (f"[Mysql]\nSocket={state}/mysql.sock\nUser=lightchat_app\n"
             f"Passwd={keys['app']}\nSchema=lightchat\n")
    status = f"[StatusServer]\nSocket={state}/status.sock\n"
    output = []
    sensitive = [*keys.values(), marker]
    with ExitStack() as stack:
        processes = []

        def start(name, config, ready, instance=None):
            proc = stack.enter_context(backend(bin_dir, db, name, config, ready, output, instance))
            processes.append(proc)

        start("StatusServer", status + redis + node_list(nodes), b"StatusServer ready")
        gate_config = status + mysql + redis + f"[GateServer]\nHost={HOST}\nPort={gate}\n"
        if action in ("auth", "browser", "serve", "desktop"):
            start("FileServer", mysql + redis + f"[FileServer]\nPort={file_port}\n", b"FileServer ready")
            inbox = stack.enter_context(mailbox(state))
            verify = f"[VerifyServer]\nSocket={state}/verify.sock\n"
            mail = f"[Mail]\nSocket={state}/mail.sock\nFrom=noreply@example.invalid\n"
            start("VerifyServer", verify + redis + mail, b"VerifyServer ready")
            gate_config += verify
        routes = nodes.copy()
        origin = f"http://{HOST}:{gate}"
        if action == "websocket":
            # 独立的回环测试端点，便于精确控制 TCP 分段和关闭时机。
            probe = stack.enter_context(socket.socket())
            probe.bind((HOST, 0))
            probe.listen()
            probe.settimeout(8)
            routes["probe"] = probe.getsockname()[1]
        if action in ("browser", "serve"):
            if "ports" in options:
                entry, preview = options["ports"]
            origin = f"http://{HOST}:{entry}"
        if action in ("websocket", "browser", "cluster", "serve", "desktop"):
            gate_config += f"[WebSocket]\nOrigin={origin}\n" + node_list(routes)
        start("GateServer", gate_config, b"Gate Server listen")
        if action == "protocol":
            probe_email = "sample@example.invalid"
            check("未配置验证码服务时网关返回 1002，仍可正常登录",
                  gateway(gate, {"email": probe_email}, "/get_varifycode")
                  == {"email": probe_email, "error": 1002})
        if action == "auth":
            verify_mail(db, gate, inbox, check)
            email = "seven@example.invalid"
            check("错误 JSON", gateway(gate, b"{") == {"error": 1001})
            check("拒绝错误口令", gateway(gate, {"email": email, "passwd": keys["user8"]}) == {"error": 1009})
            check("无可用节点", gateway(gate, {"email": email, "passwd": keys["user7"]}) == {"error": 1002})
        for name in nodes:
            start("ChatServer", mysql + redis + chat_config(state, nodes, name), b"ChatServer ready", name)

        def connect(node="node_a"):
            return stack.enter_context(socket.create_connection((HOST, nodes[node]), timeout=12))

        def ticket(uid, name, node="node_a"):
            reply = gateway(gate, {"email": name + "@example.invalid", "passwd": keys[f"user{uid}"]})
            check(f"账号 {uid} 分配到 {node}", reply.get("error") == 0 and reply.get("host") == HOST
                  and reply.get("port") == str(nodes[node]) and reply.get("uid") == uid
                  and reply.get("token") and "pwd" not in reply and "passwd" not in reply)
            sensitive.append(reply["token"])
            login = {"uid": uid, "token": reply["token"]}
            if action in ("websocket", "cluster"):
                check(f"网关返回已配置节点路径 {uid}", reply.get("ws_path") == f"/ws/{node}")
            if action == "websocket":
                return reply["ws_path"], login
            return login

        if action == "serve":
            serve_preview(db, gate, file_port, origin, preview, options["work"], processes, inbox.deliveries)
        elif action == "desktop":
            verify_desktop(db, gate, file_port, options, check, sensitive)
        elif action == "browser":
            verify_browser(db, gate, file_port, origin, preview, options["work"], check, sensitive, inbox,
                           options["check_idle"], two_nodes)
            check("浏览器获取四封隔离邮件，拒收无记录，重发沿用原码，重置后清除",
                  [address for address, _ in inbox.deliveries] == [
                      "sample@example.invalid", "reset@example.invalid",
                      "sample@example.invalid", "sample@example.invalid"]
                  and inbox.deliveries[0] == inbox.deliveries[2]
                  and db.redis("EXISTS code_sample@example.invalid") == ["0"]
                  and db.redis("GET code_reset@example.invalid") == [inbox.deliveries[1][1]]
                  and db.redis("EXISTS code_bounce@example.invalid") == ["0"])
        elif action == "cluster":
            verify_cluster(db, connect, ticket, check, marker)
        elif action == "protocol":
            verify_protocol(db, connect, ticket, check, sensitive, log)
        elif action == "websocket":
            verify_websocket(db, gate, origin, probe, ticket, check, sensitive, options["check_idle"])
        else:
            verify_auth(db, connect, ticket, check, gate, file_port, marker, sensitive)
            verify_registration(db, gate, inbox, check, sensitive, connect)
            verify_password_reset(db, gate, inbox, check, sensitive, connect)
    if action in ("auth", "browser", "serve", "desktop"):
        sensitive.extend(address for address, _ in inbox.deliveries)
        diagnostics = b"".join(output)
        check("服务输出不含验证码或邮件正文", b"code_" not in diagnostics
              and "您的验证码为".encode() not in diagnostics
              and all(not re.search(rb"(?<![0-9a-z])" + code.encode() + rb"(?![0-9a-z])", diagnostics)
                      for _, code in inbox.deliveries))
    if two_nodes:
        check("两个节点退出后都已注销计数", db.redis("HLEN logincount") == ["0"])
    check("所有服务正常退出且输出无口令、令牌及正文",
          all(value.encode() not in b"".join(output) for value in sensitive))
    if action == "serve":
        log("前端和后端服务已停止")
        return
    suite = {"protocol": "协议", "auth": "鉴权", "websocket": "WebSocket",
             "browser": "浏览器", "cluster": "双节点", "desktop": "桌面端"}[action]
    log(f"{suite}集成检查通过 {passed} 项")


def delivered_code(gate, inbox, check, address, purpose):
    before = len(inbox.deliveries)
    reply = gateway(gate, {"email": address}, "/get_varifycode")
    check(f"为{purpose}投递隔离邮件", reply == {"error": 0, "email": address}
          and len(inbox.deliveries) == before + 1 and inbox.deliveries[-1][0] == address)
    return inbox.deliveries[-1][1]


def verify_registration(db, gate, inbox, check, sensitive, connect):
    from concurrent.futures import ThreadPoolExecutor

    email = "signup@example.invalid"
    key = "code_" + email
    password = secrets.token_hex(6) + "!@."
    sensitive.append(password)

    def send(address=email):
        return delivered_code(gate, inbox, check, address, "注册")

    def post(**changes):
        return gateway(gate, {**body, **changes}, "/user_register")

    def wrong(code):
        return ("1" if code[0] == "0" else "0") + code[1:]

    body = {"name": "　晨光 ", "email": email, "passwd": password, "confirm": password,
            "sex": 0, "icon": ":/res/head_2.jpg", "varifycode": send()}
    code = body["varifycode"]
    check("拒绝错误注册 JSON、身份字段、非法头像、名字和验证码格式",
          gateway(gate, b"{", "/user_register") == {"error": 1001} and
          all(post(**invalid) == {"error": 1001} for invalid in [
              {"uid": 7}, {"email": "bad"}, {"icon": "file:///invalid"}, {"sex": 1},
              {"name": "　"}, {"name": "值" * 22}, {"varifycode": 1234}, {"varifycode": "ABCD"}]))
    check("口令不一致或超长时不消耗验证码",
          post(confirm=password[:-1]) == post(passwd=password + "1", confirm=password + "1")
          == {"error": 1006} and db.redis("GET " + key) == [code])
    check("验证码与邮箱绑定，错误邮箱没有可用码", post(email="other@example.invalid") == {"error": 1003})
    check("五次填错后原码失效", [post(varifycode=wrong(code)) for _ in range(5)]
          == [{"error": 1004}] * 4 + [{"error": 1003}] and post() == {"error": 1003})
    db.redis("DEL mail_wait:" + email)
    body["varifycode"] = send()
    db.redis(f"PEXPIRE {key} 1")
    threading.Event().wait(0.05)
    check("过期验证码不能注册", post() == {"error": 1003})
    db.redis(f"LPUSH {key} invalid")
    check("Redis 异常时拒绝注册", post() == {"error": 1012})
    db.redis(f"DEL {key} mail_wait:{email}")
    code = body["varifycode"] = send()
    db.redis(f"EXPIRE {key} 120")
    check("一次错误保留验证码", post(varifycode=wrong(code)) == {"error": 1004}
          and db.redis(f"GET {key}") == [code])
    db.sql("""
        DELIMITER $$
        CREATE TRIGGER registration_case BEFORE INSERT ON user FOR EACH ROW
        BEGIN
            IF NEW.name='模拟失败' THEN
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';
            ELSEIF @first_collision IS NULL THEN
                SET @first_collision=1;
                SET NEW.lightchat_id='demoten';
            END IF;
        END$$
        DELIMITER ;
    """, "lightchat")
    check("写入失败无新用户，验证码可立即重试且不续期",
          post(name="模拟失败") == {"error": 1012}
          and db.sql("SELECT COUNT(*) FROM user WHERE email='signup@example.invalid'", "lightchat") == ["0"]
          and db.redis("GET " + key) == [code] and 0 < int(db.redis("TTL " + key)[0]) <= 120)
    result = post()
    db.sql("DROP TRIGGER registration_case", "lightchat")
    uid, handle = result.get("uid"), result.get("lightchat_id")
    check("随机 ID 首次碰撞后重试成功，响应无口令或验证码",
          type(uid) is int and uid >= 1111 and re.fullmatch("[a-z0-9]{8,12}", handle) and
          result == {"error": 0, "uid": uid, "email": email, "name": "晨光",
                     "icon": body["icon"], "lightchat_id": handle})
    check("新账号含头像、空介绍、未知性别和空修改日期，口令仅存哈希",
          db.sql(f"""SELECT uid,name,lightchat_id,icon,sex,`desc`='',lightchat_id_updated_at IS NULL,
                     LEFT(pwd,3)='$y$' FROM user WHERE email='{email}'""", "lightchat") ==
          [f"{uid}\t晨光\t{handle}\t{body['icon']}\t0\t1\t1\t1"])
    check("成功后清除验证码与错误计数，无法重复注册",
          db.redis(f"EXISTS {key} code_errors:{email}") == ["0"] and post() == {"error": 1003})
    db.redis("DEL mail_wait:" + email)
    check("新码不能重复注册同一邮箱", post(varifycode=send(), name="重复") == {"error": 1005})
    check("新账号拒绝错误口令和带零字节的输入", all(
        gateway(gate, {"email": email, "passwd": value}) == {"error": 1009}
        for value in [password[:-1], password + "\0"]))
    ticket = gateway(gate, {"email": email, "passwd": password})
    check("注册后可以登录", ticket.get("uid") == uid and ticket.get("lightchat_id") == handle
          and bool(ticket.get("token")) and ticket["error"] == 0)
    sensitive.append(ticket["token"])
    client = connect()
    account = request(client, 1005, {"uid": uid, "token": ticket["token"]})
    check("新号的登录资料完整，没有好友、申请和历史",
          account.get("error") == 0 and account.get("name") == "晨光" and account.get("uid") == uid
          and account.get("icon") == body["icon"] and account.get("sex") == 0
          and "pwd" not in account and not account.get("friend_list") and not account.get("apply_list")
          and request(client, 1025, {"uid": uid, "thread_id": 0}).get("load_more") is False)
    client.close()

    other = "another@example.invalid"
    other_code = send(other)
    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(workers.map(lambda _: post(email=other, varifycode=other_code), range(2)))
    check("同名可注册，同一码同时提交只建一个账号，两次加盐结果不同",
          sum(row["error"] == 0 for row in results) == 1
          and all(row["error"] in (0, 1003, 1012) for row in results)
          and db.sql("SELECT COUNT(*),COUNT(DISTINCT pwd) FROM user WHERE name='晨光'", "lightchat")
          == ["2\t2"] and db.redis("EXISTS code_" + other) == ["0"])


def verify_password_reset(db, gate, inbox, check, sensitive, connect):
    from concurrent.futures import ThreadPoolExecutor

    friends = db.sql("SELECT friend_id FROM friend WHERE self_id=10 AND status=1", "lightchat")
    email = "ten@example.invalid"
    key = "code_" + email
    password = secrets.token_hex(6) + "!."
    sensitive.append(password)

    def send(address=email):
        return delivered_code(gate, inbox, check, address, "重置")

    def post(**changes):
        return gateway(gate, {**body, **changes}, "/reset_pwd")

    def login(value):
        return gateway(gate, {"email": email, "passwd": value})

    code = send()
    body = {"user": "demoten", "email": email, "passwd": password, "varifycode": code}
    check("拒绝重置的错误 JSON、额外字段、无效 ID、邮箱和验证码",
          gateway(gate, b"{", "/reset_pwd") == {"error": 1001}
          and all(post(**bad) == {"error": 1001} for bad in [
              {"uid": 10}, {"confirm": password}, {"user": 10}, {"user": "　"}, {"user": "a" * 21},
              {"email": "bad"}, {"varifycode": "ABCD"}]))
    check("非法新口令不消耗验证码", all(post(passwd=value) == {"error": 1006}
          for value in (password[:5], password + "!!", password + " "))
          and db.redis("GET " + key) == [code])
    wrong = ("1" if code[0] == "0" else "0") + code[1:]
    check("先核对验证码，再核对身份", post(user="newid007", varifycode=wrong) == {"error": 1004}
          and post(email="other@example.invalid") == {"error": 1003})
    db.redis(f"PEXPIRE {key} 1")
    threading.Event().wait(0.05)
    check("已过期的码不能重置", post() == {"error": 1003})
    db.redis(f"DEL mail_wait:{email}")
    code = body["varifycode"] = send()
    db.redis(f"EXPIRE {key} 120")
    alias = "Ten@example.invalid"
    check("邮箱大小写不一致，即使有独立的码也不更新",
          post(email=alias, varifycode=send(alias)) == {"error": 1007})
    check("拒绝其他人的 ID、数字 uid、大小写不符和不存在的 ID",
          all(post(user=value) == {"error": 1007} for value in ("newid007", "10", "DemoTen", "missing"))
          and db.redis("GET " + key) == [code])
    original = login(db.keys["user10"])
    check("身份核对失败后仍可使用原口令", original.get("uid") == 10 and bool(original.get("token")))
    sensitive.append(original["token"])
    active = connect()
    check("重置前原票据可进入聊天", request(active, 1005, {"uid": 10, "token": original["token"]}).get("error") == 0)
    db.sql("""CREATE TRIGGER reject_reset BEFORE UPDATE ON user FOR EACH ROW
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';""", "lightchat")
    check("重置写库失败不续期、不清码、不撤销票据、不改变口令",
          post() == {"error": 1008} and db.redis("GET " + key) == [code]
          and 0 < int(db.redis("TTL " + key)[0]) <= 120 and db.redis("GET utoken_10") == [original["token"]]
          and login(password) == {"error": 1009})
    db.sql("DROP TRIGGER reject_reset", "lightchat")
    success = {"error": 0, "email": email, "lightchat_id": "demoten"}
    with ThreadPoolExecutor(max_workers=2) as workers:
        replies = list(workers.map(lambda _: post(), range(2)))
    check("重试同一码只更新一次，成功应答不含口令或验证码",
          replies.count(success) == 1 and all(row in (success, {"error": 1003}, {"error": 1012})
                                               for row in replies))
    check("重置成功清码，重放不能修改口令", db.redis(f"EXISTS {key} code_errors:{email}") == ["0"]
          and post(passwd=password[:-1]) == {"error": 1003})
    check("旧票据无法重新连接，旧口令不能登录",
          db.redis("EXISTS utoken_10") == ["0"]
          and request(connect(), 1005, {"uid": 10, "token": original["token"]}) == {"error": 1011}
          and login(db.keys["user10"]) == {"error": 1009})
    check("合成账号重置后保存哈希，资料和其他账号不变", db.sql("""
        SELECT uid,name,lightchat_id,LEFT(pwd,3)='$y$' FROM user WHERE uid=10;
        SELECT COUNT(*) FROM user WHERE uid IN (7,8) AND LEFT(pwd,3) <> '$y$';
    """, "lightchat") == ["10\tTen\tdemoten\t1", "2"])
    check("重置不会立即中断已登录连接", request(active, 1023, {"fromuid": 10}) == {"error": 0})
    new = login(password)
    check("新口令可以登录原账号", new.get("uid") == 10 and new.get("lightchat_id") == "demoten"
          and bool(new.get("token")) and new["token"] != original["token"])
    sensitive.append(new["token"])
    account = request(connect(), 1005, {"uid": 10, "token": new["token"]})
    check("新票据可进入聊天并保留原有好友", account.get("error") == 0 and account.get("uid") == 10
          and friends and {int(uid) for uid in friends} == {row["uid"] for row in account.get("friend_list", [])})
    check("新口令进入聊天后旧连接收到下线通知", response(active, 1021) == {"error": 0, "uid": 10})


def verify_auth(db, connect, ticket, check, gate, file_port, marker, sensitive):
    email = "seven@example.invalid"
    client = connect()
    check("未登录不能查找用户", request(client, 1007, {"uid": "demoeight"}) == {"error": 1011})
    check("无令牌记录", request(client, 1005, {"uid": 7, "token": marker}) == {"error": 1011})
    seven = ticket(7, "seven")
    check("错误令牌", request(client, 1005, {"uid": 7, "token": marker}) == {"error": 1010})
    check("登录失败后无权读取列表",
          request(client, 1025, {"uid": 7, "thread_id": 0}) == {"error": 1011})
    check("拒绝空口令", gateway(gate, {"email": email, "passwd": ""}) == {"error": 1009})
    check("拒绝错误字段类型", gateway(gate, {"email": [], "passwd": marker}) == {"error": 1001})
    check("拒绝不存在的账号", gateway(gate, {"email": "none@example.invalid", "passwd": marker})
          == {"error": 1009})
    check("拒绝非对象", request(client, 1005, b"[]") == {"error": 1001})
    login = request(client, 1005, seven)
    check("登录与好友备注", login.get("error") == 0 and login.get("uid") == 7
          and any(f["uid"] == 8 and f["remark"] == "甲" and f["relation_active"]
                  for f in login.get("friend_list", [])))
    cache = db.redis("GET ubaseinfo_7\nGET lightchatidinfo_demoseven")
    check("登录响应和用户缓存无口令",
          bool(cache) and all(value not in json.dumps(login) + "".join(cache) for value in sensitive))
    eight = ticket(8, "eight")
    check("禁止原连接换绑", request(client, 1005, eight) == {"error": 1011})
    check("原账号心跳", request(client, 1023, {"fromuid": 7}) == {"error": 0})
    for msg, data in [(1023, {"fromuid": 8}), (1025, {"uid": 8, "thread_id": 0}),
                      (1027, {"uid": 8, "other_id": 7}), (1029, {"uid": 8, "thread_id": 9}),
                      (1039, {"uid": 8, "thread_id": 9, "last_read_message_id": 41}),
                      (1041, {"uid": 8, "friend_id": 7, "remark": "其他"}),
                      (1043, {"uid": 8, "friend_id": 7}),
                      (1045, {"uid": 8, "friend_id": 7})]:
        check(f"拒绝伪造身份 {msg}", request(client, msg, data) == {"error": 1011})
    check("查询本人私聊列表",
          [t["thread_id"] for t in request(client, 1025, {"uid": 7, "thread_id": 0})["threads"]] == [9])
    check("获取本人私聊", request(client, 1027, {"uid": 7, "other_id": 8})["thread_id"] == 9)
    history = {"thread_id": 9, "message_id": 0}
    messages = request(client, 1029, history)["chat_datas"]
    check("成员能读取历史", len(messages) == 1 and messages[0]["msg_content"] == marker)
    outsider = connect()
    ten = ticket(10, "ten")
    check("第三个账号正常登录", request(outsider, 1005, ten)["error"] == 0)
    check("好友关系返回公开资料", request(client, 1045, {"uid": 7, "friend_id": 8}).get("lightchat_id")
          == "demoeight")
    check("非好友不返回资料", request(outsider, 1045, {"uid": 10, "friend_id": 8})
          == {"error": 0, "uid": 10, "friend_id": 8, "relation_active": False})
    verify_search(db, client, outsider, check)
    verify_applications(db, client, outsider, connect, eight, check, sensitive)
    verify_remarks(db, client, outsider, check, sensitive)
    verify_profile(db, client, outsider, check, sensitive)
    check("拒绝非成员历史", request(outsider, 1029, history) == {"error": 1011})
    check("拒绝非成员已读", request(outsider, 1039, {
        "uid": 10, "thread_id": 9, "last_read_message_id": 41}) == {"error": 1011})
    for sock, sender, peer, label in [(client, 8, 7, "伪造发送者"), (client, 7, 10, "收件人不匹配"),
                                      (outsider, 10, 7, "非成员发信")]:
        data = {"thread_id": 9, "fromuid": sender, "touid": peer,
                "text_array": [{"unique_id": "probe", "content": marker}]}
        check("拒绝" + label, request(sock, 1017, data)["error"] == 1017)
    check("拒绝后消息和游标未变化", db.sql("""
        SELECT COUNT(*) FROM chat_message WHERE thread_id=9;
        SELECT user_id,last_read_message_id FROM chat_thread_read_state WHERE thread_id=9 ORDER BY user_id;
    """, "lightchat") == ["1", "7\t0", "8\t0"])

    fresh, sender = verify_avatar(db, client, outsider, seven, eight, file_port, connect, ticket, check, sensitive)
    verify_uploads(db, file_port, fresh, eight, seven, check, sensitive)
    verify_file_messages(db, file_port, fresh, eight, ten, sender, connect(), check, sensitive)


def verify_avatar(db, client, other, login, friend, port, connect, ticket, check, sensitive):
    def png(width, height):
        def chunk(tag, data):
            return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

        header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
        pixels = (b"\0" + b"\xff\0\0" * width) * height
        return base64.b64encode(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
                                + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b"")).decode()

    def upload(expected=200, **fields):
        return gateway(port, {**login, "file_id": "", "file_name": "avatar.png", "data": image, **fields},
                       "/avatar/upload", expected)

    image = png(512, 512)
    sensitive.append(image[:60])
    directory = db.state / "FileServer" / "avatars"
    check("头像上传要求当前账号的有效票据", upload(401, uid=8) == {"error": 1010}
          and upload(401, token="invalid") == {"error": 1010} and upload(400, token="") == {"error": 1})
    check("拒绝指定编号、错误文件名、无效编码、破损 PNG 和非正方形图片",
          all(upload(400, **fields) == {"error": 1} for fields in (
              {"file_id": "existing"}, {"file_name": "image.jpg"}, {"data": "!"}, {"data": "YQ=="},
              {"data": png(10, 11)})))
    check("头像尺寸和字节越界不写入文件", upload(413, data=png(513, 513)) == {"error": 5}
          and upload(413, data=base64.b64encode(bytes(2 * 1024 * 1024 + 1)).decode()) == {"error": 5}
          and not any(directory.iterdir()))
    directory.rmdir()
    check("头像目录不可用时上传失败", upload(500) == {"error": 4})
    directory.mkdir(mode=0o700)
    saved = upload()
    file_id = saved.get("file_id", "")
    url = "media://avatar/" + file_id
    check("重试接受 512 像素 PNG，只返回文件信息和媒体地址",
          re.fullmatch(r"avatar_[0-9a-f]{32}", file_id) and saved == {
              "error": 0, "file_id": file_id, "media_url": url, "file_name": "avatar.png",
              "file_size": (directory / (file_id + ".png")).stat().st_size}
          and (directory / (file_id + ".png")).read_bytes()[:24].endswith(struct.pack(">II", 512, 512)))

    def download(viewer=login, target=file_id, etag=None):
        headers = {"X-LightChat-Uid": str(viewer["uid"]), "Authorization": "Bearer " + viewer["token"]} if viewer else {}
        if etag:
            headers["If-None-Match"] = etag
        client = http.client.HTTPConnection(HOST, port, timeout=12)
        try:
            client.request("GET", "/media/get?file_id=" + target, headers=headers)
            response = client.getresponse()
            return response.status, response.read(), response.headers
        finally:
            client.close()

    check("未绑定的上传不能下载，拒绝无效头像编号",
          download()[0] == 404 and download(target="file_123")[0] == 400
          and download(target=file_id + "&extra=1")[0] == 400)
    check("头像下载需要匹配账号的登录票据", download(None)[0] == 401
          and download({**login, "uid": 8})[0] == 401 and download({**login, "token": "invalid"})[0] == 401)

    def save(icon=url):
        return request(client, 1037, {"uid": 7, "icon": icon})

    check("头像不能跨账号保存，拒绝未签发的地址和其他字段",
          request(other, 1037, {"uid": 10, "icon": url}) == {"error": 1011}
          and request(client, 1037, {"uid": 10, "icon": url}) == {"error": 1011}
          and request(client, 1037, {"uid": 7, "icon": url, "sex": 0}) == {"error": 1001}
          and save("media://avatar/avatar_" + "0" * 32) == {"error": 1011})
    db.sql("""CREATE TRIGGER reject_icon BEFORE UPDATE ON user FOR EACH ROW
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';""", "lightchat")
    check("头像保存失败保留原资料", save() == {"error": 1014}
          and db.sql("SELECT COUNT(*) FROM user WHERE uid=7 AND icon=''", "lightchat") == ["1"])
    db.sql("DROP TRIGGER reject_icon", "lightchat")
    result = save()
    check("原地址重试成功，保留其他资料并刷新两份缓存",
          result.get("error") == 0 and result.get("icon") == url and result.get("uid") == 7
          and result.get("sex") == 2 and result.get("name") == "仅名字" and result.get("lightchat_id") == "newid007"
          and db.sql("SELECT icon FROM user WHERE uid=7", "lightchat") == [url]
          and all(json.loads("".join(db.redis("GET " + key)))["icon"] == url
                  for key in ("ubaseinfo_7", "lightchatidinfo_newid007")))
    db.redis("DEL avatar_owner:" + url)
    check("授权过期不能重新绑定", save() == {"error": 1011})
    path = directory / (file_id + ".png")
    data = path.read_bytes()
    status, body, headers = download()
    tag = headers.get("ETag")
    check("绑定许可过期后仍可下载本人当前头像，内容与落盘文件相同",
          status == 200 and body == data and headers["Content-Type"] == "image/png"
          and headers["Cache-Control"] == "private, no-cache" and headers["Vary"] == "X-LightChat-Uid"
          and tag == f'"{file_id}"')
    check("双向好友可下载头像，校验缓存命中时无正文",
          download(friend)[:2] == (200, data) and download(friend, etag=tag)[:2] == (304, b"")
          and download(friend, etag='"other"')[:2] == (200, data))
    for mine, peer in ((0, 1), (1, 0), (0, 0)):
        db.sql(f"""UPDATE friend SET status={mine} WHERE self_id=8 AND friend_id=7;
                   UPDATE friend SET status={peer} WHERE self_id=7 AND friend_id=8;""", "lightchat")
        denied, _, policy = download(friend, etag=tag)
        check(f"关系失效时拒绝缓存复用和下载 {mine}/{peer}", denied == 404
              and policy.get("ETag") is None and policy["Cache-Control"] == "no-store" and download(friend)[0] == 404)
    db.sql("UPDATE friend SET status=1 WHERE (self_id,friend_id) IN ((7,8),(8,7))", "lightchat")
    legacy = "avatar_1700000000000000_abcd"
    db.sql(f"UPDATE user SET icon='media://avatar/{legacy}' WHERE uid=7", "lightchat")
    check("换图后旧文件不再可读，新图缺失返回 404", download(etag=tag)[0] == 404
          and download(friend)[0] == 404 and download(target=legacy)[0] == 404)
    old = directory / (legacy + ".bin")
    old.write_bytes(b"invalid")
    check("旧版文件必须能解码为合规头像", download(friend, legacy)[0] == 404)
    old.write_bytes(base64.b64decode(image))
    check("按旧编号读取合成的旧版 PNG", download(friend, legacy)[:2] == (200, data))
    old.unlink()
    db.sql(f"UPDATE user SET icon='{url}' WHERE uid=7", "lightchat")
    fresh = ticket(7, "seven")
    sender = connect()
    check("重新登录保留头像地址，旧票据不能再上传", request(sender, 1005, fresh).get("icon") == url
          and upload(401) == {"error": 1010} and len(list(directory.iterdir())) == 1)
    check("重新登录后旧票据无法校验缓存，新票据可读",
          download(etag=tag)[0] == 401 and download(fresh)[:2] == (200, data))
    path.unlink()
    check("当前头像文件缺失时不复用旧缓存", download(fresh, etag=tag)[0] == 404)
    return fresh, sender


def verify_file_messages(db, port, owner, other, outsider, sender, receiver, check, sensitive):
    key = "41111111-2222-4333-8444-555555555555"
    first = bytes(range(256)) * 64
    meta = {"file_id": key, "file_name": "湖面.png", "file_size": len(first) + 3}
    fields = {**owner, **meta, "unique_id": key}
    receipt = "file_complete:" + key
    sensitive.extend([key, meta["file_name"]])

    def content(**changes):
        return json.dumps({**meta, "msg_type": "file", **changes}, ensure_ascii=False, separators=(",", ":"))

    def post(client=sender, uid=7, peer=8, thread=9, token=key, text=None):
        return request(client, 1017, {"fromuid": uid, "touid": peer, "thread_id": thread,
                                    "text_array": [{"unique_id": token, "content": text or content()}]})

    def write(offset, data, status=200):
        return gateway(port, {**fields, "offset": offset, "category": "file", "data": data},
                       "/file/upload/chunk", status)

    def download(message, offset=0, viewer=other, target=key, status=200):
        headers = {"X-LightChat-Uid": str(viewer["uid"]), "Authorization": "Bearer " + viewer["token"]} if viewer else {}
        if message is not None:
            headers["X-LightChat-Message"] = str(message)
        client = http.client.HTTPConnection(HOST, port, timeout=12)
        try:
            client.request("GET", f"/file/download/chunk?file_id={target}&offset={offset}", headers=headers)
            reply = client.getresponse()
            body = json.loads(reply.read())
            if reply.status != status or reply.headers.get("Cache-Control") != "no-store":
                return None
            if status != 200:
                return body == {"error": {400: 1, 401: 1010, 404: 404, 500: 4}[status]}
            return body
        finally:
            client.close()

    check("文件接收方登录", request(receiver, 1005, other)["error"] == 0)
    check("未上传或只写入一部分时禁止发文件",
          post()["error"] == 1013 and gateway(port, fields, "/file/upload/init")["offset"] == 0
          and write(0, base64.b64encode(first).decode())["offset"] == 16384 and post()["error"] == 1013)
    db.redis("SET " + receipt + " busy")
    check("完成登记冲突不覆盖原值，不确认完成", write(16384, "AP9B", 500) == {"error": 4}
          and db.redis("GET " + receipt) == ["busy"] and post()["error"] == 1013)
    db.redis("DEL " + receipt)
    check("重新初始化已写满的文件补登记", gateway(port, fields, "/file/upload/init").get("complete") is True)
    check("上传完成但没有文件消息不能下载", download(41, status=404))
    check("禁止非上传者引用，核对私聊和接收方", post(receiver, 8, 7)["error"] == 1013
          and post(peer=10)["error"] == 1017 and post(thread=9999)["error"] == 1017)
    check("禁止伪造文件名、长度或编号", post(text=content(file_name="其他.png"))["error"] == 1013
          and post(text=content(file_size=4))["error"] == 1013
          and post(text=content(file_id="5" + key[1:]))["error"] == 1001)
    db.sql("UPDATE friend SET status=0 WHERE self_id=8 AND friend_id=7", "lightchat")
    check("关系失效时不能发文件", post()["error"] == 1017)
    db.sql("UPDATE friend SET status=1 WHERE self_id=8 AND friend_id=7", "lightchat")
    check("拒绝的文件消息未推送且未写库", request(receiver, 1023, {"fromuid": 8}) == {"error": 0}
          and db.sql("SELECT COUNT(*) FROM chat_message WHERE thread_id=9", "lightchat") == ["1"])
    db.sql("""CREATE TRIGGER reject_file BEFORE INSERT ON chat_message FOR EACH ROW
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';""", "lightchat")
    check("写入失败返回任务号便于重试", post() == {"error": 1013, "fromuid": 7, "touid": 8,
          "thread_id": 9, "unique_id": key})
    db.sql("DROP TRIGGER reject_file", "lightchat")
    ack = post()
    row = ack["chat_datas"][0]
    check("文件消息确认和推送一致", ack["error"] == 0 and row["file_id"] == row["unique_id"] == key
          and row["content"] == content() and response(receiver, 1019) == ack)
    check("重复发送同一文件复用原消息编号和时间", post() == ack and response(receiver, 1019) == ack)
    check("复用文件消息号不能换成不同正文", post(text="替换")["error"] == 1013
          and request(receiver, 1023, {"fromuid": 8}) == {"error": 0})
    text = post(token="a" * 32)
    check("手动粘贴相同 JSON 仍按文字收发", "file_id" not in text["chat_datas"][0]
          and response(receiver, 1019) == text)
    for client, mine in ((sender, True), (receiver, False)):
        rows = request(client, 1029, {"thread_id": 9, "message_id": 41})["chat_datas"]
        check("两端历史保留文件和普通文字，重试只落一条 " + ("本人" if mine else "对方"),
              len(rows) == 2 and rows[0]["msg_id"] == row["message_id"] and rows[0]["file_id"] == key
              and rows[0].get("client_id") == (key if mine else None)
              and rows[0]["msg_content"] == rows[1]["msg_content"] == content() and "file_id" not in rows[1])

    mid = row["message_id"]
    check("每次取块都要求当前票据和合法消息号",
          download(mid, viewer=None, status=401) and download(mid, viewer={**owner, "uid": 8}, status=401)
          and all(download(value, status=400) for value in (None, 0, -1, "1.5")))
    check("仅接收方能读取对应消息，非成员、本人发送和相同文字均不可用",
          download(mid, viewer=owner, status=404) and download(mid, viewer=outsider, status=404)
          and download(text["chat_datas"][0]["message_id"], status=404)
          and download(mid, target="5" + key[1:], status=404))
    check("拒绝无效文件编号、负偏移与额外字段", download(mid, target="bad", status=400)
          and download(mid, -1, status=400) and download(mid, "0&offset=1", status=400))

    def expected(offset):
        data = (first + b"\0\xffA")[offset:offset + 16384]
        return {"error": 0, "file_id": key, "file_size": 16387, "offset": offset,
                "complete": offset + len(data) >= 16387, "data": base64.b64encode(data).decode()}

    # 临时把文件消息关联到八号和十号的私聊，收件人和文件本身都没变。
    db.sql(f"UPDATE chat_message SET thread_id=71 WHERE message_id={mid}", "lightchat")
    check("私聊成员与实际收发双方不一致时拒绝取块", download(mid, status=404))
    db.sql(f"UPDATE chat_message SET thread_id=9 WHERE message_id={mid}", "lightchat")
    check("首块为 16 KiB，重复和非对齐请求逐字节一致",
          all(download(mid, offset) == expected(offset) for offset in (0, 0, 1, 3)))
    db.sql("UPDATE friend SET status=0 WHERE self_id=8 AND friend_id=7", "lightchat")
    check("接收方删除好友后不能继续取块", download(mid, 16384, status=404))
    db.sql("UPDATE friend SET status=1 WHERE self_id=8 AND friend_id=7; "
           "UPDATE friend SET status=0 WHERE self_id=7 AND friend_id=8", "lightchat")
    db.redis("DEL " + receipt)
    check("发送方单删不影响可见历史，完成登记过期仍可取末块和空结束块",
          all(download(mid, offset) == expected(offset) for offset in (16384, 16386, 16387, 16388)))
    db.sql("UPDATE friend SET status=1 WHERE self_id=7 AND friend_id=8", "lightchat")
    directory = db.state / "FileServer" / "uploads"
    meta_path = directory / (key + ".meta.json")
    saved = json.loads(meta_path.read_text())
    for attr, value in (("uid", 10), ("file_name", "其他.png"), ("file_size", 16388)):
        meta_path.write_text(json.dumps({**saved, attr: value}))
        check("拒绝读取与上传记录不符的消息 " + attr, download(mid, status=404))
    meta_path.write_text(json.dumps(saved))
    path = directory / (key + ".bin")
    path.write_bytes(first)
    check("文件截短时不返回片段", download(mid, status=500))
    path.unlink()
    check("历史记录对应文件已丢失时返回未找到", download(mid, status=404))


def verify_uploads(db, port, owner, other, expired, check, sensitive):
    from concurrent.futures import ThreadPoolExecutor

    base = "11111111-2222-4333-8444-555555555555"
    directory = db.state / "FileServer" / "uploads"
    name = "记录.bin"
    block = bytes(range(256)) * 64
    tail = b"\0\xffA"
    total = len(block) + len(tail)
    sensitive.extend([name, base64.b64encode(block).decode()])

    def send(offset=None, data=block, *, actor=owner, status=200, key=base, size=total, **changes):
        fields = {**actor, "unique_id": key, "file_id": key, "file_size": size, "file_name": name}
        if offset is not None:
            fields.update(offset=offset, category="file", data=base64.b64encode(data).decode())
        route = "/file/upload/init" if offset is None else "/file/upload/chunk"
        return gateway(port, {**fields, **changes}, route, status)

    def confirmed(offset, key=base, size=total):
        return {"error": 0, "unique_id": key, "file_id": key, "file_size": size, "file_name": name,
                "offset": offset, "complete": offset == size}

    part = directory / (base + ".part")
    final = directory / (base + ".bin")
    check("文件初始化拒绝失效票据、身份不符和越界大小",
          send(actor=expired, status=401) == {"error": 1010}
          and send(uid=other["uid"], status=401) == {"error": 1010}
          and send(size=0, status=400) == {"error": 1}
          and send(size=104857601, status=413) == {"error": 5})
    check("文件块必须先初始化，拒绝路径和非文件编号",
          send(0, status=404) == {"error": 404}
          and send(key="../a", status=400) == {"error": 1}
          and send(file_name="../a", status=400) == {"error": 1} and not list(directory.iterdir()))
    check("首次初始化只保存归属与元数据，不存票据或返回路径",
          send() == confirmed(0) and json.loads((directory / (base + ".meta.json")).read_text()) ==
          {"uid": owner["uid"], "file_name": name, "file_size": total})
    check("其他账号不能初始化或续写，分块也核对票据", send(actor=other, status=404) == {"error": 404}
          and send(0, actor=other, status=404) == {"error": 404}
          and send(0, actor=expired, status=401) == {"error": 1010})
    check("不可替换同一上传的名字、大小和任务编号",
          send(file_name="替换.bin", status=400) == {"error": 1}
          and send(0, size=total + 1, status=400) == {"error": 1}
          and send(0, unique_id="other", status=400) == {"error": 1})
    check("拒绝空块和超过 16 KiB 的块，未产生临时数据", send(0, b"", status=400) == {"error": 1}
          and send(0, block + b"x", status=413) == {"error": 5} and not part.exists())
    part.mkdir()
    check("存储错误不确认偏移", send(0, status=500) == {"error": 4})
    part.rmdir()
    check("首块写入 16 KiB，再次初始化从已写位置继续",
          send(0) == confirmed(16384) and send() == confirmed(16384)
          and part.read_bytes() == block and not final.exists())
    conflict = {"error": 6, "offset": 16384}
    check("重复、跳块和超长末块不改变数据", send(0, status=409) == conflict
          and send(16385, b"x", status=409) == conflict and send(16384, tail + b"x", status=413) == {"error": 5}
          and part.read_bytes() == block)
    check("末块完成后只保留完整文件，重试不重写",
          send(16384, tail) == confirmed(total) and send() == confirmed(total)
          and send(16384, tail, status=409) == {"error": 6, "offset": total}
          and send(actor=other, status=404) == {"error": 404}
          and not part.exists() and final.read_bytes() == block + tail)
    final.rename(part)
    check("末块已写但未改名时，重新初始化完成改名", send() == confirmed(total)
          and not part.exists() and final.read_bytes() == block + tail)

    key = "2" + base[1:]
    check("一字节文件初始化", send(key=key, size=1) == confirmed(0, key, 1))

    def last(_):
        return send(0, b"x", key=key, size=1, status=(200, 409))

    with ThreadPoolExecutor(max_workers=2) as workers:
        replies = list(workers.map(last, range(2)))
    check("同一字节并发写入只成功一次，另一次收到偏移冲突", confirmed(1, key, 1) in replies
          and {"error": 6, "offset": 1} in replies and (directory / (key + ".bin")).read_bytes() == b"x")

    key = "3" + base[1:]
    maximum = 100 * 1024 * 1024
    check("100 MiB 文件初始化", send(key=key, size=maximum) == confirmed(0, key, maximum))
    for offset in range(0, maximum, len(block)):
        content = struct.pack(">I", offset) + block[4:]
        if send(offset, content, key=key, size=maximum) != confirmed(offset + len(block), key, maximum):
            raise RuntimeError(f"文件偏移应答异常 {offset}")
    with (directory / (key + ".bin")).open("rb") as result:
        check("100 MiB 实传 6400 块，逐块核对落盘字节和结束位置",
              all(result.read(len(block)) == struct.pack(">I", offset) + block[4:]
                  for offset in range(0, maximum, len(block))) and not result.read(1))


def verify_applications(db, seven, ten, connect, ticket, check, sensitive):
    # 模拟导入的历史申请。接收人可以看到验证消息，不能读到申请人的私人备注。
    db.sql("""
        INSERT INTO friend_apply (from_uid,to_uid,descs,request_remark,status)
        VALUES (10,8,'历史消息','历史备注',1),(10,8,'首次申请','私人备注',0);
        INSERT INTO friend (self_id,friend_id) VALUES (8,10);
    """, "lightchat")
    eight = connect()
    login = request(eight, 1005, ticket)
    entries = login.get("apply_list", [])
    check("接收方只收到最新验证消息，不含申请人私人备注",
          login.get("error") == 0 and len(entries) == 1 and entries[0].get("uid") == 10
          and entries[0].get("desc") == "首次申请" and entries[0].get("status") == 0
          and "request_remark" not in entries[0] and "私人备注" not in json.dumps(login, ensure_ascii=False))

    db.sql("UPDATE friend SET status=0 WHERE self_id=8 AND friend_id=10", "lightchat")

    def send(message="我是 Ten", remark="八号", target=8, uid=10, sock=ten):
        return request(sock, 1009, {"uid": uid, "touid": target, "applyname": message, "remark": remark})

    def rows():
        return db.sql("""SELECT id,descs,request_remark,status FROM friend_apply
                         WHERE from_uid=10 AND to_uid=8 ORDER BY id""", "lightchat")

    ok = {"error": 0}
    original = rows()
    check("未登录不能申请", send(sock=connect()) == {"error": 1011})
    check("申请人必须与连接一致", send(sock=seven) == {"error": 1011})
    check("不能申请自己或不存在的用户", send(target=10) == send(target=999) == {"error": 1011})
    check("已是双向好友时拒绝申请", send(target=7) == {"error": 1017})
    check("申请字段类型及空白校验", send(1) == send(remark=None) == {"error": 1001}
          and send("　") == send(remark=" \t") == {"error": 1011})
    limit = "好" * 85
    check("拒绝多行及超长的消息或备注", all(send(msg, name) == {"error": 1011}
          for msg, name in [("a\nb", "a"), ("b", "a\rb"), (limit + "a", "b"), ("a", limit + "a")]))
    check("拒绝后原记录不变", rows() == original
          and db.sql("SELECT COUNT(*) FROM friend_apply", "lightchat") == ["2"])
    def notice(desc):
        return response(eight, 1011) == {
            "error": 0, "applyuid": 10, "name": "Ten", "desc": desc,
            "lightchat_id": "demoten", "sex": 0, "icon": "",
        }

    check("拒绝申请后接收方没有通知", request(eight, 1023, {"fromuid": 8}) == ok)
    check("两项均允许 255 字节", send(limit, limit) == ok and rows()[1].split("\t")[1:3] == [limit, limit])
    check("同节点收到完整验证消息且无私人字段", notice(limit))
    msg, name = "你好 🌙" + secrets.token_hex(8), "同桌" + secrets.token_hex(8)
    sensitive.extend([msg, name])
    expected = [original[0], original[1].split("\t")[0] + f"\t{msg}\t{name}\t0"]
    check("重发只更新同方向最新待处理申请", send("　" + msg, name + " ") == ok and rows() == expected)
    check("重复申请推送更新后的验证消息", notice(msg))
    check("同值重试只保留一份", send(msg, name) == ok and rows() == expected)
    check("同值重试的推送也只发给接收方", notice(msg))
    db.sql("""CREATE TRIGGER reject_apply BEFORE UPDATE ON friend_apply FOR EACH ROW
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test';""", "lightchat")
    check("写入失败不改变原申请", send() == {"error": 1014} and rows() == expected)
    check("写库失败不推送", request(eight, 1023, {"fromuid": 8}) == ok)
    db.sql("DROP TRIGGER reject_apply", "lightchat")
    check("失败后重试成功", send() == ok and rows()[-1].endswith("\t我是 Ten\t八号\t0"))
    check("失败重试后才通知接收方", notice("我是 Ten"))
    # 让八号成为第十一位申请人，即使登录快照只有十人，在线通知也要找到这一条。
    fixtures = ",".join(f"({uid},'样本','sample{uid}','sample{uid}@example.invalid','','','')"
                        for uid in range(20, 30))
    db.sql(f"""
        INSERT INTO user (uid,name,lightchat_id,email,pwd,icon,`desc`) VALUES {fixtures};
        INSERT INTO friend_apply (from_uid,to_uid,descs)
        SELECT uid,10,'较早申请' FROM user WHERE uid BETWEEN 20 AND 29;
    """, "lightchat")
    check("接收人已有十名申请人", db.sql(
        "SELECT COUNT(DISTINCT from_uid) FROM friend_apply WHERE to_uid=10", "lightchat") == ["10"])
    check("反向申请单独保存", send("我是 八号", "Ten", 10, 8, eight) == ok
          and db.sql("SELECT status FROM friend_apply WHERE from_uid=8 AND to_uid=10", "lightchat") == ["0"])
    check("第十一名申请人的反向通知使用八号的公开资料", response(ten, 1011) == {
        "error": 0, "applyuid": 8, "name": "八号", "desc": "我是 八号",
        "lightchat_id": "demoeight", "sex": 0, "icon": login["icon"],
    })
    page = request(ten, 1047, {"uid": 10, "apply_cursor": "0"})
    cursor = page.get("apply_cursor")
    check("按申请人分页且首屏只取十人", page.get("error") == 0 and page.get("uid") == 10
          and page["apply_more"] and isinstance(cursor, str) and int(cursor) > 0
          and {entry["uid"] for entry in page["apply_list"]} == set(range(20, 30))
          and len(page["apply_list"]) == 10)
    tail = request(ten, 1047, {"uid": 10, "apply_cursor": cursor})
    check("续页只返回第十一名申请人，不含私人备注", tail["error"] == 0 and not tail["apply_more"]
          and int(tail["apply_cursor"]) > int(cursor) and tail["apply_list"] == [{
              "uid": 8, "name": "八号", "desc": "我是 八号", "lightchat_id": "demoeight",
              "sex": 0, "icon": login["icon"], "status": 0,
          }])
    end = request(ten, 1047, {"uid": 10, "apply_cursor": tail["apply_cursor"]})
    check("末页后游标不回退", end.get("error") == 0 and not end["apply_more"]
          and not end.get("apply_list") and end["apply_cursor"] == tail["apply_cursor"])
    check("不能读取其他账号的申请页", request(eight, 1047, {"uid": 10, "apply_cursor": "0"}) == {"error": 1011})
    check("拒绝无效申请游标", request(ten, 1047, {"uid": 10, "apply_cursor": "-1"}) == {"error": 1001})
    db.sql("""UPDATE friend_apply SET status=1 WHERE from_uid=10 AND to_uid=8;
              INSERT INTO friend (self_id,friend_id) VALUES (10,8);""", "lightchat")
    prior = rows()
    check("单向关系允许重发，已处理的记录保留", send() == ok
          and rows()[:-1] == prior and rows()[-1].endswith("\t我是 Ten\t八号\t0"))
    check("单向好友重发申请仍有通知", notice("我是 Ten"))
    check("申请不自动加好友或建聊", db.sql("""
        SELECT COUNT(*) FROM friend WHERE self_id=8 AND friend_id=10 AND status=1;
        SELECT COUNT(*) FROM private_chat;
    """, "lightchat") == ["0", "1"])
    verify_approvals(db, ten, eight, seven, connect, check, sensitive, rows)
    db.sql("UPDATE friend SET status=0 WHERE self_id=10 AND friend_id=8", "lightchat")


def verify_approvals(db, ten, eight, seven, connect, check, sensitive, rows):
    def approve(sock=ten, uid=10, target=20, remark="同学", **extra):
        return request(sock, 1013, {"fromuid": uid, "touid": target, "remark": remark, **extra})

    invalid = {"error": 1011}
    rejected = {"error": 1017}
    check("未登录和代他人审批均被拒绝", approve(connect()) == approve(seven) == invalid)
    check("拒绝本人及不存在的申请人", approve(target=10) == approve(target=999) == invalid)
    check("没有对应方向的申请不能审批", approve(eight, 8, 20) == rejected)
    check("拒绝指定对方备注或非文本备注", approve(request_remark="其他") == approve(remark=1) == {"error": 1001})
    limit = "好" * 85
    check("审批拒绝空白、多行和超长备注", all(approve(remark=value) == invalid
          for value in ["　 ", "多\n行", limit + "a"]))
    check("原申请私人备注为空不能通过", approve() == rejected)
    db.sql("""
        UPDATE friend_apply SET request_remark='旧备注' WHERE from_uid IN (20,21) AND to_uid=10;
        INSERT INTO friend_apply (from_uid,to_uid,descs,request_remark,status)
        VALUES (21,10,'已处理','其他',1),(20,10,'最新','申请方备注',0);
        INSERT INTO friend (self_id,friend_id,remark,status,deleted_at) VALUES (20,10,'旧值',0,NOW());
    """, "lightchat")
    check("最新已处理时不通过更早的待处理记录", approve(target=21) == rejected)

    def state():
        return db.sql("""
            SELECT status FROM friend_apply WHERE from_uid=20 AND to_uid=10 ORDER BY id;
            SELECT self_id,remark,status,deleted_at IS NULL FROM friend
            WHERE (self_id=20 AND friend_id=10) OR (self_id=10 AND friend_id=20) ORDER BY self_id;
        """, "lightchat")

    # 第一条好友记录是新增，第二条才触发更新，确认整个事务回滚。
    db.sql("""CREATE TRIGGER reject_second BEFORE UPDATE ON friend FOR EACH ROW
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test';""", "lightchat")
    check("第二条关系写入失败时撤销第一条关系及审批", approve() == {"error": 1014}
          and state() == ["0", "0", "20\t旧值\t0\t0"])
    db.sql("DROP TRIGGER reject_second", "lightchat")

    def counts():
        return db.sql("""
            SELECT COUNT(*) FROM chat_thread;
            SELECT COUNT(*) FROM private_chat;
            SELECT COUNT(*) FROM chat_message;
        """, "lightchat")

    db.sql("""CREATE TRIGGER reject_chat BEFORE INSERT ON private_chat FOR EACH ROW
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';""", "lightchat")
    check("私聊写入失败不能留下空线程或新关系", approve() == {"error": 1014}
          and state() == ["0", "0", "20\t旧值\t0\t0"] and counts() == ["1", "1", "1"])
    db.sql("DROP TRIGGER reject_chat", "lightchat")

    # 先让验证消息入库，再让确认消息失败。不能留下孤立线程、消息或好友。
    db.sql("""
        DELIMITER $$
        CREATE TRIGGER reject_welcome BEFORE INSERT ON chat_message FOR EACH ROW
        BEGIN
            IF NEW.sender_id=10 THEN
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';
            END IF;
        END$$
        DELIMITER ;
    """, "lightchat")
    check("第二条初始消息失败时撤销审批、好友、会话和验证消息", approve() == {"error": 1014}
          and state() == ["0", "0", "20\t旧值\t0\t0"] and counts() == ["1", "1", "1"])
    db.sql("DROP TRIGGER reject_welcome", "lightchat")

    def initial(reply, profile, sock, recipient, desc, thread=None, old=(), read=0):
        tid = reply.get("thread_id")
        if not isinstance(tid, int) or tid <= 0 or (thread and tid != thread):
            return False
        page = request(sock, 1029, {"thread_id": tid, "message_id": 0})
        history = page.get("chat_datas", [])
        expected = ([(profile["uid"], desc)] if desc else []) + [(recipient, "We are friends now!")]
        if [(m["sender"], m["msg_content"]) for m in history] != [*old, *expected]:
            return False
        items = history[len(old):]
        if not all(m["thread_id"] == tid and m["status"] == 2 and m["unique_id"] == 0
                   and m["msg_id"] > 0 and "client_id" not in m and m["chat_time"] for m in items):
            return False
        return reply == {**profile, "error": 0, "thread_id": tid, "icon": "", "sex": 0,
                         **({"last_read_message_id": read} if read else {}),
                         "chat_datas": [{**m, "unique_id": ""} for m in items]}

    expected = ["0", "1", f"10\t{limit}\t1\t1", "20\t申请方备注\t1\t1"]
    created = approve(remark=limit)
    check("失败后重试允许 255 字节并恢复软删除关系", state() == expected and initial(created, {
        "uid": 20, "name": "样本", "lightchat_id": "sample20", "remark": limit,
    }, ten, 10, "最新"))
    check("重复通过不可覆盖备注或重复写入初始消息", approve() == rejected and state() == expected
          and counts() == ["2", "2", "3"])
    check("审批后手动发起私聊仍使用同一线程",
          request(ten, 1027, {"uid": 10, "other_id": 20}).get("thread_id") == created["thread_id"])

    # 只在一次性鉴权库模拟升级前的大号在前记录。正常升级会将其转为小号在前。
    db.sql("""
        UPDATE user SET icon=REPEAT('x',32001) WHERE uid=22;
        UPDATE friend_apply SET request_remark='同桌',descs='' WHERE from_uid=22 AND to_uid=10;
        INSERT INTO chat_thread (thread_id) VALUES (70),(71);
        ALTER TABLE private_chat ALTER CHECK private_chat_chk_1 NOT ENFORCED;
        INSERT INTO private_chat (thread_id,user1_id,user2_id) VALUES (70,22,10),(71,8,10);
        INSERT INTO chat_message (message_id,thread_id,sender_id,recv_id,content,status)
        VALUES (100,70,22,10,'以前',2),(101,71,10,8,'旧消息',2);
        INSERT INTO chat_thread_read_state (user_id,thread_id,last_read_message_id) VALUES (10,70,100),(10,71,101);
    """, "lightchat")
    check("超大头像和空验证消息仍复用反序私聊，只追加确认并保留已读", initial(approve(target=22), {
        "uid": 22, "name": "样本", "lightchat_id": "sample22", "remark": "同学",
    }, ten, 10, "", 70, [(22, "以前")], 100))
    db.sql("""
        UPDATE user SET icon='' WHERE uid=22;
        UPDATE private_chat SET user1_id=10,user2_id=22 WHERE thread_id=70;
        ALTER TABLE private_chat ALTER CHECK private_chat_chk_1 ENFORCED;
    """, "lightchat")

    before = rows()
    remark = "球友 🌙" + secrets.token_hex(8)
    sensitive.append(remark)
    db.sql("""CREATE TRIGGER reject_online BEFORE INSERT ON chat_message FOR EACH ROW
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';""", "lightchat")
    check("双方在线时审批回滚不推送", approve(eight, 8, 10) == {"error": 1014}
          and request(ten, 1023, {"fromuid": 10}) == {"error": 0})
    db.sql("DROP TRIGGER reject_online", "lightchat")
    approved = approve(eight, 8, 10, "　" + remark + " ")
    check("单向关系可通过，复用已有私聊且仅回传本方备注", initial(approved, {
        "uid": 10, "name": "Ten", "lightchat_id": "demoten", "remark": remark,
    }, eight, 8, "我是 Ten", 71, [(10, "旧消息")]))
    check("同节点申请人收到自己的备注、已读位置和两条初始消息", response(ten, 1015) == {
        "error": 0, "fromuid": 8, "touid": 10, "name": "八号", "sex": 0, "icon": "",
        "lightchat_id": "demoeight", "remark": "八号", "thread_id": 71, "last_read_message_id": 101,
        "chat_datas": approved["chat_datas"],
    })
    check("重复审批不重发通知", approve(eight, 8, 10) == rejected
          and request(ten, 1023, {"fromuid": 10}) == {"error": 0})
    check("只通过最新一条，双向好友不能再用反向申请改备注", rows() == before[:-1] + [before[-1][:-1] + "1"]
          and approve(target=8) == rejected and db.sql("""
              SELECT status FROM friend_apply WHERE from_uid=8 AND to_uid=10;
              SELECT remark FROM friend WHERE self_id=8 AND friend_id=10 AND status=1;
              SELECT remark FROM friend WHERE self_id=10 AND friend_id=8 AND status=1;
              SELECT COUNT(*) FROM private_chat;
          """, "lightchat") == ["0", remark, "八号", "4"])
    page = request(eight, 1047, {"uid": 8, "apply_cursor": "0"})
    check("通过后申请页显示已添加", page.get("error") == 0 and len(page["apply_list"]) == 1
          and page["apply_list"][0]["uid"] == 10 and page["apply_list"][0]["status"] == 1)

    def unread(sock, uid, tid):
        page = request(sock, 1025, {"uid": uid, "thread_id": 0})
        return [item["unread_count"] for item in page["threads"] if item["thread_id"] == tid]

    check("审批不代读，旧未读保留且只统计对方发来的消息",
          unread(ten, 10, 70) == [0] and unread(ten, 10, 71) == [1] and unread(eight, 8, 71) == [2])
    verify_delete(db, eight, ten, remark, check)
    # 八号单方删除后，换十号通过八号原来的申请。
    prior = [(10, "旧消息"), (10, "我是 Ten"), (8, "We are friends now!")]
    reverse = approve(target=8)
    check("换方向通过仍复用原线程并保留全部旧消息", initial(reverse, {
        "uid": 8, "name": "八号", "lightchat_id": "demoeight", "remark": "同学",
    }, ten, 10, "我是 八号", 71, prior, 101) and counts() == ["4", "4", "10"])
    check("换方向通知只带八号的备注和新消息，不携带十号的已读位置", response(eight, 1015) == {
        "error": 0, "fromuid": 10, "touid": 8, "name": "Ten", "sex": 0, "icon": "",
        "lightchat_id": "demoten", "remark": "Ten", "thread_id": 71, "chat_datas": reverse["chat_datas"],
    })
    check("两轮确认分别入库，不共用客户端重试标识", db.sql("""
        SELECT sender_id,recv_id,unique_id IS NULL FROM chat_message WHERE thread_id=71 ORDER BY message_id;
    """, "lightchat") == ["10\t8\t1", "10\t8\t1", "8\t10\t1", "8\t10\t1", "10\t8\t1"])


def verify_delete(db, eight, ten, remark, check):
    pair = {"uid": 8, "friend_id": 10}
    history = {"thread_id": 71, "message_id": 0}

    def state():
        return db.sql("""
            SELECT self_id,status,deleted_at IS NOT NULL,remark FROM friend
            WHERE (self_id,friend_id) IN ((8,10),(10,8)) ORDER BY self_id;
            SELECT user_id,last_read_message_id FROM chat_thread_read_state WHERE thread_id=71;
        """, "lightchat")

    def threads(sock, uid):
        page = request(sock, 1025, {"uid": uid, "thread_id": 0})
        return [row["thread_id"] for row in page.get("threads", [])] if page.get("error") == 0 else None

    previous = state()
    db.sql("""CREATE TRIGGER reject_delete BEFORE UPDATE ON friend FOR EACH ROW
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';""", "lightchat")
    check("删除失败不改变关系、备注和已读", request(eight, 1043, pair) == {**pair, "error": 1014}
          and state() == previous and 71 in threads(eight, 8))
    db.sql("DROP TRIGGER reject_delete", "lightchat")
    check("单方删除只更新本方及删除时间", request(eight, 1043, pair) == {**pair, "error": 0}
          and state() == [f"8\t0\t1\t{remark}", "10\t1\t0\t八号", *previous[2:]])
    removed = state()
    check("重复删除与不存在的联系人均不写入", request(eight, 1043, pair) == {**pair, "error": 1017}
          and request(eight, 1043, {"uid": 8, "friend_id": 999})["error"] == 1017 and state() == removed)
    check("本方列表隐藏原私聊，保留方列表仍有原私聊", 71 not in threads(eight, 8) and 71 in threads(ten, 10))
    check("本方不能再查旧私聊或移动已读，对方可读取全部历史",
          request(eight, 1029, history) == {"error": 1011}
          and request(eight, 1039, {"uid": 8, "thread_id": 71, "last_read_message_id": 101}) == {"error": 1011}
          and len(request(ten, 1029, history)["chat_datas"]) == 3 and state() == removed)
    for sock, uid, peer in [(eight, 8, 10), (ten, 10, 8)]:
        check(f"单方向删除后 {uid} 不能建聊或发信",
              request(sock, 1027, {"uid": uid, "other_id": peer})["error"] == 1017
              and request(sock, 1017, {"fromuid": uid, "touid": peer, "thread_id": 71,
                                      "text_array": [{"content": "测试"}]})["error"] == 1017)


def verify_search(db, client, outsider, check):
    def find(key, sock=client):
        return request(sock, 1007, {"uid": key})

    eight = {"error": 0, "uid": 8, "name": "八号", "lightchat_id": "demoeight",
             "sex": 0, "relation_active": True}
    db.sql("""
        INSERT INTO user (uid,name,lightchat_id,email,pwd,icon,`desc`) VALUES
          (11,'十一号','00000008','eleven@example.invalid','','',''),
          (12,'十二号','999999999999','twelve@example.invalid','','','');
    """, "lightchat")
    check("按完整 ID 查好友只返回公开字段", find("demoeight") == eight)
    check("查本人不标为好友", find("demoseven") == {
        "error": 0, "uid": 7, "name": "七号", "lightchat_id": "demoseven",
        "sex": 0, "relation_active": False})
    check("完整数字 ID 优先于同值 uid", find("00000008") == {
        "error": 0, "uid": 11, "name": "十一号", "lightchat_id": "00000008",
        "sex": 0, "relation_active": False})
    check("超出整数范围仍可命中完整 ID", find("999999999999").get("uid") == 12)
    check("纯数字未命中 ID 时按编号查找", find("008") == eight)
    check("未命中、前缀、混合字符及越界编号不返回资料", all(
        find(key) == {"error": 1011} for key in ("demoeig", "8abc", "999999999998", "0", "甲")))
    check("不接受数字字段或额外身份", find(7) == {"error": 1001}
          and request(client, 1007, {"uid": "8", "fromuid": 10}) == {"error": 1001})
    check("陌生人按编号查询无好友关系", find("8", outsider) == {**eight, "relation_active": False})
    db.sql("UPDATE friend SET status=0 WHERE self_id=8 AND friend_id=7", "lightchat")
    check("对方关系失效后查询不再标为好友", find("demoeight") == {**eight, "relation_active": False})
    db.sql("UPDATE friend SET status=1 WHERE self_id=8 AND friend_id=7", "lightchat")
    check("查找不写入用户缓存", db.redis("EXISTS ubaseinfo_11 lightchatidinfo_00000008") == ["0"])


def verify_profile(db, seven, ten, check, sensitive):
    def save(**fields):
        return request(seven, 1037, {"uid": 7, **fields})

    def cached(name, sex, handle="demoseven", dates=None):
        for key in ("ubaseinfo_7", "lightchatidinfo_" + handle):
            raw = "".join(db.redis("GET " + key))
            if not raw or any(value in raw for value in sensitive):
                return False
            profile = json.loads(raw)
            if (profile["uid"], profile["name"], profile["sex"], profile["lightchat_id"]) != (7, name, sex, handle):
                return False
            if dates and any(profile.get(key) != value for key, value in dates.items()):
                return False
        return True

    def saved(reply, name, sex):
        return reply == {
            "uid": 7, "error": 0, "name": name, "sex": sex, "icon": "", "desc": "",
            "lightchat_id": "demoseven", "lightchat_id_updated_at": "2000-01-01",
            "lightchat_id_next_update_date": "2000-12-31",
        } and cached(name, sex) and db.sql("""
            SELECT name,sex,lightchat_id,lightchat_id_updated_at FROM user WHERE uid=7;
            SELECT name FROM user WHERE uid=8;
            SELECT remark FROM friend WHERE self_id=8 AND friend_id=7;
        """, "lightchat") == [f"{name}\t{sex}\tdemoseven\t2000-01-01", "八号", "乙"]

    check("不能修改其他人的资料", save(uid=8, name="其他") == {"error": 1011})
    limit = "好" * 21 + "a"
    check("拒绝空更新、空白、超长、非法性别及未开放字段", all(save(**fields) == {"error": 1001}
          for fields in [{}, {"name": " 　"}, {"name": limit + "a"}, {"sex": 3}, {"sex": "1"},
                         {"sex": -1, "name": "无效"}, {"name": "测试", "icon": "x"}])
          and cached("七号", 0))
    db.sql("UPDATE user SET lightchat_id_updated_at='2000-01-01' WHERE uid=7", "lightchat")
    check("资料更新接受 64 字节且保留 ID 与日期", saved(save(name="　" + limit + " "), limit, 0))
    check("性别单独修改不改变名字", saved(save(sex=1), limit, 1))
    check("名字单独修改不改变性别", saved(save(name="晨光 🌙"), "晨光 🌙", 1))
    check("修改性别为未知并重复提交成功", saved(save(sex=0), "晨光 🌙", 0)
          and saved(save(sex=0), "晨光 🌙", 0))
    db.sql("""CREATE TRIGGER reject_profile BEFORE UPDATE ON user FOR EACH ROW
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test';""", "lightchat")
    check("资料写入失败保留数据库与两份缓存", save(name="失败", sex=1) == {"error": 1014}
          and cached("晨光 🌙", 0) and db.sql("SELECT name,sex FROM user WHERE uid=7", "lightchat")
          == ["晨光 🌙\t0"])
    check("只提交原 ID 不触发写入", saved(save(lightchat_id="demoseven"), "晨光 🌙", 0))
    check("ID 写入失败保留旧缓存且不生成新缓存",
          save(lightchat_id="newid007", name="失败") == {"error": 1014} and cached("晨光 🌙", 0)
          and db.redis("EXISTS lightchatidinfo_newid007") == ["0"])
    db.sql("DROP TRIGGER reject_profile", "lightchat")
    check("名字和性别同时更新不改其他账号或好友备注", saved(save(name="新名字", sex=2), "新名字", 2))
    peer = request(ten, 1045, {"uid": 10, "friend_id": 7})
    check("好友再次核对时只看到新公开资料", peer.get("name") == "新名字" and peer.get("sex") == 2
          and "email" not in peer and "pwd" not in peer)
    check("拒绝不规范 ID，不能自行指定更新日期或修改其他账号的 ID",
          all(save(lightchat_id=value) == {"error": 1001}
              for value in (None, 12345678, "1234567", "1234567890123", "Abcd1234", "abc_1234", " abc12345"))
          and save(lightchat_id="newid007", lightchat_id_updated_at="2000-01-01") == {"error": 1001}
          and save(uid=8, lightchat_id="newid007") == {"error": 1011})
    db.sql("UPDATE user SET lightchat_id_updated_at=CURDATE()-INTERVAL 364 DAY WHERE uid=7", "lightchat")
    updated, tomorrow, today, following = db.sql("""
        SELECT lightchat_id_updated_at, CURDATE()+INTERVAL 1 DAY, CURDATE(), CURDATE()+INTERVAL 365 DAY
        FROM user WHERE uid=7;
    """, "lightchat")[0].split("\t")
    dates = {"lightchat_id_updated_at": updated, "lightchat_id_next_update_date": tomorrow}
    original = save(lightchat_id="demoseven")
    check("限期内重复保存原 ID 成功且日期不变", original == {
        "uid": 7, "error": 0, "name": "新名字", "sex": 2, "icon": "", "desc": "",
        "lightchat_id": "demoseven", **dates})
    check("已占用的 ID 优先报告冲突", save(lightchat_id="demoeight", name="不要保存") == {"error": 1016})
    check("第 364 天返回原日期及明天，其他字段、缓存不变",
          save(lightchat_id="newid007", sex=1) == {"error": 1015, **dates}
          and cached("新名字", 2, dates=dates) and db.sql("""
              SELECT name,sex,lightchat_id,lightchat_id_updated_at FROM user WHERE uid=7;
          """, "lightchat") == [f"新名字\t2\tdemoseven\t{updated}"])
    db.sql("UPDATE user SET lightchat_id_updated_at=CURDATE()-INTERVAL 365 DAY WHERE uid=7", "lightchat")
    dates = {"lightchat_id_updated_at": today, "lightchat_id_next_update_date": following}
    changed = save(lightchat_id="newid007", name="改后", sex=1)
    check("第 365 天同时修改三项并刷新两份缓存、删除旧 ID 缓存", changed == {
        **original, "name": "改后", "sex": 1, "lightchat_id": "newid007", **dates}
          and cached("改后", 1, "newid007", dates)
          and db.redis("EXISTS lightchatidinfo_demoseven") == ["0"])
    check("当日不能再次改 ID，同值仍可改性别", save(lightchat_id="demoseven") == {"error": 1015, **dates}
          and save(lightchat_id="newid007", sex=2) == {**changed, "sex": 2})
    check("好友查旧 ID 未命中，新 ID 命中原账号，刷新资料同步更新",
          request(ten, 1007, {"uid": "demoseven"}) == {"error": 1011}
          and request(ten, 1007, {"uid": "newid007"}) == {
              "uid": 7, "name": "改后", "sex": 2, "lightchat_id": "newid007", "relation_active": True, "error": 0}
          and request(ten, 1045, {"uid": 10, "friend_id": 7}).get("lightchat_id") == "newid007")
    db.sql("UPDATE user SET icon=REPEAT('a',32000) WHERE uid=7", "lightchat")
    short = save(name="仅名字")
    check("超大旧头像不妨碍本人资料应答", short.get("error") == 0 and short.get("name") == "仅名字"
          and "icon" not in short and cached("仅名字", 2, "newid007", dates))
    # 还原超大头像样本，避免后续好友重新登录的快照超过单帧上限。
    db.sql("UPDATE user SET icon='' WHERE uid=7", "lightchat")


def verify_remarks(db, client, outsider, check, sensitive):
    pair = {"uid": 7, "friend_id": 8}

    def save(value):
        return request(client, 1041, {**pair, "remark": value})

    def names():
        return db.sql("""
            SELECT remark FROM friend WHERE self_id=7 AND friend_id=8;
            SELECT remark FROM friend WHERE self_id=8 AND friend_id=7;
        """, "lightchat")

    check("备注不能只含空白", save(" \t　")["error"] == 1011)
    check("备注必须为字符串", save(1)["error"] == 1001)
    limit = "好" * 85
    check("保留 255 字节备注", save(limit) == {**pair, "remark": limit, "error": 0}
          and names() == [limit, "乙"])
    check("拒绝 256 字节备注且原值不变", save(limit + "a")["error"] == 1011 and names() == [limit, "乙"])
    marker = secrets.token_hex(8)
    sensitive.append(marker)
    name = "同桌 🌙" + marker
    expected = {**pair, "remark": name, "error": 0}
    check("仅更新本方备注并去除首尾空白", save("　" + name + " ") == expected and names() == [name, "乙"])
    check("重复保存同一备注也成功", save(name) == expected)
    check("公开资料不含本方备注", "remark" not in request(client, 1045, pair))
    missing = request(outsider, 1041, {"uid": 10, "friend_id": 8, "remark": "其他"})
    check("非好友不能修改备注", missing["error"] == 1017)
    # 仅在一次性测试库中模拟写入失败，区别于关系失效。
    db.sql("""CREATE TRIGGER reject_remark BEFORE UPDATE ON friend FOR EACH ROW
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test';""", "lightchat")
    check("写入出错时保留原值", save("其他")["error"] == 1014 and names() == [name, "乙"])
    db.sql("DROP TRIGGER reject_remark", "lightchat")
    for uid, peer, side in [(8, 7, "对方"), (7, 8, "本方")]:
        db.sql(f"UPDATE friend SET status=0 WHERE self_id={uid} AND friend_id={peer}", "lightchat")
        check(side + "关系失效后无法修改备注", save("其他")["error"] == 1017 and names() == [name, "乙"])
        db.sql(f"UPDATE friend SET status=1 WHERE self_id={uid} AND friend_id={peer}", "lightchat")


def run_integration(root, bin_dir, log, options):
    action = options["action"]
    try:
        for path in (bin_dir, root / "deps/mysql8/usr"):
            if path.resolve() != path:
                raise RuntimeError("拒绝重定向目录")
        full = action == "storage"
        names = SQL_FILES if full else ("sql/schema.sql", "sql/seed.sql")
        scripts = {name: (root / "src" / name).read_text() for name in names}
        with tempfile.TemporaryDirectory(dir=root, prefix=f".{action}-") as directory:
            db = Storage(root, Path(directory), credentials())
            with db.running(fresh=True):
                verify_storage(db, scripts, True, full, log)
                if not full:
                    verify_services(db, bin_dir, log, options)
        return 0
    except RuntimeError as error:
        log(f"集成测试失败 {error}")
    except Exception as error:
        # 协议库和子进程异常可能包含请求或响应内容。
        log(f"集成测试异常 {type(error).__name__}")
    return 5
