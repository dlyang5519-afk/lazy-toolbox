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
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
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
    private static final long MAX_SCREENSHOT_BYTES = 15L * 1024L * 1024L;
    private static final long MAX_PREFETCH_FILE_BYTES = 35L * 1024L * 1024L;
    public static volatile boolean running = false;

    private volatile boolean stopped = false;
    private volatile boolean sseConnected = false;
    private Thread workerThread;
    private volatile HttpURLConnection activeConn;
    private volatile String activeOrigin = "";
    private Handler mainHandler;
    private ExecutorService ioExecutor;
    private ContentObserver screenshotObserver;
    private volatile long baselineMaxImageId = 0L;
    private final Set<Long> uploadedScreenshotIds = new HashSet<>();
    private final Runnable screenshotScanRunnable = this::scheduleScreenshotScan;
    private final Runnable restoreStatusRunnable = () -> {
        if (!stopped && sseConnected) {
            updateStatus("已连上电脑 · 复制自动同步");
        }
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
        ioExecutor = Executors.newSingleThreadExecutor();
        ensureChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!LazyPrefs.isBgSyncEnabled(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        updateScreenshotObserver();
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
        sseConnected = false;
        unregisterScreenshotObserver();
        if (mainHandler != null) {
            mainHandler.removeCallbacks(screenshotScanRunnable);
            mainHandler.removeCallbacks(restoreStatusRunnable);
        }
        try {
            HttpURLConnection connection = activeConn;
            if (connection != null) connection.disconnect();
        } catch (Exception ignored) {
        }
        if (workerThread != null) {
            workerThread.interrupt();
        }
        if (ioExecutor != null) {
            ioExecutor.shutdownNow();
        }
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
                sseConnected = true;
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
                sseConnected = false;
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
                String firstUrl = extractFirstHttpUrl(text);
                if (firstUrl != null) {
                    boolean silent = "pc-auto".equals(source);
                    showUrlNotification(firstUrl, silent);
                }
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
            } else if ("file".equals(kind)) {
                long size = clip.optLong("size", 0);
                String storedName = clip.optString("storedName", "");
                String fileName = clip.optString("fileName", storedName);
                String mimeType = clip.optString("mimeType", "application/octet-stream");
                if (storedName.isEmpty()) return;
                LazyPrefs.setLastSyncedClipId(this, id);

                String url = origin + "/uploads/" + URLEncoder.encode(storedName, "UTF-8").replace("+", "%20");
                String localPath = "";
                if (size > 0 && size <= MAX_PREFETCH_FILE_BYTES) {
                    try {
                        File inDir = new File(getCacheDir(), "pc_incoming");
                        CacheFiles.prepare(inDir);
                        String safeName = GalleryAndFileHelper.sanitizeFileName(fileName, new File(storedName).getName());
                        File dst = new File(inDir, safeName);
                        PcHttpHelper.downloadToFile(url, dst);
                        if (dst.exists() && dst.length() > 0) {
                            localPath = dst.getAbsolutePath();
                        }
                    } catch (Exception ignored) {
                        localPath = "";
                    }
                }
                showIncomingFileNotification(fileName, mimeType, size, url, localPath);
            }
        } catch (Exception ignored) {
        }
    }

    private void updateScreenshotObserver() {
        boolean wantWatch = LazyPrefs.isAutoSyncScreenshots(this)
            && LazyPrefs.isBgSyncEnabled(this)
            && RecentPhoneFilesHelper.hasStoragePermission(this);
        if (!wantWatch) {
            unregisterScreenshotObserver();
            return;
        }
        if (screenshotObserver != null) return;
        if (ioExecutor != null && !ioExecutor.isShutdown()) {
            ioExecutor.execute(() -> baselineMaxImageId = queryCurrentMaxImageId());
        }
        screenshotObserver = new ContentObserver(mainHandler) {
            @Override
            public void onChange(boolean selfChange, Uri uri) {
                if (stopped || mainHandler == null) return;
                mainHandler.removeCallbacks(screenshotScanRunnable);
                mainHandler.postDelayed(screenshotScanRunnable, 900L);
            }
        };
        try {
            getContentResolver().registerContentObserver(
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                true,
                screenshotObserver
            );
        } catch (Exception ignored) {
            screenshotObserver = null;
        }
    }

    private void unregisterScreenshotObserver() {
        if (screenshotObserver == null) return;
        try {
            getContentResolver().unregisterContentObserver(screenshotObserver);
        } catch (Exception ignored) {
        }
        screenshotObserver = null;
    }

    private long queryCurrentMaxImageId() {
        try (Cursor c = getContentResolver().query(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            new String[]{MediaStore.MediaColumns._ID},
            null,
            null,
            MediaStore.MediaColumns._ID + " DESC"
        )) {
            if (c != null && c.moveToFirst()) {
                return c.getLong(0);
            }
        } catch (Exception ignored) {
        }
        return 0L;
    }

    private void scheduleScreenshotScan() {
        if (stopped || ioExecutor == null || ioExecutor.isShutdown()) return;
        ioExecutor.execute(this::scanAndUploadRecentScreenshots);
    }

    private void scanAndUploadRecentScreenshots() {
        if (stopped || !sseConnected) return;
        if (!LazyPrefs.isAutoSyncScreenshots(this) || !RecentPhoneFilesHelper.hasStoragePermission(this)) return;
        String origin = LazyPrefs.getPcOrigin(this);
        if (origin.isEmpty()) return;

        long nowSec = System.currentTimeMillis() / 1000L;
        long lastSavedId = LazyPrefs.getLastSyncedScreenshotId(this);

        String[] projection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            ? new String[]{
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.MIME_TYPE,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_ADDED,
                MediaStore.MediaColumns.RELATIVE_PATH
            }
            : new String[]{
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.MIME_TYPE,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_ADDED,
                MediaStore.MediaColumns.DATA
            };

        String selection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            ? (MediaStore.MediaColumns.SIZE + " > 0 AND " + MediaStore.MediaColumns.IS_PENDING + " = 0")
            : (MediaStore.MediaColumns.SIZE + " > 0");

        try (Cursor c = getContentResolver().query(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            projection,
            selection,
            null,
            MediaStore.MediaColumns.DATE_ADDED + " DESC"
        )) {
            if (c == null) return;
            int idIdx = c.getColumnIndex(MediaStore.MediaColumns._ID);
            int nameIdx = c.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME);
            int mimeIdx = c.getColumnIndex(MediaStore.MediaColumns.MIME_TYPE);
            int sizeIdx = c.getColumnIndex(MediaStore.MediaColumns.SIZE);
            int addedIdx = c.getColumnIndex(MediaStore.MediaColumns.DATE_ADDED);
            int pathIdx = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? c.getColumnIndex(MediaStore.MediaColumns.RELATIVE_PATH)
                : c.getColumnIndex(MediaStore.MediaColumns.DATA);

            int checked = 0;
            while (c.moveToNext() && checked < 3) {
                checked++;
                long id = idIdx >= 0 ? c.getLong(idIdx) : -1L;
                if (id <= 0 || id <= baselineMaxImageId || id <= lastSavedId) continue;
                synchronized (uploadedScreenshotIds) {
                    if (uploadedScreenshotIds.contains(id)) continue;
                }
                long addedSec = addedIdx >= 0 ? c.getLong(addedIdx) : 0L;
                if (addedSec > 0 && nowSec - addedSec > 25L) continue;

                String name = nameIdx >= 0 ? c.getString(nameIdx) : "";
                String relOrData = pathIdx >= 0 ? c.getString(pathIdx) : "";
                String mime = mimeIdx >= 0 ? c.getString(mimeIdx) : "image/png";
                long size = sizeIdx >= 0 ? c.getLong(sizeIdx) : 0L;

                if (size <= 0 || size > MAX_SCREENSHOT_BYTES) continue;
                // Strictly ignore images we saved from PC to avoid infinite sync loops.
                if (relOrData != null && relOrData.contains("懒人工具箱")) continue;
                if (!isScreenshotMatch(name, relOrData)) continue;

                Uri itemUri = Uri.withAppendedPath(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, String.valueOf(id));
                try (InputStream in = getContentResolver().openInputStream(itemUri)) {
                    if (in == null) continue;
                    String finalName = (name == null || name.trim().isEmpty())
                        ? ("Screenshot_" + System.currentTimeMillis() + ".png")
                        : name;
                    String finalMime = GalleryAndFileHelper.guessMimeType(finalName, mime);
                    PcHttpHelper.uploadStream(origin, in, finalName, finalMime, "android-screenshot");
                    synchronized (uploadedScreenshotIds) {
                        uploadedScreenshotIds.add(id);
                    }
                    LazyPrefs.setLastSyncedScreenshotId(this, id);
                    if (id > baselineMaxImageId) baselineMaxImageId = id;
                    updateStatus("已自动同步截图到电脑");
                    mainHandler.removeCallbacks(restoreStatusRunnable);
                    mainHandler.postDelayed(restoreStatusRunnable, 3500L);
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        }
    }

    private static boolean isScreenshotMatch(String fileName, String relOrData) {
        String p = relOrData == null ? "" : relOrData.toLowerCase(Locale.ROOT);
        String n = fileName == null ? "" : fileName.toLowerCase(Locale.ROOT);
        if (p.contains("screenshot") || p.contains("截屏") || p.contains("截图")) return true;
        return n.startsWith("screenshot") || n.contains("screenshot_") || n.contains("截屏") || n.contains("截图");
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
