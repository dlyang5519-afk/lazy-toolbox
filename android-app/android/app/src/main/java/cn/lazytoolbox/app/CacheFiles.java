package cn.lazytoolbox.app;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.UUID;
import java.util.HashMap;

final class CacheFiles {
    private static final HashMap<File, Long> swept = new HashMap<>();
    private CacheFiles() {}

    // Different notifications can carry the same name. A published path always
    // refers to one attachment, including while another copy is downloading.
    static File target(File dir, String name) {
        prepare(dir);
        int dot = name.lastIndexOf('.');
        String ext = dot > 0 && name.length() - dot <= 20 ? name.substring(dot) : "";
        return new File(dir, UUID.randomUUID() + ext);
    }

    interface Output { java.io.OutputStream open() throws Exception; }

    static void publish(File source, Output destination, Runnable commit, Runnable rollback) throws Exception {
        try {
            try (java.io.InputStream in = new java.io.FileInputStream(source);
                 java.io.OutputStream out = destination.open()) {
                if (out == null) throw new IllegalStateException("无法打开相册流");
                PcHttpHelper.copy(in, out, source.length(), Long.MAX_VALUE);
            }
            commit.run();
        } catch (Exception failure) {
            try { rollback.run(); } catch (Exception ignored) {}
            throw failure;
        }
    }

    static File reserve(File dir, String name) throws java.io.IOException {
        File file = new File(dir, name);
        if (file.createNewFile()) return file;
        int dot = name.lastIndexOf('.');
        return File.createTempFile("lazybox_", dot > 0 ? name.substring(dot) : "", dir);
    }

    private static final class Entry {
        final File file;
        final long modified;
        Entry(File file, long modified) { this.file = file; this.modified = modified; }
    }

    static synchronized void prepare(File dir) {
        if (!dir.exists()) dir.mkdirs();
        long tick = System.nanoTime();
        Long last = swept.get(dir);
        if (last != null && tick - last < 60_000_000_000L) return;
        swept.put(dir, tick);
        File[] files = dir.listFiles(File::isFile);
        if (files == null) return;
        long now = System.currentTimeMillis(), size = 0;
        ArrayList<Entry> old = new ArrayList<>();
        for (File f : files) {
            long modified = f.lastModified();
            long age = now - modified;
            if (age > 86400000L) f.delete();
            else if (age > 600000L && !f.getName().endsWith(".part")) old.add(new Entry(f, modified));
            else size += f.length();
        }
        Collections.sort(old, (a, b) -> Long.compare(b.modified, a.modified));
        for (Entry e : old) {
            size += e.file.length();
            if (size > (256L << 20)) e.file.delete();
        }
    }
}
