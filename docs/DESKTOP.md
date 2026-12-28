# LightChat 桌面客户端

[旧 Qt 客户端](LEGACY.md#桌面客户端样本)从程序目录读取网关配置，先显示登录页。新版用 Electron 启动同一套 React 界面，注册、忘记密码、登录和聊天仍在一个窗口中完成。Windows x64 和 Linux x64 使用相同的前端产物。

## 启动

1. 对照打包日志中的 SHA-256 校验压缩包，完整解压到单独目录。Windows 用 `LightChat-win32-x64.zip`，Linux 用 `LightChat-linux-x64.zip`。保留随附的 `resources/`、动态库和许可证。Linux 解压工具须保留执行权限，系统需要图形环境和可用的 Chromium 沙箱。
2. 不提供配置时，双击程序会打开本地登录页，可选择「体验离线演示」。演示用内置样本，不会访问网关。若要连接服务，按 [README](../README.md#启动和停止双节点) 启动 `serve`，保持终端打开。只使用本轮隔离账号和数据。
3. 假定本次入口是 `http://127.0.0.1:19080`，在解压目录另开终端，Windows 执行 `.\LightChat.exe --port=19080`，Linux 执行 `./LightChat --port=19080`。实际端口随每次启动变化。也可以在可执行文件旁新建 UTF-8 的 `config.json`，写入 `{"port":19080}` 后双击。仅使用本轮服务的端口，测试结束后移除临时配置。
4. 在一端登录七号，在另一端登录八号。选择齿轮里的「退出登录」回到登录页，关闭最后一个窗口退出程序。重开后重新登录，从同一轮服务加载历史。结束 `serve` 会清理测试数据。

[配置和路由](../web/desktop/routes.cjs)仅接受 1024 至 65535 的十进制端口。命令行优先，指定时忽略整份文件。共用入口时文件请求也走此端口。直接连接独立网关和文件服务时，可另传 `--file-port=19081` 或在配置中加入数字字段 `filePort`。网关的 WebSocket Origin 必须与本机入口相同。

[主进程](../web/desktop/main.cjs)从压缩包解出的 `resources/app/dist/` 加载首页和静态资源。九条业务接口使用已有的请求方法、路径和必要请求头，WebSocket 只连接当前入口的 `/ws/节点名`。演示模式不连接服务。页面不暴露 Node.js 接口，不允许外部导航和弹窗。[预加载脚本](../web/desktop/preload.cjs)只通知主进程切换窗口布局。登录页和注册页默认 300 × 500，重置页 354 × 538，聊天页 1050 × 900，工作区不足时缩小。

## 准备依赖

在 [远端开发环境](../README.md#运行前准备)备好 Node.js 和 [Playwright](WEB.md#双账号联调)。新增依赖只放在个人目录 `/home/light/experiments/lightchat/deps/desktop/`，不安装系统包。先确认项目真实路径、所有者、磁盘余量和依赖目录没有重定向。

- Electron 固定为 45.8.2。下载 `electron-v45.8.2-linux-x64.zip` 和 `electron-v45.8.2-win32-x64.zip` 到该目录。可从 `https://npmmirror.com/mirrors/electron/45.8.2/` 取同名文件。打包前按 [npm 同版归档](https://registry.npmjs.org/electron/-/electron-45.8.2.tgz) 的 `package/checksums.json` 核对两份 SHA-256，[脚本](../scripts/desktop_checks.py)会再次校验。
- Ubuntu 24.04 x64 使用已有的 `xauth`、`xkbcomp` 和 GTK 依赖。按 `apt-cache show xvfb` 的 Filename 和 SHA256 获取并校验对应 deb。本轮使用 `2:21.1.12-1ubuntu1`。在上述依赖目录执行 `dpkg-deb -x xvfb.deb xvfb`，以 `xvfb/usr/bin/xvfb-run` 启动独立显示，结束后释放。无需系统级显示服务。

## 打包与验收

在本机项目根目录执行。默认启用沙箱，`--fresh` 可另建 Release 构建目录。

```powershell
python -B scripts/remote.py desktop
```

当前 `wnds-server` 不提供可用的 Chromium 沙箱。仅在这台构建机上使用 `python -B scripts/remote.py desktop --test-no-sandbox` 对受控内置资源和一次性合成数据做联调。该参数只影响 [测试启动器](../scripts/desktop_checks.mjs)，不会写入便携包。不修改主机策略或共享服务。

1. 同步白名单内的源码，构建后端和前端，运行 Vitest。核对 Electron 摘要，保留运行库和许可证，将默认应用替换为桌面入口、图标及本轮 Vite 产物。检查两个 zip 的必要文件和 CRC。
2. 从 Linux 包解压实际可执行文件。Xvfb 中的 Playwright 先检查无配置启动、账号页切换、演示、窗口尺寸和退出。随后启动两份独立用户目录，分别从文件和命令行读取入口。验收时直连隔离 GateServer，无需 Vite 页面服务。
3. 核对两个不同的节点路径、双方实时收发、关窗退出和重新登录后的两条历史。检查数据库顺序、节点注销和日志。测试只报告步骤，不打印输入、口令或令牌。截图只取未填写的登录页和离线演示。
4. 通过后日志列出远端 `build/desktop-*/` 下两个包的完整路径、SHA-256 和独立的截图目录。Windows 包仅检查归档，未在 Windows 下运行。两个包都未签名，未制作安装器或自动更新程序。现阶段只用于隔离测试。

### M6 发行包复验

2026-12-28 另取上一轮验收的 Linux x64 包，核对 SHA-256 后从临时目录解压，使用本轮[全量回归](../README.md#从干净目录验收)编出的服务。直连通过 13 项。再用[前台联调](../scripts/serve_preview.py)的 Vite 入口和双向 SSH 转发，给两份客户端各提供相同的单个端口，分别从配置文件和命令行读取。跨节点互发、关闭重开、重新登录和历史顺序均通过，另查了 Vite 和服务进程仍正常，共 14 项。两轮均使用 Xvfb，测试进程显式关闭沙箱。

这次补测在内存中组合现有脚本，自动操作代替交互终端。常规 `desktop` 命令仍只做直连。手动复验单端口路径时，按[启动步骤](#启动)在同一轮 `serve` 中依次打开两个客户端，结束前重新登录核对双方历史。
