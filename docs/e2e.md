# 端到端验证记录（2026-11-28）

环境：macOS · DSH 0.2.2-rc.5 · 独立 `DSH_HOME=/tmp/dsr-ui-test`（不影响日常 profile）·
真实主机 `Awalife-CN1`（`~/.ssh/config` 别名，native ssh2 后端）· Playwright 驱动真实 Web UI。

启动方式：

```sh
DSH_HOME=/tmp/dsr-ui-test \
  dsh web --port 0 --no-open
```

## 结果

| 检查 | 结果 |
|---|---|
| 插件加载 | ✅ 设置导航出现「远程工作区」（旧「远程主机」已移除） |
| 从 ~/.ssh/config 导入机器 | ✅ 列出 17 个别名；导入 `Awalife-CN1` 后保存成功 |
| 机器测试 | ✅ `POST /test` 返回 `可达 · 624–734 ms`，主机行不再显示 `SSH 配置` 重复标签 |
| 远端目录浏览 | ✅ `GET /browse` 返回 `/home/orion` 的目录列表；symlink 目录可进入，dangling link 降级为文件 |
| 原生「添加工作区」入口 | ✅ 打开同一个「本机 / 远程」对话框 |
| 创建远程工作区 | ✅ `POST /workspace` 200 → 宿主 `/api/workspace/create` 200 → `/api/session/create` 200 |
| 工作区出现在侧栏 | ✅ `Awalife-CN1 · wecom-archive-poller-go`，会话分组正确 |
| 设置页管理 | ✅ 机器 / 工作区 / 会话计数、路径、本地映射、打开/新会话/删除均可用（见截图） |
| 会话列表 | ✅ 按工作区显示会话，含运行状态与相对时间；旧会话按 cwd 归并 |
| 删除工作区 | ✅ 确认对话框 → `POST /workspace {action:'delete'}` → 映射与登记删除，显示「已删除工作区」 |
| 本机标签页 | ✅ 原生选择器宿主上，内置浏览被识别为不可用并提示改用系统选择器（不再显示原始 wire error） |
| `@` 远程文件补全 | ✅ 远程会话输入 `@` 列出 `cmd/`、`docs/`、`internal/`、`Dockerfile`、`README.md`…；选中后插入 workspace 相对引用 |
| 主题 | ✅ 浅色/深色均使用 DSH token；深色主按钮前景按实际填充亮度计算 |
| 单元测试 | ✅ `npm test`：70 项全部通过 |

截图：

![设置页（浅色）](shots/settings-light.png)

![设置页（深色）](shots/settings-dark.png)

![远程目录选择](shots/picker-remote.png)

## 未验证 / 已知边界

- **非空会话的行首标记**：DSH 只在空白之外的会话行渲染 `sidebar.session.row.leading`；本次环境没有可用的模型凭据，
  无法把会话变成非空，因此只验证了注册与标记逻辑（cwd → 映射）本身，未拿到真实截图。
- **系统目录选择器**：桌面宿主使用原生文件夹对话框；无头自动化无法操作系统弹窗，只验证了调用路径与失败回退。
- **Windows 远端**：路径语义仍假定 POSIX；v1 不承诺支持。
- **大目录**：浏览结果上限 400 条并返回 `truncated`；界面显示截断提示。

## 2026-11-28 · 文件浏览与端口转发

同一套隔离环境（`DSH_HOME=/tmp/dsr-ui-test`，真实主机 `Awalife-CN1`，真实远程会话），
Playwright 驱动真实 Web UI。

