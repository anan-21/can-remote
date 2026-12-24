# 伙伴台 · Partner Deck

**[下载伙伴台 v0.2.1 APK](https://github.com/anan-21/can-remote/releases/download/v0.2.1/PartnerDeck-v0.2.1.apk)** · Android 8.0+

用手机连自己的电脑，在伙伴墙组队、对话派活、看进度和验收。DSH、插件和 Agent 都在电脑上跑，无需云中继。

## 三步连上电脑

1. **在电脑上启动 DSH 和 host。** 先装好 DSH、Node.js 20+ 和 pnpm，给 DSH 配好模型。在仓库根目录安装插件并启动 DSH Web。

   ```sh
   git clone https://github.com/anan-21/can-remote.git
   cd can-remote
   dsh plugin --profile web add ./dsh-plugin
   dsh web
   ```

   手机和电脑连同一个可信 Wi-Fi，或各自安装 Tailscale 并加入同一个网络。另开终端，在仓库根目录运行下面的命令，把 `电脑IPv4` 换成电脑在所选网络上的 IPv4。终端会显示配对二维码。

   ```sh
   PARTNERDECK_BIND=电脑IPv4 node host/host.mjs
   ```

2. **在安卓手机上安装 APK。** 下载上方的安装包并打开安装。
3. **扫码配对。** 打开伙伴台的配对页，扫电脑终端上的二维码，也可以粘贴配对串。保持电脑上的 `dsh web` 和 host 运行。

**同一 Wi-Fi 直连是明文 HTTP。只在可信 Wi-Fi 或自己的 Tailscale 网络上使用，切勿映射到公网。配对凭据请保密，持有凭据的人可以在电脑上执行命令。** 真机扫码和跨网连接尚未验证。

## 苹果端：用 Muse

iPhone 不用装 App，用 Muse 就行。把 [Muse 端配置](docs/MUSE-SETUP.md) 里的整段复制发给自己的 Muse，它会一步步带你连上自己的电脑和 Agent，在手机上看伙伴状态、派活、查进度、验收。

## 远程批准、继续任务、聊天栏联系

Agent 卡在等批准时，不用回电脑前：任务板「等我处理」里点「允许这一次」或「拒绝」，它就接着干；做完追加一句，就接着干下一件。

也可以直接在 Muse 聊天栏里联系：说「待批准」看清单（哪个 Agent、卡什么、批准后干什么），回「批准」或「拒绝」，或说「继续 追加：补上测试」一并批准并续接下一件；「查回执 编号」能查到哪一步了。任务板和聊天栏共用同一本决定账，只认第一条决定，重复点不会重复批准。

稳定性机制见 [稳定性说明](docs/STABILITY.md)：提交幂等、三级回执、批准账本、状态过期撤绿灯。宣传视频（43 秒，含聊天栏一幕）：[muse-promo-v3c.mp4](docs/assets/muse-promo-v3c.mp4)。

诚实边界：Antigravity 的远程批准目前是受控 GUI 兜底（校验会话、卡片与按钮后点击，出现新事件才确认续跑），不是原生全自动；安卓真机扫码、跨网连接、Windows 实机仍在持续验证中，未宣称已验证。

## 电脑端补充

已有 DSH Web 在运行时，安装插件后重启 DSH Web 使插件生效。想在别的项目工作，切到项目目录再运行 `dsh web`。

在 DSH 对话中可直接调用工作台工具。要打开伙伴墙网页，使用 `dsh web` 本机终端打印的「工作台本机打开链接」。首次打开会建立浏览器会话。链接只供本人使用，插件重启后请使用终端的新链接。

直接运行 `node host/host.mjs` 会监听本机回环，适合本机测试。host 自动读取 `~/.dsh/agent-workbench/token.txt` 并认证转发。更换插件凭据路径时，在 DSH 和 host 两边设置同一个 `DSH_WORKBENCH_TOKEN_FILE`。如果用 `PARTNERDECK_HOME` 自定义 host 状态目录，也在 DSH 启动时设置相同目录，便于工作台识别并遮盖配对凭据。已有 DSH Go 可用它自带的连接方式。自行构建见[安卓构建说明](android/README.md)。

## 说一句

选「本机」和 DSH 聊，问「谁有空？」。有对应伙伴时，说「让 Codex 和 Claude 一起检查项目」，再发「查进度」。跨电脑选人用伙伴墙。或选已登记的 SSH 电脑，直接和那台机器的 Agent CLI 聊。

账本留在电脑上，保存任务与消息原文。页面和 App 展示时会遮盖识别到的凭据。云模型会收到发给它的内容。

[苹果端配置](docs/MUSE-SETUP.md) · [稳定性说明](docs/STABILITY.md) · [更新日志](CHANGELOG.md) · [插件用法](dsh-plugin/README.md) · [对话截图](docs/chat.png) · [直连协议](docs/PROTOCOL.md)
