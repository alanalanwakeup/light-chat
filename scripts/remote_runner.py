"""远端构建与测试。通过 SSH 从标准输入执行，不在源码树安装脚本。"""

from collections import deque
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET


CONFIGURE_FAILED = 3
BUILD_FAILED = 4
TEST_FAILED = 5
NO_TESTS = 6
INCOMPLETE = 7

RUN_ID = re.compile(r"[0-9]{8}T[0-9]{12}Z")


def test_result(xml, returncode, log):
    """CTest 对失败和零用例都可能返回 8，跳过用例还可能返回 0。"""
    suite = ET.fromstring(xml)
    cases = suite.findall("testcase")
    if suite.tag != "testsuite" or int(suite.get("tests", "-1")) != len(cases):
        raise ValueError("CTest 报告的用例总数不符")
    passed = failed = skipped = 0
    for case in cases:
        status = case.get("status")
        if status == "fail" or case.find("failure") is not None or case.find("error") is not None:
            failed += 1
            outcome = "FAIL"
        elif status in ("notrun", "disabled") or case.find("skipped") is not None:
            skipped += 1
            outcome = "SKIP"
        elif status == "run":
            passed += 1
            outcome = "PASS"
        else:
            raise ValueError("CTest 报告包含无法识别的状态")
        name = case.get("name", "")
        if not re.fullmatch(r"[A-Za-z0-9_./:+-]{1,200}", name):
            name = "<未显示用例名>"
        log(f"{outcome} {name}")
        if outcome == "FAIL":
            for location in re.findall(r"^([A-Za-z0-9_./+-]+:\d+): Failure",
                                       case.findtext("system-out", ""), re.MULTILINE):
                log(f"断言位置 {location}")
    log(f"CTest 退出码 {returncode}，共 {len(cases)} 项，通过 {passed}，失败 {failed}，跳过 {skipped}")
    if not cases:
        return NO_TESTS
    if failed or int(suite.get("failures", "0")) or int(suite.get("errors", "0")):
        return TEST_FAILED
    if skipped or int(suite.get("skipped", "0")) or int(suite.get("disabled", "0")):
        return INCOMPLETE
    if returncode:
        raise ValueError("CTest 异常退出，报告未列出失败用例")
    return 0


def read_log(api, directory, run_id, tail):
    if run_id == "latest":
        run_id = max((p.stem for p in directory.glob("*.log")
                      if RUN_ID.fullmatch(p.stem)), default="")
        if not run_id:
            raise ValueError("没有可用的运行日志")
    if not RUN_ID.fullmatch(run_id):
        raise ValueError("运行编号格式错误")
    path = directory / (run_id + ".log")
    api.check_file(path)
    with path.open(encoding="utf-8") as stream:
        print("".join(deque(stream, maxlen=tail)), end="")


def stage(name, command, log, *, cwd=None):
    log(f"开始 {name}")
    result = subprocess.run(["nice", "-n", "10", *command], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, errors="replace", cwd=cwd)
    # 只摘取编译位置、阶段和目标。避免把源代码、配置值或测试正文写进日志。
    for line in result.stdout.splitlines():
        if line.startswith("RegularExpression::compile()"):
            raise ValueError("CTest 用例筛选表达式无效")
        diagnostic = re.match(
            r"(?:CMake Error (?:at|in) )?([A-Za-z0-9_./+-]+(?::\d+(?::\d+)?|\(\d+,\d+\)))(?=[: (])", line)
        if diagnostic:
            log(f"诊断位置 {diagnostic[1]}")
        elif re.fullmatch(r"\[\s*\d+%\] Built target [\w.-]+", line):
            log(line)
    log(f"结束 {name}，退出码 {result.returncode}")
    return result.returncode


def vitest_result(report, returncode, log):
    counts = [report.get(name) for name in (
        "numTotalTests", "numPassedTests", "numFailedTests", "numPendingTests", "numTodoTests")]
    if any(type(n) is not int or n < 0 for n in counts):
        raise ValueError("Vitest 报告缺少有效计数")
    total, passed, failed, pending, todo = counts
    log(f"Vitest 退出码 {returncode}，共 {total} 项，通过 {passed}，失败 {failed}，"
        f"跳过 {pending}，待办 {todo}")
    if failed or report.get("numFailedTestSuites"):
        return TEST_FAILED
    if not total:
        return NO_TESTS
    if pending or todo or passed != total:
        return INCOMPLETE
    return 0 if not returncode and report.get("success") is True else TEST_FAILED


def verify_suites(root, bin_dir, log, work, ports):
    # 复用本次编译的程序和前端产物，每次调用单独初始化存储和服务。
    cases = [
        ("隔离存储与升级", {"action": "storage"}),
        ("鉴权", {"action": "auth"}),
        ("单节点协议", {"action": "protocol"}),
        ("WebSocket 与空闲握手", {"action": "websocket", "check_idle": True}),
        ("双节点协议", {"action": "cluster"}),
    ]
    for label, dual, tunnel in [("单节点直连", False, False), ("双节点直连", True, False),
                                ("双节点 SSH 转发与空闲心跳", True, True)]:
        case = {"action": "browser", "work": work, "two_nodes": dual, "check_idle": tunnel}
        if tunnel:
            case["ports"] = ports
        cases.append(("浏览器" + label, case))

    for index, (label, case) in enumerate(cases, 1):
        log(f"验收 {index}/{len(cases)} {label}")
        code = run_integration(root, bin_dir, log, case)
        if code:
            return code
    return 0


