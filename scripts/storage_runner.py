"""在远端项目私有目录运行存储实例。只允许本地 Unix socket。"""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import time


def credentials():
    return {key: secrets.token_hex(24) for key in ("admin", "app", "redis", "user7", "user8")}


def load_credentials(path):
    if (path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1
            or path.stat().st_mode & 0o077 or path.stat().st_uid != os.getuid()):
        raise ValueError("凭证文件权限不安全")
    values = json.loads(path.read_text())
    if not isinstance(values, dict) or set(values) != {"admin", "app", "redis", "user7", "user8"} or not all(
            isinstance(value, str) and re.fullmatch("[0-9a-f]{48}", value) for value in values.values()):
        raise ValueError("凭证文件格式异常")
    return values


def server_command(base, state):
    return [
        "nice", "-n", "10", str(base / "sbin/mysqld"), "--no-defaults",
        f"--basedir={base}", f"--datadir={state / 'mysql'}",
        f"--socket={state / 'mysql.sock'}", f"--pid-file={state / 'mysql.pid'}",
        f"--tmpdir={state}", "--skip-networking", "--mysqlx=OFF", "--skip-log-bin",
        "--secure-file-priv=NULL", "--performance-schema=OFF", "--max-connections=32",
        "--innodb-buffer-pool-size=32M", "--innodb-redo-log-capacity=16M",
        "--innodb-read-io-threads=2", "--innodb-write-io-threads=2",
        "--log-error-verbosity=1", "--character-set-server=utf8mb4",
    ]


def mysql_error(stderr):
    # mysql 在报错时可能回显整条 SQL。只返回错误码及行号。
    result = re.search(rb"ERROR (\d+).*?(?:at line (\d+):|:)", stderr)
    if not result:
        return "未知", "?"
    return result[1].decode(), (result[2] or b"?").decode()


@contextmanager
def service(label, args, state, env, socket, config=None):
    with tempfile.TemporaryFile(dir=state) as diagnostic:
        process = subprocess.Popen(args, cwd=state, env=env, stdout=diagnostic,
                                   stderr=subprocess.STDOUT, stdin=subprocess.PIPE)
        try:
            if config:
                process.stdin.write(config.encode())
            process.stdin.close()
            for _ in range(300):
                if process.poll() is not None:
                    diagnostic.seek(0)
                    codes = re.findall(rb"MY-[0-9]+", diagnostic.read())
                    raise RuntimeError(f"{label} 启动失败，退出码 {process.returncode}，"
                                       f"错误码 {','.join(x.decode() for x in codes)}")
                if socket.is_socket():
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError(f"{label} 启动超时")
            yield
        finally:
            # 仅终止本次创建且尚未退出的子进程，不读取或复用历史 PID。
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=60)


