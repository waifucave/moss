import AVFoundation
import AVKit
import SwiftUI

/// A picture or a film to show whole. `id` is the one its place in the page carries (`zoomSource`): it grows out of it and goes back into it.
struct ZoomedFile: Identifiable {
    let id: String, name: String, film: Bool
    /// What stands in its place already: shown at once, until the file itself is here.
    let preview: @MainActor () -> UIImage?
    /// Brings that where it isn't there yet: for one the person swipes to that was never in sight.
    var look: (@MainActor () async -> UIImage?)?
    /// Who gets it and by what it is told there, for how far it is and why it doesn't come; none for a file that is on this device.
    var kept: KeptFiles?
    var key = ""
    var sound = false
    let fetch: @MainActor () async -> URL?

    enum Kind { case picture, film, sound }
    /// Nil for a file that is neither: it opens as files do.
    static func kind(_ name: String, picture: Bool = false) -> Kind? {
        switch AttachmentSymbol.forName(name) {
        case .film: .film
        case .waveform: .sound
        case .image: picture || (name as NSString).pathExtension.lowercased() != "svg" ? .picture : nil
        default: picture ? .picture : nil
        }
    }
    static func kind(_ file: ChatReplyFile) -> Kind? { kind(file.name, picture: file.picture) }
    /// The place of a reply's file, and the message's row it stands in.
    static func place(_ file: Int, in message: String) -> String { "\(message)/file\(file)" }
    static func place(_ file: ChatReplyFile, in message: ChatMessage) -> String { place(file.n, in: file.of ?? message.rowID) }
    static func row(of place: String) -> String? { place.range(of: "/file", options: .backwards).map { String(place[..<$0.lowerBound]) } }
}

extension ConversationModel {
    /// What a press on a message's file shows whole; nil for one that is neither picture nor film.
    func zooms(_ f: ChatReplyFile, in m: ChatMessage) -> ZoomedFile? {
        guard let kind = ZoomedFile.kind(f) else { return nil }
        let kept = keptFiles
        return ZoomedFile(id: ZoomedFile.place(f, in: m), name: f.name, film: kind != .picture, preview: { f.file.flatMap { kept.small[$0] } ?? f.still },
                          look: { await kept.look(f); return f.file.flatMap { kept.small[$0] } }, kept: kept, key: KeptFiles.key(f, m), sound: kind == .sound) { await self.fetchReplyFile(f, in: m) }
    }
    /// Every picture and film of the conversation, or of the thread that is open, in the order they stand on the page. One that can't be had now is left
    /// out, but for the pressed one.
    func zoomed(from pressed: String) -> [ZoomedFile] {
        (openThread == nil ? PhotoRows.joined(messages) : thread.messages).flatMap { m in
            m.takenBack ? [] : PhotoRows.standing(m).filter { !keptFiles.shut($0) || ZoomedFile.place($0, in: m) == pressed }.compactMap { zooms($0, in: m) }
        }
    }
}

extension ChatReplyFile {
    /// Its small picture, if it has one: a picture's own, or a still of a film.
    var still: UIImage? { preview.flatMap { Data(base64Encoded: $0) }.flatMap(UIImage.init(data:)) }
}

/// What a page shows whole now, for everything on the page that can open it.
@MainActor @Observable final class FileZoom {
    /// The one the person looks at: another as they swipe on.
    private(set) var shown: ZoomedFile?
    /// The place it goes back into; it stays while it goes.
    private(set) var place = ""
    @ObservationIgnored private(set) var row = ZoomRow()
    /// Where on the page each stands, as far as the page has it laid out.
    @ObservationIgnored fileprivate var places: [String: ViewPlace] = [:]

