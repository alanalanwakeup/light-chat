# LightChat 旧版行为与依赖

查看[旧版功能对照](PARITY.md)，了解哪些操作已经恢复、哪些只保留了接口，以及旧版未接通的入口。下文记录 V1 提取的服务与固定测试样本。

提取基准为旧仓库 `lightchat` 的提交 `88e31d777794675ea0a46ec3b41453f14fdd6d75`。以下业务预期取自该版本的源码，输入均为合成数据。TCP 帧已接入[独立单元测试](BUILD.md)，数据库使用[隔离实例](STORAGE.md)验证，[鉴权回归](BUILD.md) 已使用三个真实服务和一个聊天节点验证。

## 提取范围

| 目录 | V1 保留的入口 | 依赖 |
| --- | --- | --- |
| [GateServer](../server/GateServer/GateServer.cpp) | HTTP 登录、查用户、请求分配节点 | Boost.Beast、JsonCpp、MySQL Connector/C++、StatusService |
| [StatusServer](../server/StatusServer/StatusServer.cpp) | gRPC 节点分配、令牌签发和校验 | Boost.UUID、hiredis、Redis |
| [ChatServer](../server/ChatServer/ChatServer.cpp) | TCP 会话、联系人、私聊、历史、已读、心跳、跨节点推送与下线 | Boost.UUID、Boost.DateTime、JsonCpp、MySQL Connector/C++、hiredis、ChatService |
| [common](../server/common/ConfigMgr.cpp) | 三个服务共用配置读取和单例，状态与聊天服务共用分布式锁 | Boost.Filesystem、Boost.PropertyTree，锁还需要 hiredis 和 Redis 的 Lua 支持 |
| [proto](../proto/message.proto) | 统一的 gRPC 契约 | Protobuf、gRPC C++、`protoc`、`grpc_cpp_plugin` |

旧版的 `server/ChatServer` 与 `server/ChatServer2` 在去除行首尾空白和空行后，手写 C++ 源码和协议一致。保留前者，节点名、地址和端口由独立配置区分。源码从原始 UTF-8 或 GBK 转为 UTF-8，统一使用 LF。相同的公共文件只保留一份。各服务保留独立的 I/O 线程池。MySQL 和 Redis 连接池已移至 `server/common`，连接按需建立，池满等待最多两秒，归还时丢弃失效连接。

旧版 GateServer 和 StatusServer 的协议副本一致，二者实际使用的 `StatusService` 及其请求响应与 ChatServer 一致。但旧副本将 `TextChatMsgReq.textmsgs` 放在字段 3，聊天节点的字段 3 为 `thread_id`，字段 4 才是 `textmsgs`。统一采用聊天节点的完整定义，保留旧服务名、消息类型和字段号。未接入的 RPC 声明及消息 ID 仍留在协议中，不代表已启用相应功能。

未引入 Qt 客户端、第二份聊天节点、验证码或文件服务、注册与找回密码、个人资料编辑与好友增删、测试路由、旧运行配置、数据、VS 工程、生成代码和二进制产物。GateServer 的登录流程直接调用 StatusServer，省去与此流程无关的 Redis 初始化。未携带旧示例账号、凭证或配置转储代码。聊天节点不读取用户密码，不把 `pwd` 放进 1006 或用户缓存。Redis 连接池持有重连所需字符串，避免保存构造时临时字符串的指针。

## 构建和运行依赖

