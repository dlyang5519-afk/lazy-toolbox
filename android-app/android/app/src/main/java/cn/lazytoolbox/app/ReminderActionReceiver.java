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

public class ReminderActionReceiver extends BroadcastReceiver {
    public static final String ACTION_COMPLETE = "cn.lazytoolbox.app.ACTION_COMPLETE";
    public static final String ACTION_SNOOZE = "cn.lazytoolbox.app.ACTION_SNOOZE";
    public static final String ACTION_WIDGET_WATER = "cn.lazytoolbox.app.ACTION_WIDGET_WATER";
    public static final String ACTION_WIDGET_MED = "cn.lazytoolbox.app.ACTION_WIDGET_MED";
    public static final String ACTION_WIDGET_COPY_CLIP = "cn.lazytoolbox.app.ACTION_WIDGET_COPY_CLIP";

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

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
        String title = intent.getStringExtra("title");
        String note = intent.getStringExtra("note");
        String todayKey = ReminderAlarmScheduler.getTodayKey();
        long now = System.currentTimeMillis();

        if (ACTION_SNOOZE.equals(action)) {
            ReminderAlarmScheduler.scheduleSnooze(context, reminderId, slotKey, type, title, note, 10);
            try {
                JSONObject act = new JSONObject();
                act.put("kind", "snooze");
                act.put("reminderId", reminderId);
                act.put("slotKey", slotKey);
                act.put("minutes", 10);
                act.put("ts", now);
                LazyPrefs.enqueuePendingReminderAction(context, act);
            } catch (Exception ignored) {
            }
            Toast.makeText(context, "10 分钟后再提醒你", Toast.LENGTH_SHORT).show();

            final PendingResult pr = goAsync();
            final String origin = LazyPrefs.getPcOrigin(context);
            EXECUTOR.execute(() -> {
                try {
                    if (!origin.isEmpty() && reminderId != null && !reminderId.isEmpty()) {
                        PcHttpHelper.postSnooze(origin, reminderId, 10, slotKey);
                    }
                } catch (Exception ignored) {
                } finally {
                    pr.finish();
                }
            });
            return;
        }

        if (ACTION_WIDGET_WATER.equals(action) || (ACTION_COMPLETE.equals(action) && "water".equals(type))) {
            int nextCount = incrementLocalWater(context, todayKey, 1);
            LazyWidgetProvider.refreshAll(context);
            Toast.makeText(context, "喝水 +1（今日 " + nextCount + " 杯）", Toast.LENGTH_SHORT).show();
            ReminderAlarmScheduler.rescheduleAll(context);

            final PendingResult pr = goAsync();
            final String origin = LazyPrefs.getPcOrigin(context);
            EXECUTOR.execute(() -> {
                try {
                    if (!origin.isEmpty()) {
                        PcHttpHelper.postWaterLog(origin, todayKey, 1);
                    }
                } catch (Exception ignored) {
                } finally {
                    pr.finish();
                }
            });
            return;
        }

        if (ACTION_WIDGET_MED.equals(action) || ACTION_COMPLETE.equals(action)) {
            if (reminderId != null && !reminderId.isEmpty() && slotKey != null && !slotKey.isEmpty()) {
                markLocalCheckin(context, reminderId, slotKey, now);
                LazyWidgetProvider.refreshAll(context);
                ReminderAlarmScheduler.rescheduleAll(context);
                Toast.makeText(context, "已打卡！", Toast.LENGTH_SHORT).show();

                final PendingResult pr = goAsync();
                final String origin = LazyPrefs.getPcOrigin(context);
                EXECUTOR.execute(() -> {
                    try {
                        if (!origin.isEmpty()) {
                            PcHttpHelper.postCheckin(origin, reminderId, slotKey);
                        }
                    } catch (Exception ignored) {
                    } finally {
                        pr.finish();
                    }
                });
            }
        }
    }

    private int incrementLocalWater(Context ctx, String dateKey, int delta) {
        int next = delta;
        try {
            JSONObject logs = new JSONObject(LazyPrefs.getWaterLogsJson(ctx));
            next = Math.max(0, logs.optInt(dateKey, 0) + delta);
            logs.put(dateKey, next);
            LazyPrefs.setWaterLogsJson(ctx, logs.toString());

            JSONObject act = new JSONObject();
            act.put("kind", "water");
            act.put("dateKey", dateKey);
            act.put("delta", delta);
            act.put("ts", System.currentTimeMillis());
            LazyPrefs.enqueuePendingReminderAction(ctx, act);
        } catch (Exception ignored) {
        }
        return next;
    }

    private void markLocalCheckin(Context ctx, String reminderId, String slotKey, long ts) {
        try {
            JSONArray arr = new JSONArray(LazyPrefs.getRemindersJson(ctx));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject r = arr.optJSONObject(i);
                if (r != null && reminderId.equals(r.optString("id"))) {
                    JSONObject checkins = r.optJSONObject("checkins");
                    if (checkins == null) {
                        checkins = new JSONObject();
                        r.put("checkins", checkins);
                    }
                    checkins.put(slotKey, ts);
                    r.put("snoozedUntil", JSONObject.NULL);
                    break;
                }
            }
            LazyPrefs.setRemindersJson(ctx, arr.toString());

            JSONObject act = new JSONObject();
            act.put("kind", "checkin");
            act.put("reminderId", reminderId);
            act.put("slotKey", slotKey);
            act.put("ts", ts);
            LazyPrefs.enqueuePendingReminderAction(ctx, act);
        } catch (Exception ignored) {
        }
    }
}
