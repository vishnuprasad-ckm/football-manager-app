package com.kickoff.manager;

import android.app.Application;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;

import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

/**
 * Sets up Firebase Cloud Messaging (chat notifications) from assets/config.json, so no
 * google-services.json or Google build plugin is needed. If the "android" settings are
 * missing, the app still works; it just doesn't receive notifications.
 */
public class KickOffApp extends Application {

    private static final Pattern APP_ID = Pattern.compile("^1:[0-9]{5,20}:android:[0-9a-f]{8,40}$");
    private static final Pattern API_KEY = Pattern.compile("^AIza[0-9A-Za-z_-]{35}$");
    private static final Pattern SENDER = Pattern.compile("^[0-9]{5,20}$");
    private static final Pattern PROJECT = Pattern.compile("^[a-z0-9-]{4,40}$");

    static final String UPDATE_TOPIC = "app-updates";
    static volatile boolean pushReady = false;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannels(this);
        try {
            JSONObject cfg = readConfig(this);
            JSONObject androidCfg = cfg == null ? null : cfg.optJSONObject("android");
            JSONObject firebase = cfg == null ? null : cfg.optJSONObject("firebase");
            if (androidCfg == null || firebase == null) return;
            String appId = androidCfg.optString("appId", ""), apiKey = androidCfg.optString("apiKey", "");
            String sender = androidCfg.optString("senderId", ""), project = firebase.optString("projectId", "");
            if (!APP_ID.matcher(appId).matches() || !API_KEY.matcher(apiKey).matches()
                    || !SENDER.matcher(sender).matches() || !PROJECT.matcher(project).matches()) return;
            if (FirebaseApp.getApps(this).isEmpty()) {
                FirebaseApp.initializeApp(this, new FirebaseOptions.Builder()
                        .setApplicationId(appId).setApiKey(apiKey).setGcmSenderId(sender).setProjectId(project).build());
            }
            pushReady = true;
            // "Update available" pushes go to every installed copy of the app.
            FirebaseMessaging.getInstance().subscribeToTopic(UPDATE_TOPIC);
        } catch (Exception ignored) {
            pushReady = false;
        }
    }

    static JSONObject readConfig(Context ctx) {
        try (InputStream in = ctx.getAssets().open("config.json")) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n, total = 0;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > 64 * 1024) return null;
                bos.write(buf, 0, n);
            }
            return new JSONObject(new String(bos.toByteArray(), StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    /** Separate channels so people can tune mentions vs. ordinary chat in Android settings. */
    static void createChannels(Context ctx) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel mentions = new NotificationChannel("mentions", "Mentions", NotificationManager.IMPORTANCE_HIGH);
        mentions.setDescription("When someone @mentions you in a league chat");
        NotificationChannel results = new NotificationChannel("results", "Match results", NotificationManager.IMPORTANCE_HIGH);
        results.setDescription("Match results reported for your team, and disputed results");
        NotificationChannel messages = new NotificationChannel("messages", "League chat", NotificationManager.IMPORTANCE_DEFAULT);
        messages.setDescription("New messages in your league chats");
        nm.createNotificationChannel(mentions);
        nm.createNotificationChannel(results);
        nm.createNotificationChannel(messages);
        NotificationChannel updates = new NotificationChannel("updates", "App updates", NotificationManager.IMPORTANCE_DEFAULT);
        updates.setDescription("When a new version of KickOff Manager is ready");
        nm.createNotificationChannel(updates);
    }
}
