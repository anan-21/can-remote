# 伙伴台对话实测

2026-12-20 · 全新克隆 `f939b8b` · 使用手机同款 HTTP API。

| 发给电脑的原文 | 回复原文 | 回复来源 |
| --- | --- | --- |
| 这次对话的代号是青柠。请只回复这个代号。 | 青柠 | DSH |
| What was the code name we chose | 青柠 | DSH 同一会话 |
| 让初稿和校对一起整理周报 | 已派给 初稿、校对 · 整理周报 | 伙伴台组队工具 |
| 查进度 | 整理周报 · 2/2 · 待验收 | 伙伴台账本 |

前两条经 `POST /api/chat` 送到 DSH Web 的 `sessionController`，由本机 MLX 运行 Qwen2.5-0.5B-Instruct 4-bit。轮询 `GET /api/state`，两次回复均为 `backend=DSH`、`status=done`。第二次提问没有给出代号。

后两条由插件直接处理。初稿和校对各运行一个本地 Node 回声进程，都收到了「整理周报」。两分支均为 `done`，手机端小组为 `delivered`。调用 `POST /api/teams/:id/accept` 后，host 和插件返回同一组 ID，状态分别为 `accepted` 和 `done/accepted`。这一步验证派活与验收，不评价周报质量。

## 安卓界面

[本轮较早的模拟器截图](chat.png)使用演示电脑名 Studio。截图和上表是两次独立运行。上表来自重新克隆后的 API 冒烟。
