"""本机离线检查远端入口的结果判定与调用边界。"""

import configparser
import contextlib
import io
from pathlib import Path
import subprocess
import unittest
from unittest.mock import Mock, patch
import xml.etree.ElementTree as ET

import auth_checks
import mail_checks
import remote
import remote_runner as runner
import serve_preview
import sync_source


class TestReports(unittest.TestCase):
    def result(self, cases, code=0):
        xml = f'<testsuite tests="{cases.count("<testcase")}">{cases}</testsuite>'
        return runner.test_result(xml, code, self.lines.append)

    def setUp(self):
        self.lines = []

    def test_pass_requires_execution(self):
        self.assertEqual(self.result('<testcase name="Pass" status="run"/>'), 0)
        self.assertIn("PASS Pass", self.lines)
        self.assertEqual(self.result(""), 6)

    def test_same_exit_code_distinct_outcomes(self):
        self.assertEqual(self.result("", 8), 6)
        self.assertEqual(self.result('<testcase status="fail"><failure/></testcase>', 8), 5)

    def test_skipped_and_disabled_are_not_success(self):
        self.assertEqual(self.result('<testcase status="disabled"/>', 8), 7)
        self.assertEqual(self.result('<testcase status="run"/><testcase status="notrun"/>'), 7)

    def test_failed_case_takes_precedence_over_skipped(self):
        self.assertEqual(self.result('<testcase status="notrun"/><testcase status="fail"/>', 8), 5)

    def test_failure_details_are_not_logged(self):
        case = ('<testcase name="Probe" status="run"><failure message="private"/>'
                '<system-out>test.cpp:42: Failure\nprivate</system-out></testcase>')
        self.assertEqual(self.result(case), 5)
        self.assertIn("断言位置 test.cpp:42", self.lines)
        self.assertNotIn("private", "\n".join(self.lines))

    def test_invalid_or_inconsistent_reports(self):
        for data in ("", '<testsuite tests="1"/>', '<x tests="0"/>',
                     '<testsuite tests="1"><testcase/></testsuite>'):
            with self.subTest(data=data), self.assertRaises((ET.ParseError, ValueError)):
                runner.test_result(data, 0, self.lines.append)
        with self.assertRaises(ValueError):
            self.result('<testcase status="run"/>', 8)


class TestVitestReports(unittest.TestCase):
    def result(self, code=0, **counts):
        report = {
            "numTotalTests": 1, "numPassedTests": 1, "numFailedTests": 0,
            "numPendingTests": 0, "numTodoTests": 0, "success": True,
            "testResults": [{"message": "private"}], **counts,
        }
        lines = []
        result = runner.vitest_result(report, code, lines.append)
        self.assertNotIn("private", "".join(lines))
        return result

    def test_complete_success_required(self):
        self.assertEqual(self.result(), 0)
        self.assertEqual(self.result(1), runner.TEST_FAILED)
        self.assertEqual(self.result(success=False), runner.TEST_FAILED)
        self.assertEqual(self.result(numFailedTestSuites=1), runner.TEST_FAILED)
        self.assertEqual(self.result(numFailedTests=1, numPassedTests=0), runner.TEST_FAILED)

    def test_empty_skipped_or_incomplete(self):
        self.assertEqual(self.result(numTotalTests=0, numPassedTests=0), runner.NO_TESTS)
        self.assertEqual(self.result(numPendingTests=1, numPassedTests=0), runner.INCOMPLETE)
        self.assertEqual(self.result(numTodoTests=1, numPassedTests=0), runner.INCOMPLETE)
        self.assertEqual(self.result(numPassedTests=0), runner.INCOMPLETE)
        with self.assertRaises(ValueError):
            self.result(numTotalTests=None)


