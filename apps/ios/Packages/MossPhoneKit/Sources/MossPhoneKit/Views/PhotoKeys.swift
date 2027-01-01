import PhotosUI
import SwiftUI
import UIKit

/// The photos in the keyboard's place on an iPhone: which conversation has them, and how high they stand. The tab row and the pages ask
/// this too, as they make room for the keyboard.
@MainActor @Observable
final class PhotoKeys {
    static let shared = PhotoKeys()
    /// Only an iPhone's keyboard is a place for them; an iPad keeps the system's own sheet.
    static var fits: Bool { UIDevice.current.userInterfaceIdiom == .phone }

    private(set) var owner: ObjectIdentifier?
    /// Said too, as the keyboard says it: the tab row once missed the change and stayed under the photos.
    static let changed = Notification.Name("moss.photos.changed")
    static let resized = Notification.Name("moss.photos.resized")
    var open: Bool { owner != nil }
    func has(_ model: ConversationModel) -> Bool { owner == ObjectIdentifier(model) }
    func show(for model: ConversationModel) {
        if !measured { height = Self.usual }
        turn(to: ObjectIdentifier(model))
    }
    func close() { turn(to: nil) }
    /// Another conversation comes up over the one that has them, or in its place.
    func close(unless model: ConversationModel) { if open, !has(model) { close() } }
    private func turn(to next: ObjectIdentifier?) {
        guard owner != next else { return }
        owner = next
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }

    /// As high as the keyboard was the last time it stood here.
    private(set) var height: CGFloat = 336
    private var measured = false
    /// The keyboard's usual height, until it has stood here: lower on a phone with a Home button.
    private static var usual: CGFloat { roundScreen ? 336 : 260 }
    /// A phone without a Home button: its screen has round corners.
    static var roundScreen: Bool {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        return windows.isEmpty || windows.contains { $0.safeAreaInsets.bottom > 0 }
    }
    /// The keys on the screen are up, whoever writes.
    private(set) var keysUp = false
    private init() {
        let center = NotificationCenter.default
        center.addObserver(forName: UIResponder.keyboardDidShowNotification, object: nil, queue: .main) { [weak self] note in
            guard let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect, end.height > 200 else { return }
            // Not the lower one of a phone that lies on its side for a computer's screen.
            MainActor.assumeIsolated { if let self, !PhoneOrientation.turnedForScreen { self.measured = true; if self.height != end.height { self.height = end.height } } }
        }
        center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { [weak self] note in
            let brings = MainActor.assumeIsolated { AttachedKeyboard.bringsKeys(note) }
            MainActor.assumeIsolated { self?.keysUp = brings }
        }
        center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.keysUp = false } }
    }
}

extension EnvironmentValues {
    /// How high the bar over the conversation is by itself. (Not where it ends: that the photos themselves can move.)
    @Entry var chatHead: CGFloat = 0
}

/// Apple's own photo picker in the keyboard's place: a card with a message's corners at its top and the phone's own at its foot. A press puts a photo in the message box, another
/// takes it out. Pulled up at its handle it shows more, pulled down it goes.
struct PhotoPanel: View {
    let picked: [PickedPhoto]
    /// How many of the message's pictures can come from here.
    let most: Int
    /// What is picked now; says back what of it is taken.
    let pick: ([PickedPhoto]) -> [PickedPhoto]
    /// Whose picture it is that the picker names.
    let photo: (String, NSItemProvider) -> PickedPhoto
    /// The checks of the picked ones and the picker's own button: the bot's colour.
    let tint: Color
    /// How high the message box over it stands, with what it carries: pulled up, the photos leave it its room.
    let box: CGFloat
    /// A word is looked for: the keys are up under the photos.
    @Binding var looks: Bool
    let camera: (() -> Void)?
    let close: () -> Void

