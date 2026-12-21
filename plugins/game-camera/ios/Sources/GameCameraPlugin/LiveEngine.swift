import Foundation
import AVFoundation
import UIKit
import HaishinKit
import RTMPHaishinKit

/// Live streaming to YouTube (or any RTMP or RTMPS with a stream key) while keeping a
/// 1080p copy on the phone. The scoreboard and the Loggerhead tag are drawn into both.
///
/// Built for gym networks: the bitrate follows what the connection can carry (LiveBitRate),
/// it keeps reconnecting if the connection drops, and it backs off when the phone runs hot.
/// The local copy (optional) is written by PhoneRecorder straight into the phone's Files as the
/// match streams; a ".inprogress" marker next to it lets the next launch find it if the app dies.
@MainActor
final class LiveEngine {
    /// state: connecting | live | reconnecting | failed | ended
    var onLive: ((String, String) -> Void)?
    var onRecordingStarted: ((Int) -> Void)?
    /// The phone's copy is being closed (or joined, if writing was interrupted).
    var onRecordingFinishing: (() -> Void)?
    var onRecordingStopped: ((RecordingResult) -> Void)?

    struct RecordingResult {
        var url: URL?
        var extras: [URL] = []
        var startedAt = Date()
        var durationMs = 0
        var timeline: [(at: Double, length: Double)] = []
        var message: String?
    }

    /// Every second while live: bits per second actually sent, good | fair | poor, phone hot.
    var onHealth: ((Int, String, Bool) -> Void)?

    /// Stream size and bitrate, picked by the connection check before going live.
    struct Quality {
        let size: CGSize
        let bitRate: Int

        static func named(_ name: String) -> Quality {
            switch name {
            case "low": return Quality(size: CGSize(width: 854, height: 480), bitRate: 800_000)
            case "medium": return Quality(size: CGSize(width: 1280, height: 720), bitRate: 1_500_000)
            default: return Quality(size: CGSize(width: 1280, height: 720), bitRate: 2_500_000)
            }
        }
    }

    let previewView: MTHKView
    private let mixer = MediaMixer()
    private let connection = RTMPConnection()
    private let stream: RTMPStream
    private let recorder = PhoneRecorder()
    /// Keep a copy on this phone while streaming.
    nonisolated let saveCopy: Bool
    private var stopping = false
    private let serverURL: String
    private let streamKey: String
    private var scoreObject: ImageScreenObject?
    private var brandObject: ImageScreenObject?
    private var wantLive = false
    private var everLive = false
    private var statusTask: Task<Void, Never>?
    private(set) var isRecording = false
    private var startedAt: Date?
    private let quality: Quality
    private var bitRate: LiveBitRate?
    private var connected = false
    private var hot = false
    private var heatObserver: NSObjectProtocol?
    private var screenObservers: [NSObjectProtocol] = []
    /// The back camera, for pinch-to-zoom (zoom on the camera reaches the stream and the copy).
    private(set) var camera: AVCaptureDevice?

    init(serverURL: String, streamKey: String, quality: String, saveCopy: Bool) {
        self.saveCopy = saveCopy
        self.serverURL = serverURL
        self.streamKey = streamKey
        self.quality = Quality.named(quality)
        stream = RTMPStream(connection: connection)
        previewView = MTHKView(frame: .zero)
        previewView.videoGravity = .resizeAspect
    }

    /// Where the recording is now (for rally markers).
    var positionMs: Int {
        guard isRecording, let startedAt else { return 0 }
        return Int(Date().timeIntervalSince(startedAt) * 1000)
    }

    /// How much of the match is written to the phone, and whether it's being written right now.
    /// Nil when not live or when no copy is kept.
    var saveProgress: (seconds: Double, writing: Bool)? {
        guard isRecording, saveCopy else { return nil }
        return recorder.progress
    }

