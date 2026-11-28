# dsh-plugin-remote — 实施计划（决策版）

> 目标：在 dsh-remote 的工程基础上，做一个**没有镜像、没有 IDE**的远程主机插件：
> 远端跑真实 DSH，本地是唯一客户端；会话在本地列出，远端文件由远端 DSH 直接操作。
>
> 基座：dsh-remote 1.5.0（本仓库）· 目标宿主：DSH Web 0.2.2-rc.5 · 计划日期：2026-11-28

---

## 0. 已确认的六个决策（访谈结论）

| # | 决策点 | 结论 |
|---|---|---|
| 1 | 会话呈现 | **本地会话索引 + 远端界面标签页**：插件在本地列出各主机会话（读远端控制 API），点开在本地标签页嵌入该主机真实 DSH 界面 |
| 2 | 远端运行时 | **完整 `dsh --profile <name>`（web profile）**，只监听 `127.0.0.1`，`--port 0` + 一次性 token，经 SSH 隧道搬回本地 |
| 3 | 运行时安装 | **本地打包推送**：本地按目标平台构建 profile 树 → SFTP 推送 → 原子解包到 `~/.dsh/profiles/<name>`；远端不跑包管理器、不联网 |
| 4 | 插件同步 | **本插件 + 本地当前 profile 启用的插件集**，随运行时 bundle 一起推送 |
| 5 | DSH 目录 | 远端 `DSH_HOME` 保持默认 `~/.dsh`；本插件自有状态放 `~/.dsh/dsh-plugin-remote/` |
| 6 | 端口映射 | **手动定义 + 探测远端 LISTEN 端口一键添加** |
| 7 | 代码落地 | 新建 `~/Coding/research/dsh-plugin-remote`，从本仓库 fork 后精简 |

---

## 1. 目标与非目标

### 1.1 目标（验收口径）
1. 不提供 IDE 三栏布局、本地文件树、编辑器、搜索、Git 面板。
2. 不建立、不维护远端镜像；远端会话的 cwd 是**远端原生路径**，由远端 DSH 直接读写远端文件。
3. 远端未安装 DSH 时，本地一键完成"探测 → 构建 → 推送 → 启动"，无需在远端敲任何命令。
4. 远端启动的服务端口可探测、可一键 `-L` 映射到本地 loopback。
5. 本地当前 profile 启用的插件集同步到远端 profile。
6. 全程不写 `PATH`、不改 `~/.zshrc`/`~/.bashrc`、不用全局 npm prefix；一律绝对路径调用。
7. 远端不开任何入站端口（除 SSH）；所有流量由本地主动连出。

### 1.2 非目标（v1 明确不做）
- 原生渲染远端会话（选项 B）：聊天/工具卡用本地组件画。**需要跨主机桥接 gateway，列入 v2 评估。**
- 本地会话 + 远端执行（选项 C）。
- Windows 远端（v1 Linux/macOS；Windows 进 v1.1，需 Git Bash/tar 替代方案）。
- TUI（dsh-tui）适配：dsh-remote 的 `lib/tui/` 整体删除，进 v2。
- 本地 Agent 直接调用远端工具（`rw_*` 类工具）：v1 不注册任何模型工具。
- 远端语言服务 / 调试器 / 扩展宿主。

---

## 2. 架构

### 2.1 三层与两半