    @Environment(\.pageBounds) private var bounds
    @Environment(\.chatHead) private var head
    @Environment(\.dynamicTypeSize) private var letters
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var pulled = false
    /// How far the handle is pulled up now.
    @State private var pull: CGFloat = 0
    /// What is looked for; none: no search.
    @State private var search: String?
    /// As high as it goes: pulled up, or for as long as there is a search, whose keys take the lower part.
    private var tall: Bool { pulled || search != nil }
    @FocusState private var writing: Bool
    /// The words that are looked for, where there are any.
    private var words: String? { search.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 } }
    /// Apple's picker keeps what it found when it is told to look for nothing: after a search another one takes its place.
    @State private var searches = 0
    @State private var ready = false
    /// How high the page is without the keys: a search brings them up, and the page's own measure may shrink for them.
    @State private var room: CGFloat = 0
    /// The phone's own corner, less the gap to it, so both run side by side. A screen with square corners has none to run beside: as at the top.
    @State private var cornerAtFoot: CGFloat = PhotoKeys.roundScreen ? 48 : ChatRhythm.radius
    /// How high the keys stand that a search brought up: with a keyboard attached only its row of suggestions.
    @State private var lower: CGFloat?
    private var underKeys: CGFloat { writing ? lower ?? keys.height : 0 }
    @AccessibilityFocusState private var heard: Bool
    private let keys = PhotoKeys.shared
    private static let gap: CGFloat = 7
    private var motion: Animation? { still || Motion.stillForTests ? nil : .smooth(duration: 0.3) }

    /// Up to under the message box, which stands under the conversation's own bar.
    private var free: CGFloat { (room > 0 ? room : 760) - (letters.isAccessibilitySize ? max(96, head) : 96) - box }
    /// Where there is little room (the smallest phone, the largest letters, pictures in the message) the strip of the chat that always stays over the box counts too: else the card's foot goes off the screen.
    private var fits: CGFloat { free < 236 ? max(120, free - 36) : free }
    /// As high as the keyboard. Where large letters leave less room the photos give way, never the message box.
    private var low: CGFloat { min(keys.height, fits) }
    /// While a word is written there is always a strip of photos and the word's field over the keys.
    private var highest: CGFloat { max(low, fits, writing ? underKeys + 80 : 0) }
    private var height: CGFloat { min(highest, max(low * 0.5, (tall ? highest : low) + pull)) }

    var body: some View {
        SystemPhotos(picked: picked, ready: $ready, most: most, pick: pick, photo: photo, tint: mark, tall: tall, search: words, again: searches > 0, narrow: letters.isAccessibilitySize && bounds.width < 388)
            .id(searches)
            .tint(tint)
            .opacity(ready ? 1 : 0).overlay { if !ready { ProgressView() } }
            .animation(motion, value: ready)
            // What is found stands over the keys.
            .padding(.bottom, max(0, underKeys - Self.gap))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.cardGround)
            .overlay(alignment: .top) { handle }
            .overlay(alignment: .topLeading) { circle(.close, phoneText("Close photos"), size: 40, close).accessibilityFocused($heard).padding(14).accessibilitySortPriority(1) }
            .overlay(alignment: .bottom) { foot }
            .clipShape(UnevenRoundedRectangle(topLeadingRadius: ChatRhythm.radius, bottomLeadingRadius: cornerAtFoot, bottomTrailingRadius: cornerAtFoot, topTrailingRadius: ChatRhythm.radius, style: .continuous))
            .onGeometryChange(for: CGFloat.self) { $0.concentricCornerRadii?.bottomLeading ?? 0 } action: { if $0 > 0 { cornerAtFoot = $0 } }
            .padding(.horizontal, Self.gap).padding(.bottom, Self.gap)
            .frame(height: height)
            .onChange(of: bounds.size, initial: true) { was, now in if was.width != now.width || now.height > room { room = now.height } }
            .onChange(of: words) { was, now in if was != nil, now == nil { ready = false; searches += 1 } }
            // The chat's end goes along with the card's top.
            .onChange(of: writing, initial: true) { looks = writing }
            .onChange(of: tall) { NotificationCenter.default.post(name: PhotoKeys.resized, object: nil) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { note in
                if writing { lower = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect)?.height }
            }
            .accessibilityElement(children: .contain).accessibilityIdentifier("photo-panel")
            .accessibilityAction(.escape, close)
            // VoiceOver goes to what came up.
            .task { try? await Task.sleep(for: .milliseconds(500)); heard = true }
    }

    /// The colour as a fixed one: the system's own blue counts as none given for Apple's picker, which then takes the app's accent.
    private var mark: UIColor { UIColor(cgColor: UIColor(tint).resolvedColor(with: UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)).cgColor) }
    private func turn() { withAnimation(motion) { if tall { pulled = false; writing = false; search = nil } else { pulled = true } } }

    private var handle: some View {
        Capsule().fill(.white).frame(width: 52, height: 5).shadow(color: .black.opacity(0.35), radius: 3)
            .padding(.top, 7).frame(width: 150, height: 44, alignment: .top).contentShape(.rect)
            // A press on the handle itself is never the photo's under it. Apple's picker runs outside the app and takes every touch where the app draws nothing: so a breath of the card's own colour.
            .overlay(alignment: .top) {
                Button(action: turn) { Theme.cardGround.opacity(0.01).frame(width: 76, height: 44).contentShape(.rect) }.buttonStyle(.plain)
                    .accessibilityLabel(tall ? phoneText("Show fewer photos") : phoneText("Show more photos")).accessibilitySortPriority(1)
            }
            .simultaneousGesture(DragGesture(minimumDistance: 4, coordinateSpace: .global).onChanged { pull = -$0.translation.height }.onEnded { drag in
                let way = -drag.predictedEndTranslation.height
                if !tall, way < -90 { pull = 0; close(); return }
                withAnimation(motion) { if way > 70 { pulled = true } else if way < -70 { pulled = false; writing = false; search = nil }; pull = 0 }
            })
    }

    @ViewBuilder private var foot: some View {
        if search != nil {
            HStack(spacing: 8) {
                HStack(spacing: 10) {
                    MossGlyph(.search, size: 20).dynamicTypeSize(...ComposerMetrics.iconCap).foregroundStyle(.secondary).accessibilityHidden(true)
                    TextField("Search photos", text: Binding(get: { search ?? "" }, set: { if search != nil { search = $0 } })).font(.body).focused($writing).submitLabel(.search)
                        // The largest letters would not fit the field.
                        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                }
                .padding(.horizontal, 16).frame(height: 48).glassEffect(.regular.interactive(), in: .capsule)
                circle(.close, phoneText("End search"), size: 48) { writing = false; withAnimation(motion) { search = nil; pulled = false } }
            }
            // Over the keyboard, which stands over the card's lower part while a word is written.
            .padding(.horizontal, 14).padding(.bottom, writing ? max(14, underKeys - Self.gap + 10) : 14)
            .transition(.opacity)
            .onAppear { writing = true }
        } else {
            HStack {
                if let camera { circle(.camera, phoneText("Camera"), size: 48, camera) }
                Spacer()
                circle(.search, phoneText("Search photos"), size: 48) { withAnimation(motion) { search = "" } }
            }
            .padding(14).transition(.opacity)
        }
    }

    private func circle(_ sign: MossIcon, _ name: String, size: CGFloat, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { MossGlyph(sign, size: size * 0.48).foregroundStyle(.primary).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: size, height: size)
            .contentShape(.circle.inset(by: min(0, (size - 44) / 2))) }
            .buttonStyle(.plain).glassEffect(.regular.interactive(), in: .circle).accessibilityLabel(name)
    }
}

