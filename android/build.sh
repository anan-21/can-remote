#!/usr/bin/env bash
# Build with JDK 17 and the Android SDK. No Gradle service or network is needed.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"
MAIN="$ROOT/app/src/main"
OUT="$ROOT/build"
SIGN="${PARTNERDECK_SIGN_DIR:-$ROOT/.signing}"
RELEASE_SIGN="$HOME/.local/share/can-remote-signing"
SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/Library/Android/sdk}}"
TOOLS="$SDK/build-tools/${BUILD_TOOLS_VERSION:-36.0.0}"
PLATFORM="$SDK/platforms/android-36/android.jar"
ZX="$ROOT/libs/zxing-core-3.5.3.jar"
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != --release ) ]]; then
    echo "用法：./android/build.sh [--release]" >&2
    exit 1
fi
KEYSTORE="$SIGN/debug.p12"
PASSWORD_FILE="$SIGN/pass"
KEY_ALIAS=partnerdeck-debug
APK_NAME=partnerdeck-debug.apk
if [[ "${1:-}" == --release ]]; then
    if [[ -f "$RELEASE_SIGN/partnerdeck.p12" && -f "$RELEASE_SIGN/pass" ]]; then
        KEYSTORE="$RELEASE_SIGN/partnerdeck.p12"
        PASSWORD_FILE="$RELEASE_SIGN/pass"
        KEY_ALIAS=partnerdeck
        APK_NAME=partnerdeck-release.apk
    elif [[ ! -e "$RELEASE_SIGN/partnerdeck.p12" && ! -e "$RELEASE_SIGN/pass" ]]; then
        echo "未找到本机发布签名，改用调试签名。" >&2
    else
        echo "本机发布签名不完整，请检查 keystore 和密码文件。" >&2
        exit 1
    fi
fi
if [[ -z "${JAVA_HOME:-}" && -x /usr/libexec/java_home ]]; then
    export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
fi
if [[ -n "${JAVA_HOME:-}" ]]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
if [[ ! -f "$PLATFORM" || ! -x "$TOOLS/aapt2" ]]; then
    echo "请配置 ANDROID_SDK_ROOT，安装 Android 36 平台和 build-tools 36.0.0" >&2
    exit 1
fi
mkdir -p "$OUT"
TMP="$(mktemp -d "$OUT/build.XXXXXXXX")"
trap 'rm -rf -- "$TMP"' EXIT
mkdir "$TMP"/{classes,gen,dex}
"$TOOLS/aapt2" compile --dir "$MAIN/res" -o "$TMP/res.zip"
"$TOOLS/aapt2" link -I "$PLATFORM" --manifest "$MAIN/AndroidManifest.xml" \
    --rename-manifest-package "${APPLICATION_ID:-app.partnerdeck}" \
    --java "$TMP/gen" -A "$MAIN/assets" -o "$TMP/base.apk" "$TMP/res.zip"
javac -encoding UTF-8 --release 8 -classpath "$PLATFORM:$ZX" \
    -d "$TMP/classes" "$MAIN/java/app/partnerdeck/"*.java "$TMP/gen/app/partnerdeck/R.java"
jar cf "$TMP/app.jar" -C "$TMP/classes" .
"$TOOLS/d8" --min-api 26 --lib "$PLATFORM" --output "$TMP/dex" "$TMP/app.jar" "$ZX"
(cd "$TMP/dex" && zip -q -0 "$TMP/base.apk" classes*.dex)
mkdir -p "$TMP/META-INF"
cp "$ROOT/libs/ZXING-LICENSE.txt" "$ROOT/libs/ZXING-NOTICE.txt" "$TMP/META-INF"
(cd "$TMP" && zip -q base.apk META-INF/*.txt)
"$TOOLS/zipalign" -f 4 "$TMP/base.apk" "$TMP/aligned.apk"

# Each checkout owns its local debug identity. Keep it to install later updates.
if [[ "$KEY_ALIAS" == partnerdeck-debug && ! -e "$KEYSTORE" ]]; then
    (
        umask 077
        mkdir -p "$SIGN"
        if [[ ! -s "$PASSWORD_FILE" ]]; then openssl rand -hex 18 > "$PASSWORD_FILE"; fi
        keytool -genkeypair -alias "$KEY_ALIAS" -keyalg RSA -keysize 2048 \
            -storetype PKCS12 -keystore "$KEYSTORE" -storepass:file "$PASSWORD_FILE" \
            -validity 10000 -dname 'CN=Partner Deck Debug,O=Android,C=CN' -noprompt
    )
fi
"$TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass "file:$PASSWORD_FILE" \
    --ks-key-alias "$KEY_ALIAS" --v4-signing-enabled false \
    --out "$TMP/$APK_NAME" "$TMP/aligned.apk"
mv "$TMP/$APK_NAME" "$OUT/$APK_NAME"
printf 'APK → %s\n' "$OUT/$APK_NAME"

