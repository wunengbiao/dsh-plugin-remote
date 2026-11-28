# 架构说明

## 一个包，两半

| 位置 | 角色 | 入口 |
|---|---|---|
| 本地 DSH 宿主进程 | SSH/SFTP、机器注册表、映射目录、`rw_*` 工具、本地 HTTP API | `lib/main.js` |
| 本地浏览器 | 设置页「远程工作区」、DSH 目录选择流程、会话行标记 | `lib/client.js` |

没有远端半：远端不运行 DSH，也不安装插件。每次访问都是宿主进程主动连出的 SSH/SFTP。

## 会话模型

远程工作区是一个**本地空目录 + 元数据**：

```
$DSH_HOME/remote-workspaces/<host>-<port>/<basename>/
  .dsh-remote-meta.json  { host, port, username, hostId, remotePath, title, createdAt }
```

DSH 只把它当作普通工作区登记，因此侧栏、会话分组、新建会话全部走原生逻辑。会话的 cwd
落在映射目录下时：

- `bindingFor(exec)` 用 `resolveMirror(cwd)` 找到最深的一层映射，连接该主机（连接池按 host id 复用）；
- `rw_*` 工具把相对路径拼到 `remotePath`，再用 SFTP/exec 操作远端；
- 系统提示注入「本地是空映射」，避免模型用 `read`/`bash` 误操作本地。

映射目录中没有文件缓存，因此不需要同步、冲突合并或 ignore 规则。

## 目录选择流程

DSH 的 workspace picker 把目录选择做成三个可替换的 single slot：

- `sidebar.workspaces.directoryFlow`（侧栏「添加工作区」）
- `conversation.hero.workspace.directoryFlow`（空白页工作区选择器）
- `workspace.picker.directoryFlow`（`workspace.picker` 组件）

插件用同一个 `DirectoryPicker` 占据三处（`priority: -100`）：

1. **本机**标签：优先调用 `ctx.uiWorkspace.pickDirectory()`（宿主原生选择器）；宿主只提供
   browse 能力时，退到内置浏览（`listDirectory`/`createDirectory`）；再不行则允许直接输入路径。
2. **远程**标签：`GET /browse?hostId=&path=` 列出远端目录（SFTP `readdir`，symlink 用 `stat`
   跟随目标判断是否目录），支持最近目录、路径补全和内置浏览。
3. 确认后 `POST /workspace` 创建/复用映射，再 `onPicked(localMirror, remotePath)` 交给宿主；
   宿主随后调用 `workspace.create` 并打开会话。

本机标签回退到系统原生选择器时，`listDirectory` 会在宿主侧报 `directory-picker/unavailable`；
界面把它翻译成「请用系统选择器或直接输入路径」，而不是原始英文错误。

## 远程 `@` 补全

`ctx.fileReferences` 是单所有者服务，自带 provider 只索引会话的**本地** cwd；远程会话的 cwd 是空映射，
所以 `@` 原本什么都列不出来。`installFileReferenceOverlay()` 包装 `fileReferences.list`：

- `resolve(agent)` 用 `resolveMirror(header.cwd)` 找到映射；本地会话返回 null，原实现原样生效；
- 远程会话由 `createRemoteFileReference()` 经 SFTP 列举，候选是 workspace 相对路径；
- 遍历有四个预算（条目数、目录数、4s 墙钟、10s 索引缓存），并跳过 `.git`/`node_modules` 等；
- 列举失败打开 30s 熔断，回退原 provider，避免每次击键都等 SSH 超时；
- `resolveMirror` 对 cwd 和映射目录都做 realpath（含不存在路径的最近存在祖先），
  因为 DSH 登记工作区时会把 `/tmp`、symlink HOME 解析成真实路径。

## 会话视图：文件与端口

`conversation.view` 是会话页顶部的标签槽（对话 / 轨迹 / 统计都在这里）。插件注册两个条目：

| id | 标签 | 作用 |
|---|---|---|
| `dsh-plugin-remote-files` | 文件 | 远端目录浏览 + 文本/图片预览 + 文本编辑 |
| `dsh-plugin-remote-ports` | 端口 | SSH 本地端口转发（VS Code Ports 风格） |

