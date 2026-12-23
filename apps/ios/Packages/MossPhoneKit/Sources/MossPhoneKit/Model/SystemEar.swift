@preconcurrency import AVFoundation
import Foundation
import Speech

/// The system's own recognisers, on the device: no key, no account, and no sound leaves it. The newer one where the device has it,
/// else the keyboard's dictation, as on the Mac (plugins/moss/plugins/system-voice). The first time in a language the system
/// fetches that language from Apple.
public actor SystemEar: DictationEar {
    private enum Recogniser {
        case speech(SpeechTranscriber), dictation(DictationTranscriber)
        var module: any SpeechModule { switch self { case .speech(let m): return m; case .dictation(let m): return m } }

        /// For the first of the person's languages the device can write down.
        static func pick() async -> Recogniser? {
            let mine = Locale.preferredLanguages.map { Locale(identifier: $0) }
            if SpeechTranscriber.isAvailable {
                for l in mine { if let s = await SpeechTranscriber.supportedLocale(equivalentTo: l) { return .speech(SpeechTranscriber(locale: s, preset: .progressiveTranscription)) } }
            }
            for l in mine { if let s = await DictationTranscriber.supportedLocale(equivalentTo: l) { return .dictation(DictationTranscriber(locale: s, preset: .progressiveLongDictation)) } }
            return nil
        }

        func write(to out: AsyncStream<DictationHeard>.Continuation) async throws {
            var kept = ""
            func say(_ text: String, final: Bool) {
                if final { kept += text }
                out.yield(.words(kept: kept, guess: final ? "" : text))
            }
            switch self {
            case .speech(let m): for try await r in m.results { say(String(r.text.characters), final: r.isFinal) }
            case .dictation(let m): for try await r in m.results { say(String(r.text.characters), final: r.isFinal) }
            }
        }
    }

    private var engine: AVAudioEngine?
    private var analyzer: SpeechAnalyzer?
    private var sound: AsyncStream<AnalyzerInput>.Continuation?
    private var converter: AnalyzerInputConverter?
    private var out: AsyncStream<DictationHeard>.Continuation?
    private var watchers: [any NSObjectProtocol] = []

    public init() {}

    public func begin(getting: @escaping @MainActor @Sendable () -> Void) async throws -> AsyncStream<DictationHeard> {
        guard await AVAudioApplication.requestRecordPermission() else { throw DictationRefusal.microphone }
        guard let recogniser = await Recogniser.pick() else {
            let id = Locale.preferredLanguages.first ?? "en"
            throw DictationRefusal.language(Locale.current.localizedString(forIdentifier: id) ?? id)
        }
        let module = recogniser.module
        if await AssetInventory.status(forModules: [module]) != .installed {
            await getting()
            do { if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) { try await request.downloadAndInstall() } }
            catch { throw DictationRefusal.model }
        }
        let (heard, out) = AsyncStream<DictationHeard>.makeStream(bufferingPolicy: .unbounded)
        self.out = out
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .default)
            try session.setActive(true)
            let converter = try await AnalyzerInputConverter.converter(compatibleWith: [module])
            let engine = AVAudioEngine()
            let format = engine.inputNode.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { throw DictationRefusal.busy }
            let (input, sound) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .unbounded)
            // Called on the sound's own thread, never on this actor; only that thread uses the converter until the tap is gone.
            nonisolated(unsafe) let live = converter
            engine.inputNode.installTap(onBus: 0, bufferSize: 2048, format: format) { @Sendable buffer, _ in
                for part in (try? live.convert(buffer, at: nil)) ?? [] { sound.yield(part) }
                out.yield(.level(Self.loudness(buffer)))
            }
            self.engine = engine; self.sound = sound; self.converter = converter
            watch(engine, out)
            engine.prepare()
            try engine.start()
            let analyzer = SpeechAnalyzer(modules: [module])
            self.analyzer = analyzer
            Task {
                try? await recogniser.write(to: out)
                out.finish()
            }
            try await analyzer.start(inputSequence: input)
        } catch {
            await analyzer?.cancelAndFinishNow()
            close()
            out.finish()
            throw (error as? DictationRefusal) ?? DictationRefusal.busy
        }
        return heard
    }

    public func end() async {
        guard let analyzer else { close(); out?.finish(); out = nil; return }
        self.analyzer = nil
        let last = sound, converter = converter
        close()
        for part in (try? converter?.flush()) ?? [] { last?.yield(part) }
        last?.finish()
        do { try await analyzer.finalizeAndFinishThroughEndOfInput() } catch { await analyzer.cancelAndFinishNow() }
        out?.finish(); out = nil
    }

    /// The microphone goes, and whatever was playing before may go on.
    private func close() {
        for w in watchers { NotificationCenter.default.removeObserver(w) }
        watchers = []
        if let engine { engine.inputNode.removeTap(onBus: 0); engine.stop() }
        engine = nil; sound = nil; converter = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// A call, another app that takes the microphone, headphones that go: it is over, never silently deaf.
    private func watch(_ engine: AVAudioEngine, _ out: AsyncStream<DictationHeard>.Continuation) {
        let center = NotificationCenter.default
        watchers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { note in
                let began = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init) == .began
                if began { out.yield(.over) }
            },
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak engine] _ in
                if engine?.isRunning != true { out.yield(.over) }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil) { _ in out.yield(.over) },
        ]
    }

    /// 0 in a quiet room, 1 close to the microphone.
    private static func loudness(_ buffer: AVAudioPCMBuffer) -> Double {
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<Int(buffer.frameLength) { sum += samples[i] * samples[i] }
        let decibels = 10 * log10(Double(sum / Float(buffer.frameLength)) + 1e-9)
        return min(1, max(0, (decibels + 50) / 40))
    }
}