```
┌──────────────────────────── 本地（浏览器 + DSH 宿主进程）────────────────────────────┐
│  client half (lib/client.js)                                                        │
│    · 右侧栏「远程主机」标签：主机 → 会话列表（title/cwd/状态）                        │
│    · 文档标签页：<iframe> 远端 DSH 界面                                             │
│    · 设置 → 远程主机：主机 CRUD / 运行时卡片 / 端口面板 / 日志                        │
│                                                                                     │
│  host half (lib/main.js + services)                                                 │
│    · HostsRegistry      · RuntimeProvisioner   · RuntimeProcess                     │
│    · SshPool            · InternalForward      · SessionIndexProxy                  │
│    · PortsProxy         · LocalRoutes          · Audit                              │
└───────────────┬─────────────────────────────────────────────────────────────────────┘
                │ SSH（本地主动连出）
                ▼
┌──────────────────────────── 远端主机 ────────────────────────────────────────────────┐
│  ~/.dsh/profiles/dsh-remote/            ← 推送的 profile 树（dsh + 插件）           │
│  ~/.dsh/runtimes/node/<ver>/            ← 可选：随包推送的 node（不进 PATH）        │
│  ~/.dsh/dsh-plugin-remote/{secret,install.json,logs/}                               │
│                                                                                     │
│  dsh --profile dsh-remote --port 0 --no-open  (127.0.0.1 only)                      │
│    └ remote half（同一个 npm 包，装进远端 profile）                                  │
│         · /dsh-plugin-remote/rc/ping | sessions | ports | health                    │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

**关键点**：远端半不是可选项。本地要拿到"会话索引 / 端口列表 / 运行时状态"，必须有一个跑在远端 DSH 进程里的插件。它同时满足需求 4（同步本地插件到远程）。

### 2.2 数据流

```mermaid
sequenceDiagram
  participant U as 用户
  participant LC as 本地 client half
  participant LH as 本地 host half
  participant SSH as SSH 池
  participant RH as 远端 dsh web
  participant RP as 远端 remote half

  U->>LC: 添加主机 / 点「连接」
  LC->>LH: POST /hosts/:id/connect
  LH->>SSH: 拨号 + 主机指纹 + 凭据
  LH->>SSH: 探测 platform / node / profile 是否存在
  alt 运行时缺失或版本不符
    LH->>LH: 构建 bundle（按目标平台）+ 推送 + 原子解包
  end
  LH->>SSH: setsid 启动 dsh --port 0 --no-open
  RH-->>LH: stdout "dsh web: http://127.0.0.1:<port>/?token=..."
  LH->>SSH: 建立内部 -L 转发 127.0.0.1:<localPort> → 127.0.0.1:<port>
  LH->>RP: GET /rc/sessions（带 X-DSR-Secret，走隧道）
  RP-->>LH: 会话行
  LH-->>LC: 合并后的会话索引
  U->>LC: 点会话
  LC->>LC: 打开文档标签页，iframe → tunnelOrigin?token=…
```

### 2.3 角色判定（同一个包，两种角色）
远端半注册 `webserver/index-inject` 一行：`{ key: 'dsh-plugin-remote', data: { role: 'remote', host: <label> } }`。
client half 启动时读得到该行 → role=remote → 只做深链处理；读不到 → role=local → 渲染主机管理 UI。

---

## 3. 仓库与模块

### 3.1 创建
```
~/Coding/research/dsh-plugin-remote/          # 新仓库，从本仓库 git 化拷贝
  package.json            name: dsh-plugin-remote
  cordis.patch.yml
  lib/                    # 扁平 JS，无构建（沿用 dsh-remote 的风格）
  test/                   # node --test
  docs/
