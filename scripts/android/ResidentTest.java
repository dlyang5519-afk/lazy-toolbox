package cn.lazytoolbox.app;

import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

public final class ResidentTest {
    private static int errors;
    static void check(boolean ok, String message) {
        if (!ok) {
            System.err.println(message);
            errors++;
        }
    }

    public static void main(String[] args) throws Exception {
        URL.setURLStreamHandlerFactory(proto -> "http".equals(proto) ? new URLStreamHandler() {
            protected URLConnection openConnection(URL u) { return latest = new FaultyConnection(u); }
        } : null);
        files();
        screenshots();
        stream();
        media();
        burst();
        alarms();
        water();
        if (errors > 0) throw new AssertionError(errors + " failures");
    }

    private static FaultyConnection latest;
    private static class FaultyConnection extends HttpURLConnection {
        final CountDownLatch disconnected = new CountDownLatch(1);
        static final CountDownLatch blocked = new CountDownLatch(1);
        static final CountDownLatch mediaBlocked = new CountDownLatch(1), dropping = new CountDownLatch(1);
        boolean closed;
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        FaultyConnection(URL url) { super(url); }
        @Override public void connect() {}
        @Override public void disconnect() { closed = true; disconnected.countDown(); }
        @Override public boolean usingProxy() { return false; }
        @Override public int getResponseCode() throws IOException {
            if (url.getPath().equals("/offline")) throw new IOException();
            return 200;
        }
        @Override public int getContentLength() { return url.getPath().equals("/short") ? 9 : -1; }
        @Override public String getContentType() { return "text/event-stream; charset=utf-8"; }
        @Override public InputStream getInputStream() {
            if ("silent".equals(url.getHost())) return new InputStream() {
                @Override public int read() {
                    if (url.getPath().equals("/media")) mediaBlocked.countDown();
                    else if (url.getPath().equals("/drop")) dropping.countDown();
                    else blocked.countDown();
                    for (;;) {
                        try { disconnected.await(5, TimeUnit.SECONDS); return -1; }
                        catch (InterruptedException ignored) {}
                    }
                }
            };
            if (url.getPath().equals("/api/events"))
                return new ByteArrayInputStream("id: srv_123\nevent: reminder:due\ndata: {}\n\nid: srv_124\n".getBytes());
            return new ByteArrayInputStream(url.getPath().equals("/large") ? new byte[(15 << 20) + 1] : new byte[]{42});
        }
        @Override public OutputStream getOutputStream() { return body; }
    }

    private static void water() {
        TimeZone.setDefault(TimeZone.getTimeZone("Asia/Shanghai"));
        Calendar c = Calendar.getInstance();
        c.clear();
        c.set(2026, 11, 31);
        long midnight = c.getTimeInMillis();
        for (int[] bounds : new int[][]{{1320, 360}, {570, 1320}, {750, 750}, {0, 1439}}) {
            int start = bounds[0], end = bounds[1];
            int[] from = {start / 60, start % 60}, until = {end / 60, end % 60};
            for (int i = 0; i < 1440; i++) {
                long now = midnight + i * 60000L + 31000;
                long target = WaterPlan.next(now, now, 15, from, until);
                int m = (i + 15) % 1440;
                boolean in = start <= end ? m >= start && m <= end : m >= start || m <= end;
                long expected = now + 15 * 60000L;
                if (!in) expected += ((start - m + 1440) % 1440) * 60000L - 31000;
                check(target == expected, "water interval " + i + " " + start + "-" + end);
            }
        }
        TimeZone.setDefault(TimeZone.getTimeZone("America/New_York"));
        long now = java.time.Instant.parse("2026-03-08T06:10:00Z").toEpochMilli();
        long dst = WaterPlan.next(now, now, 15, new int[]{2, 30}, new int[]{3, 45});
        check(dst == java.time.Instant.parse("2026-03-08T07:00:00Z").toEpochMilli(), "spring gap overshot window");
    }