    /// Camera, microphone, overlays and encoders. Shows the preview; doesn't go live yet.
    func prepare(orientation: AVCaptureVideoOrientation) async throws {
        let audioSession = AVAudioSession.sharedInstance()
        try? audioSession.setCategory(.playAndRecord, mode: .videoRecording, options: [.defaultToSpeaker, .allowBluetooth])
        try? audioSession.setActive(true)

        var mixerSettings = await mixer.videoMixerSettings
        mixerSettings.mode = .offscreen // needed to draw the scoreboard into the video
        await mixer.setVideoMixerSettings(mixerSettings)
        await mixer.setSessionPreset(.hd1920x1080)
        await mixer.setVideoOrientation(orientation)
        let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
        try await mixer.attachVideo(camera)
        self.camera = camera
        if AVCaptureDevice.authorizationStatus(for: .audio) == .authorized {
            try? await mixer.attachAudio(AVCaptureDevice.default(for: .audio))
        }

        let objects = await LiveEngine.makeOverlays(on: mixer)
        scoreObject = objects.0
        brandObject = objects.1
        setBrand(ScoreArt.brand())

        // Stream at the size the connection check picked; the local copy is the full 1080p.
        var video = await stream.videoSettings
        video.videoSize = quality.size
        video.bitRate = quality.bitRate
        try await stream.setVideoSettings(video)
        let strategy = LiveBitRate(maximum: quality.bitRate) { [weak self] sent, target, queued in
            Task { @MainActor in self?.report(sent: sent, target: target, queued: queued) }
        }
        bitRate = strategy
        await stream.setBitRateStrategy(strategy)
        watchHeat()

        await mixer.addOutput(stream)
        if saveCopy {
            await mixer.addOutput(recorder)
            watchScreen()
        }
        await mixer.addOutput(previewView)
        await mixer.startRunning()
    }

    @ScreenActor
    private static func makeOverlays(on mixer: MediaMixer) async -> (ImageScreenObject, ImageScreenObject) {
        await mixer.screen.size = CGSize(width: 1920, height: 1080)
        await mixer.screen.backgroundColor = UIColor.black.cgColor

        let score = ImageScreenObject()
        score.horizontalAlignment = .center
        score.verticalAlignment = .top
        score.layoutMargin = .init(top: 0, left: 0, bottom: 0, right: 0) // full-width bar, flush to the top
        try? await mixer.screen.addChild(score)

        let brand = ImageScreenObject()
        brand.horizontalAlignment = .right
        brand.verticalAlignment = .bottom
        brand.layoutMargin = .init(top: 0, left: 0, bottom: 32, right: 40)
        try? await mixer.screen.addChild(brand)
        return (score, brand)
    }

    func setScore(_ image: CGImage?) {
        guard let object = scoreObject else { return }
        Task { @ScreenActor in object.cgImage = image }
    }

    private func setBrand(_ image: CGImage?) {
        guard let object = brandObject else { return }
        Task { @ScreenActor in object.cgImage = image }
    }

    // MARK: - Health and heat

    private func report(sent: Int, target: Int, queued: Int) {
        guard connected else { return }
        let maxRate = Double(quality.bitRate)
        // Bytes waiting to go out: about 3 s of video behind means the connection can't keep up.
        let level: String
        if queued > quality.bitRate * 3 / 8 || Double(target) < maxRate * 0.35 {
            level = "poor"
        } else if queued > quality.bitRate / 10 || Double(target) < maxRate * 0.7 {
            level = "fair"
        } else {
            level = "good"
        }
        onHealth?(sent, level, hot)
    }

