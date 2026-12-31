package cn.lazytoolbox.app;

import java.io.IOException;
import java.io.InputStreamReader;
import java.io.Reader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;

abstract class PcEventStream implements AutoCloseable {
    private final Thread reader = new Thread(this::run, "lazybox-clip-sync");
    private static final Object UNKNOWN = new Object();
    private static final java.util.regex.Pattern EVENT_ID = java.util.regex.Pattern.compile("[a-zA-Z0-9_-]*");
    private Object network = UNKNOWN; // unknown on older devices; null means offline
    private volatile int generation;
    private volatile boolean closed;
    private HttpURLConnection active;
    private String cursorOrigin = "", lastId = "";

    abstract String origin();
    abstract void rediscover(String oldOrigin);
    abstract void status(boolean connected);
    abstract void event(String origin, String type, String data) throws Exception;

    void start() { reader.start(); }

    synchronized void initialNetwork(Object snapshot) {
        if (network == UNKNOWN) network(snapshot);
    }

    synchronized void network(Object next) {
        if (closed || (next == null ? network == null : next.equals(network))) return;
        network = next;
        reconnect();
    }

    synchronized void lost(Object old) {
        if (old.equals(network)) network(null);
    }

    private static void disconnect(HttpURLConnection conn) {
        try { conn.disconnect(); } catch (RuntimeException ignored) {}
    }

    synchronized void reconnect() {
        generation++;
        HttpURLConnection conn = active;
        active = null;
        // Neither network callbacks nor the service lifecycle may block on socket I/O.
        if (conn != null) new Thread(() -> disconnect(conn), "lazybox-sse-close").start();
        reader.interrupt();
        notifyAll();
    }

    @Override public synchronized void close() {
        closed = true;
        reconnect();
    }

    private synchronized int await(int previous, int failures) {
        long delay = failures == 0 ? 0 : Math.min(30000L, 500L << Math.min(6, failures - 1));
        long end = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(delay);
        while (!closed) {
            long left = end - System.nanoTime();
            if (network != null && (generation != previous || left <= 0)) break;
            try {
                if (network == null) wait();
                else TimeUnit.NANOSECONDS.timedWait(this, left);
            } catch (InterruptedException ignored) {}
        }
        Thread.interrupted();
        return generation;
    }

    private void run() {
        int failures = 0, epoch = generation;
        while (!closed) {
            int next = await(epoch, failures);
            if (closed) return;
            if (next != epoch) failures = 0;
            epoch = next;
            String base = origin();
            HttpURLConnection conn = null;
            try {
                if (base.isEmpty()) throw new IOException();
                conn = (HttpURLConnection) new URL(base + "/api/events").openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(3500);
                conn.setReadTimeout(45000);
                conn.setRequestProperty("Accept", "text/event-stream");
                if (!base.equals(cursorOrigin)) lastId = "";
                else if (!lastId.isEmpty()) conn.setRequestProperty("Last-Event-ID", lastId);
                synchronized (this) {
                    if (closed || epoch != generation) continue;
                    active = conn;
                }
                if (conn.getResponseCode() != 200 || conn.getContentType() == null ||
                    !conn.getContentType().startsWith("text/event-stream")) throw new IOException();
                if (epoch != generation) continue;
                try (Reader input = new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)) {
                    long start = System.nanoTime();
                    status(true);
                    try { read(input, epoch, base); }
                    finally {
                        // An endpoint that immediately closes every HTTP 200 must still back off.
                        if (System.nanoTime() - start > TimeUnit.SECONDS.toNanos(20)) failures = 0;
                    }
                }
            } catch (Exception ignored) {
            } finally {
                synchronized (this) {
                    if (active == conn) active = null;
                }
                if (conn != null) disconnect(conn);
            }
            if (closed) return;
            status(false);
            if (epoch != generation) continue;
            failures++;
            if (failures == 2 || failures % 4 == 0) rediscover(base);
        }
    }

    // Bound unterminated lines as well as multiline events. The server accepts
    // at most 5 MiB of JSON text per clip.
    void read(Reader in, int epoch, String base) throws Exception {
        char[] buf = new char[8192];
        StringBuilder line = new StringBuilder(), data = new StringBuilder();
        String type = "", id = null;
        for (int n; epoch == generation && (n = in.read(buf)) != -1;) {
            int start = 0;
            for (int i = 0; i <= n; i++) {
                if (i < n && buf[i] != '\n') continue;
                if (line.length() + data.length() + i - start > (6 << 20)) throw new IOException();
                line.append(buf, start, i - start);
                if (i == n) break;
                start = i + 1;
                if (epoch != generation) return;
                int end = line.length();
                if (end > 0 && line.charAt(end - 1) == '\r') end--;
                if (end == 0) {
                    if (!type.isEmpty()) event(base, type, data.toString());
                    if (id != null) {
                        cursorOrigin = base;
                        lastId = id;
                        id = null;
                    }
                    type = "";
                    if (data.capacity() > 65536) data = new StringBuilder();
                    else data.setLength(0);
                } else if (end <= 160 && line.indexOf("id:") == 0) {
                    String token = line.substring(3, end).trim();
                    if (EVENT_ID.matcher(token).matches()) id = token;
                } else if (end <= 160 && line.indexOf("event:") == 0) {
                    type = line.substring(6).trim();
                } else if (line.indexOf("data:") == 0) {
                    int offset = end > 5 && line.charAt(5) == ' ' ? 6 : 5;
                    if (data.length() == 0 && end > 65536) {
                        line.setLength(end);
                        data = line.delete(0, offset);
                        line = new StringBuilder();
                    } else {
                        if (data.length() > 0) data.append('\n');
                        data.append(line, offset, end);
                    }
                }
                if (line.capacity() > 65536) line = new StringBuilder();
                else line.setLength(0);
            }
        }
    }
}
