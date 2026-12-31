package cn.lazytoolbox.app;

import org.json.JSONObject;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

public final class PcHttpHelper {
    private static final Object SHARE_LOCK = new Object();

    private PcHttpHelper() {}

    static void flushPendingShares(android.content.Context ctx, String origin) {
        synchronized (SHARE_LOCK) {
            if (origin == null || origin.isEmpty()) return;
            org.json.JSONArray items = LazyPrefs.consumePendingShares(ctx, new org.json.JSONArray());
            org.json.JSONArray acked = new org.json.JSONArray();
            try {
                for (int i = 0; i < items.length(); i++) {
                    if (!origin.equals(LazyPrefs.getPcOrigin(ctx))) break;
                    JSONObject item = items.optJSONObject(i);
                    if (item == null) continue;
                    String opId = item.optString("opId", "");
                    String text = item.optString("text", "").trim();
                    boolean openOnPc = item.optBoolean("openOnPc", false);
                    if (text.isEmpty()) {
                        if (!opId.isEmpty()) acked.put(opId);
                        continue;
                    }
                    try {
                        postTextClip(origin, text, "android-share", openOnPc, opId.isEmpty() ? null : opId);
                        if (!opId.isEmpty()) acked.put(opId);
                    } catch (Exception e) {
                        break;
                    }
                }
            } finally {
                if (acked.length() > 0) {
                    LazyPrefs.consumePendingShares(ctx, acked);
                }
            }
        }
    }

    public static String postTextClip(String origin, String text, String source, boolean openOnPc) throws Exception {
        return postTextClip(origin, text, source, openOnPc, null);
    }

    public static String postTextClip(String origin, String text, String source, boolean openOnPc, String opId) throws Exception {
        JSONObject body = new JSONObject();
        body.put("text", text);
        body.put("opId", opId);
        body.put("source", source == null ? "android-share" : source);
        if (openOnPc) {
            body.put("openOnPc", true);
        }

        return post(origin, "/api/clips/text", body, 4500, 8000);
    }

    public static String postJson(String origin, String apiPath, JSONObject body) throws Exception {
        return post(origin, apiPath, body, 2200, 3500);
    }

    private static String post(String origin, String apiPath, JSONObject body, int connect, int read) throws Exception {
        byte[] payload = (body == null ? new JSONObject() : body).toString().getBytes(StandardCharsets.UTF_8);
        String p = (apiPath != null && apiPath.startsWith("/")) ? apiPath : ("/" + apiPath);
        HttpURLConnection conn = connection(origin, p, connect, read);
        try {
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            conn.setFixedLengthStreamingMode(payload.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
            }
            return response(conn);
        } finally {
            conn.disconnect();
        }
    }

    private static HttpURLConnection connection(String origin, String path, int connect, int read) throws Exception {
        String base = LazyPrefs.normalizeOrigin(origin);
        if (base.isEmpty()) throw new IllegalStateException("尚未配置电脑地址");
        HttpURLConnection conn = (HttpURLConnection) new URL(base + path).openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(connect);
        conn.setReadTimeout(read);
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        return conn;
    }

    static void syncReminders(android.content.Context ctx, String origin) throws Exception {
        if (origin.isEmpty()) return;
        org.json.JSONArray actions = LazyPrefs.forUpload(ctx);
        org.json.JSONArray confirmed = new org.json.JSONArray();
        JSONObject response;
        int cursor = 0;
        do {
            if (!origin.equals(LazyPrefs.getPcOrigin(ctx))) return;
            org.json.JSONArray batch = new org.json.JSONArray();
            while (cursor < actions.length() && batch.length() < 500) batch.put(actions.get(cursor++));
            response = new JSONObject(postJson(origin, "/api/sync/offline",
                new JSONObject().put("actions", batch)));
            if (!origin.equals(LazyPrefs.getPcOrigin(ctx))) return;
            org.json.JSONArray ack = response.getJSONArray("acknowledged");
            for (int i = 0; i < ack.length(); i++) confirmed.put(ack.get(i));
        } while (cursor < actions.length());
        synchronized (LazyPrefs.class) {
            if (!origin.equals(LazyPrefs.getPcOrigin(ctx)) ||
                !LazyPrefs.install(ctx, response.getJSONArray("reminders"), response.getJSONObject("waterLogs"),
                    confirmed, null, response.getLong("revision"), true)) return;
        }
        ReminderAlarmScheduler.rescheduleAll(ctx);
        LazyWidgetProvider.refreshAll(ctx);
    }

