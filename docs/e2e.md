# 端到端验证记录（本机，2026-11-28）

没有可用的 sshd 时，"真机 SSH"这一段无法验证，但**最不确定的部分**——推送出去的 profile
能不能被真实 DSH boot 起来、插件能不能加载、`/rc/*` 能不能用——可以用本机模拟：

## 做法

1. 用 npm 在临时目录装真实运行时，得到一个与 bundle 同构的 profile：

```sh
ROOT=/tmp/dsr-e2e
mkdir -p "$ROOT/profiles/dsh-remote" && cd "$ROOT/profiles/dsh-remote"
cat > package.json <<'EOF'
{ "name": "dsh-profile-dsh-remote", "private": true,
  "dependencies": { "@deepseek-ai/dsh": "0.2.2-rc.5", "ssh2": "^1.16.0", "@deepseek-ai/schemastery": "^3.19.0" },
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-plugin-remote"] } } }
EOF
npm install --omit=dev --ignore-scripts=false
# 插件是"复制"进 node_modules 的，和 bundle 构建器做的事一样
cp -R /path/to/dsh-plugin-remote/{package.json,cordis.patch.yml,lib} node_modules/dsh-plugin-remote/
```

2. 以远端身份启动（相当于 `runtime-process.js` 生成的启动命令）：

```sh
DSH_HOME=/tmp/dsr-e2e DSR_ROLE=remote \
DSR_SECRET_FILE=/tmp/dsr-e2e/dsh-plugin-remote/secret \
DSR_DSH_VERSION=0.2.2-rc.5 \
node .../node_modules/@deepseek-ai/dsh/lib/bin.js --profile dsh-remote --port 0 --no-open
```

## 结果

| 检查 | 结果 |
|---|---|
| profile boot | ✅ 打印 `dsh web: http://127.0.0.1:65193/?token=…` |
| 启动告警/错误 | ✅ 无（插件加载失败过两次，都是本记录发现的真实缺陷，见下） |
| `GET /rc/whoami`（无鉴权） | ✅ `{"role":"remote","pluginVersion":"0.1.0","bootId":"…"}` |
| `GET /rc/ping` 无 secret | ✅ 403 |
| `GET /rc/ping` 带 secret | ✅ `{"dshVersion":"0.2.2-rc.5","nodeVersion":"24.14.1","platform":"darwin-arm64","pid":…}` |
| `GET /rc/sessions?limit=3` | ✅ 返回 rows（该临时 DSH_HOME 无会话，走了磁盘兜底并给出 source=disk） |
| `GET /rc/ports` | ✅ 返回本机 LISTEN 列表（进程名/pid/user） |
| `GET /rc/health` | ✅ `{"ok":true,…}` |
| SPA 根路径 | ✅ 303（token → cookie 跳转，符合预期） |

## 这次验证抓到并修掉的两个真实缺陷

1. **profile 缺少插件自身的依赖**。插件是复制进 `node_modules` 的，不在 pnpm 的安装图里，
   所以 `ssh2` 不会被装进去；远端 boot 时报
   `Cannot find package 'ssh2' imported from …/dsh-plugin-remote/lib/pool.js`，插件整段消失。
   修复：`runtime-bundle.js` 把插件 `dependencies` 合并进 profile 的依赖（有单测断言）。
2. **Connection Fetch 通道路由前缀不匹配**。`http-transport.js` 是照 dsh-remote 复制的，
   断言写死了 `/dsh-remote/`，导致所有 `/dsh-plugin-remote/*` 在 Desktop 通道注册失败。
   Web 通道仍然工作，但会刷一整屏 warning。修复：断言改为本插件命名空间。

## 未验证

- 真实 SSH 传输（本机没有 sshd）：池、SFTP 上传、远端 tar 解包、隧道这四段只有单元/编排级覆盖。
- 浏览器里的设置页渲染（没有在该 profile 上打开浏览器）：client 半只做了语法与结构检查。
---

## 真实 DSH Web 里的 UI 验证（本机，2026-11-28）

远端半之外，本地半也在一个**真实的 DSH Web 实例**里跑过：用 `@deepseek-ai/dsh@0.2.2-rc.5`
建了一个独立 profile（插件以 symlink 方式装进去），起在随机 loopback 端口，然后用 Playwright 操作。

| 检查 | 结果 |
|---|---|
| 设置里出现「远程主机」分区 | ✅ 与「通用设置 / 模型 / 内置插件 / Agent 预设」并列 |
| 空状态 | ✅ 「还没有主机。点「+ 添加」…」+ 说明卡片 |
| 表单渲染 | ✅ 名称/主机/端口/用户/密码/后端/私钥/指纹策略/agent |
| 保存主机 | ✅ 落盘 `$DSH_HOME/dsh-plugin-remote/hosts.json`（0600），列表与「概览」立刻出现 |
| 连接失败路径 | ✅ 显示「连接被拒绝 (127.0.0.1:22)：确认端口 22 正确、远端 sshd 在监听…（原始错误：connect ECONNREFUSED 127.0.0.1:22）」 |
| 未连接时的页签 | ✅ 会话/端口/转发/日志 给出「先连接」，远端界面给出占位说明 |

### 这次 UI 验证抓到并修掉的三个真实缺陷

1. **改完主机再点连接仍说「缺少凭据」**。原因是复用了第一次连接建的 `SshPool`，没有把新的
   host 字段推给它。修复：连接前对已存在的池调用 `setTarget(connectFields(host))`，并补了回归测试。
2. **错误文案指向不存在的控件**。`errors.js` 是从 dsh-remote 复制的，提示里让人去点「测试连接」、
   把「连接后端」改成 openssh——本插件两者都不叫这个名字。已按真实 UI 改写（「设置 → 远程主机」/
   「后端」/「用 ssh-agent」/ 删除 known_hosts 条目后重连）。
3. **设置页里右侧详情被裁掉**。设置弹窗内容区约 600px，固定 260px 主机列 + 详情列放不下，
   「连接/编辑/删除」被截断、主机名被折行。修复：容器 `flex-wrap`、主机列改为可伸缩的
   `flex: 1 1 240px`、详情头行可换行。
