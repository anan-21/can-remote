package app.partnerdeck;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Embedded local UI. Only the native transport uses a paired host's credential. */
public final class MainActivity extends Activity {
    private static final String START = "file:///android_asset/index.html";
    private static final int SCAN = 41;
    private final ExecutorService requests = Executors.newFixedThreadPool(4);
    private ComputerStore store;
    private WebView web;
    private long scanId = -1;
    private boolean loaded;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        store = new ComputerStore(getApplicationContext());
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(getColor(R.color.paper));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            getWindow().setNavigationBarContrastEnforced(false);
            frame.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets area = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                view.setPadding(area.left, area.top, area.right, area.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.paper));
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        web.setSaveEnabled(false);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setBlockNetworkLoads(true);
        settings.setSupportZoom(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                return true; // No remote pages, intents or navigations with access to Deck.
            }
            @Override public void onPageFinished(WebView v, String url) {
                loaded = START.equals(url);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage message) {
                return true; // No user input, pairing strings or response bodies in logcat.
            }
        });
        web.addJavascriptInterface(new WebBridge(), "Deck");
        frame.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(frame);
        web.loadUrl(START);
    }

    public final class WebBridge {
        @JavascriptInterface public void send(String raw) {
            try {
                JSONObject request = new JSONObject(raw);
                long id = request.getLong("id");
                String op = request.getString("op");
                if ("scan".equals(op)) {
                    runOnUiThread(() -> {
                        if (scanId != -1) {
                            fail(id, 0, "相机已打开");
                            return;
                        }
                        scanId = id;
                        startActivityForResult(new Intent(MainActivity.this, ScanActivity.class), SCAN);
                    });
                } else if ("exit".equals(op)) {
                    runOnUiThread(MainActivity.this::finish);
                } else {
                    dispatch(id, request);
                }
            } catch (JSONException ignored) {
                // An invalid envelope has no reliable callback ID.
            }
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        if (requestCode != SCAN || scanId < 0) return;
        long id = scanId;
        scanId = -1;
        if (resultCode == RESULT_OK && result != null) {
            try {
                dispatch(id, new JSONObject().put("op", "pair").put("uri", result.getStringExtra("uri")));
            } catch (JSONException ignored) {
                fail(id, 0, "二维码格式有误，请粘贴配对串");
            }
        } else {
            String message = result == null ? null : result.getStringExtra("error");
            fail(id, 0, message == null ? "已取消扫码" : message);
        }
    }

    private void dispatch(long id, JSONObject request) {
        requests.execute(() -> {
            try {
                JSONObject result = store.handle(request);
                reply(id, new JSONObject().put("ok", true).put("data", result));
            } catch (ComputerStore.Failure problem) {
                fail(id, problem.status, problem.getMessage());
            } catch (GeneralSecurityException problem) {
                fail(id, 0, "无法读取本机凭据，请移除电脑并重新配对");
            } catch (IOException problem) {
                fail(id, 0, "连不上电脑，请检查工作台程序、Wi-Fi 或 Tailscale");
            } catch (JSONException | IllegalArgumentException problem) {
                fail(id, 0, "请检查配对信息和电脑端程序版本");
            } catch (RuntimeException problem) {
                fail(id, 0, "本次连接未完成，请重试");
            }
        });
    }

    private void fail(long id, int status, String message) {
        try {
            reply(id, new JSONObject().put("ok", false).put("status", status).put("error", message));
        } catch (JSONException ignored) {}
    }

    private void reply(long id, JSONObject value) {
        // Serialize as a quoted JSON string, never as executable code from a host.
        final String text = JSONObject.quote(value.toString())
                .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
        runOnUiThread(() -> {
            if (web != null && !isFinishing()) {
                web.evaluateJavascript("window.deckReply(" + id + ",JSON.parse(" + text + "))", null);
            }
        });
    }

    @Override public void onBackPressed() {
        if (!loaded || web == null) {
            super.onBackPressed();
            return;
        }
        web.evaluateJavascript("typeof window.deckBack==='function' ? (window.deckBack(),true) : false",
                handled -> { if (!"true".equals(handled)) finish(); });
    }

    @Override protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override protected void onDestroy() {
        requests.shutdownNow();
        web.removeJavascriptInterface("Deck");
        ((FrameLayout) web.getParent()).removeView(web);
        web.destroy();
        web = null;
        super.onDestroy();
    }
}