    public static String uploadStream(String origin, InputStream input, String fileName, String mimeType,
                                      String source) throws Exception {
        return uploadStream(origin, input, fileName, mimeType, source, null, -1);
    }

    static String uploadStream(String origin, InputStream input, String fileName, String mimeType,
                               String source, String opId, long size) throws Exception {
        String name = (fileName == null || fileName.trim().isEmpty()) ? ("share_" + System.currentTimeMillis())
            : fileName.replaceAll("[\\r\\n\"\\\\]", "_");
        String mime = mimeType == null || mimeType.trim().isEmpty() || mimeType.indexOf('\r') >= 0 || mimeType.indexOf('\n') >= 0
            ? "application/octet-stream" : mimeType;
        String boundary = "----LazyBoxBoundary" + UUID.randomUUID();
        String field = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"";
        byte[] header = (field + "source\"\r\n\r\n" + (source == null || source.isEmpty() ? "android-share" : source) + "\r\n"
            + (opId == null ? "" : field + "opId\"\r\n\r\n" + opId + "\r\n")
            + field + "file\"; filename=\"" + name + "\"\r\nContent-Type: " + mime + "\r\n\r\n")
            .getBytes(StandardCharsets.UTF_8);
        byte[] tail = ("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8);
        HttpURLConnection conn = connection(origin, "/api/clips/upload", 5000, 60000);
        try {
            if (size >= 0) conn.setFixedLengthStreamingMode(header.length + size + tail.length);
            else conn.setChunkedStreamingMode(64 * 1024);
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
            try (OutputStream out = new BufferedOutputStream(conn.getOutputStream())) {
                out.write(header);
                copy(input, out, size, Long.MAX_VALUE);
                out.write(tail);
            }
            return response(conn);
        } finally {
            conn.disconnect();
        }
    }

    public static File downloadToFile(String urlStr, File destFile) throws Exception {
        File dir = destFile.getParentFile();
        long limit = dir != null && "clip_sync".equals(dir.getName()) ? 15L << 20 : 512L << 20;
        return downloadToFile(urlStr, destFile, -1, limit, null);
    }

    static File downloadToFile(String urlStr, File destFile, long expected, long limit, MediaInbox inbox) throws Exception {
        File parent = destFile.getAbsoluteFile().getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        File part = null;
        try {
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("Accept-Encoding", "identity");
            if (inbox != null) inbox.track(conn);
            int code = conn.getResponseCode();
            if (code == 404 || code == 410) throw new java.io.FileNotFoundException("下载失败 HTTP " + code);
            if (code != 200) throw new IOException("下载失败 HTTP " + code);
            long declared = conn.getContentLength();
            if (declared > limit || expected > limit) throw new IOException("下载文件过大");
            if (expected >= 0 && declared >= 0 && declared != expected) throw new java.io.EOFException();
            part = File.createTempFile(".incoming", ".part", parent);
            try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                copy(in, out, expected >= 0 ? expected : declared, limit);
            }
            if (!part.renameTo(destFile)) throw new IOException();
            part = null;
            return destFile;
        } finally {
            if (part != null) part.delete();
            conn.disconnect();
        }
    }

    static void copy(InputStream in, OutputStream out, long expected, long limit) throws IOException {
        byte[] buf = new byte[64 * 1024];
        long total = 0;
        for (int len; (len = in.read(buf)) != -1;) {
            if (Thread.currentThread().isInterrupted()) throw new java.io.InterruptedIOException();
            total += len;
            if (total > limit) throw new IOException("下载文件过大");
            if (expected >= 0 && total > expected) throw new java.io.EOFException();
            out.write(buf, 0, len);
        }
        if (expected >= 0 && total != expected) throw new java.io.EOFException();
    }

    private static String response(HttpURLConnection conn) throws IOException {
        int code = conn.getResponseCode();
        boolean ok = code >= 200 && code < 300;
        String body = "";
        try (InputStream stream = ok ? conn.getInputStream() : conn.getErrorStream()) {
            if (stream != null) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                copy(stream, bytes, -1, 16L << 20);
                body = bytes.toString("UTF-8");
            }
        }
        if (!ok) throw new IllegalStateException("HTTP " + code + ": " + body);
        return body;
    }
}