/// Apple's photo picker, set into a page: no bars of its own, each press told at once. It runs outside the app, which gets the picked
/// photos only and asks for no permission.
private struct SystemPhotos: UIViewControllerRepresentable {
    let picked: [PickedPhoto]
    /// It has come up and can be shown.
    @Binding var ready: Bool
    let most: Int
    let pick: ([PickedPhoto]) -> [PickedPhoto]
    let photo: (String, NSItemProvider) -> PickedPhoto
    /// The picker lets one more be pressed than the message takes: that one is refused in words, as a file too many is. (With none, any number could be.)
    private var limit: Int { most + 1 }
    let tint: UIColor
    /// Pulled up. Back at the keyboard's height Apple's picker forgets its three.
    let tall: Bool
    let search: String?
    /// It comes after a search, while the card may still be on its way down.
    let again: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    /// A narrow phone with the largest letters. With such letters of its own Apple's picker goes back from three in a row to five there at the next change of height, once it was told its colour.
    /// So it gets large ones, which only its own words have. The first time it says who sees the photos: that stands in the person's letters, and its checks in the app's colour.
    let narrow: Bool
    func makeUIViewController(context: Context) -> PHPickerViewController {
        // With the library named a photo has an id, and can be taken out from here.
        var c = PHPickerConfiguration(photoLibrary: .shared())
        c.filter = .images
        c.selection = .continuousAndOrdered
        c.selectionLimit = limit
        c.disabledCapabilities = [.search, .collectionNavigation, .stagingArea, .selectionActions]
        c.edgesWithoutContentMargins = .all
        c.preselectedAssetIdentifiers = limit > 1 ? picked.map(\.id) : []
        context.coordinator.sent = picked.map(\.id)
        let p = PHPickerViewController(configuration: c)
        p.delegate = context.coordinator
        p.view.tintColor = tint
        if narrow, UserDefaults.standard.bool(forKey: Coordinator.used) { p.traitOverrides.preferredContentSizeCategory = .extraExtraExtraLarge } else { context.coordinator.plain = narrow }
        context.coordinator.opens(p)
        return p
    }
    func updateUIViewController(_ p: PHPickerViewController, context: Context) {
        let c = context.coordinator
        c.view = self
        if p.view.tintColor != tint { c.tell(p, tint) }
        let gone = c.sent.filter { id in !picked.contains { $0.id == id } }
        if !gone.isEmpty { c.sent.removeAll { gone.contains($0) }; p.deselectAssets(withIdentifiers: gone) }
        if c.tall != tall {
            c.tall = tall
            if !tall { c.lowered(p) }
        }
        if c.search != search || c.most != most {
            c.search = search; c.most = most
            var now = PHPickerConfiguration.Update()
            now.selectionLimit = limit
            now.edgesWithoutContentMargins = .all
            now.searchText = search.map { PHPickerSearchText($0) }
            p.updatePicker(using: now)
        }
    }

    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        var view: SystemPhotos
        /// What the picker shows as picked.
        var sent: [String] = []
        var search: String?
        var most: Int
        var tall = false
        /// How long a step takes here: a phone that is slow to bring the picker up is slow in the rest too.
        private var pause = Duration.milliseconds(500)
        /// The picker's view shows by what it holds that it has come up: within a moment on a phone, after ten seconds on a busy machine. Before that it hears nothing. Then it is made to
        /// show three in a row, and shown. (One that hasn't come after fifteen seconds is shown as it is: it says itself that it loads, or what is wrong.)
        func opens(_ p: PHPickerViewController) {
            Task { [weak p] in
                func deep(_ v: UIView) -> Int { 1 + (v.subviews.map(deep).max() ?? 0) }
                let began = ContinuousClock.now
                while true {
                    guard let p else { return }
                    if deep(p.view) > 2 { break }
                    if ContinuousClock.now - began > .seconds(15) { view.ready = true }
                    try? await Task.sleep(for: .milliseconds(40))
                }
                let slow = (ContinuousClock.now - began) / 6
                pause = min(.milliseconds(1500), max(pause, slow))
                try? await Task.sleep(for: min(pause, max(.milliseconds(view.again ? 450 : 250), slow)))
                await three(p, known: (p?.view.bounds.width ?? 0) >= 388 && UserDefaults.standard.bool(forKey: Self.used))
                view.ready = true
            }
        }
        /// The colour of its checks. The picker runs outside the app, and a view's colour goes over to there only along with a change of its traits: so one of our own that says nothing changes too.
        func tell(_ p: PHPickerViewController, _ tint: UIColor) {
            p.view.tintColor = tint
            if plain { return }
            times += 1
            p.traitOverrides[Told.self] = times
            p.updateTraitsIfNeeded()
        }
        /// It isn't told its colour.
        var plain = false
        private var times = 0
        private struct Told: UITraitDefinition { static let defaultValue = 0 }
        /// Lowered it keeps its three or goes back to as many as it likes, once it has its new height.
        func lowered(_ p: PHPickerViewController) {
            guard view.ready else { return }
            Task { [weak p] in
                view.ready = false
                try? await Task.sleep(for: pause)
                // (Pulled up again meanwhile it still has its three.)
                if !tall { await three(p, known: false) }
                view.ready = true
            }
        }
        /// Three photos in a row. It doesn't say how many it shows, and a step that comes while another runs is lost. Where that isn't known it is brought as close as it goes, a single one,
        /// and from there one step back. Known is only that it comes up with five on a phone as wide as the iPhone 17 (measured), once Apple's note about private access was answered.
        private func three(_ p: PHPickerViewController?, known: Bool) async {
            func step(_ go: (PHPickerViewController) -> Void) async {
                if let p { go(p) }
                try? await Task.sleep(for: pause)
            }
            // It listens now. The colour it was told as it came up met no window of its own and is lost, and the same one told again is no news to it: so another comes first.
            if let p { tell(p, view.tint.withAlphaComponent(0.99)) }
            try? await Task.sleep(for: .milliseconds(60))
            if let p { tell(p, view.tint) }
            if known { await step { $0.zoomIn() }; return }
            for _ in 0..<2 { await step { $0.zoomIn() } }
            await step { $0.zoomOut() }
        }
        /// A photo was picked here once: so Apple's note was answered.
        static let used = "photos.used"
        init(_ view: SystemPhotos) { self.view = view; most = view.most }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            let now = results.compactMap { r in r.assetIdentifier.map { view.photo($0, r.itemProvider) } }
            sent = now.map(\.id)
            if !now.isEmpty { UserDefaults.standard.set(true, forKey: Self.used) }
            let taken = Set(view.pick(now).map(\.id)), refused = sent.filter { !taken.contains($0) }
            if !refused.isEmpty { sent.removeAll { refused.contains($0) }; picker.deselectAssets(withIdentifiers: refused) }
        }
    }
}