    private func watchHeat() {
        heatObserver = NotificationCenter.default.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.applyHeat() }
        }
        applyHeat()
    }

    /// Closes the open video file when the app leaves the screen, and carries on when it's back.
    private func watchScreen() {
        let center = NotificationCenter.default
        let recorder = self.recorder
        screenObservers = [
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
                Task { @MainActor in
                    let task = UIApplication.shared.beginBackgroundTask(withName: "Close game video piece")
                    recorder.leave {
                        Task { @MainActor in
                            if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
                        }
                    }
                }
            },
            center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
                // Same route as above, so a quick there-and-back can't arrive in the wrong order.
                Task { @MainActor in recorder.comeBack() }
            }
        ]
    }

    private func applyHeat() {
        let factor: Double
        switch ProcessInfo.processInfo.thermalState {
        case .critical: factor = 0.4
        case .serious: factor = 0.6
        default: factor = 1
        }
        hot = factor < 1
        guard let strategy = bitRate else { return }
        let stream = self.stream
        Task {
            await strategy.setCeilingFactor(factor)
            await strategy.enforceCeiling(on: stream)
        }
    }

    // MARK: - Go live / stop

    /// The phone was turned: turn the stream (and its recording) to match.
    func setOrientation(_ orientation: AVCaptureVideoOrientation) async {
        await mixer.setVideoOrientation(orientation)
    }

    func toggle(orientation: AVCaptureVideoOrientation) async {
        if stopping { return } // still closing the last video
        if isRecording {
            await stop()
        } else {
            await goLive(orientation: orientation)
        }
    }

    private func goLive(orientation: AVCaptureVideoOrientation) async {
        await mixer.setVideoOrientation(orientation)
        if saveCopy {
            recorder.start(expectAudio: AVCaptureDevice.authorizationStatus(for: .audio) == .authorized)
        }
        isRecording = true
        let now = Date()
        startedAt = now
        onRecordingStarted?(Int(now.timeIntervalSince1970 * 1000))
        wantLive = true
        everLive = false
        await connect(attempt: 0)
    }

    private func connect(attempt: Int) async {
        guard wantLive else { return }
        connected = false
        onLive?(attempt == 0 ? "connecting" : "reconnecting", "")
        do {
            _ = try await connection.connect(serverURL)
            _ = try await stream.publish(streamKey)
            everLive = true
            connected = true
            onLive?("live", "")
            watchConnection()
        } catch {
            // A wrong stream key never connects: say so instead of retrying forever.
            if !everLive && attempt >= 2 {
                wantLive = false
                onLive?("failed", "Couldn't go live. Check the stream key and that live streaming is turned on for your account.")
                return
            }
            guard attempt < 200, wantLive else {
                wantLive = false
                onLive?("failed", error.localizedDescription)
                return
            }
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            await connect(attempt: attempt + 1)
        }
    }

    private func watchConnection() {
        statusTask?.cancel()
        statusTask = Task { [weak self] in
            guard let self else { return }
            for await status in await self.connection.status {
                if status.code == "NetConnection.Connect.Closed" || status.code == "NetConnection.Connect.Failed" {
                    if self.wantLive {
                        try? await Task.sleep(nanoseconds: 2_000_000_000)
                        await self.connect(attempt: 1)
                    }
                    return
                }
            }
        }
    }

    func stop() async {
        guard !stopping else { return }
        stopping = true
        defer { stopping = false }
        // Keep going if the phone is locked or the app is left while the video is being closed.
        let task = UIApplication.shared.beginBackgroundTask(withName: "Finish game video")
        defer { if task != .invalid { UIApplication.shared.endBackgroundTask(task) } }
        wantLive = false
        connected = false
        statusTask?.cancel()
        statusTask = nil
        let wasRecording = isRecording
        let began = startedAt ?? Date()
        let duration = wasRecording ? positionMsAt(Date()) : 0
        isRecording = false
        startedAt = nil
        // Close the phone's copy first: ending the stream can take a while on a bad connection.
        var output: PhoneRecorder.Output?
        if wasRecording && saveCopy {
            onRecordingFinishing?()
            output = await recorder.stop()
        }
        _ = try? await stream.close()
        try? await connection.close()
        onLive?("ended", "")
        guard wasRecording else { return }
        var result = RecordingResult(startedAt: began, durationMs: duration)
        if let output {
            onRecordingFinishing?() // again: "ended" cleared the badge
            let joined = await PhoneRecorder.join(output)
            result.url = joined.url.map { GameVideos.finish($0, startedAt: began) }
            result.extras = joined.extras
            result.timeline = joined.timeline
            if joined.url == nil {
                result.message = output.error
            } else if output.failures > 0 || !output.gaps.isEmpty {
                var text: String
                if output.gaps.isEmpty {
                    let times = output.failures == 1 ? "once" : "\(output.failures) times"
                    text = "Writing the video to this phone was interrupted \(times) (\(output.error ?? "unknown reason")) and started again by itself. A second or two may be missing there."
                } else {
                    text = "Part of the match isn't in this video: " + output.gaps.prefix(3).map(\.text).joined(separator: "; ")
                    if output.gaps.count > 3 { text += "; and \(output.gaps.count - 3) more" }
                    text += "."
                }
                if !joined.extras.isEmpty { text += " It's saved as \(joined.extras.count + 1) videos." }
                result.message = text
            }
        }
        onRecordingStopped?(result)
    }

    private func positionMsAt(_ date: Date) -> Int {
        guard let startedAt else { return 0 }
        return Int(date.timeIntervalSince(startedAt) * 1000)
    }

    /// Ends everything and lets the camera go.
    func shutdown() async {
        if isRecording || wantLive { await stop() }
        if let heatObserver { NotificationCenter.default.removeObserver(heatObserver) }
        heatObserver = nil
        screenObservers.forEach { NotificationCenter.default.removeObserver($0) }
        screenObservers = []
        await mixer.stopRunning()
        try? await mixer.attachAudio(nil)
        try? await mixer.attachVideo(nil)
        camera = nil
    }
}

