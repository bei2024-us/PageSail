package com.readverse.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Process;
import android.os.StatFs;
import android.provider.OpenableColumns;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "PageSailShare")
public class PageSailSharePlugin extends Plugin {
    private static final int LIMIT = 25 * 1024 * 1024;
    static final int MAX_PROCESS_TEXT_CHARS = 4000;
    private static final int DEFAULT_READ_CHUNK_SIZE = 192 * 1024;
    private static final int MAX_READ_CHUNK_SIZE = 512 * 1024;
    private static final int COPY_BUFFER_SIZE = 64 * 1024;
    private static final long MIN_FREE_SPACE_MARGIN_BYTES = 4L * 1024L * 1024L;
    private static final String TEMP_VIEW_DIR_NAME = "temp-view";
    private static final String READ_LATER_DIR_NAME = "read-later-inbox";
    private static final String META_FILE_NAME = "meta.json";
    private static final Pattern SAFE_ID_PATTERN = Pattern.compile("^[a-zA-Z0-9_-]{1,64}$");
    private static volatile boolean startupTempCleaned = false;

    private static final class Pending {
        final Uri uri;
        final String mime;
        volatile String name;
        volatile String providerMime;
        InputStream stream;
        int bytes;

        Pending(Uri uri, String mime) {
            this.uri = uri;
            this.mime = mime;
        }

        void close() {
            if (stream != null) {
                try { stream.close(); } catch (IOException ignored) {}
                stream = null;
            }
            bytes = 0;
        }
    }

    private final Map<String, Pending> shares = new HashMap<>();

    public static void cleanupTempViewRoot(Context context) {
        if (context == null) return;
        File tempRoot = new File(context.getCacheDir(), TEMP_VIEW_DIR_NAME);
        deleteRecursively(tempRoot);
    }

    public static void cleanupTempViewRootIfNeeded(Context context) {
        if (startupTempCleaned) return;
        synchronized (PageSailSharePlugin.class) {
            if (startupTempCleaned) return;
            cleanupTempViewRoot(context);
            startupTempCleaned = true;
        }
    }