class TestNodeConfigs(unittest.TestCase):
    @staticmethod
    def parse(data):
        config = configparser.ConfigParser()
        config.read_string(data)
        return config

    def test_single_node_has_no_peers(self):
        nodes = {"node_a": 9100}
        config = self.parse(auth_checks.chat_config("/test", nodes, "node_a"))
        self.assertEqual(config["SelfServer"]["Port"], "9100")
        self.assertEqual(config["PeerServer"]["Servers"], "")
        self.assertEqual(config.sections(), ["SelfServer", "PeerServer"])

    def test_routing_ports_and_peer_sockets_are_distinct(self):
        nodes = {"node_a": 9100, "node_b": 9200}
        routes = self.parse(auth_checks.node_list(nodes))
        self.assertEqual(routes["chatservers"]["Name"], "node_a,node_b")
        configs = {name: self.parse(auth_checks.chat_config("/test", nodes, name)) for name in nodes}
        for name, peer in (("node_a", "node_b"), ("node_b", "node_a")):
            config = configs[name]
            self.assertEqual(routes[name]["Name"], name)
            self.assertEqual(routes[name]["Host"], "127.0.0.1")
            self.assertEqual(routes[name].getint("Port"), nodes[name])
            self.assertEqual(config["SelfServer"]["Name"], name)
            self.assertEqual(config["SelfServer"]["Port"], routes[name]["Port"])
            self.assertEqual(config["PeerServer"]["Servers"], peer)
            self.assertEqual(config[peer]["Name"], peer)
            self.assertNotIn("Port", config[peer])
            self.assertEqual(config[peer]["RPCSocket"], configs[peer]["SelfServer"]["RPCSocket"])
            self.assertNotEqual(config[peer]["RPCSocket"], config["SelfServer"]["RPCSocket"])


class TestRelease(unittest.TestCase):
    @patch("remote.browser_tunnel", return_value=(["tunnel"], (43120, 43121)))
    @patch("remote.invoke", return_value=7)
    @patch("sync_source.run", return_value=(["ssh"], {"x": "hash"}))
    def test_verify_uses_one_snapshot_and_fresh_release(self, sync, invoke, tunnel):
        self.assertEqual(remote.main(["verify"]), 7)
        sync.assert_called_once_with(dry_run=False)
        tunnel.assert_called_once_with(["ssh"])
        invoke.assert_called_once_with(["tunnel"], {
            "action": "verify", "config": "Release", "fresh": True, "ports": (43120, 43121),
        }, {"x": "hash"})

    @patch("remote_runner.run_integration", create=True, return_value=0)
    def test_suite_order_and_browser_routes(self, run):
        runner.verify_suites("root", "bin", Mock(), "web", (43120, 43121))
        options = [call.args[3] for call in run.call_args_list]
        self.assertEqual([opts["action"] for opts in options], [
            "storage", "auth", "protocol", "websocket", "cluster", "browser", "browser", "browser"])
        self.assertTrue(options[3]["check_idle"])
        self.assertEqual([opts["two_nodes"] for opts in options[5:]], [False, True, True])
        self.assertTrue(all("ports" not in opts for opts in options[:-1]))
        self.assertEqual(options[-1]["ports"], (43120, 43121))
        self.assertTrue(options[-1]["check_idle"])

    @patch("remote_runner.run_integration", create=True, side_effect=[0, 5])
    def test_stops_at_first_failed_suite(self, run):
        self.assertEqual(runner.verify_suites("root", "bin", Mock(), "web", (1, 2)), 5)
        self.assertEqual(run.call_count, 2)


