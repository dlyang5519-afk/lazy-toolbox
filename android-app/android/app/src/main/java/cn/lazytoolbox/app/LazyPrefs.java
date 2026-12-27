package cn.lazytoolbox.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.HashSet;
import java.util.Set;

public final class LazyPrefs {
    private static final String PREF_NAME = "lazytoolbox_prefs";
    private static final String KEY_PC_ORIGIN = "pc_origin";
    private static final String KEY_BG_SYNC = "bg_sync_enabled";
    private static final String KEY_AUTO_SAVE_IMG = "auto_save_images";
    private static final String KEY_LAST_CLIP_ID = "last_synced_clip_id";
    private static final String KEY_LAST_SENT_SIG = "last_sent_sig";
    private static final String KEY_SAVED_GALLERY_IDS = "saved_gallery_ids";
    private static final String KEY_PENDING_SHARES = "pending_shares_json";
    private static final String KEY_REMINDERS_JSON = "reminders_json";
    private static final String KEY_WATER_LOGS_JSON = "water_logs_json";
    private static final String KEY_PENDING_REM_ACTIONS = "pending_reminder_actions_json";
    private static final String KEY_ALARM_CODES = "scheduled_alarm_codes";
    private static final String KEY_LAST_CLIP_TEXT = "last_clip_text";

