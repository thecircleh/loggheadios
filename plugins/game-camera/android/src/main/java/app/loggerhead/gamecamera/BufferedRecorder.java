package app.loggerhead.gamecamera;

import android.media.MediaCodec;
import android.media.MediaFormat;
import android.os.ParcelFileDescriptor;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.pedro.common.AudioCodec;
import com.pedro.common.VideoCodec;
import com.pedro.library.base.recording.RecordController;
import com.pedro.library.util.Mpeg2TsMuxerRecordController;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Writes the phone's copy (MPEG-TS) without losing frames when the phone's storage is slow.
 *
 * RootEncoder's recorder writes each frame straight to the file and holds about 7 seconds of
 * frames while a write is stuck; after that it throws frames away without saying so. Here it
 * writes into a pipe instead. One thread empties the pipe into memory, another writes that to
 * the file, so storage can be stuck for most of a minute before anything is lost.
 */
final class BufferedRecorder implements RecordController {

    /** Most that waits in memory for the storage: about 45 seconds of 1080p. */
    static final int MAX_WAITING = 48 * 1024 * 1024;
    private static final int CHUNK = 64 * 1024;
    private static final long GAP_US = 1_000_000;

    private final RecordController ts = new Mpeg2TsMuxerRecordController();
    private Pump pump;

    // Gaps in what the camera and encoder delivered. Written on the encoder's thread.
    private final List<String> gaps = new ArrayList<>();
    private long firstPts = -1;
    private long lastPts = -1;

    /** What is missing from the video and why, in words. Null if nothing is. */
    @Nullable
    String problems() {
        List<String> all;
        synchronized (gaps) {
            all = new ArrayList<>(gaps);
        }
        Pump p = pump;
        if (p != null && p.overflowed) all.add("the phone's storage was too slow, so some of the video may be missing");
        if (all.isEmpty()) return null;
        int shown = Math.min(all.size(), 3);
        String text = String.join("; ", all.subList(0, shown));
        return all.size() > shown ? text + "; and " + (all.size() - shown) + " more" : text;
    }

    @Override
    public void startRecord(@NonNull String path, @Nullable Listener listener, @NonNull RecordTracks tracks) throws IOException {
        synchronized (gaps) {
            gaps.clear();
            firstPts = -1;
            lastPts = -1;
        }
        ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createPipe();
        InputStream in = new ParcelFileDescriptor.AutoCloseInputStream(pipe[0]);
        Pump p;
        try {
            p = new Pump(in, new FileOutputStream(new File(path)), MAX_WAITING);
        } catch (IOException e) {
            in.close();
            pipe[1].close();
            throw e;
        }
        pump = p;
        p.start();
        Listener relay = listener == null ? null : new Listener() {
            @Override
            public void onStatusChange(@NonNull Status status) {
                if (status != Status.STOPPED) {
                    listener.onStatusChange(status);
                    return;
                }
                // The recorder says stopped before the last bytes are on disk. Pass it on once
                // they are: the file is converted to MP4 right after.
                p.whenDone(() -> {
                    if (p.error != null) listener.onError(p.error);
                    listener.onStatusChange(Status.STOPPED);
                });
            }

            @Override
            public void onError(Exception e) {
                listener.onError(e);
            }
        };
        p.input = pipe[1];
        try {
            ts.startRecord(pipe[1].getFileDescriptor(), relay, tracks);
        } catch (IOException | RuntimeException e) {
            p.closeInput();
            throw e;
        }
    }

    @Override
    public void startRecord(@NonNull FileDescriptor fd, @Nullable Listener listener, @NonNull RecordTracks tracks) throws IOException {
        ts.startRecord(fd, listener, tracks);
    }

    @Override
    public void stopRecord() {
        ts.stopRecord();
        if (pump != null) pump.closeInput(); // the end of the pipe: the threads finish the file
    }

    @Override
    public void recordVideo(@NonNull ByteBuffer buffer, @NonNull MediaCodec.BufferInfo info) {
        if (ts.isRunning()) noteGap(info.presentationTimeUs);
        ts.recordVideo(buffer, info);
    }

    private void noteGap(long pts) {
        synchronized (gaps) {
            if (firstPts < 0) firstPts = pts;
            if (lastPts >= 0 && pts - lastPts > GAP_US) {
                long at = (lastPts - firstPts) / 1_000_000;
                gaps.add(String.format(Locale.US, "about %d seconds at %d:%02d, when the camera stopped sending pictures",
                    Math.max(1, Math.round((pts - lastPts) / 1_000_000.0)), at / 60, at % 60));
            }
            lastPts = Math.max(lastPts, pts);
        }
    }

