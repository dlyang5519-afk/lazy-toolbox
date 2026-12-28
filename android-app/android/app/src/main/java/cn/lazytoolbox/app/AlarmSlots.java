package cn.lazytoolbox.app;

import org.json.JSONException;
import org.json.JSONObject;
import java.util.Iterator;

final class AlarmSlots {
    private AlarmSlots() {}

    static JSONObject snoozes(JSONObject rem) {
        JSONObject slots = rem.optJSONObject("snoozes");
        if (slots != null) return slots;
        slots = new JSONObject();
        if (!rem.isNull("snoozeSlotKey") && rem.optLong("snoozedUntil") > 0) {
            try { slots.put(rem.optString("snoozeSlotKey"), rem.optLong("snoozedUntil")); }
            catch (JSONException ignored) {}
        }
        return slots;
    }

    static void set(JSONObject rem, String slot, long until) throws JSONException {
        JSONObject slots = "water".equals(rem.optString("type")) ? new JSONObject() : snoozes(rem);
        if (until > 0) slots.put(slot, until);
        else if (slot != null) slots.remove(slot);
        rem.put("snoozes", slots);
        rem.remove("snoozedUntil");
        rem.remove("snoozeSlotKey");
        long first = Long.MAX_VALUE;
        for (Iterator<String> keys = slots.keys(); keys.hasNext();) {
            String key = keys.next();
            if (slots.optLong(key) < first) {
                first = slots.optLong(key);
                rem.put("snoozeSlotKey", key).put("snoozedUntil", first);
            }
        }
    }

    static String regular(String id, String type, String slot) {
        return id + "|" + ("med".equals(type) ? slot.substring(slot.indexOf('|') + 1) : type);
    }

    static String snooze(String id, String slot) { return id + "|snooze|" + slot; }
}
