package cn.lazytoolbox.app;

import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

// The query runs oldest first. Advance only on acknowledgement, never past
// the first failed upload. Keep a small time overlap for IS_PENDING rows
// that MediaStore publishes out of order.
final class ScreenshotBatch {
    static final long LIMIT = 15L << 20;
    final String session;
    final Set<String> sent;
    long since;

    ScreenshotBatch(String session, long since, Set<String> sent) {
        this.session = session;
        this.since = since;
        this.sent = new HashSet<>(sent);
    }

    boolean needs(long id, long added, long size, String name, String path) {
        if (id <= 0 || size <= 0 || size > LIMIT || added < since || sent.contains(added + ":" + id)) return false;
        String p = path == null ? "" : path.toLowerCase(Locale.ROOT);
        if (p.contains("懒人工具箱")) return false;
        String n = name == null ? "" : name.toLowerCase(Locale.ROOT);
        return p.contains("screenshot") || p.contains("截屏") || p.contains("截图")
            || n.startsWith("screenshot") || n.contains("screenshot_") || n.contains("截屏") || n.contains("截图");
    }

    String opId(long id, long added) { return session + "_" + added + "_" + id; }

    void ack(long id, long added) {
        sent.add(added + ":" + id);
    }

    void complete(long scanStarted) {
        if (scanStarted - 120 <= since) return;
        since = scanStarted - 120;
        for (java.util.Iterator<String> it = sent.iterator(); it.hasNext();) {
            String key = it.next();
            if (Long.parseLong(key.substring(0, key.indexOf(':'))) < since) it.remove();
        }
    }
}