    private LazyPrefs() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
    }

    public static String normalizeOrigin(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim().replaceAll("/+$", "");
        if (trimmed.isEmpty()) return "";
        if (trimmed.matches("(?i)^https?://.*")) return trimmed;
        return "http://" + trimmed;
    }

    public static String getPcOrigin(Context ctx) {
        return normalizeOrigin(prefs(ctx).getString(KEY_PC_ORIGIN, ""));
    }

    public static void setPcOrigin(Context ctx, String origin) {
        prefs(ctx).edit().putString(KEY_PC_ORIGIN, normalizeOrigin(origin)).apply();
    }

    public static boolean isBgSyncEnabled(Context ctx) {
        return prefs(ctx).getBoolean(KEY_BG_SYNC, true);
    }

    public static void setBgSyncEnabled(Context ctx, boolean enabled) {
        prefs(ctx).edit().putBoolean(KEY_BG_SYNC, enabled).apply();
    }

    public static boolean isAutoSaveImages(Context ctx) {
        return prefs(ctx).getBoolean(KEY_AUTO_SAVE_IMG, true);
    }

    public static void setAutoSaveImages(Context ctx, boolean enabled) {
        prefs(ctx).edit().putBoolean(KEY_AUTO_SAVE_IMG, enabled).apply();
    }

    public static String getLastSyncedClipId(Context ctx) {
        return prefs(ctx).getString(KEY_LAST_CLIP_ID, "");
    }

    public static void setLastSyncedClipId(Context ctx, String id) {
        prefs(ctx).edit().putString(KEY_LAST_CLIP_ID, id == null ? "" : id).apply();
    }

    public static String getLastSentSignature(Context ctx) {
        return prefs(ctx).getString(KEY_LAST_SENT_SIG, "");
    }

    public static void setLastSentSignature(Context ctx, String sig) {
        prefs(ctx).edit().putString(KEY_LAST_SENT_SIG, sig == null ? "" : sig).apply();
    }

    public static boolean hasSavedGalleryId(Context ctx, String id) {
        if (id == null || id.isEmpty()) return false;
        Set<String> set = prefs(ctx).getStringSet(KEY_SAVED_GALLERY_IDS, null);
        return set != null && set.contains(id);
    }

    public static void markSavedGalleryId(Context ctx, String id) {
        if (id == null || id.isEmpty()) return;
        Set<String> oldSet = prefs(ctx).getStringSet(KEY_SAVED_GALLERY_IDS, null);
        Set<String> next = new HashSet<>();
        if (oldSet != null) {
            int kept = 0;
            for (String s : oldSet) {
                next.add(s);
                if (++kept >= 120) break;
            }
        }
        next.add(id);
        prefs(ctx).edit().putStringSet(KEY_SAVED_GALLERY_IDS, next).apply();
    }

    public static synchronized void enqueuePendingShare(Context ctx, String text, boolean openOnPc) {
        if (text == null || text.trim().isEmpty()) return;
        try {
            String raw = prefs(ctx).getString(KEY_PENDING_SHARES, "[]");
            JSONArray arr = new JSONArray(raw);
            JSONObject obj = new JSONObject();
            obj.put("text", text.trim());
            obj.put("openOnPc", openOnPc);
            obj.put("createdAt", System.currentTimeMillis());
            arr.put(obj);
            // Keep at most last 50 queued text shares
            while (arr.length() > 50) {
                JSONArray trimmed = new JSONArray();
                for (int i = 1; i < arr.length(); i++) {
                    trimmed.put(arr.get(i));
                }
                arr = trimmed;
            }
            prefs(ctx).edit().putString(KEY_PENDING_SHARES, arr.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    public static synchronized JSONArray consumePendingShares(Context ctx) {
        String raw = prefs(ctx).getString(KEY_PENDING_SHARES, "[]");
        prefs(ctx).edit().putString(KEY_PENDING_SHARES, "[]").apply();
        try {
            return new JSONArray(raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    public static String getRemindersJson(Context ctx) {
        return prefs(ctx).getString(KEY_REMINDERS_JSON, "[]");
    }

    public static void setRemindersJson(Context ctx, String json) {
        prefs(ctx).edit().putString(KEY_REMINDERS_JSON, json == null ? "[]" : json).apply();
    }

    public static String getWaterLogsJson(Context ctx) {
        return prefs(ctx).getString(KEY_WATER_LOGS_JSON, "{}");
    }

    public static void setWaterLogsJson(Context ctx, String json) {
        prefs(ctx).edit().putString(KEY_WATER_LOGS_JSON, json == null ? "{}" : json).apply();
    }

    public static Set<String> getScheduledAlarmCodes(Context ctx) {
        Set<String> raw = prefs(ctx).getStringSet(KEY_ALARM_CODES, null);
        return raw == null ? new HashSet<>() : new HashSet<>(raw);
    }

    public static void setScheduledAlarmCodes(Context ctx, Set<String> codes) {
        prefs(ctx).edit().putStringSet(KEY_ALARM_CODES, codes == null ? new HashSet<>() : new HashSet<>(codes)).apply();
    }

    public static String getLastClipText(Context ctx) {
        return prefs(ctx).getString(KEY_LAST_CLIP_TEXT, "");
    }

    public static void setLastClipText(Context ctx, String text) {
        String trimmed = text == null ? "" : text.trim();
        if (trimmed.length() > 200) trimmed = trimmed.substring(0, 200);
        prefs(ctx).edit().putString(KEY_LAST_CLIP_TEXT, trimmed).apply();
    }

    public static synchronized void enqueuePendingReminderAction(Context ctx, JSONObject action) {
        if (action == null) return;
        try {
            String raw = prefs(ctx).getString(KEY_PENDING_REM_ACTIONS, "[]");
            JSONArray arr = new JSONArray(raw);
            arr.put(action);
            while (arr.length() > 80) {
                JSONArray trimmed = new JSONArray();
                for (int i = 1; i < arr.length(); i++) {
                    trimmed.put(arr.get(i));
                }
                arr = trimmed;
            }
            prefs(ctx).edit().putString(KEY_PENDING_REM_ACTIONS, arr.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    public static synchronized JSONArray consumePendingReminderActions(Context ctx) {
        String raw = prefs(ctx).getString(KEY_PENDING_REM_ACTIONS, "[]");
        prefs(ctx).edit().putString(KEY_PENDING_REM_ACTIONS, "[]").apply();
        try {
            return new JSONArray(raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }
}
