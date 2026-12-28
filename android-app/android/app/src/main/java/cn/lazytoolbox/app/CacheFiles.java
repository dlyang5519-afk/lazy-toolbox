package cn.lazytoolbox.app;

import java.io.File;
import java.util.Arrays;

final class CacheFiles {
    private CacheFiles() {}

    static synchronized void prepare(File dir) {
        if (!dir.exists()) dir.mkdirs();
        File[] files = dir.listFiles(File::isFile);
        if (files == null) return;
        Arrays.sort(files, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        long now = System.currentTimeMillis(), size = 0;
        for (File f : files) {
            long age = now - f.lastModified();
            size += f.length();
            if (age > 86400000L || (age > 600000L && size > (256L << 20))) f.delete();
        }
    }
}
