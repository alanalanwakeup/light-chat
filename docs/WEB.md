# LightChat 前端与双账号验收

[前端](../web/src/main.tsx)使用 React、TypeScript 和 Vite。登录页提供两个入口。

- 「登录」使用[真实网关客户端](../web/src/gateway.ts)，仅在隔离环境使用测试账号。浏览器向同源的 `/user_login` 发送邮箱和口令，校验 `ws_path` 后连接同一主机的 [WebSocket](WEBSOCKET.md)。收到 1006 鉴权成功应答，且账号与 HTTP 登录结果一致后才进入首页。
- 「体验离线演示」只使用[内存中的演示数据](../web/src/preview.ts)，不提交输入框内容，不连接后端。适合检查有历史消息时的布局。

[会话和联系人](../web/src/App.tsx)共用 1006 返回的好友列表。优先显示当前用户的 `remark`，空备注依次回退到昵称、LightChat ID 和用户编号。按 `1025/1026` 的 `thread_id` 游标加载会话，检查账号、成员和分页进度。可以从联系人资料进入已有私聊，也可以开始[首次私聊](#首次私聊)。

登录、鉴权和查询请求各有 15 秒超时。登录失败会清空密码。页面不在本地存储中保存口令、令牌或会话。刷新后仍需要重新登录，打开私聊即可恢复服务端已保存的历史。

## 旧版界面

[登录页](../web/src/Login.tsx)、[主窗口](../web/src/App.tsx)和[样式](../web/src/style.css)沿用旧版 Qt 客户端的布局。[图片与图标](../web/src/qt/)取自旧仓库 `88e31d7` 的 `client/llfcchat/res/`，原文件按[同步清单](SYNC.md)逐个核对。头像按用户编号从五张内置图片中选择，不下载用户头像。

桌面端左侧是 56 像素导航栏，中间是 250 像素的会话或联系人列表，右侧显示私聊或资料。点击侧栏齿轮查看当前账号和连接状态，选择「退出登录」返回登录页。窗口宽度不超过 700 像素时，进入会话或资料后点击左上角箭头回到列表。

点击输入区上方的笑脸可以在光标处插入表情，选中文字时替换选区。按 Esc 或点击面板外部收起。表情作为普通文本发送。添加好友、发送文件、语音和视频按钮暂不可用。登录页保留密码显隐和离线演示入口。

## 联系人资料

联系人列表、资料标题和私聊都优先显示本方备注。标题旁按旧版 Qt 样式显示「男」「女」或「未知」。下方的「名字」是对方公开的名字，与备注相同也会显示，空白时隐藏这一行。LightChat ID 单独显示。离线演示中可选「苏晴」查看备注与公开名字不同的样例。

[客户端](../web/src/gateway.ts)分别保存显示名、公开名字和备注。1006 提供初始资料，1046 核对关系后更新公开名字、LightChat ID 和性别，省略的字段保留原值。空备注时，标题随公开名字更新。关系失效、身份不符或过期的回复不会替换资料。详见[固定样本](LEGACY.md#联系人资料样本)。

## 修改好友备注

在联系人资料标题旁点「…」，选择「修改备注」。输入框预填本方备注，没有备注就留空。按 Enter 或点「确定」保存，按 Esc 或点「取消」放弃本次输入。离线演示和已失效的好友没有修改入口。

- 备注去掉首尾空白后不能为空，最长 255 个 UTF-8 字节。85 个「好」正好达到上限。保存时不能再次提交，失败后可保留输入重试。
- [网关](WEBSOCKET.md)转发 1041。[聊天节点](../server/ChatServer/LogicSystem.cpp)使用连接绑定的账号，[写入时](../server/ChatServer/MysqlDao.cpp)检查双向关系，仅更新本方的 `friend.remark`。同值重试返回成功。关系失效返回 1017，存储出错返回 1014。
- [客户端](../web/src/gateway.ts)核对 1042 的账号、好友、备注和成功状态后，再同步联系人、资料标题、会话列表和私聊。公开名字和对方的备注不受影响。搜索中修改成功后清空筛选，保留当前联系人。断线重连以新登录返回的备注为准，不自动重发写入。详见[固定样本](LEGACY.md#修改好友备注样本)。

## 首次私聊

1. 登录后切到「联系人」，选择好友。打开[资料](#联系人资料)或私聊时，客户端用 1045 核对好友关系。1046 必须匹配登录账号和当前好友。
2. 点击「发消息」再次检查关系。已有会话直接进入，否则发送 1027。[聊天节点](../server/ChatServer/MysqlDao.cpp)检查双向好友关系，返回已有或新建的私聊编号。客户端合并同一好友正在等待的请求，校验 1028 中的双方和会话编号。等待期间切换联系人，迟到的应答不会切换页面。
3. 对方收到不在列表中的 1019 时，先重新查询 1025。只有 1026 确认该私聊属于自己和对应联系人后，才把新会话加入列表。合并时保留其他会话的草稿和游标，快照中已统计的未读不再累加。同一消息的后续推送和历史按消息 ID 去重。

关系核对中、查询失败或关系失效时，可以编辑草稿，不能发信或重试。失败后可点「重新检查」。收到明确指向该会话和双方的 1018 关系错误时，标记该会话待确认消息失败并提示。缺少会话信息的错误仍按原有超时处理。离线演示只可查看已有会话。

当前协议的查询没有请求序号，[每条连接](../web/src/channel.ts)按顺序发送列表、历史、已读、关系、修改备注和建聊请求，每次发出后最多等待 15 秒。心跳、发送确认和推送独立处理。断开时撤销旧连接上排队的请求。固定输入和预期见[首次私聊样本](LEGACY.md#首次私聊样本)。

## 文本私聊

在已有会话中按 Enter 或点击发送按钮，Shift + Enter 换行。输入法选词时按 Enter 不发送。空白消息不能发送，正文中的空格和换行会保留。考虑到旧服务 JSON 应答转义后的长度和 TCP 帧上限，客户端每条最多发送 5000 个 UTF-16 码元。离线演示仅支持编辑草稿。

- [文本收发](../web/src/messages.ts)为每条 1017 请求生成独立的 `unique_id`。收到 1018 时核对会话、收发双方、标识及原文，更新原气泡。「已发送」表示服务端已确认，不代表对方已读。
- 等待 15 秒仍未收到确认会显示「确认超时」。点击「重试」沿用同一标识和正文，重试期间不能再次点击。迟到的确认仍有效。部分旧版错误应答没有标识，客户端会等对应消息超时，避免误改其他消息的状态。
- 1019 推送可能先于会话分页完成。客户端拿齐会话后核对成员，只在对应私聊显示消息。同一会话中相同的 `message_id` 只显示一次，正文相同的不同消息各自保留。

## 历史与未读

- 打开私聊时自动[分页读取历史](../web/src/history.ts)。首次从 0 开始发送 1029，按 1030 的 `last_message_id` 接续，直到 `load_more=false`。同一次登录中再次打开会话或从后台回到页面时，只从上次完成的历史页向后同步。推送和 ACK 不推进分页游标。
- [ChatServer](../server/ChatServer/HistoryPage.cpp)每页最多返回 10 条，按 UTF-8 JSON 编码后的实际字节数提前拆页，游标停在本页最后一条。单条记录也超过 32000 字节时返回错误 1013，避免无响应或跳过记录。
- 同一会话按服务端消息 ID 升序合并历史和实时消息。历史中的 `msg_id` 对应实时消息的 `message_id`。旧版字段 `unique_id` 仍为数字 0。历史中存在原请求标识时，服务端只向发送方返回额外的 `client_id`，以便在 ACK 之前收到历史时确认原气泡。
- 列表以 1026 的 `unread_count` 和 `latest_message_id` 为起点，后续只累计未计入的对方消息。窄屏停留在列表、查看联系人或标签页隐藏时保留未读。当前私聊可见且历史补齐后发送 1039，收到匹配的 1040 后清除已确认范围内的未读。等待确认时收到的新消息仍会保留。
- 历史或已读应答异常时，点击「重新同步」从最近已完成的游标继续。切换会话后，旧会话的应答只更新原会话。查询超时会关闭旧连接并启动重连。

## 心跳与重连

[WebSocket 连接](../web/src/channel.ts)鉴权成功后每 20 秒发送一次 1023，每次最多等 10 秒接收 1024。心跳应答与历史、已读请求分别处理。ChatServer 收到有效帧会刷新活动时间，检查时超过 45 秒没有收到请求的连接会被清理。

- 连接断开或心跳超时后，[当前会话](../web/src/gateway.ts)依次等待 1、2、4、8、16 秒，最多重试 5 次。每次使用内存中的令牌和原节点路径重新鉴权，不保存或重发密码。鉴权成功且会话列表加载完成后重置退避。
- 重连期间可以继续编辑草稿，暂停发送和重试。恢复后重新获取联系人和未读数，核对私聊双方，按原游标补拉当前可见会话。其他会话在打开时补拉。未确认的消息先与历史核对，未能确认的保留手动重试入口，不自动重发。
- 退出登录、离开页面、收到 1021 下线通知、身份校验失败或重试耗尽时结束会话，取消计时器和连接并清空内存中的令牌、搜索、消息和草稿。节点暂时返回 1002 时继续退避。

## 构建与测试

在 Windows 仓库根目录打开 PowerShell，沿用[单向同步](SYNC.md)的连接配置。

```powershell
python -B scripts/remote.py web
$LASTEXITCODE
```

[远端入口](../scripts/remote_runner.py)在 `wnds-server` 上使用 Node.js 20.20.2 和 npm 10.8.2。首次安装需要能访问 npm registry。脚本锁定同步目录，核对清单，只把本次受管的 `web/` 文件复制到项目的 `tmp/` 临时目录。在那里按[锁文件](../web/package-lock.json)运行 `npm ci`，再执行 [package.json](../web/package.json) 中的 `npm run build` 和 `npm test`。前者执行 TypeScript 类型检查和 Vite 生产构建，后者使用 Vitest、jsdom 和 React Testing Library。

只有命令成功且所有测试均通过时才保留 `build/remote-web-<运行编号>/dist/`。每次运行独立构建，依赖和原始测试报告随临时目录一同清理，下载缓存保留在 `cache/npm/`。运行日志只记录阶段、诊断位置、计数和退出码，可用 `python -B scripts/remote.py logs <运行编号>` 回看。零用例、跳过、待办、报告缺失或结果异常都返回非零。

## 双账号联调

手动试用可按[双节点启动说明](../README.md#启动和停止双节点)运行 `python -B scripts/remote.py serve`，在两个窗口登录，回到运行终端直接按回车停止。下面的浏览器自动化命令独立启动和回收测试环境，运行前请先停止手动联调。

在本机仓库根目录运行以下命令。依赖[后端构建环境](BUILD.md)、[隔离存储](STORAGE.md)及远端私有的 Playwright。当前 `wnds-server` 已安装 Playwright 1.56.1 和 Chromium 141，安装目录为项目根目录下的 `deps/web-review/`，浏览器位于其中的 `browsers/`。

```powershell
python -B scripts/remote.py browser --config Release --tunnel --check-idle
python -B scripts/remote.py browser --config Release --two-nodes --tunnel --check-idle
```

第一条使用单个 ChatServer，两个浏览器都连接 `/ws/node_a`。第二条使用[两个聊天节点](BUILD.md#双节点集成检查)，在登录、刷新和断线重连后检查 Vite 当前代理的两条 WebSocket，要求 `/ws/node_a` 和 `/ws/node_b` 各有一条。节点分配和重复登录还可用 `python -B scripts/remote.py cluster --config Release` 单独复验。

1. [远端执行脚本](../scripts/remote_runner.py)编译三个服务，在临时目录按锁文件安装依赖、构建 React 页面并运行 Vitest。前端失败时停止联调。
2. [服务启动脚本](../scripts/auth_checks.py)在 `.browser-*` 一次性目录中使用新建的 MySQL、Redis 和动态端口。测试账号口令随机生成，仅在远端通过标准输入交给浏览器脚本。
3. [Vite 配置](../web/vite.config.ts)从服务进程环境读取 `LIGHTCHAT_GATE_PORT`，把 `/user_login` 和 `/ws/` 请求代理到回环地址的 GateServer。浏览器不直接连接 ChatServer。GateServer 的 `WebSocket.Origin` 必须与浏览器实际访问的页面来源一致。
4. [浏览器检查](../scripts/browser_checks.mjs)在远端启动两个独立的 Chromium 上下文。使用 `--tunnel` 时，SSH 的 `-R` 将远端浏览器请求送到本机回环端口，`-L` 将其转发回远端 Vite。所有端口仅绑定 `127.0.0.1`，SSH 退出时自动关闭，不转发 SSH Agent。省略该选项时浏览器直接访问远端 Vite。
5. 核对登录图、导航栏和会话列表的宽度，检查登录图和头像能正常解码。打开齿轮菜单确认当前账号。七号查看「甲」时核对公开名字「八号」、性别「女」和 ID，八号查看「乙」时核对「七号」「男」和 ID。无会话的十号没有备注，标题和名字都为「Ten」，性别为「未知」。七号在搜索结果中检查空值和长度校验，将「甲」改为「同桌 🌙」，检查资料、联系人及私聊同步。八号仍看到「乙」，在 390 像素宽度按 Esc 取消编辑，检查返回列表和插入表情后的输入焦点。所有截图在发消息前完成，成功时终端显示远端 `build/review-*/` 下的截图目录，含 `login.png`、`inbox.png`、`contacts.png`、`remark.png`、`mobile-contacts.png`、`mobile-remark.png` 和 `mobile.png`。
6. Playwright 暂扣七号的首个 ACK，确认八号已收到消息。等待七号确认超时并点击重试，收到重试 ACK 后再放行首个 ACK。核对八号实际收到两次相同 `message_id` 的推送，页面只显示一次。双方继续互发，核对两个页面各有三条消息，并检查增量请求使用的历史游标。
7. 八号退回窄屏列表，七号再发送 10 条。确认八号刷新并重新登录前后均显示 10 条未读。打开会话后依次收到 10 条和 3 条，逐条核对内容和顺序。返回列表后未读清零。
8. 检查真实心跳。传入 `--check-idle` 时额外空闲 62 秒，要求两条原连接保持在线且各收到至少三次心跳成功应答。省略该选项时仍检查七号收到心跳应答。
9. 单独断开八号的连接，七号发送一条消息。八号重连后检查原草稿、请求游标和历史新增的一条消息，核实没有实时推送代替离线补拉。八号再回复，双方各显示 15 条消息。
10. 检查错误登录、重连期间退出和换号后的清理。在左侧登录八号，确认 15 条消息均已恢复。
11. 右侧再次登录八号。双节点时应分配到另一节点，单节点时仍使用原路径。左侧收到 1021 后返回登录页，右侧恢复完整历史。
12. 在同一轮临时库中改用七号和十号。七号重新登录仍看到修改后的备注。十号与八号只有单向关系，无法修改备注或发起私聊。十号从七号的资料页开始私聊并重新进入，七号停留在原会话，不刷新就看到新会话和一条未读。回复后双方各有两条消息，原会话的草稿仍在。
13. 比对 MySQL 中的双向备注、原会话消息及已读游标，确认只新增一条七号与十号的私聊，首条消息和回复各写入一次。确认三个账号的 Redis 会话均已清理，关闭测试进程并清理临时库。

新环境已有 Chromium 所需的系统库时，可先在远端项目私有目录准备同版本浏览器。先核对当前身份、实际路径、目录所有者和磁盘余量，再在空的目标目录执行。

```bash
set -eu
umask 077
root=/home/light/experiments/lightchat
cd "$root"
test "$(pwd -P)" = "$root" && test -O "$root" || exit 1
test "$(df -PB1 . | awk 'NR==2 {print $4}')" -gt 22548578304
for d in deps tmp cache; do
    test "$(realpath -e "$d")" = "$root/$d" && test -O "$d" || exit 1
done
mkdir deps/web-review
cd deps/web-review
export TMPDIR="$root/tmp" npm_config_cache="$root/cache/npm"
export PLAYWRIGHT_BROWSERS_PATH="$PWD/browsers"
nice -n 10 npm install --no-audit --no-fund --ignore-scripts playwright@1.56.1
nice -n 10 ./node_modules/.bin/playwright install chromium --only-shell
```

## 仅预览静态界面

`python -B scripts/remote.py web` 生成的静态文件可以单独查看。这里的静态服务器不提供网关代理，打开页面后请选择「体验离线演示」。

把下方 `$run` 换成本次成功构建输出的运行编号。在同一个 PowerShell 窗口运行，保持 SSH 连接。命令只向本机回环地址转发远端回环地址上的静态页面。

```powershell
$run = '<运行编号>'
if ($run -notmatch '^[0-9]{8}T[0-9]{12}Z$') { throw '请填入运行编号' }
$server = $env:LIGHTCHAT_SSH_HOST
if (-not $server) {
    $server = git config --local --default wnds-server --get lightchat.sshHost
}
$dist = "/home/light/experiments/lightchat/build/remote-web-$run/dist"
ssh -t -a -i "$HOME/.ssh/id_ed25519" -o BatchMode=yes -o IdentitiesOnly=yes `
    -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o ExitOnForwardFailure=yes `
    -L 127.0.0.1:4173:127.0.0.1:4173 -l light $server `
    "cd -P $dist && test `$PWD = $dist && exec python3 -IB -m http.server 4173 --bind 127.0.0.1"
```

看到服务启动提示后打开 [LightChat 预览](http://127.0.0.1:4173/)。在窄屏下，点选会话后通过左上角返回列表。结束时在 SSH 窗口按 `Ctrl+C`，停止静态服务并关闭转发。