```

### 3.2 保留（直接复用，最多改 import）
| 模块 | 用途 |
|---|---|
| `lib/pool.js` `lib/openssh.js` `lib/sftp-surface.js` | SSH/SFTP 池、两条后端 |
| `lib/sshconfig.js` `lib/hostkey.js` `lib/credential.js` | `~/.ssh/config`、TOFU、钥匙串 |
| `lib/detect-platform.js` `lib/errors.js` `lib/paths.js`（裁到 shq/normalize） | 平台探测、错误文案、shell 引号 |
| `lib/forwards.js` | 端口转发；新增"内部转发"（不持久化、不给 UI） |
| `lib/tasks.js` | 长任务（构建/推送/安装） |
| `lib/audit.js` `lib/routes-audit.js`（简化） | 本地动作审计 |
| `lib/http-transport.js` | Web/Desktop 双通道路由注册 |
| `lib/update.js` `lib/auto-update.js` `lib/self-heal.js` `lib/boot.js` `lib/index.js` | 插件自更新与启动自愈 |
| `lib/web-attach.js` | **改造为 `lib/runtime-process.js`**：启动/解析 token/日志/PID 组清理的成熟逻辑（含 node-pty 失败识别） |
| `lib/client.js` 的 i18n、api 封装、设置骨架、tabs 注册脚手架 | 前端基座 |

### 3.3 删除（连同测试）
`mirror-paths.js` `sync.js` `sync-status.js` `remote-fs.js` `search.js` `workspace-search.js`
`remote-git.js` `workspace-files-remote.js` `remote-skills.js` `instructions.js` `instructions-dynamic.js`
`file-reference.js` `file-changes.js` `local-copy.js` `local-workspace.js` `workspace-cleanup.js`
`remote-write.js` `remote-sandbox.js` `exec-job.js`（改由 runtime 用不到）`terminal.js` `remote-shell*`
`routes-fs.js` `routes-term.js` `routes-workspace.js`（重写）`routes-machines.js`（重写）
`lib/tui/**` `lib/deck-bridge.js` `routes-web-attach.js`（并入 runtime）`open-folder.js`（保留给"打开日志目录"可选）
以及 client 里 IDE 布局、文件树/编辑/搜索/Git/终端全部组件。

> 删除后必须通过两道闸：`grep -r "mirror\|IDE\|workspaceFiles" lib/` 无残留；`npm test` 全绿。

### 3.4 新增
| 文件 | 职责 |
|---|---|
| `lib/hosts.js` + `lib/routes-hosts.js` | 主机注册表 CRUD、连接/断开、探测结果 |
| `lib/runtime-bundle.js` | 本地构建目标平台 bundle（缓存、manifest、sha256） |
| `lib/runtime-install.js` | 推送、原子解包、校验、回滚、卸载 |
| `lib/runtime-process.js` | 远端进程生命周期（启动/解析 token/停止/PID 组校验） |
| `lib/tunnel.js` | 运行时的内部本地转发（复用 forwards 的 net+forwardOut） |
| `lib/session-index.js` + `lib/routes-index.js` | 远端 /rc/sessions 的本地代理、合并、缓存、轮询 |
| `lib/ports.js` + `lib/routes-ports.js` | 远端 LISTEN 探测解析 + 一键转发 |
| `lib/remote-control.js` | **远端半**：rc 路由 + secret + index-inject + 深链参数处理 |
| `lib/routes-local.js` | `/dsh-plugin-remote/*` 本地路由总装 |
| `lib/client/*`（或沿用单文件） | 右侧栏标签、iframe 文档标签、设置页、端口面板、深链客户端 |

---

## 4. 落盘布局与契约

### 4.1 本地
```
$DSH_HOME/dsh-plugin-remote/
  hosts.json            # 主机注册表（凭据只存引用，密码走 OS keychain）
  build/<dshVer>-<os>-<arch>/     # 构建暂存（构建完只留 bundle.tar.gz + MANIFEST.json）
  cache/<dshVer>-<os>-<arch>/bundle.tar.gz
  logs/<hostId>-<ts>.log          # 连接/安装/启动日志
  audit.log
```

### 4.2 远端
```
~/.dsh/                                   # DSH_HOME（默认，不覆盖）
  profiles/dsh-remote/                    # 推送的 profile（目录名可配置）
    package.json  cordis.patch.yml  pnpm-workspace.yaml  node_modules/
  runtimes/node/<ver>/                    # 仅在 bundleNode 生效时存在
  dsh-plugin-remote/
    secret                                # 0600，32B hex，安装/每次重建时轮换
    install.json                          # 见下
    instance.json                         # 0600，{pid, port, token, bootId, startedAt}
    logs/web-<ts>.log
```

`install.json`：
```json
{ "schema": 1, "pluginVersion": "0.1.0", "dshVersion": "0.2.2-rc.5",
  "nodeVersion": "24.9.0", "nodeSource": "bundled|remote", "profileName": "dsh-remote",
  "platform": "linux-x64", "bundleSha256": "…", "bundles": ["@deepseek-ai/dsh-base", "…"],
  "installedAt": "2026-11-28T04:00:00.000Z" }
```

### 4.3 本地路由（全部走 `/dsh-plugin-remote/`）
| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST | `/hosts` | 列表 / `{action: add\|update\|delete\|import-ssh-config}` |
| POST | `/hosts/:id/connect` | 连接 → 探测 → 必要时安装 → 启动 → 建隧道；返回 `{state, runtime, tunnel}` |
| POST | `/hosts/:id/disconnect` | `{stopRuntime?: boolean}` |
| GET | `/hosts/:id/status` | 运行时版本、进程、隧道端口、最后错误 |
| GET | `/hosts/:id/sessions` | 会话索引（`{stale, rows:[{id,title,cwd,updatedAt,status,parentId}]}`） |
| GET | `/hosts/:id/ports` | `{rows:[{port,host,process,pid,user,dshOwn}]}` |
| POST | `/hosts/:id/sync` | 强制重建/重推 bundle（`{force:true}`） |
| GET | `/hosts/:id/runtime/logs?lines=200` | 远端日志尾 |
| POST | `/forwards` | `{action: define\|start\|stop\|remove, hostId, remotePort, localPort?}` |
| GET | `/forwards` | 转发列表 + 活跃状态 |

### 4.4 远端控制 API（只读，v1）
| 路径 | 返回 |
|---|---|
| `GET /dsh-plugin-remote/rc/ping` | `{pluginVersion, dshVersion, nodeVersion, platform, home, pid, bootId, startedAt}` |
| `GET /dsh-plugin-remote/rc/sessions?limit=200` | `{bootId, rows:[…]}` |
| `GET /dsh-plugin-remote/rc/ports` | `{rows:[{port,host,process,pid,user}]}` |
| `GET /dsh-plugin-remote/rc/health` | `{ok, sessions, uptimeMs}` |

**鉴权**：所有 `/rc/*` 要求 `X-DSR-Secret` 与 `~/.dsh/dsh-plugin-remote/secret` 恒时比较；缺失/不匹配返回 403。绑定仍在 127.0.0.1 + 隧道，双保险。

**session 行来源（按序降级）**：`ctx.sessionQuery` → `ctx.sessionController.list({})` → 读 `~/.dsh/sessions/**` 头部。任一可用即可，三个都不可用返回 501 并在本地 UI 显示"该远端版本不支持会话索引"。

**端口探测（按远端平台）**：Linux `ss -ltnpH` → `netstat -ltn`；macOS `lsof -nP -iTCP -sTCP:LISTEN` → `netstat -anv -p tcp`。解析失败返回空数组 + reason，不抛错。

---

## 5. 关键流程（实现细则）

### 5.1 首次接入（provision）
1. 拨号（池）→ 校验主机指纹（`accept-new` 默认）→ 认证（密码/私钥/agent/keyboard-interactive）。
2. 探测：`uname -s -m`；`node --version`；`test -f ~/.dsh/dsh-plugin-remote/install.json && cat`；`test -d ~/.dsh/profiles/<name>`。
3. 决策矩阵：
   - install.json 的 `bundleSha256` 与本地期望一致 → 跳过安装。
   - 不一致/缺失 → 构建（若缓存无）→ 推送 → 解包 → 校验 → 写 install.json。
   - 远端 node 缺失或 < `nodeMinVersion`（默认 24.9.0）→ `bundleNode=auto|always` 时推送 node；否则报可执行的错误（"远端 node 24.9.0 缺失，已尝试…"）。
4. 启动 runtime（见 5.2）→ 建隧道 → `/rc/ping` 成功 → 状态 `ready`。

### 5.2 启动与 token
命令（远端，绝对路径，不依赖 PATH）：
```sh
cd "$HOME" && nohup setsid "<NODE>" "$HOME/.dsh/profiles/<PROFILE>/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  --profile <PROFILE> --port 0 --no-open \
  >> "$HOME/.dsh/dsh-plugin-remote/logs/web-<TS>.log" 2>&1 & echo __PID__=$!
```
- 45s 内抓 `dsh web: http://127.0.0.1:<port>/?token=…`（沿用 `web-attach.js` 的 `parseWebStart`）。
- 失败时用 `explainLaunchFailure` 的判定表给出可读原因（node-pty 原生模块、`--host 0.0.0.0`、命令不存在）。
- 进程记录 `{pid, port, token, bootId}`；停止时 `kill -- -<pid>`，且先校验 `/proc/<pid>/cmdline`（或 `ps -o command=`）包含我们的 profile 路径，避免误杀。

### 5.3 隧道
`internal-forward`：本地 `127.0.0.1:<localPort>`（默认 0，OS 分配）→ 远端 `127.0.0.1:<port>`。
- 连接断开：转发随之停止；池重连后**重新解析远端端口**（进程若死亡则重启）并重新等待就绪，再恢复同一 localPort（若被占用则换端口并通知 UI 重载 iframe）。
- 与用户定义的转发严格分开：内部转发不写 `forwards.json`，不出现在端口面板。

### 5.4 会话索引
- 本地 5s 轮询（仅当"远程主机"标签可见时；隐藏时降级 30s），带 `bootId` 失效检测。
- 401/403 → 自动重新做一次 token 交换再试一次；仍失败 → 状态 `unauthorized`。
- 排序：`updatedAt` 倒序；同一 cwd 折叠为一个工作区分组。

### 5.5 打开会话（含深链）
1. iframe 首次 `src = http://127.0.0.1:<localPort>/?token=<token>`（DSH 用 token 换 30 天 cookie 后跳转干净 `/`）。
2. 有会话 id 时追加 `&dsr-session=<id>`：远端 client half（role=remote）读该参数后尝试选中会话。
   **Spike S2**：`ctx.sessions` 明确声明"navigation belongs to view owners"，若不存在公开的选中 API，则降级为打开主机根界面，并在计划登记为 v2 需求。
3. 令牌不进本地存储、不进日志；标签关闭不销毁运行时。

### 5.6 端口映射
探测 → 行内"映射到本机" → `localPort` 默认取远端端口（占用则 +1 递增）→ 建立 `-L` → 卡片显示 `http://127.0.0.1:<localPort>` 可点。反向转发（`-R`）保留现有实现，但 v1 UI 只暴露本地转发。

### 5.7 插件同步
bundle 内容 = `@deepseek-ai/dsh@<pin>` + `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` + **本地 `$DSH_HOME/profiles/<localProfile>/package.json` 的 `dependencies` 中、且出现在 `dsh.profile.bundles` 的插件** + 本插件。
- 排除：本插件自身（用远端对应版本）、已知桌面/本地专用插件（配置 `syncExclude` 列表）。
- 变更检测：本地插件集/版本 → manifest 哈希；与 `install.json.bundles` 比对，不一致才重建。

---

## 6. Bundle 构建（决策：本地建、远端只解包）

### 6.1 目录
```
build/<dshVer>-<os>-<arch>/
  package.json          { name:"dsh-profile-dsh-remote", private:true,
                          dependencies:{"@deepseek-ai/dsh":pin, "@deepseek-ai/dsh-base":pin,
                                        "@deepseek-ai/dsh-web-app":pin, "<plugin>":ver, "dsh-plugin-remote":"file:./plugins/dsh-plugin-remote"},
                          dsh:{ profile:{ bundles:[...] } } }
  cordis.patch.yml      []（可带最小 patch）
  pnpm-workspace.yaml   packages:['.'] / nodeLinker: hoisted / autoInstallPeers:false
                        supportedArchitectures: { os:[target], cpu:[target], libc:[glibc] }
  plugins/dsh-plugin-remote/   ← 本地包本体（lib、package.json、cordis.patch.yml）
  node_modules/                ← 构建产物
  MANIFEST.json         { schema, dshVersion, platform, bundles:[…], files, sha256 }
```

### 6.2 命令
```sh
cd build/<ver>-<os>-<arch>
npx --yes pnpm@10 install --prod --ignore-scripts=false
node scripts/verify-native.mjs        # require('node-pty')、其它原生模块按平台自检
tar -czf bundle.tar.gz . && sha256sum bundle.tar.gz
```
- 构建机要求：本地 node + 网络（一次性）。**远端永不需要 pnpm/npm/网络。**
- `supportedArchitectures` 决定原生可选依赖（node-pty 预编译包）是否为目标平台，这是本方案最关键的校验点（Spike S3）。

### 6.3 推送（原子）
1. SFTP 上传 `bundle.tar.gz` 到 `~/.dsh/dsh-plugin-remote/tmp/<rand>.tar.gz`（分块 + 进度 → `tasks.js`）。
2. 远端：`mkdir -p ~/.dsh/profiles && tar -xzf <tmp> -C ~/.dsh/profiles/.dsr-new-<rand>`。
3. 校验 `MANIFEST.json` sha256 与节点数。
4. `mv profiles/<name> profiles/.<name>.old-<ts>` → `mv .dsr-new-<rand> profiles/<name>` → 删旧（保留最近 1 份）。
5. 失败：恢复旧目录，返回原始错误 + 远端日志尾。

---

## 7. 客户端 UI

| 面 | 宿主接缝 | 内容 |
|---|---|---|
| 右侧栏标签「远程主机」 | `sidebar.right.pane.tab` | 主机列表（状态灯/延迟）→ 会话列表（标题、cwd、相对时间、状态）；行操作：打开、重连、端口、日志 |
| 远端界面 | 文档标签页（`sidebar.right.pane.tab` + `tabs.register`） | `<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-popups">`，标题=主机名 |
| 设置 → 远程主机 | `settings.section` | 主机 CRUD（复用 dsh-remote 表单去掉工作区字段）、运行时卡片（版本/平台/hash/重建/回滚/卸载/日志）、端口面板、高级（profile 名、dsh pin、bundleNode、node 路径、同步排除） |
| 会话行状态 | 纯本地状态 | 连接中/就绪/降级/不可用（401、版本不支持） |

不做：文件树、编辑器、搜索、Git、终端面板、IDE 布局切换。

---

## 8. 安全与边界

- **只出站**：远端仅 `127.0.0.1` 监听；隧道本地端也仅 `127.0.0.1`。
- **双因子门**：`/rc/*` 需要 secret 头；secret 只在远端 `0600` 文件与本地内存中，轮换即失效。
- **token 最小暴露**：只用于 iframe 首跳；不写 localStorage/日志/审计。
- **不越界**：不写 `PATH`/rc 文件、不改远端全局 npm 前缀、不杀非本插件启动的进程（校验 cmdline）。
- **主机指纹**：默认 `accept-new`，变更即拒；`/forget-key` 命令保留。
- **审计**：本地记录 connect/provision/launch/forward/stop，不含 token。
- **已知共享风险**：远端若已有同 `DSH_HOME` 的 `dsh web` 在跑，两个进程会共用 `~/.dsh/sessions`。v1 检测到后给出警告并提供"连接到已存在实例"的降级入口（只做隧道，不启新进程）。

---

## 9. 里程碑（可独立验收）

| 阶段 | 内容 | 验收 | 估时 |
|---|---|---|---|
| **M0** 骨架 | fork + 精简 + 两道闸 + 插件能在本地 DSH Web 加载（仅设置页空壳） | `npm test` 绿；`grep` 无残留；设置页出现"远程主机" | 1–2d |
| **M1** 主机 | hosts.json、CRUD 路由、连接/断开、探测矩阵、设置页主机卡片 | 真机添加 → 显示 platform/node/dsh 状态 → 断开 | 2–3d |
| **M2** 运行时 | bundle 构建/缓存/推送/解包/回滚、进程启动与 token、隧道、iframe 标签 | 干净 Linux（无 dsh）首次连接后，标签页出现远端 DSH 界面；第二次连接秒开；停止只杀自启进程 | 3–5d |
| **M3** 会话 | 远端 rc/sessions + 本地代理 + 右侧栏列表 + 轮询 + 打开/深链 spike | 远端新建会话 5s 内出现在本地；点击打开相应标签页 | 2d |
| **M4** 端口 | rc/ports + 解析 + 一键转发 + 断链重连 | 远端起 `python -m http.server 8000` → 一键映射 → 本地可访问；SSH 抖动后自愈 | 2d |
| **M5** 同步/发布 | 插件集同步 manifest、变更重建、升级/回滚、自更新与自愈、文档与打包 | 本地装一个新插件 → 重连后远端具备；版本升级不丢会话 | 2–3d |

合计 ≈ 12–15 人日。

### 前置 Spike（M2 开工前必须闭环）
| ID | 问题 | 通过标准 | 失败回退 |
|---|---|---|---|
| S1 | 推送的 profile 树（pnpm hoisted，无远端包管理器）能否被 `dsh --profile <name>` 正常 boot | 远端 30s 内出现 token 行 | 改为远端 `corepack pnpm` 安装（需网络）；或退到"推 node + 远端 npm" |
| S2 | 远端 SPA 是否允许编程式选中会话 | `?dsr-session=` 生效 | 打开主机根界面，深链列 v2 |
| S3 | 目标平台原生依赖（node-pty 等）是否随 `supportedArchitectures` 正确落地 | `require('node-pty')` 成功 | 固定 dsh 版本到有 linux-x64 预编译的版本；或构建机用 docker 交叉构建 |
| S4 | iframe 内 cookie/token 行为（同站不同端口、SameSite） | 首次跳转后 UI 正常、刷新不掉登录 | 改为本地同源反代（`prefix` 路由 + WS upgrade 精确注册） |

---

## 10. 测试与验收矩阵

- 单元：端口解析、manifest 哈希、install.json 比对、隧道重建、secret 恒时比较、路由鉴权。
- 集成：本地 DSH Web 起真实插件 + 假远端（本地 sshd 或 mock pool）；M2 起用真机。
- 真机矩阵：linux-x64（主）、darwin-arm64、linux-arm64；node 存在/缺失；内网无外网。
- 验收命令（M2）：
  ```sh
  # 远端（应为空）
  ls ~/.dsh/profiles 2>/dev/null; which dsh
  # 本地点击连接后
  curl -s -H "X-DSR-Secret: $(cat secret)" http://127.0.0.1:<localPort>/dsh-plugin-remote/rc/ping | jq .dshVersion
  ```

---

## 11. 风险登记

| 风险 | 影响 | 缓解 |
|---|---|---|
| bundle 体积 100–300MB/机 | 首次接入慢 | 本机缓存 + gzip + 同平台复用 + 只推差异插件层（v1.1） |
| 远端 node 版本过低 | 无法启动 | `bundleNode=auto` 推官方 node 到 `~/.dsh/runtimes/node`（仍不进 PATH） |
| 远端已有 `dsh web` | 会话文件竞争 | 检测 + 警告 + 只隧道降级入口 |
| 平台差异（Windows 远端无 tar/ss） | 功能缺失 | v1 明示不支持；v1.1 用 SFTP 逐文件 + PowerShell 探测 |
| 深链不可用 | 体验降级 | 已列 Spike S2 |
| 插件集同步引入不兼容插件 | 远端启动失败 | 启动失败自动回滚上一份 profile 并在 UI 说明 |

---

## 12. 交付物

1. 新仓库 `dsh-plugin-remote`（可 `dsh plugin --profile web add`）。
2. 本计划（`PLAN.md`）。
3. `docs/`：安装、主机配置、运行时与同步、端口映射、排障（沿用 dsh-remote 排障结构）。
4. 版本策略：`0.1.0`（M3 可用）→ `0.2.0`（M5 完整）；`dsh.engines` 与 pin 的 DSH 版本联动。
