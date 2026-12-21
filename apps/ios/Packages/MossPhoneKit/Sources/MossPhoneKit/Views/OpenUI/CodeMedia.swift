import AVFoundation
import AVKit
import OpenUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

extension EnvironmentValues {
    @Entry var codeReplyFiles: [ChatReplyFile] = []
}

@OpenUIName("Gallery")
@OpenUIComponent
struct CWGallery: View {
    var pictures: [CWPicture]
    var mode: String?
    @Environment(\.codeReplyFiles) private var files
    @State private var page = 0

    var body: some View {
        if mode == "carousel" && pictures.count > 1 {
            VStack {
                TabView(selection: $page) {
                    ForEach(pictures.indices, id: \.self) { i in tile(i).tag(i) }
                }.tabViewStyle(.page(indexDisplayMode: .never)).frame(height: 310)
                HStack {
                    Button("Previous") { page -= 1 }.disabled(page == 0)
                    Text("\(page+1) / \(pictures.count)").monospacedDigit()
                    Button("Next") { page += 1 }.disabled(page >= pictures.count - 1)
                }
            }
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 144), spacing: 12)], alignment: .leading) {
                ForEach(pictures.indices, id: \.self) { i in tile(i) }
            }
        }
    }

    private func tile(_ index: Int) -> some View {
        let p = pictures[index]
        let preview = files.first { $0.picture && $0.state == "ok" && $0.name == p.file }?.preview
        return CodeImage(alt: p.alt, source: p.source, preview: preview)
    }
}

private struct CodeImage: View {
    let alt: String
    let source: String?
    let preview: String?
    @State private var item: PhotosPickerItem? = nil
    @State private var image: UIImage? = nil
    @State private var expanded = false
    @State private var failed = false
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let image {
                Button { expanded = true } label: {
                    Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 208)
                        .clipShape(RoundedRectangle(cornerRadius: 12)).accessibilityLabel(alt)
                }.buttonStyle(.plain)
                .sheet(isPresented: $expanded) {
                    NavigationStack {
                        Image(uiImage: image).resizable().scaledToFit().accessibilityLabel(alt)
                            .toolbar { Button("Done") { expanded = false } }
                    }
                }
            }
            Text(verbatim: alt).font(.subheadline)
            if image == nil || item != nil {
                PhotosPicker(image == nil ? "Choose image" : "Change image", selection: $item, matching: .images)
            }
            if failed { Text("Preview unavailable").font(.footnote) }
            if item == nil { CodeLink(url: source) }
        }
        .task(id: item) {
            let bytes: Data?
            if let item { bytes = try? await item.loadTransferable(type: Data.self) }
            else { bytes = preview.flatMap { Data(base64Encoded: $0) } }
            guard !Task.isCancelled else { return }
            image = bytes.flatMap { UIImage(data: $0) }
            failed = image == nil && (item != nil || preview != nil)
        }
    }
}

@OpenUIName("Entity")
@OpenUIComponent
struct CWEntity: View {
    var title: String
    var detail: String
    var url: String?
    var icon: String?
    var body: some View {
        let symbol = ["place":"mappin", "person":"person", "event":"calendar", "package":"shippingbox", "code":"chevron.left.forwardslash.chevron.right"][icon ?? ""] ?? "book"
        DisclosureGroup {
            VStack(alignment: .leading) { VisualInlineText(text: detail); CodeLink(url: url) }
                .frame(maxWidth: .infinity, alignment: .leading)
        } label: { Label(title, systemImage: symbol) }
    }
}

@OpenUIName("Pronounce")
@OpenUIComponent
struct CWPronounce: View {
    var phrase: String
    var language: String
    var cue: String
    @State private var speaker = AVSpeechSynthesizer()
    @State private var unavailable = false
    @Environment(\.visualBlock) private var block
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: phrase).font(.headline)
            Text(verbatim: cue)
            Button {
                let voices = AVSpeechSynthesisVoice.speechVoices()
                let code = language.lowercased()
                let voice = voices.first { $0.language.lowercased() == code } ??
                    voices.first { $0.language.lowercased().split(separator: "-").first == code.split(separator: "-").first }
                guard let voice else { unavailable = true; return }
                unavailable = false
                speaker.stopSpeaking(at: .immediate)
                let line = AVSpeechUtterance(string: phrase)
                line.voice = voice
                speaker.speak(line)
            } label: { Label("Listen", systemImage: "speaker.wave.2") }.buttonStyle(.bordered).disabled(block.live)
            if unavailable { Text("Local voice unavailable").font(.footnote) }
        }.onDisappear { speaker.stopSpeaking(at: .immediate) }
    }
}

@OpenUIName("Video")
@OpenUIComponent
struct CWVideo: View {
    var title: String
    var source: String?
    var seconds: [Double]?
    var transcript: String?
    @State private var choosing = false
    @State private var player: AVPlayer? = nil
    @State private var access: URL? = nil
    @State private var failed = false
    @Environment(\.visualBlock) private var block

    private func close() {
        player?.pause()
        player = nil
        access?.stopAccessingSecurityScopedResource()
        access = nil
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: title).font(.headline)
            if let player { VideoPlayer(player: player).frame(height: 220) }
            Button("Choose local video") { choosing = true }.buttonStyle(.bordered).disabled(block.live)
            CodeLink(url: source, label: "Open video")
            if failed { Text("Playback unavailable") }
            VisualFlow {
                ForEach((seconds ?? []).filter { (0...864000).contains($0) }, id: \.self) { t in
                    Button(String(format: "%d:%02d", Int(t)/60, Int(t)%60)) {
                        player?.seek(to: CMTime(seconds: t, preferredTimescale: 600))
                    }.disabled(player == nil || block.live)
                }
            }
            if let transcript { DisclosureGroup("Transcript") { Text(verbatim: transcript) } }
        }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.movie]) { result in
            guard let url = try? result.get(), url.isFileURL else { failed = true; return }
            close()
            if url.startAccessingSecurityScopedResource() { access = url }
            failed = false
            let loaded = AVPlayer(url: url)
            player = loaded
            Task { @MainActor in
                let playable = try? await loaded.currentItem?.asset.load(.isPlayable)
                if player === loaded && playable != true { failed = true; close() }
            }
        }
        .onDisappear { close() }
    }
}
