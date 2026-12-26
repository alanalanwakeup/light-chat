"""通过项目 SSH 连接准备或验证独立的 MySQL 和 Redis。"""

import argparse
from pathlib import Path
import subprocess
import sys

import sync_receiver
import sync_source


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "check"],
                        help="prepare 保留测试库，check 在一次性实例中验证建表和升级")
    action = parser.parse_args(argv).action
    try:
        ssh, hashes = sync_source.run(dry_run=False)
        if not sync_receiver.SQL_FILES.issubset(hashes):
            raise ValueError("缺少建表、升级或测试 SQL")
        receiver = Path(sync_receiver.__file__).read_text(encoding="utf-8")
        runner = Path(__file__).with_name("storage_runner.py").read_text(encoding="utf-8")
        checks = Path(__file__).with_name("storage_checks.py").read_text(encoding="utf-8")
        program = receiver + "\n" + runner + "\n" + checks
        program += f"\nraise SystemExit(storage_main(sys.modules[__name__], {action!r}, {hashes!r}))\n"
        sys.stdout.flush()
        return subprocess.run([*ssh, "python3 -IB -"], input=program.encode()).returncode
    except subprocess.CalledProcessError as error:
        print(f"同步失败，退出码 {error.returncode}", file=sys.stderr)
    except (ValueError, OSError) as error:
        print(f"存储操作失败: {error}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    raise SystemExit(main(sys.argv[1:]))