/// What the full-width scoreboard bar shows (set from JS by setScoreboard).
struct ScoreBar {
    var home = ""
    var away = ""
    var homeScore = ""
    var awayScore = ""
    var info = ""      // "Set 2 · Sets 1–0"
    var serving = ""   // "home" | "away" | ""
    var server = ""    // "Serving: #12 Ava" (only while home serves)
    var isEmpty: Bool { home.isEmpty && away.isEmpty }
}

/// The pictures drawn into a live video: the scoreboard (with the play banner under it for a
/// few seconds) and the Loggerhead tag. Same look as Android.
@MainActor
enum ScoreArt {
    static let barWidth: CGFloat = 1920
    static let barHeight: CGFloat = 136

    /// Full-width bar across the top of the 1920×1080 frame: our team on the left (with our
    /// server under it), the score and set in the middle, the opponent on the right, a yellow dot
    /// by the serving team. The play banner sits just under the bar for a few seconds.
    static func bar(_ b: ScoreBar, play: String) -> CGImage? {
        let W = barWidth, barH = barHeight
        let size = CGSize(width: W, height: 240)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let yellow = UIColor(red: 0.98, green: 0.8, blue: 0.08, alpha: 1)
        let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            func style(_ align: NSTextAlignment) -> NSMutableParagraphStyle {
                let p = NSMutableParagraphStyle()
                p.alignment = align
                p.lineBreakMode = .byTruncatingTail
                return p
            }
            if !b.isEmpty {
                UIColor(red: 0.02, green: 0.03, blue: 0.05, alpha: 0.84).setFill()
                UIBezierPath(rect: CGRect(x: 0, y: 0, width: W, height: barH)).fill()

                // Middle: score, and the set line under it.
                let scoreText = "\(b.homeScore.isEmpty ? "0" : b.homeScore) – \(b.awayScore.isEmpty ? "0" : b.awayScore)" as NSString
                let scoreAttrs: [NSAttributedString.Key: Any] = [
                    .font: UIFont.monospacedDigitSystemFont(ofSize: 70, weight: .heavy),
                    .foregroundColor: UIColor.white, .paragraphStyle: style(.center)
                ]
                let infoAttrs: [NSAttributedString.Key: Any] = [
                    .font: UIFont.systemFont(ofSize: 26, weight: .regular),
                    .foregroundColor: UIColor(red: 0.8, green: 0.84, blue: 0.88, alpha: 1), .paragraphStyle: style(.center)
                ]
                let info = b.info as NSString
                let midW = min(W / 3, max(scoreText.size(withAttributes: scoreAttrs).width, info.size(withAttributes: infoAttrs).width) + 84)
                let midX = (W - midW) / 2
                scoreText.draw(in: CGRect(x: midX, y: 10, width: midW, height: 86), withAttributes: scoreAttrs)
                if info.length > 0 { info.draw(in: CGRect(x: midX, y: 96, width: midW, height: 32), withAttributes: infoAttrs) }

                let pad: CGFloat = 38, dot: CGFloat = 16, gap: CGFloat = 15, nameH: CGFloat = 56
                let nameFont = UIFont.systemFont(ofSize: 46, weight: .bold)
                let showServer = b.serving == "home" && !b.server.isEmpty

                // Left: our team, with our server under it.
                var lx = pad
                let nameY: CGFloat = showServer ? 14 : (barH - nameH) / 2
                if b.serving == "home" {
                    yellow.setFill()
                    UIBezierPath(ovalIn: CGRect(x: lx, y: nameY + (nameH - dot) / 2, width: dot, height: dot)).fill()
                    lx += dot + gap
                }
                (b.home as NSString).draw(in: CGRect(x: lx, y: nameY, width: max(0, midX - lx), height: nameH), withAttributes: [
                    .font: nameFont, .foregroundColor: UIColor.white, .paragraphStyle: style(.left)
                ])
                if showServer {
                    (b.server as NSString).draw(in: CGRect(x: pad, y: 74, width: max(0, midX - pad), height: 46), withAttributes: [
                        .font: UIFont.systemFont(ofSize: 36, weight: .regular), .foregroundColor: yellow, .paragraphStyle: style(.left)
                    ])
                }

                // Right: the opponent, right-aligned, dot on the outside.
                var rx = W - pad
                let awayY = (barH - nameH) / 2
                if b.serving == "away" {
                    yellow.setFill()
                    UIBezierPath(ovalIn: CGRect(x: rx - dot, y: awayY + (nameH - dot) / 2, width: dot, height: dot)).fill()
                    rx -= dot + gap
                }
                let rightMin = midX + midW
                (b.away as NSString).draw(in: CGRect(x: rightMin, y: awayY, width: max(0, rx - rightMin), height: nameH), withAttributes: [
                    .font: nameFont, .foregroundColor: UIColor.white, .paragraphStyle: style(.right)
                ])
            }
            if !play.isEmpty {
                let playAttrs: [NSAttributedString.Key: Any] = [
                    .font: UIFont.systemFont(ofSize: 40, weight: .bold),
                    .foregroundColor: UIColor(red: 0.07, green: 0.09, blue: 0.15, alpha: 1),
                    .paragraphStyle: style(.center)
                ]
                let width = min(W - 80, (play as NSString).size(withAttributes: playAttrs).width + 56)
                let top: CGFloat = b.isEmpty ? 0 : barH + 14
                yellow.setFill()
                UIBezierPath(roundedRect: CGRect(x: (W - width) / 2, y: top, width: width, height: 66), cornerRadius: 16).fill()
                (play as NSString).draw(in: CGRect(x: (W - width) / 2 + 20, y: top + 9, width: width - 40, height: 50), withAttributes: playAttrs)
            }
        }
        return image.cgImage
    }

    static func score(title: String, subtitle: String, play: String) -> CGImage? {
        let size = CGSize(width: 960, height: 240)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            let center = NSMutableParagraphStyle()
            center.alignment = .center
            center.lineBreakMode = .byTruncatingTail
            if !title.isEmpty {
                let titleAttrs: [NSAttributedString.Key: Any] = [
                    .font: UIFont.systemFont(ofSize: 52, weight: .bold),
                    .foregroundColor: UIColor.white,
                    .paragraphStyle: center
                ]
                let subAttrs: [NSAttributedString.Key: Any] = [
                    .font: UIFont.systemFont(ofSize: 29, weight: .regular),
                    .foregroundColor: UIColor(white: 0.9, alpha: 1),
                    .paragraphStyle: center
                ]
                let titleWidth = min(size.width - 60, (title as NSString).size(withAttributes: titleAttrs).width)
                let subWidth = subtitle.isEmpty ? 0 : min(size.width - 60, (subtitle as NSString).size(withAttributes: subAttrs).width)
                let boxWidth = min(size.width, max(titleWidth, subWidth) + 52)
                let boxHeight: CGFloat = subtitle.isEmpty ? 84 : 126
                UIColor(white: 0, alpha: 0.67).setFill()
                UIBezierPath(roundedRect: CGRect(x: (size.width - boxWidth) / 2, y: 0, width: boxWidth, height: boxHeight), cornerRadius: 20).fill()
                (title as NSString).draw(in: CGRect(x: 24, y: 10, width: size.width - 48, height: 64), withAttributes: titleAttrs)
                if !subtitle.isEmpty {
                    (subtitle as NSString).draw(in: CGRect(x: 24, y: 76, width: size.width - 48, height: 40), withAttributes: subAttrs)
                }
            }
            if !play.isEmpty {
                let playAttrs: [NSAttributedString.Key: Any] = [
                    .font: UIFont.systemFont(ofSize: 38, weight: .bold),
                    .foregroundColor: UIColor(red: 0.07, green: 0.09, blue: 0.15, alpha: 1),
                    .paragraphStyle: center
                ]
                let width = min(size.width, (play as NSString).size(withAttributes: playAttrs).width + 44)
                UIColor(red: 0.98, green: 0.8, blue: 0.08, alpha: 1).setFill()
                UIBezierPath(roundedRect: CGRect(x: (size.width - width) / 2, y: 141, width: width, height: 64), cornerRadius: 16).fill()
                (play as NSString).draw(in: CGRect(x: 22, y: 149, width: size.width - 44, height: 50), withAttributes: playAttrs)
            }
        }
        return image.cgImage
    }

    /// The Loggerhead wordmark on a light tag (the app's web assets carry the image).
    static func brand() -> CGImage? {
        let size = CGSize(width: 384, height: 72)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let mark = Bundle.main.url(forResource: "loggerhead-wordmark", withExtension: "png", subdirectory: "public")
            .flatMap { UIImage(contentsOfFile: $0.path) }
        let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            UIColor(white: 1, alpha: 0.88).setFill()
            UIBezierPath(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: 14).fill()
            if let mark, mark.size.width > 0 {
                let width = size.width - 30
                let height = width * mark.size.height / mark.size.width
                mark.draw(in: CGRect(x: 15, y: (size.height - height) / 2, width: width, height: height))
            } else {
                let center = NSMutableParagraphStyle()
                center.alignment = .center
                ("LOGGERHEAD.APP" as NSString).draw(in: CGRect(x: 0, y: 14, width: size.width, height: 48), withAttributes: [
                    .font: UIFont.systemFont(ofSize: 38, weight: .heavy),
                    .foregroundColor: UIColor(red: 0.06, green: 0.15, blue: 0.25, alpha: 1),
                    .paragraphStyle: center
                ])
            }
        }
        return image.cgImage
    }
}


