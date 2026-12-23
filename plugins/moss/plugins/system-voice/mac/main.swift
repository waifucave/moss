// moss-voice: what macOS itself offers a voice, on this Mac and offline, for the voice plugin (plugins/moss/plugins/voice). One call, one process:
//   moss-voice ready [--language <id>]                   the languages it can write down and which are on this Mac, as JSON
//   moss-voice listen [--language <id>]                  16 kHz 16-bit mono PCM on its input, what was said on its output, as JSON
//   moss-voice speak [--language <id>] [--voice <id>]    words on its input, 24 kHz 16-bit mono PCM on its output, as it is made
//   moss-voice install [--language <id>]                 has macOS fetch a language's model (Apple's, kept and updated by macOS)
// `--with dictation` leaves the newer recogniser out: the plugin asks so when that one didn't work. Every answer says which one it was (`with`).
// Nothing said or heard leaves the Mac, and nothing is written down anywhere. It opens no microphone: the sound comes from the plugin.
import AVFoundation
import Foundation
import Speech

struct Refused: Error { let words: String }

func option(_ name: String) -> String? {
    let a = CommandLine.arguments
    guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
    return a[i + 1]
}

/// Writes to who asked. Nobody reading any more (the person stopped it) is the end, not a mistake.
func put(_ data: Data) {
    data.withUnsafeBytes { raw in
        var at = 0
        while at < raw.count {
            let n = write(STDOUT_FILENO, raw.baseAddress! + at, raw.count - at)
            if n > 0 { at += n } else if errno != EINTR { exit(0) }
        }
    }
}

func answer(_ value: [String: Any]) {
    let data = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data("{}".utf8)
    put(data + Data("\n".utf8))
}

/// macOS's two recognisers, both offline: the newer one, and the keyboard's dictation where a Mac can't run that (a virtual one, an older one).
enum Recogniser {
    case speech(SpeechTranscriber), dictation(DictationTranscriber)
    var module: any SpeechModule { switch self { case .speech(let m): m; case .dictation(let m): m } }
    var name: String { switch self { case .speech: "speech"; case .dictation: "dictation" } }
    /// All it writes down, once its input ended.
    func words() async throws -> String {
        var text = ""
        switch self {
        case .speech(let m): for try await r in m.results where r.isFinal { text += String(r.text.characters) }
        case .dictation(let m): for try await r in m.results where r.isFinal { text += String(r.text.characters) }
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Which one is at work, for an answer that says what went wrong.
nonisolated(unsafe) var with = ""
func chosen(_ r: Recogniser) -> Recogniser { with = r.name; return r }

/// For the language asked for, else for the first of the person's own that can be written down.
func recogniser() async -> (Recogniser, Locale)? {
    let wanted = (option("--language").map { [$0] } ?? Locale.preferredLanguages).map { Locale(identifier: $0) }
    for l in wanted where SpeechTranscriber.isAvailable && option("--with") != "dictation" {
        guard let s = await SpeechTranscriber.supportedLocale(equivalentTo: l) else { continue }
        let m = SpeechTranscriber(locale: s, preset: .transcription)
        if await AssetInventory.status(forModules: [m]) != .unsupported { return (chosen(.speech(m)), s) }
    }
    for l in wanted {
        if let s = await DictationTranscriber.supportedLocale(equivalentTo: l) { return (chosen(.dictation(DictationTranscriber(locale: s, preset: .longDictation))), s) }
    }
    return nil
}

func languages() async -> [String] {
    let all = await DictationTranscriber.supportedLocales + (SpeechTranscriber.isAvailable ? await SpeechTranscriber.supportedLocales : [])
    return Set(all.map(\.identifier)).sorted()
}

func ready() async {
    guard let (r, l) = await recogniser() else { return answer(["ready": false, "why": "language", "languages": await languages()]) }
    let status = await AssetInventory.status(forModules: [r.module])
    answer(["ready": status == .installed, "why": status == .installed ? "" : status == .downloading ? "downloading" : status == .unsupported ? "unsupported" : "model",
            "language": l.identifier, "with": r.name, "languages": await languages()])
}

func install() async throws {
    guard let (r, _) = await recogniser() else { throw Refused(words: "language") }
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [r.module]) { try await request.downloadAndInstall() }
    await ready()
}

func listen() async throws {
    guard let (r, l) = await recogniser() else { throw Refused(words: "language") }
    guard await AssetInventory.status(forModules: [r.module]) == .installed else { throw Refused(words: "model") }
    let pcm = FileHandle.standardInput.readDataToEndOfFile()
    guard pcm.count >= 2, let from = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true),
          let given = AVAudioPCMBuffer(pcmFormat: from, frameCapacity: AVAudioFrameCount(pcm.count / 2)) else { return answer(["text": ""]) }
    given.frameLength = given.frameCapacity
    pcm.withUnsafeBytes { raw in given.int16ChannelData![0].update(from: raw.bindMemory(to: Int16.self).baseAddress!, count: Int(given.frameLength)) }
    let buffer = try converted(given, to: await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [r.module], considering: from) ?? from)
    let analyzer = SpeechAnalyzer(modules: [r.module])
    let heard = Task { try await r.words() }
    let (stream, more) = AsyncStream<AnalyzerInput>.makeStream()
    more.yield(AnalyzerInput(buffer: buffer))
    more.finish()
    if let last = try await analyzer.analyzeSequence(stream) { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
    answer(["text": try await heard.value, "language": l.identifier, "with": r.name])
}

func converted(_ b: AVAudioPCMBuffer, to f: AVAudioFormat) throws -> AVAudioPCMBuffer {
    if b.format == f { return b }
    let room = AVAudioFrameCount(Double(b.frameLength) * f.sampleRate / b.format.sampleRate) + 1024
    guard let c = AVAudioConverter(from: b.format, to: f), let out = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: room) else { throw Refused(words: "sound") }
    var given = false
    var problem: NSError?
    c.convert(to: out, error: &problem) { _, status in
        status.pointee = given ? .endOfStream : .haveData
        defer { given = true }
        return given ? nil : b
    }
    if let problem { throw problem }
    return out
}

/// Speaks into buffers, never to a loudspeaker: the plugin's player plays them, in its turn.
func speak() async throws {
    let words = String(decoding: FileHandle.standardInput.readDataToEndOfFile(), as: UTF8.self)
    let said = AVSpeechUtterance(string: words)
    said.voice = option("--voice").flatMap { AVSpeechSynthesisVoice(identifier: $0) } ?? AVSpeechSynthesisVoice(language: option("--language") ?? Locale.preferredLanguages.first)
    let to = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true)!
    let synth = AVSpeechSynthesizer()
    nonisolated(unsafe) var finish: (() -> Void)?
    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
        finish = { finish = nil; done.resume() }
        synth.write(said) { b in
            guard let b = b as? AVAudioPCMBuffer, b.frameLength > 0 else { finish?(); return }
            if let out = try? converted(b, to: to) { put(Data(bytes: out.int16ChannelData![0], count: Int(out.frameLength) * 2)) }
        }
    }
}

signal(SIGPIPE, SIG_IGN)
do {
    switch CommandLine.arguments.dropFirst().first {
    case "ready": await ready()
    case "install": try await install()
    case "listen": try await listen()
    case "speak": try await speak()
    default: throw Refused(words: "usage")
    }
} catch {
    answer(["error": (error as? Refused)?.words ?? "failed", "with": with, "detail": String(String(describing: error).prefix(300))])
    exit(1)
}