class Storage:
    def __init__(self, root, state, keys):
        self.base = root / "deps/mysql8/usr"
        self.state = state
        self.keys = keys
        self.env = {
            "HOME": str(state), "TMPDIR": str(state), "PATH": "/usr/bin:/bin",
            "LD_LIBRARY_PATH": str(self.base / "lib/x86_64-linux-gnu"),
            "LANG": "C.UTF-8", "MYSQL_HISTFILE": "/dev/null",
        }

    def sql(self, statement, database=None, user="root", expect_error=None):
        config = self.state / "client.cnf"
        defaults = "--no-defaults"
        if user:
            key = self.keys["admin" if user == "root" else "app"]
            with config.open("x") as stream:
                stream.write(f"[client]\npassword={key}\n")
            defaults = f"--defaults-file={config}"
        command = [str(self.base / "bin/mysql"), defaults, "--protocol=SOCKET",
                   f"--socket={self.state / 'mysql.sock'}", f"--user={user or 'root'}",
                   "--batch", "--raw", "--skip-column-names", "--skip-reconnect",
                   "--binary-mode", "--default-character-set=utf8mb4", "--connect-timeout=3"]
        if database:
            command.append(database)
        try:
            result = subprocess.run(command, input=statement.encode(), capture_output=True,
                                    cwd=self.state, env=self.env, timeout=45)
        finally:
            if user:
                config.unlink()
        if result.returncode:
            code, line = mysql_error(result.stderr)
            if expect_error and code == str(expect_error):
                return int(code)
            raise RuntimeError(f"MySQL 错误 {code}，SQL 第 {line} 行")
        if expect_error:
            raise RuntimeError(f"未触发预期的 MySQL 错误 {expect_error}")
        return result.stdout.decode().splitlines()

    def redis(self, commands, authenticate=True):
        if authenticate:
            commands = "AUTH " + self.keys["redis"] + "\n" + commands
        result = subprocess.run(["redis-cli", "-s", str(self.state / "redis.sock"), "--raw"],
                                input=(commands + "\n").encode(), cwd=self.state,
                                env=self.env, capture_output=True, timeout=10)
        lines = result.stdout.decode().splitlines()
        if result.returncode or (authenticate and lines[:1] != ["OK"]):
            raise RuntimeError("Redis 连接或认证失败")
        return lines[1:] if authenticate else lines

    @contextmanager
    def running(self, fresh):
        state = self.state
        args = server_command(self.base, state)
        if fresh:
            init = subprocess.run([*args, "--initialize-insecure"], cwd=state,
                                  env=self.env, capture_output=True, timeout=120)
            if init.returncode:
                codes = re.findall(rb"MY-[0-9]+", init.stderr)
                raise RuntimeError("初始化 MySQL 失败 " + ",".join(x.decode() for x in codes))
        for name in ("mysql.sock", "redis.sock", "mysql.pid", "client.cnf"):
            if os.path.lexists(state / name):
                raise ValueError("实例目录有运行文件，请先核对上次运行状态")
        config = (f"port 0\nunixsocket {state / 'redis.sock'}\nunixsocketperm 600\n"
                  f"dir {state}\nrequirepass {self.keys['redis']}\nsave \"\"\n"
                  "appendonly no\ndaemonize no\nmaxmemory 32mb\n")
        with service("MySQL", args, state, self.env, state / "mysql.sock"), \
             service("Redis", ["nice", "-n", "10", "redis-server", "-"], state,
                     self.env, state / "redis.sock", config):
            # 初始化模式只在私有目录的 Unix socket 上短暂使用，立即设置管理口令。
            if fresh:
                self.sql(f"ALTER USER 'root'@'localhost' IDENTIFIED BY '{self.keys['admin']}';",
                         user=None)
            yield


def storage_main(api, action, hashes):
    import fcntl

    os.umask(0o077)
    root = api.SOURCE.parent
    target = root / "storage"
    try:
        api.preflight(api.SOURCE, 512 * 1024**2)
        for path in (root / "deps/mysql8/usr", target, target / "mysql"):
            if path.is_symlink() or path.resolve() != path:
                raise ValueError("拒绝通过链接访问依赖或存储目录")
        fd = os.open(api.SOURCE, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            if api.sync(api.SOURCE, hashes, None, 0)["changed"]:
                raise ValueError("同步后源码已变化")
            scripts = {name: (api.SOURCE / name).read_text(encoding="utf-8") for name in api.SQL_FILES}
        finally:
            os.close(fd)
        with tempfile.TemporaryDirectory(dir=root, prefix=".db-") as directory:
            fresh = action == "check" or not target.exists()
            state = Path(directory) / "state" if fresh else target
            if fresh:
                state.mkdir(mode=0o700)
                (state / "credentials.json").write_text(json.dumps(credentials()))
            if state.stat().st_uid != os.getuid() or state.stat().st_mode & 0o077:
                raise ValueError("实例目录必须由当前用户独占")
            api.check_file(state / "instance.lock")
            with (state / "instance.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                db = Storage(root, state, load_credentials(state / "credentials.json"))
                with db.running(fresh):
                    verify_storage(db, scripts, fresh, action == "check")
                if fresh and action == "prepare":
                    state.rename(target)
        print("实例已停止，" + ("临时库已清理" if action == "check" else "测试库保留在 storage/"))
        return 0
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(f"存储操作失败: {error}", file=sys.stderr)
        return 1
