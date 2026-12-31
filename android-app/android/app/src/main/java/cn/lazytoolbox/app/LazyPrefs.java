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
    private static final String KEY_AUTO_SYNC_SCREENSHOTS = "auto_sync_screenshots";
    private static final String SCREEN_SESSION = "screenshot_session";
    private static final String SCREEN_SINCE = "screenshot_since";
    private static final String SCREEN_SENT = "screenshot_sent";
    private static final String KEY_LAST_CLIP_ID = "last_synced_clip_id";
    private static final String KEY_LAST_SENT_SIG = "last_sent_sig";
    private static final String KEY_SAVED_GALLERY_IDS = "saved_gallery_ids";
    private static final String KEY_PENDING_SHARES = "pending_shares_json";
    private static final String KEY_REMINDERS_JSON = "reminders_json";
    private static final String KEY_WATER_LOGS_JSON = "water_logs_json";
    private static final String KEY_PENDING_REM_ACTIONS = "pending_reminder_actions_json";
    private static final String KEY_SERVER_ACKED_IDS = "server_acked_ids_json";
    private static final String KEY_ALARM_CODES = "scheduled_alarm_codes";
    private static final String KEY_LAST_CLIP_TEXT = "last_clip_text";

    private LazyPrefs() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
    }

    public static String normalizeOrigin(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        int end = trimmed.length();
        while (end > 0 && trimmed.charAt(end - 1) == '/') end--;
        if (end == 0) return "";
        trimmed = trimmed.substring(0, end);
        if (trimmed.regionMatches(true, 0, "http://", 0, 7) || trimmed.regionMatches(true, 0, "https://", 0, 8)) return trimmed;
        return "http://" + trimmed;
    }

    public static String getPcOrigin(Context ctx) {
        return normalizeOrigin(prefs(ctx).getString(KEY_PC_ORIGIN, ""));
    }

    public static synchronized void setPcOrigin(Context ctx, String origin) {
        String next = normalizeOrigin(origin);
        if (!next.equals(getPcOrigin(ctx))) {
            prefs(ctx).edit().putString(KEY_PC_ORIGIN, next)
                .remove("server_revision")
                .remove(KEY_SERVER_ACKED_IDS)
                .apply();
        }
    }

    public static boolean isBgSyncEnabled(Context ctx) {
        return prefs(ctx).getBoolean(KEY_BG_SYNC, true);
    }

    public static synchronized void setBgSyncEnabled(Context ctx, boolean enabled) {
        setSwitch(ctx, KEY_BG_SYNC, enabled);
    }

    public static boolean isAutoSaveImages(Context ctx) {
        return prefs(ctx).getBoolean(KEY_AUTO_SAVE_IMG, true);
    }

    public static void setAutoSaveImages(Context ctx, boolean enabled) {
        prefs(ctx).edit().putBoolean(KEY_AUTO_SAVE_IMG, enabled).apply();
    }

    public static boolean isAutoSyncScreenshots(Context ctx) {
        return prefs(ctx).getBoolean(KEY_AUTO_SYNC_SCREENSHOTS, false);
    }

    public static synchronized void setAutoSyncScreenshots(Context ctx, boolean enabled) {
        setSwitch(ctx, KEY_AUTO_SYNC_SCREENSHOTS, enabled);
    }

    private static void setSwitch(Context ctx, String key, boolean enabled) {
        SharedPreferences.Editor edit = prefs(ctx).edit().putBoolean(key, enabled);
        if (!enabled) edit.remove(SCREEN_SESSION).remove(SCREEN_SENT).remove(SCREEN_SINCE);
        edit.apply();
    }

    static synchronized String watchScreenshots(Context ctx) {
        if (!isBgSyncEnabled(ctx) || !isAutoSyncScreenshots(ctx)) return null;
        SharedPreferences prefs = prefs(ctx);
        String session = prefs.getString(SCREEN_SESSION, null);
        if (session == null) {
            session = java.util.UUID.randomUUID().toString();
            prefs.edit().putString(SCREEN_SESSION, session)
                .putLong(SCREEN_SINCE, System.currentTimeMillis() / 1000L).apply();
        }
        return session;
    }

    static synchronized ScreenshotBatch screenshots(Context ctx, String session) {
        SharedPreferences prefs = prefs(ctx);
        if (session == null || !session.equals(prefs.getString(SCREEN_SESSION, null))) return null;
        return new ScreenshotBatch(session, prefs.getLong(SCREEN_SINCE, Long.MAX_VALUE),
            prefs.getStringSet(SCREEN_SENT, java.util.Collections.emptySet()));
    }

    static synchronized void saveScreenshots(Context ctx, ScreenshotBatch batch) {
        SharedPreferences prefs = prefs(ctx);
        if (!batch.session.equals(prefs.getString(SCREEN_SESSION, null))) return;
        prefs.edit().putLong(SCREEN_SINCE, batch.since).putStringSet(SCREEN_SENT, new HashSet<>(batch.sent)).apply();
    }

    public static String getLastSyncedClipId(Context ctx) {
        return prefs(ctx).getString(KEY_LAST_CLIP_ID, "");
    }

    public static void setLastSyncedClipId(Context ctx, String id) {
        prefs(ctx).edit().putString(KEY_LAST_CLIP_ID, id == null ? "" : id).apply();
    }

    static boolean skipImagePush(String own, String authority, String path, String sig, String previous) {
        return sig.equals(previous) || (own.equals(authority) && path != null && path.startsWith("/cache/clip_sync/"));
    }

    static String textSignature(String text) {
        return "t:" + java.util.UUID.nameUUIDFromBytes(text.trim().getBytes(java.nio.charset.StandardCharsets.UTF_8));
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

    public static synchronized void enqueuePendingShare(Context ctx, String text, boolean openOnPc, String opId) {
        if (text == null || text.trim().isEmpty()) return;
        try {
            String raw = prefs(ctx).getString(KEY_PENDING_SHARES, "[]");
            JSONArray arr = new JSONArray(raw);
            JSONObject obj = new JSONObject();
            obj.put("opId", opId);
            obj.put("text", text.trim());
            obj.put("openOnPc", openOnPc);
            obj.put("createdAt", System.currentTimeMillis());
            arr.put(obj);
            prefs(ctx).edit().putString(KEY_PENDING_SHARES, arr.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    public static synchronized JSONArray consumePendingShares(Context ctx, JSONArray acknowledged) {
        try {
            Set<String> ids = new HashSet<>();
            for (int i = 0; i < acknowledged.length(); i++) ids.add(acknowledged.getString(i));
            JSONArray items = new JSONArray(prefs(ctx).getString(KEY_PENDING_SHARES, "[]"));
            JSONArray next = new JSONArray();
            boolean changed = false;
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.getJSONObject(i);
                if (!item.has("opId")) {
                    item.put("opId", java.util.UUID.randomUUID().toString());
                    changed = true;
                }
                if (ids.contains(item.getString("opId"))) changed = true;
                else next.put(item);
            }
            if (changed) prefs(ctx).edit().putString(KEY_PENDING_SHARES, next.toString()).apply();
            return next;
        } catch (Exception e) { return new JSONArray(); }
    }

    public static String getRemindersJson(Context ctx) {
        return prefs(ctx).getString(KEY_REMINDERS_JSON, "[]");
    }

    public static String getWaterLogsJson(Context ctx) {
        return prefs(ctx).getString(KEY_WATER_LOGS_JSON, "{}");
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
        prefs(ctx).edit().putString(KEY_LAST_CLIP_TEXT, trimmed).apply();
    }

    // Retain actions until the WebView confirms a durable local handoff.
    public static synchronized JSONArray pendingActions(Context ctx) {
        try {
            JSONArray actions = new JSONArray(prefs(ctx).getString(KEY_PENDING_REM_ACTIONS, "[]"));
            boolean migrated = false;
            for (int i = 0; i < actions.length(); i++) {
                JSONObject action = actions.getJSONObject(i);
                if (action.has("opId")) continue;
                action.put("opId", java.util.UUID.randomUUID().toString());
                if ("water".equals(action.optString("kind"))) {
                    // v1 may already have POSTed this delta before a crash.
                    String date = action.optString("dateKey");
                    action.put("legacyCount", new JSONObject(getWaterLogsJson(ctx)).optInt(date));
                }
                migrated = true;
            }
            if (migrated) prefs(ctx).edit().putString(KEY_PENDING_REM_ACTIONS, actions.toString()).apply();
            return actions;
        } catch (Exception e) { return new JSONArray(); }
    }

    static synchronized void record(Context ctx, JSONObject action, JSONArray reminders, JSONObject water) {
        JSONArray pending = pendingActions(ctx).put(action);
        prefs(ctx).edit().putString(KEY_PENDING_REM_ACTIONS, pending.toString())
            .putString(KEY_REMINDERS_JSON, reminders.toString())
            .putString(KEY_WATER_LOGS_JSON, water.toString()).apply();
    }

    static synchronized JSONArray forUpload(Context ctx) throws Exception {
        JSONArray actions = new JSONArray(prefs(ctx).getString("web_pending", "[]"));
        JSONArray nativeActions = pendingActions(ctx);
        for (int i = 0; i < nativeActions.length(); i++) actions.put(nativeActions.get(i));
        return actions;
    }

    static synchronized JSONObject snapshotForWeb(Context ctx) {
        JSONObject out = new JSONObject();
        try {
            out.put("actions", pendingActions(ctx));
            JSONObject snapshot = new JSONObject();
            snapshot.put("reminders", new JSONArray(getRemindersJson(ctx)));
            snapshot.put("waterLogs", new JSONObject(getWaterLogsJson(ctx)));
            snapshot.put("revision", prefs(ctx).getLong("server_revision", 0L));
            snapshot.put("acknowledged", new JSONArray(prefs(ctx).getString(KEY_SERVER_ACKED_IDS, "[]")));
            out.put("snapshot", snapshot);
        } catch (Exception ignored) {
        }
        return out;
    }

    interface Receipt { String at(int index); }

    static void mergeReceipts(Set<String> ids, int count, Receipt previous) {
        for (int i = 0; i < count; i++) {
            String id = previous.at(i);
            if (!id.isEmpty()) ids.add(id);
        }
    }

    static synchronized boolean install(Context ctx, JSONArray reminders, JSONObject water,
        JSONArray included, JSONArray webPending, long revision, boolean fromServer) {
        SharedPreferences prefs = prefs(ctx);
        if (reminders == null || water == null || included == null) return false;
        long currentRev = prefs.getLong("server_revision", 0L);
        if (revision < currentRev) return false;
        Set<String> ids = new HashSet<>();
        for (int i = 0; i < included.length(); i++) ids.add(included.optString(i));
        JSONArray pending;
        try { pending = fromServer ? forUpload(ctx) : pendingActions(ctx); }
        catch (Exception e) { return false; }
        for (int i = 0; i < pending.length(); i++) {
            // A widget tap raced this snapshot. Never replace it with older state.
            if (!ids.contains(pending.optJSONObject(i).optString("opId"))) return false;
        }
        SharedPreferences.Editor edit = prefs.edit()
            .putString(KEY_REMINDERS_JSON, reminders.toString())
            .putString(KEY_WATER_LOGS_JSON, water.toString())
            .putString("web_pending", fromServer ? "[]" : (webPending == null ? "[]" : webPending.toString()))
            .putString(KEY_PENDING_REM_ACTIONS, "[]")
            .putLong("server_revision", revision);
        if (fromServer) {
            try {
                JSONArray existing = new JSONArray(prefs.getString(KEY_SERVER_ACKED_IDS, "[]"));
                // The WebView may still hold every gesture from a multi-batch upload.
                mergeReceipts(ids, existing.length(), existing::optString);
                edit.putString(KEY_SERVER_ACKED_IDS, new JSONArray(ids).toString());
            } catch (Exception ignored) {
                return false;
            }
        } else {
            edit.putString(KEY_SERVER_ACKED_IDS, "[]");
        }
        edit.apply();
        return true;
    }
}
