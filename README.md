# dsh-plugin-remote

SSH 远程工作区，**不运行远程 DSH、没有 IDE**。

在 DSH Desktop 里把一台 SSH 主机上的目录变成工作区：本地只建一个同名占位目录并注册进工作区列表，
真正的文件读写通过 `rw_*` 工具直接走 SSH 到那台机器。没有镜像同步、没有文件树、没有编辑器。

## 用法

1. 设置 → **远程主机**：添加/编辑主机（沿用系统 `ssh` 的 `~/.ssh/config`、密钥与 agent）。
2. 设置 → **远程工作区**：选一台主机 + 远端目录 → 创建工作区。
3. 侧栏出现同名工作区，在里面开会话；模型会看到「远程工作区」提示，用
   `rw_exec` / `rw_list_dir` / `rw_read_file` / `rw_write_file` / `rw_edit` / `rw_search` 操作远端。

本机的 `read` / `write` / `bash` 只看到空的占位目录，不会误改远端。

## 布局

```
$DSH_HOME/remote-workspaces/<host>-<port>/<basename>/.dsh-remote-meta.json
```

`remotePath` / `host` / `port` / `username` 存在这个元数据里；会话 cwd 落在该目录之下时，工具据此解析远端
路径（相对路径按远端工作区根解析）。

## 结构

| 文件 | 职责 |
|---|---|
| `lib/mirror.js` | 镜像目录的创建/列举/解析/删除（纯本地，可单测） |
| `lib/remote-tools.js` | `rw_*` 六个工具，路径规则 + SSH 调用 |
| `lib/main.js` | 主机池、`bindingFor(exec)`、工具注册、`system-prompt` 注入、workspaceRegistry 注册 |
| `lib/routes.js` | `/workspaces`、`/workspace`（创建/删除）等本地 HTTP 路由 |
| `lib/client.js` | 设置页「远程主机」「远程工作区」、侧栏入口 |
| `lib/pool.js` / `lib/openssh.js` / `lib/hosts.js` | SSH 连接（ssh2 与系统 openssh 两种后端） |

测试：`npm test`（110 项，含镜像目录、工具路径/执行语义、客户端注册）。