    func show(_ file: ZoomedFile, in row: ZoomRow = ZoomRow()) { self.row = row; place = file.id; shown = file }
    func close() { shown = nil }
    /// The person stands on another one: the page goes to its place, so that it goes back there.
    func turned(to file: ZoomedFile) {
        guard shown != nil, shown?.id != file.id else { return }
        shown = file; place = file.id
        Task {
            if places[file.id]?.view == nil {
                await row.bring?(file)
                for _ in 0..<3 where places[file.id]?.view == nil { await FrameClock.presented() }
            }
            guard place == file.id, let view = places[file.id]?.view else { return }
            if let end = Self.bring(view) { row.moved?(end) }
        }
    }
    /// Into sight in every list it stands in. Nil: none of them had to move; else whether the page stands at its end now.
    private static func bring(_ view: UIView) -> Bool? {
        var end: Bool?, up = view.superview
        while let at = up {
            if let list = at as? UIScrollView, list.isScrollEnabled {
                let before = list.contentOffset
                list.scrollRectToVisible(view.convert(view.bounds, to: list).insetBy(dx: -12, dy: -24), animated: false)
                if abs(list.contentOffset.y - before.y) > 1 { end = list.contentOffset.y + list.bounds.height - list.adjustedContentInset.bottom >= list.contentSize.height - 24 }
            }
            up = at.superview
        }
        return end
    }
}

extension EnvironmentValues {
    @Entry var fileZoom: FileZoom?
    @Entry var zoomSpace: Namespace.ID?
}

extension View {
    /// Pictures and films of this page open over the whole screen with the system's own zoom: out of their place, and back into it by the
    /// cross, a drag down or a pinch. A swipe goes on to the next one of the page, which then goes back into its own.
    func zoomsFiles(_ zoom: FileZoom) -> some View { modifier(ZoomsFiles(zoom: zoom)) }
    /// Where a picture or a film stands.
    func zoomSource(_ id: String, radius: CGFloat) -> some View { modifier(ZoomSource(id: id, radius: radius)) }
}

private struct ZoomsFiles: ViewModifier {
    let zoom: FileZoom
    @Namespace private var space
    func body(content: Content) -> some View {
        content.environment(\.fileZoom, zoom).environment(\.zoomSpace, space)
            .fullScreenCover(isPresented: Binding(get: { zoom.shown != nil }, set: { if !$0 { zoom.close() } })) { ZoomCover(zoom: zoom, space: space) }
    }
}
/// (A view of its own: the place it goes back into changes while it is open.)
private struct ZoomCover: View {
    let zoom: FileZoom, space: Namespace.ID
    var body: some View { ZoomedFiles(zoom: zoom).navigationTransition(.zoom(sourceID: zoom.place, in: space)) }
}

private struct ZoomSource: ViewModifier {
    let id: String, radius: CGFloat
    @Environment(\.zoomSpace) private var space
    @Environment(\.fileZoom) private var zoom
    @State private var place = ViewPlace()
    func body(content: Content) -> some View {
        if let space {
            content.matchedTransitionSource(id: id, in: space) { $0.clipShape(.rect(cornerRadius: radius, style: .continuous)) }
                .background { PlaceReader(place: place).accessibilityHidden(true) }
                .onChange(of: id, initial: true) { old, now in
                    if old != now, zoom?.places[old] === place { zoom?.places[old] = nil }
                    zoom?.places[now] = place
                }
                .onDisappear { if zoom?.places[id] === place { zoom?.places[id] = nil } }
        } else { content }
    }
}

/// The sign on a film's picture.
struct PlaySign: View {
    var side: CGFloat = 52
    var body: some View {
        MossGlyph(.play, size: side * 0.42).dynamicTypeSize(...ComposerMetrics.iconCap).foregroundStyle(.white).frame(width: side, height: side)
            .background(.black.opacity(0.45), in: .circle).accessibilityHidden(true)
    }
}

/// The one that is shown and those beside it, with the cross, the share sign and a film's bar over them.
private struct ZoomedFiles: View {
    let zoom: FileZoom
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @State private var pager: ZoomPager
    /// A press leaves the picture or the film alone on black.
    @State private var alone = false
    init(zoom: FileZoom) { self.zoom = zoom; _pager = State(initialValue: ZoomPager(zoom)) }