class TestMail(unittest.TestCase):
    def test_extracts_only_expected_delivery(self):
        from email.message import EmailMessage
        message = EmailMessage()
        address = "sample@example.invalid"
        message["To"] = address
        message["Subject"] = "验证码"
        message.set_content("您的验证码为 0a3f。自首次发送起 10 分钟内有效，重新获取不会延长有效期。")
        self.assertEqual(mail_checks.read_delivery(message.as_bytes(), address), "0a3f")
        self.assertIsNone(mail_checks.read_delivery(message.as_bytes(), "other@example.invalid"))
        message.replace_header("Subject", "无关邮件")
        self.assertIsNone(mail_checks.read_delivery(message.as_bytes(), address))
        message.replace_header("Subject", "验证码")
        message.set_content("您的验证码为 0a3f。自首次发送起 3 分钟内有效，重新获取不会延长有效期。")
        self.assertIsNone(mail_checks.read_delivery(message.as_bytes(), address))


class TestPreview(unittest.TestCase):
    def setUp(self):
        self.keys = {"user7": "first-sample", "user8": "second-sample", "admin": "other-sample"}
        self.stream = io.BytesIO()
        self.output = io.StringIO()
        self.server = Mock()
        self.server.poll.return_value = None

    @patch("serve_preview.HOST", "127.0.0.1", create=True)
    @patch("serve_preview.gateway", create=True, return_value={"error": 1001})
    @patch("serve_preview.http.client.HTTPConnection")
    def test_ready_needs_the_page_and_login_proxy(self, connection, gateway):
        client = connection.return_value
        page = client.getresponse.return_value
        page.status = 200
        page.read.return_value = b'<div id="root"></div>'
        self.assertTrue(serve_preview.preview_ready(51000))
        gateway.assert_called_once_with(51000, b"{")
        gateway.return_value = {"error": 0}
        self.assertFalse(serve_preview.preview_ready(51000))
        client.request.side_effect = ConnectionRefusedError()
        self.assertFalse(serve_preview.preview_ready(51000))
        self.assertEqual(client.close.call_count, 3)

    def wait(self, deliveries=()):
        def display(text, *, flush):
            print(text, file=self.output, flush=flush)
        serve_preview.wait_for_stop(self.stream, [self.server], self.keys, "local", display=display, deliveries=deliveries)
        return self.output.getvalue()

    @patch("serve_preview.select.select", return_value=([1], [], []))
    def test_eof_or_unknown_command_never_displays_credentials(self, _):
        for data in (b"", b"0x"):
            self.stream = io.BytesIO(data)
            text = self.wait()
            for value in self.keys.values():
                self.assertNotIn(value, text)

    @patch("serve_preview.select.select", return_value=([1], [], []))
    def test_explicit_request_only_shows_selected_test_account(self, _):
        self.stream = io.BytesIO(b"7")
        result = self.wait()
        self.assertIn("seven@example.invalid", result)
        self.assertIn(self.keys["user7"], result)
        self.assertNotIn(self.keys["user8"], result)
        self.assertNotIn(self.keys["admin"], result)

    @patch("serve_preview.select.select", return_value=([1], [], []))
    def test_inbox_only_shows_latest_sample_delivery_on_request(self, _):
        mail = [("sample@example.invalid", "abc1"), ("sample@example.invalid", "abc2"),
                ("other@example.invalid", "abc3")]
        self.assertNotIn("abc", self.wait(mail))
        self.stream = io.BytesIO(b"c")
        text = self.wait(mail)
        self.assertIn("abc2", text)
        self.assertNotIn("abc1", text)
        self.assertNotIn("abc3", text)
        self.assertNotIn("first-sample", text)

    @patch("serve_preview.time.monotonic", side_effect=[0, 3600])
    @patch("serve_preview.select.select")
    def test_time_limit_closes_without_reading(self, select, _):
        self.assertIn("时间已到", self.wait())
        select.assert_not_called()

    def test_early_server_exit_is_an_error(self):
        self.server.poll.return_value = 1
        with self.assertRaisesRegex(RuntimeError, "提前退出"):
            self.wait()

    @patch("serve_preview.HOST", "127.0.0.1", create=True)
    @patch("serve_preview.preview_ready", return_value=True)
    @patch("serve_preview.wait_for_stop", side_effect=RuntimeError("stop"))
    @patch("serve_preview.subprocess.Popen")
    def test_stops_only_started_preview_even_on_failure(self, start, _, ready):
        proc = start.return_value
        proc.poll.return_value = None
        proc.wait.side_effect = [subprocess.TimeoutExpired("node", 10), 0]
        db = Mock(env={"LD_LIBRARY_PATH": "local"}, keys=self.keys)
        with self.assertRaisesRegex(RuntimeError, "stop"):
            serve_preview.serve_preview(db, 5000, 5002, "local", 5001, "web", [self.server])
        ready.assert_called_once_with(5001)
        self.assertEqual(start.call_args.kwargs["env"], {"LIGHTCHAT_GATE_PORT": "5000", "LIGHTCHAT_FILE_PORT": "5002"})
        self.assertNotIn("sample", str(start.call_args))
        proc.terminate.assert_called_once()
        proc.kill.assert_called_once()
        self.server.terminate.assert_not_called()


