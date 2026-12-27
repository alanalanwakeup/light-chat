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
import remote
import remote_runner as runner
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
        for action in ("build", "test", "auth", "protocol", "websocket", "logs", "web", "browser", "cluster", "verify"):
            with self.subTest(action=action):
                remote.invoke(["ssh"], {"action": action}, {})
                program = run.call_args.kwargs["input"]
                compile(program, "<remote>", "exec")
                integration = action in ("auth", "protocol", "websocket", "browser", "cluster", "verify")
                for helper in (b"class Storage:", b"def verify_storage(", b"def run_integration("):
                    self.assertEqual(helper in program, integration)
                self.assertEqual(b"def verify_protocol(" in program, action in ("protocol", "verify"))
                self.assertEqual(b"def verify_websocket(" in program, action in ("websocket", "verify"))
                self.assertEqual(b"def verify_cluster(" in program, action in ("cluster", "verify"))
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
