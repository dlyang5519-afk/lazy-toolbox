package cn.lazytoolbox.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.view.View;
import android.widget.RemoteViews;
import org.json.JSONArray;
import org.json.JSONObject;

public class LazyWidgetProvider extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int id : appWidgetIds) {
            appWidgetManager.updateAppWidget(id, buildRemoteViews(context));
        }
    }

    public static void refreshAll(Context ctx) {
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, LazyWidgetProvider.class));
            if (ids == null || ids.length == 0) return;
            RemoteViews rv = buildRemoteViews(ctx);
            for (int id : ids) {
                mgr.updateAppWidget(id, rv);
            }
        } catch (Exception ignored) {
        }
    }

    private static int piFlags() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return flags;
    }

    private static RemoteViews buildRemoteViews(Context ctx) {
        RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget_lazybox);
        String todayKey = ReminderAlarmScheduler.getTodayKey();

        // Water progress
        int waterToday = 0;
        int waterGoal = 8;
        try {
            JSONObject logs = new JSONObject(LazyPrefs.getWaterLogsJson(ctx));
            waterToday = logs.optInt(todayKey, 0);
        } catch (Exception ignored) {
        }

        // Pending medication
        String nextMedId = "";
        String nextMedSlot = "";
        String nextMedTitle = "";
        String nextMedTime = "";
        try {
            JSONArray rems = new JSONArray(LazyPrefs.getRemindersJson(ctx));
            for (int i = 0; i < rems.length(); i++) {
                JSONObject r = rems.optJSONObject(i);
                if (r == null || !r.optBoolean("enabled", true)) continue;
                String type = r.optString("type", "");
                if ("water".equals(type)) {
                    waterGoal = Math.max(1, r.optInt("dailyGoal", 8));
                } else if ("med".equals(type)) {
                    JSONArray times = r.optJSONArray("times");
                    JSONObject checkins = r.optJSONObject("checkins");
                    if (times == null) continue;
                    for (int t = 0; t < times.length(); t++) {
                        String hm = times.optString(t, "");
                        if (hm.isEmpty()) continue;
                        String sk = todayKey + "|" + hm;
                        boolean done = checkins != null && checkins.optLong(sk, 0L) > 0L;
                        if (!done && (nextMedTime.isEmpty() || hm.compareTo(nextMedTime) < 0)) {
                            nextMedId = r.optString("id", "");
                            nextMedSlot = sk;
                            nextMedTitle = r.optString("title", "吃药");
                            nextMedTime = hm;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }

        rv.setTextViewText(R.id.widget_water_status, "今日喝水 " + waterToday + " / " + waterGoal + " 杯");

        if (!nextMedId.isEmpty()) {
            rv.setTextViewText(R.id.widget_med_text, "待吃：" + nextMedTitle + " " + nextMedTime);
            rv.setViewVisibility(R.id.widget_med_btn, View.VISIBLE);
            Intent medIntent = new Intent(ctx, ReminderActionReceiver.class);
            medIntent.setAction(ReminderActionReceiver.ACTION_WIDGET_MED);
            medIntent.putExtra("reminderId", nextMedId);
            medIntent.putExtra("slotKey", nextMedSlot);
            medIntent.putExtra("type", "med");
            rv.setOnClickPendingIntent(
                R.id.widget_med_btn,
                PendingIntent.getBroadcast(ctx, 51002, medIntent, piFlags())
            );
        } else {
            rv.setTextViewText(R.id.widget_med_text, "今日吃药已全部完成");
            rv.setViewVisibility(R.id.widget_med_btn, View.GONE);
        }

        String clipText = LazyPrefs.getLastClipText(ctx);
        rv.setTextViewText(R.id.widget_clip_text, clipText.isEmpty() ? "暂无最新剪贴板" : clipText.substring(0, Math.min(200, clipText.length())));

        // Open main app when tapping card header
        Intent openMain = new Intent(ctx, MainActivity.class);
        openMain.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        rv.setOnClickPendingIntent(
            R.id.widget_title,
            PendingIntent.getActivity(ctx, 51000, openMain, piFlags())
        );

        // +1 Water
        Intent waterIntent = new Intent(ctx, ReminderActionReceiver.class);
        waterIntent.setAction(ReminderActionReceiver.ACTION_WIDGET_WATER);
        rv.setOnClickPendingIntent(
            R.id.widget_water_btn,
            PendingIntent.getBroadcast(ctx, 51001, waterIntent, piFlags())
        );

        // Copy latest text clip
        Intent copyIntent = new Intent(ctx, ReminderActionReceiver.class);
        copyIntent.setAction(ReminderActionReceiver.ACTION_WIDGET_COPY_CLIP);
        rv.setOnClickPendingIntent(
            R.id.widget_copy_btn,
            PendingIntent.getBroadcast(ctx, 51003, copyIntent, piFlags())
        );

        // Push current Android clipboard to PC
        Intent pushIntent = new Intent(ctx, ClipboardPushActivity.class);
        pushIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        rv.setOnClickPendingIntent(
            R.id.widget_push_btn,
            PendingIntent.getActivity(ctx, 51004, pushIntent, piFlags())
        );

        return rv;
    }
}