两个视图都不显示会话输入框：激活时用 CSS 隐藏 `[data-composer-seat]`（切回对话自动恢复），
文件页不提供过滤输入框，端口页不提供手动添加入口——端口只从「检测端口」的结果一键转发。
文件页的文本打开即进入编辑器（行号 + 语法高亮 + 透明 textarea 原生输入），超过预览上限的文件保持只读，
避免用截断内容覆盖远端。

两个视图都是**会话级**，通过标准会话属性拿到 `sessionId`，再用 `useSessions` 选中该会话的 `cwd`，
最后用 `mirrorForCwd` 找到映射。匹配同时接受 `dir` 和 `realDir`：DSH 登记工作区时会 realpath，
会话 cwd 可能是 `/private/tmp/...`，而映射却建在 `/tmp/...`。

- **文件**：`/fs/list` 与 `/fs/read` 由浏览器按映射目录（`dir`）请求，宿主侧用 `resolveMirror`
  解析出主机与远端根，再走 SFTP。相对路径以工作区根为基准，绝对路径直接读；图片用 `/fs/raw`
  作为 `<img src>`，所以 4 MB 截图不会变成 JSON。保存走 `POST /fs/write`，写入完整 UTF-8 文本。
- **端口**：一个定义 = 一个 `127.0.0.1` 监听 + 每条连接经 `forwardOutChannel` 走主机连接。
  本地端口留空时先尝试与远端端口同号（8080 → localhost:8080），被占用再退到内核分配的端口。
  定义持久化，监听不持久化：DSH 重启后行还在但显示「已停止」，由用户点启动。

## 终端：remote ssh 启动器

DSH 原生终端只能从「已验证的 shell 列表」启动本地进程，插件不能直接传入任意命令。终端因此复用
host 侧的 `terminalController` 扩展点：

- 启动时在 `$DSH_HOME/dsh-plugin-remote/terminal/remote ssh` 生成一个 POSIX 启动器，
  把它加入 `config.shellCandidates`；如果 `config.shell` 为空，同时占为默认 shell。
- 启动器只负责找到 Node（`ELECTRON_RUN_AS_NODE=1` 复用桌面进程，或 `DSH_REMOTE_TERMINAL_NODE`），
  然后执行 `remote-terminal-child.cjs`。
- 子进程从 cwd 向上找 `.dsh-remote-meta.json`。找到映射时，用 `ssh -tt` 连接 marker 里的
  host/port/username，并执行 `cd <remotePath>` 后再进入登录 shell；cwd 在子目录时拼到 remotePath 后。
  找不到 marker 时 `exec` 本地 `$SHELL -l`，所以本地会话仍然可用。
- 浏览器侧在远程会话出现时调用 `webTerminals.launchShells`，若列表中有 `remote ssh` 就
  `selectShell`，覆盖用户之前记住的本地 shell；15s 内不重复探测。
- 终端尺寸、按键、滚动和颜色全部由 DSH 原生终端处理，插件没有自己的 PTY 或终端 UI。

## HTTP API（本地，全部在 `/dsh-plugin-remote/` 下）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST | `/hosts` | 列表 / `{action:add|update|delete}` |
| POST | `/test` | 拨号 + 读取 home，返回延迟 |
| GET | `/browse` | `hostId` + `path` 的远端目录列表（含 home、parent、recent） |
| GET | `/workspaces` | 映射列表（含 hostId、注册状态、workspaceId） |
| POST | `/workspace` | 创建映射；`{action:'delete', dir}` 删除映射与登记 |
| GET | `/ssh-config` | `~/.ssh/config` 的别名与已导入集合 |
| GET | `/fs/list` | `dir` + `path` 的远端目录列表（类型、大小、时间、符号链接解析） |
| GET | `/fs/read` | 单个文件预览：文本头部、图片描述或二进制标记 |
| GET | `/fs/raw` | 图片字节流（`content-type` 由扩展名决定） |
| POST | `/fs/write` | 保存编辑器里的完整文本（`{dir, path, content}`） |
| GET | `/forwards` | 端口转发列表（可按 `hostId` 过滤，含运行状态与连接数） |
| POST | `/forwards` | `{action:add|start|stop|restart|delete}`；返回变更行与整张列表 |
| GET | `/forwards/detect` | 远端正在监听的端口（`ss` / `netstat` / `lsof`） |
| GET | `/info` | 角色、版本、超时配置、DSH_HOME |

