# 伙伴台 App 与 host · 协议 v1

仅适用于安卓直连。DSH 插件独立运行，两者各自保存任务。

## 配对

host 默认在所有 IPv4 网卡的 3088 端口提供明文 HTTP。持有配对串的人可以运行本机命令。只在可信网络或自己的 Tailscale 网络使用，勿开放公网端口。

```text
partnerdeck://pair?host=<电脑地址>&port=3088&token=<本地生成的令牌>&name=<电脑名>
```

查询值使用 URL 编码。令牌首次启动时在本机随机生成，之后复用。二维码对应首个地址，六位码仅供核对。App 先请求 ping，再用完整令牌请求 state。认证成功后按电脑保存连接。

## HTTP API

使用 UTF-8 JSON。仅 ping 公开，其余请求带 `Authorization: Bearer <令牌>`。失败返回 HTTP 错误码及 `{ok:false,error}`，认证失败返回 401。

| 方法与路径 | 请求与结果 |
| --- | --- |
| GET /api/ping | 返回 `{ok,name,version,time}` |
| GET /api/state | 读取全量快照 |
| POST /api/probe | 重新探测，返回快照 |
| POST /api/teams | `{title,branches:[{partner_id,task}]}`，立即返回 `{ok,team}`，后台执行 |
| POST /api/teams/:id/append | `{text}`，追加记账，只有排队分支会收到 |
| POST /api/teams/:id/stop | 取消排队并尝试停止进程，远端结果见 `stop_note` |
| POST /api/teams/:id/accept | 对已交付任务记验收，不启动模型 |
| POST /api/agents | `{id,label,command:[...]}`，参数中的 `{prompt}` 替换为任务，省略则走标准输入 |
| POST /api/machines | `{name,ssh_target,port?,key_path?}`，登记 SSH 电脑，只存密钥路径 |
| DELETE /api/machines/:id | 移除登记，仍有任务时返回 409 |

## 状态快照

App 前台每 2.4 秒读取一次，以 `generated_at` 识别新快照。断线时显示上次成功时间。快照还包含 `host`、`machines`、`partners`、`teams` 和可选的 `warning`。

- 伙伴含 `id,label,machine,machine_id,status,reason,can_dispatch,checked_at`。状态为 `idle`、`busy`、`unavailable`、`offline`、`unknown` 或 `unconfigured`。选人看 `can_dispatch`，同一伙伴串行，不同伙伴并行。
- 小组含 `id,title,status,created_at,branches,appends`。状态为 `running`、`delivered`、`accepted`、`stopped` 或 `failed`。
- 分支含 `partner_id,label,machine,task,status,output_tail,started_at,ended_at`。状态为 `queued`、`running`、`done`、`failed` 或 `stopped`。

中继仅预留设计。未来由 host 主动长连中继，App 沿用原路径，通过 `X-Relay-Host` 选择电脑。
