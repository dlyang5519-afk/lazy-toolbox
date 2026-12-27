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
        return String.format(
            Locale.US,
            "%04d-%02d-%02d",
            cal.get(Calendar.YEAR),
            cal.get(Calendar.MONTH) + 1,
            cal.get(Calendar.DAY_OF_MONTH)
        );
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

    public static void rescheduleAll(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        // Cancel previously scheduled alarms
        Set<String> oldCodes = LazyPrefs.getScheduledAlarmCodes(ctx);
        for (String codeStr : oldCodes) {
            try {
                int code = Integer.parseInt(codeStr);
                Intent intent = new Intent(ctx, ReminderAlarmReceiver.class);
                PendingIntent pi = PendingIntent.getBroadcast(ctx, code, intent, alarmFlags());
                am.cancel(pi);
            } catch (Exception ignored) {
            }
        }

        Set<String> newCodes = new HashSet<>();
        long now = System.currentTimeMillis();
        Calendar nowCal = Calendar.getInstance();
        nowCal.setTimeInMillis(now);
        String todayKey = getTodayKey(nowCal);

        JSONArray reminders;
        try {
            reminders = new JSONArray(LazyPrefs.getRemindersJson(ctx));
        } catch (Exception e) {
            LazyPrefs.setScheduledAlarmCodes(ctx, newCodes);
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

            // Snooze takes priority if in the future
            long snoozedUntil = rem.optLong("snoozedUntil", 0L);
            if (snoozedUntil > now + 5_000L) {
                String slotKey = rem.optString("snoozeSlotKey", todayKey + "|snooze");
                int code = stableCode(id + "|snooze");
                scheduleOne(ctx, am, code, snoozedUntil, id, type, title, note, slotKey);
                newCodes.add(String.valueOf(code));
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
                    if (slot.getTimeInMillis() <= now + 5_000L || doneToday) {
                        slot.add(Calendar.DAY_OF_YEAR, 1);
                    }
                    String targetSlotKey = getTodayKey(slot) + "|" + hmStr;
                    int code = stableCode(id + "|" + hmStr);
                    scheduleOne(ctx, am, code, slot.getTimeInMillis(), id, "med", title, note, targetSlotKey);
                    newCodes.add(String.valueOf(code));
                }
            } else if ("water".equals(type)) {
                int intervalMin = Math.max(15, Math.min(480, rem.optInt("intervalMinutes", 90)));
                int[] startHM = parseHM(rem.optString("startTime", "09:30"), 9, 30);
                int[] endHM = parseHM(rem.optString("endTime", "22:00"), 22, 0);
                long triggerAt = computeNextWaterTrigger(now, intervalMin, startHM, endHM);
                Calendar trigCal = Calendar.getInstance();
                trigCal.setTimeInMillis(triggerAt);
                String slotKey = getTodayKey(trigCal) + "|" + String.format(
                    Locale.US, "%02d:%02d", trigCal.get(Calendar.HOUR_OF_DAY), trigCal.get(Calendar.MINUTE)
                );
                int code = stableCode(id + "|water");
                scheduleOne(ctx, am, code, triggerAt, id, "water", title, note, slotKey);
                newCodes.add(String.valueOf(code));
            } else if ("bill".equals(type)) {
                long triggerAt = computeNextBillTrigger(rem, checkins, now);
                if (triggerAt > now + 5_000L) {
                    Calendar tc = Calendar.getInstance();
                    tc.setTimeInMillis(triggerAt);
                    String slotKey = getTodayKey(tc) + "|bill";
                    int code = stableCode(id + "|bill");
                    scheduleOne(ctx, am, code, triggerAt, id, "bill", title, note, slotKey);
                    newCodes.add(String.valueOf(code));
                }
            }
        }

        LazyPrefs.setScheduledAlarmCodes(ctx, newCodes);
    }

    private static long computeNextWaterTrigger(long now, int intervalMin, int[] startHM, int[] endHM) {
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
        long cursor = start.getTimeInMillis();
        while (cursor <= end.getTimeInMillis()) {
            if (cursor > now + 15_000L) return cursor;
            cursor += stepMs;
        }
        start.add(Calendar.DAY_OF_YEAR, 1);
        return start.getTimeInMillis();
    }

    private static long computeNextBillTrigger(JSONObject rem, JSONObject checkins, long now) {
        int[] hm = parseHM(rem.optString("time", "10:00"), 10, 0);
        int daysBefore = Math.max(0, Math.min(30, rem.optInt("remindDaysBefore", 2)));
        String cycle = rem.optString("cycle", "monthly");

        if ("once".equals(cycle)) {
            String targetDate = rem.optString("targetDate", "");
            String[] p = targetDate.split("-");
            if (p.length != 3) return 0L;
            try {
                Calendar due = Calendar.getInstance();
                due.set(Integer.parseInt(p[0]), Integer.parseInt(p[1]) - 1, Integer.parseInt(p[2]), hm[0], hm[1], 0);
                due.set(Calendar.MILLISECOND, 0);
                if (checkins != null && checkins.optLong(targetDate, 0L) > 0L) return 0L;
                due.add(Calendar.DAY_OF_YEAR, -daysBefore);
                if (due.getTimeInMillis() > now + 5_000L) return due.getTimeInMillis();
                // If already inside remind window, fire next day at configured time until checked
                Calendar retry = Calendar.getInstance();
                retry.setTimeInMillis(now);
                retry.set(Calendar.HOUR_OF_DAY, hm[0]);
                retry.set(Calendar.MINUTE, hm[1]);
                retry.set(Calendar.SECOND, 0);
                retry.set(Calendar.MILLISECOND, 0);
                if (retry.getTimeInMillis() <= now + 5_000L) retry.add(Calendar.DAY_OF_YEAR, 1);
                return retry.getTimeInMillis();
            } catch (Exception e) {
                return 0L;
            }
        }

        int dayOfMonth = Math.max(1, Math.min(31, rem.optInt("dayOfMonth", 1)));
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(now);
        for (int addMonth = 0; addMonth <= 2; addMonth++) {
            Calendar due = (Calendar) cal.clone();
            due.set(Calendar.DAY_OF_MONTH, 1);
            due.add(Calendar.MONTH, addMonth);
            int maxDay = due.getActualMaximum(Calendar.DAY_OF_MONTH);
            due.set(Calendar.DAY_OF_MONTH, Math.min(dayOfMonth, maxDay));
            due.set(Calendar.HOUR_OF_DAY, hm[0]);
            due.set(Calendar.MINUTE, hm[1]);
            due.set(Calendar.SECOND, 0);
            due.set(Calendar.MILLISECOND, 0);

            due.add(Calendar.DAY_OF_YEAR, -daysBefore);
            if (due.getTimeInMillis() > now + 5_000L) {
                return due.getTimeInMillis();
            }
        }
        return 0L;
    }

    public static void scheduleSnooze(
        Context ctx,
        String reminderId,
        String slotKey,
        String type,
        String title,
        String note,
        int minutes
    ) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long triggerAt = System.currentTimeMillis() + Math.max(1, minutes) * 60_000L;
        int code = stableCode(reminderId + "|snooze");
        scheduleOne(ctx, am, code, triggerAt, reminderId, type, title, note, slotKey);
        Set<String> codes = LazyPrefs.getScheduledAlarmCodes(ctx);
        codes.add(String.valueOf(code));
        LazyPrefs.setScheduledAlarmCodes(ctx, codes);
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
        return 40000 + (h % 50000);
    }
}
