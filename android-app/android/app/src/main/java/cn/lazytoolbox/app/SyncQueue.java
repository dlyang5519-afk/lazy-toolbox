package cn.lazytoolbox.app;

import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.Semaphore;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

// An ordered lane can run one repeatable job with one further pass queued.
// Release its worker thread when idle.
final class SyncQueue implements AutoCloseable {
    private final ThreadPoolExecutor worker = pool(1);
    private final Semaphore slots = new Semaphore(64);

    static ThreadPoolExecutor pool(int threads) {
        ThreadPoolExecutor pool = new ThreadPoolExecutor(
            threads, threads, 10L, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
        pool.allowCoreThreadTimeOut(true);
        return pool;
    }

    synchronized void request(Runnable job) {
        if (!worker.isShutdown() && !worker.getQueue().contains(job)) worker.execute(job);
    }

    // Bound distinct events. Only the stream reader may wait for capacity.
    void transfer(Runnable job) throws InterruptedException {
        slots.acquire();
        synchronized (this) {
            if (worker.isShutdown()) {
                slots.release();
                return;
            }
            worker.execute(() -> {
                try { job.run(); }
                finally { slots.release(); }
            });
        }
    }

    @Override public synchronized void close() {
        slots.release(worker.shutdownNow().size());
    }
}
