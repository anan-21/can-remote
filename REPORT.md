# Partner Deck 交付记录

2026-12-20 · 本地 Git 仓库，分支 `main`。DSH 插件与安卓直连两条路径均在全新本地克隆中完成派活和验收。无远程仓库，未推送。

## 克隆后怎么用

拿到仓库地址后用 `git clone <仓库地址> partner-deck`。下面两组命令各自从克隆目录的上一级开始。

**DSH**　准备 DSH、Node.js 20+、pnpm。实测 Node 24.14.0、pnpm 11.14.0、DSH 0.1.5-rc.2。

```sh
cd partner-deck
dsh plugin --profile web add ./dsh-plugin
```

从仓库根目录执行 add，路径相对当前目录解析。进入插件目录再照抄会多找一层。本次 pnpm 将本地插件链接进 profile，请保留克隆目录。停止原来的 Web 进程后，在原工作目录重新运行下方命令。

```sh
dsh web
```

问「谁有空？」或打开 [工作台](http://127.0.0.1:3087/)，按指引添加电脑或选择「只有这台」，组队、收结果、点「通过」。

**安卓**　APK 待发 Releases，当前可按[构建说明](android/README.md)运行 `./android/build.sh` 后安装。电脑使用 Node.js 20+。

```sh
cd partner-deck
node host/host.mjs
```

手机与电脑连同一可信 Wi-Fi 时直接扫终端二维码。跨网时两端分别安装 Tailscale，登录同一账号，粘贴终端对应的配对串。Tailscale 是独立软件。勿共享配对串，勿开放公网端口。

## 内容与修正

- `dsh-plugin/` 基于 0.4.0，保留源码、语言包、工具和测试。根目录沿用插件的 MIT 许可。
- `host/host.mjs` 单文件直连服务，`android/` 含源码及 ZXing 依赖和许可，`docs/PROTOCOL.md` 为直连协议。两种入口独立记账。
- Codex 探测补了 `login status`。明确未登录显示不可用，证据不足显示未知，两者都不标可接活。探测不保留原始登录响应。
- 远端首次连通才记 `last_online_at`。离线登记保持待连通，曾连通过的机器暂时离线不重置进度。单机用户可主动跳过。
- 状态汇报将未配置伙伴合并成计数，去掉空闲和可接活的重复描述。三份 README 分别保留入口、插件用法、安卓构建。
- 原插件只到待验收。补了页面「通过」、`workbench_accept` 和 `POST /api/teams/:id/accept`，验收只记账，不重新执行。

## 冒烟证据

在全新临时目录用 `git clone --quiet --no-local "$PWD" "$LAB/partner-deck"` 克隆本地仓库。以下命令在克隆根目录运行。测试使用临时 HOME、DSH_HOME、工作台状态目录和空 CLI 配置。未使用原有 profile，未连接真实远程电脑。

| 路径 | 实测结果 |
| --- | --- |
| `dsh plugin --profile web add ./dsh-plugin` | 创建隔离 web profile，pnpm 链接成功。`dsh --profile web --dump-config` 出现 dsh-agent-workbench 层。 |
| `dsh web --no-open --host 127.0.0.1 --port 0` | 真实 DSH 加载插件，工作台另用临时端口。页面及状态 API 正常，8 位内置伙伴，指引 1/3。Codex 返回登录未确认、不可接活。 |
| DSH 工作台 API | 选择只有这台，登记两个本机回声伙伴，均回传 `DECK_DSH_OK`。小组从 running 到 done/awaiting_acceptance，验收后账本为 accepted，指引 3/3。 |
| `node dsh-plugin/test/smoke.mjs` | SMOKE OK。覆盖登录三态、未配置汇总、离线未勾选、曾连通保留进度、追加、叫停和模拟 SSH。 |
| `node host/host.mjs` | 在临时终端读到配对串和二维码，随机令牌文件权限 600。模拟手机用配对串令牌访问本机，ping 正常，无令牌 state 为 401，鉴权后看到 4 个伙伴。回声返回 `DECK_HOST_OK`，running → delivered → accepted，已落盘。 |

测试服务已停止。本轮验证到插件工具和 HTTP 接口。未调用付费模型验证对话触发，未在远程真机运行加入代码，未用安卓真机扫码或跨网实测。

## 脱敏与发布

提交前运行 `node dsh-plugin/scripts/sanitize-check.mjs`，并核对工作树和暂存区全部 32 个文件及 ZXing JAR 内 332 项。检查文件名、个人标识、机器名、个人路径、域名、邮箱、网络地址、密钥材料和令牌形态，**命中 0 项**。监听及回环常量属于程序地址。Git 提交元数据使用中性占位身份，源码未写入邮箱。

未纳入 APK、插件压缩包、签名文件、账本、配对令牌或 node_modules。插件加入密钥、host 令牌和安卓调试签名分别由使用者首次使用相关功能时在本地生成。

推送前还需完成以下工作。

1. 换成维护者的公开提交身份，并用 `git commit --amend --reset-author --no-edit` 更新首次提交。
2. 由维护者创建远程仓库，添加远程地址并推送 `main`。
3. 选定持续维护的签名，验证安卓真机扫码、跨网和目标系统 SSH 加入后，发布 APK 并补上 Releases 链接。