class TestServe(unittest.TestCase):
    @patch("remote.socket.socket")
    @patch("remote.subprocess.check_output", return_value=b"43121\n")
    def test_serve_has_only_local_forward(self, _, socket):
        socket.return_value.__enter__.return_value.getsockname.return_value = ("127.0.0.1", 51000)
        ssh = sync_source.ssh_command("test-host")
        command, ports = remote.serve_tunnel(ssh)
        self.assertEqual(ports, (51000, 43121))
        self.assertEqual(command[1:3], ["-L", "127.0.0.1:51000:127.0.0.1:43121"])
        self.assertNotIn("-R", command)
        self.assertIn("ExitOnForwardFailure=yes", command)
        self.assertIn("ForwardAgent=no", command)
        self.assertIn("ClearAllForwardings=yes", ssh)

    @patch("remote.subprocess.check_output")
    def test_invalid_preview_port(self, probe):
        for value in (b"0", b"22", b"65536", b"1 2"):
            probe.return_value = value
            with self.assertRaises(ValueError):
                remote.serve_tunnel(["ssh"])

    @patch("remote.serve_tunnel", create=True, return_value=(["tunnel"], (51000, 43121)))
    @patch("remote.invoke", return_value=4)
    @patch("sync_source.run", return_value=(["ssh"], {"x": "hash"}))
    def test_serve_uses_two_nodes_and_propagates_failure(self, _, invoke, tunnel):
        self.assertEqual(remote.main(["serve", "--fresh"]), 4)
        tunnel.assert_called_once_with(["ssh"])
        invoke.assert_called_once_with(["tunnel"], {
            "action": "serve", "config": "Release", "fresh": True, "two_nodes": True,
            "ports": (51000, 43121),
        }, {"x": "hash"})

    def test_only_interactive_terminal_can_request_temporary_password_or_code(self):
        self.assertEqual(remote.serve_input("c", True), b"c")
        self.assertIsNone(remote.serve_input("c", False))
        self.assertEqual(remote.serve_input("7", True), b"7")
        self.assertEqual(remote.serve_input("8", True), b"8")
        self.assertEqual(remote.serve_input("7", False), None)
        self.assertEqual(remote.serve_input("8", False), None)
        self.assertEqual(remote.serve_input("other", True), None)
        self.assertEqual(remote.serve_input("", True), b"")
        self.assertEqual(remote.serve_input("", False), b"")

    @patch("remote.run_foreground", create=True, return_value=0)
    def test_foreground_program_includes_only_required_helpers(self, run):
        remote.invoke(["ssh"], {"action": "serve"}, {})
        code = run.call_args.args[1]
        compile(code, "<serve>", "exec")
        self.assertIn(b"def serve_preview(", code)
        self.assertIn(b"def mailbox(", code)
        self.assertIn(b"def run_integration(", code)
        self.assertNotIn(b"chromium.launch(", code)
        self.assertNotIn(b"def verify_cluster(", code)


