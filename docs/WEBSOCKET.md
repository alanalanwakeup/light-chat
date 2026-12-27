# GateServer 的 WebSocket 适配

[GateServer](../server/GateServer/HttpConnection.cpp) 在原 HTTP 端口接受 WebSocket 升级。每条连接由一个[适配对象](../server/GateServer/WebSocketBridge.cpp)独占一个通往 ChatServer 的 TCP 连接。浏览器和 ChatServer 可以分别主动发消息。每个方向写完一条消息后再读下一条，以限制待发送数据量。

## 节点与来源

默认关闭 WebSocket。启用时，在远端项目的运行目录为 GateServer 的 `config.ini` 增加以下配置。`Origin` 填浏览器实际访问的页面来源，包含协议、主机及非默认端口，不带路径和结尾斜线。下面的端口和名称仅作示例。

```ini
[WebSocket]
Origin=http://127.0.0.1:4173

[chatservers]
Name=A

[A]
Name=node_a
Host=127.0.0.1
Port=9100
```

- `[chatservers]` 和所列节点段沿用 StatusServer 的格式。节点名仅接受英文字母、数字、下划线和连字符。地址需为明确的 IP，端口范围为 1 到 65535。重复的名称或地址端口组合会导致启动失败。
- `POST /user_login` 保留原有响应。分配结果的 `host` 和 `port` 与配置值完全一致时，响应另带 `ws_path`，示例值为 `/ws/node_a`。浏览器应连接 GateServer 的这个相对路径。缺少该字段时应提示节点不可用。
- 只接受一个与配置完全匹配的 `Origin` 和完整路径，来源不符、节点未知或带查询参数的升级请求返回 HTTP 403。上游地址始终来自 GateServer 的配置。连接上游超时为 5 秒。
- 路径仅选择配置中的节点。升级成功后仍需发送 1005 并核对 1006 中的登录结果，令牌只随登录正文发送。账号身份与私聊成员权限仍由 ChatServer 检查。当前仅在隔离环境和回环地址使用，未启用 TLS。

## 消息对应关系

[转换代码](../server/GateServer/WebProtocol.cpp)将一条 WebSocket 文本消息与一条[旧 TCP 帧](LEGACY.md)互转。文本使用 UTF-8，外层 JSON 只含整数 `id` 和对象 `body`。例如心跳请求如下。

```json
{"id":1023,"body":{"fromuid":7}}
```

TCP 端收到大端帧头 `03 ff 00 0d` 及 13 字节正文 `{"fromuid":7}`。应答示例如下。

```json
{"id":1024,"body":{"error":0}}
```

