#!/usr/bin/env bash
# Build with JDK 17 and the Android SDK. No Gradle service or network is needed.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"
MAIN="$ROOT/app/src/main"
OUT="$ROOT/build"
SIGN="${PARTNERDECK_SIGN_DIR:-$ROOT/.signing}"
SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/Library/Android/sdk}}"
TOOLS="$SDK/build-tools/${BUILD_TOOLS_VERSION:-36.0.0}"
PLATFORM="$SDK/platforms/android-36/android.jar"
ZX="$ROOT/libs/zxing-core-3.5.3.jar"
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
(
    umask 077
    mkdir -p "$SIGN"
    if [[ ! -e "$SIGN/debug.p12" ]]; then
        if [[ ! -s "$SIGN/pass" ]]; then openssl rand -hex 18 > "$SIGN/pass"; fi
        keytool -genkeypair -alias partnerdeck-debug -keyalg RSA -keysize 2048 \
            -storetype PKCS12 -keystore "$SIGN/debug.p12" -storepass:file "$SIGN/pass" \
            -validity 10000 -dname 'CN=Partner Deck Debug,O=Android,C=CN' -noprompt
    fi
)
"$TOOLS/apksigner" sign --ks "$SIGN/debug.p12" --ks-pass "file:$SIGN/pass" \
    --ks-key-alias partnerdeck-debug --v4-signing-enabled false \
    --out "$TMP/partnerdeck-debug.apk" "$TMP/aligned.apk"
mv "$TMP/partnerdeck-debug.apk" "$OUT/partnerdeck-debug.apk"
printf 'APK → %s\n' "$OUT/partnerdeck-debug.apk"