    private static void alarms() {
        check(!AlarmIdentity.resolvesWater("water", "water", 99, 100), "old offline drink cancelled a newer notification");
        check(AlarmIdentity.resolvesWater("water", "water", 100, 100), "simultaneous drink left stale notification");
        check(AlarmIdentity.resolvesWater("water", "water", 101, 100), "drink after firing but before display was ignored");
        check(!AlarmIdentity.resolvesWater("water", "med", 101, 100), "drink cancelled medicine notification");
        Map<Integer, String> owners = new HashMap<>();
        Set<String> schedules = new HashSet<>();
        Set<String> receipts = new HashSet<>(Set.of("id500", "id1000"));
        LazyPrefs.mergeReceipts(receipts, 1000, i -> "id" + i);
        check(receipts.size() == 1001 && receipts.contains("id0"), "acknowledged gestures replayed twice");
        // Every key in this set has the exact same Java hashCode.
        for (int i = 0; i < 512; i++) {
            String key = "";
            for (int j = 0; j < 9; j++) key += (i & (1 << j)) == 0 ? "Aa" : "BB";
            int code = AlarmIdentity.resolve(key, owners::get);
            check(owners.put(code, key) == null, "colliding alarms overwrite each other");
            check(AlarmIdentity.resolve(key, owners::get) == code, "alarm code changed");
            String token = AlarmIdentity.token(code, 1000, "slot");
            schedules.add(token);
            check(AlarmIdentity.code(token) == code && AlarmIdentity.current(schedules, code, 1000, "slot"), "lost alarm");
            check(!AlarmIdentity.current(schedules, code, 1000, "obsolete"), "reused slot delivered");
            check(!AlarmIdentity.current(schedules, code, 999, "slot"), "stale broadcast accepted");
        }
        check(AlarmIdentity.current(Set.of("40001"), 40001, 999, "slot"), "legacy alarm lost");
    }

    private static void screenshots() throws Exception {
        check(LazyPrefs.skipImagePush("ours", "ours", "/cache/clip_sync/image", "a", "b"), "PC image echoed");
        check(!LazyPrefs.skipImagePush("ours", "other", "/cache/clip_sync/image", "a", "b"), "foreign image ignored");
        check(LazyPrefs.skipImagePush("ours", "other", "/camera", "a", "a"), "same URI sent twice");
        check("Aa".hashCode() == "BB".hashCode() && !LazyPrefs.textSignature("Aa").equals(LazyPrefs.textSignature("BB")),
            "distinct clipboard text suppressed");
        check(LazyPrefs.textSignature(" X\n").equals(LazyPrefs.textSignature("X")), "clipboard echoed after trimming");
        check("https://pc".equals(LazyPrefs.normalizeOrigin(" https://pc//// ")), "URL lost scheme");
        check("http://pc".equals(LazyPrefs.normalizeOrigin(" pc/// ")), "missing URL scheme");
        for (int age : new int[]{0, 26, 86400}) {
            ScreenshotBatch batch = new ScreenshotBatch("phone", 100, Set.of());
            HashSet<String> committed = new HashSet<>();
            for (int attempts = 0; attempts < 2; attempts++) {
                for (int id = 11; id <= 110; id++) {
                    if (!batch.needs(id, 100, 20, "Screenshot_" + id, "DCIM/Screenshots/")) continue;
                    committed.add(batch.opId(id, 100));
                    if (id == 61 && attempts == 0) break; // response lost after remote commit
                    batch.ack(id, 100);
                }
                batch = new ScreenshotBatch(batch.session, batch.since, batch.sent);
            }
            batch.complete(100 + age);
            System.out.println("screenshots age=" + age + "s: " + committed.size() + "/100");
            check(committed.size() == 100, "missing screenshots on reconnect");
            check(!batch.needs(110, 100, 42, "Screenshot.png", "DCIM/"), "duplicate after restart");
            check(!batch.needs(111, 101 + age, 42, "Screenshot.png", "Pictures/懒人工具箱/"), "gallery echo");
            check(batch.needs(112, 101 + age, 42, "截图.png", null), "Chinese screenshot missing");
            check(!batch.needs(113, 101 + age, ScreenshotBatch.LIMIT + 1, "截图.png", null), "large screenshot");
            check(batch.needs(109, 100 + age, 42, "截图.png", null) == (age != 0), "reused row id");
        }
        byte[] image = {1, 2, 3};
        PcHttpHelper.uploadStream("http://fake", new ByteArrayInputStream(image),
            "shot.png", "image/png", "android-screenshot", "op_1", image.length);
        String multipart = latest.body.toString("UTF-8");
        check(multipart.indexOf("\r\n\r\nop_1\r\n") > 0 && multipart.indexOf("op_1") < multipart.indexOf("filename="),
            "missing early idempotency key");
        try {
            PcHttpHelper.uploadStream("http://fake", new ByteArrayInputStream(image),
                "shot.png", "image/png", "android-screenshot", "op_1", 4);
            check(false, "short upload committed");
        } catch (EOFException expected) {}
    }