所有路由经过 `registerHttpTransports()` 的浏览器围栏；Web 与 Desktop（Connection Fetch）共用同一套 handler。
读失败不产生错误页：`/browse` 用 `code`（missing/permission/timeout/auth）返回可本地化的失败。

## 模块

```
lib/
  main.js            配置、连接池、bindingFor、工作区创建/删除、路由与工具装配
  hosts.js           机器注册表（0600，publicView 脱敏）
  sshconfig.js       ~/.ssh/config 解析与别名解析
  pool.js            原生 ssh2 / OpenSSH 两条后端的连接池
  openssh.js         OpenSSH 后端
  sftp-surface.js    promisify + 超时/死通道保护的 SFTP 面
  browse.js          远端目录浏览（home、realpath、symlink、排序、截断）
  file-reference.js  远程会话的 @ 补全：有界遍历 + 排名 + 失败熔断 + fileReferences 覆盖
  recent.js          每台机器的最近远端目录（0600，原子替换）
  mirror.js          映射目录与 `.dsh-remote-meta.json`（hostId + 防跨主机抢占）
  remote-tools.js    rw_* 六个工具
  remote-fs.js       文件视图的数据面：路径归一、目录列举、文本/图片/二进制预览、文本写回
  forwards.js        SSH 本地端口转发：定义持久化、监听生命周期、远端端口探测
  routes.js          本地 HTTP API（含 /fs/* 与 /forwards*）
  terminal-shell.js  生成并注册 remote ssh 启动器，接入原生终端 shell 列表
  remote-terminal-child.cjs  启动器子进程：解析映射并 exec ssh（或本地 shell）
  http-transport.js  Web/Desktop 双通道路由注册
  dirs.js            DSH_HOME 派生路径
  shell.js           POSIX 引号（rw_exec 用）
  errors.js          SSH/SFTP 错误 → 可执行提示
  hostkey.js         主机指纹 TOFU
  paths.js           SFTP 路径归一
  client.js          设置页 + 目录选择 + 会话标记 + 文件/端口两个会话视图 + 远程终端 shell 偏好（单文件 classic script）
```

## 关键不变量

- **不越界**：`removeMirror` 只接受 `$DSH_HOME/remote-workspaces` 之下、带元数据的目录。
- **同一远端路径只有一个映射**：同一 hostId 重入返回原目录；不同 hostId 遇到同名目录时加 hostId 后缀，
  不会覆盖另一台机器的元数据。
- **注册状态按 realpath 比对**：DSH registry 会 `realpath` 工作区路径，symlink 化的 HOME 或 `/tmp`
  下创建的映射必须用 realpath 比对，否则会出现「已登记却显示未登记」。
- **连接池随机器配置失效**：池的 key 含 host id，stamp 含 updatedAt/host/port/user/backend/key/agent；
  编辑凭据后下一次访问自动重建。
- **工具只对映射会话生效**：本地会话调用 `rw_*` 得到明确错误，不猜测当前机器。
- **终端由 cwd 决定**：启动器只在 cwd 能向上找到 `.dsh-remote-meta.json` 时 `exec ssh`，
  否则回退本地登录 shell；因此同一默认 shell 对本地与远程会话都安全。默认槽只在用户没有自定义
  `terminalController.config.shell` 时占用。
- **文件编辑有上限**：`/fs/write` 只写完整文本，最大 1 MB；预览被截断（>256 KB 或 >2000 行）的文件
  不提供编辑按钮，避免把半截内容覆盖回远端。没有新建/删除/重命名路由。
- **转发只绑 loopback**：本地监听固定 `127.0.0.1`，不提供反向转发，也不会让远端开新监听；
  同一 hostId + 远端主机 + 远端端口只保留一个定义。
- **转发监听不自动恢复**：`forwards.json` 只存定义；进程重启后所有行都是「已停止」，
  由用户显式启动，避免留下没人记得的隧道。
