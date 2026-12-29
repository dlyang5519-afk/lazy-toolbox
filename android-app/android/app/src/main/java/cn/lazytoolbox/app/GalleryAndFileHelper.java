package cn.lazytoolbox.app;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

public final class GalleryAndFileHelper {
    private GalleryAndFileHelper() {}

    public static String getAuthority(Context ctx) {
        return ctx.getPackageName() + ".fileprovider";
    }

    public static String sanitizeFileName(String name, String fallback) {
        String base = (name == null || name.trim().isEmpty()) ? fallback : name.trim();
        base = base.replaceAll("[<>:\"/\\\\|?*\\x00-\\x1F]", "_");
        if (base.isEmpty()) base = fallback;
        return base.length() > 100 ? base.substring(0, 100) : base;
    }

    public static String guessMimeType(String fileName, String providedMime) {
        if (providedMime != null && !providedMime.trim().isEmpty()
            && !providedMime.equals("application/octet-stream")) {
            return providedMime;
        }
        String ext = "";
        if (fileName != null) {
            int dot = fileName.lastIndexOf('.');
            if (dot >= 0 && dot < fileName.length() - 1) {
                ext = fileName.substring(dot + 1).toLowerCase();
            }
        }
        if ("apk".equals(ext)) return "application/vnd.android.package-archive";
        if (!ext.isEmpty()) {
            String mapped = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (mapped != null) return mapped;
        }
        return "application/octet-stream";
    }

    public static String queryDisplayName(ContentResolver cr, Uri uri) {
        try (Cursor c = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = c.getString(idx);
                    if (name != null && !name.trim().isEmpty()) return name;
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    public static String saveFileToGallery(Context ctx, File srcFile, String displayName, String mimeType) throws Exception {
        String safeName = sanitizeFileName(displayName, "lazybox_" + System.currentTimeMillis() + ".jpg");
        String safeMime = guessMimeType(safeName, mimeType);
        if (!safeMime.startsWith("image/") && !safeMime.startsWith("video/")) {
            safeMime = "image/jpeg";
        }
        boolean isVideo = safeMime.startsWith("video/");

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver cr = ctx.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
            values.put(
                MediaStore.MediaColumns.RELATIVE_PATH,
                (isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES) + "/懒人工具箱"
            );
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);

            Uri collection = isVideo
                ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
            Uri itemUri = cr.insert(collection, values);
            if (itemUri == null) throw new IllegalStateException("相册写入失败");

            try (InputStream in = new FileInputStream(srcFile);
                 OutputStream out = cr.openOutputStream(itemUri)) {
                if (out == null) throw new IllegalStateException("无法打开相册流");
                byte[] buf = new byte[16 * 1024];
                int len;
                while ((len = in.read(buf)) != -1) {
                    out.write(buf, 0, len);
                }
                out.flush();
            }

            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(itemUri, done, null, null);
            return itemUri.toString();
        } else {
            File baseDir = Environment.getExternalStoragePublicDirectory(
                isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES
            );
            File targetDir = new File(baseDir, "懒人工具箱");
            if (!targetDir.exists()) targetDir.mkdirs();
            File dst = new File(targetDir, safeName);
            try (InputStream in = new FileInputStream(srcFile);
                 OutputStream out = new FileOutputStream(dst)) {
                byte[] buf = new byte[16 * 1024];
                int len;
                while ((len = in.read(buf)) != -1) {
                    out.write(buf, 0, len);
                }
                out.flush();
            }
            MediaScannerConnection.scanFile(
                ctx,
                new String[]{dst.getAbsolutePath()},
                new String[]{safeMime},
                null
            );
            return Uri.fromFile(dst).toString();
        }
    }

    public static void writeImageFileToClipboard(Context ctx, File imageFile) {
        if (imageFile == null || !imageFile.exists()) return;
        Uri uri = FileProvider.getUriForFile(ctx, getAuthority(ctx), imageFile);
        ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null) {
            ClipData clip = ClipData.newUri(ctx.getContentResolver(), "懒人工具箱图片", uri);
            cm.setPrimaryClip(clip);
        }
    }

    public static void openFileDirect(Context ctx, File file, String fileName, String mimeType) {
        String safeMime = guessMimeType(fileName, mimeType);
        if ("application/vnd.android.package-archive".equalsIgnoreCase(safeMime)) {
            try {
                Uri uri = FileProvider.getUriForFile(ctx, getAuthority(ctx), file);
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, safeMime);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                return;
            } catch (Exception ignored) {
                // fallback to chooser
            }
        }
        openFileWithSystem(ctx, file, fileName, mimeType);
    }

    public static void openFileWithSystem(Context ctx, File file, String fileName, String mimeType) {
        String safeMime = guessMimeType(fileName, mimeType);
        Uri uri = FileProvider.getUriForFile(ctx, getAuthority(ctx), file);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, safeMime);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        Intent chooser = Intent.createChooser(intent, "打开方式");
        chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(chooser);
    }

    public static void shareFileToApps(Context ctx, File file, String fileName, String mimeType) {
        String safeMime = guessMimeType(fileName, mimeType);
        Uri uri = FileProvider.getUriForFile(ctx, getAuthority(ctx), file);
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType(safeMime);
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.setClipData(ClipData.newRawUri(fileName, uri));
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Intent chooser = Intent.createChooser(send, "转发到");
        chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(chooser);
    }
}
