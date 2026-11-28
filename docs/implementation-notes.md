# 实施记录与偏差（v0.1）

对照 [PLAN.md](../PLAN.md) 的 Milestone：

| 计划项 | 状态 | 说明 |
|---|---|---|
| M0 fork + 精简 | ✅ | 改为**新写紧凑实现 + 复用底层模块**（pool/openssh/sftp-surface/paths/errors/detect-platform/hostkey/sshconfig/credential/http-transport）。没有搬运镜像/IDE/搜索/Git/终端/TUI，所以"删除 60% 代码"变成"不引入"。 |
| M1 hosts + 探测 | ✅ | hosts.json（0600）、CRUD、连接/断开、探测矩阵（home/node/tar/profile/install） |
| M2 bundle + 安装 + 启动 + 隧道 + iframe | ✅ | 构建（pnpm + supportedArchitectures）、SFTP 推送、原子切换、token 解析、内部隧道、嵌入界面 |
| M3 会话索引 | ✅ | rc/sessions（三源合并 + 真实标题）→ 本地 5s 轮询列表 |
| M4 端口 | ✅ | rc/ports（ss/lsof/netstat）→ 一键 `-L` + autoStart 恢复 |
| M5 插件集同步 | ✅ | 按本地 profile 的 `dsh.profile.bundles` 取非核心插件，随 bundle 推送；inputsHash 变更即重建 |
| 右侧栏 `sidebar.right.pane.tab` | ⚠️ 未做 | 需要 `sidebarRightTabs` 的 tab 注册契约；v0.1 把同一界面放在设置页（含嵌入界面），避免半可用的死入口 |
| 深链 `?dsr-session=` | ⚠️ 未做 | DSH 客户端没有公开的编程式选中会话接口（`ISessions` 明确写 "navigation belongs to view owners"）；留到 v0.2 与原生列表一起做 |
| 随包推 Node | ⚠️ 未做 | 现在给明确错误（`node is not installed` / `older than the required 24.9.0`） |
| Windows 远端 | ❌ 不做 | 缺 `tar`/`ss`，v1.1 再说 |
| TUI | ❌ 不做 | dsh-remote 的 TUI 适配层未移植 |

## 与计划不同的两处实现选择

1. **没有 fork 后删代码**，而是保留"可直接复用"的底层模块、其余重写。理由：镜像/IDE 相关代码
   与它们的测试纠缠在一起，删除成本高于重写；复用模块都有清晰的输入输出边界。
2. **密码暂存 `hosts.json`（0600）**。dsh-remote 的 `credential.js`（macOS `security` /
   Linux `secret-tool` / Windows DPAPI）没有带过来，因为那条路径需要交互式授权与逐平台测试。
   钥匙串接管密码留给 v0.2，届时再把这个模块按同样的方式引入。

## 已验证

- `npm test`：**76 项全部通过**（主机、端口、进程、rc、会话、bundle、安装、隧道、转发、编排、路由、client 装配）。
- 插件入口在真实 Node 下可 import，`Config` 默认值正确解析；client 半在 vm 沙箱里加载并注册了设置页。
- 用本机 DSH 运行时组装了一个真实 profile 并启动，验证 profile 可 boot、插件被加载、
  `/rc/ping` 带 secret 返回 200（见 `docs/e2e.md`）。

## 2026-11-28 — settings layout + system hosts

- 设置页改成整宽两栏（列表 `flex 1 1 340px`、详情 `flex 2 1 460px`，`maxWidth` 不再封顶 320），窄弹窗下自动堆叠，不再留出右侧空白。
- 新增「系统主机（~/.ssh/config）」卡片（列表下方，常驻）：数据来自 `GET /ssh-config`（`listAliases` + `managed`），每行显示解析后的 `user@host:port`、私钥与 ProxyJump；`+ 添加` 走 `POST /hosts {useSshConfig:true, sshConfigName:<alias>}`，已导入的显示「已添加」徽章。纯标点的别名（`Host a - b` 里的 `-`）会被过滤，避免出现没人能添加的条目。

## 2026-11-28 — alias machines: dial the HostName, use OpenSSH's default keys, read exec output

Three defects behind "我本地都能无密码登录，这里却报缺少凭据":

1. `connectFields` never resolved alias machines. `resolveMachineSshConfig` existed but had no
   caller, so `{useSshConfig:true, host:'st'}` dialed the literal string `st` (a Host alias,
   not a DNS name) → `Connection lost before handshake`, or, on a host where the alias also
   resolves, the wrong box. `connectFields` now resolves the alias for the **native** backend
   (host/port/user/key/proxy/agentSocket/identitiesOnly); the **openssh** backend still gets
   the bare alias because `ssh` reads `~/.ssh/config` itself.
