# LightChat

LightChat V1 用两个测试账号验证私聊。React 页面通过 GateServer 登录并建立 WebSocket，GateServer 将消息转成原有 TCP 帧。StatusServer 按负载分配节点，两个 ChatServer 进程使用同一份程序和不同配置，经 gRPC 互相转发。MySQL 保存消息和已读位置，Redis 记录登录令牌、会话路由和节点计数。

## 运行前准备

在本机 Windows 仓库根目录打开 PowerShell，使用 Python 3.12、Git 和 OpenSSH。构建、存储、服务和自动化浏览器都运行在 `wnds-server` 的 `/home/light/experiments/lightchat/` 下。当前环境已备好依赖。

1. 按[同步说明](docs/SYNC.md)配置已核实的 SSH 主机和身份。新环境还需按顺序准备 [CMake、GoogleTest 与后端依赖](docs/BUILD.md#手动准备和构建)、[MySQL 和 Redis](docs/STORAGE.md#在新的远端项目目录准备依赖)、[WebSocket 客户端](docs/WEBSOCKET.md#复验)、[Node.js、npm](docs/WEB.md#构建与测试)及 [Playwright 和 Chromium](docs/WEB.md#双账号联调)。
2. 执行 `python -B scripts/sync_source.py --dry-run`，核对目标、磁盘余量和变更。实际运行会自动同步工作树内符合规则的文件，包括尚未提交的代码。远端需另留 20 GiB 空间。

## 启动和停止双节点

```powershell
python -B scripts/remote.py serve --fresh
```

首次使用 `--fresh` 从空的 Release 构建目录编译。日常可用 `python -B scripts/remote.py serve` 复用默认 Release 构建目录。两种方式都会按锁文件构建前端、运行 Vitest，启动本轮独立的 MySQL、Redis、StatusServer、GateServer、FileServer、VerifyServer、隔离邮件接收器、两个 ChatServer 和 Vite。无需运行 `storage.py prepare`。

1. 等终端出现「双节点已就绪」，把打印的 `http://127.0.0.1:端口` 分别放进两个浏览器窗口。保留运行命令的终端，地址只在本轮 SSH 转发期间有效。
2. 在同一交互终端输入 `7` 并回车，查看 `seven@example.invalid` 的临时口令。在第一个窗口登录。再输入 `8` 并回车，用 `eight@example.invalid` 登录第二个窗口。仅使用本轮合成数据。终端会显示所选账号的明文口令，勿录屏或开启终端转录。输入或输出被重定向时不能查询口令。
3. 七号看到「甲」，八号看到「乙」。按顺序登录时，首个账号分到 `node_a`，另一个分到 `node_b`。可在浏览器网络面板检查两条 WebSocket 路径 `/ws/node_a` 和 `/ws/node_b`。双方各发一条测试消息。刷新其中一页并重新登录，打开私聊应能恢复两条消息。
4. **停止时在运行命令的终端直接按回车**，等待服务退出和本轮运行退出码。关闭网页只会断开对应会话。前台联调最长 60 分钟，控制管道关闭或到时也会结束。正常退出会停止本轮子进程和端口转发，删除临时账号、消息、配置和数据库，保留构建目录及运行日志。

如需手动验证[邮箱验证码](docs/WEB.md#邮箱验证码)，从登录页选择「注册」或「忘记密码」，输入 `sample@example.invalid` 后点击「获取」。在启动服务的交互终端输入 `c` 并回车，只显示这个测试地址最后收到的验证码。邮件不外发。重发不延长首次发送后的 10 分钟有效期，验证码过期、成功使用或连续输错五次后，需要重新获取。

在[注册页](docs/WEB.md#注册)填写名字和两次相同的测试口令，输入邮件中的四位码，点击「确认注册」。成功后 5 秒自动返回登录，也可直接返回。用刚才的邮箱和口令登录，打开「账号设置」里的「个人信息」查看随机分配的 LightChat ID。账号只在本次联调期间有效。

要[重置密码](docs/WEB.md#忘记密码)，记下当前 LightChat ID 后退出登录。点击「忘记密码」，输入 ID 和同一邮箱，重新获取验证码。在交互终端输入 `c` 并回车，填写新收到的码和新口令，点击「确认」。返回登录后检查旧口令被拒绝，新口令能打开原账号。

`serve` 和各测试命令共用同步锁，请先停服再启动另一轮构建或同步。查看日志不需要等锁。启动失败时先看运行日志和退出码，不要按进程名批量停止共享机器上的服务。

## 运行桌面客户端

[桌面便携包](docs/DESKTOP.md)内置与网页相同的界面。完整解压后，直接启动 `LightChat.exe` 或 `LightChat` 可以选择「体验离线演示」。要登录，先按上节启动双节点，在另一个终端进入解压目录，把示例中的 `19080` 换成本轮 `serve` 显示的本机端口。

```powershell
.\LightChat.exe --port=19080
```

退出后重开要重新登录。历史仅在同一轮隔离服务中保留。桌面包不含服务、测试账号或安装程序。

## 从干净目录验收

```powershell
python -B -m unittest discover -s scripts -p 'test_*.py'
if ($LASTEXITCODE -ne 0) { throw '本机脚本测试失败' }
python -B scripts/remote.py verify
if ($LASTEXITCODE -ne 0) { throw '远端回归失败，请查看运行编号和日志' }
```

`verify` 每次使用新的 `build/remote-release-<运行编号>`，持有同一份源码快照，先运行 CTest、前端类型检查、Vite 生产构建和 Vitest。随后按下表串行验收。每组使用新的临时存储，任一组失败即停止。自动验收结束后不需要手动停服。

2026-12-28 在 Ubuntu 24.04 上从空的 Release 目录复验，使用现有依赖和缓存。Windows 脚本测试 72/72，远端 CTest 117/117、Vitest 395/395，均无跳过。下表统计每组通过的业务检查，第 2 至 8 组还各自通过 8 项存储初始化检查。

| 顺序 | 验收内容 | 通过数 | 单独复验命令 |
| --- | --- | --- | --- |
| 1 | 空库、约束、旧库升级与回滚 | 22 | `python -B scripts/storage.py check` |
| 2 | 账号、好友、资料、文件和私聊权限 | 257 | `python -B scripts/remote.py auth --config Release` |
| 3 | TCP 收发、重试、已读和历史分页 | 53 | `python -B scripts/remote.py protocol --config Release` |
| 4 | WebSocket 帧转换、连接隔离及空闲 62 秒后首次握手 | 25 | `python -B scripts/remote.py websocket --config Release --check-idle` |
| 5 | 双节点分配、好友申请与审批、消息转发、离线补拉和重复登录 | 96 | `python -B scripts/remote.py cluster --config Release` |
| 6 | 单节点浏览器直连 | 140 | `python -B scripts/remote.py browser --config Release` |
| 7 | 双节点浏览器直连 | 142 | `python -B scripts/remote.py browser --config Release --two-nodes` |
| 8 | 双节点浏览器经 SSH 转发，空闲 62 秒后验证心跳及重连 | 143 | `python -B scripts/remote.py browser --config Release --two-nodes --tunnel --check-idle` |

三轮浏览器验收都执行相同的 114 个[界面步骤](scripts/browser_checks.py)，还会核对数据库、缓存、节点分配和服务退出。双节点 SSH 轮额外等待 62 秒，检查两端心跳及连接是否保持。按功能查找对应步骤见[旧版功能对照](docs/PARITY.md#建议恢复顺序)。

`verify` 不包含[桌面端验收](docs/DESKTOP.md#打包与验收)。本轮另用 Linux 便携包验证双节点直连和 SSH 统一入口，使用隔离数据，测试进程显式关闭沙箱。Windows 包只做静态检查。

- 用 `python -B scripts/remote.py logs --tail 40` 查看最近一次运行。要定位某一轮，在 `logs` 后追加终端打印的运行编号。以原命令退出码和日志中的「本次运行退出码」为准。单测零用例、失败、跳过均不能算通过，详见[退出码](docs/BUILD.md#退出码)。
- 单独运行 C++ 或前端单测可用 `python -B scripts/remote.py test --config Release` 或 `python -B scripts/remote.py web`。另用 `python -B scripts/check_sync_remote.py` 和 `python -B scripts/check_remote.py -v` 验证同步保护及构建入口的失败处理，两者使用临时项目。

## 使用范围

- 登录后点齿轮，选择[个人信息](docs/WEB.md#个人信息)修改名字、性别和 [LightChat ID](docs/WEB.md#修改-lightchat-id)。ID 由 8 至 12 位小写字母或数字组成，修改后须等 365 天才能再改。好友重新打开资料时能看到更新，原有备注不变。点「头像」可[预览和换图](docs/WEB.md#更换头像)。只用合成图片。保存后本人立即看到新图，重新登录会[下载头像](docs/WEB.md#头像展示)。好友重新打开资料或私聊后也能看到新图。
- 在会话或联系人列表中可按 LightChat ID 或用户编号[查找用户](docs/WEB.md#查找用户)，向非好友[发送申请](docs/WEB.md#提交好友申请)。在线时可[收到申请通知](docs/WEB.md#在线好友申请通知)。展开联系人里的[新的朋友](docs/WEB.md#新的朋友)可查看申请详情和待处理数，也可以[通过好友申请](docs/WEB.md#通过好友申请)并设置自己的备注。通过后[自动建立或恢复私聊](docs/WEB.md#通过后自动建聊)，在线申请人会[收到通过通知](docs/WEB.md#在线通过通知)。[删除联系人](docs/WEB.md#删除联系人)仅隐藏本方私聊。之后可从资料页或查找结果[重新申请](docs/WEB.md#单方删除后重新申请)。可从联系人资料页[修改本方备注](docs/WEB.md#修改好友备注)、发起[首次私聊](docs/WEB.md#首次私聊)，也可继续已有对话。[旧版功能对照](docs/PARITY.md)按操作列出新旧版差异、源码依据和后续验收场景。
- 登录后可直接在列表查看[末条消息和时间](docs/WEB.md#会话末条预览)。有草稿时优先显示草稿。停留在窄屏列表时保留未读。会话图标显示[未读总数](docs/WEB.md#会话未读总数)，切到联系人后仍能看到。[长会话](docs/WEB.md#长会话分批显示)先显示最近 20 条，滚到顶部后每次再显示最多 20 条。翻看旧记录时收到新消息，回到底部才同步已读。
- 私聊里点文件夹按钮多选文件，或把文件拖进输入区[预览附件](docs/WEB.md#附件预览)。选择文件不会自动上传。使用合成文件，点附件下方的「上传」可查看[上传进度和失败重试](docs/WEB.md#分块上传)。也可直接按 Enter 或点击发送，等所有附件上传完再[发送文件消息](docs/WEB.md#文件消息)。图片与普通文件都显示文件气泡。接收方可从实时消息或历史记录点「下载」[另存为](docs/WEB.md#分块下载)，中途失败可重试。上传和下载都支持在当前任务中[暂停与继续](docs/WEB.md#暂停与继续)。
- 当前只在单台主机的隔离测试环境使用。HTTP、WebSocket 和聊天 TCP 仅绑定回环地址，存储和内部 gRPC 走私有 Unix socket。注册和重置密码使用 yescrypt。预置合成账号在重置前直接比较口令。Redis 令牌无过期时间，内部 gRPC 和 WebSocket 未启用 TLS。不要对外开放或输入真实账号及消息。
- 断线重连沿用原节点。若在其他窗口登录同一账号，原窗口收到[下线通知](docs/WEB.md#下线提示)后会提示账号已在别处登录，停止重连。刷新后需要重新登录，草稿和未确认消息只保存在内存。单条历史记录编码超过 32000 字节时返回 1013。StatusServer 每分配一次节点就预留一个名额。客户端没有连接时，名额可能保留到下次计数校准，校准周期为 60 秒。
- 尚未验证跨主机运行、节点故障转移、存储中断、并发压力、长时间运行或其他浏览器及真机。桌面端单独[打包验收](docs/DESKTOP.md#打包与验收)，Windows 包尚未在真机运行。
