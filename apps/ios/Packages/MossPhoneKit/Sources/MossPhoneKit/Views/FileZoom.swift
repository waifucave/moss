import AVFoundation
import SwiftUI

/// A picture or a film to show whole. `id` is the one its place in the page carries (`zoomSource`): it grows out of it and goes back into it.
struct ZoomedFile: Identifiable {
    let id: String, name: String, film: Bool
    /// What stands in its place already: shown at once, until the file itself is here.
    let preview: UIImage?
    /// Who gets it and by what it is told there, for how far it is and why it doesn't come; none for a file that is on this device.
    var kept: KeptFiles?
    var key = ""
    let fetch: @MainActor () async -> URL?

    enum Kind { case picture, film }
    /// Nil for a file that is neither: it opens as files do.
    static func kind(_ name: String, picture: Bool = false) -> Kind? {
        switch AttachmentSymbol.forName(name) {
        case .film: .film
        case .image: picture || (name as NSString).pathExtension.lowercased() != "svg" ? .picture : nil
        default: picture ? .picture : nil
        }
    }
    static func kind(_ file: ChatReplyFile) -> Kind? { kind(file.name, picture: file.picture) }
    /// The place of a reply's file.
    static func place(_ file: Int, in message: String) -> String { "\(message)/file\(file)" }
}

extension ChatReplyFile {
    /// Its small picture, if it has one: a picture's own, or a still of a film.
    var still: UIImage? { preview.flatMap { Data(base64Encoded: $0) }.flatMap(UIImage.init(data:)) }
}

/// What a page shows whole now, for everything on the page that can open it.
@MainActor @Observable final class FileZoom {
    var shown: ZoomedFile?
}

extension EnvironmentValues {
    @Entry var fileZoom: FileZoom?
    @Entry var zoomSpace: Namespace.ID?
}

extension View {
    /// Pictures and films of this page open over the whole screen with the system's own zoom: out of their place, and back into it by the
    /// cross, a drag down or a pinch.
    func zoomsFiles(_ zoom: FileZoom) -> some View { modifier(ZoomsFiles(zoom: zoom)) }
    /// Where a picture or a film stands.
    func zoomSource(_ id: String, radius: CGFloat) -> some View { modifier(ZoomSource(id: id, radius: radius)) }
}

private struct ZoomsFiles: ViewModifier {
    @Bindable var zoom: FileZoom
    @Namespace private var space
    func body(content: Content) -> some View {
        content.environment(\.fileZoom, zoom).environment(\.zoomSpace, space)
            .fullScreenCover(item: $zoom.shown) { file in
                ZoomedPage(file: file).navigationTransition(.zoom(sourceID: file.id, in: space))
            }
    }
}

private struct ZoomSource: ViewModifier {
    let id: String, radius: CGFloat
    @Environment(\.zoomSpace) private var space
    func body(content: Content) -> some View {
        if let space {
            content.matchedTransitionSource(id: id, in: space) { $0.clipShape(.rect(cornerRadius: radius, style: .continuous)) }
        } else { content }
    }
}

/// The sign on a film's picture.
struct PlaySign: View {
    var side: CGFloat = 52
    var body: some View {
        MossGlyph(.play, size: side * 0.42).foregroundStyle(.white).frame(width: side, height: side)
            .background(.black.opacity(0.45), in: .circle).accessibilityHidden(true)
    }
}

private struct ZoomedPage: View {
    let file: ZoomedFile
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @State private var url: URL?
    @State private var whole: UIImage?
    @State private var playing: Film?
    @State private var lost = false
    /// A press leaves the picture or the film alone on black.
    @State private var alone = false

    var body: some View {
        ZStack {
            (alone ? Color.black : Color(uiColor: .systemBackground)).ignoresSafeArea()
            if file.film { film } else { picture }
        }
        .overlay(alignment: .top) { bar.opacity(alone ? 0 : 1).allowsHitTesting(!alone) }
        .overlay(alignment: .bottom) { if let playing { FilmBar(film: playing).opacity(alone ? 0 : 1).allowsHitTesting(!alone) } }
        .statusBarHidden(alone)
        .animation(.easeOut(duration: 0.2), value: alone)
        .task { await read() }
        .onDisappear { playing?.end() }
        .accessibilityAction(.escape) { dismiss() }
        .modifier(AsksOverZoom(kept: file.kept) { dismiss() })
    }
    /// (With the screen reader the cross and the film's bar stay: what isn't seen can't be pressed for.)
    private func press() { if !voiceOver { alone.toggle() } }

