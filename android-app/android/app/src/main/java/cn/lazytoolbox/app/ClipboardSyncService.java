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
import android.database.ContentObserver;
import android.database.Cursor;
import android.net.Uri;
import android.net.Network;
import android.net.ConnectivityManager;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.MediaStore;
import androidx.core.app.NotificationCompat;
import org.json.JSONObject;
import java.io.File;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.URL;
import java.net.URLEncoder;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class ClipboardSyncService extends Service {
    private static final String CHANNEL_ID = "lazybox_sync";
    private static final String CHANNEL_INCOMING = "lazybox_incoming";
    private static final String CHANNEL_INCOMING_SILENT = "lazybox_incoming_silent";
    private static final int NOTIF_ID = 2048;
    private static final int NOTIF_ID_URL_SILENT = 2100;
    private static final AtomicInteger INCOMING_NOTIF_SEQ = new AtomicInteger(2101);
    private static final Pattern HTTP_URL_PATTERN = Pattern.compile("https?://[^\\s\"'<>]+", Pattern.CASE_INSENSITIVE);
    private static final long MAX_PREFETCH_FILE_BYTES = 35L * 1024L * 1024L;
    public static volatile boolean running = false;

    private volatile boolean stopped;
    private volatile boolean sseConnected;
    private boolean statusKnown;
    private String configuredOrigin;
    private ConnectivityManager connectivity;
    private Handler mainHandler;
    private volatile String screenshotSession;
    private ContentObserver screenshotObserver;
    private final SyncQueue reminders = new SyncQueue();
    private final MediaInbox media = new MediaInbox();
    private final SyncQueue uploads = new SyncQueue();
    private final Runnable scan = this::scanAndUploadRecentScreenshots;
    private boolean scanPosted;
    private final Runnable screenshotScanRunnable = () -> {
        scanPosted = false;
        if (sseConnected && screenshotSession != null) uploads.request(scan);
    };
    private final Runnable sync = this::syncReminders;
    private final Runnable retrySync = () -> {
        if (sseConnected && !stopped) reminders.request(sync);
    };

    private void syncReminders() {
        mainHandler.removeCallbacks(retrySync);
        try { PcHttpHelper.syncReminders(this, LazyPrefs.getPcOrigin(this)); }
        catch (Exception ignored) {
            if (sseConnected && !stopped) mainHandler.postDelayed(retrySync, 15000);
        }
    }

    private final Runnable shares = () -> PcHttpHelper.flushPendingShares(this, LazyPrefs.getPcOrigin(this));

    private final ConnectivityManager.NetworkCallback callback = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) { stream.network(network); }
        @Override public void onLost(Network network) { stream.lost(network); }
    };

    private final PcEventStream stream = new PcEventStream() {
        @Override String origin() { return LazyPrefs.getPcOrigin(ClipboardSyncService.this); }

        @Override void rediscover(String old) {
            String found = discoverViaMdns(ClipboardSyncService.this, 3500);
            if (found == null || found.equals(old)) return;
            synchronized (LazyPrefs.class) {
                if (stopped || !old.equals(origin())) return;
                LazyPrefs.setPcOrigin(ClipboardSyncService.this, found);
            }
            reconnect();
        }

        @Override void status(boolean connected) {
            if (stopped || (statusKnown && sseConnected == connected)) return;
            statusKnown = true;
            sseConnected = connected;
            if (!connected) {
                clipboardOrder.incrementAndGet();
                media.offline();
            }
            updateStatus(connected ? "已连上电脑 · 复制自动同步" : "等待电脑上线…");
        }

        @Override void event(String origin, String type, String data) throws Exception {
            if (!current(origin)) return;
            switch (type) {
                case "connected":
                    media.connected(origin);
                    uploads.request(shares);
                    mainHandler.post(screenshotScanRunnable);
                    reminders.request(sync);
                    break;
                case "reminders:changed":
                    reminders.request(sync);
                    break;
                case "clip:created":
                    handleClipCreated(origin, data);
                    break;
                case "reminder:due":
                case "reminder:resolved":
                    // Keep creation, delivery and resolution ordered, including on reconnect.
                    reminders.transfer(() -> {
                        if (!current(origin)) return;
                        try {
                            JSONObject obj = new JSONObject(data);
                            if ("reminder:due".equals(type)) ReminderAlarmScheduler.dueFromPc(ClipboardSyncService.this, obj);
                            else ReminderAlarmScheduler.cancelResolved(ClipboardSyncService.this, obj.optString("reminderId"),
                                obj.optString("type"), obj.optString("slotKey"), obj.optLong("at", Long.MAX_VALUE));
                        } catch (Exception ignored) {}
                    });
                    break;
            }
        }
    };

    private boolean current(String origin) {
        return !stopped && origin.equals(LazyPrefs.getPcOrigin(this));
    }

    private final Runnable restoreStatusRunnable = () -> {
        if (!stopped && sseConnected) updateStatus("已连上电脑 · 复制自动同步");
    };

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
        String origin = LazyPrefs.getPcOrigin(this);
        if (configuredOrigin != null) {
            updateScreenshotObserver();
            if (!configuredOrigin.equals(origin)) {
                configuredOrigin = origin;
                stream.reconnect();
            }
            return START_STICKY;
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
        configuredOrigin = origin;
        running = true;
        updateScreenshotObserver();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                connectivity = getSystemService(ConnectivityManager.class);
                connectivity.registerDefaultNetworkCallback(callback);
                stream.initialNetwork(connectivity.getActiveNetwork());
            } catch (RuntimeException ignored) {
                // Fallback to the stream's bounded retry loop if callbacks are unavailable.
            }
        }
        stream.start();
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
        sseConnected = false;
        if (connectivity != null) {
            try { connectivity.unregisterNetworkCallback(callback); }
            catch (RuntimeException ignored) {}
        }
        unregisterScreenshotObserver();
        stream.close();
        media.close();
        reminders.close();
        uploads.close();
        mainHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "跨端剪贴板同步",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setShowBadge(false);
            ch.setSound(null, null);
            nm.createNotificationChannel(ch);

            NotificationChannel incoming = new NotificationChannel(
                CHANNEL_INCOMING,
                "电脑发来的文件与链接",
                NotificationManager.IMPORTANCE_HIGH
            );
            incoming.setDescription("点击通知可直接打开或安装电脑发来的文件与链接");
            nm.createNotificationChannel(incoming);

            NotificationChannel incomingSilent = new NotificationChannel(
                CHANNEL_INCOMING_SILENT,
                "剪贴板链接快捷入口",
                NotificationManager.IMPORTANCE_LOW
            );
            incomingSilent.setShowBadge(false);
            incomingSilent.setSound(null, null);
            nm.createNotificationChannel(incomingSilent);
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
        if (stopped) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        try { if (nm != null) nm.notify(NOTIF_ID, buildNotification(text)); }
        catch (SecurityException ignored) {}
    }

    private final java.util.concurrent.atomic.AtomicLong clipboardOrder = new java.util.concurrent.atomic.AtomicLong();

    private void handleClipCreated(String origin, String jsonStr) {
        try {
            JSONObject root = new JSONObject(jsonStr);
            String source = root.optString("source");
            JSONObject clip = root.optJSONObject("clip");
            if (source.startsWith("android-") || clip == null) return;
            String id = clip.optString("id");
            if (id.isEmpty() || id.equals(LazyPrefs.getLastSyncedClipId(this))) return;
            String kind = clip.optString("kind");
            boolean replay = root.optBoolean("replay");
            if ("text".equals(kind)) {
                String text = clip.optString("text");
                if (text.isEmpty()) return;
                // Keep offline edits on the phone intact. History is still available in the app.
                if (replay) {
                    String link = extractFirstHttpUrl(text);
                    if (link != null && !"pc-auto".equals(source)) showUrlNotification(link, false);
                    return;
                }
                long order = clipboardOrder.incrementAndGet();
                LazyPrefs.setLastSyncedClipId(this, id);
                LazyPrefs.setLastSentSignature(this, LazyPrefs.textSignature(text));
                LazyPrefs.setLastClipText(this, text);
                LazyWidgetProvider.refreshAll(this);
                mainHandler.post(() -> {
                    if (!current(origin) || order != clipboardOrder.get()) return;
                    try {
                        ClipboardManager cm = getSystemService(ClipboardManager.class);
                        if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("懒人工具箱", text));
                    } catch (Exception ignored) {}
                });
                String firstUrl = extractFirstHttpUrl(text);
                if (firstUrl != null) showUrlNotification(firstUrl, "pc-auto".equals(source));
                return;
            }

            boolean image = "image".equals(kind);
            if (!image && !"file".equals(kind)) return;
            String stored = clip.optString("storedName");
            long size = clip.optLong("size", 0);
            if (stored.isEmpty() || (image && size > ScreenshotBatch.LIMIT) || media.seen(id)) return;
            String fileName = clip.optString("fileName", stored);
            String mime = clip.optString("mimeType", image ? "image/png" : "application/octet-stream");
            // The media queue only needs bounded names and IDs, never captions or payloads.
            if (id.length() > 128 || stored.length() > 255 || fileName.length() + mime.length() > 16384) return;
            String url = origin + "/uploads/" + URLEncoder.encode(stored, "UTF-8").replace("+", "%20");
            if (image && replay && (!LazyPrefs.isAutoSaveImages(this) || LazyPrefs.hasSavedGalleryId(this, id))) return;
            long order = image && !replay ? clipboardOrder.incrementAndGet() : -1;
            media.offer(id, (live, last) -> {
                if (!current(origin)) return;
                if (image && !live && (!LazyPrefs.isAutoSaveImages(this) || LazyPrefs.hasSavedGalleryId(this, id))) return;
                String path = "";
                if (image || (size > 0 && size <= MAX_PREFETCH_FILE_BYTES)) {
                    try {
                        File dir = new File(getCacheDir(), image ? "clip_sync" : "pc_incoming");
                        String safeName = GalleryAndFileHelper.sanitizeFileName(fileName, new File(stored).getName());
                        File dst = CacheFiles.target(dir, safeName);
                        PcHttpHelper.downloadToFile(url, dst, size > 0 ? size : -1,
                            image ? ScreenshotBatch.LIMIT : MAX_PREFETCH_FILE_BYTES, media);
                        if (!current(origin)) return;
                        if (image) {
                            if (live && order == clipboardOrder.get()) {
                                LazyPrefs.setLastSyncedClipId(this, id);
                                mainHandler.post(() -> {
                                    if (!current(origin) || order != clipboardOrder.get()) return;
                                    try { GalleryAndFileHelper.writeImageFileToClipboard(this, dst, fileName); }
                                    catch (Exception ignored) {}
                                });
                            }
                            if (LazyPrefs.isAutoSaveImages(this) && !LazyPrefs.hasSavedGalleryId(this, id)) {
                                GalleryAndFileHelper.saveFileToGallery(this, dst, fileName, mime);
                                LazyPrefs.markSavedGalleryId(this, id);
                            }
                        } else path = dst.getAbsolutePath();
                    } catch (java.io.FileNotFoundException gone) {
                        // A deleted attachment is not retriable.
                    } catch (java.io.IOException failure) {
                        if (!last) throw failure;
                    } catch (Exception ignored) {}
                }
                if (!image && current(origin)) {
                    try {
                        showIncomingFileNotification(fileName, mime, size, url, path);
                        LazyPrefs.setLastSyncedClipId(this, id);
                    } catch (Exception ignored) {}
                }
            });
        } catch (Exception ignored) {}
    }

    private void updateScreenshotObserver() {
        if (!RecentPhoneFilesHelper.hasImagePermission(this) || !LazyPrefs.isAutoSyncScreenshots(this)
            || !LazyPrefs.isBgSyncEnabled(this)) {
            unregisterScreenshotObserver();
            return;
        }
        String session = LazyPrefs.watchScreenshots(this);
        if (session == null || session.equals(screenshotSession)) return;
        unregisterScreenshotObserver();
        screenshotSession = session;
        screenshotObserver = new ContentObserver(mainHandler) {
            @Override public void onChange(boolean selfChange, Uri uri) {
                if (this != screenshotObserver || stopped || !sseConnected) return;
                if (!scanPosted) scanPosted = mainHandler.postDelayed(screenshotScanRunnable, 450);
            }
        };
        try {
            getContentResolver().registerContentObserver(
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, screenshotObserver);
            screenshotScanRunnable.run();
        } catch (Exception ignored) {
            unregisterScreenshotObserver();
        }
    }

    private void unregisterScreenshotObserver() {
        screenshotSession = null;
        scanPosted = false;
        mainHandler.removeCallbacks(screenshotScanRunnable);
        if (screenshotObserver == null) return;
        try { getContentResolver().unregisterContentObserver(screenshotObserver); }
        catch (Exception ignored) {}
        screenshotObserver = null;
    }

    private int scanFailures;

    private void scanAndUploadRecentScreenshots() {
        ScreenshotBatch batch = LazyPrefs.screenshots(this, screenshotSession);
        if (batch == null || stopped || !sseConnected || !RecentPhoneFilesHelper.hasImagePermission(this)) return;
        String origin = LazyPrefs.getPcOrigin(this);
        if (origin.isEmpty()) return;
        long started = System.currentTimeMillis() / 1000L;
        boolean scoped = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
        String[] projection = {
            MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.MIME_TYPE,
            MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_ADDED,
            scoped ? MediaStore.MediaColumns.RELATIVE_PATH : MediaStore.MediaColumns.DATA
        };
        String selection = MediaStore.MediaColumns.DATE_ADDED + " >= ? AND " + MediaStore.MediaColumns.SIZE + " > 0"
            + (scoped ? " AND " + MediaStore.MediaColumns.IS_PENDING + " = 0" : "");
        int uploaded = 0;
        boolean incomplete = false;
        try (Cursor c = getContentResolver().query(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI, projection, selection,
            new String[]{Long.toString(batch.since)}, MediaStore.MediaColumns.DATE_ADDED + " ASC, " + MediaStore.MediaColumns._ID + " ASC"
        )) {
            if (c == null) throw new java.io.IOException();
            while (c.moveToNext()) {
                long id = c.getLong(0), size = c.getLong(3), added = c.getLong(4);
                String name = c.getString(1);
                if (!batch.needs(id, added, size, name, c.getString(5))) continue;
                if (!batch.session.equals(screenshotSession) || !sseConnected || !current(origin)
                    || !LazyPrefs.isAutoSyncScreenshots(this)) return;
                Uri item = Uri.withAppendedPath(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, String.valueOf(id));
                try (InputStream in = getContentResolver().openInputStream(item)) {
                    if (in == null) {
                        incomplete = true;
                        continue;
                    }
                    if (name == null || name.trim().isEmpty()) name = "Screenshot_" + id + ".png";
                    String mime = GalleryAndFileHelper.guessMimeType(name, c.getString(2));
                    PcHttpHelper.uploadStream(origin, in, name, mime, "android-screenshot", batch.opId(id, added), size);
                    batch.ack(id, added);
                    uploaded++;
                    if (uploaded % 32 == 0) LazyPrefs.saveScreenshots(this, batch);
                } catch (java.io.FileNotFoundException | java.io.EOFException unavailable) {
                    // A row can disappear, or still be finalising. Do not starve newer rows.
                    incomplete = true;
                }
            }
            if (incomplete) throw new java.io.IOException();
            batch.complete(started);
            scanFailures = 0;
        } catch (Exception ignored) {
            if (sseConnected && !stopped && batch.session.equals(screenshotSession)) {
                mainHandler.removeCallbacks(screenshotScanRunnable);
                mainHandler.postDelayed(screenshotScanRunnable, 1000L << Math.min(8, ++scanFailures));
            }
        } finally {
            LazyPrefs.saveScreenshots(this, batch);
            if (uploaded > 0 && current(origin) && sseConnected) {
                updateStatus("已自动同步截图到电脑");
                mainHandler.removeCallbacks(restoreStatusRunnable);
                mainHandler.postDelayed(restoreStatusRunnable, 3500L);
            }
        }
    }

    private static String extractFirstHttpUrl(String raw) {
        if (raw == null || raw.isEmpty()) return null;
        Matcher m = HTTP_URL_PATTERN.matcher(raw);
        if (!m.find()) return null;
        String candidate = m.group().replaceAll("[),.;:!?，。；：！？】）]+$", "");
        try {
            URL u = new URL(candidate);
            String proto = u.getProtocol();
            if ("http".equalsIgnoreCase(proto) || "https".equalsIgnoreCase(proto)) {
                return candidate;
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private void showUrlNotification(String url, boolean silent) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        int flagImmutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        int notifId = silent ? NOTIF_ID_URL_SILENT : INCOMING_NOTIF_SEQ.getAndIncrement();
        Intent open = new Intent(this, PcPushOpenActivity.class);
        open.setAction(Intent.ACTION_VIEW);
        open.putExtra(PcPushOpenActivity.EXTRA_MODE, "url");
        open.putExtra(PcPushOpenActivity.EXTRA_URL, url);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(this, notifId, open, PendingIntent.FLAG_UPDATE_CURRENT | flagImmutable);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(
            this,
            silent ? CHANNEL_INCOMING_SILENT : CHANNEL_INCOMING
        )
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(silent ? "刚复制的链接 · 点击打开" : "电脑发来链接")
            .setContentText(url)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setPriority(silent ? NotificationCompat.PRIORITY_LOW : NotificationCompat.PRIORITY_HIGH);
        if (silent) builder.setSilent(true);
        nm.notify(notifId, builder.build());
    }

    private void showIncomingFileNotification(
        String fileName,
        String mimeType,
        long sizeBytes,
        String downloadUrl,
        String localPath
    ) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        int flagImmutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        int notifId = INCOMING_NOTIF_SEQ.getAndIncrement();

        Intent open = new Intent(this, PcPushOpenActivity.class);
        open.putExtra(PcPushOpenActivity.EXTRA_MODE, "file");
        open.putExtra(PcPushOpenActivity.EXTRA_ACTION, "open");
        open.putExtra(PcPushOpenActivity.EXTRA_URL, downloadUrl);
        open.putExtra(PcPushOpenActivity.EXTRA_LOCAL_PATH, localPath);
        open.putExtra(PcPushOpenActivity.EXTRA_FILE_NAME, fileName);
        open.putExtra(PcPushOpenActivity.EXTRA_MIME_TYPE, mimeType);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent openPi = PendingIntent.getActivity(this, notifId * 2, open, PendingIntent.FLAG_UPDATE_CURRENT | flagImmutable);

        Intent share = new Intent(this, PcPushOpenActivity.class);
        share.putExtra(PcPushOpenActivity.EXTRA_MODE, "file");
        share.putExtra(PcPushOpenActivity.EXTRA_ACTION, "share");
        share.putExtra(PcPushOpenActivity.EXTRA_URL, downloadUrl);
        share.putExtra(PcPushOpenActivity.EXTRA_LOCAL_PATH, localPath);
        share.putExtra(PcPushOpenActivity.EXTRA_FILE_NAME, fileName);
        share.putExtra(PcPushOpenActivity.EXTRA_MIME_TYPE, mimeType);
        share.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent sharePi = PendingIntent.getActivity(this, notifId * 2 + 1, share, PendingIntent.FLAG_UPDATE_CURRENT | flagImmutable);

        boolean isApk = fileName != null && fileName.toLowerCase(Locale.ROOT).endsWith(".apk");
        String title = isApk ? "电脑发来安装包" : "电脑发来文件";
        String body = (fileName == null || fileName.isEmpty() ? "新文件" : fileName)
            + (sizeBytes > 0 ? "（" + formatFileSize(sizeBytes) + "）" : "")
            + (isApk ? " · 点击直接安装" : " · 点击直接打开");

        Notification notif = new NotificationCompat.Builder(this, CHANNEL_INCOMING)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(openPi)
            .addAction(0, "转发", sharePi)
            .build();
        nm.notify(notifId, notif);
    }

    private static String formatFileSize(long bytes) {
        if (bytes < 1024L) return bytes + " B";
        if (bytes < 1024L * 1024L) return String.format(Locale.ROOT, "%.1f KB", bytes / 1024.0);
        return String.format(Locale.ROOT, "%.1f MB", bytes / (1024.0 * 1024.0));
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
