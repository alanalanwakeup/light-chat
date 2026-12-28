# LightChat 旧版功能对照

**旧版已完整实现的 47 项操作均已恢复。** [桌面客户端](DESKTOP.md)已在 Linux 隔离环境验收。Windows x64 包尚未实机运行。

| 已恢复 | 待恢复 | 旧版部分实现 | 旧版界面占位 |
| --- | --- | --- | --- |
| 47 项 | 0 项 | 6 项 | 4 项 |

按模块查看　[首次私聊](#联系人与首次私聊) · [联系人资料](WEB.md#联系人资料) · [修改备注](WEB.md#修改好友备注) · [查找用户](WEB.md#查找用户) · [删除联系人](WEB.md#删除联系人) · [提交申请](WEB.md#提交好友申请) · [在线通知](WEB.md#在线好友申请通知) · [新的朋友](WEB.md#新的朋友) · [通过申请](WEB.md#通过好友申请) · [通过后自动建聊](WEB.md#通过后自动建聊) · [通过通知](WEB.md#在线通过通知) · [重新申请](WEB.md#单方删除后重新申请) · [个人信息](#本人资料) · [邮箱验证码](#邮箱验证码) · [注册](#注册) · [忘记密码](#忘记密码) · [更换头像](#更换头像) · [附件预览](#附件预览) · [分块上传](#分块上传) · [文件消息](#文件消息) · [分块下载](#分块下载) · [暂停与继续](#暂停与继续) · [会话末条预览](#会话末条预览) · [长会话分批显示](#长会话分批显示) · [会话未读总数](#会话未读总数) · [下线提示](#下线提示) · [会话与桌面端](#会话体验与桌面端) · [验收顺序](#建议恢复顺序)

## 范围与读法

对照旧仓库 `lightchat` 的 `88e31d777794675ea0a46ec3b41453f14fdd6d75`。新版以本仓库 `ddfd77bd0a157ab4a0f6fe34d91ccac0d88c9044` 为初始基准，已更新至 M6.29。以用户实际能执行的操作为单位，沿 Qt 控件、信号与槽、请求、服务分发、存储或推送、客户端回显逐项核对。旧版结论来自静态审查，未启动旧服务或投递邮件。新版另有[协议样本](LEGACY.md)、[浏览器验收](WEB.md#双账号联调)和[回归记录](../README.md#从干净目录验收)。

- **A** 表示旧版已实现，新版已恢复。列出交互、时序或实现差异。
- **B** 表示旧版已实现，新版尚未恢复。即使新版有部分代码，只要用户还不能完成该操作，就列在这里。
- **C** 表示旧版仅部分实现，逐项说明可用边界。
- **D** 表示旧版仅有界面占位。新版独有的行为和两版都没有的功能另列。

旧版定位采用 `文件名:行号`。Qt 文件相对 `client/llfcchat/`，服务名开头的路径相对 `server/`，验证码服务的 JS 文件相对 `verify-server/VarifyServer/`。`ChatServer2` 与 `ChatServer` 的 35 对手写 C++ 源文件、头文件及协议去除空白后一致，表内统一引用后者。新版链接指向本仓库。编号沿用首次审查结果，状态以所在分组为准。条目大小不同，不据此估算完成百分比。

## A　旧版已实现，新版已恢复

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| A01 | 登录窗口和聊天布局 | `mainwindow.cpp:115`、`chatdialog.ui`、`chatpage.ui`。白色登录窗、深色导航、列表和右侧内容区 | [登录和三栏界面](WEB.md#旧版界面)复用旧图标和头像素材。具体操作的差异见后表 |
| A02 | 邮箱密码登录 | `logindialog.cpp:165` → `/user_login` → `GateServer/LogicSystem.cpp:238`。邮箱查用户并校验口令 | [登录页](../web/src/Login.tsx)和[网关登录](../server/GateServer/LogicSystem.cpp)可用。两版口令输入处理不同，旧账号兼容性见下文 |
| A03 | 分配聊天节点 | `StatusServer/StatusServiceImpl.cpp:65`。按连接数选节点，同负载时轮转，预留计数并签发令牌 | [StatusServer](../server/StatusServer/StatusServiceImpl.cpp)沿用该策略。[网关](../server/GateServer/WebProtocol.cpp)向浏览器提供节点路径 |
| A04 | 连接聊天节点 | `logindialog.cpp:217` → 1005/1006 → `ChatServer/LogicSystem.cpp:289` 校验令牌 | [客户端](../web/src/gateway.ts)经 WebSocket 接入原 TCP 协议。[聊天节点](../server/ChatServer/LogicSystem.cpp)从 Redis 核验后绑定身份 |
| A05 | 查看联系人和各自的备注 | `usermgr.cpp:143` 读取 1006 的 `friend_list`。`chatuserwid.cpp:33` 显示当前用户给对方的备注 | [资料映射](../web/src/gateway.ts)优先取 `remark`，无备注时回退到名字、LightChat ID 或编号。资料页可看 ID |
| A06 | 加载会话列表 | `chatdialog.cpp:791`、`ChatServer/LogicSystem.cpp:927`。1025/1026 按会话 ID 翻页，带最新消息 ID 和未读数 | [loadThreads](../web/src/gateway.ts)加载各页并校验成员和游标。首屏预览见 [B28](#会话末条预览) |
| A07 | 打开已有私聊 | `friendinfopage.cpp:356`、`chatdialog.cpp:1682`。从联系人跳转或从列表选中会话 | [会话页](../web/src/App.tsx)支持这两种入口。没有会话时见 B02 |
| A08 | 发送文本、换行和 Unicode 表情 | `MessageTextEdit.cpp:86`、`chatpage.cpp:598`。Enter 发送，Shift + Enter 换行，1017 带文本数组 | [输入区](../web/src/App.tsx)保留快捷键。[发送逻辑](../web/src/messages.ts)每次发一条，长度上限为 5000 个 UTF-16 码元。Qt 跳过超过 1024 个码元的单段文本 |
| A09 | 发送确认、超时和去重 | `chatpage.cpp:560`、`tcpmgr.cpp:449`、`ChatServer/MysqlDao.cpp:1081`。1018 确认，8 秒无应答标失败。存储按会话、发送人和客户端 ID 去重 | [消息状态](../web/src/messages.ts)等 15 秒，允许用原 ID 手动重试，并合并迟到的确认和历史 |
| A10 | 在线收信和跨节点转发 | `ChatServer/LogicSystem.cpp:681` 先写库。同节点直接推 1019，跨节点经 `ChatServer/ChatServiceImpl.cpp:111` | [跨节点转发](../server/ChatServer/ChatServiceImpl.cpp)和[浏览器收信](../web/src/messages.ts)覆盖已有会话。接收方列表还没有该会话时见 B03 |
| A11 | 历史分页和离线补拉 | `chatdialog.cpp:858`、`ChatServer/LogicSystem.cpp:1012`。1029/1030 按消息 ID 升序取，每页最多 10 条 | [历史解析](../web/src/history.ts)和[分页合并](../web/src/messages.ts)在打开会话时执行，刷新后重新登录可恢复历史。分批显示见 [B29](#长会话分批显示) |
| A12 | 每个会话的未读数 | `badgemgr.cpp:12`、`chatdialog.cpp:393`、`ChatServer/MysqlDao.cpp:789`。初始未读数叠加在线来信 | [列表角标](../web/src/App.tsx)显示未读，超过 99 显示 99+。导航栏总数见 [B30](#会话未读总数) |
| A13 | 自己的已读位置 | `chatdialog.cpp:532`、`ChatServer/MysqlDao.cpp:1043`。1039/1040 更新当前用户在本会话的游标，较旧的值不会覆盖新值 | [当前会话可见、位于底部且同步完成时上报](../web/src/App.tsx)，[存储](../server/ChatServer/MysqlDao.cpp)保持单调。两版都没有逐条通知发送方对方已读 |
| A14 | 心跳和空闲清理 | `chatdialog.cpp:209` 每 10 秒发 1023，`tcpmgr.cpp:583` 处理 1024。`ChatServer/CServer.cpp:85` 定时清理超时会话 | [浏览器](../web/src/channel.ts)每 20 秒发一次，10 秒未获回复关闭连接。[服务端](../server/ChatServer/CServer.cpp)保留定时检查 |
| A15 | 重复登录使旧会话下线 | `ChatServer/LogicSystem.cpp:402`、`ChatServer/ChatServiceImpl.cpp:176`、`mainwindow.cpp:126`。支持同节点和跨节点踢下线 | [收到 1021 后停止重连](../web/src/channel.ts)，[清空会话返回登录](../web/src/App.tsx)。提示见 [B31](#下线提示) |

### 联系人与首次私聊

M6.1 已恢复 B01 至 B04，M6.2 已恢复 B05，M6.3 已恢复 B06，M6.4 已恢复 B08，M6.5 已恢复 B09，M6.6 已恢复 B10，M6.7 已恢复 B11，M6.8 已恢复 B12，M6.9 已恢复 B13，M6.10 已恢复 B14，M6.11 已恢复 B15，M6.12 已恢复 B07。固定样本包括[首次私聊](LEGACY.md#首次私聊样本)、[联系人资料](LEGACY.md#联系人资料样本)、[修改好友备注](LEGACY.md#修改好友备注样本)、[查找用户](LEGACY.md#查找用户样本)、[提交好友申请](LEGACY.md#提交好友申请样本)、[在线通知](LEGACY.md#在线好友申请通知样本)、[新的朋友](LEGACY.md#新的朋友样本)、[通过好友申请](LEGACY.md#通过好友申请样本)、[通过后自动建聊](LEGACY.md#通过后自动建聊样本)、[在线通过通知](LEGACY.md#在线通过通知样本)、[重新申请](LEGACY.md#单方删除后重新申请样本)和[删除联系人](LEGACY.md#删除联系人样本)。另见[浏览器验收](WEB.md#双账号联调)。

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B01 | 打开资料或聊天时刷新好友关系 | `chatdialog.cpp:267`、`chatdialog.cpp:1008` → 1045/1046 → `ChatServer/LogicSystem.cpp:1151`。更新好友资料并保留本地备注 | [客户端](../web/src/gateway.ts)读取登录快照，打开资料或私聊时请求 1045，更新展示名和 ID，保留本方备注 |
| B02 | 从无会话的好友资料页开始私聊 | `chatdialog.cpp:1730` → 1027/1028 → `ChatServer/MysqlDao.cpp:893`。检查双向好友关系，复用或创建私聊 | [资料页](../web/src/App.tsx)支持「发消息」。重复点击共享请求，已有会话直接进入，新会话校验 1028 后加入列表 |
| B03 | 在线接收新会话的第一条消息 | `chatdialog.cpp:402` 检查 1019 的会话 ID，缺失时创建列表项并更新未读 | [消息处理](../web/src/messages.ts)先用 1025 核对成员，再合并首条推送、快照和历史，保留原会话草稿和未读状态 |
| B04 | 好友关系失效后停止发送并解释原因 | `chatpage.cpp:616` 在发送前拦截。`chatdialog.cpp:964` 在被服务端拒绝后更新关系和提示 | [发信和重试](../web/src/messages.ts)在关系失效或查询失败时暂停。收到明确指向当前双方与会话的关系错误会标记失败并提示 |
| B05 | 区分备注与公开名字，显示性别 | `friendinfopage.cpp:80`、`friendinfopage.cpp:252` 用备注作标题，名字和 ID 各占一行。`friendinfopage.cpp:16` 处理性别，`tcpmgr.cpp:831` 保留未返回的字段 | [资料页](WEB.md#联系人资料)按旧版样式显示名字、ID 和性别，刷新时保留本方备注。空备注时 Qt 隐藏标题行，新版按名字、ID、编号回退并保留性别 |
| B06 | 修改好友备注 | `friendinfopage.cpp:95`、`chatdialog.cpp:1574` → 1041/1042 → `ChatServer/MysqlDao.cpp:1167`。只写本方的有效记录，拒绝空备注或超过 255 字节的值 | [修改备注](WEB.md#修改好友备注)核对双向关系，写入本方记录后同步联系人、资料和私聊，重新登录仍保留。重复保存相同值成功，存储错误与关系失效分别提示 |
| B07 | 删除联系人并隐藏本方会话 | `chatdialog.cpp:1622` → 1043/1044 → `ChatServer/MysqlDao.cpp:1192`。确认后只把本方关系置为无效，保留历史 | [删除联系人](WEB.md#删除联系人)默认取消，失败时保留原关系。成功后只清理本方联系人、私聊、草稿及未读，对方保留联系人和原历史 |
| B08 | 查找陌生用户或跳转到好友 | `searchlist.cpp:80`、`ChatServer/LogicSystem.cpp:432`。1007/1008 先查完整 LightChat ID，未命中且全为数字时再查 uid。区分本人、未找到、好友和非好友 | [查找用户](WEB.md#查找用户)保留本地过滤，回车或点击后才发请求。命中有效好友跳转私聊，非好友可提交申请，见 B09 |
| B09 | 填验证消息和己方备注并申请 | `applyfriend.cpp:47` → 1009/1010 → `ChatServer/MysqlDao.cpp:172`。保存验证消息和申请方给对方的备注 | [提交好友申请](WEB.md#提交好友申请)支持预填、取消和重试。重复提交只更新最新待处理记录，不向接收方返回申请人的私人备注。结果反馈见 C01 |
| B10 | 在线收到好友申请 | `ChatServer/LogicSystem.cpp:461`、`ChatServer/ChatServiceImpl.cpp:16`、`tcpmgr.cpp:251`。同节点直接推送，跨节点经 `NotifyAddFriend` 送达 1011 | [在线通知](WEB.md#在线好友申请通知)显示公开名字和验证消息。按申请人更新，跨节点只传双方编号，接收节点读取最新待处理申请。推送失败保留已写入的申请 |
| B11 | 展开「新的朋友」、查看详情和待处理数 | `contactuserlist.cpp:243`、`friendinfopage.cpp:280`、`chatdialog.cpp:578`。按申请人显示登录快照和在线更新，联系人组也可以折叠 | [新的朋友](WEB.md#新的朋友)按申请人合并分页和在线推送。两组独立折叠，侧栏和分组显示待处理人数。双向好友打开联系人资料，其他申请展示来源、验证消息和状态。审批见 B12 |
| B12 | 通过验证并分别保存双方备注 | `authenfriend.cpp:45` → 1013/1014 → `ChatServer/MysqlDao.cpp:250`。读取原申请，更新申请状态，写两条方向相反的好友记录 | [通过好友申请](WEB.md#通过好友申请)只处理最新待处理记录，事务内分别写入双方备注。失败保留输入，成功更新联系人、角标和已有会话的显示名。自动建聊与通过通知见 B13、B14 |
| B13 | 通过后自动建立或恢复私聊 | `ChatServer/MysqlDao.cpp:364` 复用或新建线程，写入非空验证消息和好友确认消息。`chatdialog.cpp:756` 绑定会话并重载历史 | [通过后自动建聊](WEB.md#通过后自动建聊)与审批一起提交。1014 更新通过方的列表和预览，后台补取并合并历史，保留原已读位置。在线申请人见 B14 |
| B14 | 申请人在线收到通过通知 | `ChatServer/LogicSystem.cpp:610`、`ChatServer/ChatServiceImpl.cpp:51` → 1015 → `chatdialog.cpp:1501`。跨节点走 `NotifyAuthFriend` | [在线通过通知](WEB.md#在线通过通知)同步申请人一侧的联系人、会话和反向申请。按原消息编号去重。跨节点只传编号，申请人所在节点读取本方备注和消息。漏收后可重连补取 |
| B15 | 单方删除后重新申请 | `friendinfopage.cpp:274`、`chatdialog.cpp:184` 和 `searchlist.cpp:147`。资料页与查找结果共用 `applyfriend.cpp:31` 的申请框 | 保留联系人一方可从资料页[重新添加](WEB.md#单方删除后重新申请)，删除方可查找后申请。旧备注保留到审批通过，恢复后沿用原私聊、历史和已读位置。删除动作见 B07 |

### 本人资料

M6.13 已恢复 B16，M6.14 已恢复 B17。固定输入和应答见[个人信息样本](LEGACY.md#个人信息样本)和[修改 ID 样本](LEGACY.md#修改-lightchat-id-样本)。

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B16 | 查看和编辑本人的名字、性别 | `chatdialog.cpp:1399`、`userinfopage.cpp:234`、`userinfopage.cpp:308` → 1037/1038 → `ChatServer/LogicSystem.cpp:1187`。名字非空且最多 64 字节，性别取 0、1、2 | [个人信息](WEB.md#个人信息)在齿轮菜单中打开。名字沿用 Qt 的 32 个 UTF-16 码元上限并检查 64 字节限制。保存后刷新两份缓存。本人署名同步，好友重新打开资料时保留原备注 |
| B17 | 修改 LightChat ID | `userinfopage.cpp:257`、`ChatServer/MysqlDao.cpp:592`。输入转小写，8 至 12 位小写字母或数字。检查占用，变更后间隔 365 天，受限时返回下次可改日期 | [编辑 ID](WEB.md#修改-lightchat-id)保留同值保存、占用提示和只读日期，超长输入提示修正。[唯一键](../sql/schema.sql)保证两人同时提交时只有一人成功。变更后清除旧缓存，好友按新 ID 进入原私聊 |

### 邮箱验证码

M6.15 已恢复 B18，详见[固定样本](LEGACY.md#邮箱验证码样本)和[隔离投递检查](BUILD.md#验证码服务)。

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B18 | 获取注册或重置用的邮箱验证码 | `timerbtn.cpp:27`、`GateServer/LogicSystem.cpp:60`。`/get_varifycode` 经 `GateServer/VerifyGrpcClient.h:93` 调用 `VarifyService.GetVarifyCode`，`server.js:9` 经 Redis 和 `email.js:22` 发信 | [注册和忘记密码页](WEB.md#邮箱验证码)共用倒计时。网关调用独立的 [VerifyServer](../server/VerifyServer/VerifyServer.cpp)。邮件投递到本轮隔离接收器，600 秒内重发不续期。注册和重置共用，成功后原码失效 |

### 注册

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B19 | 注册后返回登录 | `registerdialog.cpp:266` → `/user_register` → `GateServer/LogicSystem.cpp:94`、`GateServer/MysqlDao.cpp:77`。校验确认密码和验证码，检查邮箱，分配 uid、随机 LightChat ID 和初始头像 | [注册表单](WEB.md#注册)和[网关事务](BUILD.md#注册与登录)已接入。验证码成功后失效，写库失败保留剩余有效期。五秒后或主动返回登录，新账号可查看初始头像和 ID。见[固定样本](LEGACY.md#注册样本) |

### 忘记密码

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B20 | 忘记密码后重置 | `resetdialog.cpp:247` → `/reset_pwd` → `GateServer/LogicSystem.cpp:168`。字段 `user` 是 LightChat ID，先校验验证码，再核对 ID 与邮箱是否匹配，最后更新口令 | [重置表单](WEB.md#忘记密码)和[网关事务](BUILD.md#重置密码)已接入。身份不符和写库失败可重试，成功后清码并撤销旧票据。返回登录后用新口令进入原账号。见[固定样本](LEGACY.md#忘记密码样本) |

### 更换头像

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B21 | 预览、裁剪并更换头像 | `userinfopage.cpp:339` 预览，`imagecropperdialog.h:36` 圆形选区输出方形 PNG。`fileclient.cpp:170` → `/avatar/upload` → `FileServer/LogicSystem.cpp:395`，再用 1037 保存返回的 `media://avatar/` 地址 | [裁剪窗口](WEB.md#更换头像)可拖动、缩放和取消。[文件服务](BUILD.md#头像上传)核对票据并生成编号，聊天节点核对归属后写库。保存成功后本人立即看到新图，重新登录保留地址。见[固定样本](LEGACY.md#更换头像样本) |
| B22 | 展示本人和好友的真实头像 | `mediacache.cpp:75`、`ChatItemBase.cpp:67`、`fileclient.cpp:206`、`FileServer/LogicSystem.cpp:446`。支持内置资源和 `/media/get` 下载，落盘缓存，缺图时有默认图 | [本人和好友头像](WEB.md#头像展示)在同一会话共用缓存。[下载时](BUILD.md#头像下载)检查登录票据、当前头像和双向好友关系。重新登录可校验浏览器副本，换图、缺图和失败时回退或重试。见[固定样本](LEGACY.md#头像下载样本) |

### 附件预览

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B23 | 选择多个附件、拖入文件、在输入框预览 | `chatpage.cpp:40`、`MessageTextEdit.cpp:80`、`MessageTextEdit.cpp:109`、`MessageTextEdit.cpp:209`。在光标处插入缩略图或文件图标。拖放依赖可解析的文件 URL | [输入区](WEB.md#附件预览)在文字上方按顺序预览，可多选、拖放和逐个移除。每个私聊保留各自的文字和附件。选择后只在本地预览，手动上传见 B24。见[固定样本](LEGACY.md#附件预览样本) |

### 分块上传

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B24 | 分块上传文件 | `fileclient.cpp:31`、`fileclient.cpp:72`、`chatpage.cpp:820`、`FileServer/LogicSystem.cpp:212`、`FileServer/LogicSystem.cpp:260`。POST `/file/upload/init` 取偏移，POST `/file/upload/chunk` 传 Base64 块。单文件 1 字节至 100 MiB，Qt 每块最多发送 16 KiB | [手动上传](WEB.md#分块上传)按服务端确认的字节显示进度，失败可重试。[文件服务](BUILD.md#分块上传)检查票据与归属，重复块不再写入。见[固定样本](LEGACY.md#分块上传样本) |

### 文件消息

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B25 | 发文件和图片附件，在历史里显示文件气泡 | `chatpage.cpp:106`、`chatpage.cpp:686`、`chatpage.cpp:868`。上传完成后通过 1017 发包含 `msg_type=file`、文件 ID、名称和大小的 JSON 字符串。`tcpmgr.cpp:7` 识别确认、推送和历史，`FileBubble.cpp:8` 展示文件 | [文件消息](WEB.md#文件消息)等待上传完成后发送，核对上传记录和成员。两端展示文件名与大小，重试沿用原编号。图片也按文件显示。见[固定样本](LEGACY.md#文件消息样本) |

### 分块下载

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B26 | 下载收到的文件并另存为 | `chatpage.cpp:405`、`fileclient.cpp:122`、`FileServer/LogicSystem.cpp:349`。GET `/file/download/chunk` 按偏移读取，写入 `.part` 后改名 | [接收方下载](WEB.md#分块下载)按消息核对权限，支持另存为、进度、失败重试和再次下载。无保存选择器时交给浏览器处理。见[固定样本](LEGACY.md#分块下载样本) |

### 暂停与继续

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B27 | 在当前任务中暂停与继续 | `chatpage.cpp:425`、`chatpage.cpp:708`。上传重新询问服务端偏移，下载从任务记录的偏移继续。失败后有恢复操作 | [暂停与继续](WEB.md#暂停与继续)保留当前任务。继续上传时取服务端偏移，继续下载时沿用已写入的位置，忽略暂停前的迟到应答。见[固定样本](LEGACY.md#暂停与继续样本)。跨重启边界见 C06 |

### 会话末条预览

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B28 | 登录后不点开会话也能看到末条内容 | `chatdialog.cpp:837`、`chatdialog.cpp:914` 依次加载各会话历史，`userdata.cpp:133` 保留最新消息，`chatuserwid.cpp:58` 取末条正文 | [会话列表](WEB.md#会话末条预览)直接使用 [1026 预览](WEBSOCKET.md#会话末条预览)，显示文字或文件名及时间，草稿优先。未打开的会话不因预览而请求历史或提交已读。见[固定样本](LEGACY.md#会话末条预览样本) |

### 长会话分批显示

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B29 | 向上滚动分批显示更早消息 | `chatpage.cpp:25`、`chatpage.cpp:300`、`chatpage.cpp:322`、`chatpage.cpp:336`、`ChatView.cpp:57`。首屏和每批各 20 条。待确认消息另行显示，前插时按滚动范围变化补偿位置 | [长会话](WEB.md#长会话分批显示)按消息编号分批显示，前插时按原气泡的位置补偿。上滚阅读时保留新消息的未读数，回到底部后再同步。见[固定样本](LEGACY.md#长会话分批显示样本) |

### 会话未读总数

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B30 | 在会话导航图标查看未读总数 | `badgemgr.cpp:54`、`chatdialog.cpp:148`、`statewidget.cpp:175`、`badgewidget.cpp:8`。汇总私聊未读，为零时隐藏，超过 99 显示 99+ | [会话图标](WEB.md#会话未读总数)使用全部会话的未读数，搜索和切换到联系人时仍然显示。等待已读确认期间保留未读，好友申请另计。见[固定样本](LEGACY.md#会话未读总数样本) |

### 下线提示

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B31 | 区分异地登录和普通断线提示 | `tcpmgr.cpp:89`、`tcpmgr.cpp:550`、`mainwindow.cpp:126`、`mainwindow.cpp:132`。分别提示账号已在别处登录或连接断开 | [登录页](WEB.md#下线提示)在收到匹配本人的 1021 时提示异地登录。普通断线先重连，失败后提示连接断开。主动退出不显示错误。见[固定样本](LEGACY.md#下线提示样本) |

### 会话体验与桌面端

| 编号 | 操作 | 旧版依据 | 新版表现 |
| --- | --- | --- | --- |
| B32 | 启动独立桌面客户端 | `llfcchat.pro:12`、`main.cpp:38`。Qt Widgets 桌面程序，可切换登录、注册、重置和聊天窗口 | [桌面便携包](DESKTOP.md)内置前端。按[固定样本](LEGACY.md#桌面客户端样本)核对启动、切换页面、双节点互发、退出和重开历史。旧工程有构建目标，未确认有安装包 |

## B　旧版已实现，新版尚未恢复

此组已清空。原编号 B01 至 B32 保留在 A 组，便于回查。

## C　旧版仅部分实现

| 编号 | 功能 | 旧版做到哪里 | 新版处理建议 |
| --- | --- | --- | --- |
| C01 | 好友申请结果反馈 | `applyfriend.cpp:81` 发出即关闭，`tcpmgr.cpp:358` 仅记录 1010 成败，未回传给申请表单 | 新版已随 B09 补齐。等待 1010 后显示结果，失败保留输入，可重试 |
| C02 | 登录时恢复全部好友申请 | `ChatServer/LogicSystem.cpp:919` 固定取起点 0、上限 10。`ChatServer/MysqlDao.cpp:708` 按申请人取最新记录，再按记录 ID 升序截取。未见后续分页请求 | 新版已随 B11 补齐。[分页](WEBSOCKET.md#好友申请分页)用新增的 1047/1048 从登录页末尾继续读取。已验证十一名申请人、更新交错、刷新和换号 |
| C03 | 独立的搜索成功页和申请列表页 | `findsuccessdlg.cpp:47` 和 `applyfriendpage.cpp:83` 有实现。当前 `searchlist.cpp:130` 直接打开申请框或跳转私聊，`contactuserlist.cpp:298` 从分组进入详情。未找到独立申请列表页切换信号的发射处 | 以能到达的 B08、B11 流程验收，避免重复建设页面 |
| C04 | 通过聊天 TCP 传文件 | `ChatServer/LogicSystem.cpp:279` 注册 1031 至 1036 对应的三个请求处理函数，Qt 的 `global.h:57` 声明编号。实际文件任务连接 `FileClient` 的 HTTP 信号，`TcpMgr` 未接这三类应答 | 新版只保留编号。B24 至 B26 沿用实际使用的 HTTP 流程 |
| C05 | 聊天记录内直接看图 | `MessageTextEdit.cpp:109` 能预览图片，`PictureBubble.cpp:8` 有图片气泡类。`chatpage.cpp:401` 和 `chatpage.cpp:686` 实际使用 `FileBubble`，未找到创建 `PictureBubble` 的调用 | 恢复图片作为附件发送。独立图片消息和大图查看需另定范围 |
| C06 | 重启后续传 | 文件服务保留分块偏移，但 `chatpage.cpp:700` 新发送生成新 ID，`chatpage.cpp:472` 新下载会清理既有临时文件，未找到重启后还原任务的路径 | 按 B27 验收当前任务内的恢复，不承诺跨重启 |

## D　旧版仅有界面占位

逐项检查了 Qt 控件、显式信号连接、`on_控件名_信号名` 槽、表单内连接及服务分发。以下结论仅针对所列按钮。

| 编号 | 按钮 | 旧版依据 | 新版情况 |
| --- | --- | --- | --- |
| D01 | 语音聊天 | `friendinfopage.ui:454`、`friendinfopage.cpp:39` 只设外观，未发现呼叫信令、采集或传输 | 入口禁用 |
| D02 | 视频聊天 | `friendinfopage.ui:504`、`friendinfopage.cpp:38` 同样未接通话处理 | 入口禁用 |
| D03 | 笑脸面板 | `chatpage.cpp:36` 只设置 `emo_lb` 的外观。相邻的文件按钮另有点击处理 | 新版已提供[表情选择器](../web/src/Tools.tsx)，选中后写入普通文本草稿 |
| D04 | 搜索栏加号 | `chatdialog.cpp:40` 只设置 `add_btn` 状态。旧版可从搜索结果和关系失效后的资料页添加好友 | 加号禁用。B08 和 B09 已从搜索框接通，在线通知与审批已恢复，重新添加见 B15 |

## 容易混淆的边界

- **断线重连。** 旧版 `tcpmgr.cpp:89` 发出断线信号，`mainwindow.cpp:132` 清空状态并要求重新登录。`ResetForReconnect` 用于重置连接状态，未发现自动退避。新版[重连](../web/src/gateway.ts)按 1、2、4、8、16 秒尝试原节点。手动重试文本、分会话草稿、退出登录、离线演示和窄屏返回也保留。
- **已读。** 旧服务在 `ChatServer/LogicSystem.cpp:720` 写入消息时就设 `status=2`。`ChatItemBase.cpp:92` 虽使用 `READED` 图标，1039 只更新阅读者的游标。发送方没有收到对端已读事件。
- **群聊与好友拒绝。** 旧版 `sql/private_chat_only_migration.sql` 清理群聊表，`GetUserThreads` 只查私聊。未找到群聊收发、拒绝申请或撤回申请的完整路径。关闭申请或验证弹窗只取消本次操作。`RplyAddFriend`、`SendChatMsg` 有协议声明，未找到对应的服务实现。
- **账号兼容。** `global.cpp:10` 定义的 `xorString` 在旧版登录、注册、重置前均有调用。新版 [gateway.ts](../web/src/gateway.ts) 原样提交口令，[网关](../server/GateServer/Registration.cpp)在注册和重置时使用 yescrypt，预置合成账号在重置前直接比较。未验证旧 Qt 账号兼容性。旧版 `GateServer/MysqlDao.cpp:125` 的注册 INSERT 缺少新版 `user.desc` 必填列，新版写入空串。响应和日志不包含口令和验证码。
- **验证码和重复申请。** `server.js:23` 新建验证码时设置 600 秒有效期，已有值会复用，邮件却提示 3 分钟。未发现旧网关在注册或重置成功后主动删除验证码。`ChatServer/MysqlDao.cpp:187` 使用 `ON DUPLICATE KEY UPDATE`，新版 [friend_apply](../sql/schema.sql) 的申请人和接收人组合没有唯一约束。新版按用户编号顺序锁定双方后查询同方向最新记录，待处理时覆盖消息和备注，已处理时另建一条。旧记录保留。新版邮件提示和 Redis 统一为首次投递成功后 600 秒。注册成功、重置成功或连续五次输错后验证码失效。

## 协议覆盖核对

| 范围 | 旧版 | 新版 |
| --- | --- | --- |
| GateServer HTTP | `/user_login`、`/get_varifycode`、`/user_register`、`/reset_pwd`。另有开发用的 `/get_test`、`/test_procedure` | [业务路由](../server/GateServer/LogicSystem.cpp)已接 `/user_login`、`/get_varifycode`、`/user_register` 和 `/reset_pwd`，另有 WebSocket 升级。测试路由不列入恢复目标 |
| FileServer HTTP | B21 至 B26 使用 5 个文件和头像接口，另有 `/health` | [FileServer](../server/FileServer/FileServer.cpp) 已接 `/avatar/upload`、限头像的 `/media/get`、`/file/upload/init`、`/file/upload/chunk` 和 `/file/download/chunk` |
| ChatServer TCP | `ChatServer/LogicSystem.cpp:238` 注册 17 种请求，其中 14 种能在 Qt 找到发送调用，另 3 种见 C04 | [聊天分发](../server/ChatServer/LogicSystem.cpp)与 [WebSocket 请求白名单](../server/GateServer/WebProtocol.cpp)均有 15 种。React 已接入 1005、1007、1009、1013、1017、1023、1025、1027、1029、1037、1039、1041、1043、1045 和新版扩展 1047 |
| 主动推送 | 1011 申请、1015 通过、1019 文本和文件、1021 下线 | [网关](../server/GateServer/WebProtocol.cpp)和[客户端](../web/src/channel.ts)已接 1011、1015、1019 和 1021 |
| gRPC | 节点分配、验证码、跨节点申请、通过、文本和踢下线。`StatusService.Login` 有实现，聊天登录主路径直接查 Redis | 已接 `GetVarifyCode`、`GetChatServer`、`NotifyAddFriend`、`NotifyAuthFriend`、`NotifyTextChatMsg`、`NotifyKickUser`，保留 `StatusService.Login`。其余定义见 [message.proto](../proto/message.proto)，服务能力需核对实际注册与调用 |

## 建议恢复顺序

下表按旧版功能的依赖关系分组。步骤号对应[浏览器检查](../scripts/browser_checks.py)中的 `BROWSER_STEPS` 和[桌面检查](../scripts/desktop_checks.py)中的 `DESKTOP_STEPS`，从 1 起算。[全量回归](../README.md#从干净目录验收)按存储、服务和连接方式分组，两张表的组号没有对应关系。

浏览器步骤 1 至 2 检查启动与登录，15 至 25 复验 V1 的收发、重试、历史、已读和重连，114 检查页面异常。这些共同检查在三轮浏览器验收中都会执行。

| 顺序 | 对应缺口 | 界面检查步骤 | 验收场景 |
| --- | --- | --- | --- |
| 1 | B01、B02、B03、B04 | 浏览器 31 至 34 | 已通过双节点验收。两个互为好友、没有私聊的合成账号分别登录不同节点。从资料页发起私聊，重复点击或重新进入仍是同一线程。对端不刷新即可看到第一条消息，未读只增加一次。关系无效时不创建、不发送 |
| 2 | B05、B06、B08 | 浏览器 3 至 4、7 至 11、13 至 14、30 | 已核对备注与公开名字不同、空备注、未知性别和资料刷新。已验证重新登录后只有修改者看到新备注。已验证查找本人、好友、陌生人和不存在的用户，覆盖数字 ID 优先、编号回退、迟到应答和窄屏跳转 |
| 3 | B09 至 B15、B07 | 浏览器 5 至 6、12、35 至 60 | 已验证提交、取消、重复申请、失败重试、在线通知、离线补取、十一名申请人的分页和角标，以及通过后的双向备注、角标变化和失败回滚。已核对建聊、两种成员顺序下的会话复用、初始消息、历史和未读。已验证同节点和跨节点通过通知、投递失败后重连补取。单方删除后从查找结果或资料页重新申请，验证通过后复用原私聊并继续收发。确认删除后本方联系人、会话和未读角标消失，对方仍可查看历史 |
| 4 | B16、B17 | 浏览器 61 至 70 | 已核对本人名字、性别、ID 冲突、365 天边界和缓存更新。好友刷新后看到新资料，原备注与私聊不变 |
| 5 | B18 至 B20 | 浏览器 71 至 80 | 已验证隔离收件、重发、过期、拒收、限频、注册重试、重复邮箱、新账号登录、重置身份不匹配、写入失败重试、旧票据失效和新旧口令登录。未向真实地址发信 |
| 6 | B21 至 B27 | 浏览器 81 至 103 | 已验证头像上传、下载、缓存与更新，以及附件预览、上传、大小边界、失败重试、归属、落盘内容、文件消息、历史、下载权限、下载内容及当前任务内的暂停与继续 |
| 7 | B28 至 B31 | 浏览器 26 至 29、104 至 113 | 已验证多会话预览、推送与重连、长会话上滚定位、已读时机和会话未读总数。同节点及跨节点重复登录、普通断线恢复、重试耗尽和主动退出均已核对提示 |
| 8 | B32 | 桌面 1 至 8 | Windows 与 Linux x64 已打包。Linux 从解压目录启动，使用两个节点互发两条消息，重开并重新登录后顺序一致。已核对退出。联调显式关闭沙箱，发行包保留默认设置 |

C 类只复现已经可用的部分，D 类不单独安排开发。完成一项后更新对应条目和验收证据，保留其余缺口。
