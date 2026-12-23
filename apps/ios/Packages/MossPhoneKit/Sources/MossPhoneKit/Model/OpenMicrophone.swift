@preconcurrency import AVFoundation
import Foundation

/// The device's microphone, open from the moment this is made until `close`.
final class OpenMicrophone: @unchecked Sendable {
    let format: AVAudioFormat
    private let engine = AVAudioEngine()
    private var watchers: [any NSObjectProtocol] = []

    /// `heard` runs on the sound's own thread. `lost`: a call, another app that takes the microphone, headphones that go; it is over, never
    /// silently deaf.
    init(heard: @escaping @Sendable (AVAudioPCMBuffer) -> Void, lost: @escaping @Sendable () -> Void) throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .default)
        try session.setActive(true)
        format = engine.inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { Self.letGo(); throw DictationRefusal.busy }
        engine.inputNode.installTap(onBus: 0, bufferSize: 2048, format: format) { @Sendable buffer, _ in heard(buffer) }
        watchers = Self.watch(engine, lost)
        engine.prepare()
        do { try engine.start() } catch { close(); throw error }
    }

    /// The microphone goes, and whatever was playing before may go on.
    func close() {
        for w in watchers { NotificationCenter.default.removeObserver(w) }
        watchers = []
        engine.inputNode.removeTap(onBus: 0); engine.stop()
        #if DEBUG
        if !engine.isRunning { LeaveTimes.mark("closed") }
        #endif
        Self.letGo()
    }

    private static func letGo() {
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            #if DEBUG
            LeaveTimes.mark("released")
            #endif
        } catch {
            #if DEBUG
            LeaveTimes.mark("kept")
            #endif
        }
    }

    private static func watch(_ engine: AVAudioEngine, _ lost: @escaping @Sendable () -> Void) -> [any NSObjectProtocol] {
        let center = NotificationCenter.default
        return [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { note in
                let began = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init) == .began
                if began { lost() }
            },
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak engine] _ in
                if engine?.isRunning != true { lost() }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil) { _ in lost() },
        ]
    }

    /// 0 in a quiet room, 1 close to the microphone.
    static func loudness(_ buffer: AVAudioPCMBuffer) -> Double {
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<Int(buffer.frameLength) { sum += samples[i] * samples[i] }
        let decibels = 10 * log10(Double(sum / Float(buffer.frameLength)) + 1e-9)
        return min(1, max(0, (decibels + 50) / 40))
    }
}
