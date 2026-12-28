package cn.lazytoolbox.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

public class ClipboardSyncService extends Service {
    private static final String CHANNEL_ID = "lazybox_sync";
    private static final int NOTIF_ID = 2048;
    public static volatile boolean running = false;

    private volatile boolean stopped = false;
    private Thread workerThread;
    private volatile HttpURLConnection activeConn;
    private volatile String activeOrigin = "";
    private Handler mainHandler;

    public static void startIfEnabled(Context ctx) {
        String origin = LazyPrefs.getPcOrigin(ctx);
        if (!LazyPrefs.isBgSyncEnabled(ctx) || origin.isEmpty()) return;
        Intent intent = new Intent(ctx, ClipboardSyncService.class);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(intent);
            } else {
                ctx.startService(intent);
            }
        } catch (Exception ignored) {
        }
    }

    public static void stopServiceNow(Context ctx) {
        try {
            ctx.stopService(new Intent(ctx, ClipboardSyncService.class));
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        mainHandler = new Handler(Looper.getMainLooper());
        ensureChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!LazyPrefs.isBgSyncEnabled(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        HttpURLConnection connection = activeConn;
        if (running && connection != null) {
            if (activeOrigin.equals(LazyPrefs.getPcOrigin(this))) return START_STICKY;
            connection.disconnect();
        }
        Notification notif = buildNotification("正在连接电脑…");
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIF_ID, notif);
            }
        } catch (Exception e) {
            stopSelf();
            return START_NOT_STICKY;
        }
        running = true;
        stopped = false;
        if (workerThread == null || !workerThread.isAlive()) {
            workerThread = new Thread(this::runLoop, "lazybox-clip-sync");
            workerThread.start();
        }
        return START_STICKY;
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        stopped = true;
        running = false;
        try {
            HttpURLConnection connection = activeConn;
            if (connection != null) connection.disconnect();
        } catch (Exception ignored) {
        }
        if (workerThread != null) {
            workerThread.interrupt();
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "跨端剪贴板同步",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setShowBadge(false);
            ch.setSound(null, null);
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private Notification buildNotification(String statusText) {
        int flagImmutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;

        Intent openMain = new Intent(this, MainActivity.class);
        openMain.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent mainPi = PendingIntent.getActivity(this, 10, openMain, PendingIntent.FLAG_UPDATE_CURRENT | flagImmutable);

        Intent pushIntent = new Intent(this, ClipboardPushActivity.class);
        pushIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pushPi = PendingIntent.getActivity(this, 11, pushIntent, PendingIntent.FLAG_UPDATE_CURRENT | flagImmutable);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("懒人工具箱 · 剪贴板同步")
            .setContentText(statusText)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(mainPi)
            .addAction(0, "传当前剪贴板", pushPi)
            .build();
    }

    private void updateStatus(String text) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIF_ID, buildNotification(text));
        }
    }

    private void runLoop() {
        int failCount = 0;
        while (!stopped && LazyPrefs.isBgSyncEnabled(this)) {
            String origin = LazyPrefs.getPcOrigin(this);
            if (origin.isEmpty()) {
                String discovered = discoverViaMdns(this, 3500);
                if (discovered != null) {
                    LazyPrefs.setPcOrigin(this, discovered);
                    origin = discovered;
                } else {
                    sleepQuietly(6000);
                    continue;
                }
            }

            try {
                URL url = new URL(origin + "/api/events");
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                activeOrigin = origin;
                activeConn = conn;
                conn.setConnectTimeout(4500);
                conn.setReadTimeout(45000);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("Accept", "text/event-stream");
                conn.connect();

                int code = conn.getResponseCode();
                if (code != 200) throw new IllegalStateException("SSE HTTP " + code);

                failCount = 0;
                updateStatus("已连上电脑 · 复制自动同步");

                try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)
                )) {
                    String line;
                    String currentEvent = "";
                    StringBuilder dataBuf = new StringBuilder();
                    while (!stopped && (line = reader.readLine()) != null) {
                        if (line.startsWith("event:")) {
                            currentEvent = line.substring(6).trim();
                        } else if (line.startsWith("data:")) {
                            dataBuf.append(line.substring(5).trim());
                        } else if (line.isEmpty()) {
                            if ("connected".equals(currentEvent) || "reminders:changed".equals(currentEvent)) {
                                PcHttpHelper.syncReminders(this, origin);
                                if ("connected".equals(currentEvent)) {
                                    try { PcHttpHelper.flushPendingShares(this, origin); } catch (Exception ignored) {}
                                }
                            } else if ("clip:created".equals(currentEvent) && dataBuf.length() > 0) {
                                handleClipCreated(origin, dataBuf.toString());
                            } else if ("reminder:due".equals(currentEvent) && dataBuf.length() > 0) {
                                try {
                                    ReminderAlarmScheduler.dueFromPc(this, new JSONObject(dataBuf.toString()));
                                } catch (Exception ignored) {}
                            } else if ("reminder:resolved".equals(currentEvent) && dataBuf.length() > 0) {
                                handleReminderResolved(dataBuf.toString());
                            }
                            currentEvent = "";
                            dataBuf.setLength(0);
                        }
                    }
                }
            } catch (Exception ignored) {
                failCount++;
                updateStatus("等待电脑上线…");
                if (failCount >= 2 && origin.equals(LazyPrefs.getPcOrigin(this))) {
                    String discovered = discoverViaMdns(this, 3500);
                    if (discovered != null && !discovered.equals(origin)) {
                        LazyPrefs.setPcOrigin(this, discovered);
                        failCount = 0;
                        continue;
                    }
                }
            } finally {
                try {
                    if (activeConn != null) activeConn.disconnect();
                } catch (Exception ignored) {
                }
                activeConn = null;
            }

            if (!stopped) {
                long delay = Math.min(3000L * Math.max(1, failCount), 15000L);
                sleepQuietly(delay);
            }
        }
    }

    private void handleClipCreated(String origin, String jsonStr) {
        try {
            JSONObject root = new JSONObject(jsonStr);
            String source = root.optString("source", "");
            if (source.startsWith("android-")) return;
            JSONObject clip = root.optJSONObject("clip");
            if (clip == null) return;
            String id = clip.optString("id", "");
            if (id.isEmpty() || id.equals(LazyPrefs.getLastSyncedClipId(this))) return;

            String kind = clip.optString("kind", "");
            if ("text".equals(kind)) {
                String text = clip.optString("text", "");
                if (text.isEmpty()) return;
                LazyPrefs.setLastSyncedClipId(this, id);
                LazyPrefs.setLastSentSignature(this, "t:" + text.hashCode());
                LazyPrefs.setLastClipText(this, text);
                LazyWidgetProvider.refreshAll(this);
                mainHandler.post(() -> {
                    try {
                        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                        if (cm != null) {
                            cm.setPrimaryClip(ClipData.newPlainText("懒人工具箱", text));
                        }
                    } catch (Exception ignored) {
                    }
                });
            } else if ("image".equals(kind)) {
                long size = clip.optLong("size", 0);
                String storedName = clip.optString("storedName", "");
                String fileName = clip.optString("fileName", storedName);
                String mimeType = clip.optString("mimeType", "image/png");
                if (storedName.isEmpty() || size > 15L * 1024L * 1024L) return;

                File syncDir = new File(getCacheDir(), "clip_sync");
                CacheFiles.prepare(syncDir);
                File dst = new File(syncDir, new File(storedName).getName());
                String url = origin + "/uploads/" + URLEncoder.encode(storedName, "UTF-8").replace("+", "%20");
                PcHttpHelper.downloadToFile(url, dst);
                LazyPrefs.setLastSyncedClipId(this, id);

                mainHandler.post(() -> {
                    try {
                        GalleryAndFileHelper.writeImageFileToClipboard(this, dst);
                    } catch (Exception ignored) {
                    }
                });

                if (LazyPrefs.isAutoSaveImages(this) && !LazyPrefs.hasSavedGalleryId(this, id)) {
                    try {
                        GalleryAndFileHelper.saveFileToGallery(this, dst, fileName, mimeType);
                        LazyPrefs.markSavedGalleryId(this, id);
                    } catch (Exception ignored) {
                    }
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void handleReminderResolved(String jsonStr) {
        try {
            JSONObject obj = new JSONObject(jsonStr);
            ReminderAlarmScheduler.cancelResolved(this, obj.optString("reminderId"),
                obj.optString("type"), obj.optString("slotKey"));
        } catch (Exception ignored) {
        }
    }

    private void sleepQuietly(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }

    public static String discoverViaMdns(Context ctx, long timeoutMs) {
        final AtomicReference<String> foundUrl = new AtomicReference<>(null);
        final CountDownLatch latch = new CountDownLatch(1);
        WifiManager.MulticastLock lock = null;
        NsdManager nsdManager = null;
        NsdManager.DiscoveryListener discoveryListener = null;

        try {
            WifiManager wifi = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifi != null) {
                lock = wifi.createMulticastLock("lazybox_mdns");
                lock.setReferenceCounted(false);
                lock.acquire();
            }
            nsdManager = (NsdManager) ctx.getSystemService(Context.NSD_SERVICE);
            if (nsdManager == null) return null;

            final NsdManager finalNsd = nsdManager;
            discoveryListener = new NsdManager.DiscoveryListener() {
                @Override public void onStartDiscoveryFailed(String serviceType, int errorCode) { latch.countDown(); }
                @Override public void onStopDiscoveryFailed(String serviceType, int errorCode) {}
                @Override public void onDiscoveryStarted(String serviceType) {}
                @Override public void onDiscoveryStopped(String serviceType) {}
                @Override public void onServiceLost(NsdServiceInfo serviceInfo) {}

                @Override
                public void onServiceFound(NsdServiceInfo serviceInfo) {
                    if (foundUrl.get() != null) return;
                    if (serviceInfo.getServiceType() != null && serviceInfo.getServiceType().contains("lazytoolbox")) {
                        try {
                            finalNsd.resolveService(serviceInfo, new NsdManager.ResolveListener() {
                                @Override public void onResolveFailed(NsdServiceInfo info, int err) {}
                                @Override
                                public void onServiceResolved(NsdServiceInfo info) {
                                    InetAddress host = info.getHost();
                                    int port = info.getPort();
                                    if (host != null && host.isSiteLocalAddress() && port > 0) {
                                        String ip = host.getHostAddress();
                                        if (ip != null && !ip.isEmpty() && !ip.contains(":")) {
                                            foundUrl.compareAndSet(null, "http://" + ip + ":" + port);
                                            latch.countDown();
                                        }
                                    }
                                }
                            });
                        } catch (Exception ignored) {
                        }
                    }
                }
            };

            nsdManager.discoverServices("_lazytoolbox._tcp.", NsdManager.PROTOCOL_DNS_SD, discoveryListener);
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
        } finally {
            if (nsdManager != null && discoveryListener != null) {
                try {
                    nsdManager.stopServiceDiscovery(discoveryListener);
                } catch (Exception ignored) {
                }
            }
            if (lock != null && lock.isHeld()) {
                try {
                    lock.release();
                } catch (Exception ignored) {
                }
            }
        }
        return foundUrl.get();
    }
}