    private static void stream() throws Exception {
        AtomicInteger dials = new AtomicInteger();
        AtomicReference<String> base = new AtomicReference<>("http://fake");
        AtomicInteger rediscovery = new AtomicInteger();
        BlockingQueue<Long> arrivals = new LinkedBlockingQueue<>();
        CountDownLatch finished = new CountDownLatch(1);
        List<String> messages = new ArrayList<>();
        try (MediaInbox media = new MediaInbox(); PcEventStream events = new PcEventStream() {
            String origin() { dials.incrementAndGet(); return base.get(); }
            void rediscover(String base) { rediscovery.incrementAndGet(); }
            void status(boolean connected) {}
            void event(String origin, String type, String data) throws Exception {
                if ("clip:created".equals(type)) media.offer(data, (live, last) -> {
                    try { Thread.sleep(350); } catch (InterruptedException ignored) {}
                    finished.countDown();
                });
                else if ("reminder:due".equals(type)) arrivals.add(System.nanoTime());
                else messages.add(type + "/" + data);
            }
        }) {
            String pair = "event: clip:created\ndata: {}\n\nevent: reminder:due\ndata: {}\n\n";
            media.connected("http://fake");
            long t = System.nanoTime();
            events.read(new StringReader(pair), 0, "http://fake");
            double delay = (arrivals.remove() - t) / 1e6;
            System.out.printf(Locale.ROOT, "SSE due behind 350ms media: %.3f ms%n", delay);
            check(finished.getCount() == 1, "slow media blocked reminder");
            check(finished.await(2, TimeUnit.SECONDS), "media starved");
            String text = "中".repeat(8192 * 12);
            events.read(new StringReader(":keepalive\r\n\r\nevent: test\r\ndata: " + text + "\r\ndata:b\r\n\r\n"), 0, "");
            check(messages.equals(List.of("test/" + text + "\nb")), "fragmented SSE");
            try {
                events.read(new StringReader("data: " + "X".repeat(6 << 20)), 0, "");
                check(false, "unbounded frame accepted");
            } catch (IOException expected) {}
            events.network(null);
            events.start();
            Thread.sleep(150);
            check(dials.get() == 0 && rediscovery.get() == 0, "wakeup without network");
            events.network("wifi1");
            events.initialNetwork(null);
            check(arrivals.poll(2, TimeUnit.SECONDS) != null, "missed initial network");
            t = System.nanoTime();
            events.network("wifi2");
            events.lost("wifi1");
            Long now = arrivals.poll(2, TimeUnit.SECONDS);
            check(now != null, "late lost callback disconnected new network");
            if (now != null) System.out.printf(Locale.ROOT, "fake Wi-Fi change to event: %.3f ms%n", (now - t) / 1e6);
            check("srv_123".equals(latest.getRequestProperty("Last-Event-ID")), "bad replay cursor from truncated event");
            base.set("http://another");
            events.reconnect();
            check(arrivals.poll(2, TimeUnit.SECONDS) != null, "origin change did not wake stream");
            check(latest.getRequestProperty("Last-Event-ID") == null, "old cursor crossed origin boundary");
            base.set("http://silent");
            events.reconnect();
            check(FaultyConnection.blocked.await(2, TimeUnit.SECONDS), "silent stream not reached");
            base.set("http://another");
            events.network("wifi3");
            check(arrivals.poll(2, TimeUnit.SECONDS) != null, "blocked socket survived Wi-Fi change");
            events.lost("wifi3");
            Thread.sleep(600);
            check(dials.get() == 5 && rediscovery.get() == 0, "stale network retry");
        }
    }

