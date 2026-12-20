# 伙伴台 · 第二轮交付

2026-12-20 · 本地 `main` · 第一轮 `65b5024` 保留，第二轮实现与冒烟版本 **`f939b8b`**。证据与本报告随后单独提交，可用 `git log -1 --format=%h -- REPORT.md` 查回收提交。未建远程，未推送。

## README 旅程原文

git clone → 电脑装 DSH 插件 → 手机用伙伴台或 DSH Go 连回电脑 → 对话派活，在伙伴墙组队、看进度、验收。

先装好 DSH、Node.js 20+ 和 pnpm，给 DSH 配好模型。把 `$REPO_URL` 换成仓库地址。

```sh
git clone "$REPO_URL" partner-deck
cd partner-deck
dsh plugin --profile web add ./dsh-plugin
dsh web
```

在**仓库根目录**装插件，别先进入 `dsh-plugin/`。已开 DSH Web 就重启它。想在别的项目工作，切到项目目录再运行 `dsh web`。

手机装伙伴台 APK（Releases 待发布，可[自行构建](android/README.md)）。电脑另开终端，在仓库根目录启动 host。

```sh
node host/host.mjs
```

手机扫终端二维码。已有 DSH Go 就用它自带的连接方式，免开 host。伙伴墙在伙伴台里。

同一可信 Wi-Fi 直接连。跨网请在手机和电脑**单独安装 Tailscale，登录同一账号**。它不在 App 内。伙伴台可粘贴终端的 Tailscale 配对串。

## 第二轮改动

- 安卓和 host 为 0.2.0。手机默认打开对话，顶部切配对电脑，输入框旁选执行机器。伙伴墙支持跨机组队、看分工、追加备注、叫停和验收。[APK 构建](android/README.md)产物在 `android/build/partnerdeck-debug.apk`，不进 Git。
- `host/host.mjs` 负责配对和转发。[直连协议](docs/PROTOCOL.md)新增 `/api/chat`。手机和 DSH 共用插件账本。旧版独立 host 的历史未迁移。
- `dsh-plugin/chat.mjs` 通过 DSH Web 的 `sessionController` 创建并续接手机专属会话。点名组队调用 `workbench_create_team`，查进度直接读账本。选 SSH 电脑时由该机 Agent CLI 回答，不回落到本机。
- **旧插件包 0.4.0 含 Codex 未登录却显示空闲的问题，已作废，请勿分发。** 0.5.0 源码包含修复。`dsh-plugin/index.mjs` 探测 `codex login status`，明确未登录标不可用，无法确认标未知。第一轮源码已有此修复，本轮统一版本号。

## 实测与证据

从仓库根目录执行 `git clone --quiet --no-local "$PWD" "$LAB/partner-deck"`，在全新克隆中用临时 HOME、web profile、账本、工作区和端口测试。Node 24.14.0、pnpm 11.14.0、DSH 0.1.5-rc.2。未使用日常 profile 或远程设备。

1. `dsh plugin --profile web add ./dsh-plugin` 退出码 0。后台运行 `dsh web --no-open --host 127.0.0.1 --port "$WEB_PORT"`，插件加载成功。
2. `node host/host.mjs` 启动成功。API 客户端在内存解析终端配对串，走本机回环。ping 200，未认证 state 401，配对后 state 200。
3. 手机 API 发「这次对话的代号是青柠。请只回复这个代号。」和「What was the code name we chose」，DSH 接本地 MLX 的 Qwen2.5-0.5B-Instruct，两次回复原文都是 **青柠**。
4. 对话派给两个本机回声伙伴，原文「已派给 初稿、校对 · 整理周报」「整理周报 · 2/2 · 待验收」。通过后 host 和插件的任务 ID 一致，均已验收。测试服务已停止。

[逐条原文](docs/CHAT-SMOKE.md) · [早先的安卓模拟器截图](docs/chat.png)。本次克隆验证走 API。未实测 DSH Go、安卓真机扫码、跨网或 SSH 真机对话。

## 脱敏与发布

`node dsh-plugin/scripts/sanitize-check.mjs` 通过。全仓 35 个跟踪文件逐一比对暂存区与工作树，并扫描 ZXing JAR 内 332 项及本地调试 APK 内 14 项。人工核对新增对话源码、截图和实测记录。个人标识、机器名、个人路径、私有域名、实际设备 IP、邮箱、密钥材料及令牌 **0 命中**。监听和回环常量保留。Git 元数据使用中性占位身份。

配对令牌、加入电脑用的 SSH 密钥和安卓调试签名按需在使用者本机生成。仓库不含私有配置、账本、安装包或签名文件。

推送前还剩两步，发布 APK 另一步。

1. 确定仓库名和公开提交身份，统一替换本地历史中的占位身份，保留实现与证据的对应关系。
2. 经授权创建远程仓库，添加远程地址，推送 `main`。
3. 发布 APK 前固定签名并验证真机扫码和跨网连接，上传 Releases，补下载链接。
