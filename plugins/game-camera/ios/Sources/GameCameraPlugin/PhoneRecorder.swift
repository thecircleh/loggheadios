import Foundation
import AVFoundation
import HaishinKit

/// Where game videos live: the app's Documents folder, which shows in the Files app under
/// On My iPhone › Loggerhead › Game Videos. Written there as the match is filmed, so there is
/// nothing to save afterwards. Left out of iCloud backups (a match is several GB).
enum GameVideos {
    static func folder() throws -> URL {
        let docs = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var dir = docs.appendingPathComponent("Game Videos", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return dir
    }

    /// Before 5.1 videos were written here; still checked for recordings to recover.
    static var oldFolder: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("game-camera", isDirectory: true)
    }

    /// Name while it's being written. The digits are the start time (see recoverRecordings).
    static func newFile(_ ext: String) throws -> URL {
        let dir = try folder()
        var ms = Int(Date().timeIntervalSince1970 * 1000)
        while true {
            let url = dir.appendingPathComponent("loggerhead-game-\(ms).\(ext)")
            if !FileManager.default.fileExists(atPath: url.path) { return url }
            ms += 1
        }
    }

    /// Gives a finished video a name people can recognize. Keeps the old name if that fails.
    static func finish(_ url: URL, startedAt: Date) -> URL {
        guard let dir = try? folder() else { return url }
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy-MM-dd HH.mm.ss"
        let named = dir.appendingPathComponent("Game \(format.string(from: startedAt)).\(url.pathExtension)")
        do {
            try FileManager.default.moveItem(at: url, to: named)
            return named
        } catch {
            return url
        }
    }
}

/// Writes the phone's own copy of a live stream, as it streams.
///
/// Replaces HaishinKit's StreamRecorder, which hands each frame over in its own Task (so frames
/// can arrive out of order) and, once a single write fails, drops everything after it without
/// saying so. Here frames are written in order on one queue, and if writing fails (the app went
/// to the background, a call came in, the sound changed) a new piece starts right away. The
/// pieces are joined into one video at the end. If the sound stops arriving, the video carries on
/// in a piece without sound: a file that expects sound holds the video back until some comes.
final class PhoneRecorder: MediaMixerOutput, @unchecked Sendable {
    struct Piece {
        let url: URL
        /// Seconds after the first frame of the recording.
        let at: Double
    }

    /// Part of the match that isn't in the video.
    struct Gap {
        /// Seconds after the first frame of the recording.
        let at: Double
        let length: Double
        let why: String

        var text: String {
            let start = Int(at)
            return String(format: "about %d seconds at %d:%02d, when %@", max(1, Int(length.rounded())), start / 60, start % 60, why)
        }
    }

    struct Output {
        let pieces: [Piece]
        let gaps: [Gap]
        let failures: Int
        let error: String?
    }

    // Everything the mixer sends (no track filter).
    var videoTrackId: UInt8? { UInt8.max }
    var audioTrackId: UInt8? { UInt8.max }
    func selectTrack(_ id: UInt8?, mediaType: CMFormatDescription.MediaType) async {}

    private let queue = DispatchQueue(label: "app.loggerhead.phonerecorder", qos: .userInitiated)

    // Only touched on `queue`.
    private var active = false
    private var expectAudio = false
    private var soundUnusable = false
    private var audioFormat: CMFormatDescription?
    private var pieceAudioFormat: CMFormatDescription?
    private var writer: AVAssetWriter?
    private var videoInput: AVAssetWriterInput?
    private var audioInput: AVAssetWriterInput?
    private var sessionStart = CMTime.zero
    private var lastVideo = CMTime.invalid
    private var lastAudio = CMTime.invalid
    private var firstStart: CMTime?
    private var waitingSince: Date?
    private var retryAt = Date.distantPast
    private var lastVideoWrite = Date()
    private var pieces: [Piece] = []
    private var failures = 0
    private var lastError: String?
    /// The sound stopped arriving: write without it until it's back.
    private var soundGone = false
    /// The app isn't on screen: the camera is off and files can't be written.
    private var away = false
    private var wasAway = false
    private var cameraStopped = false
    private var gaps: [Gap] = []
    private var lastFrame = CMTime.invalid
    private var lastWritten = CMTime.invalid
    private let finishing = DispatchGroup()

