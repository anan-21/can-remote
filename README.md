# 伙伴台 · Partner Deck

像用 Muse 一样在手机上对话派活，服务器就是你自己的电脑。DSH、插件和 Agent 都在电脑上跑，无需云中继。

git clone → 电脑装 DSH 插件 → 手机用伙伴台或 DSH Go 连回电脑 → 对话派活，在伙伴墙组队、看进度、验收。

## 连上电脑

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

## 说一句

选「本机」和 DSH 聊，问「谁有空？」。有对应伙伴时，说「让 Codex 和 Claude 一起检查项目」，再发「查进度」。跨电脑选人用伙伴墙。或选已登记的 SSH 电脑，直接和那台机器的 Agent CLI 聊。

账本留在电脑上。云模型会收到发给它的内容。配对串能授权执行命令，请保密，勿将明文 HTTP 端口暴露到公网。

[插件用法](dsh-plugin/README.md) · [对话截图](docs/chat.png) · [直连协议](docs/PROTOCOL.md)
