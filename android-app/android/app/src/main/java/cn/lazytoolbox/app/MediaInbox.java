package cn.lazytoolbox.app;

import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.HttpURLConnection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.concurrent.TimeUnit;

// The SSE cursor acknowledges frames. This separate, in-memory inbox owns
// undelivered downloads for the lifetime of the service. Keep metadata only.
final class MediaInbox implements AutoCloseable {
    interface Transfer { void receive(boolean live, boolean last) throws Exception; }
    private static final int WINDOW = 300; // server's clip replay horizon
    private static final class Item {
        final Transfer task;
        final int epoch;
        int failures;
        long due;
        Item(Transfer task, int epoch) { this.task = task; this.epoch = epoch; }
    }

    private final SyncQueue worker = new SyncQueue();
    private final Runnable drain = this::drain;
    private final LinkedHashMap<String, Item> pending = new LinkedHashMap<>();
    private final LinkedHashSet<String> finished = new LinkedHashSet<>();
    private String origin;
    private boolean online, closed;
    private int epoch, activeEpoch;
    private HttpURLConnection active;

    synchronized void connected(String origin) {
        if (closed) return;
        if (!origin.equals(this.origin)) {
            pending.clear();
            finished.clear();
            this.origin = origin;
        }
        online = true;
        for (Item item : pending.values()) item.due = 0;
        if (!pending.isEmpty()) worker.request(drain);
        notifyAll();
    }

    synchronized void offline() {
        online = false;
        epoch++;
        HttpURLConnection conn = active;
        active = null;
        if (conn != null) new Thread(() -> {
            try { conn.disconnect(); } catch (RuntimeException ignored) {}
        }, "lazybox-media-close").start();
        notifyAll();
    }

    synchronized void track(HttpURLConnection conn) throws InterruptedIOException {
        if (!online || activeEpoch != epoch) throw new InterruptedIOException();
        active = conn;
    }

    synchronized boolean seen(String id) { return pending.containsKey(id) || finished.contains(id); }

    synchronized void offer(String id, Transfer task) {
        if (closed || seen(id)) return;
        if (pending.size() >= WINDOW) pending.remove(pending.keySet().iterator().next());
        pending.put(id, new Item(task, epoch));
        if (online) worker.request(drain);
        notifyAll();
    }

    private void drain() {
        for (;;) {
            Item item = null;
            String id = null;
            synchronized (this) {
                if (!online || pending.isEmpty()) return;
                long now = System.nanoTime(), wait = Long.MAX_VALUE;
                for (var entry : pending.entrySet()) {
                    long due = entry.getValue().due;
                    if (due == 0 || due - now <= 0) {
                        id = entry.getKey();
                        item = entry.getValue();
                        break;
                    }
                    wait = Math.min(wait, due - now);
                }
                if (item == null) {
                    try { TimeUnit.NANOSECONDS.timedWait(this, wait); }
                    catch (InterruptedException ignored) { return; }
                    continue;
                }
                activeEpoch = epoch;
            }

            boolean retry = false, last = item.failures >= 3;
            try { item.task.receive(item.epoch == activeEpoch && item.failures == 0, last); }
            catch (IOException transientFailure) { retry = !last; }
            catch (Exception ignored) { /* permanent local failure */ }

            synchronized (this) {
                active = null;
                if (pending.get(id) != item) continue;
                if (retry) {
                    long delay = TimeUnit.SECONDS.toNanos(1L << (2 * item.failures++));
                    item.due = activeEpoch == epoch ? System.nanoTime() + delay : 0;
                } else {
                    pending.remove(id);
                    finished.add(id);
                    if (finished.size() > WINDOW) finished.remove(finished.iterator().next());
                }
            }
        }
    }

    @Override public synchronized void close() {
        closed = true;
        offline();
        pending.clear();
        finished.clear();
        worker.close();
    }
}