    var body: some View {
        ZStack {
            (alone ? Color.black : Color(uiColor: .systemBackground)).ignoresSafeArea()
            ZoomPages(zoom: zoom, row: zoom.row.files().map(\.id), pager: pager) { press() }.ignoresSafeArea()
        }
        .overlay(alignment: .top) { bar.opacity(alone ? 0 : 1).allowsHitTesting(!alone) }
        .overlay(alignment: .bottom) { if let playing = pager.now?.playing { FilmBar(film: playing).opacity(alone ? 0 : 1).allowsHitTesting(!alone) } }
        .background { arrows }
        .statusBarHidden(alone)
        .animation(.easeOut(duration: 0.2), value: alone)
        .accessibilityAction(.escape) { dismiss() }
        // Before a very large one comes over mobile data the person is asked over the picture.
        .modifier(AsksBeforeLarge(kept: zoom.shown?.kept) { pager.now?.refuse() })
    }
    /// (With the screen reader the cross and the film's bar stay: what isn't seen can't be pressed for.)
    private func press() { if !voiceOver { alone.toggle() } }

    private var bar: some View {
        HStack {
            Button { dismiss() } label: { sign(.close) }.keyboardShortcut(.cancelAction).accessibilityLabel("Close").accessibilityIdentifier("zoom-close")
            Spacer()
            if let url = pager.now?.url { ShareLink(item: url) { sign(.share) }.accessibilityLabel("Share").accessibilityIdentifier("zoom-share") }
        }
        .buttonStyle(.plain).padding(.horizontal, 16).padding(.vertical, 6)
    }
    private func sign(_ icon: MossIcon) -> some View {
        MossGlyph(icon, size: 22).foregroundStyle(Color.primary).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 44, height: 44).glassEffect(.regular.interactive(), in: .circle).contentShape(.circle)
    }
    /// A keyboard's arrows.
    private var arrows: some View {
        HStack {
            Button("Previous") { pager.turn(-1) }.keyboardShortcut(.leftArrow, modifiers: [])
            Button("Next") { pager.turn(1) }.keyboardShortcut(.rightArrow, modifiers: [])
        }
        .opacity(0).accessibilityHidden(true).allowsHitTesting(false)
    }
}

/// A film that plays: where it is, how long it is.
@MainActor @Observable final class Film {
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
    /// It was told to play and waits for the sound or its beginning: that it stands still says nothing yet.
    @ObservationIgnored private var starting = false
    /// It has the phone's sound.
    @ObservationIgnored private var sounds = false

    /// Whether this phone can play what is in the file: its ending promises nothing.
    static func plays(_ url: URL) async -> Bool { (try? await AVURLAsset(url: url).load(.isPlayable)) == true }

    let soundOnly: Bool
    init(_ url: URL, soundOnly: Bool = false) {
        self.soundOnly = soundOnly
        player = AVPlayer(url: url)
        player.allowsExternalPlayback = true
        player.audiovisualBackgroundPlaybackPolicy = .continuesIfPossible
    }

    func begin() {
        clock = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 20), queue: .main) { [weak self] time in
            MainActor.assumeIsolated {
                guard let self, !self.held else { return }
                self.at = time.seconds
                if !self.starting { self.runs = self.player.rate > 0 }
            }
        }
        // The clock's last word comes while it still runs: that it is over is told apart.
        ending = Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: AVPlayerItem.didPlayToEndTimeNotification, object: self?.player.currentItem).map({ _ in () }) {
                guard let self else { return }
                self.rest()
                self.at = self.length
            }
        }
        Task { if let all = try? await player.currentItem?.asset.load(.duration), all.isNumeric { length = all.seconds } }
        press()
    }
    func press() {
        guard !ended else { return }
        if runs { rest(); return }
        runs = true
        // At its end it begins again, once it is back there: played before, it would end at once.
        let over = length > 0 && at >= length - 0.1
        starting = true
        if over { at = 0; held = true }
        Task {
            guard runs, !ended else { return }
            if !sounds { sounds = true; await FilmSound.take(soundOnly: soundOnly) }
            if over { await player.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero); held = false }
            starting = false
            if runs, !ended { player.play() }
        }
    }
    /// The person swiped on: it stops where it is, and what else played may go on.
    func rest() {
        player.pause(); runs = false; ran = false
        if sounds { sounds = false; FilmSound.giveBack() }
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
        rest()
        if let clock { player.removeTimeObserver(clock) }
        clock = nil
        ending?.cancel()
    }
}

