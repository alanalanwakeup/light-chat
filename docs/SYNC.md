# 从本机同步到 wnds-server

在 Windows 本地仓库使用 Python 3.12、Git 和 OpenSSH。远端使用 Python 3.12 标准库。命令可在仓库根目录的 PowerShell 中直接运行。

```powershell
python -B scripts/sync_source.py --dry-run
python -B scripts/sync_source.py
```

第一条只预览，远端目录不存在时也不会创建。第二条自动重新计算差异并同步。输出列出新增、修改和移除的相对路径。退出码 0 表示命令成功，包含没有变化的情况。遇到身份、指纹、路径、磁盘、内容校验或文件冲突错误时返回非零。

## 连接与目录

- 主机按当前进程的 `LIGHTCHAT_SSH_HOST`、本仓库的 `git config --local lightchat.sshHost`、默认别名 `wnds-server` 的顺序选择。本机已设置仓库级地址。新副本可用已配置的别名，或在本地运行 `git config --local lightchat.sshHost <已核实的主机名或地址>`。只填写主机名或 IPv4 地址。
- 使用本机 `~/.ssh/id_ed25519` 和已有的可信主机记录，关闭交互认证和 SSH Agent 转发。先用 `whoami` 核对身份。接收程序经 SSH 在内存执行，不在远端安装同步工具。
- 目标固定为 `/home/light/experiments/lightchat/src/`。写入前检查目录所有者、真实路径和可用空间，按本次源码总量另预留 20 GiB。构建、依赖、配置、数据、日志都应放在 `src/` 外。

## 同步规则

[发送端](../scripts/sync_source.py) 用 `git ls-files --cached --others --exclude-standard` 获取候选路径，读取工作树中的实际内容。未提交的修改和未被忽略的新文件也会同步。两端都按[路径规则](../scripts/sync_receiver.py)校验清单。

| 路径 | 允许的直接子文件 |
| --- | --- |
| 仓库根目录、`server/` | `CMakeLists.txt` |
| `server/GateServer/`、`server/FileServer/`、`server/VerifyServer/`、`server/StatusServer/`、`server/ChatServer/`、`server/common/`、`tests/`、`tests/unit/` | `.cpp`、`.h`、`CMakeLists.txt` |
| `proto/` | `.proto`、`CMakeLists.txt` |
| `tests/fixtures/` | `tcp_frames.json`、`legacy.sql` |
| `sql/` | `schema.sql`、`seed.sql`、`upgrade.sql` |
| `web/` | `index.html`、`package.json`、`package-lock.json`、`tsconfig.json`、`vite.config.ts` |
| `web/desktop/` | 仅 `main.cjs`、`preload.cjs`、`routes.cjs` 和 `routes.test.js`，排除运行配置与发行包 |
| `web/src/` | `.ts`、`.tsx`、`.test.ts`、`.test.tsx`、`.css`、`.svg` |
| `web/src/qt/` | 仅限 `QT_ASSETS` 列出的旧版 JPG 和 PNG，发送端和接收端都核对 SHA-256 |

[前端构建](WEB.md)使用独立临时目录。`node_modules/`、`dist/`、`coverage/`、`.npmrc` 和 `.env` 不参与同步。

文件主名以英文字母开头，只含英文字母、数字、下划线和连字符。其他路径一律排除，包括 `.git/`、`.codex/`、交接文档、脚本、运行配置和生成文件。扩展目录或文件类型时同步更新规则与[单元测试](../scripts/test_sync.py)。脚本会拦截链接、未经核对的二进制文件和部分常见凭证格式。更新界面图片时，先核对来源和内容，再更新 `scripts/sync_receiver.py` 的文件名与摘要。源码和测试样本仍须使用合成数据，禁止写入真实凭证。

远端 `src/.lightchat-sync.json` 只记录受管相对路径与 SHA-256。发送端先发摘要，再传有变化的文件。重命名按新增和移除处理。仅移除上次已同步、内容未变且本地已移除的文件。不清空目录，不触碰清单外的其他文件，不反向拉取远端改动。

如果目标文件已被远端改动，或新路径与未受管文件同名，脚本会停止。先核对并保留远端改动，再处理冲突。不要删除清单来强制覆盖。脚本逐文件原子替换，整批文件没有事务回滚。传输中断后先运行预览，核对清单和文件状态。

## 复验

```powershell
python -B scripts/test_sync.py -v
python -B scripts/check_sync_remote.py
python -B scripts/sync_source.py --dry-run
```

第一条离线检查选取规则、凭证拦截和连接选项。第二条通过 SSH 在远端项目根目录下建立一次性测试目录，验证接收端写入、重命名、冲突处理、路径保护和磁盘检查。测试完成后清理该目录。第三条核对正式目录与本机是否一致。
