package cn.lazytoolbox.app;

import java.util.Set;

final class AlarmIdentity {
    private AlarmIdentity() {}

    interface Owners { String get(int code); }

    static boolean resolvesWater(String type, String notifiedType, long at, long firedAt) {
        return "water".equals(type) && "water".equals(notifiedType) && at >= firedAt;
    }

    // Keep the original request code unless another reminder owns it.
    static int resolve(String key, Owners owners) {
        int code = 40000 + (key.hashCode() & 0x0fffffff);
        while (true) {
            String owner = owners.get(code);
            if (code != 99001 && (owner == null || owner.equals(key))) return code;
            code++;
        }
    }

    static String token(int code, long trigger, String slot) { return code + ":" + trigger + ":" + slot; }

    static int code(String token) {
        int sep = token.indexOf(':');
        return Integer.parseInt(sep < 0 ? token : token.substring(0, sep));
    }

    static boolean current(Set<String> scheduled, int code, long trigger, String slot) {
        // Old installations have only the request code until the next reschedule.
        return scheduled.contains(token(code, trigger, slot)) || scheduled.contains(String.valueOf(code));
    }
}
