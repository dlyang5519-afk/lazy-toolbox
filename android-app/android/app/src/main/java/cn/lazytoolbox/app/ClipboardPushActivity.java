package cn.lazytoolbox.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;
import java.io.InputStream;

public class ClipboardPushActivity extends Activity {
    private boolean handled = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (!hasFocus || handled) return;
        handled = true;

        ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        if (cm == null || !cm.hasPrimaryClip()) {
            toastAndFinish("剪贴板是空的");
            return;
        }
        ClipData clip = cm.getPrimaryClip();
        if (clip == null || clip.getItemCount() == 0) {
            toastAndFinish("剪贴板是空的");
            return;
        }

        ClipData.Item item = clip.getItemAt(0);
        final Uri uri = item.getUri();
        final CharSequence textCs = uri == null ? item.coerceToText(this) : item.getText();
        final String text = textCs == null ? "" : textCs.toString().trim();

        new Thread(() -> {
            String origin = LazyPrefs.getPcOrigin(this);
            if (origin.isEmpty()) {
                String discovered = ClipboardSyncService.discoverViaMdns(this, 3000);
                if (discovered != null) {
                    LazyPrefs.setPcOrigin(this, discovered);
                    origin = discovered;
                }
            }
            if (uri != null) {
                try {
                    ContentResolver cr = getContentResolver();
                    String mime = cr.getType(uri);
                    String name = GalleryAndFileHelper.queryDisplayName(cr, uri);
                    if (name == null) name = "phone_clip_" + System.currentTimeMillis() + ".png";
                    try (InputStream in = cr.openInputStream(uri)) {
                        if (in == null) throw new IllegalStateException("无法读取图片");
                        PcHttpHelper.uploadStream(origin, in, name, mime, "android-tile");
                        LazyPrefs.setLastSentSignature(this, "u:" + uri);
                    }
                    toastAndFinish("图片已发到电脑，直接 Ctrl+V");
                    return;
                } catch (Exception e) {
                    if (text.isEmpty()) {
                        toastAndFinish("电脑离线或读取失败");
                        return;
                    }
                }
            }

            if (text.isEmpty()) {
                toastAndFinish("没有可同步的文字或图片");
                return;
            }
            String opId = java.util.UUID.randomUUID().toString();
            try {
                PcHttpHelper.postTextClip(origin, text, "android-tile", false, opId);
                LazyPrefs.setLastSentSignature(this, LazyPrefs.textSignature(text));
                toastAndFinish("已发到电脑，直接 Ctrl+V");
            } catch (Exception e) {
                LazyPrefs.enqueuePendingShare(this, text, false, opId);
                toastAndFinish("电脑离线，已暂存待同步");
            }
        }).start();
    }

    private void toastAndFinish(String msg) {
        runOnUiThread(() -> {
            Toast.makeText(getApplicationContext(), msg, Toast.LENGTH_SHORT).show();
            finish();
        });
    }
}
