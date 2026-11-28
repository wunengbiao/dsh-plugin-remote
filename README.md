# dsh-plugin-remote

把一台 SSH 主机变成**真正的 DSH 运行时**：首次连接时把 DSH 打成 bundle 推到远端
`~/.dsh/profiles/dsh-remote`，只监听远端 `127.0.0.1`，再经 SSH 隧道搬回本机的
loopback 端口。本地客户端负责列出会话、映射端口、显示远端界面——**没有镜像，没有 IDE，
远端的文件由远端的 DSH 直接读写**。

> 与 [dsh-remote](https://github.com/flymysql/dsh-remote) 的区别：那个插件把远端目录镜像到
> 本地，让**本地** Agent 用 `rw_*` 工具操作远端；这个插件让**远端 DSH** 自己跑，本地只做客户端。
> 因此这里没有 `rw_*` 工具、没有文件树/编辑器/搜索/Git 面板。

## 它是怎么工作的

```
本地                                   远端主机
─────────────────────────────         ──────────────────────────────────
设置 → 远程主机                          ~/.dsh/profiles/dsh-remote/   ← 推送的 profile
  │  POST /dsh-plugin-remote/connect        (dsh + web-app + 你的插件集)
  ▼
SSH 池 ── 探测 uname / node / ~/.dsh ──▶
  │  首次：构建 bundle → SFTP 上传 → 解包 → 校验
  │
  │  setsid 启动: node …/lib/bin.js --profile dsh-remote --port 0 --no-open
  │                        └─ 只监听 127.0.0.1，打印 "dsh web: http://127.0.0.1:<port>/?token=…"
  ▼
内部隧道 127.0.0.1:<local> ───────────▶ 127.0.0.1:<remote port>
  │
  │  GET /dsh-plugin-remote/rc/{ping,sessions,ports}  (x-dsr-secret)
  ▼
设置页：主机状态 / 会话列表 / 端口一键映射 / 嵌入的远端 DSH 界面
```

远端半就是这个包自己（安装进同一次推送的 profile），所以"同步本地插件到远程"不需要第二种机制。

## 安装

```bash
dsh plugin --profile web add dsh-plugin-remote
```

装完重启 DSH Web 并刷新页面：设置里会出现「远程主机」。

## 使用

1. **添加主机**：设置 → 远程主机 → `+ 添加`，填 host / port / user，密码或私钥任选，保存；
   也可以直接在「系统主机（~/.ssh/config）」里点 `+ 添加`——那里列出本机 OpenSSH 已经配置好的全部具体主机（user / 端口 / 私钥 / ProxyJump 都是解析后的值），一键导入，不用重打一遍。导入的主机按别名解析，之后改 `~/.ssh/config` 会立即生效。
2. **连接**：选中主机点「连接」。第一次会构建并推送运行时（本机需要网络一次），之后是缓存命中。
3. **看会话**：「会话」页每 5 秒刷新远端会话列表；「远端界面」页里是该主机自己的完整 DSH。
4. **映射端口**：「端口」页列出远端 LISTEN 的 TCP 端口，点「映射到本机」生成 `-L` 转发。
5. **断开**：「断开」只关隧道；「断开并停止远端」才会结束本次启动的进程（会校验命令行，
   不会误杀你自己的 dsh）。

## 远端要求与落盘

| 项 | 值 |
|---|---|
| Node | **≥ 24.9.0**（DSH 0.2.x 的要求，插件启动前会明确检查并报错） |
| tar / base64 | 标准 POSIX 工具（Linux、macOS 默认都有） |
| 远端 DSH_HOME | 默认 `~/.dsh`，插件不覆盖 |
| profile | `~/.dsh/profiles/dsh-remote` |
| 插件状态 | `~/.dsh/dsh-plugin-remote/{secret,install.json,logs/}` |
| PATH / rc 文件 | **从不写入**；一律用绝对 node + `lib/bin.js` 调用 |

本机（运行 DSH 的机器）状态：

```
$DSH_HOME/dsh-plugin-remote/
  hosts.json      主机清单（0600；含明文密码时请自行评估）
  forwards.json   用户定义的端口转发
  build/ cache/   运行时 bundle 的构建与缓存（按 <dsh版本>-<平台> 分目录）
  logs/           本地连接日志
```

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `dshVersion` | `0.2.2-rc.5` | 推到远端的 DSH 版本；升级插件时一起改 |
| `profileName` | `dsh-remote` | 远端 profile 目录名 |
| `localProfile` | `web` | 读取哪个本地 profile 的启用插件集 |
| `syncPlugins` | `true` | 是否把本地启用的插件一起推过去 |
| `syncExclude` | `[]` | 不推向远端的插件包名 |
| `minNodeVersion` | `24.9.0` | 远端 Node 下限 |
| `waitSeconds` | `45` | 等待远端打印启动 URL 的秒数 |
| `tunnelLocalPort` | `0` | 隧道本地端口，0 = 系统分配 |
| `stopRuntimeOnDisconnect` | `false` | 断开时是否连远端进程一起停 |

## 安全边界

- 远端只监听 `127.0.0.1`；隧道本地端也只绑定 `127.0.0.1`，远端不开任何入站端口。
- `/rc/*` 需要 `x-dsr-secret`，该值在 `~/.dsh/dsh-plugin-remote/secret`（0600），每次安装轮换。
- 一次性的启动 token 只用于 iframe 首跳换 cookie，不写日志、不进本地存储。
- 主机指纹默认 `accept-new`（首次记录、之后校验），可在主机表单切换为 `verify` / `off`。
- 停止远端进程前会校验 `ps` 命令行里含本插件 profile 路径，否则拒绝。

## 当前版本的范围（v0.1）

已实现：主机管理、SSH 连接（native / openssh 两条后端）、探测、bundle 构建缓存、推送、
原子安装与回滚目录、远端启动、隧道、会话索引（含标题）、端口探测、一键转发、
插件集同步、日志查看、嵌入远端界面。

**未实现**（有意留到下一版）：

- 远端 Node 缺失时自动推 Node（现在给明确错误）。
- Windows 远端（缺 `tar`/`ss`）。
- 原生会话列表项（侧栏）与深链到具体会话——当前是设置页内的会话索引 + 嵌入界面。
- 双因子/系统钥匙串接管密码（现在 `hosts.json` 里存明文，文件 0600）。

## 测试

```bash
npm test
```

覆盖：主机注册表、端口解析（ss/lsof/netstat）、启动脚本与 token 解析、远端 rc 路由与鉴权、
会话三源降级、bundle 构建与缓存、安装脚本与 secret 轮换、隧道与端口转发、
完整 connect 编排（假 SSH + 真实本地 HTTP 充当远端控制面）。