    /** Pipe to memory to file, on two threads. */
    static final class Pump {
        private final InputStream in;
        private final FileOutputStream out;
        private final int max;
        private final ArrayDeque<byte[]> waiting = new ArrayDeque<>();
        private int waitingBytes;
        private boolean ended;
        private boolean done;
        private Runnable whenDone;
        volatile boolean overflowed;
        volatile Exception error;
        volatile ParcelFileDescriptor input;

        Pump(InputStream in, FileOutputStream out, int max) {
            this.in = in;
            this.out = out;
            this.max = max;
        }

        void start() {
            new Thread(this::read, "loggerhead-record-read").start();
            new Thread(this::write, "loggerhead-record-write").start();
        }

        void closeInput() {
            ParcelFileDescriptor p = input;
            input = null;
            try {
                if (p != null) p.close();
            } catch (IOException ignored) {}
        }

        /** Runs `r` once everything is in the file (right away if it already is). */
        void whenDone(Runnable r) {
            synchronized (waiting) {
                if (!done) {
                    whenDone = r;
                    return;
                }
            }
            r.run();
        }

        private void read() {
            byte[] buffer = new byte[CHUNK];
            try {
                int n;
                while ((n = in.read(buffer)) >= 0) {
                    if (n == 0) continue;
                    byte[] chunk = java.util.Arrays.copyOf(buffer, n);
                    synchronized (waiting) {
                        // Full: stop reading. The recorder's own 7 seconds are what's left.
                        while (waitingBytes + n > max) {
                            overflowed = true;
                            waiting.wait();
                        }
                        waiting.add(chunk);
                        waitingBytes += n;
                        waiting.notifyAll();
                    }
                }
            } catch (IOException e) {
                if (error == null) error = e;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                try {
                    in.close();
                } catch (IOException ignored) {}
                synchronized (waiting) {
                    ended = true;
                    waiting.notifyAll();
                }
            }
        }

        private void write() {
            try {
                while (true) {
                    byte[] chunk;
                    synchronized (waiting) {
                        while (waiting.isEmpty() && !ended) waiting.wait();
                        if (waiting.isEmpty()) break;
                        chunk = waiting.poll();
                    }
                    try {
                        // After an error (storage full) keep emptying, so the stream isn't held up.
                        if (error == null) out.write(chunk);
                    } catch (IOException e) {
                        error = e;
                    }
                    synchronized (waiting) {
                        waitingBytes -= chunk.length;
                        waiting.notifyAll();
                    }
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                try {
                    out.close();
                } catch (IOException e) {
                    if (error == null) error = e;
                }
                Runnable r;
                synchronized (waiting) {
                    done = true;
                    r = whenDone;
                    whenDone = null;
                }
                if (r != null) r.run();
            }
        }
    }

    // ------------------------------------------------------------ passed straight on

    @Override public void recordAudio(@NonNull ByteBuffer buffer, @NonNull MediaCodec.BufferInfo info) { ts.recordAudio(buffer, info); }
    @Override public void setVideoFormat(@NonNull MediaFormat format) { ts.setVideoFormat(format); }
    @Override public void setAudioFormat(@NonNull MediaFormat format) { ts.setAudioFormat(format); }
    @Override public void resetFormats() { ts.resetFormats(); }
    @Override public boolean isRunning() { return ts.isRunning(); }
    @Override public boolean isRecording() { return ts.isRecording(); }
    @Override public void setVideoCodec(@NonNull VideoCodec codec) { ts.setVideoCodec(codec); }
    @Override public void setAudioCodec(@NonNull AudioCodec codec) { ts.setAudioCodec(codec); }
    @Override public void pauseRecord() { ts.pauseRecord(); }
    @Override public void resumeRecord() { ts.resumeRecord(); }
    @Override public void updateInfo(@NonNull VideoCodec video, @NonNull AudioCodec audio) { ts.updateInfo(video, audio); }
    @NonNull @Override public VideoCodec getVideoCodec() { return ts.getVideoCodec(); }
    @NonNull @Override public AudioCodec getAudioCodec() { return ts.getAudioCodec(); }
    @Override public void setRequestKeyFrame(@Nullable RequestKeyFrame request) { ts.setRequestKeyFrame(request); }
    @NonNull @Override public Status getStatus() { return ts.getStatus(); }
}