class TestClient(unittest.TestCase):
    @patch("remote.socket.socket")
    @patch("remote.subprocess.check_output", return_value=b"43120 43121\n")
    def test_browser_tunnel_uses_only_loopback_and_preserves_sync(self, _, socket):
        socket.return_value.__enter__.return_value.getsockname.return_value = ("127.0.0.1", 51000)
        ssh = sync_source.ssh_command("test-host")
        command, ports = remote.browser_tunnel(ssh)
        self.assertEqual(ports, (43120, 43121))
        self.assertIn("ClearAllForwardings=yes", ssh)
        self.assertIn("ExitOnForwardFailure=yes", command)
        self.assertIn("ForwardAgent=no", command)
        self.assertIn("StrictHostKeyChecking=yes", command)
        self.assertEqual(command[1:5], [
            "-L", "127.0.0.1:51000:127.0.0.1:43121", "-R", "127.0.0.1:43120:127.0.0.1:51000"])

    @patch("remote.subprocess.check_output")
    def test_browser_rejects_invalid_endpoints(self, probe):
        for value in (b"0 43121", b"43120 65536", b"43120 43120", b"not-a-port"):
            probe.return_value = value
            with self.assertRaises(ValueError):
                remote.browser_tunnel(["ssh"])

    @patch("remote.browser_tunnel", return_value=(["tunnel"], (43120, 43121)))
    @patch("remote.invoke", return_value=5)
    @patch("sync_source.run", return_value=(["ssh"], {"x": "hash"}))
    def test_browser_forwards_only_on_request(self, _, invoke, tunnel):
        self.assertEqual(remote.main(["browser"]), 5)
        tunnel.assert_not_called()
        self.assertEqual(remote.main(["browser", "--tunnel"]), 5)
        self.assertEqual(invoke.call_args.args[0], ["tunnel"])
        self.assertEqual(invoke.call_args.args[1]["ports"], (43120, 43121))

    @patch("remote.invoke", return_value=5)
    @patch("sync_source.run", return_value=(["ssh"], {"web/index.html": "hash"}))
    def test_web_uses_fresh_build_and_propagates_status(self, sync, invoke):
        self.assertEqual(remote.main(["web"]), 5)
        sync.assert_called_once_with(dry_run=False)
        invoke.assert_called_once_with(["ssh"], {"action": "web", "config": "Web", "fresh": True},
                                       {"web/index.html": "hash"})

    @patch("remote.invoke", return_value=5)
    @patch("sync_source.run", return_value=(["ssh"], {"x": "hash"}))
    def test_integration_propagates_failure(self, sync, invoke):
        for action in ("auth", "protocol", "websocket", "cluster"):
            with self.subTest(action=action):
                self.assertEqual(remote.main([action, "--config", "Release"]), 5)
                sync.assert_called_with(dry_run=False)
                options = {"action": action, "config": "Release", "fresh": False}
                if action == "websocket":
                    options["check_idle"] = False
                invoke.assert_called_with(["ssh"], options, {"x": "hash"})

    def test_desktop_defaults_to_two_nodes_and_sandbox(self):
        self.assertEqual(vars(remote.parse_args(["desktop"])), {
            "action": "desktop", "config": "Release", "fresh": False,
            "two_nodes": True, "test_no_sandbox": False})
        options = remote.parse_args(["desktop", "--fresh", "--test-no-sandbox"])
        self.assertTrue(options.fresh and options.test_no_sandbox)
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            remote.parse_args(["serve", "--test-no-sandbox"])

    def test_two_nodes_option_is_browser_only(self):
        self.assertFalse(remote.parse_args(["browser"]).two_nodes)
        self.assertTrue(remote.parse_args(["browser", "--two-nodes", "--tunnel"]).two_nodes)
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            remote.parse_args(["protocol", "--two-nodes"])

    def test_browser_idle_check_is_optional(self):
        self.assertFalse(remote.parse_args(["browser"]).check_idle)
        self.assertTrue(remote.parse_args(["browser", "--tunnel", "--check-idle"]).check_idle)

    def test_idle_check_requires_websocket_or_browser(self):
        self.assertTrue(remote.parse_args(["websocket", "--check-idle"]).check_idle)
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            remote.parse_args(["protocol", "--check-idle"])

    @patch("remote.subprocess.run", return_value=Mock(returncode=0))
    def test_only_integrations_send_storage_helpers(self, run):
        for action in ("build", "test", "auth", "protocol", "websocket", "logs", "web", "browser", "cluster", "verify", "desktop"):
            with self.subTest(action=action):
                remote.invoke(["ssh"], {"action": action}, {})
                program = run.call_args.kwargs["input"]
                compile(program, "<remote>", "exec")
                integration = action in ("auth", "protocol", "websocket", "browser", "cluster", "verify", "desktop")
                for helper in (b"class Storage:", b"def verify_storage(", b"def run_integration("):
                    self.assertEqual(helper in program, integration)
                self.assertEqual(b"def verify_protocol(" in program, action in ("protocol", "verify"))
                self.assertEqual(b"def verify_websocket(" in program, action in ("websocket", "verify"))
                self.assertEqual(b"def verify_cluster(" in program, action in ("cluster", "verify"))
                self.assertEqual(b"def verify_mail(" in program, action in ("auth", "browser", "verify", "desktop"))
                self.assertEqual(b"def verify_desktop(" in program, action == "desktop")
                self.assertEqual(b"_electron.launch(" in program, action == "desktop")
                self.assertEqual(b"def verify_browser(" in program, action in ("browser", "verify"))
                self.assertEqual(b"chromium.launch(" in program, action in ("browser", "verify"))

    @patch("remote.invoke")
    @patch("sync_source.run", return_value=(["ssh"], {"x": "hash"}))
    def test_local_status_and_options(self, sync, invoke):
        for code in (0, 1, 3, 4, 5, 6, 7):
            invoke.return_value = code
            self.assertEqual(remote.main(["test", "--fresh", "-R", "^Example$"]), code)
        self.assertEqual(invoke.call_args.args[1], {
            "action": "test", "config": "Debug", "fresh": True, "filter": "^Example$"})
        self.assertEqual(invoke.call_args.args[2], {"x": "hash"})
        sync.assert_called_with(dry_run=False)

    @patch("sync_source.run")
    @patch("sync_source.connect", return_value=["ssh"])
    @patch("remote.invoke", return_value=0)
    def test_logs_do_not_sync(self, invoke, connect, sync):
        self.assertEqual(remote.main(["logs", "--tail", "5"]), 0)
        sync.assert_not_called()
        invoke.assert_called_once_with(["ssh"], {"action": "logs", "run_id": "latest", "tail": 5}, None)

    @patch("sync_source.run", side_effect=subprocess.CalledProcessError(1, "private"))
    @patch("remote.invoke")
    def test_sync_failure_stops_build(self, invoke, _):
        with contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(remote.main(["build"]), 1)
        invoke.assert_not_called()
        self.assertNotIn("private", errors.getvalue())

    @patch("sync_source.connect", return_value=["ssh"])
    @patch("remote.invoke", return_value=255)
    def test_connection_loss(self, *_):
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(remote.main(["logs"]), 1)

    def test_invalid_log_paths(self):
        api = Mock()
        for name in ("../config.ini", "/etc/passwd", "run.log", "20261227T000000000000Z/.."):
            with self.subTest(name=name), self.assertRaises(ValueError):
                runner.read_log(api, Path("logs"), name, 8)
        api.check_file.assert_not_called()

    def test_tail_limits(self):
        for value in ("0", "-1", "10001"):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as error:
                remote.parse_args(["logs", "--tail", value])
            self.assertEqual(error.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
