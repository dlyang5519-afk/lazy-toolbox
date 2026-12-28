package cn.lazytoolbox.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Calendar;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

public final class ReminderAlarmScheduler {
    private ReminderAlarmScheduler() {}

    public static boolean canScheduleExact(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        return am != null && am.canScheduleExactAlarms();
    }

    public static String getTodayKey(Calendar cal) {
        return BillPlan.date(cal);
    }

    public static String getTodayKey() {
        return getTodayKey(Calendar.getInstance());
    }

    private static int[] parseHM(String hm, int defH, int defM) {
        try {
            String[] parts = String.valueOf(hm).trim().split(":");
            if (parts.length >= 2) {
                int h = Math.max(0, Math.min(23, Integer.parseInt(parts[0])));
                int m = Math.max(0, Math.min(59, Integer.parseInt(parts[1])));
                return new int[]{h, m};
            }
        } catch (Exception ignored) {
        }
        return new int[]{defH, defM};
    }

    private static int alarmFlags() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return flags;
    }

    public static synchronized void rescheduleAll(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        Set<String> oldCodes = LazyPrefs.getScheduledAlarmCodes(ctx);
        Set<String> newCodes = new HashSet<>();
        long now = System.currentTimeMillis();
        Calendar nowCal = Calendar.getInstance();
        nowCal.setTimeInMillis(now);
        String todayKey = getTodayKey(nowCal);

        JSONArray reminders;
        try {
            reminders = new JSONArray(LazyPrefs.getRemindersJson(ctx));
        } catch (Exception e) {
            return;
        }

        for (int i = 0; i < reminders.length(); i++) {
            JSONObject rem = reminders.optJSONObject(i);
            if (rem == null || !rem.optBoolean("enabled", true)) continue;

            String id = rem.optString("id", "");
            String type = rem.optString("type", "med");
            String title = rem.optString("title", "提醒");
            String note = rem.optString("note", "");
            JSONObject checkins = rem.optJSONObject("checkins");
            if (id.isEmpty()) continue;

            long created = rem.optLong("createdAt", 0L);
            JSONObject snoozes = AlarmSlots.snoozes(rem);
            Set<String> pending = new HashSet<>();
            for (java.util.Iterator<String> keys = snoozes.keys(); keys.hasNext();) {
                String slot = keys.next();
                String key = AlarmSlots.snooze(id, slot);
                long until = snoozes.optLong(slot);
                if (until <= lastDelivery(ctx, key) || (checkins != null && checkins.optLong(slot) > 0)) continue;
                int code = stableCode(key);
                scheduleOne(ctx, am, code, Math.max(now + 500L, until), id, type, title, note, slot);
                newCodes.add(String.valueOf(code));
                pending.add(slot);
            }

            if ("med".equals(type)) {
                JSONArray times = rem.optJSONArray("times");
                if (times == null) continue;
                for (int t = 0; t < times.length(); t++) {
                    String hmStr = times.optString(t, "");
                    if (hmStr.isEmpty()) continue;
                    int[] hm = parseHM(hmStr, 9, 0);
                    Calendar slot = Calendar.getInstance();
                    slot.setTimeInMillis(now);
                    slot.set(Calendar.HOUR_OF_DAY, hm[0]);
                    slot.set(Calendar.MINUTE, hm[1]);
                    slot.set(Calendar.SECOND, 0);
                    slot.set(Calendar.MILLISECOND, 0);

                    String slotKeyToday = todayKey + "|" + hmStr;
                    boolean doneToday = checkins != null && checkins.optLong(slotKeyToday, 0L) > 0L;
                    long target = slot.getTimeInMillis();
                    if (target + 60_000L <= created || target <= lastDelivery(ctx, id + "|" + hmStr)
                        || doneToday || pending.contains(slotKeyToday)) {
                        slot.add(Calendar.DAY_OF_YEAR, 1);
                    }
                    String targetSlotKey = getTodayKey(slot) + "|" + hmStr;
                    int code = stableCode(id + "|" + hmStr);
                    scheduleOne(ctx, am, code, Math.max(now + 500L, slot.getTimeInMillis()), id, "med", title, note, targetSlotKey);
                    newCodes.add(String.valueOf(code));
                }
            } else if ("water".equals(type)) {
                int intervalMin = Math.max(15, Math.min(480, rem.optInt("intervalMinutes", 90)));
                int[] startHM = parseHM(rem.optString("startTime", "09:30"), 9, 30);
                int[] endHM = parseHM(rem.optString("endTime", "22:00"), 22, 0);
                if (!pending.isEmpty()) continue;
                long last = Math.max(rem.optLong("lastFiredAt"), lastDelivery(ctx, id + "|water"));
                long triggerAt = computeNextWaterTrigger(now, last, intervalMin, startHM, endHM);
                Calendar trigCal = Calendar.getInstance();
                trigCal.setTimeInMillis(triggerAt);
                String slotKey = getTodayKey(trigCal) + "|" + String.format(
                    Locale.US, "%02d:%02d", trigCal.get(Calendar.HOUR_OF_DAY), trigCal.get(Calendar.MINUTE)
                );
                int code = stableCode(id + "|water");
                scheduleOne(ctx, am, code, triggerAt, id, "water", title, note, slotKey);
                newCodes.add(String.valueOf(code));
            } else if ("bill".equals(type)) {
                int[] hm = parseHM(rem.optString("time"), 10, 0);
                String once = "once".equals(rem.optString("cycle")) ? rem.optString("targetDate") : null;
                long earliest = Math.max(created - 59999L, lastDelivery(ctx, id + "|bill") + 1L);
                BillPlan plan = BillPlan.next(nowCal, hm[0], hm[1], once,
                    Math.max(1, Math.min(31, rem.optInt("dayOfMonth", 1))),
                    Math.max(0, Math.min(30, rem.optInt("remindDaysBefore", 2))),
                    slot -> checkins != null && checkins.optLong(slot) > 0, earliest);
                if (plan != null && !pending.contains(plan.slot)) {
                    int code = stableCode(id + "|bill");
                    scheduleOne(ctx, am, code, Math.max(now + 500L, plan.alarm), id, type, title, note, plan.slot);
                    newCodes.add(String.valueOf(code));
                }
            }
        }
        // Replacing the same PendingIntent updates its alarm. Only cancel obsolete slots.
        oldCodes.removeAll(newCodes);
        for (String raw : oldCodes) {
            int code = Integer.parseInt(raw);
            PendingIntent pi = PendingIntent.getBroadcast(ctx, code, new Intent(ctx, ReminderAlarmReceiver.class), alarmFlags());
            am.cancel(pi);
        }
        LazyPrefs.setScheduledAlarmCodes(ctx, newCodes);
        cancelObsolete(ctx, reminders);
    }

    private static long computeNextWaterTrigger(long now, long last, int intervalMin, int[] startHM, int[] endHM) {
        Calendar start = Calendar.getInstance();
        start.setTimeInMillis(now);
        start.set(Calendar.HOUR_OF_DAY, startHM[0]);
        start.set(Calendar.MINUTE, startHM[1]);
        start.set(Calendar.SECOND, 0);
        start.set(Calendar.MILLISECOND, 0);

        Calendar end = Calendar.getInstance();
        end.setTimeInMillis(now);
        end.set(Calendar.HOUR_OF_DAY, endHM[0]);
        end.set(Calendar.MINUTE, endHM[1]);
        end.set(Calendar.SECOND, 0);
        end.set(Calendar.MILLISECOND, 0);

        long stepMs = intervalMin * 60_000L;
        long cursor = Math.max(start.getTimeInMillis(), last > 0 ? last + stepMs : now + stepMs);
        cursor = Math.max(cursor, now + 500L);
        if (cursor <= end.getTimeInMillis()) return cursor;
        start.add(Calendar.DAY_OF_YEAR, 1);
        return start.getTimeInMillis();
    }

    private static long lastDelivery(Context ctx, String key) {
        return ctx.getSharedPreferences("alarm_delivery", Context.MODE_PRIVATE)
            .getLong(String.valueOf(stableCode(key)), 0);
    }

    static synchronized boolean delivered(Context ctx, int code, String id, String slot, long trigger) {
        if (slot == null || id == null || trigger <= 0) return false;
        if (!LazyPrefs.getScheduledAlarmCodes(ctx).contains(String.valueOf(code))) return false;
        try {
            JSONArray list = new JSONArray(LazyPrefs.getRemindersJson(ctx));
            for (int i = 0; i < list.length(); i++) {
                JSONObject rem = list.getJSONObject(i);
                if (!rem.optString("id").equals(id)) continue;
                JSONObject checks = rem.optJSONObject("checkins");
                if (!rem.optBoolean("enabled", true) || (checks != null && checks.optLong(slot) > 0)) return false;
                long now = System.currentTimeMillis();
                String regular = AlarmSlots.regular(id, rem.optString("type"), slot);
                String snooze = AlarmSlots.snooze(id, slot);
                if (trigger <= lastDelivery(ctx, code == stableCode(snooze) ? snooze : regular)) return false;
                long mark = Math.max(now, trigger);
                android.content.SharedPreferences.Editor edit = ctx.getSharedPreferences("alarm_delivery", Context.MODE_PRIVATE)
                    .edit().putLong(String.valueOf(code), mark);
                if (code == stableCode(snooze)) edit.putLong(String.valueOf(stableCode(regular)), mark);
                edit.apply();
                return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    // An alarm can fire just as the PC advances its timer. Use the same receipt
    // for both paths, including after a reconnect that cleared a due snooze.
    static synchronized void dueFromPc(Context ctx, JSONObject event) {
        if (event.optBoolean("isTest")) return;
        String id = event.optString("reminderId"), slot = event.optString("slotKey");
        String type = event.optString("type");
        String regular = AlarmSlots.regular(id, type, slot);
        long until = event.optLong("snoozedUntil");
        String key = until > 0 ? AlarmSlots.snooze(id, slot) : regular;
        long last = lastDelivery(ctx, key);
        long fired = event.optLong("firedAt");
        if (fired <= 0 || (until > 0 && last >= until)) return;
        Calendar day = Calendar.getInstance();
        day.setTimeInMillis(fired);
        day.set(Calendar.HOUR_OF_DAY, 0);
        day.set(Calendar.MINUTE, 0);
        day.set(Calendar.SECOND, 0);
        day.set(Calendar.MILLISECOND, 0);
        if (until == 0 && !"water".equals(type) && last >= day.getTimeInMillis()) return;
        JSONArray list;
        try { list = new JSONArray(LazyPrefs.getRemindersJson(ctx)); }
        catch (Exception e) { return; }
        for (int i = 0; i < list.length(); i++) {
            JSONObject rem = list.optJSONObject(i);
            if (rem == null || !id.equals(rem.optString("id")) || !rem.optBoolean("enabled", true)) continue;
            JSONObject checks = rem.optJSONObject("checkins");
            if ((checks != null && checks.optLong(slot) > 0) || AlarmSlots.snoozes(rem).optLong(slot) > until) return;
            if ("water".equals(type) && (rem.optLong("lastDrinkAt") >= fired ||
                (until == 0 && fired - last < rem.optLong("intervalMinutes", 90) * 60000L))) return;
            long now = System.currentTimeMillis();
            long mark = Math.max(now, Math.max(fired, until));
            int code = stableCode(key);
            ctx.getSharedPreferences("alarm_delivery", Context.MODE_PRIVATE).edit()
                .putLong(String.valueOf(code), mark).putLong(String.valueOf(stableCode(regular)), mark).apply();
            ReminderAlarmReceiver.showReminderNotification(ctx, code, id, type, event.optString("title"),
                event.optString("message"), slot, false);
            rescheduleAll(ctx);
            return;
        }
    }

    // Notification lifetime and AlarmManager lifetime are independent. In particular,
    // removing the last one-shot alarm must not retract the notification just posted.
    private static void cancelObsolete(Context ctx, JSONArray list) {
        android.app.NotificationManager nm = ctx.getSystemService(android.app.NotificationManager.class);
        if (nm == null) return;
        for (android.service.notification.StatusBarNotification n : nm.getActiveNotifications()) {
            android.os.Bundle extras = n.getNotification().extras;
            String id = extras.getString("lazyId"), slot = extras.getString("lazySlot");
            if (id == null || slot == null || extras.getBoolean("lazyTest")) continue;
            boolean keep = false;
            for (int i = 0; i < list.length(); i++) {
                JSONObject rem = list.optJSONObject(i);
                if (rem == null || !id.equals(rem.optString("id")) || !rem.optBoolean("enabled", true)) continue;
                JSONObject checks = rem.optJSONObject("checkins");
                keep = (checks == null || checks.optLong(slot) == 0) &&
                    AlarmSlots.snoozes(rem).optLong(slot) <= System.currentTimeMillis();
                if ("water".equals(rem.optString("type")) && rem.optLong("lastDrinkAt") >= n.getPostTime()) keep = false;
                break;
            }
            if (!keep) nm.cancel(n.getId());
        }
    }

    static void cancelResolved(Context ctx, String id, String type, String slot) {
        android.app.NotificationManager nm = ctx.getSystemService(android.app.NotificationManager.class);
        if (nm == null) return;
        for (android.service.notification.StatusBarNotification n : nm.getActiveNotifications()) {
            android.os.Bundle extras = n.getNotification().extras;
            if (extras.getBoolean("lazyTest") || !extras.containsKey("lazyId")) continue;
            if (id == null || id.isEmpty()) {
                if ("water".equals(type) && "water".equals(extras.getString("lazyType"))) nm.cancel(n.getId());
            } else if (id.equals(extras.getString("lazyId")) &&
                (slot == null || slot.isEmpty() || slot.equals(extras.getString("lazySlot")))) nm.cancel(n.getId());
        }
    }

    private static void scheduleOne(
        Context ctx,
        AlarmManager am,
        int requestCode,
        long triggerAtMs,
        String reminderId,
        String type,
        String title,
        String note,
        String slotKey
    ) {
        Intent intent = new Intent(ctx, ReminderAlarmReceiver.class);
        intent.putExtra("reminderId", reminderId);
        intent.putExtra("type", type);
        intent.putExtra("title", title);
        intent.putExtra("note", note);
        intent.putExtra("slotKey", slotKey);
        intent.putExtra("notifId", requestCode);
        intent.putExtra("triggerAt", triggerAtMs);
        PendingIntent pi = PendingIntent.getBroadcast(ctx, requestCode, intent, alarmFlags());

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !am.canScheduleExactAlarms()) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            }
        } catch (SecurityException e) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            }
        }
    }

    public static int stableCode(String key) {
        int h = key.hashCode() & 0x0fffffff;
        return 40000 + h;
    }
}
