package cn.lazytoolbox.app;

import org.json.JSONObject;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

public final class PcHttpHelper {
    private PcHttpHelper() {}

    public static String postTextClip(String origin, String text, String source, boolean openOnPc) throws Exception {
        String base = LazyPrefs.normalizeOrigin(origin);
        if (base.isEmpty()) throw new IllegalStateException("尚未配置电脑地址");

        JSONObject body = new JSONObject();
        body.put("text", text);
        body.put("source", source == null ? "android-share" : source);
        if (openOnPc) {
            body.put("openOnPc", true);
        }

        byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
        HttpURLConnection conn = (HttpURLConnection) new URL(base + "/api/clips/text").openConnection();
        conn.setConnectTimeout(4500);
        conn.setReadTimeout(8000);
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
        conn.setFixedLengthStreamingMode(payload.length);

        try (OutputStream os = conn.getOutputStream()) {
            os.write(payload);
            os.flush();
        }

        int code = conn.getResponseCode();
        String respText = readAll(code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream());
        conn.disconnect();
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("HTTP " + code + ": " + respText);
        }
        return respText;
    }

    public static String postJson(String origin, String apiPath, JSONObject body) throws Exception {
        String base = LazyPrefs.normalizeOrigin(origin);
        if (base.isEmpty()) throw new IllegalStateException("尚未配置电脑地址");

        byte[] payload = (body == null ? new JSONObject() : body).toString().getBytes(StandardCharsets.UTF_8);
        String p = (apiPath != null && apiPath.startsWith("/")) ? apiPath : ("/" + apiPath);
        HttpURLConnection conn = (HttpURLConnection) new URL(base + p).openConnection();
        conn.setConnectTimeout(4000);
        conn.setReadTimeout(7000);
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
        conn.setFixedLengthStreamingMode(payload.length);

        try (OutputStream os = conn.getOutputStream()) {
            os.write(payload);
            os.flush();
        }

        int code = conn.getResponseCode();
        String respText = readAll(code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream());
        conn.disconnect();
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("HTTP " + code + ": " + respText);
        }
        return respText;
    }

    public static void postCheckin(String origin, String reminderId, String slotKey) throws Exception {
        JSONObject body = new JSONObject();
        body.put("slotKey", slotKey);
        body.put("done", true);
        postJson(origin, "/api/reminders/" + java.net.URLEncoder.encode(reminderId, "UTF-8") + "/checkin", body);
    }

    public static void postWaterLog(String origin, String dateKey, int delta) throws Exception {
        JSONObject body = new JSONObject();
        body.put("date", dateKey);
        body.put("delta", delta);
        postJson(origin, "/api/water/log", body);
    }

    public static void postSnooze(String origin, String reminderId, int minutes, String slotKey) throws Exception {
        JSONObject body = new JSONObject();
        body.put("minutes", minutes);
        body.put("slotKey", slotKey);
        postJson(origin, "/api/reminders/" + java.net.URLEncoder.encode(reminderId, "UTF-8") + "/snooze", body);
    }

    public static String uploadStream(
        String origin,
        InputStream input,
        String fileName,
        String mimeType,
        String source
    ) throws Exception {
        String base = LazyPrefs.normalizeOrigin(origin);
        if (base.isEmpty()) throw new IllegalStateException("尚未配置电脑地址");

        String safeName = (fileName == null || fileName.trim().isEmpty())
            ? ("share_" + System.currentTimeMillis())
            : fileName.replaceAll("[\\r\\n\"\\\\]", "_");
        String safeMime = (mimeType == null || mimeType.trim().isEmpty())
            ? "application/octet-stream"
            : mimeType;
        String safeSource = (source == null || source.isEmpty()) ? "android-share" : source;
        String boundary = "----LazyBoxBoundary" + UUID.randomUUID().toString().replace("-", "");

        HttpURLConnection conn = (HttpURLConnection) new URL(base + "/api/clips/upload").openConnection();
        conn.setConnectTimeout(5000);
        conn.setReadTimeout(60000);
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setChunkedStreamingMode(16 * 1024);
        conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);

        try (DataOutputStream out = new DataOutputStream(new BufferedOutputStream(conn.getOutputStream()))) {
            // source field
            out.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
            out.write("Content-Disposition: form-data; name=\"source\"\r\n\r\n".getBytes(StandardCharsets.UTF_8));
            out.write((safeSource + "\r\n").getBytes(StandardCharsets.UTF_8));

            // file part
            out.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
            out.write(("Content-Disposition: form-data; name=\"file\"; filename=\"" + safeName + "\"\r\n")
                .getBytes(StandardCharsets.UTF_8));
            out.write(("Content-Type: " + safeMime + "\r\n\r\n").getBytes(StandardCharsets.UTF_8));

            byte[] buf = new byte[16 * 1024];
            int len;
            while ((len = input.read(buf)) != -1) {
                out.write(buf, 0, len);
            }
            out.write("\r\n".getBytes(StandardCharsets.UTF_8));
            out.write(("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
        }

        int code = conn.getResponseCode();
        String respText = readAll(code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream());
        conn.disconnect();
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("HTTP " + code + ": " + respText);
        }
        return respText;
    }

    public static File downloadToFile(String urlStr, File destFile) throws Exception {
        File parent = destFile.getParentFile();
        if (parent != null && !parent.exists()) {
            parent.mkdirs();
        }
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setConnectTimeout(5000);
        conn.setReadTimeout(60000);
        conn.setRequestMethod("GET");
        int code = conn.getResponseCode();
        if (code < 200 || code >= 300) {
            conn.disconnect();
            throw new IllegalStateException("下载失败 HTTP " + code);
        }
        try (InputStream in = new BufferedInputStream(conn.getInputStream());
             OutputStream out = new BufferedOutputStream(new FileOutputStream(destFile))) {
            byte[] buf = new byte[16 * 1024];
            int len;
            while ((len = in.read(buf)) != -1) {
                out.write(buf, 0, len);
            }
            out.flush();
        } finally {
            conn.disconnect();
        }
        return destFile;
    }

    private static String readAll(InputStream in) {
        if (in == null) return "";
        try (InputStream stream = in; ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int len;
            while ((len = stream.read(buf)) != -1) {
                bos.write(buf, 0, len);
            }
            return bos.toString("UTF-8");
        } catch (Exception e) {
            return "";
        }
    }
}
