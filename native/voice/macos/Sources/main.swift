// moss-voice: what macOS itself offers a voice, on this Mac and offline, for the voice plugin (plugins/moss/plugins/voice). One call, one process:
//   moss-voice ready [--language <id>]                   the languages it can write down and which are on this Mac, as JSON
//   moss-voice listen [--language <id>]                  16 kHz 16-bit mono PCM on its input, what was said on its output, as JSON
//   moss-voice speak [--language <id>] [--voice <id>]    words on its input, 24 kHz 16-bit mono PCM on its output, as it is made
//   moss-voice install [--language <id>]                 has macOS fetch a language's model (Apple's, kept and updated by macOS)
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

func answer(_ value: [String: Any]) {
    let data = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data("{}".utf8)
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

/// The language asked for, else the first of the person's own that can be written down.
func language() async -> Locale? {
    let wanted = option("--language").map { [$0] } ?? Locale.preferredLanguages
    for id in wanted {
        if let l = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: id)) { return l }
    }
    return nil
}

func transcriber(_ locale: Locale) -> SpeechTranscriber { SpeechTranscriber(locale: locale, preset: .transcription) }

func ready() async {
    guard SpeechTranscriber.isAvailable, let l = await language() else { return answer(["ready": false, "why": "language", "languages": await SpeechTranscriber.supportedLocales.map(\.identifier).sorted()]) }
    let status = await AssetInventory.status(forModules: [transcriber(l)])
    let has = await SpeechTranscriber.installedLocales.map(\.identifier).sorted()
    answer(["ready": status == .installed, "why": status == .installed ? "" : status == .downloading ? "downloading" : "model", "language": l.identifier, "installed": has,
            "languages": await SpeechTranscriber.supportedLocales.map(\.identifier).sorted()])
}

func install() async throws {
    guard SpeechTranscriber.isAvailable, let l = await language() else { throw Refused(words: "language") }
    if let r = try await AssetInventory.assetInstallationRequest(supporting: [transcriber(l)]) { try await r.downloadAndInstall() }
    await ready()
}

func listen() async throws {
    guard SpeechTranscriber.isAvailable, let l = await language() else { throw Refused(words: "language") }
    let module = transcriber(l)
    guard await AssetInventory.status(forModules: [module]) == .installed else { throw Refused(words: "model") }
    let pcm = FileHandle.standardInput.readDataToEndOfFile()
    guard pcm.count >= 2, let from = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true),
          let given = AVAudioPCMBuffer(pcmFormat: from, frameCapacity: AVAudioFrameCount(pcm.count / 2)) else { return answer(["text": ""]) }
    given.frameLength = given.frameCapacity
    pcm.withUnsafeBytes { raw in given.int16ChannelData![0].update(from: raw.bindMemory(to: Int16.self).baseAddress!, count: Int(given.frameLength)) }
    let buffer = try converted(given, to: await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module], considering: from) ?? from)
    let analyzer = SpeechAnalyzer(modules: [module])
    let heard = Task { () -> String in
        var text = ""
        for try await r in module.results where r.isFinal { text += String(r.text.characters) }
        return text
    }
    let (stream, more) = AsyncStream<AnalyzerInput>.makeStream()
    more.yield(AnalyzerInput(buffer: buffer))
    more.finish()
    if let last = try await analyzer.analyzeSequence(stream) { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
    answer(["text": try await heard.value.trimmingCharacters(in: .whitespacesAndNewlines), "language": l.identifier])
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
            if let out = try? converted(b, to: to) { FileHandle.standardOutput.write(Data(bytes: out.int16ChannelData![0], count: Int(out.frameLength) * 2)) }
        }
    }
}

do {
    switch CommandLine.arguments.dropFirst().first {
    case "ready": await ready()
    case "install": try await install()
    case "listen": try await listen()
    case "speak": try await speak()
    default: throw Refused(words: "usage")
    }
} catch {
    answer(["error": (error as? Refused)?.words ?? "failed", "detail": String(String(describing: error).prefix(300))])
    exit(1)
}