| 检查 | 结果 |
|---|---|
| 标签页注册 | ✅ 远程会话在「轨迹」之后出现「文件」「端口」；本地会话只有「对话 / 轨迹」，切回远程会话后两个标签重新出现 |
| 文件：目录列举 | ✅ 打开会话所在的 `/home/orion/wecom-archive-poller-go`，14 项；目录在前，类型标记与大小正确，面包屑可用 |
| 文件/端口页无输入框 | ✅ 两个只读标签页隐藏了会话输入框；文件页没有过滤框，端口页没有手动添加表单 |
| 文件：布局 | ✅ 视图高度同步 `viewArea`（816px 视口下 740px），列表/预览填满到窗口底部，无底部空背景 |
| 文件：代码主题 | ✅ 预览使用 Monokai：`#272822` 背景，关键字粉、字符串黄、数字紫、注释灰；路径中的 `go` 不再误判为关键字 |
| 文件：文本预览 | ✅ `go.mod` 带行号渲染；`config.example.yaml` 中文注释正常；大文件走截断提示 |
| 文件：编辑保存 | ✅ 临时文件 `.dsh-editor-test.go`（30 B）打开即进入编辑器 → 修改 → 保存；大小变 49 B，SSH 读取内容已更新，测试文件随后删除 |
| 文件：编辑器布局 | ✅ 行号栏 + 高亮层 + 透明 textarea 三层对齐，编辑器占满预览高度（683×581），不再是 2 行小框；保存/还原按钮状态正确 |
| 文件：只读上限 | ✅ 超过 256 KB 或 2000 行的文本显示禁用的「只读」，不进入编辑器 |
| 远程终端：启动器 | ✅ 宿主生成 `$DSH_HOME/dsh-plugin-remote/terminal/remote ssh`；在镜像 cwd 下用 `DSH_REMOTE_SSH=/bin/echo` 运行，输出 `-tt -o ServerAliveInterval=30 -l orion Awalife-CN1 cd '/home/orion/wecom-archive-poller-go' ...` |
| 远程终端：SSH 可达 | ✅ `ssh -l orion Awalife-CN1 pwd` 返回 `/home/orion`；系统 OpenSSH 配置可用 |
| 远程终端：UI | ⚠️ 当前隔离测试进程没有 PTY 权限（`posix_openpt failed` / `script: openpty` 都被沙箱拒绝），无法在此环境截图远端提示符；需在桌面 DSH 点「新建终端」做最后的目视确认 |
| 文件：图片预览 | ✅ 临时上传 PNG → 面板内联显示（棋盘底 + 阴影）；验证后已从远端删除 |
| 文件：空状态 | ✅ 本地会话显示「这个会话不在远程工作区里」；点「添加远程目录」在视图内打开与设置页同一个选择器 |
| 文件：realpath 匹配 | ✅ 会话 cwd 为 `/private/tmp/...` 而映射建在 `/tmp/...`：视图仍能正确绑定（新增 `realDir`） |
| 端口：一键转发 | ✅ 检测到远端 8080 → 点「转发」→ 本地优先同号 `localhost:8080`，状态「运行中」 |
| 端口：真实隧道 | ✅ 远端临时 `python3 -m http.server 18099`，转发后 `curl localhost:60858` 得到 `HTTP 200` 与目录列表；验证后已停止并删除远端进程 |
| 端口：检测 | ✅ `ss -H -tlnp` 解析出 22/53/…/9090，进程名正确；无 owners 时显示绑定地址（此前误把 `LISTEN` 当进程名，已修） |
| 端口：持久化 | ✅ 重启宿主后定义仍在、状态「已停止」，点启动后恢复「运行中」 |
| 端口：占用回退 | ✅ 显式本地端口被占用时行状态「失败」并给出中文提示（单测覆盖） |
| 主题 | ✅ 深/浅两套 token 下均可用；文件类型标记在浅色下改用深色调、深色下用亮色调 |
| 单元测试 | ✅ `npm test`：109 项全部通过（含文件预览、写入、remote ssh 启动器、转发解析/监听/持久化、新路由） |

截图：

![文件（深色）](shots/files-dark.png)

![端口（深色）](shots/ports-dark.png)

![端口（浅色）](shots/ports-light.png)

已知边界：图片预览只用一张临时 PNG 验证（远端仓库本身没有图片）；端口转发只用本地
`python3 -m http.server` 作为远端服务验证，未覆盖 gRPC/长连接场景。
