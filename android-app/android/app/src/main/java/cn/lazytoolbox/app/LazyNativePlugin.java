package cn.lazytoolbox.app;

import android.Manifest;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;

@CapacitorPlugin(name = "LazyNative")
public class LazyNativePlugin extends Plugin {
    private final ExecutorService executor = SyncQueue.pool(3);
    private final SyncQueue clipboard = new SyncQueue();

    @PluginMethod
    public void configureSync(PluginCall call) {
        Context ctx = getContext();
        if (call.hasOption("pcOrigin")) {
            LazyPrefs.setPcOrigin(ctx, call.getString("pcOrigin", ""));
        }
        if (call.hasOption("bgSyncEnabled")) {
            LazyPrefs.setBgSyncEnabled(ctx, Boolean.TRUE.equals(call.getBoolean("bgSyncEnabled", true)));
        }
        if (call.hasOption("autoSaveImagesToGallery")) {
            LazyPrefs.setAutoSaveImages(ctx, Boolean.TRUE.equals(call.getBoolean("autoSaveImagesToGallery", true)));
        }
        if (call.hasOption("autoSyncScreenshots")) {
            LazyPrefs.setAutoSyncScreenshots(ctx, Boolean.TRUE.equals(call.getBoolean("autoSyncScreenshots", false)));
        }

        if (LazyPrefs.isBgSyncEnabled(ctx) && !LazyPrefs.getPcOrigin(ctx).isEmpty()) {
            ClipboardSyncService.startIfEnabled(ctx);
        } else {
            ClipboardSyncService.stopServiceNow(ctx);
        }
        call.resolve(buildStatusObject(ctx));
    }