| 用途 | 浏览器请求 | ChatServer 应答 |
| --- | --- | --- |
| 登录 | 1005 | 1006 |
| [查找用户](WEB.md#查找用户) | 1007 | 1008 |
| [提交好友申请](WEB.md#提交好友申请) | 1009 | 1010 |
| 文本 | 1017 | 1018 |
| 心跳 | 1023 | 1024 |
| 会话列表 | 1025 | 1026 |
| 获取或创建私聊 | 1027 | 1028 |
| 历史记录 | 1029 | 1030 |
| 标记已读 | 1039 | 1040 |
| [修改好友备注](WEB.md#修改好友备注) | 1041 | 1042 |
| 好友关系 | 1045 | 1046 |
| [好友申请分页](WEB.md#新的朋友) | 1047 | 1048 |

1007 只带一个字符串字段 `uid`，值是去掉首尾空白的完整 LightChat ID 或用户编号，保留前导零。查询人由登录连接确定。1008 成功时的 `uid` 是目标用户的整数编号，同时返回 `error=0`、`name`、`lightchat_id`、`sex`、`relation_active`。未命中返回 1011，字段类型错误返回 1001，存储查询失败返回 1013。详见[固定样本](LEGACY.md#查找用户样本)。

1009 包含整数 `uid`、`touid`，以及字符串 `applyname`（验证消息）、`remark`（申请人对目标的备注）。登录账号必须与 `uid` 一致。1010 只含 `error`，提交成功为 0，字段类型错误为 1001，身份、目标或内容无效为 1011，已是双向好友为 1017，写库失败为 1014。申请人备注不会随接收方的 1006 登录应答返回。详见[申请样本](LEGACY.md#提交好友申请样本)。

ChatServer 主动推送 1011 好友申请、1019 文本和 1021 下线通知。应答和推送可能交错，客户端按消息编号分发。消息编号 1011 与应答体的 `error=1011` 含义不同。

[好友申请通知](LEGACY.md#在线好友申请通知样本)由服务端在 1009 写库成功后发给接收方。1011 带 `error=0`、`applyuid`、`name`、`desc`（验证消息）、`icon`、`sex` 和 `lightchat_id`。网关只允许服务端向浏览器推送，并移除旧版可能携带的 `request_remark` 和 `remark`。

聊天节点先把 1010 放入申请人的发送队列，随后按 Redis 路由通知对方。两端实际收到消息的顺序没有保证。跨节点调用 `NotifyAddFriend` 只传双方编号，超时为 2 秒。同节点和跨节点接收端都按双方编号重新读库，确认最新申请仍待处理，再投递到接收人的当前会话。没有目标会话或找不到待处理申请时，接收节点向发起节点返回 `RPCFailed`。1010 只确认已写入，离线或推送失败不回滚。下次登录时通过 1006 和续页取回申请。

### 好友申请分页

1006 保留旧版 `apply_list`，新增 `apply_more` 和 `apply_cursor`。每名申请人只取最新一条，按申请记录编号升序，每页最多十人。每行包含 `uid`、`name`、`icon`、`lightchat_id`、`sex`、`desc` 和 `status`。空页可省略列表。双向好友视为已添加，其余按记录状态显示，0 为等待验证。

- 1047/1048 为新版扩展。十号收到 `apply_more=true` 和 `apply_cursor="60"` 后，发送 `{"id":1047,"body":{"uid":10,"apply_cursor":"60"}}`。1048 返回 `error`、当前用户 `uid`、列表和两个分页字段。继续取到 `apply_more=false` 为止。
- 游标是已返回的最后一个申请记录编号，使用十进制字符串，范围为 0 至 9223372036854775807，不允许多余前导零。0 表示从头读取。空页保持输入游标。未绑定身份或请求他人的列表返回 1011，非法游标返回 1001。
- 根据最终 UTF-8 编码大小缩短页面。若登录帧无法容纳首条申请，从 `"0"` 单独请求。查库失败时 1006 使用 `apply_error=1013`，不影响正常聊天。续页查库失败或单条记录超过帧上限时 1048 返回 `error=1013`。详见[样本](LEGACY.md#新的朋友样本)。

### 帧大小与连接关闭

WebSocket 单条消息上限为 32128 字节，TCP 正文上限为 32000 字节，按序列化后的字节数计算。二进制消息关闭码为 1003，非法 JSON、重复字段、错误方向或无法编码的请求为 1008，WebSocket 消息超长为 1009。非法上游帧、异常断开和连接失败会关闭这条连接的两端。业务层返回的错误仍按原应答编号转发。

## 复验

在 Windows 仓库根目录执行，沿用[远端构建](BUILD.md)和[临时存储](STORAGE.md)的依赖，远端需安装 `websocket-client`，本次使用 1.7.0。可在远端项目目录用 `python3 -IB -c "import websocket; print(websocket.__version__)"` 检查。

```powershell
python -B scripts/remote.py test -R '^Web'
python -B scripts/remote.py websocket
python -B scripts/remote.py websocket --config Release --check-idle
```

[单测](../tests/unit/WebProtocolTest.cpp)检查固定字节样本、方向、格式、边界和路由。[联调](../scripts/websocket_checks.py)启动三个服务和一次性 MySQL、Redis，使用两个合成账号交错登录、查询、发送和接收，再关闭一端，核对会话清理及另一端心跳。额外的回环测试端点用于控制 TCP 分段、错误数据和关闭时机。联调不会访问保留测试库，也不包含 [React 界面](WEB.md)的真实登录。

可选参数 `--check-idle` 会先让 GateServer 空闲 62 秒，再验证首次握手和转发。HTTP 的 60 秒时限从接收新连接后开始计算，升级成功后由 WebSocket 接管超时。