2. The native backend required an explicit password / key / agent. OpenSSH additionally tries
   `~/.ssh/id_rsa`, `id_ecdsa`, `id_ed25519`, `id_dsa`; ssh2 does not, so a host that logs in
   without a password locally reported "no credentials". Those defaults are now offered (in
   order, via `authHandler`) unless the config says `IdentitiesOnly yes`.
3. `probeRemote` / `launchRuntime` / `probeRemotePorts` did `String(await exec(...))`, but
   `exec` resolves `{code, stdout, stderr}` → every probe fact parsed as `""`, so a host WITH
   tar was reported as "the remote host has no tar". They now unwrap with the shared
   `execText()` helper.

Verified on `st` (HostName `stcard`, no IdentityFile, no agent): alias resolves to `stcard`,
auth succeeds with `~/.ssh/id_rsa`, tar/base64 probe OK; the connect then stops at the hosts's
real gap — no Node ≥ 24.9 on that box — and says so explicitly.

## 2026-11-28 — remote Node 26 reported as 12, slow uploads, and missing peers

* `probeRemote` ran `command -v node` through `sh -c`, i.e. the exec channel's non-interactive
  PATH, where nvm / fnm / volta are absent — a host whose shell has v26 answered with the
  distro's `/usr/bin/node` v12 and the connect said "remote node 12.22.9 is older than 24.9.0".
  `findRemoteNode()` now also asks the login shell (`bash -lc`) and the version managers' own
  layouts, runs `--version` on every candidate and keeps the newest; `probeRemote` swaps in
  that result when the PATH node is missing or too old.
* `fastPut` inherited the per-command timeout, so uploading a bundle over a slow link died with
  "sftp operation timed out" mid-transfer. Transfers get a 15-minute floor now.
* The generated profile installed with `autoInstallPeers: false`, but DSH's `dsh-app-boot`
  declares `@deepseek-ai/cordis-plugin-group` (and friends) as PEERS — the remote came up
  without them and crashed with `ERR_MODULE_NOT_FOUND`. Peers are installed now, and
  `BUNDLE_FORMAT` is part of the cache key so a builder change invalidates the cached tarball.

## 2026-11-28 — the launch command duplicated its prefix, and uploads had no feedback

* `buildLaunchScript` emitted the `setsid nohup node bin.js` prefix TWICE, so the remote
  `dsh` received `setsid` as its first positional argument and died with
  `profile "setsid" does not exist` before printing its startup URL. One copy now.
* The bundle upload runs at roughly the link's speed (171 MB, ~1.4 MB/s on a home uplink),
  and the UI showed a static "安装运行时" the whole time. `installBundle` reports per-chunk
  progress through `onProgress`; the manager exposes it as `runtime.progress`; the host badge
  renders `安装运行时 33%`. Observed 17 → 33 % at ~0.7 %/s.
* A stream that stops moving now aborts after 60 s (pool.invalidate) instead of sitting on
  the 15-minute ceiling, so a dropped link surfaces as "upload failed at N%".

## 2026-11-28 — ping 404: the plugin was copied but never registered

`writeProfileManifest` listed only `@deepseek-ai/dsh-base`, `@deepseek-ai/dsh-web-app` and the
carried plugins in `dsh.profile.bundles`; `dsh-plugin-remote` itself was copied into
`node_modules` afterwards but never added, so the remote DSH never loaded it and every RC
route answered 404 — the connect ended with "ping failed: 404" even though the runtime had
started and printed its token. The bundle is registered now, and `BUNDLE_FORMAT` (3) keeps
older cached tarballs from being reused.

## 2026-11-28 — the embedded remote UI got a 401

`snapshot()` exposed `origin` but not the access token from the runtime's startup line, and the
remote DSH requires `?token=` on `/` — so the 远端界面 iframe (and 新窗口打开) landed on
`401 Unauthorized`. The snapshot now carries `runtime.token` and a ready-to-open `url`
(tunnel + token); the tab uses it.

## 2026-11-28 — phase 1 of native remote sessions (transcript)

The goal chosen for v2 ("原生渲染远端会话") is being built in slices. Slice 1 is done and
verified against a real host:

* remote half: `GET /dsh-plugin-remote/rc/transcript?session=…` decodes the session log
  (JSONL written as one zstd frame per append — Node stops after the first frame), normalizes
  events into user/assistant/tool-call/tool-result messages, keeps title + cwd, and drops the
  harness's injected `<system-reminder>` blocks;
* local half: `GET /dsh-plugin-remote/transcript?id=&session=` proxies it over the tunnel;
* client: the 会话 tab opens a session into a LOCAL panel (role chips, collapsible reasoning and
  tool output, tiny fenced-code renderer) — no iframe.

Verified on Awalife-CN1: session "hello" (/home/orion/wecom-archive-poller-go) renders 16
messages in the panel with timestamps. Slice 2 (sending a prompt back into the remote session)
is next.

## 2026-11-28 — phase 2 verified on a real host (prompt into a remote session)

`POST /dsh-plugin-remote/rc/prompt` admits a message through the remote DSH's own
`sessionController.prompt(request, signal)` — that is the same Host service its web UI uses, so
the agent executes on that machine while the local UI renders the transcript.

Verified on Awalife-CN1 (session "hello", /home/orion/wecom-archive-poller-go):

* the endpoint answered `{"accepted":true}` and the log grew by exactly the prompted message;
* the remote agent started a turn, which ended with
  `turn/end error: llm-deepseek: no API key for provider route "deepseek-official"` — the
  prompt path works, that host simply has no model credentials configured;
* the transcript came back with 3 messages and no injected context (was 26 with duplicates).

Two more defects the real host exposed, both fixed:

* **duplicates**: Node 26 decodes a concatenated-frame log in ONE call, so walking the frame
  magics afterwards re-decoded every suffix (26 entries for 4 messages). The reader now prefers
  the single-shot decode when it yields JSONL and falls back to a magic scan de-duplicated by
  line.
* the harness injects runtime context as a `user/message` ("Time sampled while preparing turn
  N, step M: …"); `isInjectedContext()` drops it.

**Operational note:** the Host half of this plugin is an ESM module — editing its files under
the linked profile does NOT take effect on plugin disable/enable (the module stays cached in
the process). Host-half changes need a full DSH restart; the remote half needs the bundle to be
rebuilt and re-pushed (which `pluginSourceFingerprint` now guarantees).

## 2026-11-28 — phase 3: a native 远端 tab in the conversation area

`conversation.view` gives a plugin its own tab next to 对话/轨迹/统计, rendered per Session with
local components. The plugin now registers one ("远端"): pick a connected host, pick one of its
sessions, read the transcript and send messages — the execution stays on the host.

Verified in the running UI (Awalife-CN1): the tab lists the host + its `hello` session, the
transcript renders 6 messages with time-stamped 用户 chips, and a message typed into the tab's
composer appeared in the transcript seconds later ("已发送，远端执行中…").

The same run exposed a runtime leak: `ensureRuntime` only knew the runtime from the in-process
`entry.runtime`, so after a plugin reload every connect started ANOTHER `dsh web` (six leaked
processes on that host) and the session was "already owned by an active write handle". The
launched instance is now recorded in `~/.dsh/dsh-plugin-remote/instance.json` on the host and
reused (pid/port/token/log), and a deliberate stop clears the record and kills the recorded pid.

## 2026-11-28 — phase 3: the sidebar entry

`sidebar.footer.action` gives a plugin a button beside Settings at the sidebar foot. The plugin
registers one ("远程", a small monitor glyph) that opens a drawer (`shell.overlay`, floating
beside the sidebar): host select → session rows → native transcript → composer. Escape, the
backdrop or 关闭 closes it; the conversation tab and the drawer share the `remoteNav` store so
they can be pointed at the same host/session.

Verified in the running UI: the foot button renders, clicking it opens the drawer showing
"Awalife-CN1 · 1 个会话 · hello /home/orion/wecom-archive-poller-go", and opening the session
renders its six messages with timestamps and the composer.

## 2026-11-28 — remote sessions as sidebar rows

The host renders the session list itself, and no slot adds rows to it without replacing the
whole browsing region, so the plugin appends a small group at the TOP of that list (styled
like its neighbours): a `远程会话` heading and one row per remote session (`● title … host`).
Clicking a row opens the drawer at that session. The group refreshes every 15 s and is
re-inserted if the host's re-render drops it — built OFF-DOM, because mutating the observed
list in place looped the renderer (the first attempt hung the page).

Verified in the running UI: the group sits under the section header (`y=106`, in view), shows
`hello · Awalife-CN1`, and clicking it opens the drawer with that session's transcript.
