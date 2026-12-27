"""仅在临时 Unix socket 接收测试邮件，不保存正文，不转发。"""

from contextlib import contextmanager
from email import policy
from email.parser import BytesParser
import re
import socketserver
import threading


def read_delivery(data, recipient):
    message = BytesParser(policy=policy.default).parsebytes(data)
    if (message["Subject"] != "验证码" or message.get_content_type() != "text/plain"
            or message["To"].addresses[0].addr_spec != recipient):
        return None
    match = re.fullmatch(r"您的验证码为 ([0-9a-f]{4})。自首次发送起 10 分钟内有效，重新获取不会延长有效期。",
                         message.get_content().strip())
    return match[1] if match else None


class MailHandler(socketserver.StreamRequestHandler):
    timeout = 6

    def handle(self):
        self.wfile.write(b"220 localhost ESMTP\r\n")
        recipient = None
        while line := self.rfile.readline(1024):
            cmd = line.split(b" ", 1)[0].strip().upper()
            if cmd in (b"EHLO", b"HELO"):
                self.wfile.write(b"250-localhost\r\n250 8BITMIME\r\n")
            elif cmd == b"MAIL":
                self.wfile.write(b"250 OK\r\n")
            elif cmd == b"RCPT":
                recipient = line.split(b"<", 1)[1].split(b">", 1)[0].decode("ascii")
                if recipient == "bounce@example.invalid" or self.server.reject:
                    self.wfile.write(b"550 rejected\r\n")
                    return
                self.wfile.write(b"250 OK\r\n")
            elif cmd == b"DATA" and recipient:
                self.wfile.write(b"354 send data\r\n")
                data = bytearray()
                while part := self.rfile.readline(1024):
                    if part == b".\r\n":
                        break
                    data.extend(part)
                    if len(data) > 4096:
                        return
                else:
                    return
                code = read_delivery(data, recipient)
                if not code:
                    self.wfile.write(b"554 bad message\r\n")
                    return
                self.server.deliveries.append((recipient, code))
                if self.server.forward:
                    self.server.forward(recipient, code)
                self.wfile.write(b"250 accepted\r\n")
            elif cmd == b"QUIT":
                self.wfile.write(b"221 bye\r\n")
                return
            else:
                self.wfile.write(b"500 unsupported\r\n")
                return


@contextmanager
def mailbox(state):
    with socketserver.UnixStreamServer(str(state / "mail.sock"), MailHandler) as inbox:
        inbox.deliveries = []
        inbox.forward = None
        inbox.reject = False
        thread = threading.Thread(target=inbox.serve_forever, args=(0.1,))
        thread.start()
        try:
            yield inbox
        finally:
            inbox.shutdown()
            thread.join()


def verify_mail(db, gate, inbox, check):
    address = "sample+tag@example.invalid"
    key = "code_" + address
    wait = "mail_wait:" + address

    def post(body):
        return gateway(gate, body, "/get_varifycode")

    def send(error):
        return post({"email": address}) == {"email": address, "error": error}

    check("验证码拒绝错误 JSON、字段或邮箱，未投递", all(post(body) == {"error": 1001}
          for body in [b"{", {}, {"email": 7}, {"email": "bad"}, {"email": "a@b.c\n"},
                       {"email": address, "code": "bad"}, {"email": "a@b.c,b@b.c"}])
          and not inbox.deliveries)
    inbox.reject = True
    check("首次拒收返回投递失败且无可用验证码", send(2) and db.redis("EXISTS " + key) == ["0"]
          and not inbox.deliveries)
    inbox.reject = False
    db.redis("DEL " + wait)
    check("通过网关和独立验证码服务投递一封邮件，响应不含验证码", send(0) and len(inbox.deliveries) == 1)
    code, ttl, cooldown = db.redis(f"GET {key}\nTTL {key}\nTTL {wait}")
    check("邮件收件人、主题、验证码和有效期匹配 Redis", inbox.deliveries == [(address, code)]
          and 590 <= int(ttl) <= 600 and 0 < int(cooldown) <= 10)
    check("冷却期间重复请求不再发信", send(3) and len(inbox.deliveries) == 1)

    db.redis(f"DEL {wait}\nEXPIRE {key} 120")
    check("提前重发复用原码且不续期", send(0) and inbox.deliveries == [(address, code)] * 2
          and 0 < int(db.redis("TTL " + key)[0]) <= 120)
    inbox.reject = True
    db.redis("DEL " + wait)
    check("重发拒收保留原码和剩余有效期", send(2) and db.redis("GET " + key) == [code]
          and 0 < int(db.redis("TTL " + key)[0]) <= 120 and len(inbox.deliveries) == 2)
    inbox.reject = False
    db.redis(f"DEL {wait}\nPEXPIRE {key} 1")
    threading.Event().wait(0.05)
    check("验证码过期后重新投递并恢复完整有效期", db.redis("EXISTS " + key) == ["0"]
          and send(0) and len(inbox.deliveries) == 3 and db.redis("GET " + key) == [inbox.deliveries[-1][1]]
          and 590 <= int(db.redis("TTL " + key)[0]) <= 600)
    db.redis(f"DEL {wait} {key}\nLPUSH {key} invalid")
    check("Redis 读取异常不投递", send(1) and len(inbox.deliveries) == 3)
    db.redis(f"DEL {wait} {key}")