    private var bar: some View {
        HStack {
            Button { dismiss() } label: { sign(.close) }.keyboardShortcut(.cancelAction).accessibilityLabel("Close").accessibilityIdentifier("zoom-close")
            Spacer()
            if let url { ShareLink(item: url) { sign(.share) }.accessibilityLabel("Share").accessibilityIdentifier("zoom-share") }
        }
        .buttonStyle(.plain).padding(.horizontal, 16).padding(.vertical, 6)
    }
    private func sign(_ icon: MossIcon) -> some View {
        MossGlyph(icon, size: 22).foregroundStyle(Color.primary).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 44, height: 44).glassEffect(.regular.interactive(), in: .circle).contentShape(.circle)
    }

    @ViewBuilder private var picture: some View {
        if let image = whole ?? file.preview {
            PinchedPicture(image: image, name: file.name) { press() }.ignoresSafeArea()
        } else { waiting }
    }
    @ViewBuilder private var film: some View {
        if let playing {
            FilmPicture(player: playing.player).ignoresSafeArea().contentShape(.rect).onTapGesture { press() }
                .accessibilityElement().accessibilityLabel(phoneText("Film: ") + file.name)
        }
        else if let still = file.preview {
            Image(uiImage: still).resizable().scaledToFit().overlay { if lost { gone.padding(12).background(.black.opacity(0.6), in: .capsule).foregroundStyle(.white) } else { waits.tint(.white).padding(14).background(.black.opacity(0.45), in: .circle).foregroundStyle(.white).environment(\.colorScheme, .dark) } }
                .frame(maxWidth: .infinity, maxHeight: .infinity).ignoresSafeArea()
        } else { waiting }
    }
    @ViewBuilder private var waiting: some View { if lost { gone.foregroundStyle(Theme.subtle) } else { waits } }
    private var gone: some View { Text(verbatim: file.kept?.refused[file.key] ?? phoneText("Your environment can’t be reached right now.")).font(.subheadline).multilineTextAlignment(.center) }
    /// How far it is, as its card says it.
    @ViewBuilder private var waits: some View { if let coming = file.kept?.coming[file.key], coming.size != nil { FetchRing(coming: coming) } else { ProgressView() } }

    private func read() async {
        guard url == nil else { return }
        guard let here = await file.fetch() else { lost = true; return }
        if file.film {
            let film = Film(here)
            playing = film
            film.begin()
        } else {
            whole = await Task.detached { UIImage(contentsOfFile: here.path)?.preparingForDisplay() }.value
            lost = whole == nil && file.preview == nil
        }
        url = here
    }
}

/// A film that plays: where it is, how long it is.
@MainActor @Observable private final class Film {
    let player: AVPlayer
    private(set) var runs = false
    private(set) var length = 0.0
    var at = 0.0
    /// The person holds the slider: the film waits, and goes on from there if it ran.
    @ObservationIgnored private var ran = false
    @ObservationIgnored private var held = false
    @ObservationIgnored private var clock: Any?
    @ObservationIgnored private var ending: Task<Void, Never>?
    @ObservationIgnored private var ended = false

    init(_ url: URL) { player = AVPlayer(url: url) }

    func begin() {
        clock = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 20), queue: .main) { [weak self] time in
            MainActor.assumeIsolated {
                guard let self, !self.held else { return }
                self.at = time.seconds
                self.runs = self.player.rate > 0
            }
        }
        // The clock's last word comes while it still runs: that it is over is told apart.
        ending = Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: AVPlayerItem.didPlayToEndTimeNotification, object: self?.player.currentItem).map({ _ in () }) {
                guard let self else { return }
                self.runs = false
                self.at = self.length
            }
        }
        Task { if let all = try? await player.currentItem?.asset.load(.duration), all.isNumeric { length = all.seconds } }
        Task {
            await FilmSound.take()
            if !ended, !runs { press() }
        }
    }
    func press() {
        if runs { player.pause(); runs = false; return }
        runs = true
        guard length > 0, at >= length - 0.1 else { return player.play() }
        // At its end it begins again, once it is back there: played before, it would end at once.
        at = 0
        held = true
        Task { await player.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero); held = false; if runs { player.play() } }
    }
    func hold(_ holds: Bool) {
        held = holds
        if holds { ran = runs; player.pause() } else if ran { player.play() }
    }
    func go(to second: Double) {
        at = second
        player.seek(to: CMTime(seconds: second, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }
    func end() {
        ended = true
        player.pause()
        if let clock { player.removeTimeObserver(clock) }
        clock = nil
        ending?.cancel()
        FilmSound.giveBack()
    }
}

/// The phone's sound for a film, asked for and given back one after the other and never on the main thread: the system can take a second for either,
/// and the page stood still for as long.
private enum FilmSound {
    private static let line = DispatchQueue(label: "film-sound", qos: .userInitiated)
    static func take() async {
        await withCheckedContinuation { done in
            line.async { try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback); done.resume() }
        }
    }
    static func giveBack() {
        line.async { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    }
}

/// At a film's foot: play or pause, where it is, and how much is left.
private struct FilmBar: View {
    @Bindable var film: Film
    @Environment(\.dynamicTypeSize) private var letters
    var body: some View {
        VStack(spacing: 0) {
            // (With the largest letters the times would leave the slider no room: it has a line of its own.)
            if letters.isAccessibilitySize { slider.padding(.leading, 8).padding(.top, 10) }
            line
        }
        .font(.footnote.monospacedDigit()).foregroundStyle(Color.primary)
        .padding(.leading, 10).padding(.trailing, 18).padding(.vertical, 4).frame(minHeight: 52)
        .glassEffect(.regular, in: letters.isAccessibilitySize ? AnyShape(.rect(cornerRadius: 30, style: .continuous)) : AnyShape(.capsule))
        .frame(maxWidth: 560).padding(.horizontal, 16).padding(.bottom, 8)
    }
    private var slider: some View {
        Slider(value: Binding(get: { min(film.at, film.length) }, set: { film.go(to: $0) }), in: 0...max(film.length, 0.1)) { film.hold($0) }
            .tint(Color.primary).accessibilityLabel("Place in the film").accessibilityValue(phoneText("At {0} of {1}", Self.clock(film.at), Self.clock(film.length)))
    }
    private var line: some View {
        HStack(spacing: 12) {
            Button { film.press() } label: { MossGlyph(film.runs ? .pause : .play, size: 22).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 40, height: 44).contentShape(.rect) }
                .buttonStyle(.plain).keyboardShortcut(.space, modifiers: []).accessibilityLabel(phoneText(film.runs ? "Pause" : "Play")).accessibilityIdentifier("film-play")
            Text(Self.clock(film.at))
            if letters.isAccessibilitySize { Spacer(minLength: 0) } else { slider }
            Text("-" + Self.clock(max(0, film.length - film.at)))
        }
    }
    private static func clock(_ seconds: Double) -> String {
        let all = Int(seconds.rounded(.down))
        return "\(all / 60):" + String(format: "%02d", all % 60)
    }
}

