# dsh-plugin-remote

把 SSH 主机上的目录映射成 DSH 工作区：**没有远端 DSH、没有镜像同步、没有 IDE**。
本地只保留一个空的路径映射，文件读写、搜索和执行都通过 `rw_*` 工具走 SSH/SFTP 直达远端。

![远程工作区设置（浅色）](docs/shots/settings-light.png)

![远程目录选择](docs/shots/picker-remote.png)

## 安装

```sh
dsh plugin --profile web add dsh-plugin-remote
```

安装或升级后重启 DSH，刷新页面。设置里会出现「远程工作区」。

## 三步开始

1. **添加机器**：设置 → 远程工作区 → 添加机器。可以直接从 `~/.ssh/config` 导入别名
   （密钥、端口、跳板机随配置生效），也可以新填主机与密码/私钥。
2. **添加远程目录**：点「添加远程目录」，或者在侧栏「添加工作区」里选「远程」。
   选择主机和远端目录，本地会创建一个同名映射目录并登记为工作区。
3. **开始工作**：在工作区里开会话，Agent 用
   `rw_exec` / `rw_list_dir` / `rw_read_file` / `rw_write_file` / `rw_edit` / `rw_search`
   直接操作远端。本机的 `read` / `write` / `bash` 只会看到空映射，不会误改远端。

「添加远程目录」也接入了 DSH 自己的目录选择流程：侧栏「添加工作区」、空白页的工作区选择器、
其他插件里的 `workspace.picker` 都会打开同一个「本机 / 远程」对话框。本机标签页可以使用系统
目录选择器（宿主支持时），或内置的本机目录浏览。

会话输入框里的 `@` 也走远端：远程工作区的会话不再读空映射，而是通过 SFTP 有界遍历远端目录，
候选是 workspace 相对路径（如 `cmd/server/main.go`），模型可以直接用 `rw_read_file` 打开。

## 管理工作区与会话

设置 → 远程工作区 里每台机器下列出它映射的工作区：

- **打开**：在当前工作区打开（或复用）一个会话。
- **+ 会话**：新建一个会话并直接打开。
- **会话列表**：工作区下显示会话标题、运行状态和最后活动时间；点一行打开，悬停可归档。
  不是由插件登记时创建的旧会话，只要 cwd 落在同一个映射目录里，也会被列出来。
- **删除工作区**：删除本地映射和 DSH 里的工作区登记，远端目录不动。会话日志保留，但不再显示。
- **删除机器**：只删除本机保存的凭据；已有映射仍可通过 `~/.ssh/config` 连接。

侧栏里的远程会话会在行首显示一个监控器标记，悬停/标题栏显示 `user@host:port` 与远端路径。
空白会话（还没有任何消息）按 DSH 的规则不显示行首装饰。

## 布局与数据

```
$DSH_HOME/dsh-plugin-remote/
  hosts.json      机器清单（0600；密码只保存在本机）
  recent.json     每台机器最近使用的远端目录
  known_hosts.json
$DSH_HOME/remote-workspaces/<host>-<port>/<basename>/
  .dsh-remote-meta.json   host / port / user / hostId / remotePath / title
```

映射目录是空的：它只负责让 DSH 有一个真实目录可以登记为工作区。会话 cwd 落在映射下时，
`rw_*` 工具通过元数据把相对路径解析到远端根；嵌套映射以最深的一层为准。

## 工具

| 工具 | 作用 |
|---|---|
| `rw_list_dir` | 列远端目录（类型、大小、时间） |
| `rw_read_file` | 分页读取远端文本 |
| `rw_write_file` | 写远端文件（原子替换） |
| `rw_edit` | 按唯一片段替换远端文件 |
| `rw_exec` | 在远端工作区执行命令，返回 stdout/stderr/exit code |
| `rw_search` | 在远端递归搜索文件内容 |

工具只对 cwd 位于远程映射里的会话生效；本地会话会得到明确拒绝。系统提示会告诉模型
「本地是空映射，远端只能用 rw_* 操作」。

## 边界

- 不做远端 DSH、不做运行时推送、不做端口转发、不做文件树/编辑器/搜索面板/Git 面板/终端。
- 不写 `PATH`、不改 `~/.zshrc`/`~/.bashrc`；SSH 与 SFTP 都由 DSH 宿主进程主动连出。
- 远端不开入站端口。
- 密码保存在本机 `hosts.json`（0600）；主机指纹默认 `accept-new`，可在机器编辑页改成 `verify`。
- v1 面向 POSIX 远端（Linux/macOS）；Windows 远端的路径语义尚未适配。
- 本地映射不缓存文件内容：远程会话的 `@` 走远端列举，但本地 grep / read 仍然看不到远端文件；请用 `rw_*`。

## 开发

```sh
npm test
```

测试覆盖：机器注册表、最近目录、镜像映射、SFTP 目录浏览、`rw_*` 工具语义、本地路由、
客户端注册与目录选择流程。手动验证记录见 [docs/e2e.md](docs/e2e.md)，模块说明见
[docs/architecture.md](docs/architecture.md)。
