package cn.lazytoolbox.app;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

public class ReminderActionReceiver extends BroadcastReceiver {
    public static final String ACTION_COMPLETE = "cn.lazytoolbox.app.ACTION_COMPLETE";
    public static final String ACTION_SNOOZE = "cn.lazytoolbox.app.ACTION_SNOOZE";
    public static final String ACTION_WIDGET_WATER = "cn.lazytoolbox.app.ACTION_WIDGET_WATER";
    public static final String ACTION_WIDGET_MED = "cn.lazytoolbox.app.ACTION_WIDGET_MED";
    public static final String ACTION_WIDGET_COPY_CLIP = "cn.lazytoolbox.app.ACTION_WIDGET_COPY_CLIP";

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private static final AtomicBoolean UPLOADING = new AtomicBoolean();
    private static final AtomicBoolean RETRY = new AtomicBoolean();

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (action == null) return;

        int notifId = intent.getIntExtra("notifId", -1);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (notifId > 0 && nm != null) {
            nm.cancel(notifId);
        }

        if (ACTION_WIDGET_COPY_CLIP.equals(action)) {
            String text = LazyPrefs.getLastClipText(context);
            if (text.isEmpty()) {
                Toast.makeText(context, "暂无最新文本剪贴板", Toast.LENGTH_SHORT).show();
                return;
            }
            ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("懒人工具箱", text));
                Toast.makeText(context, "已复制最新剪贴板", Toast.LENGTH_SHORT).show();
            }
            return;
        }

        boolean isTest = intent.getBooleanExtra("isTest", false);
        if (isTest) {
            Toast.makeText(
                context,
                ACTION_SNOOZE.equals(action) ? "测试：10 分钟后再提醒" : "测试打卡成功！",
                Toast.LENGTH_SHORT
            ).show();
            return;
        }

        String reminderId = intent.getStringExtra("reminderId");
        String type = intent.getStringExtra("type");
        String slotKey = intent.getStringExtra("slotKey");
        boolean water = ACTION_WIDGET_WATER.equals(action) ||
            (ACTION_COMPLETE.equals(action) && "water".equals(type));
        boolean snooze = ACTION_SNOOZE.equals(action);
        if (!water && (reminderId == null || slotKey == null)) return;
        String today = ReminderAlarmScheduler.getTodayKey();
        if (ACTION_WIDGET_MED.equals(action) && !slotKey.startsWith(today + "|")) {
            LazyWidgetProvider.refreshAll(context);
            Toast.makeText(context, "日期已切换，请确认今天的时段", Toast.LENGTH_SHORT).show();
            return;
        }
        long now = System.currentTimeMillis();
        try {
            JSONObject op = new JSONObject().put("opId", java.util.UUID.randomUUID().toString())
                .put("ts", now).put("kind", water ? "water" : snooze ? "snooze" : "checkin");
            String message;
            synchronized (LazyPrefs.class) {
                JSONArray reminders = new JSONArray(LazyPrefs.getRemindersJson(context));
                JSONObject logs = new JSONObject(LazyPrefs.getWaterLogsJson(context));
                if (water) {
                    int count = logs.optInt(today) + 1;
                    logs.put(today, count);
                    op.put("dateKey", today).put("delta", 1);
                    message = "喝水 +1（今日 " + count + " 杯）";
                } else {
                    op.put("reminderId", reminderId).put("slotKey", slotKey);
                    if (snooze) op.put("minutes", 10);
                    message = snooze ? "10 分钟后再提醒你" : "已打卡！";
                }
                for (int i = 0; i < reminders.length(); i++) {
                    JSONObject rem = reminders.getJSONObject(i);
                    if (water) {
                        if (!"water".equals(rem.optString("type"))) continue;
                        rem.put("lastFiredAt", now).put("lastDrinkAt", now);
                    } else {
                        if (!reminderId.equals(rem.optString("id"))) continue;
                        if (snooze) {
                            rem.put("snoozedAt", now);
                            AlarmSlots.set(rem, slotKey, now + 600_000L);
                            continue;
                        }
                        JSONObject checks = rem.optJSONObject("checkins");
                        if (checks == null) checks = new JSONObject();
                        rem.put("checkins", checks.put(slotKey, now));
                    }
                    AlarmSlots.set(rem, slotKey, 0);
                }
                LazyPrefs.record(context, op, reminders, logs);
            }
            ReminderAlarmScheduler.cancelResolved(context, water ? null : reminderId, water ? "water" : type, slotKey);
            LazyWidgetProvider.refreshAll(context);
            ReminderAlarmScheduler.rescheduleAll(context);
            Toast.makeText(context, message, Toast.LENGTH_SHORT).show();
            RETRY.set(true);
            if (!UPLOADING.compareAndSet(false, true)) return;
            final PendingResult result = goAsync();
            EXECUTOR.execute(() -> {
                try {
                    long start = android.os.SystemClock.elapsedRealtime();
                    do {
                        RETRY.set(false);
                        PcHttpHelper.syncReminders(context, LazyPrefs.getPcOrigin(context));
                    } while (RETRY.get() && android.os.SystemClock.elapsedRealtime() - start < 2000);
                } catch (Exception ignored) { /* durable outbox will retry on reconnect */ }
                finally { UPLOADING.set(false); result.finish(); }
            });
        } catch (Exception e) {
            Toast.makeText(context, "记录失败，请打开应用重试", Toast.LENGTH_SHORT).show();
        }
    }
}