/// The film itself.
private struct FilmPicture: UIViewRepresentable {
    let player: AVPlayer
    final class Page: UIView {
        override static var layerClass: AnyClass { AVPlayerLayer.self }
    }
    func makeUIView(context: Context) -> Page {
        let page = Page()
        (page.layer as? AVPlayerLayer)?.player = player
        return page
    }
    func updateUIView(_ page: Page, context: Context) {}
}

/// A picture that two fingers or a double press make bigger.
private struct PinchedPicture: UIViewRepresentable {
    let image: UIImage, name: String
    let onPress: () -> Void

    func makeUIView(context: Context) -> Page { Page() }
    func updateUIView(_ page: Page, context: Context) {
        page.onPress = onPress
        page.show(image)
        page.picture.accessibilityLabel = phoneText("Picture: ") + name
    }

    final class Page: UIScrollView, UIScrollViewDelegate {
        let picture = UIImageView()
        var onPress: (() -> Void)?
        private var fitted: CGSize = .zero

        init() {
            super.init(frame: .zero)
            delegate = self
            maximumZoomScale = 5
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            contentInsetAdjustmentBehavior = .never
            // Whole, it doesn't scroll: the drag down is the system's, and takes it back to its place.
            isScrollEnabled = false
            picture.isAccessibilityElement = true
            picture.accessibilityTraits = .image
            addSubview(picture)
            let twice = UITapGestureRecognizer(target: self, action: #selector(bigger)), once = UITapGestureRecognizer(target: self, action: #selector(press))
            twice.numberOfTapsRequired = 2
            once.require(toFail: twice)
            addGestureRecognizer(twice)
            addGestureRecognizer(once)
        }
        required init?(coder: NSCoder) { nil }

        func show(_ image: UIImage) {
            guard picture.image !== image else { return }
            let before = picture.image?.size
            picture.image = image
            // The file itself in its preview's place: nothing moves.
            if let before, abs(before.width / max(1, before.height) - image.size.width / max(1, image.size.height)) < 0.02 { return }
            fitted = .zero
            setNeedsLayout()
        }
        override func layoutSubviews() {
            super.layoutSubviews()
            if let size = picture.image?.size, size.width > 0, size.height > 0, bounds.width > 0, fitted != bounds.size {
                fitted = bounds.size
                zoomScale = 1
                let by = min(bounds.width / size.width, bounds.height / size.height)
                picture.frame = CGRect(x: 0, y: 0, width: size.width * by, height: size.height * by)
                contentSize = picture.frame.size
            }
            picture.center = CGPoint(x: max(contentSize.width, bounds.width) / 2, y: max(contentSize.height, bounds.height) / 2)
        }
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
        func scrollViewDidZoom(_ scrollView: UIScrollView) { isScrollEnabled = zoomScale > 1.01 }

        @objc private func press() { onPress?() }
        @objc private func bigger(_ tap: UITapGestureRecognizer) {
            guard zoomScale <= 1.01 else { return setZoomScale(1, animated: true) }
            let at = tap.location(in: picture), size = CGSize(width: bounds.width / 2.5, height: bounds.height / 2.5)
            zoom(to: CGRect(x: at.x - size.width / 2, y: at.y - size.height / 2, width: size.width, height: size.height), animated: true)
        }
    }
}

/// Before a very large one comes over mobile data the person is asked over the picture; with a no there is nothing to show.
private struct AsksOverZoom: ViewModifier {
    let kept: KeptFiles?
    let onNo: () -> Void
    func body(content: Content) -> some View { if let kept { content.modifier(AsksBeforeLarge(kept: kept, onNo: onNo)) } else { content } }
}