    private static let stallSeconds = 2.0
    private static let quietSeconds = 1.0
    private static let gapSeconds = 1.0

    // Read by the camera screen to show that the copy is really being written.
    private let lock = NSLock()
    private var savedSeconds = 0.0
    private var lastSaved: Date?
    private var soundArrived: Date?

    /// Seconds of video written so far, and whether writing is happening right now.
    var progress: (seconds: Double, writing: Bool) {
        lock.lock()
        defer { lock.unlock() }
        return (savedSeconds, lastSaved.map { Date().timeIntervalSince($0) < 4 } ?? false)
    }

    // MARK: - Start / stop

    func start(expectAudio: Bool) {
        lock.lock()
        savedSeconds = 0
        lastSaved = nil
        soundArrived = nil
        lock.unlock()
        queue.async {
            self.expectAudio = expectAudio
            self.soundUnusable = false
            self.audioFormat = nil
            self.firstStart = nil
            self.waitingSince = nil
            self.retryAt = .distantPast
            self.pieces = []
            self.failures = 0
            self.lastError = nil
            self.soundGone = false
            self.away = false
            self.wasAway = false
            self.cameraStopped = false
            self.gaps = []
            self.lastFrame = .invalid
            self.lastWritten = .invalid
            self.active = true
        }
    }

    /// The app is leaving the screen: finish the open file properly, or its end would be lost.
    func leave(done: @escaping @Sendable () -> Void) {
        queue.async {
            self.away = true
            self.wasAway = true
            // Back on screen, start with the picture alone: the sound can take a moment.
            self.audioFormat = nil
            self.soundGone = true
            self.closePiece()
            self.finishing.notify(queue: self.queue, execute: done)
        }
    }

    /// The app is on screen again: the next frame starts a new piece.
    func comeBack() {
        queue.async {
            self.away = false
            self.retryAt = .distantPast
        }
    }

    func stop() async -> Output {
        await withCheckedContinuation { (continuation: CheckedContinuation<Output, Never>) in
            queue.async {
                self.active = false
                self.closePiece()
                self.finishing.notify(queue: self.queue) {
                    continuation.resume(returning: Output(pieces: self.pieces, gaps: self.gaps, failures: self.failures, error: self.lastError))
                }
            }
        }
    }

    // MARK: - From the mixer (called in order)

    func mixer(_ mixer: MediaMixer, didOutput sampleBuffer: CMSampleBuffer) {
        queue.async { self.writeVideo(sampleBuffer) }
    }

    func mixer(_ mixer: MediaMixer, didOutput buffer: AVAudioPCMBuffer, when: AVAudioTime) {
        // Copies the sound, so the mixer can reuse its buffer.
        guard let sample = PhoneRecorder.sampleBuffer(buffer, when: when) else { return }
        lock.lock()
        soundArrived = Date()
        lock.unlock()
        queue.async { self.writeAudio(sample) }
    }

    // MARK: - Writing (on queue)

