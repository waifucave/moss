import SwiftUI

public struct SimulatorList: Decodable, Sendable {
    struct Device: Decodable, Sendable, Identifiable {
        let udid, name, runtime: String
        var id: String { udid }
    }
    let devices: [Device]
}

public struct SimulatorStreamPart: Decodable, Sendable {
    let data: Data?
    let ended: Bool?
}

/// Device Preview sends four-byte big-endian chunk sizes, including the tag.
/// The H.264 frames use the length width in the preceding avcC description.
struct SimulatorFrames {
    enum Frame: Equatable { case picture(Data, key: Bool), seed(Data) }
    private var bytes: [UInt8] = []
    private var sets = Data()
    private var width = 4
    private var keyed = false
    private static let start = Data([0, 0, 0, 1])

    mutating func add(_ data: Data) throws -> [Frame] {
        bytes.append(contentsOf: data)
        var at = 0, frames: [Frame] = []
        while bytes.count - at >= 4 {
            let length = bytes[at..<(at + 4)].reduce(0) { ($0 << 8) | Int($1) }
            guard length >= 1, length <= 16 * 1024 * 1024 else { throw SessionPanelUnavailable() }
            let end = at + length + 4
            guard bytes.count >= end else { break }
            let tag = bytes[at + 4], payload = Array(bytes[(at + 5)..<end])
            at = end
            switch tag {
            case 1:
                guard payload.count >= 7, payload[0] == 1 else { throw SessionPanelUnavailable() }
                width = 1 + Int(payload[4] & 3); keyed = false
                var offset = 6, config = Data()
                let count = Int(payload[5] & 31)
                guard count > 0 else { throw SessionPanelUnavailable() }
                for _ in 0..<count { config.append(try Self.unit(payload, at: &offset, width: 2)) }
                guard offset < payload.count, payload[offset] > 0 else { throw SessionPanelUnavailable() }
                let pps = Int(payload[offset]); offset += 1
                for _ in 0..<pps { config.append(try Self.unit(payload, at: &offset, width: 2)) }
                sets = config
            case 2, 3:
                guard !sets.isEmpty, tag == 2 || keyed else { continue }
                var offset = 0, frame = tag == 2 ? sets : Data()
                while offset < payload.count { frame.append(try Self.unit(payload, at: &offset, width: width)) }
                frames.append(.picture(frame, key: tag == 2))
                keyed = true
            case 4:
                if !keyed, payload.starts(with: [0xff, 0xd8]) { frames.append(.seed(Data(payload))) }
            default: throw SessionPanelUnavailable()
            }
        }
        if at > 0 { bytes.removeFirst(at) }
        return frames
    }

    private static func unit(_ source: [UInt8], at: inout Int, width: Int) throws -> Data {
        guard at + width <= source.count else { throw SessionPanelUnavailable() }
        let length = source[at..<(at + width)].reduce(0) { ($0 << 8) | Int($1) }
        at += width
        guard length > 0, length <= source.count - at else { throw SessionPanelUnavailable() }
        let first = at; at += length
        return start + Data(source[first..<at])
    }
}

struct DevicePreviewScreen: View {
    let board: WorkBoard
    let environment: String
    @State private var choices: SimulatorList?
    @State private var failed = false
    var body: some View {
        List {
            if let choices {
                ForEach(choices.devices) { device in
                    NavigationLink {
                        SimulatorPicture(board: board, device: device)
                    } label: {
                        VStack(alignment: .leading) {
                            Text(verbatim: Sealed.visible(device.name)).font(.headline)
                            Text(verbatim: Sealed.visible(device.runtime)).font(.footnote).foregroundStyle(Theme.subtle)
                        }.frame(minHeight: 44)
                    }
                }
                if choices.devices.isEmpty {
                    Text("No running simulators. Link to the Mac running this session, enable Device Preview and start a simulator there.")
                }
            } else if failed { Text(phoneText("Couldn’t load the simulators on {0}.", Sealed.visible(environment))) }
            else { ProgressView("Looking for simulators") }
        }
        .navigationTitle("Device preview").navigationBarTitleDisplayMode(.inline)
        .task { await load() }.refreshable { await load() }
    }
    private func load() async {
        do { choices = try await board.client.simulators(board.id); failed = false }
        catch { failed = !Task.isCancelled }
    }
}

private struct SimulatorPicture: View {
    let board: WorkBoard
    let device: SimulatorList.Device
    @Environment(\.scenePhase) private var scene
    @State private var video = TabVideoView()
    @State private var seed: UIImage?
    @State private var showing = false
    @State private var failed = false
    @State private var current: String?
    var body: some View {
        ZStack {
            TabVideoRepresentable(view: video)
            if let seed, !showing { Image(uiImage: seed).resizable().scaledToFit() }
            else if failed { Text("The preview ended. Check that Device Preview is available on the linked Mac.") }
            else if !showing { ProgressView("Opening preview") }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(phoneText("Live simulator preview, {0}", Sealed.visible(device.name)))
        .navigationTitle(Sealed.visible(device.name)).navigationBarTitleDisplayMode(.inline)
        .task(id: scene) {
            guard scene == .active else { stop(); return }
            await watch()
        }
        .onDisappear { stop() }
    }

    private func stop() {
        if let token = current {
            current = nil
            Task { await board.client.stopSimulator(token) }
        }
        showing = false; seed = nil; video.clear()
    }

    private func watch() async {
        var reader = SimulatorFrames()
        let decoder = H264TabDecoder()
        failed = false
        do {
            let token = try await board.client.watchSimulator(board.id, udid: device.udid)
            if Task.isCancelled { await board.client.stopSimulator(token); return }
            current = token
            while !Task.isCancelled, current == token {
                let piece = try await board.client.simulatorFrames(token)
                try Task.checkCancellation()
                if piece.ended == true { break }
                guard let data = piece.data else { continue }
                for frame in try reader.add(data) {
                    switch frame {
                    case .seed(let data): seed = UIImage(data: data)
                    case .picture(let bytes, let key):
                        let time = Int64(ProcessInfo.processInfo.systemUptime * 1_000_000)
                        if let image = await decoder.decode(annexB: bytes, key: key, timestampUs: time) {
                            guard !Task.isCancelled, current == token else { return }
                            seed = nil; video.show(image, timestampUs: time); showing = true
                        }
                    }
                }
            }
        } catch { }
        if !Task.isCancelled { stop(); failed = true }
    }
}