    private static void media() throws Exception {
        BlockingQueue<String> arrivals = new LinkedBlockingQueue<>();
        CountDownLatch resume = new CountDownLatch(1), failed = new CountDownLatch(1);
        AtomicInteger deliveries = new AtomicInteger();
        try (MediaInbox inbox = new MediaInbox(); PcEventStream stream = new PcEventStream() {
            String origin() { return "pc"; }
            void rediscover(String old) {}
            void status(boolean connected) {
                if (connected) inbox.connected(origin());
                else inbox.offline();
            }
            void event(String origin, String type, String id) {
                if ("reminder:due".equals(type)) arrivals.add("due");
                if ("clip:created".equals(type)) inbox.offer(id, (live, last) -> {
                    if ("0".equals(id)) resume.await(5, TimeUnit.SECONDS);
                    if ("1".equals(id)) {
                        if (deliveries.incrementAndGet() == 1) {
                            status(false);
                            failed.countDown();
                            throw new IOException();
                        }
                        check(!live, "retry overwrote offline clipboard");
                    }
                    arrivals.add(id);
                });
            }
        }) {
            stream.status(true);
            StringBuilder frames = new StringBuilder();
            for (int i = 0; i < 300; i++) frames.append("event: clip:created\ndata: ").append(i).append("\n\n");
            frames.append("event: reminder:due\ndata: {}\n\n");
            Thread reader = new Thread(() -> {
                try { stream.read(new StringReader(frames.toString()), 0, "pc"); }
                catch (Exception e) { throw new AssertionError(e); }
            });
            reader.start();
            check("due".equals(arrivals.poll(2, TimeUnit.SECONDS)), "65th queued file stopped SSE reminders");
            resume.countDown();
            reader.join(2000);
            check(failed.await(2, TimeUnit.SECONDS), "failed media did not enter retry");
            inbox.offer("1", (live, last) -> arrivals.add("duplicate"));
            stream.status(true);
            for (int i = 0; i < 300; i++) {
                if (!String.valueOf(i).equals(arrivals.poll(2, TimeUnit.SECONDS))) {
                    check(false, "media lost/reordered after network failure at " + i);
                    break;
                }
            }
            inbox.offer("1", (live, last) -> arrivals.add("duplicate"));
            inbox.offer("end", (live, last) -> arrivals.add("end"));
            check("end".equals(arrivals.poll(2, TimeUnit.SECONDS)) && deliveries.get() == 2, "media duplicate replay");
        }
        try (MediaInbox inbox = new MediaInbox()) {
            AtomicInteger attempts = new AtomicInteger();
            inbox.connected("pc");
            inbox.offer("failed", (live, last) -> {
                attempts.incrementAndGet();
                inbox.offline();
                inbox.connected("pc");
                if (last) arrivals.add("fallback");
                throw new IOException();
            });
            check("fallback".equals(arrivals.poll(2, TimeUnit.SECONDS)), "no terminal file fallback");
            inbox.offer("check", (live, last) -> arrivals.add("done"));
            check("done".equals(arrivals.poll(2, TimeUnit.SECONDS)) && attempts.get() == 4, "infinite retries");
            inbox.offline();
            for (int i = 0; i < 1000; i++) inbox.offer("job" + i, (live, last) -> arrivals.add("overflow"));
            check(!inbox.seen("job699") && inbox.seen("job700"), "pending metadata not bounded");
            inbox.connected("another");
            inbox.offer("check", (live, last) -> arrivals.add("other"));
            check("other".equals(arrivals.poll(2, TimeUnit.SECONDS)), "metadata crossed origin");
        }
        try (MediaInbox retry = new MediaInbox()) {
            retry.connected("pc");
            File received = new File("retry.png");
            retry.offer("photo", (live, last) -> {
                String url = live ? "http://silent/drop" : "http://fake/good";
                PcHttpHelper.downloadToFile(url, received, 1, 1, retry);
                arrivals.add("saved");
            });
            check(FaultyConnection.dropping.await(2, TimeUnit.SECONDS), "missing interrupted download");
            retry.offline();
            retry.connected("pc");
            check("saved".equals(arrivals.poll(2, TimeUnit.SECONDS)) && received.length() == 1,
                "reconnect failed to resume an interrupted download");
        }
        MediaInbox inbox = new MediaInbox();
        CountDownLatch exited = new CountDownLatch(1);
        try {
            inbox.connected("pc");
            inbox.offer("slow", (live, last) -> {
                try { PcHttpHelper.downloadToFile("http://silent/media", new File("unpublished"), 1, 1, inbox); }
                finally { exited.countDown(); }
            });
            check(FaultyConnection.mediaBlocked.await(2, TimeUnit.SECONDS), "no active media socket");
        } finally { inbox.close(); }
        check(exited.await(2, TimeUnit.SECONDS) && !new File("unpublished").exists(), "shutdown leaked blocked transfer");
    }

