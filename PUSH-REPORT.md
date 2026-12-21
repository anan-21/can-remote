# can-remote 发布报告

本地 `main` 已准备好。当前会话的各条建仓通道均不可用，目标仓库仍返回 HTTP 404，本次未建仓或推送。[GitHub 目标仓库](https://github.com/anan-21/can-remote)

## 建仓和推送实测

| 通道 | 结果 |
| --- | --- |
| GitHub 连接器和 MCP | 插件目录显示 GitHub 连接器未安装，其工具清单没有建仓接口。当前会话及本机 Codex 配置无可用于建仓的 GitHub MCP。 |
| GitHub CLI | `gh api user` 和 `gh repo create anan-21/can-remote --public` 均退出 1，返回 `HTTP 401 Bad credentials`。指定 `anan-21` 也无法取得可用凭据。 |
| Git HTTPS 与 macOS 钥匙串 | 对 GitHub 主机和目标路径运行非交互式 `git credential fill`，均退出 128，无可用凭据。系统 Git 凭据助手读取钥匙串返回 `-25308`。禁用交互后，macOS Security 框架读取对应条目返回 `-25293`。 |
| GitHub 网页 | 浏览器访问服务返回 `The browser access host is unavailable`。直接选取 Mac 上的 Chrome 和 Safari，分别返回 `Computer Use was not approved to use Google Chrome` 和 `Computer Use was not approved to use Safari`。 |
| Git SSH | `ssh -T git@github.com` 确认认证为 `anan-21`。对目标运行 `git ls-remote` 和 `git push --dry-run` 均退出 128，返回 `Repository not found`。 |

GitHub 支持通过已登录的网页会话或具备权限的 REST 凭据创建公开空仓。SSH 认证成功后可用普通 Git push 推送到已建仓库。[网页建仓文档](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-new-repository) [REST 建仓文档](https://docs.github.com/en/rest/repos/repos#create-a-repository-for-the-authenticated-user) [SSH 认证文档](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/testing-your-ssh-connection)

## 本地发布检查

- 改写前核实 `backup-pre-can-remote` 指向 `f359c20`。改写原有 5 个提交的作者和提交者，保留提交日期、说明和文件树。`main` 上的提交统一使用 `anan-21` 和 `260335541+anan-21@users.noreply.github.com`。备份仍指向原提交。
- README 已改用 `https://github.com/anan-21/can-remote.git`，进入 `can-remote` 目录。APK 描述为待发布，可按仓库指引自行构建。插件版本为 `0.5.1`，Host 和 Android App 版本为 `0.2.1`。
- 脱敏复扫覆盖 `main` 的 7 个提交、39 个跟踪路径和 68 个历史文件版本，并检查了 JAR 内的 332 个条目及截图 OCR 的 23 行。个人标识、机器标识、真实环境地址、私人邮箱、实际密钥和令牌均为零命中。保留指定的 GitHub 公开身份、公开项目链接、回环及示例地址和生成私钥的 PEM 模板。插件自带的 `sanitize-check` 也通过。
- `node dsh-plugin/test/smoke.mjs` 复跑通过，14 项检查，退出码 0，输出 `SMOKE OK`。此前一次复跑退出码为 1，原因未确定。`node host/test/smoke.mjs` 复跑通过，3 项检查，退出码 0，输出 `HOST SMOKE OK`。冒烟使用临时状态和回环监听。
