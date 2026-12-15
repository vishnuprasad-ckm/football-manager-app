package com.kickoff.manager;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.webkit.ConsoleMessage;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import com.google.firebase.messaging.FirebaseMessaging;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;


/**
 * KickOff Manager host activity.
 *
 * Security design (see SECURITY.md):
 *  - The UI is served from a private virtual https origin inside the app.
 *  - The page may only reach Firebase (login + database) and your own account Worker;
 *    every other address is refused here AND by the page's Content-Security-Policy.
 *  - What each person can read or change is enforced on the server by Firestore rules
 *    and the Worker, not by the app.
 *  - Android backup and device-transfer extraction are disabled.
 *  - Optional app lock using the phone's own screen lock, screenshot / recents protection,
 *    and the keyboard is told not to learn what is typed.
 */
public class MainActivity extends Activity {

    private static final String HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + HOST + "/index.html";
    private static final Set<String> FIREBASE_HOSTS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "firestore.googleapis.com", "identitytoolkit.googleapis.com", "securetoken.googleapis.com")));
    private static final Map<String, String> ASSETS = new HashMap<>();
    static {
        ASSETS.put("index.html", "text/html");
        ASSETS.put("app.js", "text/javascript");
        ASSETS.put("firebase-sdk.js", "text/javascript");
        ASSETS.put("config.json", "application/json");
        ASSETS.put("logo.webp", "image/webp");
    }
    private static final Pattern HOST_PATTERN = Pattern.compile("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$");

    private static final int REQ_SAVE_FILE = 1002;
    private static final int REQ_OPEN_FILE = 1003;
    private static final int REQ_UNLOCK = 1004;
    private static final int REQ_NOTIFICATIONS = 1005;
    static final String EXTRA_OPEN_LEAGUE = "openLeague";
    static final String EXTRA_OPEN_UPDATE = "openUpdate";
    private static final Pattern LEAGUE_ID = Pattern.compile("^[A-Za-z0-9]{1,40}$");

    private static final int MAX_FILE_BYTES = 10 * 1024 * 1024; // backup files read / written
    private static final int MAX_SHARE_CHARS = 100_000;
    private static final long RELOCK_AFTER_MS = 30_000;       // re-lock after 30 s in background

    private SecureWebView web;
    private SharedPreferences prefs;
    private String pendingSaveText;
    private String apiHost;      // host of the account Worker from config.json (may be null)
    private String csp;
    private volatile String pendingOpenLeague;   // league chat to open (from a tapped notification)
    private volatile boolean pendingOpenUpdate;  // "Update available" notification was tapped

    private boolean unlocked = false;
    private boolean authInProgress = false;
    private long backgroundAt = 0;

    @Override
    @SuppressWarnings("deprecation") // explicit "off" for legacy WebView settings on older Android versions
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("security", MODE_PRIVATE);
        applyScreenProtection(prefs.getBoolean("screenProtect", true));
        loadConfig();

        WebView.setWebContentsDebuggingEnabled(false);
        web = new SecureWebView(this);
        web.setBackgroundColor(0xFF0B2E22);
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        if (prefs.getBoolean("appLock", false)) web.setVisibility(View.INVISIBLE);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);           // Firebase keeps the login session and offline cache here (app-private)
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setGeolocationEnabled(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setSaveFormData(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setTextZoom(100);

        web.addJavascriptInterface(new Bridge(), "AndroidBridge");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return serve(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isAppUrl(uri)) return false;
                if ("tel".equals(uri.getScheme())) {
                    // ACTION_DIAL only opens the dialer; the user still has to press call.
                    try {
                        startActivity(new Intent(Intent.ACTION_DIAL, uri));
                    } catch (ActivityNotFoundException ignored) {
                        toast("No phone app available");
                    }
                }
                return true; // block every other navigation
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                return true; // keep page messages out of the system log
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                request.deny();
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                callback.invoke(origin, false, false);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                callback.onReceiveValue(null); // files are opened through the native picker only
                return true;
            }
        });

        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(START_URL);
        rememberOpenLeague(getIntent());
        rememberOpenUpdate(getIntent());
        PushService.listener = this;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (rememberOpenLeague(intent) && web != null) {
            web.evaluateJavascript("window.onOpenLeagueChat && window.onOpenLeagueChat()", null);
        }
        if (rememberOpenUpdate(intent) && web != null) {
            web.evaluateJavascript("window.onOpenUpdate && window.onOpenUpdate()", null);
        }
    }

    private boolean rememberOpenUpdate(Intent intent) {
        if (intent == null || !intent.getBooleanExtra(EXTRA_OPEN_UPDATE, false)) return false;
        pendingOpenUpdate = true;
        return true;
    }

    private boolean rememberOpenLeague(Intent intent) {
        String id = intent == null ? null : intent.getStringExtra(EXTRA_OPEN_LEAGUE);
        if (id == null || !LEAGUE_ID.matcher(id).matches()) return false;
        pendingOpenLeague = id;
        return true;
    }

    /** Called by PushService when Firebase issues a new notification token. */
    void pushTokenChanged(String token) {
        final String js = "window.onPushToken && window.onPushToken(" + JSONObject.quote(token) + ")";
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != REQ_NOTIFICATIONS) return;
        boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (web != null) web.evaluateJavascript("window.onNotificationPermission && window.onNotificationPermission(" + granted + ")", null);
    }

    private boolean notificationsAllowed() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) return false;
        android.app.NotificationManager nm = (android.app.NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        return nm == null || nm.areNotificationsEnabled();
    }

    /* ------------------------------------------------------------------ configuration */

    /** Reads the Worker address from assets/config.json so it can be allowed (and nothing else). */
    private void loadConfig() {
        try (InputStream in = getAssets().open("config.json")) {
            byte[] bytes = readAll(in, 64 * 1024);
            if (bytes != null) {
                JSONObject cfg = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
                String origin = toOrigin(cfg.optString("apiUrl", ""));
                if (origin != null) apiHost = origin.substring("https://".length());
            }
        } catch (Exception ignored) {
            apiHost = null;
        }
        StringBuilder connect = new StringBuilder("'self'");
        for (String h : FIREBASE_HOSTS) connect.append(" https://").append(h);
        if (apiHost != null) connect.append(" https://").append(apiHost);
        csp = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src " + connect
                + "; font-src 'none'; media-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; "
                + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    }

    /** Accepts "https://name.example.workers.dev" (or without https://). Returns "https://host" or null. */
    static String toOrigin(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty() || s.length() > 200) return null;
        if (!s.contains("://")) s = "https://" + s;
        try {
            URI u = new URI(s);
            String host = u.getHost();
            if (!"https".equalsIgnoreCase(u.getScheme()) || host == null || u.getRawUserInfo() != null) return null;
            if (u.getPort() != -1 && u.getPort() != 443) return null;
            if (u.getRawQuery() != null || u.getRawFragment() != null) return null;
            String path = u.getRawPath();
            if (path != null && !path.isEmpty() && !path.equals("/")) return null;
            host = host.toLowerCase(Locale.ROOT);
            if (!HOST_PATTERN.matcher(host).matches()) return null;
            return "https://" + host;
        } catch (Exception e) {
            return null;
        }
    }

    /* ------------------------------------------------------------------ app lock */

    @Override
    protected void onStart() {
        super.onStart();
        PushService.appVisible = true;
        maybeRequireUnlock();
    }

    @Override
    protected void onStop() {
        super.onStop();
        PushService.appVisible = false;
        if (!authInProgress) backgroundAt = SystemClock.elapsedRealtime();
    }

    private void maybeRequireUnlock() {
        if (!prefs.getBoolean("appLock", false)) { showContent(); return; }
        if (authInProgress) return;
        boolean expired = backgroundAt > 0 && SystemClock.elapsedRealtime() - backgroundAt > RELOCK_AFTER_MS;
        if (unlocked && !expired) { showContent(); return; }

        KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
        if (km == null || !km.isDeviceSecure()) { unlocked = true; showContent(); return; }
        @SuppressWarnings("deprecation")
        Intent auth = km.createConfirmDeviceCredentialIntent("KickOff Manager", "Unlock to open your leagues");
        if (auth == null) { unlocked = true; showContent(); return; }
        web.setVisibility(View.INVISIBLE);
        authInProgress = true;
        startActivityForResult(auth, REQ_UNLOCK);
    }

    private void showContent() {
        if (web != null) web.setVisibility(View.VISIBLE);
    }

    private void applyScreenProtection(boolean on) {
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    private boolean deviceSecure() {
        KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
        return km != null && km.isDeviceSecure();
    }

    /* ------------------------------------------------------------------ network gate */

    private static boolean isAppUrl(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && HOST.equals(uri.getHost());
    }

    private boolean isAllowedRemote(Uri uri) {
        if (uri == null || !"https".equals(uri.getScheme()) || uri.getHost() == null) return false;
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        return FIREBASE_HOSTS.contains(host) || host.equals(apiHost);
    }

    private WebResourceResponse serve(Uri uri) {
        if (isAllowedRemote(uri)) return null; // Firebase / your Worker: normal HTTPS with certificate checks
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Security-Policy", csp);
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Referrer-Policy", "no-referrer");
        headers.put("Cache-Control", "no-store");
        if (isAppUrl(uri)) {
            String path = uri.getPath();
            String name = (path == null || path.equals("/")) ? "index.html" : path.substring(1);
            String mime = ASSETS.get(name);
            if (mime != null) {
                try {
                    InputStream in = getAssets().open(name);
                    return new WebResourceResponse(mime, mime.startsWith("image/") ? null : "utf-8", 200, "OK", headers, in);
                } catch (IOException ignored) {
                    // fall through to 404
                }
            }
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
        // Anything else (any other website, trackers, data leaks) is refused.
        return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", headers, new ByteArrayInputStream(new byte[0]));
    }

    /** Reads at most maxBytes; returns null if the stream is larger. */
    private static byte[] readAll(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n, total = 0;
        while ((n = in.read(buf)) != -1) {
            total += n;
            if (total > maxBytes) return null;
            bos.write(buf, 0, n);
        }
        return bos.toByteArray();
    }

    /* ------------------------------------------------------------------ activity plumbing */

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("(window.appBack && window.appBack()) ? 'handled' : 'exit'", value -> {
            if (value == null || !value.contains("handled")) finish();
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        Uri uri = (resultCode == RESULT_OK && data != null) ? data.getData() : null;

        if (requestCode == REQ_UNLOCK) {
            authInProgress = false;
            if (resultCode == RESULT_OK) {
                unlocked = true;
                backgroundAt = 0;
                showContent();
            } else {
                finish();
            }
        } else if (requestCode == REQ_SAVE_FILE) {
            String text = pendingSaveText;
            pendingSaveText = null;
            if (uri == null || text == null) return;
            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new IOException("no stream");
                out.write(text.getBytes(StandardCharsets.UTF_8));
                toast("Encrypted backup saved");
            } catch (Exception e) {
                toast("Could not save the backup");
            }
        } else if (requestCode == REQ_OPEN_FILE) {
            if (uri == null) return;
            try (InputStream in = getContentResolver().openInputStream(uri)) {
                if (in == null) throw new IOException("no stream");
                byte[] bytes = readAll(in, MAX_FILE_BYTES);
                if (bytes == null) { toast("That file is too large to be a KickOff backup"); return; }
                String text = new String(bytes, StandardCharsets.UTF_8);
                // JSONObject.quote produces a safe JavaScript string literal.
                web.evaluateJavascript("window.onBackupPicked && window.onBackupPicked(" + JSONObject.quote(text) + ")", null);
            } catch (Exception e) {
                toast("Could not open that file");
            }
        }
    }

    @Override
    protected void onDestroy() {
        if (PushService.listener == this) PushService.listener = null;
        if (web != null) {
            web.removeJavascriptInterface("AndroidBridge");
            web.destroy();
        }
        super.onDestroy();
    }

    private void toast(String msg) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
    }

    /* ------------------------------------------------------------------ app version (for update checks) */

    @SuppressWarnings("deprecation")
    static long installedVersionCode(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    /* ------------------------------------------------------------------ JavaScript bridge */

    /** Only the app's own page can reach this: every other origin is blocked from loading. */
    private class Bridge {
        @JavascriptInterface
        public void share(final String title, final String text) {
            if (text == null || text.length() > MAX_SHARE_CHARS) return;
            final String subject = title == null ? "" : title.substring(0, Math.min(title.length(), 100));
            runOnUiThread(() -> {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_SUBJECT, subject);
                send.putExtra(Intent.EXTRA_TEXT, text);
                try {
                    startActivity(Intent.createChooser(send, "Share via"));
                } catch (ActivityNotFoundException e) {
                    toast("No app available to share");
                }
            });
        }

        @JavascriptInterface
        public void saveFile(final String fileName, final String text) {
            if (text == null || text.length() > MAX_FILE_BYTES) return;
            String safe = fileName == null ? "" : fileName.replaceAll("[^A-Za-z0-9._-]", "_");
            final String name = safe.isEmpty() ? "kickoff-backup.json" : safe.substring(0, Math.min(safe.length(), 80));
            runOnUiThread(() -> {
                pendingSaveText = text;
                Intent create = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                create.addCategory(Intent.CATEGORY_OPENABLE);
                create.setType("application/json");
                create.putExtra(Intent.EXTRA_TITLE, name);
                try {
                    startActivityForResult(create, REQ_SAVE_FILE);
                } catch (ActivityNotFoundException e) {
                    pendingSaveText = null;
                    toast("No file app available");
                }
            });
        }

        @JavascriptInterface
        public void pickBackup() {
            runOnUiThread(() -> {
                Intent open = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                open.addCategory(Intent.CATEGORY_OPENABLE);
                open.setType("*/*");
                try {
                    startActivityForResult(open, REQ_OPEN_FILE);
                } catch (ActivityNotFoundException e) {
                    toast("No file app available");
                }
            });
        }

        @JavascriptInterface
        public String getAppVersion() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String getAppVersionCode() {
            return String.valueOf(installedVersionCode(MainActivity.this));
        }

        /**
         * Opens a private, short-lived download link for the latest version in the browser.
         * The browser downloads the APK and Android's installer asks the person to confirm.
         * KickOff itself never installs anything (it has no install permission).
         * Only links to this app's own Worker update path are accepted.
         */
        @JavascriptInterface
        public boolean openUpdateLink(String url) {
            if (apiHost == null || url == null || url.length() > 400) return false;
            String prefix = "https://" + apiHost + "/v1/app/file/";
            if (!url.startsWith(prefix) || !url.substring(prefix.length()).matches("^[0-9]{1,10}/[0-9]{10}/[A-Za-z0-9_-]{43}/KickOff-Manager-[0-9A-Za-z._-]{1,60}\\.apk$")) return false;
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (ActivityNotFoundException e) {
                    toast("No browser available");
                }
            });
            return true;
        }

        /* ---------- chat notifications ---------- */

        @JavascriptInterface
        public boolean pushAvailable() {
            return KickOffApp.pushReady;
        }

        /** Stable random id for this installation (identifies this phone in your account's device list). */
        @JavascriptInterface
        public String getDeviceId() {
            SharedPreferences p = getSharedPreferences("push", MODE_PRIVATE);
            String id = p.getString("deviceId", null);
            if (id == null) {
                String abc = "abcdefghijklmnopqrstuvwxyz0123456789";
                SecureRandom r = new SecureRandom();
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < 20; i++) sb.append(abc.charAt(r.nextInt(abc.length())));
                id = sb.toString();
                p.edit().putString("deviceId", id).apply();
            }
            return id;
        }

        /** Returns the last known token now, and also asks Firebase for the current one (sent to window.onPushToken). */
        @JavascriptInterface
        public String getPushToken() {
            if (!KickOffApp.pushReady) return "";
            try {
                FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                    if (task.isSuccessful() && task.getResult() != null) {
                        String t = task.getResult();
                        getSharedPreferences("push", MODE_PRIVATE).edit().putString("token", t).apply();
                        pushTokenChanged(t);
                    }
                });
            } catch (Exception ignored) {
                // Firebase not available on this phone
            }
            String t = getSharedPreferences("push", MODE_PRIVATE).getString("token", "");
            return t == null ? "" : t;
        }

        /** On sign-out: this phone stops receiving notifications for the old account. */
        @JavascriptInterface
        public void deletePushToken() {
            getSharedPreferences("push", MODE_PRIVATE).edit().remove("token").apply();
            if (!KickOffApp.pushReady) return;
            try { FirebaseMessaging.getInstance().deleteToken(); } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public String notificationStatus() {
            if (!KickOffApp.pushReady) return "unavailable";
            return notificationsAllowed() ? "granted" : "off";
        }

        /** Asks for permission (Android 13+), or opens the app's notification settings if it was refused before. */
        @JavascriptInterface
        public void requestNotifications() {
            runOnUiThread(() -> {
                if (notificationsAllowed()) {
                    if (web != null) web.evaluateJavascript("window.onNotificationPermission && window.onNotificationPermission(true)", null);
                    return;
                }
                boolean asked = prefs.getBoolean("notifAsked", false);
                if (Build.VERSION.SDK_INT >= 33 && (!asked || shouldShowRequestPermissionRationale("android.permission.POST_NOTIFICATIONS"))) {
                    prefs.edit().putBoolean("notifAsked", true).apply();
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIFICATIONS);
                } else {
                    try {
                        startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
                    } catch (ActivityNotFoundException e) {
                        toast("Turn on notifications in Settings › Apps › KickOff Manager");
                    }
                }
            });
        }

        /** Which league chat is on screen ("" for none): no notifications are shown for it meanwhile. */
        @JavascriptInterface
        public void setActiveChat(String leagueId) {
            PushService.activeChatLeague = (leagueId != null && LEAGUE_ID.matcher(leagueId).matches()) ? leagueId : null;
        }

        /** League whose chat should open because a notification was tapped ("" if none). */
        /** True once after the "Update available" notification was tapped. */
        @JavascriptInterface
        public boolean consumeOpenUpdate() {
            boolean v = pendingOpenUpdate;
            pendingOpenUpdate = false;
            return v;
        }

        @JavascriptInterface
        public String consumeOpenLeague() {
            String id = pendingOpenLeague;
            pendingOpenLeague = null;
            return id == null ? "" : id;
        }

        @JavascriptInterface
        public String getSecurity() {
            return "{\"appLock\":" + prefs.getBoolean("appLock", false)
                    + ",\"screenProtect\":" + prefs.getBoolean("screenProtect", true)
                    + ",\"deviceSecure\":" + deviceSecure() + "}";
        }

        @JavascriptInterface
        public String setAppLock(boolean on) {
            if (on && !deviceSecure()) return "no_device_lock";
            prefs.edit().putBoolean("appLock", on).apply();
            if (on) unlocked = true; // already inside the app; lock applies from next time
            return "ok";
        }

        @JavascriptInterface
        public void setScreenProtection(final boolean on) {
            prefs.edit().putBoolean("screenProtect", on).apply();
            runOnUiThread(() -> applyScreenProtection(on));
        }

        /** Copies a secret (temporary password) without showing it in the clipboard preview (Android 13+). */
        @JavascriptInterface
        public void copySecret(final String text) {
            if (text == null || text.length() > 300) return;
            runOnUiThread(() -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm == null) return;
                ClipData clip = ClipData.newPlainText("KickOff login", text);
                PersistableBundle extras = new PersistableBundle();
                extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
                clip.getDescription().setExtras(extras);
                cm.setPrimaryClip(clip);
                toast("Copied");
            });
        }
    }

    /** WebView that asks the keyboard not to learn or suggest from what is typed (names, phones). */
    private static class SecureWebView extends WebView {
        SecureWebView(Context context) {
            super(context);
        }

        @Override
        public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
            InputConnection ic = super.onCreateInputConnection(outAttrs);
            if (outAttrs != null) outAttrs.imeOptions |= EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING;
            return ic;
        }
    }
}
