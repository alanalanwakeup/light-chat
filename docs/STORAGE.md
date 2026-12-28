# 隔离存储与数据库升级

## 在本机准备和验证

在仓库根目录的 PowerShell 中执行。两条命令都先[同步源码](SYNC.md)，通过 SSH 在 `wnds-server` 的 `/home/light/experiments/lightchat/` 下运行。当前远端已备好依赖。

```powershell
python -B scripts/storage.py check
python -B scripts/storage.py prepare
```

- `check` 在项目目录下创建临时实例，验证空库、合成数据、唯一约束、旧版升级和失败回滚，结束时清理。它不会重置已准备的库。
- `prepare` 首次运行时先在临时目录完成初始化和检查，停服后再将结果保留在 `storage/`。再次运行时只检查已有数据，不重新建表或写入种子。目录、凭证或账号状态异常时停止，保留现场。
- 退出码 0 表示所有检查通过。运行入口见 [storage.py](../scripts/storage.py)，实例管理和检查分别见 [storage_runner.py](../scripts/storage_runner.py) 与 [storage_checks.py](../scripts/storage_checks.py)。

两个实例只使用各自的 Unix socket。MySQL 关闭 TCP、X Plugin 和二进制日志，Redis 设置 `port 0`、要求认证并关闭持久化。每次运行结束后停止本次创建的进程。MySQL 数据保留在 `storage/mysql/`，Redis 每次从空状态启动。C++ 服务支持通过 `Mysql.Socket` 和 `Redis.Socket` 接入隔离实例。[鉴权与协议集成检查](BUILD.md) 每次使用新的临时库。

初始化期间在权限为 `0700` 的私有目录中生成随机口令。MySQL 首次启动后立即设置管理口令，仅给应用账号授予业务库的 SELECT、INSERT、UPDATE 权限。管理、应用、Redis 和两个测试账号的口令只在服务器端生成，保存在权限为 `0600` 的 `storage/credentials.json`。禁止将文件内容写入日志或同步回仓库。预置账号在重置前直接比较口令。[注册](BUILD.md#注册与登录)或[重置密码](BUILD.md#重置密码)后在 `user.pwd` 保存 yescrypt 哈希，无需修改表结构。两种账号都只用于隔离测试。

## 固定输入与预期

[空库结构](../sql/schema.sql) 使用 MySQL 8 的 InnoDB 和 utf8mb4。[种子脚本](../sql/seed.sql) 从同一连接的 `@pwd7`、`@pwd8` 读取口令，事务内创建两位用户、两条有方向的关系、一个私聊和两个已读游标。

| 当前用户 | 对方 | 当前用户看到的备注 | 私聊 ID | 初始已读游标 |
| --- | --- | --- | --- | --- |
| 7 | 8 | 甲 | 9 | 0 |
| 8 | 7 | 乙 | 9 | 0 |

初始消息表为空。成员按较小 UID 在前的顺序存放，同一对成员只允许一个私聊。`chat_message` 按 `(thread_id, sender_id, unique_id)` 去重，历史消息可保留 NULL。同一线程中两个发送者可分别使用相同的客户端消息 ID。[文件消息](WEBSOCKET.md#文件消息)沿用同一张表，`unique_id` 为文件 UUID，`content` 为紧凑的文件描述。带编号重试时核对原编号和正文，内容不一致则回滚，匹配时返回首次保存的时间。

## 从旧版升级

[升级脚本](../sql/upgrade.sql) 面向旧版私聊表和已部分升级的表。仅使用隔离的合成数据库验证，未对真实数据执行。旧库固定名为 `lightchat_legacy`，目标必须是单独的新库。执行期间源数据需保持不变。在远端项目根目录的私有测试实例中，先准备源库，再按以下顺序从 MySQL 客户端调用。日常验证直接运行 `check` 即可。

```sql
CREATE DATABASE lightchat_v1 CHARACTER SET utf8mb4;
USE lightchat_v1;
SOURCE src/sql/schema.sql
SOURCE src/sql/upgrade.sql
```

- 旧库需要 `user`、`friend`、`friend_apply`、`chat_thread`、`private_chat` 和 `chat_message`。最小结构见[旧版合成样本](../tests/fixtures/legacy.sql)。旧 `uid` 保持不变，缺失的 `lightchat_id` 由原账号名小写化得到。已有 ID 和修改日期会保留。
- 同一方向的多条好友记录保留最小 `id`。优先使用非空 `remark`，再取旧 `back` 和对方显示名。保留状态、删除时间和更新时间。仅在有效关系缺少反向记录时补一条，不重新启用已失效关系。
- 只复制私聊线程及关联消息。保留消息 ID、非空客户端消息 ID 和已有游标。无游标的旧会话按查询逻辑从 0 开始。群聊数据留在原库。
- 结构创建与数据导入分开。目标非空时拒绝导入，导入过程发生唯一约束、外键等错误时回滚本次数据写入。MySQL 的建表和建过程操作不会随数据回滚，失败后请保留原库，核对错误并换一个空目标重试。

## 在新的远端项目目录准备依赖

当前环境为 Ubuntu 24.04 amd64，已提供 `redis-server` 和 `redis-cli` 7.0.15。以下 Bash 命令复现本次使用的 MySQL 软件包。只解包到项目的 `deps/mysql8/`，不安装系统软件或操作系统服务。

```bash
set -eu
umask 077
root=/home/light/experiments/lightchat
cd "$root"
test "$(pwd -P)" = "$root"
test "$(df -PB1 . | awk 'NR==2 {print $4}')" -gt 22548578304
for d in deps deps/downloads deps/mysql8 tmp; do
    test ! -L "$d"
    test "$(realpath -m "$d")" = "$root/$d"
done
test ! -e deps/mysql8
mkdir -p deps/downloads tmp
export TMPDIR="$root/tmp"
cd deps/downloads
packages=(mysql-server-core-8.0=8.0.36-2ubuntu3 mysql-client-core-8.0=8.0.36-2ubuntu3
          libprotobuf-lite32t64=3.21.12-8.2ubuntu0.4 libmecab2=0.996-14ubuntu4)
apt-get download "${packages[@]}"
mkdir ../mysql8
for pkg in "${packages[@]}"; do
    file=$(apt-cache show "$pkg" | awk -F/ '/^Filename:/ {print $NF; exit}')
    sum=$(apt-cache show "$pkg" | awk '/^SHA256:/ {print $2; exit}')
    printf '%s  %s\n' "$sum" "$file" | sha256sum --check -
    nice -n 10 dpkg-deb -x "$file" ../mysql8
done
```