/// Bitrate control for gym networks. Backs off quickly to what the connection is actually
/// carrying, climbs back slowly once it's been steady, and never goes above the ceiling (lowered
/// when the phone runs hot). If nothing is getting out at all, it sends fewer video frames so the
/// audio keeps flowing. Reports what's being sent every second for the health badge.
final actor LiveBitRate: StreamBitRateStrategy {
    nonisolated let mamimumVideoBitRate: Int
    nonisolated let mamimumAudioBitRate: Int = 0
    private let floor: Int
    private let onReport: @Sendable (Int, Int, Int) -> Void // sent bps, target bps, queued bytes
    private var ceilingFactor: Double = 1
    private var steadySeconds = 0
    private var stalledSeconds = 0

    init(maximum: Int, onReport: @escaping @Sendable (Int, Int, Int) -> Void) {
        mamimumVideoBitRate = maximum
        floor = max(250_000, maximum / 8)
        self.onReport = onReport
    }

    private var ceiling: Int { max(floor, Int(Double(mamimumVideoBitRate) * ceilingFactor)) }

    func setCeilingFactor(_ factor: Double) {
        ceilingFactor = factor
    }

    /// Applies a lowered ceiling right away (for heat).
    func enforceCeiling(on stream: some StreamConvertible) async {
        var video = await stream.videoSettings
        guard video.bitRate > ceiling else { return }
        video.bitRate = ceiling
        try? await stream.setVideoSettings(video)
    }

    func adjustBitrate(_ event: NetworkMonitorEvent, stream: some StreamConvertible) async {
        var video = await stream.videoSettings
        switch event {
        case .status(let report):
            onReport(report.currentBytesOutPerSecond * 8, video.bitRate, report.currentQueueBytesOut)
            stalledSeconds = 0
            if video.bitRate > ceiling {
                video.bitRate = ceiling
                try? await stream.setVideoSettings(video)
                return
            }
            steadySeconds += 1
            if steadySeconds >= 8 && (video.bitRate < ceiling || video.frameInterval != 0) {
                video.bitRate = min(ceiling, video.bitRate + mamimumVideoBitRate / 10)
                video.frameInterval = 0
                try? await stream.setVideoSettings(video)
                steadySeconds = 0
            }
        case .publishInsufficientBWOccured(let report):
            onReport(report.currentBytesOutPerSecond * 8, video.bitRate, report.currentQueueBytesOut)
            steadySeconds = 0
            let audio = await stream.audioSettings
            let sent = report.currentBytesOutPerSecond * 8
            if sent > 0 {
                stalledSeconds = 0
                video.bitRate = max(floor, min(ceiling, Int(Double(sent - audio.bitRate) * 0.8)))
            } else {
                stalledSeconds += 1
                video.bitRate = floor
                // Nothing getting out: fewer video frames, so the sound keeps going.
                if stalledSeconds >= 4 {
                    video.frameInterval = VideoCodecSettings.frameInterval05
                } else if stalledSeconds >= 2 {
                    video.frameInterval = VideoCodecSettings.frameInterval10
                }
            }
            try? await stream.setVideoSettings(video)
        case .reset:
            steadySeconds = 0
            stalledSeconds = 0
            video.bitRate = ceiling
            video.frameInterval = 0
            try? await stream.setVideoSettings(video)
        }
    }
}

/// A ".inprogress" file next to a recording while it's being written. If the app is killed
/// mid-match the marker stays, and the next launch offers the video (see recoverRecordings).
enum RecordingMarker {
    static func markerURL(_ video: URL) -> URL {
        URL(fileURLWithPath: video.path + ".inprogress")
    }

    static func set(_ video: URL) {
        FileManager.default.createFile(atPath: markerURL(video).path, contents: nil)
    }

    static func clear(_ video: URL) {
        try? FileManager.default.removeItem(at: markerURL(video))
    }

    /// Recordings left behind, skipping `active` (paths being recorded now).
    static func leftovers(in dir: URL, active: Set<String>) -> [URL] {
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        var out: [URL] = []
        for marker in files where marker.lastPathComponent.hasSuffix(".inprogress") {
            let video = URL(fileURLWithPath: String(marker.path.dropLast(".inprogress".count)))
            if active.contains(video.path) { continue }
            try? FileManager.default.removeItem(at: marker)
            let size = (try? FileManager.default.attributesOfItem(atPath: video.path)[.size] as? Int) ?? 0
            if size > 64 * 1024 { out.append(video) } else { try? FileManager.default.removeItem(at: video) }
        }
        return out
    }
}