    private static void deleteRecursively(File target) {
        if (target == null || !target.exists()) return;
        File[] children = target.listFiles();
        if (children != null) {
            for (File child : children) {
                deleteRecursively(child);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private static boolean isSafeId(String id) {
        return id != null && SAFE_ID_PATTERN.matcher(id).matches();
    }

    private static String sanitizeFileName(String rawName, String fallback) {
        String base = rawName == null ? "" : rawName.trim();
        int slash = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
        if (slash >= 0) {
            base = base.substring(slash + 1);
        }
        base = base.replaceAll("[\\u0000-\\u001f\\u007f\\u202a-\\u202e\\u2066-\\u2069:*?\"<>|]", "")
                .trim()
                .replaceAll("^\\.+", "");
        if (base.isEmpty()) {
            return fallback;
        }
        if (base.length() > 120) {
            int dot = base.lastIndexOf('.');
            if (dot > 0 && base.length() - dot <= 16) {
                String ext = base.substring(dot);
                base = base.substring(0, Math.max(1, 120 - ext.length())) + ext;
            } else {
                base = base.substring(0, 120);
            }
        }
        return base;
    }

    private static boolean isInsideDir(File rootDir, File candidate) throws IOException {
        String rootPath = rootDir.getCanonicalPath();
        String candidatePath = candidate.getCanonicalPath();
        return candidatePath.equals(rootPath) || candidatePath.startsWith(rootPath + File.separator);
    }

    private static File getTempViewRoot(Context context) {
        return new File(context.getCacheDir(), TEMP_VIEW_DIR_NAME);
    }

    private static File getReadLaterRoot(Context context) {
        return new File(context.getFilesDir(), READ_LATER_DIR_NAME);
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static boolean isInsufficientSpaceError(Throwable error) {
        Throwable cursor = error;
        while (cursor != null) {
            String message = cursor.getMessage();
            if (message != null) {
                String lower = message.toLowerCase(Locale.US);
                if (lower.contains("enospc") || lower.contains("no space left") || lower.contains("insufficient")) {
                    return true;
                }
            }
            cursor = cursor.getCause();
        }
        return false;
    }

    private static void ensureEnoughDiskSpace(File targetDir, long expectedBytes) throws IOException {
        File probe = targetDir;
        while (probe != null && !probe.exists()) {
            probe = probe.getParentFile();
        }
        if (probe == null) return;
        try {
            StatFs statFs = new StatFs(probe.getAbsolutePath());
            long available = statFs.getAvailableBytes();
            long required = Math.max(0L, expectedBytes) + MIN_FREE_SPACE_MARGIN_BYTES;
            if (available < required) {
                throw new IOException("ENOSPC: available=" + available + " required=" + required);
            }
        } catch (IllegalArgumentException ignored) {
            // StatFs may throw if path is temporarily unavailable; write path handles ENOSPC directly.
        }
    }

    private static String readUtf8File(File file) throws IOException {
        try (FileInputStream fis = new FileInputStream(file);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = fis.read(buf)) > 0) {
                bos.write(buf, 0, n);
            }
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static void writeUtf8FileAtomic(File target, String content) throws IOException {
        File part = new File(target.getParentFile(), target.getName() + ".part");
        try (FileOutputStream fos = new FileOutputStream(part)) {
            fos.write(content.getBytes(StandardCharsets.UTF_8));
            fos.getFD().sync();
        }
        if (target.exists() && !target.delete()) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            throw new IOException("Failed to replace meta file");
        }
        if (!part.renameTo(target)) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            throw new IOException("Failed to finalize meta file");
        }
    }

    private static JSObject metaToHandle(JSONObject meta, File dataFile, boolean includeSessionId) {
        JSObject handle = new JSObject();
        String id = meta.optString("id", "");
        if (includeSessionId) {
            handle.put("sessionId", id);
        } else {
            handle.put("id", id);
        }
        handle.put("filePath", dataFile.getAbsolutePath());
        handle.put("fileName", meta.optString("fileName", dataFile.getName()));
        handle.put("mime", meta.optString("mime", "application/octet-stream"));
        handle.put("byteSize", meta.optLong("byteSize", dataFile.length()));
        handle.put("contentHash", meta.optString("contentHash", ""));
        handle.put("createdAt", meta.optString("createdAt", ""));
        return handle;
    }

    private static String streamCopyToEntryDir(
        InputStream input,
        File rootDir,
        String id,
        String fileName,
        String mime,
        long expectedBytes
    ) throws IOException, JSONException, StorageError {
        if (!rootDir.exists() && !rootDir.mkdirs()) {
            throw new StorageError("io_error");
        }
        File entryDir = new File(rootDir, id);
        if (!isInsideDir(rootDir, entryDir)) {
            throw new StorageError("invalid_id");
        }
        boolean createdDir = !entryDir.exists();
        if (createdDir && !entryDir.mkdirs()) {
            throw new StorageError("io_error");
        }

        String safeFileName = sanitizeFileName(fileName, "document");
        File finalFile = new File(entryDir, safeFileName);
        File partFile = new File(entryDir, safeFileName + ".part");
        if (!isInsideDir(entryDir, finalFile) || !isInsideDir(entryDir, partFile)) {
            if (createdDir) deleteRecursively(entryDir);
            throw new StorageError("invalid_name");
        }

        try {
            ensureEnoughDiskSpace(entryDir, expectedBytes);
            MessageDigest digest;
            try {
                digest = MessageDigest.getInstance("SHA-256");
            } catch (NoSuchAlgorithmException e) {
                throw new IOException("SHA-256 unavailable", e);
            }

            long totalBytes = 0L;
            byte[] buffer = new byte[COPY_BUFFER_SIZE];
            try (FileOutputStream fos = new FileOutputStream(partFile)) {
                int read;
                while ((read = input.read(buffer)) != -1) {
                    if (read == 0) continue;
                    totalBytes += read;
                    if (totalBytes > LIMIT) {
                        throw new StorageError("oversize");
                    }
                    fos.write(buffer, 0, read);
                    digest.update(buffer, 0, read);
                }
                fos.getFD().sync();
            }

            if (expectedBytes > 0L && totalBytes != expectedBytes) {
                throw new StorageError("corrupted");
            }
            if (totalBytes <= 0L) {
                throw new StorageError("empty");
            }
            if (partFile.length() != totalBytes) {
                throw new StorageError("io_error");
            }
            if (finalFile.exists() && !finalFile.delete()) {
                throw new StorageError("io_error");
            }
            if (!partFile.renameTo(finalFile)) {
                throw new StorageError("io_error");
            }

            String contentHash = "sha256:" + toHex(digest.digest());
            String createdAt = Instant.now().toString();
            JSONObject meta = new JSONObject();
            meta.put("id", id);
            meta.put("fileName", safeFileName);
            meta.put("storedFileName", safeFileName);
            meta.put("mime", (mime == null || mime.trim().isEmpty()) ? "application/octet-stream" : mime.trim());
            meta.put("byteSize", totalBytes);
            meta.put("contentHash", contentHash);
            meta.put("createdAt", createdAt);
            writeUtf8FileAtomic(new File(entryDir, META_FILE_NAME), meta.toString());
            return meta.toString();
        } catch (StorageError se) {
            //noinspection ResultOfMethodCallIgnored
            partFile.delete();
            if (createdDir) deleteRecursively(entryDir);
            throw se;
        } catch (IOException ioe) {
            //noinspection ResultOfMethodCallIgnored
            partFile.delete();
            if (createdDir) deleteRecursively(entryDir);
            if (isInsufficientSpaceError(ioe)) {
                throw new StorageError("insufficient_space");
            }
            throw new StorageError("io_error");
        } catch (JSONException je) {
            //noinspection ResultOfMethodCallIgnored
            partFile.delete();
            if (createdDir) deleteRecursively(entryDir);
            throw je;
        }
    }

    private static final class StorageError extends Exception {
        final String code;

        StorageError(String code) {
            super(code);
            this.code = code;
        }
    }

    @Override
    public void load() {
        super.load();
        cleanupTempViewRootIfNeeded(getContext().getApplicationContext());
        Activity activity = getActivity();
        if (activity != null) {
            consumeIntent(activity.getIntent());
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        consumeIntent(intent);
    }

    static String normalizeProcessText(CharSequence raw) {
        if (raw == null) return null;
        String trimmed = raw.toString().trim();
        if (trimmed.isEmpty()) return null;
        if (trimmed.length() > MAX_PROCESS_TEXT_CHARS) {
            int end = MAX_PROCESS_TEXT_CHARS;
            if (Character.isHighSurrogate(trimmed.charAt(end - 1))) {
                end -= 1;
            }
            trimmed = trimmed.substring(0, end).trim();
            if (trimmed.isEmpty()) return null;
        }
        return trimmed;
    }

    private void consumeIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_PROCESS_TEXT.equals(action)) {
            String selected = normalizeProcessText(intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT));
            if (selected != null) {
                JSObject data = new JSObject();
                data.put("entryType", "process_text");
                data.put("text", selected);
                data.put("readonly", intent.getBooleanExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true));
                notifyListeners("share", data, true);
            }
            intent.setAction(null);
            intent.removeExtra(Intent.EXTRA_PROCESS_TEXT);
            intent.removeExtra(Intent.EXTRA_PROCESS_TEXT_READONLY);
            return;
        }
        boolean view = Intent.ACTION_VIEW.equals(action);
        if (!view && !Intent.ACTION_SEND.equals(action)) return;