    private func writeVideo(_ sample: CMSampleBuffer) {
        guard active, let format = CMSampleBufferGetFormatDescription(sample),
              CMFormatDescriptionGetMediaType(format) == kCMMediaType_Video else { return }
        let time = CMSampleBufferGetPresentationTimeStamp(sample)
        guard time.isValid else { return }
        let cameraGap = lastFrame.isValid ? CMTimeGetSeconds(CMTimeSubtract(time, lastFrame)) : 0
        if !lastFrame.isValid || time > lastFrame { lastFrame = time }
        if cameraGap > PhoneRecorder.gapSeconds && !wasAway { cameraStopped = true }
        guard !away else { return }
        if audioInput != nil && soundIsQuiet() {
            soundGone = true
            audioFormat = nil
            closePiece()
        }
        if writer == nil {
            guard Date() >= retryAt else { return }
            // Both tracks have to exist before writing starts: give the sound up to 2 seconds.
            if expectAudio && audioFormat == nil && !soundGone {
                let since = waitingSince ?? Date()
                waitingSince = since
                if Date().timeIntervalSince(since) < 2 { return }
            }
            openPiece(video: format, at: time)
        }
        guard let writer = writer, let videoInput = videoInput else { return }
        guard writer.status == .writing else { failed(writer.error); return }
        if lastVideo.isValid && time <= lastVideo { return } // a repeated or late frame would break the file
        guard videoInput.isReadyForMoreMediaData else {
            // Stuck, not just busy: close this piece and start another.
            if Date().timeIntervalSince(lastVideoWrite) > PhoneRecorder.stallSeconds {
                failures += 1
                lastError = "the video writer stalled"
                closePiece()
            }
            return
        }
        guard videoInput.append(sample) else { failed(writer.error); return }
        noteGap(before: time)
        lastVideo = time
        lastWritten = time
        lastVideoWrite = Date()
        lock.lock()
        if let first = firstStart { savedSeconds = CMTimeGetSeconds(CMTimeSubtract(time, first)) }
        lastSaved = lastVideoWrite
        lock.unlock()
    }

