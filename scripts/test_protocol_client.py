"""用内存字节流检查验收客户端自身的封帧和读取边界。"""

import io
import unittest
from unittest.mock import Mock

import auth_checks as client


class ProtocolClientTests(unittest.TestCase):
    def test_utf8_byte_count(self):
        packet = client.frame(1017, {"content": "好"})
        self.assertEqual(packet[:4], bytes.fromhex("03f90012"))
        self.assertEqual(len(packet) - 4, 18)

    def test_request_limits(self):
        self.assertEqual(len(client.frame(32000, b"x" * 32000)), 32004)
        for code, data in ((-1, b"x"), (32001, b"x"), (1, b""), (1, b"x" * 32001)):
            with self.subTest(code=code), self.assertRaises(ValueError):
                client.frame(code, data)

    def test_partial_reads_stop_at_next_header(self):
        data = io.BytesIO(bytes.fromhex("03ee00027b7d040000027b7d"))
        sock = Mock()
        sock.recv.side_effect = lambda size: data.read(min(size, 1))
        self.assertEqual(client.response(sock, 1006), {})
        self.assertEqual(client.response(sock, 1024), {})

    def test_invalid_header_rejected_before_body_read(self):
        for header in ("ffff0002", "03ee0000", "03ee7d01"):
            sock = Mock()
            sock.recv.return_value = bytes.fromhex(header)
            with self.subTest(header=header), self.assertRaises(RuntimeError):
                client.receive_frame(sock)
            sock.recv.assert_called_once_with(4)

    def test_truncated_frame_or_unexpected_reply(self):
        for packet in ("03ee00", "03ee00027b", "040000027b7d"):
            sock = Mock()
            sock.recv.side_effect = io.BytesIO(bytes.fromhex(packet)).read
            with self.subTest(packet=packet), self.assertRaises(RuntimeError):
                client.response(sock, 1006)


if __name__ == "__main__":
    unittest.main()