        String entryType = view ? "view" : "send";
        JSObject data = new JSObject();
        data.put("entryType", entryType);
        String mime = intent.getType();
        if (!view && ("text/plain".equals(mime) || "text/html".equals(mime))
                && !intent.hasExtra(Intent.EXTRA_STREAM) && intent.hasExtra(Intent.EXTRA_TEXT)) {
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (text == null || text.length() == 0) {
                intent.setAction(null);
                return;
            }
            data.put("text", text.toString());
            String title = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            if (title != null) data.put("title", title);
        } else {
            Object extra = view ? intent.getData() : intent.getParcelableExtra(Intent.EXTRA_STREAM);
            Uri uri = extra instanceof Uri ? (Uri) extra : null;
            if (!view && uri == null && intent.getClipData() != null && intent.getClipData().getItemCount() > 0) {
                uri = intent.getClipData().getItemAt(0).getUri();
            }
            if (uri == null || !"content".equals(uri.getScheme()) || uri.getAuthority() == null
                    || uri.getAuthority().contains(getContext().getPackageName() + ".fileprovider")
                    || getContext().checkUriPermission(uri, Process.myPid(), Process.myUid(),
                        Intent.FLAG_GRANT_READ_URI_PERMISSION) != PackageManager.PERMISSION_GRANTED) {
                data.put("error", "permission");
            } else {
                synchronized (shares) {
                    if (shares.size() >= 8) {
                        data.put("error", "full");
                    } else {
                        String token = UUID.randomUUID().toString();
                        Pending pending = new Pending(uri, mime);
                        shares.put(token, pending);
                        data.put("token", token);
                        data.put("mime", mime);
                        intent.setAction(null);
                        execute(() -> describeFile(pending, data));
                        return;
                    }
                }
            }
        }
        notifyListeners("share", data, true);
        intent.setAction(null);
    }

    private void describeFile(Pending pending, JSObject data) {
        // Metadata only. A provider may omit either column or disallow queries.
        try (Cursor cursor = getContext().getContentResolver().query(pending.uri,
                new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) {
                    String name = cursor.getString(index);
                    pending.name = name;
                    data.put("name", name);
                }
            }
        } catch (RuntimeException ignored) {}
        try {
            String providerMime = getContext().getContentResolver().getType(pending.uri);
            pending.providerMime = providerMime;
            data.put("providerMime", providerMime);
        } catch (RuntimeException ignored) {}
        notifyListeners("share", data, true);
    }

    private long queryDeclaredSize(Uri uri) {
        try (Cursor cursor = getContext().getContentResolver().query(uri,
                new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (index >= 0 && !cursor.isNull(index)) {
                    long value = cursor.getLong(index);
                    if (value > 0L) return value;
                }
            }
        } catch (RuntimeException ignored) {}
        return 0L;
    }

    private String resolveFileName(Pending pending, String requestedName) {
        if (requestedName != null && !requestedName.trim().isEmpty()) {
            return requestedName.trim();
        }
        if (pending.name != null && !pending.name.trim().isEmpty()) {
            return pending.name.trim();
        }
        return "document";
    }

    private String resolveMime(Pending pending, String requestedMime) {
        if (requestedMime != null && !requestedMime.trim().isEmpty()) {
            return requestedMime.trim();
        }
        if (pending.providerMime != null && !pending.providerMime.trim().isEmpty()) {
            return pending.providerMime.trim();
        }
        if (pending.mime != null && !pending.mime.trim().isEmpty()) {
            return pending.mime.trim();
        }
        return "application/octet-stream";
    }

    private JSONObject readEntryMeta(File entryDir) throws IOException, JSONException, StorageError {
        File metaFile = new File(entryDir, META_FILE_NAME);
        if (!metaFile.exists() || !metaFile.isFile()) {
            throw new StorageError("not_found");
        }
        JSONObject meta = new JSONObject(readUtf8File(metaFile));
        String storedFileName = meta.optString("storedFileName", meta.optString("fileName", ""));
        if (storedFileName.isEmpty()) {
            throw new StorageError("corrupted");
        }
        File dataFile = new File(entryDir, storedFileName);
        if (!isInsideDir(entryDir, dataFile) || !dataFile.exists() || !dataFile.isFile()) {
            throw new StorageError("corrupted");
        }
        long expectedSize = meta.optLong("byteSize", -1L);
        if (expectedSize <= 0L || dataFile.length() != expectedSize) {
            throw new StorageError("corrupted");
        }
        return meta;
    }

    @PluginMethod
    public void copyToTempView(PluginCall call) {
        String token = call.getString("token");
        Pending pending;
        synchronized (shares) {
            pending = token == null ? null : shares.get(token);
        }
        if (pending == null) {
            call.reject("expired");
            return;
        }
        String requestedSessionId = call.getString("sessionId");
        String sessionId = (requestedSessionId == null || requestedSessionId.trim().isEmpty())
            ? UUID.randomUUID().toString()
            : requestedSessionId.trim();
        if (!isSafeId(sessionId)) {
            call.reject("invalid_id");
            return;
        }
        String fileName = resolveFileName(pending, call.getString("fileName"));
        String mime = resolveMime(pending, call.getString("mime"));

        execute(() -> {
            try {
                long declaredSize = queryDeclaredSize(pending.uri);
                if (declaredSize > LIMIT) {
                    call.reject("oversize");
                    return;
                }
                InputStream stream = getContext().getContentResolver().openInputStream(pending.uri);
                if (stream == null) {
                    call.reject("unreadable");
                    return;
                }
                try (InputStream in = stream) {
                    File rootDir = getTempViewRoot(getContext());
                    String metaJson = streamCopyToEntryDir(in, rootDir, sessionId, fileName, mime, declaredSize);
                    JSONObject meta = new JSONObject(metaJson);
                    File dataFile = new File(new File(rootDir, sessionId), meta.getString("storedFileName"));
                    call.resolve(metaToHandle(meta, dataFile, true));
                }
            } catch (StorageError se) {
                call.reject(se.code);
            } catch (IOException | RuntimeException e) {
                call.reject(isInsufficientSpaceError(e) ? "insufficient_space" : "unreadable");
            } catch (JSONException e) {
                call.reject("io_error");
            }
        });
    }

    @PluginMethod
    public void clearTempView(PluginCall call) {
        String sessionId = call.getString("sessionId");
        execute(() -> {
            File rootDir = getTempViewRoot(getContext());
            if (sessionId == null || sessionId.trim().isEmpty()) {
                deleteRecursively(rootDir);
            } else {
                String trimmed = sessionId.trim();
                if (!isSafeId(trimmed)) {
                    call.reject("invalid_id");
                    return;
                }
                try {
                    File target = new File(rootDir, trimmed);
                    if (isInsideDir(rootDir, target)) {
                        deleteRecursively(target);
                    }
                } catch (IOException e) {
                    call.reject("io_error");
                    return;
                }
            }
            JSObject result = new JSObject();
            result.put("cleared", true);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void copyToReadLater(PluginCall call) {
        String token = call.getString("token");
        String tempSessionId = call.getString("tempSessionId");
        String requestedName = call.getString("fileName");
        String requestedMime = call.getString("mime");
        String newId = UUID.randomUUID().toString();

        if ((token == null || token.trim().isEmpty()) && (tempSessionId == null || tempSessionId.trim().isEmpty())) {
            call.reject("expired");
            return;
        }

        execute(() -> {
            File inboxRoot = getReadLaterRoot(getContext());
            try {
                if (tempSessionId != null && !tempSessionId.trim().isEmpty()) {
                    String safeTempId = tempSessionId.trim();
                    if (!isSafeId(safeTempId)) {
                        call.reject("invalid_id");
                        return;
                    }
                    File tempRoot = getTempViewRoot(getContext());
                    File tempEntryDir = new File(tempRoot, safeTempId);
                    if (!isInsideDir(tempRoot, tempEntryDir) || !tempEntryDir.exists()) {
                        call.reject("not_found");
                        return;
                    }
                    JSONObject tempMeta = readEntryMeta(tempEntryDir);
                    File sourceFile = new File(tempEntryDir, tempMeta.getString("storedFileName"));
                    String fileName = (requestedName != null && !requestedName.trim().isEmpty())
                        ? requestedName.trim()
                        : tempMeta.optString("fileName", sourceFile.getName());
                    String mime = (requestedMime != null && !requestedMime.trim().isEmpty())
                        ? requestedMime.trim()
                        : tempMeta.optString("mime", "application/octet-stream");
                    try (InputStream in = new FileInputStream(sourceFile)) {
                        String metaJson = streamCopyToEntryDir(
                            in,
                            inboxRoot,
                            newId,
                            fileName,
                            mime,
                            sourceFile.length()
                        );
                        JSONObject meta = new JSONObject(metaJson);
                        File dataFile = new File(new File(inboxRoot, newId), meta.getString("storedFileName"));
                        call.resolve(metaToHandle(meta, dataFile, false));
                        return;
                    }
                }

                Pending pending;
                synchronized (shares) {
                    pending = shares.get(token.trim());
                }
                if (pending == null) {
                    call.reject("expired");
                    return;
                }
                long declaredSize = queryDeclaredSize(pending.uri);
                if (declaredSize > LIMIT) {
                    call.reject("oversize");
                    return;
                }
                InputStream stream = getContext().getContentResolver().openInputStream(pending.uri);
                if (stream == null) {
                    call.reject("unreadable");
                    return;
                }
                try (InputStream in = stream) {
                    String metaJson = streamCopyToEntryDir(
                        in,
                        inboxRoot,
                        newId,
                        resolveFileName(pending, requestedName),
                        resolveMime(pending, requestedMime),
                        declaredSize
                    );
                    JSONObject meta = new JSONObject(metaJson);
                    File dataFile = new File(new File(inboxRoot, newId), meta.getString("storedFileName"));
                    call.resolve(metaToHandle(meta, dataFile, false));
                }
            } catch (StorageError se) {
                call.reject(se.code);
            } catch (IOException | RuntimeException e) {
                call.reject(isInsufficientSpaceError(e) ? "insufficient_space" : "unreadable");
            } catch (JSONException e) {
                call.reject("corrupted");
            }
        });
    }

    @PluginMethod
    public void listReadLater(PluginCall call) {
        execute(() -> {
            File inboxRoot = getReadLaterRoot(getContext());
            List<JSONObject> validItems = new ArrayList<>();
            Map<String, File> fileMap = new HashMap<>();
            long totalBytes = 0L;

            File[] dirs = inboxRoot.listFiles();
            if (dirs != null) {
                for (File dir : dirs) {
                    if (!dir.isDirectory() || !isSafeId(dir.getName())) continue;
                    try {
                        JSONObject meta = readEntryMeta(dir);
                        File dataFile = new File(dir, meta.getString("storedFileName"));
                        validItems.add(meta);
                        fileMap.put(meta.getString("id"), dataFile);
                        totalBytes += dataFile.length();
                    } catch (IOException | JSONException | StorageError ignored) {
                        // Skip corrupted or incomplete entries rather than exposing broken handles.
                    }
                }
            }

            validItems.sort((a, b) -> b.optString("createdAt", "").compareTo(a.optString("createdAt", "")));
            JSArray items = new JSArray();
            for (JSONObject meta : validItems) {
                String id = meta.optString("id", "");
                File dataFile = fileMap.get(id);
                if (dataFile != null) {
                    items.put(metaToHandle(meta, dataFile, false));
                }
            }

            JSObject result = new JSObject();
            result.put("items", items);
            result.put("totalBytes", totalBytes);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void openReadLater(PluginCall call) {
        String id = call.getString("id");
        if (!isSafeId(id)) {
            call.reject("invalid_id");
            return;
        }
        execute(() -> {
            File inboxRoot = getReadLaterRoot(getContext());
            File entryDir = new File(inboxRoot, id.trim());
            try {
                if (!isInsideDir(inboxRoot, entryDir) || !entryDir.exists()) {
                    call.reject("not_found");
                    return;
                }
                JSONObject meta = readEntryMeta(entryDir);
                File dataFile = new File(entryDir, meta.getString("storedFileName"));
                call.resolve(metaToHandle(meta, dataFile, false));
            } catch (StorageError se) {
                call.reject(se.code);
            } catch (IOException | JSONException e) {
                call.reject("corrupted");
            }
        });
    }

    @PluginMethod
    public void deleteReadLater(PluginCall call) {
        String id = call.getString("id");
        if (!isSafeId(id)) {
            call.reject("invalid_id");
            return;
        }
        execute(() -> {
            File inboxRoot = getReadLaterRoot(getContext());
            File entryDir = new File(inboxRoot, id.trim());
            try {
                if (!isInsideDir(inboxRoot, entryDir)) {
                    call.reject("invalid_id");
                    return;
                }
                deleteRecursively(entryDir);
                JSObject result = new JSObject();
                result.put("deleted", true);
                call.resolve(result);
            } catch (IOException e) {
                call.reject("io_error");
            }
        });
    }

    @PluginMethod
    public void readStoredChunk(PluginCall call) {
        String storage = call.getString("storage");
        String id = call.getString("id");
        // JSON integers within 32 bits arrive as Integer, which getLong ignores.
        Object rawOffset = call.getData().opt("offset");
        Integer rawLength = call.getInt("length");

        if (!"temp_view".equals(storage) && !"read_later".equals(storage)) {
            call.reject("invalid_storage");
            return;
        }
        if (!isSafeId(id)) {
            call.reject("invalid_id");
            return;
        }
        long offset = rawOffset instanceof Number ? Math.max(0L, ((Number) rawOffset).longValue()) : 0L;
        int length = rawLength == null
            ? DEFAULT_READ_CHUNK_SIZE
            : Math.min(MAX_READ_CHUNK_SIZE, Math.max(1, rawLength));

        execute(() -> {
            File rootDir = "temp_view".equals(storage)
                ? getTempViewRoot(getContext())
                : getReadLaterRoot(getContext());
            File entryDir = new File(rootDir, id.trim());
            try {
                if (!isInsideDir(rootDir, entryDir) || !entryDir.exists()) {
                    call.reject("not_found");
                    return;
                }
                JSONObject meta = readEntryMeta(entryDir);
                File dataFile = new File(entryDir, meta.getString("storedFileName"));
                long fileSize = dataFile.length();
                if (offset >= fileSize) {
                    JSObject result = new JSObject();
                    result.put("done", true);
                    result.put("nextOffset", fileSize);
                    result.put("byteSize", fileSize);
                    call.resolve(result);
                    return;
                }

                int toRead = (int) Math.min(length, fileSize - offset);
                byte[] buffer = new byte[toRead];
                try (RandomAccessFile raf = new RandomAccessFile(dataFile, "r")) {
                    raf.seek(offset);
                    int actual = raf.read(buffer, 0, toRead);
                    JSObject result = new JSObject();
                    if (actual <= 0) {
                        result.put("done", true);
                        result.put("nextOffset", fileSize);
                    } else {
                        long nextOffset = offset + actual;
                        result.put("chunk", Base64.encodeToString(buffer, 0, actual, Base64.NO_WRAP));
                        result.put("nextOffset", nextOffset);
                        result.put("done", nextOffset >= fileSize);
                    }
                    result.put("byteSize", fileSize);
                    call.resolve(result);
                }
            } catch (StorageError se) {
                call.reject(se.code);
            } catch (IOException | JSONException e) {
                call.reject("corrupted");
            }
        });
    }

    @PluginMethod
    public void pasteText(PluginCall call) {
        try {
            ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
            ClipData clip = clipboard == null ? null : clipboard.getPrimaryClip();
            CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).getText();
            JSObject result = new JSObject();
            result.put("text", text == null ? "" : text.toString());
            call.resolve(result);
        } catch (RuntimeException e) {
            call.reject("clipboard unavailable");
        }
    }

    // Only the opaque token is accepted from the WebView. Read after confirmation.
    @PluginMethod
    public void readChunk(PluginCall call) {
        Pending file;
        synchronized (shares) { file = shares.get(call.getString("token")); }
        if (file == null) { call.reject("expired"); return; }
        synchronized (file) {
            try {
                if (file.stream == null) file.stream = getContext().getContentResolver().openInputStream(file.uri);
                if (file.stream == null) throw new IOException();
                byte[] buffer = new byte[DEFAULT_READ_CHUNK_SIZE];
                int n = file.stream.read(buffer);
                if (n > LIMIT - file.bytes) {
                    file.close();
                    call.reject("oversize");
                    return;
                }
                JSObject result = new JSObject();
                if (n <= 0) file.close();
                else {
                    file.bytes += n;
                    result.put("chunk", Base64.encodeToString(buffer, 0, n, Base64.NO_WRAP));
                }
                result.put("done", n <= 0);
                call.resolve(result);
            } catch (IOException | RuntimeException e) {
                file.close();
                call.reject("unreadable");
            }
        }
    }

    @PluginMethod
    public void release(PluginCall call) {
        Pending file;
        synchronized (shares) { file = shares.remove(call.getString("token")); }
        if (file != null) synchronized (file) { file.close(); }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (shares) {
            for (Pending file : shares.values()) file.close();
            shares.clear();
        }
    }
}