    @PluginMethod
    public void getSyncStatus(PluginCall call) {
        call.resolve(buildStatusObject(getContext()));
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getActivity() != null) {
            if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                    getActivity(),
                    new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    3001
                );
            }
        }
        call.resolve(buildStatusObject(getContext()));
    }

    @PluginMethod
    public void saveImageToGallery(PluginCall call) {
        String url = call.getString("url", "");
        String fileName = call.getString("fileName", "image_" + System.currentTimeMillis() + ".jpg");
        String mimeType = call.getString("mimeType", "image/jpeg");
        if (url == null || url.isEmpty()) {
            call.reject("缺少图片地址");
            return;
        }
        executor.execute(() -> {
            try {
                File tmp = downloadTempFile(url, fileName);
                String uri = GalleryAndFileHelper.saveFileToGallery(getContext(), tmp, fileName, mimeType);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("uri", uri);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "保存到相册失败");
            }
        });
    }

    @PluginMethod
    public void openFileWithSystem(PluginCall call) {
        String url = call.getString("url", "");
        String fileName = call.getString("fileName", "file");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        if (url == null || url.isEmpty()) {
            call.reject("缺少文件地址");
            return;
        }
        executor.execute(() -> {
            try {
                File tmp = downloadTempFile(url, fileName);
                getActivity().runOnUiThread(() -> {
                    try {
                        GalleryAndFileHelper.openFileWithSystem(getContext(), tmp, fileName, mimeType);
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        call.resolve(ret);
                    } catch (Exception e) {
                        call.reject("没有可打开该文件的应用");
                    }
                });
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "打开文件失败");
            }
        });
    }

    @PluginMethod
    public void shareFileToApps(PluginCall call) {
        String url = call.getString("url", "");
        String fileName = call.getString("fileName", "file");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        if (url == null || url.isEmpty()) {
            call.reject("缺少文件地址");
            return;
        }
        executor.execute(() -> {
            try {
                File tmp = downloadTempFile(url, fileName);
                getActivity().runOnUiThread(() -> {
                    try {
                        GalleryAndFileHelper.shareFileToApps(getContext(), tmp, fileName, mimeType);
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        call.resolve(ret);
                    } catch (Exception e) {
                        call.reject("调起分享失败");
                    }
                });
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "分享失败");
            }
        });
    }

    @PluginMethod
    public void pushCurrentClipboard(PluginCall call) {
        boolean onlyIfChanged = Boolean.TRUE.equals(call.getBoolean("onlyIfChanged", false));
        Context ctx = getContext();
        String origin = LazyPrefs.getPcOrigin(ctx);
        if (origin.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("skipped", true);
            call.resolve(ret);
            return;
        }

        if (getActivity() == null) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }

        getActivity().runOnUiThread(() -> {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null || !cm.hasPrimaryClip()) {
                call.resolve(new JSObject().put("ok", false).put("empty", true));
                return;
            }
            ClipData clip = cm.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) {
                call.resolve(new JSObject().put("ok", false).put("empty", true));
                return;
            }
            ClipData.Item item = clip.getItemAt(0);
            Uri uri = item.getUri();
            CharSequence cs = uri == null ? item.coerceToText(ctx) : item.getText();
            String text = cs == null ? "" : cs.toString().trim();

            clipboard.request(() -> {
                if (uri != null) {
                    String sig = "u:" + uri.toString();
                    if (onlyIfChanged && LazyPrefs.skipImagePush(GalleryAndFileHelper.getAuthority(ctx),
                        uri.getAuthority(), uri.getPath(), sig, LazyPrefs.getLastSentSignature(ctx))) {
                        call.resolve(new JSObject().put("ok", false).put("skipped", true));
                        return;
                    }
                    try {
                        ContentResolver cr = ctx.getContentResolver();
                        String mime = cr.getType(uri);
                        String name = GalleryAndFileHelper.queryDisplayName(cr, uri);
                        if (name == null) name = "phone_clip_" + System.currentTimeMillis() + ".png";
                        try (InputStream in = cr.openInputStream(uri)) {
                            if (in != null) {
                                PcHttpHelper.uploadStream(origin, in, name, mime, "android-auto");
                                LazyPrefs.setLastSentSignature(ctx, sig);
                                call.resolve(new JSObject().put("ok", true).put("kind", "image"));
                                return;
                            }
                        }
                    } catch (Exception ignored) {
                    }
                }

                if (text.isEmpty()) {
                    call.resolve(new JSObject().put("ok", false).put("empty", true));
                    return;
                }
                String sig = LazyPrefs.textSignature(text);
                if (onlyIfChanged && sig.equals(LazyPrefs.getLastSentSignature(ctx))) {
                    call.resolve(new JSObject().put("ok", false).put("skipped", true));
                    return;
                }
                try {
                    PcHttpHelper.postTextClip(origin, text, onlyIfChanged ? "android-auto" : "android-manual", false);
                    LazyPrefs.setLastSentSignature(ctx, sig);
                    call.resolve(new JSObject().put("ok", true).put("kind", "text"));
                } catch (Exception e) {
                    call.resolve(new JSObject().put("ok", false).put("error", e.getMessage()));
                }
            });
        });
    }

    @PluginMethod
    public void discoverPc(PluginCall call) {
        int timeoutMs = Math.min(Math.max(call.getInt("timeoutMs", 4000), 1000), 10000);
        executor.execute(() -> {
            String found = ClipboardSyncService.discoverViaMdns(getContext(), timeoutMs);
            JSObject ret = new JSObject();
            ret.put("found", found != null && !found.isEmpty());
            if (found != null) ret.put("url", found);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void consumePendingShares(PluginCall call) {
        JSONArray arr = LazyPrefs.consumePendingShares(getContext(), call.getArray("acknowledged", new JSArray()));
        JSArray out = new JSArray();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj != null) out.put(obj);
        }
        JSObject ret = new JSObject();
        ret.put("items", out);
        call.resolve(ret);
    }

    @PluginMethod
    public void syncReminders(PluginCall call) {
        Context ctx = getContext();
        JSArray reminders = call.getArray("reminders");
        JSObject waterLogs = call.getObject("waterLogs");
        boolean installed = LazyPrefs.install(ctx, reminders, waterLogs, call.getArray("nativeIds"),
            call.getArray("pending", new JSArray()), call.getLong("revision", 0L), false);
        if (installed) {
            ReminderAlarmScheduler.rescheduleAll(ctx);
            LazyWidgetProvider.refreshAll(ctx);
        }
        JSObject status = buildStatusObject(ctx);
        status.put("installed", installed);
        call.resolve(status);
    }

    @PluginMethod
    public void consumePendingReminderActions(PluginCall call) {
        JSONObject bundle = LazyPrefs.snapshotForWeb(getContext());
        JSONArray arr = bundle.optJSONArray("actions");
        JSArray out = new JSArray();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj != null) out.put(obj);
            }
        }
        JSObject ret = new JSObject();
        ret.put("actions", out);
        JSONObject snapshot = bundle.optJSONObject("snapshot");
        if (snapshot != null) {
            try {
                ret.put("snapshot", JSObject.fromJSONObject(snapshot));
            } catch (Exception ignored) {
            }
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void testNativeReminder(PluginCall call) {
        String type = call.getString("type", "med");
        String title = "water".equals(type) ? "喝口水吧 · 原生测试" : "该吃药了 · 原生测试";
        String body = "锁屏和杀后台时也会像这样准点响，直接点按钮就能打卡";
        ReminderAlarmReceiver.showReminderNotification(
            getContext(),
            99001,
            "test",
            type,
            title,
            body,
            ReminderAlarmScheduler.getTodayKey() + "|test",
            true,
            System.currentTimeMillis()
        );
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && getActivity() != null) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                getActivity().startActivity(intent);
            } catch (Exception ignored) {
            }
        }
        call.resolve(buildStatusObject(getContext()));
    }

    @PluginMethod
    public void requestStoragePermission(PluginCall call) {
        if (getActivity() != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ActivityCompat.requestPermissions(
                    getActivity(),
                    new String[]{Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO},
                    3002
                );
            } else {
                ActivityCompat.requestPermissions(
                    getActivity(),
                    new String[]{Manifest.permission.READ_EXTERNAL_STORAGE},
                    3002
                );
            }
        }
        call.resolve(new JSObject().put("hasPermission", RecentPhoneFilesHelper.hasStoragePermission(getContext())));
    }

    @PluginMethod
    public void listRecentPhoneFiles(PluginCall call) {
        Context ctx = getContext();
        int limit = call.getInt("limit", 45);
        String kind = call.getString("kind", "all");
        boolean hasPerm = RecentPhoneFilesHelper.hasStoragePermission(ctx);
        executor.execute(() -> {
            JSONArray files = RecentPhoneFilesHelper.listRecentFiles(ctx, limit, kind);
            JSArray out = new JSArray();
            for (int i = 0; i < files.length(); i++) {
                JSONObject o = files.optJSONObject(i);
                if (o != null) out.put(o);
            }
            JSObject ret = new JSObject();
            ret.put("hasPermission", hasPerm);
            ret.put("files", out);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void sendPhoneFileToPc(PluginCall call) {
        String uri = call.getString("uri", "");
        String name = call.getString("name", "");
        String mimeType = call.getString("mimeType", "");
        String origin = LazyPrefs.getPcOrigin(getContext());
        if (origin.isEmpty()) {
            call.reject("尚未连接家里电脑");
            return;
        }
        if (uri == null || uri.isEmpty()) {
            call.reject("缺少文件地址");
            return;
        }
        executor.execute(() -> {
            try {
                RecentPhoneFilesHelper.uploadContentUriToPc(getContext(), origin, uri, name, mimeType);
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "发送失败");
            }
        });
    }

    @PluginMethod
    public void openPhoneFile(PluginCall call) {
        String uri = call.getString("uri", "");
        String mimeType = call.getString("mimeType", "");
        if (uri == null || uri.isEmpty() || getActivity() == null) {
            call.reject("缺少文件地址");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                RecentPhoneFilesHelper.openContentUri(getContext(), uri, mimeType);
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception e) {
                call.reject("没有可打开该文件的应用");
            }
        });
    }

    @PluginMethod
    public void sharePhoneFile(PluginCall call) {
        String uri = call.getString("uri", "");
        String mimeType = call.getString("mimeType", "");
        if (uri == null || uri.isEmpty() || getActivity() == null) {
            call.reject("缺少文件地址");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                RecentPhoneFilesHelper.shareContentUri(getContext(), uri, mimeType);
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception e) {
                call.reject("调起转发失败");
            }
        });
    }

    private File downloadTempFile(String url, String fileName) throws Exception {
        File dir = new File(getContext().getCacheDir(), "shared_files");
        String safeName = GalleryAndFileHelper.sanitizeFileName(fileName, "file_" + System.currentTimeMillis());
        File dest = CacheFiles.target(dir, safeName);
        return PcHttpHelper.downloadToFile(url, dest);
    }

    private JSObject buildStatusObject(Context ctx) {
        JSObject status = new JSObject();
        status.put("pcOrigin", LazyPrefs.getPcOrigin(ctx));
        status.put("bgSyncEnabled", LazyPrefs.isBgSyncEnabled(ctx));
        status.put("autoSaveImagesToGallery", LazyPrefs.isAutoSaveImages(ctx));
        status.put("autoSyncScreenshots", LazyPrefs.isAutoSyncScreenshots(ctx));
        status.put("serviceRunning", ClipboardSyncService.running);
        status.put("notificationsAllowed", NotificationManagerCompat.from(ctx).areNotificationsEnabled());
        status.put("exactAlarmAllowed", ReminderAlarmScheduler.canScheduleExact(ctx));
        status.put("storageAllowed", RecentPhoneFilesHelper.hasStoragePermission(ctx));
        return status;
    }
}