    private static void burst() throws Exception {
        try (SyncQueue lane = new SyncQueue()) {
            CountDownLatch entered = new CountDownLatch(1), resume = new CountDownLatch(1), done = new CountDownLatch(1);
            AtomicInteger runs = new AtomicInteger();
            Runnable drain = () -> {
                if (runs.incrementAndGet() == 1) {
                    entered.countDown();
                    try { resume.await(5, TimeUnit.SECONDS); } catch (InterruptedException ignored) {}
                } else done.countDown();
            };
            lane.request(drain);
            check(entered.await(2, TimeUnit.SECONDS), "no first pass");
            for (int i = 0; i < 100000; i++) lane.request(drain);
            resume.countDown();
            check(done.await(2, TimeUnit.SECONDS) && runs.get() == 2, "coalescing lost trailing update");
            AtomicInteger sequence = new AtomicInteger();
            CountDownLatch end = new CountDownLatch(1);
            for (int i = 0; i < 4096; i++) {
                int next = i;
                lane.transfer(() -> check(sequence.getAndIncrement() == next, "out-of-order transfer"));
            }
            lane.transfer(end::countDown);
            check(end.await(5, TimeUnit.SECONDS) && sequence.get() == 4096, "queue overflow dropped files");
        }
    }

    private static void files() throws Exception {
        File dir = new File("clip_sync");
        CacheFiles.prepare(dir);
        File file = new File(dir, "same.png");
        for (String failure : List.of("large", "short", "offline")) {
            Files.writeString(file.toPath(), "intact");
            boolean threw = false;
            try { PcHttpHelper.downloadToFile("http://fake/" + failure, file); }
            catch (IOException e) { threw = true; }
            check(threw, failure + " payload accepted");
            check(latest.closed, failure + " connection leaked");
            check(file.length() == 6 && Files.readString(file.toPath()).equals("intact"), failure + " corrupted destination");
            check(dir.list().length == 1, failure + " staging leak");
        }
        file = CacheFiles.target(dir, "same.png");
        PcHttpHelper.downloadToFile("http://fake/good", file);
        check(!file.equals(CacheFiles.target(dir, "same.png")), "same-name attachments overwritten");
        check(Arrays.equals(Files.readAllBytes(file.toPath()), new byte[]{42}), "replace failed");
        File reserved = CacheFiles.reserve(dir, "same.png");
        check(!reserved.equals(new File(dir, "same.png")), "gallery overwrote original");
        AtomicInteger rollback = new AtomicInteger();
        for (int i = 0; i < 3; i++) {
            int failure = i;
            try {
                CacheFiles.publish(file, () -> failure == 0 ? null : new OutputStream() {
                    public void write(int b) throws IOException { if (failure == 1) throw new IOException(); }
                }, () -> { throw new IllegalStateException(); }, rollback::incrementAndGet);
                check(false, "partial gallery item published");
            } catch (IOException | IllegalStateException expected) {}
        }
        check(rollback.get() == 3, "pending gallery row leaked");
        try {
            PcHttpHelper.uploadStream("http://fake", new InputStream() {
                public int read() throws IOException { throw new IOException(); }
            }, "image.png", "image/png", "android-share");
        } catch (IOException expected) {}
        check(latest.closed, "upload connection leaked");
        // Sort comparator used to perform a filesystem stat on every comparison.
        Random r = new Random(1);
        File[] files = new File[1000];
        AtomicInteger stats = new AtomicInteger();
        for (int i = 0; i < files.length; i++) {
            long mtime = System.currentTimeMillis() - r.nextInt(500000);
            files[i] = new File("mock") {
                public long lastModified() { stats.incrementAndGet(); return mtime; }
                public long length() { return 100; }
            };
        }
        File mock = new File(".") {
            public File[] listFiles(FileFilter filter) { return files; }
        };
        for (int i = 0; i < 100; i++) CacheFiles.prepare(mock);
        System.out.println("1000 cache files: mtime reads=" + stats);
        check(stats.get() == 1000, "repeated mtime reads");
    }
}

class ReminderAlarmScheduler { static void rescheduleAll(android.content.Context ctx) {} }
class LazyWidgetProvider { static void refreshAll(android.content.Context ctx) {} }
