# LightChat 前端与双账号验收

[前端](../web/src/main.tsx)使用 React、TypeScript 和 Vite。登录页提供两个入口。

- 「登录」使用[真实网关客户端](../web/src/gateway.ts)，仅在隔离环境使用测试账号。浏览器向同源的 `/user_login` 发送邮箱和口令，校验 `ws_path` 后连接同一主机的 [WebSocket](WEBSOCKET.md)。收到 1006 鉴权成功应答，且账号与 HTTP 登录结果一致后才进入首页。
- 「体验离线演示」只使用[内存中的演示数据](../web/src/preview.ts)，不提交输入框内容，不连接后端。适合检查有历史消息时的布局。

[会话和联系人](../web/src/App.tsx)共用 1006 返回的好友列表。优先显示当前用户的 `remark`，空备注依次回退到昵称、LightChat ID 和用户编号。按 `1025/1026` 的 `thread_id` 游标加载会话，检查账号、成员和分页进度。可从联系人资料进入已有私聊，也能查看尚无会话的好友。

登录、鉴权和会话请求各有 15 秒超时。登录失败会清空密码，退出登录、收到下线通知、离开页面或连接断开会清除当前会话、搜索和草稿。页面不在本地存储中保存口令、令牌或会话。当前仅支持编辑临时草稿，尚未接入文本收发、历史同步、心跳与自动重连。聊天节点空闲超时后需重新登录。

## 构建与测试

在 Windows 仓库根目录打开 PowerShell，沿用[单向同步](SYNC.md)的连接配置。

```powershell
python -B scripts/remote.py web
$LASTEXITCODE
```

[远端入口](../scripts/remote_runner.py)在 `wnds-server` 上使用 Node.js 20.20.2 和 npm 10.8.2。首次安装需要能访问 npm registry。脚本锁定同步目录，核对清单，只把本次受管的 `web/` 文件复制到项目的 `tmp/` 临时目录。在那里按[锁文件](../web/package-lock.json)运行 `npm ci`，再执行 [package.json](../web/package.json) 中的 `npm run build` 和 `npm test`。前者执行 TypeScript 类型检查和 Vite 生产构建，后者使用 Vitest、jsdom 和 React Testing Library。

只有命令成功且所有测试均通过时才保留 `build/remote-web-<运行编号>/dist/`。每次运行独立构建，依赖和原始测试报告随临时目录一同清理，下载缓存保留在 `cache/npm/`。运行日志只记录阶段、诊断位置、计数和退出码，可用 `python -B scripts/remote.py logs <运行编号>` 回看。零用例、跳过、待办、报告缺失或结果异常都返回非零。

## 双账号联调

在本机仓库根目录运行以下命令。依赖[后端构建环境](BUILD.md)、[隔离存储](STORAGE.md)及远端私有的 Playwright。当前 `wnds-server` 已安装 Playwright 1.56.1 和 Chromium 141，安装目录为项目根目录下的 `deps/web-review/`，浏览器位于其中的 `browsers/`。

```powershell
python -B scripts/remote.py browser --config Release --tunnel
```

1. [远端执行脚本](../scripts/remote_runner.py)编译三个服务，在临时目录按锁文件安装依赖、构建 React 页面并运行 Vitest。前端失败时停止联调。
2. [服务启动脚本](../scripts/auth_checks.py)在 `.browser-*` 一次性目录中使用新建的 MySQL、Redis 和动态端口。测试账号口令随机生成，仅在远端通过标准输入交给浏览器脚本。
3. [Vite 配置](../web/vite.config.ts)从服务进程环境读取 `LIGHTCHAT_GATE_PORT`，把 `/user_login` 和 `/ws/` 请求代理到回环地址的 GateServer。浏览器不直接连接 ChatServer。GateServer 的 `WebSocket.Origin` 必须与浏览器实际访问的页面来源一致。
4. [浏览器检查](../scripts/browser_checks.mjs)在远端启动两个独立的 Chromium 上下文。使用 `--tunnel` 时，SSH 的 `-R` 将远端浏览器请求送到本机回环端口，`-L` 将其转发回远端 Vite。所有端口仅绑定 `127.0.0.1`，SSH 退出时自动关闭，不转发 SSH Agent。省略该选项时浏览器直接访问远端 Vite。
5. 核对七号看到「甲」、八号看到「乙」，检查没有会话的好友、空备注、窄屏导航，以及错误登录、断线和换号后的清理。确认 Redis 会话消失，关闭测试进程并清理临时库。成功时终端显示远端 `build/review-*/` 下的截图目录，含 `login.png`、`inbox.png`、`contacts.png` 和 `mobile.png`。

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
