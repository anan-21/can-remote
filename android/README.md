# 伙伴台 · Android

Android 8.0+，包名 `app.partnerdeck`。APK 通过 [Releases](https://github.com/anan-21/can-remote/releases) 分发。

## 本地构建

准备 JDK 17、Android SDK Platform 36、Build Tools 36.0.0、Bash、zip 和 OpenSSL。设置 `JAVA_HOME` 和 `ANDROID_SDK_ROOT`，在仓库根目录运行构建脚本。

```sh
./android/build.sh
```

产物为 `android/build/partnerdeck-debug.apk`。可用 `PARTNERDECK_SIGN_DIR` 指定签名目录。默认首次构建会在 `android/.signing/` 生成调试签名。覆盖升级需沿用同一签名，请私下保管该目录。

维护者可运行 `./android/build.sh --release`。脚本读取仓库外 `~/.local/share/can-remote-signing/` 下的 `partnerdeck.p12` 和 `pass`，生成 `android/build/partnerdeck-release.apk`。两个文件都缺失时回退到调试签名，产物仍为 `partnerdeck-debug.apk`。

## 连接电脑

先安装 0.5.1 插件并启动 DSH Web，再按[首页的连接步骤](../README.md)启动 0.2.1 host。手机和电脑在同一可信 Wi-Fi 下可以扫码。跨网时，两端需单独安装 Tailscale 并登录同一账号，在 App 粘贴终端的配对串。

扫码使用随仓库提供的 ZXing Core 3.5.3，见 [Apache 2.0 许可](libs/ZXING-LICENSE.txt) 和[来源说明](libs/ZXING-NOTICE.txt)。[直连协议](../docs/PROTOCOL.md)
