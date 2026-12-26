# LightChat 旧版行为与依赖

提取基准为旧仓库 `lightchat` 的提交 `88e31d777794675ea0a46ec3b41453f14fdd6d75`。以下业务预期取自该版本的源码，输入均为合成数据。TCP 帧已接入[独立单元测试](BUILD.md)，尚未运行客户端、服务或数据库。

## 提取范围

| 目录 | V1 保留的入口 | 依赖 |
| --- | --- | --- |
| [GateServer](../server/GateServer/GateServer.cpp) | HTTP 登录、查用户、请求分配节点 | Boost.Beast、JsonCpp、MySQL Connector/C++、StatusService |
| [StatusServer](../server/StatusServer/StatusServer.cpp) | gRPC 节点分配、令牌签发和校验 | Boost.UUID、hiredis、Redis |
| [ChatServer](../server/ChatServer/ChatServer.cpp) | TCP 会话、联系人、私聊、历史、已读、心跳、跨节点推送与下线 | Boost.UUID、Boost.DateTime、JsonCpp、MySQL Connector/C++、hiredis、ChatService |
| [common](../server/common/ConfigMgr.cpp) | 三个服务共用配置读取和单例，状态与聊天服务共用分布式锁 | Boost.Filesystem、Boost.PropertyTree，锁还需要 hiredis 和 Redis 的 Lua 支持 |
| [proto](../proto/message.proto) | 统一的 gRPC 契约 | Protobuf、gRPC C++、`protoc`、`grpc_cpp_plugin` |

旧版的 `server/ChatServer` 与 `server/ChatServer2` 在去除行首尾空白和空行后，手写 C++ 源码和协议一致。保留前者，节点名、地址和端口由独立配置区分。源码从原始 UTF-8 或 GBK 转为 UTF-8，统一使用 LF。相同的公共文件只保留一份。各服务的线程池、连接池实现有差别，暂时分开。

旧版 GateServer 和 StatusServer 的协议副本一致，二者实际使用的 `StatusService` 及其请求响应与 ChatServer 一致。但旧副本将 `TextChatMsgReq.textmsgs` 放在字段 3，聊天节点的字段 3 为 `thread_id`，字段 4 才是 `textmsgs`。统一采用聊天节点的完整定义，保留旧服务名、消息类型和字段号。未接入的 RPC 声明及消息 ID 仍留在协议中，不代表已启用相应功能。

未引入 Qt 客户端、第二份聊天节点、验证码或文件服务、注册与找回密码、资料与好友编辑、测试路由、旧运行配置、数据、VS 工程、生成代码和二进制产物。GateServer 的登录流程直接调用 StatusServer，省去与此流程无关的 Redis 初始化。未携带旧示例账号、凭证或配置转储代码。聊天节点不读取用户密码，不把 `pwd` 放进 1006 或用户缓存。Redis 连接池持有重连所需字符串，避免保存构造时临时字符串的指针。

## 构建和运行依赖

- 三个独立的可执行文件都用到 C++ 线程、Boost.Asio、Boost.System、配置读取和 gRPC。帧编解码使用 C++17 的 `std::string_view` 和 `std::optional`。旧线程池使用 `io_context::work`，构建完整服务时还需核对 Boost 版本。
- 各目标只加入本服务目录、`server/common` 和协议生成目录，防止同名的 `const.h`、`CServer.h` 等相互覆盖。为三个目标生成同一套 `message.pb.h/.cc` 和 `message.grpc.pb.h/.cc`，生成文件放在构建目录。第三方头文件需能解析 `json/json.h`、`jdbc/mysql_driver.h`、`jdbc/cppconn/*`、`hiredis.h` 和 `grpcpp/grpcpp.h`。
- MySQL 使用 Connector/C++ 的 JDBC 接口。会话列表查询使用 CTE，需支持该语法的 MySQL。涉及 `user`、`friend`、`friend_apply`、`chat_thread`、`private_chat`、`chat_message` 和 `chat_thread_read_state`。隔离库、索引与合成数据留给 M2.1。
- 每个进程从工作目录读 `config.ini`。GateServer 读取 `GateServer.Port` 和 `StatusServer.Host/Port`。StatusServer 按 `chatservers.Name` 列出的节名读取各节点的 `Name/Host/Port`，这里的端口用于 TCP。ChatServer 使用 `SelfServer.Name/Host/Port/RPCPort` 和 `PeerServer.Servers`，对端节的 `Port` 指向对端的 gRPC 端口。每个进程的工作目录应独立于远端同步目录。
- 存储连接配置使用 `Mysql.Host/Port/User/Passwd/Schema` 和 `Redis.Host/Port/Passwd`。运行时要复核凭证处理、日志、连接异常、会话身份与会话成员权限。旧实现直接比较密码，部分查询信任请求中的 ID，gRPC 使用不加密的连接。M2.2 验证前不可用于真实账号或对外提供服务。

