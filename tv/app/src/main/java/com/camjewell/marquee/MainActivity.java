package com.camjewell.marquee;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Marquee for Android TV: one full-screen WebView that runs the web build of Marquee.
 * The web build is packed in the APK (assets/web) and served from https://appassets.androidplatform.net,
 * so the page is a secure origin and can reach the Plex server's https (plex.direct) addresses.
 * The page reaches Android through the MarqueeTV object (see Bridge below) and tv.js.
 */
public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    static final String HOME = "https://" + HOST + "/index.html";

    // Only these Seerr addresses get the user's Plex token (the same rule as scripts/web-serve.mjs).
    static final Set<String> SEERR_BASES = new HashSet<>(Arrays.asList("https://overseerr.camjewell.com"));
    static final Set<String> SEERR_POSTS = new HashSet<>(Arrays.asList("/api/v1/request", "/api/v1/issue"));
    static final Map<String, String> TYPES = new HashMap<>();
    static {
        TYPES.put("html", "text/html");
        TYPES.put("js", "text/javascript");
        TYPES.put("mjs", "text/javascript");
        TYPES.put("css", "text/css");
        TYPES.put("json", "application/json");
        TYPES.put("webmanifest", "application/manifest+json");
        TYPES.put("png", "image/png");
        TYPES.put("svg", "image/svg+xml");
        TYPES.put("woff2", "font/woff2");
        TYPES.put("woff", "font/woff");
        TYPES.put("ttf", "font/ttf");
    }

    WebView web;
    long pausedAt = 0;
    final Map<String, String> seerrCookies = new HashMap<>();

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(5, 6, 10));
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        // The page sets a 1280 px wide viewport (tv.mjs); these scale it to fill the screen.
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " MarqueeTV/" + version());
        web.addJavascriptInterface(new Bridge(), "MarqueeTV");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!"https".equals(u.getScheme()) || !HOST.equals(u.getHost())) return null;
                return asset(u.getPath());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                // The page never leaves the app; other links go to another app, if one can open them.
                if (HOST.equals(req.getUrl().getHost())) return false;
                openExternal(req.getUrl().toString());
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            // Without this, WebView draws a gray play icon over a video before its first frame.
            @Override
            public Bitmap getDefaultVideoPoster() {
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            }
        });
        setContentView(web);
        web.requestFocus();
        if (saved != null) web.restoreState(saved);
        if (web.getUrl() == null) web.loadUrl(HOME);
    }

    String version() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "0";
        }
    }

    WebResourceResponse asset(String path) {
        if (path == null || path.isEmpty() || path.equals("/")) path = "/index.html";
        if (path.contains("..")) return notFound();
        String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase();
        String type = TYPES.containsKey(ext) ? TYPES.get(ext) : "application/octet-stream";
        try {
            InputStream in = getAssets().open("web" + path);
            WebResourceResponse r = new WebResourceResponse(type, type.startsWith("text/") || type.endsWith("json") ? "utf-8" : null, in);
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "no-cache");
            r.setResponseHeaders(h);
            return r;
        } catch (IOException e) {
            return notFound();
        }
    }

    static WebResourceResponse notFound() {
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
        r.setStatusCodeAndReasonPhrase(404, "Not Found");
        return r;
    }

    void openExternal(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception e) {
            // A TV often has no browser. tv.js shows the address instead.
            web.evaluateJavascript("window.__tvNoBrowser && window.__tvNoBrowser(" + JSONObject.quote(url) + ")", null);
        }
    }

    // The remote's Back button goes to the page first (tv.js closes a menu or goes back a page).
    // Only when the page has nothing to go back to does Back leave the app.
    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int k = e.getKeyCode();
        if (k == KeyEvent.KEYCODE_BACK || k == KeyEvent.KEYCODE_ESCAPE) {
            if (e.getAction() == KeyEvent.ACTION_UP) {
                web.evaluateJavascript("window.__tvBack ? window.__tvBack() : false", v -> {
                    if (!"true".equals(v)) moveTaskToBack(true);
                });
            }
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        // The page asks who's watching again after a long time away (app.js __tvResumed).
        if (pausedAt > 0) {
            long away = android.os.SystemClock.elapsedRealtime() - pausedAt;
            web.evaluateJavascript("window.__tvResumed && window.__tvResumed(" + away + ")", null);
        }
    }

    @Override
    protected void onPause() {
        // Pauses video in the page, so Home on the remote doesn't leave a stream playing behind it.
        web.evaluateJavascript("document.querySelectorAll('video,audio').forEach(v => v.pause())", null);
        web.onPause();
        pausedAt = android.os.SystemClock.elapsedRealtime();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    /** Called from the page as window.MarqueeTV. */
    class Bridge {
        @JavascriptInterface
        public String version() {
            return MainActivity.this.version();
        }

        @JavascriptInterface
        public void keepAwake(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void openExternal(String url) {
            runOnUiThread(() -> MainActivity.this.openExternal(url));
        }

        @JavascriptInterface
        public void exit() {
            runOnUiThread(() -> moveTaskToBack(true));
        }

        /** Seerr doesn't allow requests from web pages, so Android makes them. The answer goes to window.__tvSeerrDone(id, result). */
        @JavascriptInterface
        public void seerr(String id, String request, String userToken) {
            new Thread(() -> {
                JSONObject out;
                try {
                    out = seerrCall(new JSONObject(request), userToken);
                } catch (Exception e) {
                    out = result(0, "");
                }
                String js = "window.__tvSeerrDone(" + JSONObject.quote(id) + "," + out + ")";
                runOnUiThread(() -> web.evaluateJavascript(js, null));
            }).start();
        }
    }

    // ---------- Seerr (the same rules as seerrCall in scripts/web-serve.mjs) ----------
    static JSONObject result(int status, String text) {
        JSONObject o = new JSONObject();
        try {
            o.put("status", status);
            o.put("text", text);
        } catch (Exception ignored) {
        }
        return o;
    }

    JSONObject seerrCall(JSONObject req, String userToken) throws Exception {
        String base = req.optString("base", "").replaceAll("/+$", "");
        String path = req.optString("path", "");
        String method = req.optString("method", "GET");
        if (method.isEmpty() || "null".equals(method)) method = "GET";
        String body = req.has("body") && !req.isNull("body") ? req.get("body").toString() : null;
        if (!SEERR_BASES.contains(base)) return result(400, "{\"message\":\"Marquee on the TV only reaches the Seerr address it was set up with.\"}");
        if (!path.matches("^/api/v1/[\\w/?=&.-]+$")) return result(400, "{\"message\":\"Not a Seerr API path.\"}");
        if (!"GET".equals(method) && !("POST".equals(method) && SEERR_POSTS.contains(path)))
            return result(400, "{\"message\":\"Marquee can only read Seerr, request, and report issues.\"}");
        if (userToken == null || userToken.isEmpty()) return result(401, "");
        String key = base + "|" + sha256(userToken);
        for (int attempt = 0; attempt < 2; attempt++) {
            String cookie;
            synchronized (seerrCookies) {
                cookie = seerrCookies.get(key);
            }
            if (cookie == null) {
                JSONObject login = new JSONObject();
                login.put("authToken", userToken);
                HttpURLConnection c = open(base + "/api/v1/auth/plex", "POST", null, login.toString());
                int st = c.getResponseCode();
                if (st < 200 || st >= 300) {
                    String msg = "HTTP " + st;
                    try {
                        msg = new JSONObject(read(c)).optString("message", msg);
                    } catch (Exception ignored) {
                    }
                    JSONObject o = result(401, "");
                    o.put("signin", true);
                    o.put("error", msg);
                    return o;
                }
                List<String> parts = new ArrayList<>();
                for (Map.Entry<String, List<String>> h : c.getHeaderFields().entrySet()) {
                    if (h.getKey() != null && h.getKey().equalsIgnoreCase("Set-Cookie"))
                        for (String v : h.getValue()) parts.add(v.split(";")[0]);
                }
                c.disconnect();
                if (parts.isEmpty()) {
                    JSONObject o = result(401, "");
                    o.put("signin", true);
                    o.put("error", "Seerr did not return a session.");
                    return o;
                }
                cookie = String.join("; ", parts);
                synchronized (seerrCookies) {
                    seerrCookies.put(key, cookie);
                }
            }
            HttpURLConnection c = open(base + path, method, cookie, body);
            int st = c.getResponseCode();
            if ((st == 401 || st == 403) && attempt == 0) {
                c.disconnect();
                synchronized (seerrCookies) {
                    seerrCookies.remove(key);
                }
                continue;
            }
            String text = read(c);
            c.disconnect();
            return result(st, text);
        }
        return result(0, "");
    }

    static HttpURLConnection open(String url, String method, String cookie, String body) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(10000);
        c.setReadTimeout(15000);
        c.setInstanceFollowRedirects(false);
        c.setRequestProperty("Accept", "application/json");
        if (cookie != null) c.setRequestProperty("Cookie", cookie);
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream o = c.getOutputStream()) {
                o.write(body.getBytes(StandardCharsets.UTF_8));
            }
        }
        return c;
    }

    static String read(HttpURLConnection c) throws IOException {
        InputStream in = c.getResponseCode() >= 400 ? c.getErrorStream() : c.getInputStream();
        if (in == null) return "";
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
        in.close();
        return b.toString("UTF-8");
    }

    static String sha256(String s) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte x : d) sb.append(String.format("%02x", x));
        return sb.toString();
    }
}
