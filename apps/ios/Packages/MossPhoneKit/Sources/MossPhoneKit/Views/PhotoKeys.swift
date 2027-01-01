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

    private(set) var owner: ObjectIdentifier? { didSet { NotificationCenter.default.post(name: Self.changed, object: nil) } }
    /// Said too, as the keyboard says it: the tab row once missed the change and stayed under the photos.
    static let changed = Notification.Name("moss.photos.changed")
    static let resized = Notification.Name("moss.photos.resized")
    var open: Bool { owner != nil }
    func has(_ model: ConversationModel) -> Bool { owner == ObjectIdentifier(model) }
    func show(for model: ConversationModel) { owner = ObjectIdentifier(model) }
    func close() { owner = nil }

    /// As high as the keyboard was the last time it stood here.
    private(set) var height: CGFloat = 336
    private init() {
        NotificationCenter.default.addObserver(forName: UIResponder.keyboardDidShowNotification, object: nil, queue: .main) { [weak self] note in
            guard let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect, end.height > 200 else { return }
            MainActor.assumeIsolated { if self?.height != end.height { self?.height = end.height } }
        }
    }
}

/// Apple's own photo picker in the keyboard's place: a card with a message's corners at its top and the phone's own at its foot. A press puts a photo in the message box, another
/// takes it out. Pulled up at its handle it shows more, pulled down it goes.
struct PhotoPanel: View {
    @Binding var picked: [PickedPhoto]
    /// How many more a message can carry.
    let most: Int
    /// The checks of the picked ones and the picker's own button: the bot's colour.
    let tint: Color
    /// How high the message box over it stands: pulled up, the photos leave it its room.
    let box: CGFloat
    let camera: (() -> Void)?
    let close: () -> Void

    @Environment(\.pageBounds) private var bounds
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var pulled = false
    /// How far the handle is pulled up now.
    @State private var pull: CGFloat = 0
    /// What is looked for; none: no search.
    @State private var search: String?
    /// As high as it goes: pulled up, or for as long as there is a search, whose keys take the lower part.
    private var tall: Bool { pulled || search != nil }
    @FocusState private var writing: Bool
    @State private var ready = false
    /// How high the page is without the keys: a search brings them up, and the page's own measure may shrink for them.
    @State private var room: CGFloat = 0
    /// The phone's own corner, less the gap to it, so both run side by side.
    @State private var cornerAtFoot: CGFloat = 48
    private let keys = PhotoKeys.shared
    private static let gap: CGFloat = 7
    private var motion: Animation? { still || Motion.stillForTests ? nil : .smooth(duration: 0.3) }

    /// Up to under the message box, which stands under the conversation's own bar.
    private var highest: CGFloat { max(keys.height, (room > 0 ? room : 760) - 96 - box) }
    private var height: CGFloat { min(highest, max(keys.height * 0.5, (tall ? highest : keys.height) + pull)) }

    var body: some View {
        SystemPhotos(picked: $picked, ready: $ready, most: most, tint: UIColor(tint), tall: tall, search: search.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 })
            .opacity(ready ? 1 : 0).overlay { if !ready { ProgressView() } }
            .animation(motion, value: ready)
            // What is found stands over the keys.
            .padding(.bottom, writing ? max(0, keys.height - Self.gap) : 0)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.cardGround)
            .overlay(alignment: .top) { handle }
            .overlay(alignment: .topLeading) { circle(.close, "Close photos", size: 40, close).padding(14) }
            .overlay(alignment: .bottom) { foot }
            .clipShape(UnevenRoundedRectangle(topLeadingRadius: ChatRhythm.radius, bottomLeadingRadius: cornerAtFoot, bottomTrailingRadius: cornerAtFoot, topTrailingRadius: ChatRhythm.radius, style: .continuous))
            .onGeometryChange(for: CGFloat.self) { $0.concentricCornerRadii?.bottomLeading ?? 0 } action: { if $0 > 0 { cornerAtFoot = $0 } }
            .padding(.horizontal, Self.gap).padding(.bottom, Self.gap)
            .frame(height: height)
            .onChange(of: bounds.size, initial: true) { was, now in if was.width != now.width || now.height > room { room = now.height } }
            // The chat's end goes along with the card's top.
            .onChange(of: tall) { NotificationCenter.default.post(name: PhotoKeys.resized, object: nil) }
            .accessibilityElement(children: .contain).accessibilityIdentifier("photo-panel")
    }

    private var handle: some View {
        Capsule().fill(.white).frame(width: 52, height: 5).shadow(color: .black.opacity(0.35), radius: 3)
            .padding(.top, 7).frame(width: 150, height: 34, alignment: .top).contentShape(.rect)
            .gesture(DragGesture(minimumDistance: 4, coordinateSpace: .global).onChanged { pull = -$0.translation.height }.onEnded { drag in
                let way = -drag.predictedEndTranslation.height
                if !tall, way < -90 { pull = 0; close(); return }
                withAnimation(motion) { if way > 70 { pulled = true } else if way < -70 { pulled = false; writing = false; search = nil }; pull = 0 }
            })
            .accessibilityElement().accessibilityLabel(tall ? "Show fewer photos" : "Show more photos").accessibilityAddTraits(.isButton)
            .accessibilityAction { withAnimation(motion) { if tall { pulled = false; writing = false; search = nil } else { pulled = true } } }
    }

    @ViewBuilder private var foot: some View {
        if search != nil {
            HStack(spacing: 8) {
                HStack(spacing: 10) {
                    MossGlyph(.search, size: 20).foregroundStyle(.secondary).accessibilityHidden(true)
                    TextField("Search photos", text: Binding(get: { search ?? "" }, set: { if search != nil { search = $0 } })).font(.body).focused($writing).submitLabel(.search)
                }
                .padding(.horizontal, 16).frame(height: 48).glassEffect(.regular.interactive(), in: .capsule)
                circle(.close, "End search", size: 48) { writing = false; withAnimation(motion) { search = nil; pulled = false } }
            }
            // Over the keyboard, which stands over the card's lower part while a word is written.
            .padding(.horizontal, 14).padding(.bottom, writing ? keys.height - Self.gap + 10 : 14)
            .transition(.opacity)
            .onAppear { writing = true }
        } else {
            HStack {
                if let camera { circle(.camera, "Camera", size: 48, camera) }
                Spacer()
                circle(.search, "Search photos", size: 48) { withAnimation(motion) { search = "" } }
            }
            .padding(14).transition(.opacity)
        }
    }

    private func circle(_ sign: MossIcon, _ name: String, size: CGFloat, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { MossGlyph(sign, size: size * 0.48).foregroundStyle(.primary).frame(width: size, height: size).contentShape(.circle) }
            .buttonStyle(.plain).glassEffect(.regular.interactive(), in: .circle).accessibilityLabel(name)
    }
}

