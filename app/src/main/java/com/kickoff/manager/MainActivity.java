package com.kickoff.manager;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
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

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * KickOff Manager host activity.
 *
 * Security design (see SECURITY.md):
 *  - No permissions at all (no INTERNET): the app cannot send data anywhere by itself.
 *  - The UI is served from a private virtual https origin; every other URL is blocked.
 *  - League data is encrypted with AES-256-GCM using a key kept in the Android Keystore.
 *  - Android backup and device-transfer extraction are disabled.
 *  - Optional app lock using the phone's own screen lock, screenshot / recents protection,
 *    and the keyboard is told not to learn what is typed.
 */
public class MainActivity extends Activity {

    private static final String HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + HOST + "/index.html";
    private static final String CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; "
            + "connect-src 'none'; font-src 'none'; media-src 'none'; frame-src 'none'; worker-src 'none'; "
            + "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    private static final Map<String, String> ASSETS = new HashMap<>();
    static {
        ASSETS.put("index.html", "text/html");
        ASSETS.put("app.js", "text/javascript");
    }

    private static final int REQ_SAVE_FILE = 1002;
    private static final int REQ_OPEN_FILE = 1003;
    private static final int REQ_UNLOCK = 1004;

    private static final int MAX_DATA_CHARS = 5_000_000;     // league data saved by the app
    private static final int MAX_FILE_BYTES = 10 * 1024 * 1024; // backup files read / written
    private static final int MAX_SHARE_CHARS = 100_000;
    private static final long RELOCK_AFTER_MS = 30_000;       // re-lock after 30 s in background

    private static final String KEY_ALIAS = "kickoff_data_key";
    private static final byte[] MAGIC = {'K', 'O', 'M', '1'};
    private static final String DATA_FILE = "league.dat";

    private SecureWebView web;
    private SharedPreferences prefs;
    private String pendingSaveText;

    private boolean unlocked = false;
    private boolean authInProgress = false;
    private long backgroundAt = 0;

    @Override
    @SuppressWarnings("deprecation") // explicit "off" for legacy WebView settings on older Android versions
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("security", MODE_PRIVATE);
        applyScreenProtection(prefs.getBoolean("screenProtect", true));

        WebView.setWebContentsDebuggingEnabled(false);
        web = new SecureWebView(this);
        web.setBackgroundColor(0xFF0B2E22);
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        if (prefs.getBoolean("appLock", false)) web.setVisibility(View.INVISIBLE);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(false);          // data lives in the encrypted file, not in WebView storage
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
    }

    /* ------------------------------------------------------------------ app lock */

    @Override
    protected void onStart() {
        super.onStart();
        maybeRequireUnlock();
    }

    @Override
    protected void onStop() {
        super.onStop();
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
        Intent auth = km.createConfirmDeviceCredentialIntent("KickOff Manager", "Unlock to open your league");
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

    /* ------------------------------------------------------------------ private web origin */

    private static boolean isAppUrl(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && HOST.equals(uri.getHost());
    }

    private WebResourceResponse serve(Uri uri) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Security-Policy", CSP);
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
                    return new WebResourceResponse(mime, "utf-8", 200, "OK", headers, in);
                } catch (IOException ignored) {
                    // fall through to 404
                }
            }
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
        // Anything else (any other website, data leaks, trackers) is refused.
        return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", headers, new ByteArrayInputStream(new byte[0]));
    }

    /* ------------------------------------------------------------------ encrypted storage */

    private SecretKey dataKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!ks.containsAlias(KEY_ALIAS)) {
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            kg.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build());
            kg.generateKey();
        }
        return (SecretKey) ks.getKey(KEY_ALIAS, null);
    }

    private synchronized boolean writeData(String json) {
        File tmp = new File(getFilesDir(), DATA_FILE + ".tmp");
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, dataKey());
            byte[] iv = c.getIV();
            byte[] ct = c.doFinal(json.getBytes(StandardCharsets.UTF_8));
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(MAGIC);
                out.write(iv.length);
                out.write(iv);
                out.write(ct);
                out.getFD().sync();
            }
            if (!tmp.renameTo(new File(getFilesDir(), DATA_FILE))) throw new IOException("rename failed");
            return true;
        } catch (Exception e) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            return false;
        }
    }

    private synchronized String readData() {
        File f = new File(getFilesDir(), DATA_FILE);
        if (!f.exists()) return "";
        try {
            byte[] all;
            try (InputStream in = new FileInputStream(f)) { all = readAll(in, MAX_FILE_BYTES); }
            if (all == null || all.length < 6 || !Arrays.equals(Arrays.copyOfRange(all, 0, 4), MAGIC)) throw new IOException("bad file");
            int ivLen = all[4] & 0xff;
            if (ivLen < 12 || 5 + ivLen >= all.length) throw new IOException("bad iv");
            byte[] iv = Arrays.copyOfRange(all, 5, 5 + ivLen);
            byte[] ct = Arrays.copyOfRange(all, 5 + ivLen, all.length);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, dataKey(), new GCMParameterSpec(128, iv));
            return new String(c.doFinal(ct), StandardCharsets.UTF_8);
        } catch (Exception e) {
            // Never overwrite data we cannot read: keep it aside and start fresh.
            //noinspection ResultOfMethodCallIgnored
            f.renameTo(new File(getFilesDir(), DATA_FILE + ".unreadable-" + System.currentTimeMillis()));
            return "";
        }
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
        if (web != null) {
            web.removeJavascriptInterface("AndroidBridge");
            web.destroy();
        }
        super.onDestroy();
    }

    private void toast(String msg) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
    }

    /* ------------------------------------------------------------------ JavaScript bridge */

    /** Only the app's own page can reach this: every other origin is blocked from loading. */
    private class Bridge {
        @JavascriptInterface
        public String loadData() {
            return readData();
        }

        @JavascriptInterface
        public boolean saveData(String json) {
            if (json == null || json.length() > MAX_DATA_CHARS) return false;
            return writeData(json);
        }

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
