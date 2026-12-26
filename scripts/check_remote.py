"""在远端临时项目中验证 CMake、CTest 和 SSH 的实际退出码及日志。"""

import inspect
import subprocess
import unittest

import remote
import sync_source


def probe(api, scenario):
    import tempfile

    api.preflight(api.SOURCE, 0)
    project = api.SOURCE.parent
    with tempfile.TemporaryDirectory(dir=project, prefix=".build-check-") as directory:
        root = api.Path(directory)
        api.SOURCE = root / "src"
        cmake = """cmake_minimum_required(VERSION 3.20)
project(Probe NONE)
enable_testing()
add_test(NAME Pass COMMAND "${CMAKE_COMMAND}" -E true)
add_test(NAME Fail COMMAND "${CMAKE_COMMAND}" -E false)
add_test(NAME Skip COMMAND "${CMAKE_COMMAND}" -E false)
set_tests_properties(Skip PROPERTIES SKIP_RETURN_CODE 1)
"""
        if scenario == "configure":
            cmake += 'message(FATAL_ERROR "synthetic-diagnostic")\n'
        if scenario == "build":
            cmake += 'add_custom_target(broken ALL COMMAND "${CMAKE_COMMAND}" -E false)\n'
        data = cmake.encode()
        hashes = {"CMakeLists.txt": api.digest(data)}
        preview = api.sync(api.SOURCE, hashes, None, len(data))
        api.sync(api.SOURCE, hashes, {"CMakeLists.txt": data}, len(data), preview["baseline"])
        options = dict(action="test", config="Debug", fresh=True, filter="^" + scenario + "$")
        code = api.remote_main(api, options, hashes)
        log, = (root / "logs/remote").glob("*.log")
        if not log.read_text().endswith(f"本次运行退出码 {code}\n"):
            raise RuntimeError("日志结果与退出码不一致")
        api.read_log(api, log.parent, log.stem, 1)
        return code


class RemoteChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ssh = sync_source.connect()

    def check_scenario(self, scenario, expected):
        code = remote.runner_source() + inspect.getsource(probe)
        code += f"\nraise SystemExit(probe(sys.modules[__name__], {scenario!r}))\n"
        result = subprocess.run([*self.ssh, "python3 -IB -"], input=code.encode(), capture_output=True)
        output = result.stdout.decode()
        self.assertEqual(result.returncode, expected, output + result.stderr.decode(errors="replace"))
        self.assertEqual(output.count(f"本次运行退出码 {expected}\n"), 2, output)
        self.assertNotIn("synthetic-diagnostic", output)

    def test_success(self):
        self.check_scenario("Pass", 0)

    def test_configure_error(self):
        self.check_scenario("configure", 3)

    def test_build_error(self):
        self.check_scenario("build", 4)

    def test_test_failure(self):
        self.check_scenario("Fail", 5)

    def test_no_matches(self):
        self.check_scenario("Missing", 6)

    def test_skipped(self):
        self.check_scenario("Skip", 7)


if __name__ == "__main__":
    unittest.main()