## TCP 帧

旧客户端 `client/llfcchat/tcpmgr.cpp` 的 `TcpMgr::slot_send_data` 将消息 ID 和正文长度按大端序各写入两个字节，再原样追加正文。长度只计算 UTF-8 正文的字节数。消息编号来自同目录的 `global.h`。服务端收发统一使用 [TcpFrame](../server/ChatServer/TcpFrame.cpp)。

[固定样本](../tests/fixtures/tcp_frames.json) 中的 `frames` 给出封帧前的 ID、正文和完整帧的十六进制预期值。输入只用于验证帧格式，不要求符合对应业务的 JSON 结构。例如 `好` 占 3 字节，1017 样本的长度为 17。不要重新格式化 JSON。

`headers` 只含帧头。旧 `CSession::AsyncReadHead` 用有符号 `short` 读取消息 ID 和长度，最高位为 1 时可能绕过上限检查。当前按无符号 16 位读取两者，消息 ID 沿用 32000 的上限，正文长度允许 1 至 32000 字节。旧版没有明确拒绝空帧。考虑到当前所有消息都需要 JSON 正文，收发两端都拒绝零长度。收到非法帧头时关闭会话，不再读取正文。

## 业务样本

按 JSON 字段比较，忽略对象键顺序和空白。用固定的会话、时间、存储和 RPC 返回值隔离外部依赖。

| 场景 | 固定输入或前置条件 | 旧版预期 |
| --- | --- | --- |
| 网关登录 | `POST /user_login`，正文为单个 `{` | 返回 `error=1001`，不查询数据库 |
| 网关登录 | 密码校验失败，或校验通过但分配节点失败 | 依次对应 `error=1009`、`error=1002` |
| 节点分配 | 节点顺序 A、B，连接数为 3、1，锁和计数更新成功 | 选 B，预留后 B 的计数为 2。两者均为 3 且轮转下标为 0 时选 A |
| TCP 登录 | 1005，`uid=7`，Redis 无对应项或令牌不匹配 | 1006 分别返回 `error=1011`、`error=1010`，不绑定会话 |
| 联系人 | 7 给 8 的备注是“甲”，8 给 7 的备注是“乙”，两条关系均有效 | 7 登录时 1006 的 `friend_list` 中 8 的 `remark` 为“甲”，`relation_active=true` |
| 心跳 | 1023，`{"fromuid":7}` | 1024，`{"error":0}` |
| 文本 | 会话 7 向双向好友 8 发送 1017，`thread_id=9`，`text_array=[{"unique_id":"m1","content":"好"}]`。存储返回 ID 41，时间固定为 `2000-01-01 00:00:00` | 1018 返回 `error=0`，`chat_datas[0]` 包含 `message_id=41`、`unique_id="m1"`、原文、固定时间和 `status=2`。在线接收方收到 1019 |
| 文本拒绝 | 会话 7 用 `fromuid=8` 发送 1017 | 1018 返回 `error=1017`，不写消息 |
| 历史 | 1029，线程 9 的游标为 40，后续消息 ID 为 41 至 51 | 1030 按升序返回 41 至 50，`last_message_id=50`、`load_more=true`。旧字段是 `msg_id`、`msg_content`，`unique_id` 固定为数字 0 |
| 已读 | 会话 7 对线程 9 发送 1039，已存游标 50，请求游标 41，SQL 成功 | 1040 回显请求值 41，数据库仍为 50。若请求的 `uid` 为 8 则返回 `error=1011` |

发送重试能否复用原消息 ID 取决于数据库唯一约束及非空 `unique_id`。旧实现仍可能重复推送。后续需分别验证落库与接收端合并。
