package app.partnerdeck;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.Iterator;
import java.util.Locale;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Account-free, per-phone pairing. Mutable stored details never go to the WebView. */
final class ComputerStore {
    static final class Failure extends Exception {
        final int status;
        Failure(String message) { this(0, message); }
        Failure(int status, String message) { super(message); this.status = status; }
    }

    private static final String KEY = "partnerdeck_v1";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private final SharedPreferences prefs;
    private SecretKey key;

    ComputerStore(Context context) {
        prefs = context.getSharedPreferences("computers", Context.MODE_PRIVATE);
    }

    private synchronized SecretKey key() throws IOException, GeneralSecurityException {
        if (key != null) return key;
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY)) {
            key = (SecretKey) ks.getKey(KEY, null);
        } else {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(KEY,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            key = generator.generateKey();
        }
        return key;
    }

    private static byte[] binding(JSONObject record) throws JSONException {
        return (record.getString("id") + "@" + record.getString("host") + ":" + record.getInt("port"))
                .getBytes(StandardCharsets.UTF_8);
    }

    private void encrypt(JSONObject record, String token) throws GeneralSecurityException, IOException, JSONException {
        Cipher box = Cipher.getInstance(CIPHER);
        box.init(Cipher.ENCRYPT_MODE, key());
        box.updateAAD(binding(record));
        byte[] sealed = box.doFinal(token.getBytes(StandardCharsets.UTF_8));
        record.put("iv", Base64.encodeToString(box.getIV(), Base64.NO_WRAP))
                .put("sealed", Base64.encodeToString(sealed, Base64.NO_WRAP));
    }

    private String credential(JSONObject record) throws GeneralSecurityException, IOException, JSONException {
        Cipher box = Cipher.getInstance(CIPHER);
        box.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(record.getString("iv"), 0)));
        box.updateAAD(binding(record));
        return new String(box.doFinal(Base64.decode(record.getString("sealed"), 0)), StandardCharsets.UTF_8);
    }

    private JSONObject records() throws JSONException {
        return new JSONObject(prefs.getString("hosts", "{}"));
    }

    private synchronized JSONObject edit(String op, String id, JSONObject value, String token)
            throws JSONException, Failure, IOException, GeneralSecurityException {
        JSONObject all = records();
        String active = prefs.getString("active", "");
        switch (op) {
            case "pair":
                active = UUID.randomUUID().toString();
                Iterator<String> keys = all.keys();
                while (keys.hasNext()) {
                    JSONObject old = all.getJSONObject(keys.next());
                    if (old.getString("host").equalsIgnoreCase(value.getString("host"))
                            && old.getInt("port") == value.getInt("port")) {
                        active = old.getString("id");
                        break;
                    }
                }
                value.put("id", active);
                encrypt(value, token);
                all.put(active, value);
                break;
            case "switch":
                if (!all.has(id)) throw new Failure("电脑已移除，请重新配对");
                active = id;
                break;
            case "forget":
                all.remove(id);
                if (active.equals(id)) active = all.length() == 0 ? "" : all.keys().next();
                break;
            case "hosts":
                break;
            default:
                throw new Failure("不支持的操作");
        }
        if (!"hosts".equals(op)
                && !prefs.edit().putString("hosts", all.toString()).putString("active", active).commit()) {
            throw new Failure("保存失败，请检查手机可用空间");
        }
        JSONArray list = new JSONArray();
        Iterator<String> keys = all.keys();
        while (keys.hasNext()) {
            JSONObject host = all.getJSONObject(keys.next());
            list.put(new JSONObject(host, new String[]{"id", "name", "host", "port", "code"}));
        }
        return new JSONObject().put("hosts", list).put("active", active.isEmpty() ? JSONObject.NULL : active);
    }

    JSONObject handle(JSONObject request) throws JSONException, Failure, GeneralSecurityException, IOException {
        String op = request.getString("op"), id = request.optString("hostId", "");
        if ("api".equals(op)) {
            JSONObject computer = records().optJSONObject(id);
            if (computer == null) throw new Failure("请先配对电脑");
            String method = request.optString("method", "GET").toUpperCase(Locale.ROOT);
            String path = request.getString("path");
            if (!method.matches("GET|POST|DELETE") || !path.matches("/api/[a-zA-Z0-9_./~-]+") || path.contains(".."))
                throw new Failure("接口地址有误");
            return http(computer, credential(computer), method, path, request.optJSONObject("body"));
        }
        if (!"pair".equals(op)) return edit(op, id, null, null);
        String host = request.optString("host", "").trim();
        String port = request.optString("port", "").trim();
        String token = request.optString("token", "").trim();
        String name = request.optString("name", "").trim();
        String input = request.optString("uri", "").trim();
        if (!input.isEmpty()) {
            Uri pair = Uri.parse(input);
            if (!"partnerdeck".equalsIgnoreCase(pair.getScheme()) || !"pair".equalsIgnoreCase(pair.getHost()))
                throw new Failure("请使用电脑端显示的 partnerdeck:// 配对串");
            host = query(pair, "host");
            port = query(pair, "port");
            token = query(pair, "token");
            name = query(pair, "name");
        } else {
            host = host.replaceFirst("(?i)^http://", "").replaceFirst("/$", "");
            if (host.matches("[a-zA-Z0-9._-]+:[0-9]{1,5}")) {
                port = host.substring(host.indexOf(':') + 1);
                host = host.substring(0, host.indexOf(':'));
            }
        }
        if (!host.matches("[a-zA-Z0-9._-]+")) throw new Failure("请输入电脑的 IP 地址或主机名");
        if (port.isEmpty()) port = "3088";
        if (!port.matches("[0-9]{1,5}") || Integer.parseInt(port) > 65535 || Integer.parseInt(port) < 1)
            throw new Failure("端口应在 1–65535 范围内");
        if (!token.matches("[!-~]{1,2048}")) throw new Failure("请提供完整的配对令牌");
        JSONObject record = new JSONObject().put("host", host).put("port", Integer.parseInt(port));
        JSONObject ping = http(record, null, "GET", "/api/ping", null);
        if (!ping.optBoolean("ok") || !ping.has("version")) throw new Failure("该地址没有运行伙伴台");
        JSONObject state = http(record, token, "GET", "/api/state", null);
        if (state.optJSONArray("partners") == null || state.optJSONArray("teams") == null)
            throw new Failure("电脑端返回的数据不完整，请检查版本");
        if (name.isEmpty()) {
            JSONObject identity = state.optJSONObject("host");
            name = identity == null ? host : identity.optString("name", "").trim();
            if (name.isEmpty()) name = host;
        }
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
        long code = (ByteBuffer.wrap(digest).getInt() & 0xffffffffL) % 1000000L;
        record.put("code", String.format(Locale.ROOT, "%06d", code));
        record.put("name", name);
        return edit("pair", "", record, token);
    }

    private static String query(Uri uri, String key) {
        String value = uri.getQueryParameter(key);
        return value == null ? "" : value.trim();
    }

    private static JSONObject http(JSONObject computer, String token, String method, String path, JSONObject body)
            throws IOException, JSONException, Failure {
        URL url = new URL("http", computer.getString("host"), computer.getInt("port"), path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod(method);
        conn.setUseCaches(false);
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(4200);
        conn.setReadTimeout("/api/probe".equals(path) ? 18000 : 6500);
        conn.setRequestProperty("Accept", "application/json");
        if (token != null) conn.setRequestProperty("Authorization", "Bearer " + token);
        try {
            if ("POST".equals(method)) {
                byte[] bytes = (body == null ? "{}" : body.toString()).getBytes(StandardCharsets.UTF_8);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream sink = conn.getOutputStream()) { sink.write(bytes); }
            }
            int status = conn.getResponseCode();
            if (status == 401) throw new Failure(401, "配对已失效，请重新配对");
            if (status >= 300 && status < 400) throw new Failure(status, "请直接连接电脑地址");
            try (InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream()) {
                if (in == null) throw new Failure(status, "电脑没有返回数据");
                ByteArrayOutputStream data = new ByteArrayOutputStream(8192);
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) != -1) {
                    if (data.size() + n > 16 * 1024 * 1024) throw new Failure("本次数据量过大，请清理旧任务");
                    data.write(chunk, 0, n);
                }
                String text = data.toString("UTF-8");
                if (token != null && text.contains(token)) text = text.replace(token, "[已隐藏]");
                JSONObject response = new JSONObject(text);
                if (status >= 400 || !response.optBoolean("ok", true))
                    throw new Failure(status, response.optString("error", "请求失败，请重试"));
                return response;
            }
        } finally {
            conn.disconnect();
        }
    }
}