def check_web(root, out, hashes, log, options=None):
    # 仅复制本次同步清单中的文件，避开未受管的 .env 和 npm 配置。
    cache = root / "cache/npm"
    if cache.resolve() != cache:
        raise ValueError("npm 缓存目录不能是链接")
    os.environ.update(npm_config_cache=str(cache), npm_config_update_notifier="false")
    with tempfile.TemporaryDirectory(dir=root / "tmp", prefix="web-") as tmp:
        work = Path(tmp)
        for name in hashes:
            if name.startswith("web/"):
                dest = work / name.removeprefix("web/")
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(root / "src" / name, dest)
        install = ["npm", "ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"]
        if stage("npm ci", install, log, cwd=work):
            return CONFIGURE_FAILED
        if stage("TypeScript 和 Vite 构建", ["npm", "run", "build"], log, cwd=work):
            return BUILD_FAILED
        command = ["npm", "test", "--", "--reporter=json", "--outputFile=report.json"]
        result = stage("Vitest", command, log, cwd=work)
        report = json.loads((work / "report.json").read_bytes())
        code = vitest_result(report, result, log)
        if not code and options is not None:
            if options["action"] == "verify":
                return verify_suites(root, out / "server", log, work, options["ports"])
            if options["action"] == "desktop":
                return check_desktop(root, out / "server", log, options, work)
            return run_integration(root, out / "server", log, {**options, "work": work})
        if not code:
            shutil.copytree(work / "dist", out / "dist")
        return code


def build_and_test(root, out, options, log, hashes):
    prefix = root / "deps/gtest-1.14.0/usr"
    server = root / "deps/server/usr"
    png = root / "deps/png/usr"
    if server.resolve() != server or png.resolve() != png:
        raise ValueError("服务依赖目录不能是链接")
    os.environ["LD_LIBRARY_PATH"] = str(server / "lib/x86_64-linux-gnu")
    configure = ["cmake", "-S", str(root / "src"), "-B", str(out),
                 "-DBUILD_TESTING=ON", "-DCMAKE_BUILD_TYPE=" + options["config"],
                 "-DLIGHTCHAT_SERVERS=ON", f"-DCMAKE_PREFIX_PATH={prefix};{server};{png}"]
    if stage("CMake 配置", configure, log):
        return CONFIGURE_FAILED
    if stage("编译", ["cmake", "--build", str(out), "--parallel", "2"], log):
        return BUILD_FAILED
    if options["action"] in ("browser", "serve", "desktop"):
        return check_web(root, out, hashes, log, options)
    if options["action"] == "build":
        return 0
    if options["action"] in ("auth", "protocol", "websocket", "cluster"):
        return run_integration(root, out / "server", log, options)

    # 每次运行独享报告，避免把上次成功的结果当成本次结果。
    with tempfile.TemporaryDirectory(dir=root / "tmp", prefix="ctest-") as tmp:
        report = os.path.join(tmp, "report.xml")
        command = ["ctest", "--test-dir", str(out), "--no-tests=error", "--output-junit", report]
        if options.get("filter"):
            command.extend(["-R", options["filter"]])
        code = stage("CTest", command, log)
        with open(report, "rb") as stream:
            result = test_result(stream.read(), code, log)
    if result or options["action"] != "verify":
        return result
    return check_web(root, out, hashes, log, options)


def run_logged(root, logs, options, hashes):
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    config = options["config"]
    out = root / "build" / ("remote-" + config.lower())
    if options["fresh"]:
        out = out.with_name(out.name + "-" + run_id)
    for path in (logs, root / "tmp", root / "cache", out, root / "deps/gtest-1.14.0/usr"):
        if path.resolve() != path or path.is_symlink():
            raise ValueError(f"拒绝重定向路径: {path}")
    for path in (logs, root / "tmp", root / "cache"):
        path.mkdir(parents=True, exist_ok=True)
    os.environ.update(TMPDIR=str(root / "tmp"), XDG_CACHE_HOME=str(root / "cache"))
    with (logs / (run_id + ".log")).open("x", encoding="utf-8") as stream:
        def log(line):
            print(line, flush=True)
            print(line, file=stream, flush=True)

        log(f"运行 {run_id}  {options['action']}  {config}")
        log(f"构建目录 {out}")
        try:
            out.mkdir(parents=True, exist_ok=not options["fresh"])
            if options["action"] == "web":
                code = check_web(root, out, hashes, log)
            else:
                code = build_and_test(root, out, options, log, hashes)
        except ET.ParseError:
            log("CTest 报告格式错误")
            code = 1
        except (ValueError, OSError) as error:
            log(f"运行异常: {error}")
            code = 1
        log(f"本次运行退出码 {code}")
        return code


def remote_main(api, options, hashes):
    import fcntl

    os.umask(0o077)
    src = api.SOURCE
    root = src.parent
    logs = root / "logs/remote"
    try:
        if logs.resolve() != logs:
            raise ValueError("日志目录不能是链接")
        if options["action"] == "logs":
            read_log(api, logs, options["run_id"], options["tail"])
            return 0

        api.preflight(src, 0)
        fd = os.open(src, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            # 整次构建与同步互斥，在锁内确认工作树仍是本机发出的版本。
            fcntl.flock(fd, fcntl.LOCK_EX)
            if api.sync(src, hashes, None, 0)["changed"]:
                raise ValueError("同步后源码已变化，请重新运行")
            return run_logged(root, logs, options, hashes)
        finally:
            os.close(fd)
    except (ValueError, OSError) as error:
        print(f"远端操作失败: {error}", file=sys.stderr)
        return 1
