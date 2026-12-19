# Partner Deck · 伙伴台

把自己电脑上的 Agent 拉进同一组，派任务、看进度、验收。选一种入口就能用，两条路各自记账。

## 在 DSH 里用

准备 DSH、Node.js 20+ 和 pnpm。按所装 DSH 与 pnpm 的要求选择 Node 版本，pnpm 11 需要 22.13+。

在克隆后的**仓库根目录**执行一条命令。这里是插件的父目录，别先进入 `dsh-plugin/`，否则相对路径会指错。

```sh
dsh plugin --profile web add ./dsh-plugin
```

重启 DSH（`dsh web`）。在对话里问「谁有空？」，或打开 [本机工作台](http://127.0.0.1:3087/)。插件会探测伙伴，引导你添加电脑或跳过，然后组队。[插件用法](dsh-plugin/README.md)

## 在安卓上用

1. 手机安装伙伴台 APK。Releases 下载入口待发布，目前可[从源码构建](android/README.md)。
2. 电脑装 Node.js 20+，在仓库根目录运行 `node host/host.mjs`。
3. 同一可信 Wi-Fi 直接扫码，不用装 Tailscale。跨网时在手机和电脑**单独安装 Tailscale**，两端登录同一账号，再在伙伴台粘贴终端的 Tailscale 配对串。

安卓路线无需 DSH。配对串可授权电脑执行命令，请保密。直连用明文 HTTP，勿把 3088 端口暴露到公网。[直连协议](docs/PROTOCOL.md)
