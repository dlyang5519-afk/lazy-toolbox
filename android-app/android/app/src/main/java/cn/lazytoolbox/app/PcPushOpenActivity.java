package cn.lazytoolbox.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;
import java.io.File;

public class PcPushOpenActivity extends Activity {
    public static final String EXTRA_MODE = "mode";
    public static final String EXTRA_ACTION = "action";
    public static final String EXTRA_URL = "url";
    public static final String EXTRA_LOCAL_PATH = "local_path";
    public static final String EXTRA_FILE_NAME = "file_name";
    public static final String EXTRA_MIME_TYPE = "mime_type";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent intent = getIntent();
        if (intent == null) {
            finish();
            return;
        }
        String mode = intent.getStringExtra(EXTRA_MODE);
        if ("url".equals(mode)) {
            handleOpenUrl(intent.getStringExtra(EXTRA_URL));
        } else if ("file".equals(mode)) {
            handleOpenFile(intent);
        } else {
            finish();
        }
    }

    private void handleOpenUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            finish();
            return;
        }
        String trimmed = rawUrl.trim();
        Uri uri;
        try {
            uri = Uri.parse(trimmed);
            String scheme = uri.getScheme();
            if (scheme == null || (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))) {
                Toast.makeText(this, "不支持打开该链接", Toast.LENGTH_SHORT).show();
                finish();
                return;
            }
        } catch (Exception e) {
            Toast.makeText(this, "链接格式无效", Toast.LENGTH_SHORT).show();
            finish();
            return;
        }
        try {
            Intent view = new Intent(Intent.ACTION_VIEW, uri);
            view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(view);
        } catch (Exception e) {
            Toast.makeText(this, "没有可打开该链接的应用", Toast.LENGTH_SHORT).show();
        }
        finish();
    }

    private void handleOpenFile(Intent intent) {
        String action = intent.getStringExtra(EXTRA_ACTION);
        boolean shareMode = "share".equals(action);
        String localPath = intent.getStringExtra(EXTRA_LOCAL_PATH);
        String downloadUrl = intent.getStringExtra(EXTRA_URL);
        String fileName = intent.getStringExtra(EXTRA_FILE_NAME);
        String mimeType = intent.getStringExtra(EXTRA_MIME_TYPE);

        if (localPath != null && !localPath.isEmpty()) {
            File localFile = new File(localPath);
            if (localFile.exists() && localFile.isFile() && localFile.length() > 0) {
                dispatchFile(localFile, fileName, mimeType, shareMode);
                finish();
                return;
            }
        }

        if (downloadUrl == null || downloadUrl.trim().isEmpty()) {
            Toast.makeText(this, "文件已不可用", Toast.LENGTH_SHORT).show();
            finish();
            return;
        }

        String lowerUrl = downloadUrl.trim().toLowerCase();
        if (!lowerUrl.startsWith("http://") && !lowerUrl.startsWith("https://")) {
            Toast.makeText(this, "文件地址无效", Toast.LENGTH_SHORT).show();
            finish();
            return;
        }

        Toast.makeText(this, "正在接收文件…", Toast.LENGTH_SHORT).show();
        final String safeName = GalleryAndFileHelper.sanitizeFileName(fileName, "file_" + System.currentTimeMillis());
        new Thread(() -> {
            try {
                File dir = new File(getCacheDir(), "pc_incoming");
                CacheFiles.prepare(dir);
                File dest = new File(dir, safeName);
                PcHttpHelper.downloadToFile(downloadUrl, dest);
                mainHandler.post(() -> {
                    dispatchFile(dest, fileName, mimeType, shareMode);
                    finish();
                });
            } catch (Exception e) {
                mainHandler.post(() -> {
                    Toast.makeText(this, "接收失败：" + (e.getMessage() != null ? e.getMessage() : "请确认电脑在线"), Toast.LENGTH_SHORT).show();
                    finish();
                });
            }
        }, "lazybox-pc-open").start();
    }

    private void dispatchFile(File file, String fileName, String mimeType, boolean shareMode) {
        try {
            if (shareMode) {
                GalleryAndFileHelper.shareFileToApps(this, file, fileName, mimeType);
            } else {
                GalleryAndFileHelper.openFileDirect(this, file, fileName, mimeType);
            }
        } catch (Exception e) {
            Toast.makeText(this, shareMode ? "调起转发失败" : "没有可打开该文件的应用", Toast.LENGTH_SHORT).show();
        }
    }
}
