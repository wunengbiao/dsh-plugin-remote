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
| 单元测试 | ✅ `npm test`：69 项全部通过 |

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
