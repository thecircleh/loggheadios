package app.loggerhead.gamecamera;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.media.MediaMuxer;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.util.Log;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Crash-safe game recordings.
 *
 * A live recording is written as MPEG-TS, which stays playable up to the last frame written
 * even if the app is killed or the battery dies (an MP4 written by Android's muxer is
 * unreadable until it's finished). A ".inprogress" marker sits next to the file while it's
 * being recorded. When recording stops, finish() copies the frames into an MP4 (no
 * re-encoding) straight in the phone's gallery (Movies/Loggerhead), so there is nothing to save
 * afterwards. Sharing and highlight reels read it from there. If the app died
 * mid-match, recover() finds the leftover file the next time the camera page opens.
 */
final class Recordings {

    private static final String TAG = "LoggerheadRecordings";
    private static final String MARKER = ".inprogress";
    // Files being recorded or finished right now in this process: recover() leaves them alone.
    private static final java.util.Set<String> BUSY = java.util.Collections.synchronizedSet(new java.util.HashSet<>());

    private Recordings() {}

    /** Not the cache: Android may empty that when the phone runs low on space. */
    static File dir(Context context) {
        File base = context.getExternalFilesDir(null);
        File dir = new File(base != null ? base : context.getFilesDir(), "game-camera");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        return dir;
    }

    static File newLiveFile(Context context) {
        return new File(dir(context), "loggerhead-game-" + System.currentTimeMillis() + ".ts");
    }

    /** A finished video. saved: it's in the phone's gallery. */
    static final class Video {
        final String path;
        final String uri;
        final boolean saved;
        final long durationMs;

        Video(String path, String uri, boolean saved, long durationMs) {
            this.path = path;
            this.uri = uri;
            this.saved = saved;
            this.durationMs = durationMs;
        }

        static Video of(File file) {
            return new Video(file.getAbsolutePath(), Uri.fromFile(file).toString(), false, Recordings.durationMs(file));
        }
    }

    static void markInProgress(File video) throws IOException {
        BUSY.add(video.getAbsolutePath());
        //noinspection ResultOfMethodCallIgnored
        marker(video).createNewFile();
    }

    private static File marker(File video) {
        return new File(video.getAbsolutePath() + MARKER);
    }

    /**
     * Turns a finished TS recording into an MP4 in the gallery. If that fails, the MP4 stays in
     * the app's folder, or the TS itself if it couldn't be converted (most players still open it).
     * Null if there's no video.
     */
    static Video finish(Context context, File ts) {
        if (ts == null) return null;
        BUSY.add(ts.getAbsolutePath());
        try {
            if (ts.exists() && ts.length() > 0 && Build.VERSION.SDK_INT >= 29) {
                Video saved = finishInGallery(context, ts);
                if (saved != null) {
                    //noinspection ResultOfMethodCallIgnored
                    ts.delete();
                    //noinspection ResultOfMethodCallIgnored
                    marker(ts).delete();
                    return saved;
                }
            }
            File file = finishNow(ts);
            return file != null ? Video.of(file) : null;
        } finally {
            BUSY.remove(ts.getAbsolutePath());
        }
    }

    @androidx.annotation.RequiresApi(29)
    private static Video finishInGallery(Context context, File ts) {
        ContentResolver resolver = context.getContentResolver();
        Uri item = null;
        try {
            long at = startedAtFromName(ts.getName());
            String name = "Game " + new SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.US).format(new Date(at > 0 ? at : System.currentTimeMillis()));
            ContentValues values = new ContentValues();
            values.put(MediaStore.Video.Media.DISPLAY_NAME, name + ".mp4");
            values.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
            values.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/Loggerhead");
            values.put(MediaStore.Video.Media.IS_PENDING, 1);
            item = resolver.insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values);
            if (item == null) return null;
            try (ParcelFileDescriptor out = resolver.openFileDescriptor(item, "rw")) {
                if (out == null || !remux(ts, new MediaMuxer(out.getFileDescriptor(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4))) {
                    throw new IOException("couldn't write the video");
                }
            }
            values.clear();
            values.put(MediaStore.Video.Media.IS_PENDING, 0);
            resolver.update(item, values, null, null);
            String path = null;
            try (Cursor c = resolver.query(item, new String[] { MediaStore.Video.Media.DATA }, null, null, null)) {
                if (c != null && c.moveToFirst()) path = c.getString(0);
            }
            // The app can open its own gallery videos by path, except on Android 10.
            File file = path != null ? new File(path) : null;
            boolean readable = file != null && file.canRead();
            return new Video(readable ? path : item.toString(), readable ? Uri.fromFile(file).toString() : item.toString(),
                true, durationMs(context, item));
        } catch (Exception e) {
            Log.w(TAG, "Couldn't save to the gallery: " + e.getMessage());
            if (item != null) {
                try {
                    resolver.delete(item, null, null);
                } catch (Exception ignored) {}
            }
            return null;
        }
    }

    /**
     * Deletes a finished video this app made: a gallery entry in Movies/Loggerhead, or a file in
     * the app's own recordings folder. Anything else is refused.
     */
    static void delete(Context context, String path, String uri) throws IOException {
        if (uri != null && uri.startsWith("content://")) { // Android 10: known only by its gallery entry
            Uri item = Uri.parse(uri);
            if (!MediaStore.AUTHORITY.equals(item.getAuthority())) throw new IOException("not a game video");
            context.getContentResolver().delete(item, null, null);
            return;
        }
        if (path == null || path.isEmpty()) throw new IOException("missing video");
        File file = new File(path).getCanonicalFile();
        File parent = file.getParentFile();
        File gallery = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES), "Loggerhead");
        boolean inGallery = gallery.getCanonicalFile().equals(parent);
        if (!inGallery && !dir(context).getCanonicalFile().equals(parent)) throw new IOException("not a game video");
        if (!file.exists()) return;
        if (inGallery) {
            // Through the gallery, so its entry goes too.
            context.getContentResolver().delete(MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                MediaStore.Video.Media.DATA + "=?", new String[] { file.getAbsolutePath() });
        }
        if (file.exists() && !file.delete()) throw new IOException("the phone didn't allow it");
    }

    private static File finishNow(File ts) {
        if (!ts.exists() || ts.length() == 0) {
            //noinspection ResultOfMethodCallIgnored
            marker(ts).delete();
            return null;
        }
        File mp4 = new File(ts.getAbsolutePath().replaceAll("\\.ts$", "") + ".mp4");
        boolean ok = false;
        try {
            ok = remux(ts, new MediaMuxer(mp4.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4));
        } catch (IOException e) {
            Log.w(TAG, "Couldn't create " + mp4.getName() + ": " + e.getMessage());
        }
        if (ok) {
            //noinspection ResultOfMethodCallIgnored
            ts.delete();
        } else {
            //noinspection ResultOfMethodCallIgnored
            mp4.delete();
        }
        //noinspection ResultOfMethodCallIgnored
        marker(ts).delete();
        return ok ? mp4 : ts;
    }

    /** A recording left behind when the app closed mid-match: the video and its length. */
    static final class Recovered {
        final Video video;
        final long startedAt;

        Recovered(Video video, long startedAt) {
            this.video = video;
            this.startedAt = startedAt;
        }
    }

    /**
     * Finishes recordings that were interrupted (app killed, phone died). Skips files this app
     * is recording or finishing right now. Call off the main thread.
     */
    static List<Recovered> recover(Context context) {
        List<Recovered> out = new ArrayList<>();
        recoverFrom(context, dir(context), out);
        recoverFrom(context, new File(context.getCacheDir(), "game-camera"), out); // before 5.1
        return out;
    }

    private static void recoverFrom(Context context, File folder, List<Recovered> out) {
        File[] files = folder.listFiles();
        if (files == null) return;
        for (File m : files) {
            String name = m.getName();
            if (!name.endsWith(MARKER)) continue;
            File video = new File(m.getParentFile(), name.substring(0, name.length() - MARKER.length()));
            if (BUSY.contains(video.getAbsolutePath())) continue;
            if (!video.exists() || video.length() < 64 * 1024) {
                //noinspection ResultOfMethodCallIgnored
                m.delete();
                //noinspection ResultOfMethodCallIgnored
                video.delete();
                continue;
            }
            Video done = video.getName().endsWith(".ts") ? finish(context, video) : Video.of(video);
            //noinspection ResultOfMethodCallIgnored
            m.delete();
            if (done == null) continue;
            out.add(new Recovered(done, startedAtFromName(video.getName())));
        }
    }

    private static long startedAtFromName(String name) {
        try {
            return Long.parseLong(name.replaceAll("\\D", ""));
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static long durationMs(File file) {
        return durationMs(r -> r.setDataSource(file.getAbsolutePath()));
    }

    private static long durationMs(Context context, Uri uri) {
        return durationMs(r -> r.setDataSource(context, uri));
    }

    private interface Source {
        void open(MediaMetadataRetriever r);
    }

    private static long durationMs(Source source) {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            source.open(r);
            String d = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            return d != null ? Long.parseLong(d) : 0;
        } catch (Exception e) {
            return 0;
        } finally {
            try {
                r.release();
            } catch (Exception ignored) {}
        }
    }

    /** Copies the audio and video frames from `in` into `muxer`, without re-encoding. Releases the muxer. */
    private static boolean remux(File in, MediaMuxer muxer) {
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(in.getAbsolutePath());
            int count = extractor.getTrackCount();
            int[] tracks = new int[count];
            int maxInput = 1024 * 1024;
            boolean anyVideo = false;
            for (int i = 0; i < count; i++) {
                MediaFormat format = extractor.getTrackFormat(i);
                String mime = format.getString(MediaFormat.KEY_MIME);
                if (mime != null && (mime.startsWith("video/") || mime.startsWith("audio/"))) {
                    extractor.selectTrack(i);
                    tracks[i] = muxer.addTrack(format);
                    if (mime.startsWith("video/")) anyVideo = true;
                    if (format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
                        maxInput = Math.max(maxInput, format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE));
                    }
                } else {
                    tracks[i] = -1;
                }
            }
            if (!anyVideo) return false;
            muxer.start();
            ByteBuffer buffer = ByteBuffer.allocateDirect(Math.max(maxInput, 4 * 1024 * 1024));
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            while (true) {
                buffer.clear();
                int size = extractor.readSampleData(buffer, 0);
                if (size < 0) break;
                int track = extractor.getSampleTrackIndex();
                long pts = extractor.getSampleTime();
                if (track >= 0 && track < count && tracks[track] >= 0 && pts >= 0 && size > 0) {
                    info.set(0, size, pts,
                        (extractor.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0 ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
                    muxer.writeSampleData(tracks[track], buffer, info);
                }
                if (!extractor.advance()) break;
            }
            muxer.stop();
            return true;
        } catch (Exception e) {
            Log.w(TAG, "Couldn't convert " + in.getName() + ": " + e.getMessage());
            return false;
        } finally {
            extractor.release();
            try {
                muxer.release();
            } catch (Exception ignored) {}
        }
    }
}
