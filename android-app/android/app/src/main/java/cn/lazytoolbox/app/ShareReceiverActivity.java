package cn.lazytoolbox.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;
import java.io.InputStream;
import java.util.ArrayList;

public class ShareReceiverActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent intent = getIntent();
        if (intent == null) {
            finish();
            return;
        }

        final String action = intent.getAction();
        final String className = getComponentName() != null ? getComponentName().getClassName() : "";
        final boolean openOnPc = className.endsWith("OpenOnPcShareAlias");
        final String extraText = intent.getStringExtra(Intent.EXTRA_TEXT);
        final ArrayList<Uri> uris = new ArrayList<>();

        if (Intent.ACTION_SEND.equals(action)) {
            Uri single = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (single != null) uris.add(single);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) uris.addAll(list);
        }

        if (uris.isEmpty() && (extraText == null || extraText.trim().isEmpty())) {
            toastAndFinish("没有可发送的内容");
            return;
        }

        // Read & stream content:// URIs immediately while temporary read grant is active
        final ContentResolver cr = getContentResolver();
        new Thread(() -> {
            String origin = LazyPrefs.getPcOrigin(this);
            if (origin.isEmpty()) {
                String discovered = ClipboardSyncService.discoverViaMdns(this, 3000);
                if (discovered != null) {
                    LazyPrefs.setPcOrigin(this, discovered);
                    origin = discovered;
                }
            }

            if (!uris.isEmpty()) {
                int ok = 0;
                for (Uri uri : uris) {
                    try {
                        String mime = cr.getType(uri);
                        String name = GalleryAndFileHelper.queryDisplayName(cr, uri);
                        if (name == null) name = "share_" + System.currentTimeMillis();
                        try (InputStream in = cr.openInputStream(uri)) {
                            if (in == null) continue;
                            PcHttpHelper.uploadStream(origin, in, name, mime, "android-share");
                            ok++;
                        }
                    } catch (Exception ignored) {
                    }
                }
                if (ok > 0) {
                    toastAndFinish(ok == 1 ? "已发到电脑" : "已发 " + ok + " 个文件到电脑");
                } else {
                    toastAndFinish("发送失败，请确认电脑已开机并在同一 Wi-Fi");
                }
                return;
            }

            String text = extraText.trim();
            String opId = java.util.UUID.randomUUID().toString();
            try {
                PcHttpHelper.postTextClip(origin, text, "android-share", openOnPc, opId);
                LazyPrefs.setLastSentSignature(this, LazyPrefs.textSignature(text));
                toastAndFinish(openOnPc ? "已在电脑打开" : "已发到电脑，直接 Ctrl+V");
            } catch (Exception e) {
                LazyPrefs.enqueuePendingShare(this, text, openOnPc, opId);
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
