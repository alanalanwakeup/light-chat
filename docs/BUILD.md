# Linux 后端构建与测试

从仓库根目录执行 `python -B scripts/remote.py serve` 可启动双节点环境手动联调，回车停止。执行 `python -B scripts/remote.py verify` 可在全新的 Release 构建目录中串行运行 CTest、前端构建、Vitest、隔离存储、后端和浏览器验收。[桌面端打包与验收](DESKTOP.md#打包与验收)单独执行。详见[启动和停止](../README.md#启动和停止双节点)及[全量回归](../README.md#从干净目录验收)。

前端单独使用 `python -B scripts/remote.py web`。在真实后端上做[双账号浏览器验收](WEB.md)时，使用 `python -B scripts/remote.py browser --config Release --tunnel`。

[CMake](../CMakeLists.txt) 使用 C++17。直接配置时默认构建 TCP 帧库及测试，远端入口额外开启 `LIGHTCHAT_SERVERS`，构建 [GateServer、FileServer、VerifyServer、StatusServer 和 ChatServer](../server/CMakeLists.txt) 及鉴权和 WebSocket 协议单测。CTest 需要 GoogleTest 1.12 以上，所有单测均可离线运行。单节点集成测试使用 `auth`、`protocol`、[`websocket`](WEBSOCKET.md) 和 `browser`。[双节点验收](#双节点集成检查)使用 `cluster` 和 `browser --two-nodes`。

## 从本机运行

在 Windows 仓库根目录的 PowerShell 中使用 [remote.py](../scripts/remote.py)。沿用[单向同步](SYNC.md)的 Python 3.12、SSH 身份与主机配置。当前远端已备好后端依赖、GoogleTest 1.14.0 和 CMake/CTest 3.21.7，入口依赖 CTest 的 `--output-junit` 和 `--no-tests=error`。

```powershell
# 同步、构建并运行全部 C++ 单元测试
python -B scripts/remote.py test
$LASTEXITCODE

# 另行启动临时存储及五个服务，验证验证码、注册、重置密码、头像、鉴权和成员权限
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

### 验证码服务

[网关](../server/GateServer/LogicSystem.cpp)保留旧路径 `POST /get_varifycode`，只接受 `email` 字符串。完整地址最长 254 个 ASCII 字符，本地部分限 1 至 64 个字母、数字或 `._+-`，点不能连续或位于首尾。域名至少两段，每段 1 至 63 个字母、数字或连字符，首尾不能是连字符。两端校验规则见[前端](../web/src/client.ts)和[服务端](../server/common/Verification.h)。不查询账号是否存在。

[RPC 客户端](../server/GateServer/VerifyGrpcClient.cpp)和独立的 [VerifyServer](../server/VerifyServer/VerifyServer.cpp)共用 `[VerifyServer]` 的 `Socket`，通过私有 Unix socket 调用 `VarifyService.GetVarifyCode`，超时 8 秒。验证码服务读取 `[Redis]` 的 `Socket`、`Passwd` 和 `[Mail]` 的 `Socket`、`From`。[邮件客户端](../server/VerifyServer/Mail.cpp)通过 libcurl 连接指定的本机 SMTP 中继，超时 4 秒。运行脚本只配置临时目录内的[隔离接收器](../scripts/mail_checks.py)，不转发，不保存邮件正文。

- 同一邮箱用 `mail_wait:<邮箱>` 加 10 秒冷却，投递失败也保留冷却。首次收到 SMTP 确认后用 `SET NX EX` 写入 `code_<邮箱>`，600 秒自动失效。有效期内重发不延长过期时间。生成的四位小写十六进制码沿用旧格式，仅用于隔离联调。[提交注册](#注册与登录)和[重置密码](#重置密码)共用验证码，任一操作成功后原码失效。
- 无效请求返回 `error=1001`。其余响应只带 `email` 和 `error`，成功为 0，存储失败为 1，投递失败为 2，冷却中为 3，RPC 失败为 1002。HTTP 和 gRPC 响应都不带验证码。邮件投递和 Redis 写入分属两步，邮件被接收后写库失败仍会返回失败。
- `auth` 验证错误输入、首次拒收、正常投递、限频、重发、重发拒收、过期与 Redis 读取异常。仅在本轮隔离库中缩短有效期。浏览器检查实际等待 10 秒，并核对[两个页面的结果](WEB.md#邮箱验证码)。

### 注册与登录

[网关](../server/GateServer/Registration.cpp)和 VerifyServer 共用隔离库的 `[Redis]` 配置。网关还使用 `[Mysql]`。预置测试账号在重置前直接比较生成的口令。注册或重置时用 libxcrypt 的 `crypt_gensalt_rn` 和 `crypt_r` 创建 yescrypt 哈希，登录时按保存的格式验证。未迁移旧 Qt 的口令。

- `POST /user_register` 只接受[注册样本](LEGACY.md#注册样本)的七个字段。名字为单行，最长 64 个 UTF-8 字节，头像限五个内置路径。成功只返回 `error=0`、`uid`、`lightchat_id`、`name`、`email` 和 `icon`。失败只返回 `error`。字段错误为 1001，验证码失效为 1003，错误为 1004，邮箱重复为 1005，口令不合规或不一致为 1006，服务异常为 1012。
- Redis 在同一脚本中校验验证码和剩余有效期。错误次数按邮箱记录，与验证码同时到期。第五次错误直接作废。正确后暂用本次请求的随机标记替换原码，保留过期点，其他请求不能使用同一码。
- [注册事务](../server/GateServer/MysqlDao.cpp)写入性别 0、空介绍与头像，使用同一连接的 `LAST_INSERT_ID()` 取得编号。邮箱或 ID 重复由唯一索引裁定。随机 ID 冲突时重新生成，最多尝试 16 次。提交后只删除本次标记，写库失败则在原过期点前恢复原码。若进程中断或 Redis 清理失败，标记可能保留至过期，不能用来注册。
- `auth` 使用临时触发器验证写库失败、原码重试和 ID 碰撞。另验证重复邮箱、并发提交同一码、不同账号相同口令的哈希不同、登录和空会话。只用合成输入，浏览器流程见[双账号联调](WEB.md#双账号联调)。

### 重置密码

- `POST /reset_pwd` 只接受四个字符串字段。按[旧版表单](LEGACY.md#忘记密码样本)，`user` 是当前 LightChat ID，保留前导零，按库列上限接受 1 至 20 个字符。`email`、`passwd`、`varifycode` 与注册共用校验。成功返回 `error=0`、`email` 和 `lightchat_id`。失败仅返回 `error`。沿用 1001、1003、1004、1006 和 1012，身份不符返回 1007，更新失败返回 1008。
- 验证码正确后，[网关](../server/GateServer/MysqlDao.cpp)按邮箱查询并锁住账号行，逐字节比对邮箱和当前 ID，按 uid 更新口令哈希。身份不符或写入失败时恢复原码，保留原到期时间和原登录票据。
- 事务提交后，网关在 Redis 同时清除验证码标记和 `utoken_<uid>`。旧票据不能用于重新连接。已登录的连接仍在线，后续新登录沿用原来的换端下线流程。MySQL 与 Redis 之间没有跨库事务，进程中断或清理失败可能保留旧票据。重置与登录同时进行时没有保证二者的先后顺序。
- `auth` 验证格式、过期、错码、错误 ID 和邮箱大小写差异。临时触发器拒绝更新后，用原码并发重试，仅一次成功。核对重放、旧票据和旧口令被拒绝，以及新口令登录后原有好友列表不变。重置后旧连接仍能收发心跳，新登录成功后旧连接收到 1021。网页操作见[忘记密码](WEB.md#忘记密码)。

### 头像上传

[FileServer](../server/FileServer/FileServer.cpp) 使用 `[FileServer]` 的 `Port` 监听回环地址，读取隔离的 `[Redis]` 和 `[Mysql]` 配置。由启动脚本预先在服务私有目录创建 `avatars/` 和 `uploads/`。头像上传使用 `POST /avatar/upload`，内容类型为 `application/json`。

- [上传字段](../server/FileServer/Avatar.cpp)沿用[旧版](LEGACY.md#更换头像样本)的空 `file_id`、`file_name=avatar.png` 和 `data`，另带 `uid` 和登录 `token`。先核对 Redis 登录票据，再解码 Base64。上传的是裁剪结果。按头像用途限制为 2 MiB、正方形且边长最多 512 像素。HTTP 正文限 Base64 上限加 1024 字节，超出时关闭连接。字段、编码或图片无效返回 400 和错误码 1，票据无效为 401 和 1010，图片越界为 413 和 5，存储故障为 500 和 4。
- 用 libpng 解码后重新编码，服务端生成 `avatar_` 加 32 位小写十六进制随机编号，排他创建 PNG 文件。在 Redis 写入 `avatar_owner:<媒体地址>`，有效期一小时，供 [1037](WEBSOCKET.md) 核对上传者。成功响应有 `error=0`、`file_id`、`file_name`、重编码后的 `file_size` 和 `media_url`，不含磁盘路径。上传成功不会自动修改资料。
- [聊天节点](../server/ChatServer/LogicSystem.cpp)核对身份和归属后按本人编号写入 `user.icon` 并刷新两份缓存。上传授权过期不影响已保存的地址。只在本轮临时目录保存文件，旧头像和未绑定的上传随环境回收，尚未安排长期存储和单独清理。
- `auth` 用合成 PNG 验证错误票据、过期授权、尺寸与字节越界、头像目录缺失、资料写入失败和原地址重试，核对两份缓存和重新登录结果。

### 头像下载

- `GET /media/get?file_id=…` 沿用[旧版参数](LEGACY.md#头像下载样本)，只接受头像文件编号。登录账号和票据由 `X-LightChat-Uid` 与 `Authorization: Bearer <token>` 请求头提供，禁止放入 URL。由 [Vite](../web/vite.config.ts) 转发到同一 FileServer。
- [文件服务](../server/FileServer/AvatarStore.cpp)先核对 Redis 的 `utoken_<uid>`，再用 MySQL 核对 `user.icon` 与两条 `friend.status=1` 记录。只允许访问本人或双向好友当前的头像。下载不依赖一小时的上传归属。编号格式错误返回 400，票据错误返回 401。未保存、已替换、无权限或文件缺失一律返回 404。错误响应为 `no-store`。
- 新编号读取 `avatars/avatar_<32 位小写十六进制>.png`。旧版自动生成的编号按 `avatars/avatar_<16 位微秒时间戳>_<1 至 16 位小写十六进制>.bin` 读取，仅兼容满足上传尺寸和字节限制的方形 PNG，解码后重新编码。旧文件需位于这个私有目录。未实现旧库迁移。普通附件使用[分块下载](#分块下载)。
- 成功返回 `image/png` 和以不可变编号生成的 `ETag`。`Cache-Control: private, no-cache` 配合 `Vary: X-LightChat-Uid`，浏览器按账号分别缓存。只有本次认证、关系与文件检查均通过且 `If-None-Match` 匹配时才返回 304。`auth` 用合成数据核对响应字节、两种编号、票据、缺图、单向及双向删除、换图和缓存校验。

### 分块上传

- 按[固定样本](LEGACY.md#分块上传样本)向 FileServer 提交 JSON。`POST /file/upload/init` 需要 `uid`、`token`、`unique_id`、`file_id`、`file_name`、`file_size`。`POST /file/upload/chunk` 还需 `category=file`、`offset` 和 `data`。两个编号必须是同一个小写 UUID。名称只保存为元数据，限 1 至 255 个 UTF-8 字节，拒绝控制字符、路径分隔符、`.` 和 `..`。
- [字段校验](../server/FileServer/FileProtocol.cpp)要求总长为 1 字节至 100 MiB 的整数，分块正文为标准 Base64，解码后 1 字节至 16 KiB。上传请求体限 32 KiB。成功返回 `error=0`、两个编号、名称、大小、已写字节 `offset` 和是否完成 `complete`，不返回路径或票据。
- [上传存储](../server/FileServer/UploadStore.cpp)每次核对 Redis 票据。初始化在私有 `uploads/` 下排他创建 `<UUID>.meta.json`，绑定账号、名称和总长。按实际文件长度追加到 `<UUID>.part`，写满后改名为 `<UUID>.bin`。相同编号重复初始化按已保存的长度继续。若末块已写但尚未改名，初始化时先完成改名。
- 参数错误返回 400，票据失效 401，跳过初始化或归属不符 404，重复或跳过偏移返回 409 和当前长度，超限 413，存储失败 500。一个工作目录只供一个 FileServer 进程使用，单线程串行处理写入。没有多进程共享写入、磁盘配额或孤立文件回收。隔离联调结束后随临时目录一起清理。
- 只有完整文件改名成功后才向 Redis 登记 `file_complete:<UUID>`，内容为上传者、长度和文件名。首次登记要求键不存在，重新初始化仅接受相同记录。登记失败返回 500，重试初始化可补登记。该键与本次隔离联调环境一起回收，没有单独过期时间。[发送文件消息](WEBSOCKET.md#文件消息)时聊天节点会核对登记，不读取文件服务器的私有目录。
- `auth` 实传 1 字节和 100 MiB 的合成文件，逐块核对应答和完整文件，检查身份、票据、重试、并发重复块和存储错误。另验证完成登记失败、冒用文件、篡改元数据、私聊成员、写入失败重试和同一编号的正文冲突。`browser` 另测[界面](WEB.md#分块上传)重试和多个附件的独立进度。

### 分块下载

- 按[旧版样本](LEGACY.md#分块下载样本)请求 `GET /file/download/chunk?file_id=<UUID>&offset=<字节位置>`，参数顺序固定。请求头带 `Authorization: Bearer <登录票据>`、`X-LightChat-Uid` 和 `X-LightChat-Message`。后者是 1019 的 `message_id` 或 1030 的 `msg_id`。登录票据不放入 URL。
- [文件服务](../server/FileServer/DownloadStore.cpp)逐块核对 Redis 票据，按消息主键查 MySQL，要求接收人是当前账号，双方与 `private_chat` 成员一致，且接收人保留有效联系人记录。发送人单删后，接收人仍可下载自己可见的历史文件。还需核对消息的 `unique_id`、[文件描述](WEBSOCKET.md#文件消息)和[上传元数据](../server/FileServer/UploadStore.cpp)中的发送人、名称、大小。只读 `uploads/<UUID>.bin`，不读取临时块，下载不依赖 Redis 的完成登记。
- [成功应答](../server/FileServer/FileProtocol.cpp)有 `error=0`、`file_id`、`file_size`、`offset`、`data` 和 `complete`。偏移表示本次起点。每次最多返回 16 KiB 原始字节的 Base64。最后一块标记完成，起点等于或超过总长时返回空串和完成标记。响应均带 `Cache-Control: no-store`。
- 参数错误返回 400，票据错误返回 401。非接收方、无权查看、消息与文件不符、文件缺失时统一返回 404。文件长度变化或读块失败返回 500。错误应答只含 `error`。
- `auth` 验证身份、消息关联、单方删除、元数据不符、文件截短、缺失、非对齐偏移和重复取块。`browser` 验证[下载操作](WEB.md#分块下载)、失败重试和保存结果。另暂扣实际的上传和下载应答，验证[暂停与继续](WEB.md#暂停与继续)后的请求偏移、文件内容及发送次数。

### 单节点集成检查

[运行环境与鉴权脚本](../scripts/auth_checks.py) 使用[隔离存储依赖](STORAGE.md)，在项目根目录的 `.auth-*`、`.protocol-*`、`.websocket-*` 或 `.browser-*` 临时目录启动全新 MySQL、Redis、GateServer、StatusServer 和 ChatServer。鉴权与浏览器检查还会启动 FileServer、VerifyServer 和隔离邮件接收器。它不读取或修改 `storage/`，也不把脚本、配置或凭证写入 `src/`。各服务从独立工作目录读取生成的 `config.ini`。HTTP 和 TCP 仅绑定 `127.0.0.1` 上的临时端口。数据库、Redis 和内部 gRPC 使用私有目录中的 Unix socket。

四套检查均使用合成账号，核对各服务进程的输出是否包含本次生成的口令、令牌或正文标记。检查结束时停止本次启动的进程，回收临时目录。

- `auth` 用一条预置历史记录验证 HTTP 登录、节点分配、TCP 鉴权、成员权限和错误返回。拒绝写入后，消息和游标应保持不变。[用户查找](LEGACY.md#查找用户样本)用合成数据核对完整 ID 优先、编号回退、双向关系、公开字段和缓存。[好友申请检查](LEGACY.md#提交好友申请样本)验证目标、私有备注、重复提交、反向申请、已处理记录与失败重试。[同节点通知](LEGACY.md#在线好友申请通知样本)核对 1011 的公开字段、更新内容和接收方。第十一名申请人也能触发通知。拒绝申请和写库失败时不推送。[申请分页](WEBSOCKET.md#好友申请分页)核对登录身份、非法游标、十人首屏、第十一人、空尾页和私人字段隔离。[审批检查](LEGACY.md#通过好友申请样本)验证接收人身份、最新申请、重复通过、双向备注隔离、软删除恢复和超大头像的应答。[自动建聊检查](LEGACY.md#通过后自动建聊样本)核对 1014 和历史的方向、时间、正文及编号。分别模拟第二条关系、私聊和确认消息写入失败，确认整个事务回滚且能重试。在一次性库中短暂关闭成员排序约束，核对旧库反序私聊的复用，再恢复成员顺序和约束。另覆盖空验证消息、反向通过和读过的历史。双方在线时核对 1015 的投递方向、申请人备注和已读位置，审批回滚或重复通过时不发通知。[备注检查](../scripts/auth_checks.py)覆盖 255 字节边界、重复保存、单向关系和写入失败。[删除检查](LEGACY.md#删除联系人样本)验证失败后原关系不变、重复删除、两端列表和历史可见范围、已读限制、禁止继续发送及重新审批复用原私聊。[个人信息检查](LEGACY.md#个人信息样本)验证字段隔离、名字字节数、性别、写库失败、同值重试、两份 Redis 缓存和超大头像的应答。[修改 ID 检查](LEGACY.md#修改-lightchat-id-样本)覆盖格式、同值跳过写入、占用、间隔 364 和 365 天、同时修改三项、新旧缓存及查找。用于模拟存储错误的触发器只在本轮临时库中创建。
- `protocol` 从空会话开始。[协议客户端](../scripts/protocol_checks.py) 通过网关分配的节点登录，核对在线推送、确认和 MySQL 存储的消息 ID、时间及内容。测试包括超过单次读取缓冲区的批量请求、同一消息重试、已读游标回退请求、断线重连和第三个账号的读取权限。另核对[会话预览](WEBSOCKET.md#会话末条预览)与最新编号、时间和未读数的对应关系，验证会话分页、长文字、单方删除与收发人不符的旧数据。检查历史应答只向发送方补充客户端标识，以及三条长文本按帧容量分页后仍完整。旧版输入和预期见[单节点样本](LEGACY.md)。
- `websocket` 验证[浏览器消息映射和节点选择](WEBSOCKET.md)，使用两个 WebSocket 客户端检查确认、推送和断开清理。
- `browser` 在两个隔离的浏览器上下文中检查 React 登录、联系人和文本互发，延后首个 ACK 验证重试去重。刷新并重新登录后核对[历史分页和未读计数](WEB.md#历史与未读)，与 MySQL 逐条比对。断开单个浏览器连接后核对[重连和离线补拉](WEB.md#心跳与重连)。另在临时库中预置双向好友和两条旧消息。在界面验证[删除联系人](WEB.md#删除联系人)的取消、失败和成功，再分别从查找结果与资料页[重新申请](LEGACY.md#单方删除后重新申请样本)。通过后核对旧私聊、各自的备注、未读和继续收发。再从[个人信息](WEB.md#个人信息)更新名字、性别和 LightChat ID，检查好友重新打开资料、按新旧 ID 查找和本人重新登录。另验证[头像更换](WEB.md#更换头像)的实际图片格式、裁剪范围、上传失败重试和重新登录后的图片，核对[好友头像](WEB.md#头像展示)的像素、缓存和缺图回退。用合成文件检查[附件预览](WEB.md#附件预览)的多选、拖放、移除、草稿隔离与禁止误发，另验收上传、文件消息、历史和[分块下载](#分块下载)。可选 `--tunnel` 会让浏览器访问经过本机的 SSH 回环端口。加上 `--check-idle` 时还会空闲 62 秒，检查两个账号的心跳和原连接。
- 多次写入一个 TCP 帧或一次写入多个帧，操作系统仍可能重新分段。`StreamFrame` 单测在内存中遍历固定字节流的所有切分位置，并覆盖逐字节输入、合并输入、最大正文、残缺帧、非法帧头及连接隔离。真实连接另验证非法帧头触发断开。

复验 Release 时，依次运行 `python -B scripts/remote.py test --config Release`、`python -B scripts/remote.py auth --config Release`、`python -B scripts/remote.py protocol --config Release` 和 `python -B scripts/remote.py websocket --config Release`。四条命令复用同一构建目录，每次集成检查都独立初始化数据。

### 双节点集成检查

[启动脚本](../scripts/auth_checks.py)在 `.cluster-*` 或 `.browser-*` 临时目录中，为同一个 `server/ChatServer` 可执行文件建立 `node_a` 和 `node_b` 两个工作目录，各自写入 `config.ini`。两进程共用本轮新建的 MySQL、Redis、StatusServer 和 GateServer。退出时检查两个节点均已从 Redis 注销，核对各服务进程的输出，再清理临时目录。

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

`wnds-server` 当前环境为 Ubuntu 24.04 amd64、GCC 11.5，项目私有目录 `deps/server/usr` 已准备好开发包、动态库和生成工具。使用同版本镜像在空目录复现时，可接着运行下面的命令。需要系统已有的运行库，如 OpenSSL、zlib 和 c-ares。网关依赖带 yescrypt 支持的 libxcrypt 和 `crypt.h`（Ubuntu 的 `libcrypt-dev`）。验证码和文件服务使用 Linux `getrandom`。验证码服务还需 `curl/curl.h` 和支持 SMTP、Unix socket 的 `libcurl.so`。镜像可能清理旧版本，缺包或摘要不符时应停止并重新核实依赖。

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

FileServer 还使用系统的 zlib 开发文件和私有 libpng。当前环境已按下列包版本解包到 `deps/png/usr`，CMake 选用静态 `libpng.a`。新环境可在上述同一 Bash 会话中准备。

```bash
(
    test ! -e deps/png
    test ! -L deps/png
    mkdir deps/png
    cd deps/png
    spec=libpng-dev=1.6.43-5ubuntu0.7
    apt-get download "$spec"
    pkg=libpng-dev_1.6.43-5ubuntu0.7_amd64.deb
    sum=$(apt-cache show "$spec" | awk '/^SHA256:/ {print $2; exit}')
    printf '%s  %s\n' "$sum" "$pkg" | sha256sum --check -
    dpkg-deb -x "$pkg" .
)
```

[远端入口](../scripts/remote_runner.py) 为子进程设置 `LD_LIBRARY_PATH=$root/deps/server/usr/lib/x86_64-linux-gnu`，使用 `-DLIGHTCHAT_SERVERS=ON` 和 `-DCMAKE_PREFIX_PATH="$root/deps/gtest-1.14.0/usr;$root/deps/server/usr;$root/deps/png/usr"`。`protoc` 和 `grpc_cpp_plugin` 将同一份 [message.proto](../proto/message.proto) 生成到构建目录的 `server/` 下。五个可执行文件也在该目录。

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
