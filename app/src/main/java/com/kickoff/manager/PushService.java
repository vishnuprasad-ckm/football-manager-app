package com.kickoff.manager;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;
import java.util.regex.Pattern;

/**
 * Receives chat notifications (data messages sent by your account Worker) and shows them.
 * Message text is hidden on the lock screen. Nothing is shown while that league's chat is open.
 */
public class PushService extends FirebaseMessagingService {

    private static final Pattern ID = Pattern.compile("^[A-Za-z0-9]{1,40}$");

    /** Updated by MainActivity: which league chat is on screen right now (null = none). */
    static volatile String activeChatLeague = null;
    static volatile boolean appVisible = false;
    /** Set when a new token arrives while the app is running. */
    static volatile MainActivity listener = null;

    @Override
    public void onNewToken(String token) {
        getSharedPreferences("push", MODE_PRIVATE).edit().putString("token", token).apply();
        MainActivity a = listener;
        if (a != null) a.pushTokenChanged(token);
    }

    /** "Update available": shown only if this phone has an older version than the one published. */
    private void showUpdate(Map<String, String> d) {
        String code = d.get("versionCode"), name = d.get("versionName");
        if (code == null || name == null || !code.matches("^[0-9]{1,10}$") || !name.matches("^[0-9A-Za-z.\\- ]{1,40}$")) return;
        long published = Long.parseLong(code);
        if (published <= MainActivity.installedVersionCode(this)) return;   // already up to date
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) return;
        Intent open = new Intent(this, MainActivity.class)
                .setAction("com.kickoff.manager.OPEN_UPDATE")
                .putExtra(MainActivity.EXTRA_OPEN_UPDATE, true)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, 7001, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(this, "updates")
                .setSmallIcon(R.drawable.ic_stat_ball)
                .setColor(0xFFC6F432)
                .setContentTitle("Update available")
                .setContentText("KickOff Manager " + name + " is ready. Tap to update.")
                .setAutoCancel(true)
                .setContentIntent(tap)
                .setOnlyAlertOnce(true)
                .build();
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            try { nm.notify(7001, n); } catch (SecurityException ignored) { }
        }
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> d = message.getData();
        if (d == null) return;
        if ("update".equals(d.get("kind"))) { showUpdate(d); return; }
        String kind = d.get("kind"), leagueId = d.get("leagueId"), messageId = d.get("messageId");
        String title = d.get("title"), body = d.get("body");
        if (kind == null || leagueId == null || messageId == null || title == null || body == null) return;
        if (!kind.matches("^(mention|result|opponent|dispute|message)$") || !ID.matcher(leagueId).matches() || !ID.matcher(messageId).matches()) return;
        if (appVisible && leagueId.equals(activeChatLeague)) return;   // already looking at this chat
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) return;
        title = title.length() > 120 ? title.substring(0, 120) : title;
        body = body.length() > 240 ? body.substring(0, 240) : body;

        String channel = "mention".equals(kind) ? "mentions" : "message".equals(kind) ? "messages" : "results";
        Intent open = new Intent(this, MainActivity.class)
                .setAction("com.kickoff.manager.OPEN_CHAT")
                .putExtra(MainActivity.EXTRA_OPEN_LEAGUE, leagueId)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, leagueId.hashCode(), open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        // What the lock screen shows instead of the message itself.
        Notification hidden = new Notification.Builder(this, channel)
                .setSmallIcon(R.drawable.ic_stat_ball)
                .setContentTitle("KickOff Manager")
                .setContentText("mention".equals(kind) ? "You were mentioned" : "dispute".equals(kind) ? "A result was disputed"
                        : ("result".equals(kind) || "opponent".equals(kind)) ? "A result was reported" : "New message")
                .build();

        Notification n = new Notification.Builder(this, channel)
                .setSmallIcon(R.drawable.ic_stat_ball)
                .setColor(0xFFC6F432)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setContentIntent(tap)
                .setGroup("league_" + leagueId)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(hidden)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .build();
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            try {
                nm.notify(messageId.hashCode(), n);
            } catch (SecurityException ignored) {
                // notifications not allowed on this phone
            }
        }
    }
}