- 三个独立的可执行文件都用到 C++ 线程、Boost.Asio、Boost.System、配置读取和 gRPC。帧编解码使用 C++17 的 `std::string_view` 和 `std::optional`。旧线程池使用 `io_context::work`，已用 Boost 1.83 构建。
- 各目标只加入本服务目录、`server/common` 和协议生成目录，防止同名的 `const.h`、`CServer.h` 等相互覆盖。为三个目标生成同一套 `message.pb.h/.cc` 和 `message.grpc.pb.h/.cc`，生成文件放在构建目录。第三方头文件需能解析 `json/json.h`、`mysql_driver.h`、`cppconn/*`、`hiredis.h` 和 `grpcpp/grpcpp.h`。
- MySQL 使用 Connector/C++ 的 JDBC 接口。会话列表查询使用 CTE，需支持该语法的 MySQL。[建表脚本](../sql/schema.sql) 包含 `user`、`friend`、`friend_apply`、`chat_thread`、`private_chat`、`chat_message` 和 `chat_thread_read_state`。
- 每个进程从工作目录读 `config.ini`。GateServer 读取 `GateServer.Host/Port` 和 `StatusServer.Host/Port`。网关未指定 Host 时仅绑定回环地址。StatusServer 按 `chatservers.Name` 列出的节名读取各节点的 `Name/Host/Port`，这里的端口用于 TCP。ChatServer 使用 `SelfServer.Name/Host/Port/RPCPort` 和 `PeerServer.Servers`，对端节的 `Port` 指向对端的 gRPC 端口。[双节点验收](BUILD.md#双节点集成检查)改用对端节的 `RPCSocket` 连接对方的 `SelfServer.RPCSocket`。每个进程的工作目录应独立于远端同步目录。
- 存储连接配置使用 `Mysql.Host/Port/User/Passwd/Schema` 和 `Redis.Host/Port/Passwd`。配置 `Mysql.Socket`、`Redis.Socket`、`StatusServer.Socket` 或 `SelfServer.RPCSocket` 后，对应连接改用 Unix socket，聊天节点仍用 `SelfServer.Host/Port` 监听客户端。测试仅用随机口令和合成数据。网关沿用旧版直接比较密码的方式，Redis 令牌没有过期时间，内部 gRPC 依赖私有目录隔离，不可用于真实账号或对外提供服务。

## TCP 帧

旧客户端 `client/llfcchat/tcpmgr.cpp` 的 `TcpMgr::slot_send_data` 将消息 ID 和正文长度按大端序各写入两个字节，再原样追加正文。长度只计算 UTF-8 正文的字节数。消息编号来自同目录的 `global.h`。服务端收发统一使用 [TcpFrame](../server/ChatServer/TcpFrame.cpp)。

[固定样本](../tests/fixtures/tcp_frames.json) 中的 `frames` 给出封帧前的 ID、正文和完整帧的十六进制预期值。输入只用于验证帧格式，不要求符合对应业务的 JSON 结构。例如 `好` 占 3 字节，1017 样本的长度为 17。不要重新格式化 JSON。

`headers` 只含帧头。旧 `CSession::AsyncReadHead` 用有符号 `short` 读取消息 ID 和长度，最高位为 1 时可能绕过上限检查。当前按无符号 16 位读取两者，消息 ID 沿用 32000 的上限，正文长度允许 1 至 32000 字节。旧版没有明确拒绝空帧。考虑到当前所有消息都需要 JSON 正文，收发两端都拒绝零长度。每个 `CSession` 独立维护一个 `StreamDecoder`，每次可交付零到多条完整消息。遇到非法帧头时关闭会话，丢弃其后字节。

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

单节点实测相同的 `(thread_id, sender_id, unique_id)` 重试时复用原消息 ID，只落库一次。接收端会再次收到同一 `message_id` 的 1019 推送。`unique_id` 为 NULL 的历史记录不参与去重。客户端合并历史和推送时应核对服务端消息 ID，不能把旧版历史字段 `unique_id=0` 当成消息键。

### 首次私聊样本

固定账号 7 和 10 互为好友，7 对 10 的备注为「丙」。7 已有和 8 的会话 9，7 与 10 尚无会话。假定新会话编号为 12，第一条消息编号为 41，时间为 `2000-01-01 09:20:00`。各场景独立使用合成数据，忽略无关字段。

| 操作 | 固定输入 | 旧版预期与新版验收要求 |
| --- | --- | --- |
| 刷新关系 | 7 发送 1045，`{"uid":7,"friend_id":10}` | 1046 回显双方编号和 `relation_active=true`。公开名字为「十号」，保留本方备注「丙」。任一方向失效时返回 false，停止建聊和发信。新版还要拦截查询出错或身份不符的回复 |
| 发起私聊 | 7 发送 1027，`{"uid":7,"other_id":10}` | 1028 返回 `{"uid":7,"other_id":10,"thread_id":12,"error":0}`。再次请求返回同一编号。关系失效时返回错误 1017，不增加会话 |
| 收到首条消息 | 10 在会话 12 发来 1019，`fromuid=10,touid=7`，消息 41 的 `content=好,status=2` | 旧版创建列表项，未打开时未读加一。新版先以 1025/1026 复核新线程成员。列表快照已含消息 41 和 1 条未读时，重复推送及随后读取的历史只显示一次，不影响会话 9 |
| 发信时关系已变 | 7 对 10 的会话 12 收到 1018，`error=1017,fromuid=7,touid=10,thread_id=12` | 标记该会话待确认消息失败并提示关系失效。缺少完整会话信息的错误不归到其他会话 |

旧版依据见 `client/llfcchat/chatdialog.cpp` 的 `slot_friend_relation_rsp`、`slot_jump_chat_item`、`slot_text_chat_msg`、`slot_chat_msg_rsp_failed`，以及 `server/ChatServer/MysqlDao.cpp` 的 `CreatePrivateChat`。

### 联系人资料样本

以下为七号查看好友时的合成数据。旧版 `friendinfopage.cpp` 的 `SetInfo` 用本方备注作标题，`SetHeaderInfo` 单独显示非空的公开名字和 LightChat ID，`SexText` 将 1、2 和其他值分别显示为「男」「女」「未知」。`tcpmgr.cpp` 处理 1046 时保留未返回的字段，`chatdialog.cpp` 的 `slot_friend_relation_rsp` 保留本方备注。

| 场景 | 固定输入 | 预期 |
| --- | --- | --- |
| 有备注 | 1006 中好友 8 的 `remark=甲,name=八号,lightchat_id=demoeight,sex=2` | 标题「甲」旁显示「女」，下方分别显示「名字 八号」「LightChat ID demoeight」。会话中仍称「甲」 |
| 空备注 | 1006 中好友 10 的 `remark` 只有空格，`name=十号,sex=0` | Qt 隐藏空标题行。新版沿用已有的标题回退顺序，标题为「十号」，旁边显示「未知」，名字行保留「十号」 |
| 刷新 | 1046 回显 `uid=7,friend_id=8,error=0,relation_active=true`，带 `name=新名字,lightchat_id=updated,sex=1` | 标题仍为「甲」，名字、ID 和性别改为「新名字」「updated」「男」。随后仅返回关系状态时保留这三项 |
| 空值与异常 | 同一有效应答明确返回空白名字和 `sex=9` | 隐藏名字行，标题仍为「甲」，性别为「未知」。新版忽略身份不符、过期或关系已失效的应答所带的资料 |

### 修改好友备注样本

旧版 `friendinfopage.cpp` 的 `InitMoreMenu` 提供「修改备注」，`chatdialog.cpp` 的 `slot_update_friend_remark` 用本方备注预填输入框，去掉首尾空白后发出 1041。`slot_update_friend_remark_rsp` 在 1042 成功后刷新联系人和私聊。旧版 `ChatServer/MysqlDao.cpp` 的 `UpdateFriendRemark` 只修改本方有效的好友记录。

固定七号与八号互为好友，公开名字各为「七号」「八号」，七号给八号备注「甲」，反向备注「乙」。每项从这个状态开始。

| 操作 | 固定输入 | 预期 |
| --- | --- | --- |
| 保存 | 七号打开八号的资料，输入「　同桌 🌙 」 | 预填「甲」。1041 发出 `{"uid":7,"friend_id":8,"remark":"同桌 🌙"}`，1042 回显三字段并带 `error=0`。七号的联系人、资料标题和私聊变为「同桌 🌙」，重新登录仍然保留。公开名字和八号看到的「乙」不变 |
| 取消或空白 | 点击取消或只输入空格、制表符 | 不发请求。空白提示「备注不能为空」 |
| 多字节边界 | 85 个「好」或再加一个 `a` | 前者 255 字节允许，后者 256 字节拒绝。旧服务对空值或超长返回 1011，新版也在提交前提示 |
| 关系失效 | 编辑期间本方关系失效 | 1042 返回 1017，保留原备注。旧版 Qt 对单向关系也隐藏菜单，新版写库时同时检查两个方向 |
| 其他失败 | 写库故障或应答的好友编号与请求不符 | 不替换备注。新版将存储错误与关系失效分开，存储失败返回 1014，可重试。同一值重复保存视为成功 |

### 查找用户样本

旧版 `searchlist.cpp` 的 `slot_item_clicked` 去掉首尾空白，点击「查找 LightChat ID」才发送 1007。`ChatServer/LogicSystem.cpp` 的 `SearchInfo` 先查完整 ID，纯数字未命中再查 uid，用连接上的账号判断双向关系。`tcpmgr.cpp` 解析 1008，`slot_user_search` 区分本人、好友、陌生人和未命中。

固定七号与八号互为好友，七号给八号的备注为「甲」。十号与八号不是好友。另设十一号的 LightChat ID 为 `00000008`，与八号的数字编号存在歧义。

| 操作 | 固定输入 | 旧版行为与新版验收要求 |
| --- | --- | --- |
| 查找已有好友 | 七号输入「 demoeight 」，1007 为 `{"uid":"demoeight"}` | 新版 1008 为 `{"error":0,"uid":8,"name":"八号","lightchat_id":"demoeight","sex":0,"relation_active":true}`。本地也有该好友时跳转到「甲」的私聊，无会话时按首次私聊流程创建 |
| 纯数字 | 七号分别查询 `00000008`、`008` | 前者命中十一号的完整 ID。后者没有对应 ID，回退到八号。越界数字仍先查完整 ID，不截断为其他编号 |
| 本人 | 七号查询 `demoseven` | 1008 返回七号，关系为 false，提示「不能添加自己」 |
| 非好友 | 十号查询 `8` | 返回八号，关系为 false。单向关系同样不跳转。查询结果显示公开资料，随后打开[申请框](#提交好友申请样本) |
| 未命中 | 七号查询 `demoeig` 或 `8abc` | 返回 `{"error":1011}`，提示「无法找到该用户」。不按前缀或数字片段匹配 |
| 结果过期 | 查找八号后清空、改词、切换列表或断线 | 新版忽略旧应答。等待建聊时离开也不自动切回 |

旧版 1008 和缓存曾包含口令、邮箱等字段。新版只查询上表所需的公开资料与关系，不把搜索结果写入缓存。字符串 `uid` 仅表示目标，未登录或携带额外身份字段时拒绝请求。

### 提交好友申请样本

旧版 `applyfriend.cpp` 的 `SetSearchInfo` 预填验证消息和本方备注，`SlotApplySure` 去掉首尾空白并回退到默认值，发送 1009 后关闭窗口。`ChatServer/LogicSystem.cpp` 的 `AddFriendApply` 先写库，再尝试通知在线用户。1010 只有 `error`，`tcpmgr.cpp` 未将结果交给表单。新版等待应答后反馈，在线通知另行恢复。

固定十号（Ten）查到八号（八号），两人不是好友，以下各项独立使用合成数据。

| 操作 | 固定输入 | 预期 |
| --- | --- | --- |
| 默认申请 | 十号查找 `demoeight`，直接确认或清空两个输入框后确认 | 1009 为 `{"uid":10,"touid":8,"applyname":"我是 Ten","remark":"八号"}`。1010 为 `{"error":0}`。写入一条 `status=0` 的申请，不建立好友关系或会话 |
| 修改 | 输入「　你好 🌙 」和「 同桌 」 | 在 `friend_apply` 中，`descs` 为「你好 🌙」，`request_remark` 为「同桌」。接收方登录能读到验证消息，新版不向其返回本方备注 |
| 取消与校验 | 取消、Esc，或没有默认备注时只输入空格 | 不发请求。旧表单没有单独设置长度上限。新版两项均为单行，去掉首尾空白后各限 1 至 255 个 UTF-8 字节，85 个「好」可提交，再加一个 `a` 则拒绝 |
| 重复申请 | 十号先后给八号发送「第一次」「第二次」 | 旧 SQL 尝试按唯一键更新。新版按最新申请判断，同方向待处理记录更新为「第二次」，同值重试成功，反向记录独立。已处理的历史不改写 |
| 失败 | 本人、身份不符、目标不存在、已是双向好友或存储错误 | 新版分别校验，拒绝无效请求，不新增申请。写库失败保留原记录，表单保留输入供重试 |

旧版 `ChatServer/MysqlDao.cpp` 的 `AddFriendApply` 使用 `ON DUPLICATE KEY UPDATE`，`GetApplyList` 取同方向最大记录编号。现有表未对申请双方设置唯一键，升级时也会导入历史记录。新版写入在同一事务内按编号顺序锁定双方用户，再核对关系和最新申请，保留历史且不要求清理旧数据。

### 在线好友申请通知样本

依据旧版 `ChatServer/LogicSystem.cpp` 的 `AddFriendApply`、`ChatServiceImpl.cpp` 的 `NotifyAddFriend`、Qt 的 `tcpmgr.cpp`、`chatdialog.cpp` 和 `usermgr.cpp`，按源码推导。沿用十号给八号的[提交样本](#提交好友申请样本)，十号公开名字为 Ten，ID 为 demoten，性别 0，头像为空，双方没有双向好友关系。

| 场景 | 固定输入 | 预期 |
| --- | --- | --- |
| 同节点 | 两人都在 A，十号发 1009，验证消息「我是 Ten」，私人备注「八号」 | 写库成功，十号收到 1010 `{"error":0}`，八号收到 1011 `{"error":0,"applyuid":10,"name":"Ten","desc":"我是 Ten","icon":"","sex":0,"lightchat_id":"demoten"}`。旧版另传 `request_remark`，新版省略 |
| 跨节点 | 十号在 B，八号在 A，相同申请 | B 调用 A 的 `NotifyAddFriend`，A 给八号的 1011 与同节点一致。旧版 RPC 带备注，接收节点还会写出 `remark`。新版 RPC 只填 `applyuid=10` 和 `touid=8`，接收节点按这两项读取最新待处理申请 |
| 重发 | 十号将验证消息改为「第二次」后再提交 | Qt 按申请人更新记录。新版在线提示更新为「第二次」，不叠加、不切换会话，不占用其他请求的应答 |
| 离线或推送失败 | 八号无路由，或路由指向无可用会话的节点 | 十号仍收到成功的 1010，保留申请，八号下次登录可从 1006 的 `apply_list` 取回。新版先发 1010 再尝试通知。目标会话不存在时，旧版 RPC 仍返回成功，新版 RPC 返回失败，只影响节点间应答 |
| 写库失败 | 八号在线，更新申请时数据库报错 | 十号收到失败应答，八号不收到 1011，原申请不变 |

### 新的朋友样本

旧版依据为 `contactuserlist.cpp`、`conuseritem.cpp`、`friendinfopage.cpp`、`usermgr.cpp`、`chatdialog.cpp` 以及聊天服务的 `GetApplyList`。以下为固定合成输入和源码推导的预期。接收人为十号，七号为双向好友，十号单方保留八号。

| 场景 | 固定输入 | 预期 |
| --- | --- | --- |
| 初始分组 | 1006 的 `apply_list` 为空 | 「新的朋友」和「联系人」各自收起。零条待处理时无红色角标。点分组标题只切换该组 |
| 历史与状态 | 编号 41、42 为八号的已处理和待处理记录，43 为七号已添加记录 | 每人取最后一条，按 42、43 排列。旧 SQL 只要本方有好友记录便把八号算作已添加。新版按双向关系判断，八号显示「等待验证」，侧栏和分组均显示 1 |
| 查看详情 | 八号的 `desc` 为「你好」，十号给八号的备注为「同学」 | 列表用八号公开名字，详情优先用本方备注，同时展示公开名字、性别和 ID。验证消息为「你好」，来源为「好友验证」。消息为空时详情显示「请求添加你为好友」。打开七号则进入普通好友资料 |
| 申请更新 | 收到八号的 1011，`desc` 为「第二次」 | 按申请人更新，待处理仍为 1。展开、查看、关闭提示都不减少待处理数。超过 99 显示 `99+` |
| 十一人 | 十一位不同申请人的最新记录编号依次为 51 至 61，均为待处理 | 旧版 1006 只有 51 至 60，未见客户端续页。新版用 1047 从 `"60"` 续取第 61 条。若此人已推送「第二次」，迟到的分页旧消息不能覆盖它，总数为 11 |

旧版详情的「前往验证」会进入审批。本轮只读，展示申请状态，审批另行恢复。新版分页和失败重试见[协议说明](WEBSOCKET.md)。

### M2.2 权限回归基线

以下输入使用私聊 9（成员 7 和 8）及第三个合成账号 10。旧版预期来自处理函数和 SQL，假定存储访问成功。旧版缺少权限检查的结果仅作对照。

| 输入 | 旧版行为 | 本次验收预期 |
| --- | --- | --- |
| 未登录发送 1025，`uid=7, thread_id=0` | 返回 7 的列表 | 1011，无列表 |
| 7 已登录，1027 指定 `uid=8, other_id=7` | 返回私聊 9 | 1011，无会话 ID |
| 10 发送 1029，`thread_id=9, message_id=0` | 返回 9 的历史 | 1011，无消息 |
| 10 发送 1039，`uid=10, thread_id=9, last_read_message_id=41` | 写入游标 | 1011，无写入 |
| 7 和 10 互为好友，7 对 10 发 1017 却指定线程 9 | 写入线程 9 | 1017，无写入或推送 |
| 7 在同一连接用 8 的有效令牌再次登录 | 身份改成 8，旧映射可能仍在 | 拒绝换绑，连接仍属于 7 |

### M2.3 单节点验收样本

- 将 `tcp_frames.json` 中 1005、1023、1017、1029 的十六进制样本顺次拼接。逐字节、在任意一点分两次或一次交付时，都应按原顺序收到四个 ID 和对应原始正文。末尾帧未完整时只交付之前的完整帧，遇到非法头后终止该连接。
- 空的私聊 9 从消息 ID 41 起。7 发给 8 一条，8 回复一条，7 再批量发九条。双方应得到 41 至 51，相同客户端 ID 可由不同发送者使用。7 重发第一条，仍应拿到 41，数据库应保留 11 行。旧版可能再次推送 1019。
- 8 先将游标更新至 50 再提交 41，预期如上表，8 的未读数仍为 1，7 的游标不变。两人重新登录后，从 40 开始分两次读取，比较双方历史与实际落库内容。非成员 10 读取同一线程应被拒绝。