/// A photo that is picked, and where its picture comes from.
struct PickedPhoto: Hashable {
    let id: String
    let from: NSItemProvider
    static func == (a: Self, b: Self) -> Bool { a.id == b.id }
    func hash(into h: inout Hasher) { h.combine(id) }

    func data() async -> Data? {
        await withCheckedContinuation { done in
            _ = from.loadDataRepresentation(for: .image) { data, _ in done.resume(returning: data) }
        }
    }
}

/// Apple's photo picker, set into a page: no bars of its own, each press told at once. It runs outside the app, which gets the picked
/// photos only and asks for no permission.
private struct SystemPhotos: UIViewControllerRepresentable {
    @Binding var picked: [PickedPhoto]
    /// It has come up and can be shown.
    @Binding var ready: Bool
    let most: Int
    let tint: UIColor
    /// Pulled up. Back at the keyboard's height it sets five in a row again.
    let tall: Bool
    let search: String?

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIViewController(context: Context) -> PHPickerViewController {
        // With the library named a photo has an id, and can be taken out from here.
        var c = PHPickerConfiguration(photoLibrary: .shared())
        c.filter = .images
        c.selection = .continuousAndOrdered
        c.selectionLimit = most
        c.disabledCapabilities = [.search, .collectionNavigation, .stagingArea, .selectionActions]
        c.edgesWithoutContentMargins = .all
        c.preselectedAssetIdentifiers = most > 1 ? picked.map(\.id) : []
        context.coordinator.sent = picked.map(\.id)
        let p = PHPickerViewController(configuration: c)
        p.delegate = context.coordinator
        p.view.tintColor = tint
        context.coordinator.opens(p)
        return p
    }
    func updateUIViewController(_ p: PHPickerViewController, context: Context) {
        let c = context.coordinator
        c.view = self
        if p.view.tintColor != tint { p.view.tintColor = tint }
        let gone = c.sent.filter { id in !picked.contains { $0.id == id } }
        if !gone.isEmpty { c.sent.removeAll { gone.contains($0) }; p.deselectAssets(withIdentifiers: gone) }
        if c.tall != tall {
            c.tall = tall
            if !tall { Task { [weak p] in try? await Task.sleep(for: .milliseconds(420)); p?.zoomIn() } }
        }
        if c.search != search || c.most != most {
            c.search = search; c.most = most
            var now = PHPickerConfiguration.Update()
            now.selectionLimit = most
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
        var tall = false
        var most: Int
        /// At a keyboard's height the picker sets five small photos in a row; once closer it is three. It hears that only when it has come
        /// up, and its view is empty until then. Until Apple's note about private access was answered it has three by itself. After that, or after five seconds whatever it did, it is shown.
        func opens(_ p: PHPickerViewController) {
            Task { [weak p] in
                func deep(_ v: UIView) -> Int { 1 + (v.subviews.map(deep).max() ?? 0) }
                for _ in 0..<125 {
                    try? await Task.sleep(for: .milliseconds(40))
                    guard let p else { return }
                    if deep(p.view) > 2 { break }
                }
                try? await Task.sleep(for: .milliseconds(250))
                if UserDefaults.standard.bool(forKey: Self.used) {
                    p?.zoomIn()
                    try? await Task.sleep(for: .milliseconds(350))
                }
                view.ready = true
            }
        }
        /// A photo was picked here once, so the note was answered.
        private static let used = "photos.used"
        init(_ view: SystemPhotos) { self.view = view; most = view.most }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            let before = view.picked
            let now = results.compactMap { r in r.assetIdentifier.map { id in before.first { $0.id == id } ?? PickedPhoto(id: id, from: r.itemProvider) } }
            if !now.isEmpty { UserDefaults.standard.set(true, forKey: Self.used) }
            sent = now.map(\.id)
            view.picked = now
        }
    }
}
