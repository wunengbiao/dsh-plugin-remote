# 架构说明

## 两半，一个包

| 位置 | 角色 | 入口 |
|---|---|---|
| 本地 DSH 宿主进程 | 客户端侧：主机、SSH 池、bundle、隧道、本地 API | `lib/main.js` |
| 远端 profile 内 | 服务端侧：只读控制面 `/rc/*` | `lib/rc.js`（同一次推送安装） |
| 本地浏览器 | 设置页 UI | `lib/client.js` |

角色判定：`process.env.DSR_ROLE === 'remote'`。远端启动脚本会注入
`DSR_ROLE / DSR_SECRET_FILE / DSR_PROFILE_DIR / DSR_DSH_VERSION`。

## 模块

```
lib/
  main.js             配置 schema + apply() 装配
  hosts.js            主机注册表（0600，脱敏视图）
  pool.js             复用的 SSH/SFTP 池（native / openssh 两条后端）
  forward-channel.js  一次通道打开的薄封装（避免 tunnel 依赖 ssh2）
  tunnel.js           运行时的内部 loopback 转发（不持久化）
  user-forwards.js    用户定义的 -L 转发（持久化、autoStart）
  runtime-bundle.js   按目标平台构建 profile tarball（pnpm + supportedArchitectures）
  runtime-install.js  SFTP 上传 / 远端解包 / 原子切换 / secret 轮换
  runtime-process.js  远端 dsh 启动、token 解析、按命令行校验后停止
  runtime-manager.js  单主机编排：连接 → 探测 → 安装 → 启动 → 隧道 → ping
  rc.js               远端控制面路由 + secret 鉴权
  sessions.js         远端会话三源（sessionController / sessionQuery / 磁盘）
  ports.js            ss / lsof / netstat 解析
  routes.js           本地 HTTP API
  client.js           设置页 UI（React，单文件）
  sshconfig.js        ~/.ssh/config 解析（复用）
  http-transport.js   Web / Desktop 双通道路由注册（复用）
```

## 为什么不是"本地 Agent + 远端工具"

那样需要把远端路径翻进本地工作区语义（mirror），或者给每个工具补一套远端实现。
目标形态是"远端 DSH 直接操作远端文件"，所以执行侧整体搬过去，本地只保留客户端职责：
列出会话、显示界面、映射端口。这也让"同步本地插件到远程"成为同一条推送路径的一部分。

## 会话索引的三层降级

```
ctx.sessionController.list()                          → running / updatedAt / cwd
ctx.sessionQuery.listSessions() + readTitleSnapshots() → 真实标题
~/.dsh/sessions/*/session-*/                          → 目录名 + mtime，兜底
```

任何一层缺失都不会让列表变成错误页：返回已有行 + `source` 说明来源。

## 缓存与幂等

`install.json.inputsHash` = H(dshVersion, 目标平台, 插件集, 插件版本)。
连接时先探测远端 install.json，hash 相同就**不构建、不推送**；只有变化才重建。
（install.json 在探测时以 base64 读出——它是多行 JSON，行式探测只能拿到第一行。）

## 失败时的行为

- 安装：先在 `tmp/new-<ts>` 解包并做形状校验，通过后才把旧 profile 移到 `tmp/old-<ts>`；
  失败保留旧目录；旧目录只保留最近一份。
- 启动：抓不到 `dsh web:` 行时按已知原因（node-pty 原生模块、`--host`、命令不存在、端口占用）
  给出可读提示，并把远端日志尾部原样带出。
- 运行期：`/sessions`、`/ports` 失败降级为 `{stale:true,error,rows:[]}`，界面说明原因而不是空白页。

## 测试策略

- 纯函数：端口解析、token 解析、hash、配置归一。
- 路由：直接调用 handler，断言状态码与鉴权（403 / 404 / 405 / 409）。
- 传输：真实 loopback TCP + 内存 SFTP 假件。
- 编排：`RuntimeManager` 通过注入的 pool/launch/tunnel 跑完整 connect，并把一个**真实本地
  HTTP 服务**当作远端 `/rc/*`，所以 fetch + secret 头 + 缓存判定走的是生产代码。