/// The phone's sound for a film, asked for and given back one after the other and never on the main thread: the system can take a second for either,
/// and the page stood still for as long.
private enum FilmSound {
    private static let line = DispatchQueue(label: "film-sound", qos: .userInitiated)
    static func take(soundOnly: Bool) async {
        await withCheckedContinuation { done in
            line.async {
                let session = AVAudioSession.sharedInstance()
                try? session.setCategory(.playback, mode: soundOnly ? .default : .moviePlayback)
                try? session.setActive(true)
                done.resume()
            }
        }
    }
    static func giveBack() {
        line.async { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    }
}

/// AVPlayerLayer supplies the picture only. AVKit owns the route list and the active route indication.
struct PlaybackRoutes: UIViewRepresentable {
    let video: Bool
    func makeUIView(context: Context) -> AVRoutePickerView { Self.picker(video: video) }
    static func picker(video: Bool) -> AVRoutePickerView {
        let picker = AVRoutePickerView()
        picker.prioritizesVideoDevices = video
        picker.tintColor = .label
        picker.activeTintColor = .label
        picker.accessibilityIdentifier = "player-routes"
        return picker
    }
    func updateUIView(_ picker: AVRoutePickerView, context: Context) { picker.prioritizesVideoDevices = video }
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
            .tint(Color.primary).accessibilityLabel(film.soundOnly ? phoneText("Playback position") : phoneText("Place in the film")).accessibilityValue(phoneText("At {0} of {1}", Self.clock(film.at), Self.clock(film.length)))
    }
    private var line: some View {
        HStack(spacing: 12) {
            Button { film.press() } label: { MossGlyph(film.runs ? .pause : .play, size: 22).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 40, height: 44).contentShape(.rect) }
                .buttonStyle(.plain).keyboardShortcut(.space, modifiers: []).accessibilityLabel(phoneText(film.runs ? "Pause" : "Play")).accessibilityIdentifier("film-play")
            Text(Self.clock(film.at)).lineLimit(1).minimumScaleFactor(0.6)
            if letters.isAccessibilitySize { Spacer(minLength: 0) } else { slider }
            Text("-" + Self.clock(max(0, film.length - film.at))).lineLimit(1).minimumScaleFactor(0.6)
            PlaybackRoutes(video: !film.soundOnly).frame(width: 44, height: 44)
        }
    }
    private static func clock(_ seconds: Double) -> String {
        let all = Int(seconds.rounded(.down))
        return "\(all / 60):" + String(format: "%02d", all % 60)
    }
}

/// The film itself.
struct FilmPicture: UIViewRepresentable {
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
struct PinchedPicture: UIViewRepresentable {
    let image: UIImage, name: String
    /// Whether the person stands on it: swiped away it is whole again.
    let stands: Bool
    /// What the screen reader offers beside it: the next one, the one before.
    let turns: [(String, () -> Void)]
    let onPress: () -> Void

    func makeUIView(context: Context) -> Page { Page() }
    func updateUIView(_ page: Page, context: Context) {
        page.onPress = onPress
        page.show(image)
        if !stands, page.zoomScale != 1 { page.zoomScale = 1 }
        page.picture.accessibilityLabel = phoneText("Picture: ") + name
        page.picture.accessibilityCustomActions = turns.map { name, turn in UIAccessibilityCustomAction(name: name) { _ in turn(); return true } }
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
