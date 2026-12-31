package cn.lazytoolbox.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationCompat;

public class ReminderAlarmReceiver extends BroadcastReceiver {
    public static final String CHANNEL_ID = "lazybox_reminders";

    @Override
    public void onReceive(Context context, Intent intent) {
        String reminderId = intent.getStringExtra("reminderId");
        String type = intent.getStringExtra("type");
        String title = intent.getStringExtra("title");
        String note = intent.getStringExtra("note");
        String slotKey = intent.getStringExtra("slotKey");
        int notifId = intent.getIntExtra("notifId", -1);
        if (notifId < 0) return;
        boolean isTest = intent.getBooleanExtra("isTest", false);

        synchronized (ReminderAlarmScheduler.class) {
            if (isTest || ReminderAlarmScheduler.delivered(context, notifId, reminderId, slotKey, intent.getLongExtra("triggerAt", 0))) {
                try { showReminderNotification(context, notifId, reminderId, type, title, note, slotKey, isTest, System.currentTimeMillis()); }
                catch (SecurityException ignored) { /* notification permission revoked */ }
            }
            if (!isTest) ReminderAlarmScheduler.rescheduleAll(context);
        }
    }

    public static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "吃药喝水与到期提醒",
                NotificationManager.IMPORTANCE_HIGH
            );
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[]{0, 260, 140, 260});
            ch.setDescription("到点锁屏也能准时响起，可直接点通知打卡");
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    public static void showReminderNotification(
        Context ctx,
        int notifId,
        String reminderId,
        String type,
        String title,
        String note,
        String slotKey,
        boolean isTest,
        long firedAt
    ) {
        ensureChannel(ctx);
        String safeType = type == null ? "med" : type;
        String safeTitle = (title == null || title.trim().isEmpty())
            ? ("water".equals(safeType) ? "该喝水了" : "bill".equals(safeType) ? "到期提醒" : "该吃药了")
            : title.trim();
        String safeBody = (note == null || note.trim().isEmpty())
            ? "点下方按钮直接打卡，无需打开 APP"
            : note.trim();

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }

        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(ctx, notifId + 1, openIntent, piFlags);

        Intent doneIntent = new Intent(ctx, ReminderActionReceiver.class);
        doneIntent.setAction(ReminderActionReceiver.ACTION_COMPLETE);
        doneIntent.putExtra("notifId", notifId);
        doneIntent.putExtra("reminderId", reminderId);
        doneIntent.putExtra("type", safeType);
        doneIntent.putExtra("slotKey", slotKey);
        doneIntent.putExtra("isTest", isTest);
        PendingIntent donePi = PendingIntent.getBroadcast(ctx, notifId + 2, doneIntent, piFlags);

        Intent snoozeIntent = new Intent(ctx, ReminderActionReceiver.class);
        snoozeIntent.setAction(ReminderActionReceiver.ACTION_SNOOZE);
        snoozeIntent.putExtra("notifId", notifId);
        snoozeIntent.putExtra("reminderId", reminderId);
        snoozeIntent.putExtra("type", safeType);
        snoozeIntent.putExtra("title", safeTitle);
        snoozeIntent.putExtra("note", safeBody);
        snoozeIntent.putExtra("slotKey", slotKey);
        snoozeIntent.putExtra("isTest", isTest);
        PendingIntent snoozePi = PendingIntent.getBroadcast(ctx, notifId + 3, snoozeIntent, piFlags);

        String doneLabel = "water".equals(safeType) ? "喝水 +1" : "bill".equals(safeType) ? "已处理" : "已吃药";

        android.os.Bundle metadata = new android.os.Bundle();
        metadata.putString("lazyId", reminderId);
        metadata.putString("lazySlot", slotKey);
        metadata.putString("lazyType", safeType);
        metadata.putBoolean("lazyTest", isTest);
        metadata.putLong("lazyFiredAt", firedAt);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ID)
            .addExtras(metadata)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(safeTitle)
            .setContentText(safeBody)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setVibrate(new long[]{0, 260, 140, 260})
            .setContentIntent(openPi)
            .addAction(0, doneLabel, donePi)
            .addAction(0, "10分钟后", snoozePi);

        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(notifId, builder.build());
        }
    }
}