    private func soundIsQuiet() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return soundArrived.map { Date().timeIntervalSince($0) > PhoneRecorder.quietSeconds } ?? false
    }

    /// Remembers a jump in what was written, and the reason, to tell the person afterwards.
    private func noteGap(before time: CMTime) {
        defer {
            wasAway = false
            cameraStopped = false
        }
        guard lastWritten.isValid, let first = firstStart else { return }
        let length = CMTimeGetSeconds(CMTimeSubtract(time, lastWritten))
        guard length > PhoneRecorder.gapSeconds else { return }
        let why: String
        if wasAway {
            why = "the app wasn't on screen"
        } else if cameraStopped {
            why = "the camera stopped sending pictures"
        } else {
            why = "writing was interrupted (\(lastError ?? "the phone was busy"))"
        }
        gaps.append(Gap(at: CMTimeGetSeconds(CMTimeSubtract(lastWritten, first)), length: length, why: why))
    }

    private func writeAudio(_ sample: CMSampleBuffer) {
        guard active, !soundUnusable, let format = CMSampleBufferGetFormatDescription(sample) else { return }
        audioFormat = format
        soundGone = false
        guard let writer = writer else { return }
        // The sound changed (headphones, a call) or only just arrived: the open file can't take
        // it, so the next frame starts a new piece that can.
        guard let audioInput = audioInput, PhoneRecorder.sameSound(format, pieceAudioFormat) else {
            closePiece()
            return
        }
        guard writer.status == .writing else { failed(writer.error); return }
        let time = CMSampleBufferGetPresentationTimeStamp(sample)
        guard time.isValid, time >= sessionStart else { return }
        if lastAudio.isValid && time <= lastAudio { return }
        guard audioInput.isReadyForMoreMediaData else { return }
        guard audioInput.append(sample) else { failed(writer.error); return }
        lastAudio = time
    }

    private func openPiece(video format: CMFormatDescription, at time: CMTime) {
        waitingSince = nil
        do {
            let url = try GameVideos.newFile("mp4")
            let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
            // Written in short pieces, so the video so far plays even if the app is killed.
            writer.movieFragmentInterval = CMTime(seconds: 1, preferredTimescale: 600)
            let size = CMVideoFormatDescriptionGetDimensions(format)
            let video = AVAssetWriterInput(mediaType: .video, outputSettings: [
                AVVideoCodecKey: AVVideoCodecType.h264,
                AVVideoWidthKey: Int(size.width),
                AVVideoHeightKey: Int(size.height)
            ], sourceFormatHint: format)
            video.expectsMediaDataInRealTime = true
            guard writer.canAdd(video) else { throw Problem.setup }
            writer.add(video)
            var audio: AVAssetWriterInput?
            if !soundUnusable, let soundFormat = audioFormat {
                audio = PhoneRecorder.soundInput(soundFormat, for: writer)
                // A match without sound beats no match.
                if audio == nil { soundUnusable = true }
            }
            guard writer.startWriting() else { throw writer.error ?? Problem.setup }
            writer.startSession(atSourceTime: time)
            RecordingMarker.set(url)
            let first = firstStart ?? time
            firstStart = first
            pieces.append(Piece(url: url, at: CMTimeGetSeconds(CMTimeSubtract(time, first))))
            self.writer = writer
            videoInput = video
            audioInput = audio
            pieceAudioFormat = audioFormat
            sessionStart = time
            lastVideo = .invalid
            lastAudio = .invalid
            lastVideoWrite = Date()
        } catch {
            failed(error)
        }
    }

    private static func soundInput(_ format: CMFormatDescription, for writer: AVAssetWriter) -> AVAssetWriterInput? {
        guard let sound = CMAudioFormatDescriptionGetStreamBasicDescription(format)?.pointee else { return nil }
        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: min(sound.mSampleRate, 48_000),
            AVNumberOfChannelsKey: min(Int(sound.mChannelsPerFrame), 2)
        ]
        guard writer.canApply(outputSettings: settings, forMediaType: .audio) else { return nil }
        let input = AVAssetWriterInput(mediaType: .audio, outputSettings: settings, sourceFormatHint: format)
        input.expectsMediaDataInRealTime = true
        guard writer.canAdd(input) else { return nil }
        writer.add(input)
        return input
    }

    /// Writing broke. What's on disk so far stays playable; a new piece starts with the next frame.
    private func failed(_ error: Error?) {
        failures += 1
        lastError = error?.localizedDescription ?? "unknown error"
        NSLog("Loggerhead recorder: writing failed (%d): %@", failures, String(describing: error))
        forgetWriter()
        // Straight away the first time, then up to 2 seconds apart if it keeps failing.
        retryAt = Date().addingTimeInterval(Double(min(failures - 1, 4)) * 0.5)
    }

    private func closePiece() {
        guard let writer = writer else { return }
        if writer.status == .writing {
            videoInput?.markAsFinished()
            audioInput?.markAsFinished()
            let group = finishing
            group.enter()
            writer.finishWriting {
                _ = writer.status // keeps the writer until it's done
                group.leave()
            }
        } else {
            failures += 1
            lastError = writer.error?.localizedDescription ?? "unknown error"
        }
        forgetWriter()
    }

    private func forgetWriter() {
        writer = nil
        videoInput = nil
        audioInput = nil
        pieceAudioFormat = nil
    }

    private enum Problem: LocalizedError {
        case setup
        var errorDescription: String? { "the video file couldn't be started" }
    }

    private static func sameSound(_ a: CMFormatDescription, _ b: CMFormatDescription?) -> Bool {
        guard let b = b,
              let x = CMAudioFormatDescriptionGetStreamBasicDescription(a)?.pointee,
              let y = CMAudioFormatDescriptionGetStreamBasicDescription(b)?.pointee else { return false }
        return x.mSampleRate == y.mSampleRate && x.mChannelsPerFrame == y.mChannelsPerFrame
            && x.mFormatFlags == y.mFormatFlags && x.mBitsPerChannel == y.mBitsPerChannel
    }

    /// Same clock as the video frames (host time).
    private static func sampleBuffer(_ buffer: AVAudioPCMBuffer, when: AVAudioTime) -> CMSampleBuffer? {
        guard buffer.frameLength > 0 else { return nil }
        var created: CMSampleBuffer?
        let time = CMTime(seconds: AVAudioTime.seconds(forHostTime: when.hostTime), preferredTimescale: 1_000_000_000)
        let made = CMAudioSampleBufferCreateWithPacketDescriptions(
            allocator: nil, dataBuffer: nil, dataReady: false, makeDataReadyCallback: nil, refcon: nil,
            formatDescription: buffer.format.formatDescription, sampleCount: CMItemCount(buffer.frameLength),
            presentationTimeStamp: time, packetDescriptions: nil, sampleBufferOut: &created)
        guard made == noErr, let sample = created else { return nil }
        let filled = CMSampleBufferSetDataBufferFromAudioBufferList(
            sample, blockBufferAllocator: kCFAllocatorDefault, blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: 0, bufferList: buffer.audioBufferList)
        return filled == noErr ? sample : nil
    }

    // MARK: - Joining the pieces

    struct Joined {
        /// The whole match, or its first piece if joining failed.
        var url: URL?
        /// Pieces that couldn't be joined: kept as videos of their own.
        var extras: [URL] = []
        /// Where each piece was in the match and how long it is, to line rally markers up.
        var timeline: [(at: Double, length: Double)] = []
    }

    private struct Part {
        let piece: Piece
        let asset: AVURLAsset
        let length: CMTime
    }

    /// One file from everything that was written, without re-encoding.
    static func join(_ output: Output) async -> Joined {
        var good: [Part] = []
        for piece in output.pieces {
            let asset = AVURLAsset(url: piece.url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
            let length = asset.tracks(withMediaType: .video).first?.timeRange.duration ?? .zero
            if length.isValid && CMTimeGetSeconds(length) > 0.2 {
                good.append(Part(piece: piece, asset: asset, length: length))
            } else {
                RecordingMarker.clear(piece.url)
                try? FileManager.default.removeItem(at: piece.url)
            }
        }
        guard let first = good.first else { return Joined() }
        let timeline = good.map { (at: $0.piece.at, length: CMTimeGetSeconds($0.length)) }
        // The normal case: one complete file.
        if good.count == 1 && output.failures == 0 {
            RecordingMarker.clear(first.piece.url)
            return Joined(url: first.piece.url, timeline: timeline)
        }
        if let joined = await export(good, like: first.piece.url) {
            for part in good {
                RecordingMarker.clear(part.piece.url)
                try? FileManager.default.removeItem(at: part.piece.url)
            }
            return Joined(url: joined, timeline: timeline)
        }
        for part in good { RecordingMarker.clear(part.piece.url) }
        return Joined(url: first.piece.url, extras: good.dropFirst().map { $0.piece.url }, timeline: [timeline[0]])
    }

    private static func export(_ parts: [Part], like url: URL) async -> URL? {
        let whole = AVMutableComposition()
        guard let video = whole.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid) else { return nil }
        var audio: AVMutableCompositionTrack?
        var cursor = CMTime.zero
        do {
            for part in parts {
                guard let track = part.asset.tracks(withMediaType: .video).first else { return nil }
                try video.insertTimeRange(CMTimeRange(start: track.timeRange.start, duration: part.length), of: track, at: cursor)
                if let sound = part.asset.tracks(withMediaType: .audio).first {
                    if audio == nil {
                        audio = whole.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
                    }
                    let length = CMTimeMinimum(part.length, sound.timeRange.duration)
                    try audio?.insertTimeRange(CMTimeRange(start: sound.timeRange.start, duration: length), of: sound, at: cursor)
                }
                cursor = CMTimeAdd(cursor, part.length)
            }
        } catch {
            return nil
        }
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("join-\(UUID().uuidString).mp4")
        guard let export = AVAssetExportSession(asset: whole, presetName: AVAssetExportPresetPassthrough) else { return nil }
        export.outputURL = scratch
        export.outputFileType = .mp4
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            export.exportAsynchronously { done.resume() }
        }
        // Only trust it if it's as long as the pieces together.
        let length = CMTimeGetSeconds(AVURLAsset(url: scratch).duration)
        let joined = url.deletingPathExtension().appendingPathExtension("joined.mp4")
        if export.status == .completed, length.isFinite, length > CMTimeGetSeconds(cursor) - 2,
           (try? FileManager.default.moveItem(at: scratch, to: joined)) != nil {
            return joined
        }
        NSLog("Loggerhead recorder: couldn't join the pieces: %@", String(describing: export.error))
        try? FileManager.default.removeItem(at: scratch)
        return nil
    }
}
