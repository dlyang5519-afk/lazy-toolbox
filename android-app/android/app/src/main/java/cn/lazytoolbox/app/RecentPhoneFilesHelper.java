package cn.lazytoolbox.app;

import android.Manifest;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import androidx.core.content.ContextCompat;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

public final class RecentPhoneFilesHelper {
    private RecentPhoneFilesHelper() {}

    static boolean hasImagePermission(Context ctx) {
        String permission = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? Manifest.permission.READ_MEDIA_IMAGES : Manifest.permission.READ_EXTERNAL_STORAGE;
        return ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED;
    }

    public static boolean hasStoragePermission(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_MEDIA_IMAGES)
                == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_MEDIA_VIDEO)
                == PackageManager.PERMISSION_GRANTED;
        }
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_EXTERNAL_STORAGE)
            == PackageManager.PERMISSION_GRANTED;
    }

    public static JSONArray listRecentFiles(Context ctx, int maxCount, String kindFilter) {
        int limit = Math.max(10, Math.min(80, maxCount));
        String filter = kindFilter == null ? "all" : kindFilter.trim().toLowerCase();
        List<JSONObject> items = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        ContentResolver cr = ctx.getContentResolver();

        if ("all".equals(filter) || "image".equals(filter)) {
            queryCollection(cr, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image", limit, items, seen);
        }
        if ("all".equals(filter) || "video".equals(filter)) {
            queryCollection(cr, MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "video", 20, items, seen);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            if ("all".equals(filter) || "doc".equals(filter) || "apk".equals(filter) || "file".equals(filter)) {
                queryCollection(cr, MediaStore.Downloads.EXTERNAL_CONTENT_URI, "auto", limit, items, seen);
            }
        }
        if (items.size() < 15 && ("all".equals(filter) || "doc".equals(filter) || "apk".equals(filter))) {
            queryCollection(cr, MediaStore.Files.getContentUri("external"), "auto", 40, items, seen);
        }

        Collections.sort(items, (a, b) -> Long.compare(b.optLong("modifiedAt", 0L), a.optLong("modifiedAt", 0L)));

        JSONArray out = new JSONArray();
        for (JSONObject obj : items) {
            if (!"all".equals(filter) && !filter.equals(obj.optString("kind"))) {
                continue;
            }
            out.put(obj);
            if (out.length() >= limit) break;
        }
        return out;
    }

    private static void queryCollection(
        ContentResolver cr,
        Uri collection,
        String forcedKind,
        int limit,
        List<JSONObject> out,
        Set<String> seen
    ) {
        String[] projection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            ? new String[]{
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.MIME_TYPE,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_MODIFIED,
                MediaStore.MediaColumns.RELATIVE_PATH
            }
            : new String[]{
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.MIME_TYPE,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_MODIFIED
            };

        String selection = MediaStore.MediaColumns.SIZE + " > 0";
        String sortOrder = MediaStore.MediaColumns.DATE_MODIFIED + " DESC";

        try (Cursor c = cr.query(collection, projection, selection, null, sortOrder)) {
            if (c == null) return;
            int idIdx = c.getColumnIndex(MediaStore.MediaColumns._ID);
            int nameIdx = c.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME);
            int mimeIdx = c.getColumnIndex(MediaStore.MediaColumns.MIME_TYPE);
            int sizeIdx = c.getColumnIndex(MediaStore.MediaColumns.SIZE);
            int modIdx = c.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED);
            int relIdx = c.getColumnIndex(MediaStore.MediaColumns.RELATIVE_PATH);

            int scanned = 0;
            while (c.moveToNext() && scanned < limit * 2) {
                scanned++;
                long id = idIdx >= 0 ? c.getLong(idIdx) : -1;
                String name = nameIdx >= 0 ? c.getString(nameIdx) : "";
                String mime = mimeIdx >= 0 ? c.getString(mimeIdx) : "";
                long size = sizeIdx >= 0 ? c.getLong(sizeIdx) : 0L;
                long modSec = modIdx >= 0 ? c.getLong(modIdx) : 0L;
                String relPath = relIdx >= 0 ? c.getString(relIdx) : "";

                if (id < 0 || name == null || name.isEmpty() || name.startsWith(".")) continue;
                if (size <= 0) continue;

                String kind = "auto".equals(forcedKind) ? classifyKind(name, mime) : forcedKind;
                String dedupeKey = name + "|" + size + "|" + modSec;
                if (seen.contains(dedupeKey)) continue;
                seen.add(dedupeKey);

                Uri itemUri = ContentUris.withAppendedId(collection, id);
                String bucket = formatBucket(relPath);

                try {
                    JSONObject obj = new JSONObject();
                    obj.put("uri", itemUri.toString());
                    obj.put("name", name);
                    obj.put("mimeType", GalleryAndFileHelper.guessMimeType(name, mime));
                    obj.put("size", size);
                    obj.put("modifiedAt", modSec * 1000L);
                    obj.put("bucket", bucket);
                    obj.put("kind", kind);
                    out.add(obj);
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        }
    }

    private static String classifyKind(String name, String mime) {
        String lower = name.toLowerCase();
        String m = mime == null ? "" : mime.toLowerCase();
        if (m.startsWith("image/") || lower.matches(".*\\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$")) return "image";
        if (m.startsWith("video/") || lower.matches(".*\\.(mp4|mov|mkv|webm|avi|m4v)$")) return "video";
        if (lower.endsWith(".apk") || m.contains("android.package-archive")) return "apk";
        if (lower.matches(".*\\.(pdf|docx?|xlsx?|pptx?|txt|md|csv|json)$") || m.startsWith("text/") || m.contains("pdf") || m.contains("word")) return "doc";
        return "file";
    }

    private static String formatBucket(String relPath) {
        if (relPath == null || relPath.trim().isEmpty()) return "手机文件";
        String clean = relPath.replace('\\', '/').replaceAll("/+$", "");
        if (clean.isEmpty()) return "手机文件";
        int slash = clean.lastIndexOf('/');
        String leaf = slash >= 0 ? clean.substring(slash + 1) : clean;
        if ("WeiXin".equalsIgnoreCase(leaf) || "WeChat".equalsIgnoreCase(leaf)) return "微信";
        if ("QQfile_recv".equalsIgnoreCase(leaf)) return "QQ";
        if ("Screenshots".equalsIgnoreCase(leaf)) return "截图";
        if ("Camera".equalsIgnoreCase(leaf)) return "相机";
        if ("Download".equalsIgnoreCase(leaf) || "Downloads".equalsIgnoreCase(leaf)) return "下载";
        return leaf;
    }

    public static String uploadContentUriToPc(
        Context ctx,
        String origin,
        String uriStr,
        String name,
        String mimeType
    ) throws Exception {
        Uri uri = Uri.parse(uriStr);
        ContentResolver cr = ctx.getContentResolver();
        String finalName = (name == null || name.trim().isEmpty())
            ? GalleryAndFileHelper.queryDisplayName(cr, uri)
            : name;
        String finalMime = GalleryAndFileHelper.guessMimeType(finalName, mimeType != null ? mimeType : cr.getType(uri));
        try (InputStream in = cr.openInputStream(uri)) {
            if (in == null) throw new IllegalStateException("无法读取该文件");
            return PcHttpHelper.uploadStream(origin, in, finalName, finalMime, "android-recent");
        }
    }

    public static void openContentUri(Context ctx, String uriStr, String mimeType) {
        Uri uri = Uri.parse(uriStr);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, (mimeType == null || mimeType.isEmpty()) ? "*/*" : mimeType);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        Intent chooser = Intent.createChooser(intent, "打开方式");
        chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(chooser);
    }

    public static void shareContentUri(Context ctx, String uriStr, String mimeType) {
        Uri uri = Uri.parse(uriStr);
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType((mimeType == null || mimeType.isEmpty()) ? "*/*" : mimeType);
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.setClipData(ClipData.newRawUri("file", uri));
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Intent chooser = Intent.createChooser(send, "转发到");
        chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(chooser);
    }
}
