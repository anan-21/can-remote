# 伙伴台 App 与 host · 协议 v1

App 0.2.1 → host 0.2.1 → 同一电脑的 DSH 插件 0.5.1。任务标题、分工、备注与消息原文写入插件账本，展示时遮盖识别到的凭据。旧版 host 独立保存的任务不会自动导入。

host 只向本机回环端口 3087 转发指定请求。插件与 host 的 `DSH_WORKBENCH_PORT` 需一致。host 使用 `~/.dsh/agent-workbench/token.txt` 中的插件凭据转发，使用自定义路径时，在两端设置 `DSH_WORKBENCH_TOKEN_FILE`。插件未就绪时 ping 仍可用，state 返回 503。

## 配对

host 默认在 `127.0.0.1:3088` 提供 HTTP。实体手机连接时，通过 `PARTNERDECK_BIND` 显式绑定电脑的一个可信 Wi-Fi 或 Tailscale IPv4。持有配对串的人可以运行本机命令。**可信 Wi-Fi 直连仍为明文，切勿映射到公网。**

```text
partnerdeck://pair?host=<电脑地址>&port=3088&token=<本地生成的令牌>&name=<电脑名>
```

查询值使用 URL 编码。令牌首次启动时在本机随机生成，之后复用。二维码对应首个地址，六位码仅供核对。App 先请求 ping，再用完整令牌请求 state。认证成功后按电脑保存连接。

## HTTP API

使用 UTF-8 JSON。仅 ping 公开，其余请求带 `Authorization: Bearer <令牌>`。失败返回 HTTP 错误码及 `{ok:false,error}`，认证失败返回 401。连续失败后暂缓验证该来源的凭据，返回 429 和 `Retry-After`。

| 方法与路径 | 请求与结果 |
| --- | --- |
| GET /api/ping | 返回 `{ok,version}` |
| GET /api/state | 读取全量快照 |
| POST /api/chat | `{text,machine_id?}`，最多 4000 字，返回 `{ok,chat}`，从 state 取后续回复 |
| POST /api/probe | 重新探测，返回快照 |
| POST /api/teams | `{title,branches:[{partner_id,task}]}`，立即返回 `{ok,team}`，后台执行 |
| POST /api/teams/:id/append | `{text}`，只记备注，运行中不插入，不触发重派 |
| POST /api/teams/:id/stop | 取消排队并尝试停止进程，远端结果见 `stop_note` |
| POST /api/teams/:id/accept | 对已交付任务记验收，不启动模型 |
| POST /api/agents | `{id,label,command:[...]}`，参数中的 `{prompt}` 替换为任务，省略则走标准输入 |
| POST /api/machines | `{name,ssh_target,port?,key_path?}`，登记 SSH 电脑，只存密钥路径 |
| DELETE /api/machines/:id | 移除登记，仍有任务时返回 409 |

## 对话

`machine_id` 为空时使用本机 DSH Web 会话，同一插件下的手机共享一个本机会话。选已登记的 SSH 电脑时，调用该机可用的 Agent CLI，附上该机同一后端最近六轮成功对话。离线不转到本机。

`chat` 包含本机的 `backend,available,reason`，按机器 ID 索引的 `backends` 和最近消息 `messages`。消息包含 `id,role,machine_id,text,at,status,backend`。按机器筛选并按消息 ID 更新。回复从 `running` 变为 `done` 或 `failed`。

「谁有空」「查进度」直接读账本。「让初稿和校对一起整理周报」或 `/组队 draft,review 整理周报` 指定当前机器的伙伴，通过插件工具派活。跨机混选用 `POST /api/teams`。

## 状态快照

App 前台每 2.4 秒读取一次，以 `generated_at` 识别新快照。断线时显示上次成功时间。快照还包含 `host`、`machines`、`partners`、`teams` 和 `chat`。

- 伙伴含 `id,label,machine,machine_id,status,reason,can_dispatch,checked_at`。状态为 `idle`、`busy`、`unavailable`、`offline`、`unknown` 或 `unconfigured`。选人看 `can_dispatch`，同一伙伴串行，不同伙伴并行。
- 小组含 `id,title,status,created_at,branches,appends`。状态为 `running`、`delivered`、`accepted`、`stopped` 或 `failed`。
- 分支含 `partner_id,label,machine,task,status,output_tail,started_at,ended_at`。状态为 `queued`、`running`、`done`、`failed` 或 `stopped`。

中继仅预留设计。未来由 host 主动长连中继，App 沿用原路径，通过 `X-Relay-Host` 选择电脑。
