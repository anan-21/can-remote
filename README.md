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

在 DSH 对话中可直接调用工作台工具。要打开伙伴墙网页，点击或复制 `dsh web` 本机终端打印的完整「工作台页面」链接。首次打开会建立浏览器会话。链接只供本人使用，插件重启后请使用终端的新链接。

手机装伙伴台 APK（Releases 待发布，可自行构建）。电脑另开终端，在仓库根目录启动 host。默认只监听本机回环，适合本机测试。

```sh
node host/host.mjs
```

连实体手机时，在电脑和手机加入自己的 Tailscale 网络，把 `$PAIR_IP` 设为电脑的 Tailscale IPv4。也可以在可信私有 Wi-Fi 上将它设为电脑的该网卡 IPv4。host 只监听指定地址。在本机终端启动后，用手机扫终端二维码或粘贴配对串。

```sh
PARTNERDECK_BIND="$PAIR_IP" node host/host.mjs
```

**host 保留原有明文 HTTP 配对协议。只在自己的 Tailscale 网络或可信私有 Wi-Fi 上使用，切勿映射到公网。同一 Wi-Fi 上其他设备可能读到配对凭据，持有凭据即可在电脑上执行命令。** Tailscale 需单独安装，设备间流量由 WireGuard 加密。[Tailscale 加密说明](https://tailscale.com/docs/concepts/tailscale-encryption)

host 自动读取 `~/.dsh/agent-workbench/token.txt` 并认证转发。更换插件凭据路径时，在 DSH 和 host 两边设置同一个 `DSH_WORKBENCH_TOKEN_FILE`。如果用 `PARTNERDECK_HOME` 自定义 host 状态目录，也在 DSH 启动时设置相同目录，便于工作台识别并遮盖对应配对凭据。已有 DSH Go 可用它自带的连接方式。构建伙伴台 APK 见[安卓构建说明](android/README.md)。

## 说一句

选「本机」和 DSH 聊，问「谁有空？」。有对应伙伴时，说「让 Codex 和 Claude 一起检查项目」，再发「查进度」。跨电脑选人用伙伴墙。或选已登记的 SSH 电脑，直接和那台机器的 Agent CLI 聊。

账本留在电脑上，保存任务与消息原文。页面和 App 展示时会遮盖识别到的凭据。云模型会收到发给它的内容。

[插件用法](dsh-plugin/README.md) · [对话截图](docs/chat.png) · [直连协议](docs/PROTOCOL.md)
