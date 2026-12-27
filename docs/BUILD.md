# Linux 后端构建与测试

从仓库根目录执行 `python -B scripts/remote.py serve` 可启动双节点环境手动联调，回车停止。执行 `python -B scripts/remote.py verify` 可在全新的 Release 构建目录中串行运行 CTest、前端构建、Vitest、隔离存储和所有业务验收。详见[启动和停止](../README.md#启动和停止双节点)及[全量回归](../README.md#从干净目录验收)。

前端单独使用 `python -B scripts/remote.py web`。在真实后端上做[双账号浏览器验收](WEB.md)时，使用 `python -B scripts/remote.py browser --config Release --tunnel`。

[CMake](../CMakeLists.txt) 使用 C++17。直接配置时默认构建 TCP 帧库及测试，远端入口额外开启 `LIGHTCHAT_SERVERS`，构建 [GateServer、StatusServer 和 ChatServer](../server/CMakeLists.txt) 及鉴权和 WebSocket 协议单测。CTest 需要 GoogleTest 1.12 以上，所有单测均可离线运行。单节点集成测试使用 `auth`、`protocol`、[`websocket`](WEBSOCKET.md) 和 `browser`。[双节点验收](#双节点集成检查)使用 `cluster` 和 `browser --two-nodes`。

## 从本机运行

在 Windows 仓库根目录的 PowerShell 中使用 [remote.py](../scripts/remote.py)。沿用[单向同步](SYNC.md)的 Python 3.12、SSH 身份与主机配置。当前远端已备好后端依赖、GoogleTest 1.14.0 和 CMake/CTest 3.21.7，入口依赖 CTest 的 `--output-junit` 和 `--no-tests=error`。

```powershell
# 同步、构建并运行全部 C++ 单元测试
python -B scripts/remote.py test
$LASTEXITCODE

# 另行启动临时存储及三个服务，验证鉴权和成员权限
python -B scripts/remote.py auth

# 两个客户端互发、重试、更新已读、重连查历史，再用第三个账号验证权限
python -B scripts/remote.py protocol

# 验证 WebSocket 升级、帧转换和双连接隔离
python -B scripts/remote.py websocket

# 验证双节点分配、转发、重连和重复登录，再用两个浏览器核对跨节点收发
python -B scripts/remote.py cluster --config Release
python -B scripts/remote.py browser --config Release --two-nodes

# 只构建，或只运行匹配的用例
python -B scripts/remote.py build
python -B scripts/remote.py test -R '^TcpFrame[.]MessageIdsMatchClient$'

# 在空目录中验收 Release 版本
python -B scripts/remote.py test --config Release --fresh

# 查看最近一次运行的日志
python -B scripts/remote.py logs --tail 30
```

`build`、`test`、`auth`、`protocol`、`websocket`、`cluster`、`serve` 和 `browser` 都先同步工作树，包含符合规则的未提交改动。远端再次核对源码摘要，持有同步锁直到命令结束。默认复用 `build/remote-debug`，传入 `--config Release` 时复用 `build/remote-release`。`serve` 固定使用 Release。这些命令都支持 `--fresh`，它创建带运行编号的新目录，保留已有目录。并行编译限制为两个任务。

### 单节点集成检查

[运行环境与鉴权脚本](../scripts/auth_checks.py) 使用[隔离存储依赖](STORAGE.md)，在项目根目录的 `.auth-*`、`.protocol-*`、`.websocket-*` 或 `.browser-*` 临时目录启动全新 MySQL、Redis 和三个服务。它不读取或修改 `storage/`，也不把脚本、配置或凭证写入 `src/`。各服务从独立工作目录读取生成的 `config.ini`。HTTP 和 TCP 仅绑定 `127.0.0.1` 上的临时端口。数据库、Redis 和内部 gRPC 使用私有目录中的 Unix socket。

四套检查均使用合成账号，核对三个进程的输出是否包含本次生成的口令、令牌或正文标记。检查结束时停止本次启动的进程，回收临时目录。

- `auth` 用一条预置历史记录验证 HTTP 登录、节点分配、TCP 鉴权、成员权限和错误返回。拒绝写入后，消息和游标应保持不变。[用户查找](LEGACY.md#查找用户样本)用合成数据核对完整 ID 优先、编号回退、双向关系、公开字段和缓存。[好友申请检查](LEGACY.md#提交好友申请样本)验证目标、私有备注、重复提交、反向申请、已处理记录与失败重试。[同节点通知](LEGACY.md#在线好友申请通知样本)核对 1011 的公开字段、更新内容和接收方。第十一名申请人也能触发通知。拒绝申请和写库失败时不推送。[申请分页](WEBSOCKET.md#好友申请分页)核对登录身份、非法游标、十人首屏、第十一人、空尾页和私人字段隔离。[审批检查](LEGACY.md#通过好友申请样本)验证接收人身份、最新申请、重复通过、双向备注隔离、软删除恢复和超大头像的应答。[自动建聊检查](LEGACY.md#通过后自动建聊样本)核对 1014 和历史的方向、时间、正文及编号。分别模拟第二条关系、私聊和确认消息写入失败，确认整个事务回滚且能重试。在一次性库中短暂关闭成员排序约束，核对旧库反序私聊的复用，再恢复成员顺序和约束。另覆盖空验证消息、反向通过和读过的历史。双方在线时核对 1015 的投递方向、申请人备注和已读位置，审批回滚或重复通过时不发通知。[备注检查](../scripts/auth_checks.py)覆盖 255 字节边界、重复保存、单向关系和写入失败。[删除检查](LEGACY.md#删除联系人样本)验证失败后原关系不变、重复删除、两端列表和历史可见范围、已读限制、禁止继续发送及重新审批复用原私聊。[个人信息检查](LEGACY.md#个人信息样本)验证字段隔离、名字字节数、性别、写库失败、同值重试、两份 Redis 缓存和超大头像的应答。[修改 ID 检查](LEGACY.md#修改-lightchat-id-样本)覆盖格式、同值跳过写入、占用、间隔 364 和 365 天、同时修改三项、新旧缓存及查找。用于模拟存储错误的触发器只在本轮临时库中创建。
- `protocol` 从空会话开始。[协议客户端](../scripts/protocol_checks.py) 通过网关分配的节点登录，核对在线推送、确认和 MySQL 存储的消息 ID、时间及内容。测试包括超过单次读取缓冲区的批量请求、同一消息重试、已读游标回退请求、断线重连和第三个账号的读取权限。另验证历史应答只向发送方补充客户端标识，以及三条长文本按帧容量分页后仍完整。旧版输入和预期见[单节点样本](LEGACY.md)。
- `websocket` 验证[浏览器消息映射和节点选择](WEBSOCKET.md)，使用两个 WebSocket 客户端检查确认、推送和断开清理。
- `browser` 在两个隔离的浏览器上下文中检查 React 登录、联系人和文本互发，延后首个 ACK 验证重试去重。刷新并重新登录后核对[历史分页和未读计数](WEB.md#历史与未读)，与 MySQL 逐条比对。断开单个浏览器连接后核对[重连和离线补拉](WEB.md#心跳与重连)。另在临时库中预置双向好友和两条旧消息。在界面验证[删除联系人](WEB.md#删除联系人)的取消、失败和成功，再分别从查找结果与资料页[重新申请](LEGACY.md#单方删除后重新申请样本)。通过后核对旧私聊、各自的备注、未读和继续收发。再从[个人信息](WEB.md#个人信息)更新名字、性别和 LightChat ID，检查好友重新打开资料、按新旧 ID 查找和本人重新登录。可选 `--tunnel` 会让浏览器访问经过本机的 SSH 回环端口。加上 `--check-idle` 时还会空闲 62 秒，检查两个账号的心跳和原连接。
- 多次写入一个 TCP 帧或一次写入多个帧，操作系统仍可能重新分段。`StreamFrame` 单测在内存中遍历固定字节流的所有切分位置，并覆盖逐字节输入、合并输入、最大正文、残缺帧、非法帧头及连接隔离。真实连接另验证非法帧头触发断开。

复验 Release 时，依次运行 `python -B scripts/remote.py test --config Release`、`python -B scripts/remote.py auth --config Release`、`python -B scripts/remote.py protocol --config Release` 和 `python -B scripts/remote.py websocket --config Release`。四条命令复用同一构建目录，每次集成检查都独立初始化数据。

### 双节点集成检查

[启动脚本](../scripts/auth_checks.py)在 `.cluster-*` 或 `.browser-*` 临时目录中，为同一个 `server/ChatServer` 可执行文件建立 `node_a` 和 `node_b` 两个工作目录，各自写入 `config.ini`。两进程共用本轮新建的 MySQL、Redis、StatusServer 和 GateServer。退出时检查两个节点均已从 Redis 注销，核对四个服务进程的输出，再清理临时目录。

| 连接 | 配置 |
| --- | --- |
| 客户端到聊天节点 | `[SelfServer]` 的 `Name`、`Host`、`Port` 分别指定节点名、回环地址和独立 TCP 端口。StatusServer 与 GateServer 的 `[chatservers]` 使用同一份有序节点列表 |
| 浏览器到网关 | `/ws/node_a` 和 `/ws/node_b` 各对应一个 TCP 端点，浏览器使用登录响应中的 `ws_path` |
| 聊天节点之间 | `[SelfServer]` 的 `RPCSocket` 指定自己的 Unix socket。`[PeerServer]` 的 `Servers` 只列对端配置节，该节的 `Name` 和 `RPCSocket` 分别指向对端名称和监听路径 |

未指定 `RPCSocket` 时仍按旧格式连接。本端使用 `SelfServer.Host` 和 `SelfServer.RPCPort` 监听 gRPC，对端配置节中的 `Host` 和 `Port` 指向该 gRPC 地址。双节点集成使用私有目录中的 Unix socket，旧地址格式由[单测](../tests/unit/ChatNodeTest.cpp)覆盖。

[协议验收](../scripts/cluster_checks.py)按以下顺序执行。

1. 七号和八号依次分到 A 和 B。在私聊 9 双向发送消息 41、42，逐条核对 1018 确认和对端经 gRPC 转发的 1019 推送。
2. 等八号断线、路由清除后发送 43。此时轮转顺序指向 A，负载更低的 B 应优先分配。八号重新登录后只有一条未读，从 42 开始只补回 43，标记已读后未读清零。
3. 七号在 A 重复登录，再转到 B。八号从 B 转到 A。每次旧连接收到 1021，后续心跳不能继续使用旧连接，旧令牌登录返回 1010。核对新会话和 Redis 路由，确认计数依次为 `1/1`、`0/2`、`1/1`。
4. 八号断线后直接用原令牌连回 A，两个节点计数应立即恢复为 `1/1`。十号按轮转分到 B。
5. 十号向八号提交申请和更新验证消息，逐条核对 1010 和跨节点 [1011](WEBSOCKET.md)。十号退出后八号反向申请，再在本轮临时 Redis 中设置指向 B 的残留路由，重发申请。两次均应写入成功，十号重新登录只看到最新验证消息和公开资料。两人从不同节点同时通过对方的申请，核对只有一次成功，双向备注来自同一笔事务，只创建一条私聊。44 为成功一方收到的验证消息，45 为其发出的确认。核对只有原申请人收到 [1015](WEBSOCKET.md#在线通过通知)，初始消息和时间与 1014 一致。
6. 十号退出，七号和八号继续跨节点互发 46、47。核对两端历史及 MySQL 中私聊 9 的五条记录。
7. 仅在临时库模拟单向关系和十号重新申请。先在十号离线时通过，再模拟残留路由指向没有十号会话的 B。两次均验证八号收到 1014，十号重连后补回备注、反向申请状态、原私聊和准确的未读数。最后核对双方在线且旧申请验证消息为空时，跨节点只推送一条确认消息。
8. 七号和八号分别从两个节点申请同一个新 ID。只有一方应成功，另一方应收到 1016。核对双方的 ID、修改日期、缓存与查找结果。退出后检查路由、会话和计数清零。

StatusServer 在分配时预留名额。直接重连会跳过该步骤，[ChatServer](../server/ChatServer/CServer.cpp) 在绑定和断开时以当前已绑定人数作为[计数下限](../server/ChatServer/LoginCount.h)，每 60 秒按实际在线人数校准。申请节点后没有连接的预留名额可能保留到下次校准。验收覆盖正常运行中的两个进程，不涉及节点宕机或跨主机故障转移。

[浏览器验收](WEB.md#双账号联调)加 `--two-nodes` 后，除了检查私聊与历史，还会在首次登录、刷新重新登录和断线重连后，核对实际连接分别使用两个不同的 WebSocket 路径。

### 退出码

PowerShell 中紧接命令读取 `$LASTEXITCODE`。CTest 对测试失败和零用例都可能返回 8，跳过用例时可能返回 0。[远端执行脚本](../scripts/remote_runner.py) 同时检查本次的临时 JUnit 报告和 CTest 退出码。

| 本地退出码 | 结果 |
| --- | --- |
| 0 | 请求成功。对 `test` 而言，至少执行一项，且全部通过 |
| 1 | 连接、同步、目录检查、日志读取或执行异常，或测试报告缺失、无效 |
| 2 | 命令行参数错误 |
| 3 | CMake 配置失败 |
| 4 | 构建失败 |
| 5 | 单测或集成检查失败 |
| 6 | 未发现用例或筛选后为零项 |
| 7 | 存在跳过、禁用或未执行的用例，且没有失败项 |

### 日志与复验

构建开始时输出 UTC 运行编号。使用 `python -B scripts/remote.py logs <运行编号> --tail 30` 回看指定运行，省略编号默认查看最新一次。默认显示最后 80 行。`logs` 不同步源码，其退出码表示读取是否成功，原任务的结果在日志末尾。同步或目录预检失败时，直接查看本机错误输出。

运行日志保存在远端项目的 `logs/remote/<运行编号>.log`，记录阶段、目标、诊断位置、用例状态和退出码。不会把完整编译输出、测试正文或环境变量复制进运行日志。JUnit 报告在本次解析完成后删除。测试应始终使用合成数据，避免向 CTest 自身的日志输出敏感内容。

```powershell
# 本机离线测试
python -B -m unittest discover -s scripts -p 'test_*.py' -v

# 在远端一次性目录中复验六种结果和日志，预期错误仅发生在测试项目中
python -B scripts/check_remote.py -v

# 正式入口的零用例检查，预期退出码为 6
python -B scripts/remote.py test -R '^NoSuchLightChatCase$'
$LASTEXITCODE
```

## 手动准备和构建

### 准备工作目录

先在本机执行[单向同步](SYNC.md)。以下 Bash 命令均在 `wnds-server` 上执行，使用项目独立的依赖、临时文件和构建目录。

```bash
set -eu
umask 077
root=/home/light/experiments/lightchat
cd "$root"
test "$(pwd -P)" = "$root"
test "$(realpath -e src)" = "$root/src"
for dir in deps deps/downloads deps/gtest-1.14.0 build tmp cache; do
    test ! -L "$dir"
    test "$(realpath -m "$dir")" = "$root/$dir"
done
df -h .
test "$(df -PB1 . | awk 'NR==2 {print $4}')" -gt 22548578304
mkdir -p deps/downloads build tmp cache
export TMPDIR="$root/tmp" XDG_CACHE_HOME="$root/cache"
```

### 准备 GoogleTest

当前环境已经解包 GoogleTest 1.14.0，可以直接构建。新环境若使用相同的 Ubuntu 24.04 amd64 软件源，可在同一 Bash 会话执行以下命令。只下载、核对并解包开发包，不修改系统安装。

```bash
(
    cd deps/downloads
    test ! -e ../gtest-1.14.0
    apt-get download libgtest-dev=1.14.0-1
    pkg=libgtest-dev_1.14.0-1_amd64.deb
    sum=$(apt-cache show libgtest-dev=1.14.0-1 | awk '/^SHA256:/ {print $2; exit}')
    printf '%s  %s\n' "$sum" "$pkg" | sha256sum --check -
    dpkg-deb -x "$pkg" ../gtest-1.14.0
)
```

### 准备后端依赖

`wnds-server` 当前环境为 Ubuntu 24.04 amd64、GCC 11.5，项目私有目录 `deps/server/usr` 已准备好开发包、动态库和生成工具。使用同版本镜像在空目录复现时，可接着运行下面的命令。需要系统已有的运行库，如 OpenSSL、zlib 和 c-ares。镜像可能清理旧版本，缺包或摘要不符时应停止并重新核实依赖。

```bash
(
    test ! -e deps/server
    mkdir -p deps/server/packages
    cd deps/server/packages
    packages=(
        libabsl{20220623t64,-dev}=20220623.1-3.1ubuntu3.2
        libboost{1.83-dev,-atomic1.83.0,-filesystem1.83.0,-filesystem1.83-dev}=1.83.0-2.1ubuntu3
        {libgrpc++1.51t64,libgrpc29t64,libgrpc++-dev,libgrpc-dev,protobuf-compiler-grpc}=1.51.1-4.1build5
        libhiredis{1.1.0,-dev}=1.2.0-6ubuntu3
        libjsoncpp{25,-dev}=1.9.5-6build1
        libmysqlclient21=8.0.36-2ubuntu3
        libmysqlcppconn{7t64,-dev}=1.1.12-4.1ubuntu2
        {libprotobuf32t64,libprotobuf-dev,libprotobuf-lite32t64,libprotoc32t64,protobuf-compiler}=3.21.12-8.2ubuntu0.4
        libre2{-10,-dev}=20230301-3build1
    )
    for spec in "${packages[@]}"; do
        apt-get download "$spec"
        pkg="${spec/=/_}_amd64.deb"
        sum=$(apt-cache show "$spec" | awk '/^SHA256:/ {print $2; exit}')
        printf '%s  %s\n' "$sum" "$pkg" | sha256sum --check -
        dpkg-deb -x "$pkg" ..
    done
)
```

[远端入口](../scripts/remote_runner.py) 为子进程设置 `LD_LIBRARY_PATH=$root/deps/server/usr/lib/x86_64-linux-gnu`，使用 `-DLIGHTCHAT_SERVERS=ON` 和 `-DCMAKE_PREFIX_PATH="$root/deps/gtest-1.14.0/usr;$root/deps/server/usr"`。`protoc` 和 `grpc_cpp_plugin` 将同一份 [message.proto](../proto/message.proto) 生成到构建目录的 `server/` 下。三个可执行文件也在该目录。

### 仅构建和验证帧库

```bash
out=$(mktemp -d "$root/build/m13-release-XXXXXXXX")
nice -n 10 cmake -S src -B "$out" \
    -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=ON \
    -DCMAKE_PREFIX_PATH="$root/deps/gtest-1.14.0/usr" \
    -DCMAKE_CXX_FLAGS="-Wall -Wextra -Wpedantic -Werror"
nice -n 10 cmake --build "$out" --parallel 2
nice -n 10 ctest --test-dir "$out" --output-on-failure --no-tests=error
```

[测试配置](../tests/CMakeLists.txt) 在 CMake 配置阶段读取[固定样本](../tests/fixtures/tcp_frames.json)，把样本编入测试程序。修改样本后重新构建，CMake 会重新生成测试数据。可复用 `$out` 进行增量构建，或使用上面的命令新建干净目录。只编译帧库时可设 `-DBUILD_TESTING=OFF`，此时无需 GoogleTest。

[单元测试](../tests/unit/TcpFrameTest.cpp) 覆盖完整字节、大端序、UTF-8 字节长度、消息 ID、帧头大小和正文边界。[帧编解码](../server/ChatServer/TcpFrame.cpp) 中的 `StreamDecoder` 与 [CSession](../server/ChatServer/CSession.cpp) 实际收包使用同一套逻辑。帧库单测不连接网络或存储。
