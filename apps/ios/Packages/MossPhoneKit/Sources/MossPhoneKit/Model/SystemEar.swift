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

    private var microphone: OpenMicrophone?
    private var analyzer: SpeechAnalyzer?
    private var sound: AsyncStream<AnalyzerInput>.Continuation?
    private var converter: AnalyzerInputConverter?
    private var out: AsyncStream<DictationHeard>.Continuation?
    /// From `begin` to `end`: who was stopped while the system still asked or fetched opens no microphone.
    private var wanted = false

    public init() {}

    public func begin(getting: @escaping @MainActor @Sendable () -> Void) async throws -> AsyncStream<DictationHeard> {
        wanted = true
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
            let converter = try await AnalyzerInputConverter.converter(compatibleWith: [module])
            let (input, sound) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .unbounded)
            // Called on the sound's own thread, never on this actor; only that thread uses the converter until the microphone is closed.
            nonisolated(unsafe) let live = converter
            guard wanted else { throw CancellationError() }
            self.sound = sound; self.converter = converter
            microphone = try OpenMicrophone(heard: { buffer in
                for part in (try? live.convert(buffer, at: nil)) ?? [] { sound.yield(part) }
                out.yield(.level(OpenMicrophone.loudness(buffer)))
            }, lost: { out.yield(.over) })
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
        wanted = false
        guard let analyzer else { close(); out?.finish(); out = nil; return }
        self.analyzer = nil
        let last = sound, converter = converter
        close()
        for part in (try? converter?.flush()) ?? [] { last?.yield(part) }
        last?.finish()
        do { try await analyzer.finalizeAndFinishThroughEndOfInput() } catch { await analyzer.cancelAndFinishNow() }
        out?.finish(); out = nil
    }

    private func close() {
        microphone?.close()
        microphone = nil; sound = nil; converter = nil
    }
}
