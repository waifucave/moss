import AVFoundation
import AVKit
import OpenUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct CodeGalleryFiles: PreferenceKey {
    static let defaultValue: Set<Int> = []
    static func reduce(value: inout Set<Int>, nextValue: () -> Set<Int>) { value.formUnion(nextValue()) }
}

extension EnvironmentValues {
    @Entry var openCodeFile: ((ChatReplyFile) -> Void)? = nil
    @Entry var codeReplyFiles: [ChatReplyFile] = []
}

@OpenUIName("Gallery")
@OpenUIComponent
struct CWGallery: View {
    var pictures: [CWPicture]
    var mode: String?
    @Environment(\.codeReplyFiles) private var files
    @State private var page = 0

    private func match(_ picture: CWPicture) -> ChatReplyFile? {
        let matches = files.filter { $0.picture && $0.state == "ok" && $0.preview != nil && $0.name == picture.file }
        return matches.count == 1 ? matches.first : nil
    }
    var body: some View {
        gallery.preference(key: CodeGalleryFiles.self, value: Set(pictures.compactMap { match($0)?.n }))
    }

    @ViewBuilder private var gallery: some View {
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
        return CodeImage(alt: p.alt, source: p.source, file: match(p))
    }
}

private struct CodeImage: View {
    let alt: String
    let source: String?
    let file: ChatReplyFile?
    @Environment(\.openCodeFile) private var openFile
    private var preview: String? { file?.preview }
    @State private var item: PhotosPickerItem? = nil
    @Environment(\.gifMessage) private var message
    @State private var gif: Data?
    @State private var image: UIImage? = nil
    @State private var expanded = false
    @State private var failed = false

    @ViewBuilder private func picture(_ image: UIImage, full: Bool) -> some View {
        if let gif {
            GIFFrames(id: alt, pixels: full ? 2048 : 800, enabled: full || !expanded, full: full, load: { .bytes(gif) }) { frame in
                Image(uiImage: frame ?? image).resizable().scaledToFit()
            }
        } else if let file, item == nil {
            ReplyGIF(file: file, message: message) { frame in Image(uiImage: frame ?? image).resizable().scaledToFit() }
        } else { Image(uiImage: image).resizable().scaledToFit() }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let image {
                Button {
                    if let file, let openFile, item == nil { openFile(file) } else { expanded = true }
                } label: {
                    picture(image, full: false).frame(maxHeight: 208)
                        .clipShape(RoundedRectangle(cornerRadius: 12)).accessibilityLabel(alt)
                }.buttonStyle(.plain)
                .sheet(isPresented: $expanded) {
                    NavigationStack {
                        picture(image, full: true).accessibilityLabel(alt)
                            .toolbar { Button("Done") { expanded = false } }
                    }
                }
            }
            Text(verbatim: alt).font(.subheadline)
            if image == nil || item != nil {
                PhotosPicker(image == nil ? phoneText("Choose image") : phoneText("Change image"), selection: $item, matching: .images)
            }
            if failed {
                Text("Preview unavailable").font(.footnote)
                if let file, let openFile { Button("Open original") { openFile(file) } }
            }
            if item == nil { CodeLink(url: source) }
        }
        .task(id: item) {
            let bytes: Data?
            if let item { bytes = try? await item.loadTransferable(type: Data.self) }
            else { bytes = preview.flatMap { Data(base64Encoded: $0) } }
            guard !Task.isCancelled else { return }
            gif = bytes.flatMap { GIFInput.matches($0) ? $0 : nil }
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
        let drawings: [String: MossIcon] = ["place": .location, "person": .account, "event": .calendar, "package": .parcel, "code": .code]
        let symbol = drawings[icon ?? ""] ?? .book
        DisclosureGroup {
            VStack(alignment: .leading) { VisualInlineText(text: detail); CodeLink(url: url) }
                .frame(maxWidth: .infinity, alignment: .leading)
        } label: { Label { Text(title) } icon: { MossGlyph(symbol, size: 20) } }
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
            } label: { Label { Text("Listen") } icon: { MossGlyph(.volume, size: 20) } }.buttonStyle(.bordered).disabled(block.live)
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
            CodeLink(url: source, label: phoneText("Open video"))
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
            loaded.allowsExternalPlayback = true
            loaded.audiovisualBackgroundPlaybackPolicy = .continuesIfPossible
            player = loaded
            Task { @MainActor in
                let playable = try? await loaded.currentItem?.asset.load(.isPlayable)
                if player === loaded && playable != true { failed = true; close() }
            }
        }
        .onDisappear { close() }
    }
}
