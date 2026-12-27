import SwiftUI
import UIKit

/// What the shown one stands among, for who swipes on. Read anew each time: the list may grow, be read again or lose one meanwhile.
struct ZoomRow {
    /// Every picture and film a press would open now, in the page's order.
    var files: @MainActor () -> [ZoomedFile] = { [] }
    /// Reads on past the first (`true`) or the last of them, until another one is there; nothing further there does nothing.
    var more: (@MainActor (_ before: Bool) async -> Void)?
    /// Its place isn't on the page now: the page goes there.
    var bring: (@MainActor (ZoomedFile) async -> Void)?
    /// The page was moved to its place, and stands at its end now or not.
    var moved: (@MainActor (_ end: Bool) -> Void)?
}

/// One of the pages: the picture or film, and how far it is. It is read when the person stands on it, not when it lies beside.
@MainActor @Observable final class ZoomedPage: Identifiable {
    let file: ZoomedFile
    var still: UIImage?
    private(set) var url: URL?
    private(set) var whole: UIImage?
    private(set) var playing: Film?
    /// It is being got.
    private(set) var comes = false
    private(set) var lost = false
    /// The person didn't want it over mobile data.
    private(set) var left = false
    /// It is the one the person looks at.
    private(set) var stands = false
    @ObservationIgnored private var job: Task<Void, Never>?
    @ObservationIgnored private var no = false

    nonisolated var id: String { file.id }
    init(_ file: ZoomedFile) { self.file = file; still = file.preview() }

    /// Its small picture, for one that lies beside.
    func look() async { if still == nil, whole == nil, let small = await file.look?() { still = small } }

    /// The person stands on it: a picture is got; a film only when it was pressed, and then it plays. `gone`: there is nothing to show.
    func stand(pressed: Bool, gone: @escaping () -> Void) {
        guard !stands else { return }
        stands = true
        guard url == nil, !left, pressed || !file.film else { return }
        // (Who swipes past several gets none of them.)
        get(after: pressed ? .zero : .milliseconds(250), gone: pressed ? gone : nil)
    }
    /// Swiped away: a film stops, and what isn't here yet is not got any further.
    func leave() {
        stands = false
        playing?.rest()
        guard comes else { return }
        job?.cancel(); job = nil; comes = false
        if file.kept?.coming[file.key] != nil { file.kept?.stop(file.key) }
    }
    func end() { leave(); playing?.end(); playing = nil; url = nil }
    /// The person asks for it: a film they swiped to, or one they didn't want before.
    func press() { if let playing { playing.press() } else if !comes { left = false; lost = false; get(after: .zero, gone: nil) } }
    func refuse() { no = true }

    private func get(after wait: Duration, gone: (() -> Void)?) {
        comes = true; no = false
        job = Task {
            if wait > .zero { try? await Task.sleep(for: wait) }
            guard !Task.isCancelled else { return }
            let here = await file.fetch()
            guard !Task.isCancelled else { return }
            if let here {
                if file.film { let film = Film(here); playing = film; film.begin() }
                else { whole = await Task.detached { UIImage(contentsOfFile: here.path)?.preparingForDisplay() }.value; lost = whole == nil && still == nil }
                url = here
            } else if no { if let gone { gone() } else { left = true } } else { lost = true }
            comes = false
        }
    }
}

/// The pages beside each other. They are the system's own: a picture that is bigger is moved about first, and goes on to the next at its edge.
struct ZoomPages: UIViewControllerRepresentable {
    let zoom: FileZoom
    /// The files as they are now: a change of the neighbours is taken over.
    let row: [String]
    let pager: ZoomPager
    let press: () -> Void

    func makeUIViewController(context: Context) -> UIPageViewController {
        let pages = UIPageViewController(transitionStyle: .scroll, navigationOrientation: .horizontal, options: [.interPageSpacing: 20])
        pages.view.backgroundColor = .clear
        pages.dataSource = pager; pages.delegate = pager
        pager.press = press
        pager.begin(pages)
        let sideways = UIPanGestureRecognizer()
        sideways.maximumNumberOfTouches = 1
        sideways.cancelsTouchesInView = false
        sideways.delegate = pager
        pager.sideways = sideways
        pages.view.addGestureRecognizer(sideways)
        return pages
    }
    func updateUIViewController(_ pages: UIPageViewController, context: Context) { pager.changed() }
    static func dismantleUIViewController(_ pages: UIPageViewController, coordinator: ()) { (pages.dataSource as? ZoomPager)?.end() }
}

@MainActor @Observable final class ZoomPager: NSObject, UIPageViewControllerDataSource, UIPageViewControllerDelegate, UIGestureRecognizerDelegate {
    @ObservationIgnored let zoom: FileZoom
    /// The page the person stands on.
    private(set) var now: ZoomedPage?
    @ObservationIgnored var press: () -> Void = {}
    @ObservationIgnored private weak var pages: UIPageViewController?
    /// Those that stand and lie beside.
    @ObservationIgnored private var held: [String: ZoomedPage] = [:]
    @ObservationIgnored private var turning = false
    /// The neighbours the system knows of.
    @ObservationIgnored private var beside: [String?] = []
    @ObservationIgnored private var reading: Set<Bool> = []

    /// Follows a swipe to the side while there is one more on that side, and does nothing with it. The system puts what it zoomed out away with a swipe to the
    /// right, unless something scrolls there, and its pages know their neighbours only once they have been turned: the first swipe back closed the picture.
    @ObservationIgnored fileprivate weak var sideways: UIPanGestureRecognizer?

    init(_ zoom: FileZoom) { self.zoom = zoom }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === sideways, let pan = gesture as? UIPanGestureRecognizer else { return true }
        let v = pan.velocity(in: pan.view)
        return abs(v.x) > abs(v.y) && has(v.x > 0 ? -1 : 1)
    }
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    /// What lies around the pages waits for it: the putting away. What is in them goes on as ever.
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        guard gesture === sideways, other is UIPanGestureRecognizer, let pages = gesture.view, let around = other.view else { return false }
        return around !== pages && pages.isDescendant(of: around)
    }

    func begin(_ pages: UIPageViewController) {
        self.pages = pages
        guard let file = zoom.shown else { return }
        let page = page(of: file)
        pages.setViewControllers([ZoomedHost(page, self)], direction: .forward, animated: false)
        stand(on: page, pressed: true)
    }
    func end() { for page in held.values { page.end() }; held = [:] }

    private func page(of file: ZoomedFile) -> ZoomedPage {
        if let had = held[file.id] { return had }
        let page = ZoomedPage(file)
        held[file.id] = page
        return page
    }
    /// One of the list so many further on. The shown one may have gone from the list: then there is nothing beside it.
    private func file(_ by: Int, from id: String) -> ZoomedFile? {
        let files = zoom.row.files()
        guard let i = files.firstIndex(where: { $0.id == id }), files.indices.contains(i + by) else { return nil }
        return files[i + by]
    }
    func has(_ by: Int) -> Bool { now.map { file(by, from: $0.id) != nil } ?? false }

    private func stand(on page: ZoomedPage, pressed: Bool) {
        let before = now
        if before !== page { before?.leave() }
        now = page
        zoom.turned(to: page.file)
        page.stand(pressed: pressed) { [weak zoom] in zoom?.close() }
        let around = [file(-1, from: page.id), file(1, from: page.id)]
        beside = around.map { $0?.id }
        // Only what lies beside it is kept.
        for (id, one) in held where id != page.id && !beside.contains(id) { one.end(); held[id] = nil }
        for file in around.compactMap({ $0 }) { let one = self.page(of: file); Task { await one.look() } }
        read(before: true, page); read(before: false, page)
    }
    /// Near the end of what is loaded it is read on.
    private func read(before: Bool, _ page: ZoomedPage) {
        guard let more = zoom.row.more, !reading.contains(before), file(before ? -2 : 2, from: page.id) == nil else { return }
        reading.insert(before)
        Task { await more(before); reading.remove(before); if now === page { changed() } }
    }
    /// The system asks for a neighbour once: with others there it is told anew.
    func changed() {
        guard let now, let pages, !turning else { return }
        let around = [file(-1, from: now.id), file(1, from: now.id)]
        guard around.map({ $0?.id }) != beside, let shown = pages.viewControllers else { return }
        beside = around.map { $0?.id }
        pages.setViewControllers(shown, direction: .forward, animated: false)
        for file in around.compactMap({ $0 }) { let one = page(of: file); Task { await one.look() } }
    }
    /// To the next or the one before without a finger: the screen reader's and a keyboard's way.
    func turn(_ by: Int) {
        guard let now, let pages, !turning, let file = file(by, from: now.id) else { return }
        let page = page(of: file), moves = !UIAccessibility.isReduceMotionEnabled && !Motion.stillForTests
        turning = true
        pages.setViewControllers([ZoomedHost(page, self)], direction: by > 0 ? .forward : .reverse, animated: moves) { _ in
            Task { @MainActor in
                self.turning = false
                self.stand(on: page, pressed: false)
                UIAccessibility.post(notification: .pageScrolled, argument: page.file.name)
            }
        }
    }

    func pageViewController(_ pages: UIPageViewController, viewControllerBefore host: UIViewController) -> UIViewController? { next(to: host, -1) }
    func pageViewController(_ pages: UIPageViewController, viewControllerAfter host: UIViewController) -> UIViewController? { next(to: host, 1) }
    private func next(to host: UIViewController, _ by: Int) -> UIViewController? {
        guard let page = (host as? ZoomedHost)?.page, let file = file(by, from: page.id) else { return nil }
        return ZoomedHost(self.page(of: file), self)
    }
    func pageViewController(_ pages: UIPageViewController, willTransitionTo hosts: [UIViewController]) { turning = true }
    func pageViewController(_ pages: UIPageViewController, didFinishAnimating finished: Bool, previousViewControllers: [UIViewController], transitionCompleted: Bool) {
        turning = false
        guard let page = (pages.viewControllers?.first as? ZoomedHost)?.page else { return }
        if page !== now { stand(on: page, pressed: false) } else { changed() }
    }
}

private final class ZoomedHost: UIHostingController<ZoomedPageView> {
    let page: ZoomedPage
    init(_ page: ZoomedPage, _ pager: ZoomPager) {
        self.page = page
        super.init(rootView: ZoomedPageView(page: page, pager: pager))
        view.backgroundColor = .clear
        safeAreaRegions = []
    }
    @available(*, unavailable) required dynamic init?(coder: NSCoder) { nil }
}

/// One page: the picture or the film, or how far it is.
struct ZoomedPageView: View {
    let page: ZoomedPage
    let pager: ZoomPager

    var body: some View {
        ZStack { if page.file.film { film } else { picture } }
            .frame(maxWidth: .infinity, maxHeight: .infinity).ignoresSafeArea()
    }
    private var turns: [(String, () -> Void)] {
        [(-1, phoneText("Previous")), (1, phoneText("Next"))].filter { pager.has($0.0) }.map { by, name in (name, { pager.turn(by) }) }
    }

    @ViewBuilder private var picture: some View {
        if let image = page.whole ?? page.still {
            PinchedPicture(image: image, name: page.file.name, stands: page.stands, turns: turns) { pager.press() }
                .overlay { if page.lost || page.left { says(over: true) } }
        } else { waiting }
    }
    @ViewBuilder private var film: some View {
        if let playing = page.playing {
            FilmPicture(player: playing.player).contentShape(.rect).onTapGesture { pager.press() }
                .modifier(Read(phoneText("Film: ") + page.file.name, turns))
        } else {
            ZStack {
                if let still = page.still { Image(uiImage: still).resizable().scaledToFit() } else { Color.clear }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(.rect).onTapGesture { pager.press() }
            .modifier(Read(phoneText("Film: ") + page.file.name, turns))
            .overlay {
                if page.lost || page.left { says(over: page.still != nil) }
                else if page.comes { if page.still == nil { waits } else { waits.tint(.white).padding(14).background(.black.opacity(0.45), in: .circle).environment(\.colorScheme, .dark) } }
                // Swiped to, it waits for a press.
                else { Button { page.press() } label: { PlaySign(side: 68).contentShape(.circle) }.buttonStyle(.plain).accessibilityLabel(phoneText("Play")).accessibilityIdentifier("film-start") }
            }
        }
    }
    @ViewBuilder private var waiting: some View { if page.lost || page.left { says(over: false) } else { waits } }
    /// Why it isn't here; what the person didn't want over mobile data can still be asked for.
    private func says(over: Bool) -> some View {
        VStack(spacing: 10) {
            if page.left {
                Button { page.press() } label: { Text("Get it").font(.subheadline.weight(.semibold)).padding(.horizontal, 18).frame(minHeight: 44).contentShape(.capsule) }
                    .buttonStyle(.plain).accessibilityIdentifier("zoom-get")
            } else {
                Text(verbatim: page.file.kept?.refused[page.file.key].map { phoneText($0) } ?? phoneText("Your environment can’t be reached right now.")).font(.subheadline).multilineTextAlignment(.center).padding(12)
            }
        }
        .foregroundStyle(over ? Color.white : Theme.subtle)
        .background(over ? Color.black.opacity(0.6) : .clear, in: .rect(cornerRadius: 22, style: .continuous)).padding(24)
    }
    /// How far it is, as its card says it.
    @ViewBuilder private var waits: some View { if let coming = page.file.kept?.coming[page.file.key], coming.size != nil { FetchRing(coming: coming) } else { ProgressView() } }

    private struct Read: ViewModifier {
        let name: String, turns: [(String, () -> Void)]
        init(_ name: String, _ turns: [(String, () -> Void)]) { self.name = name; self.turns = turns }
        func body(content: Content) -> some View {
            content.accessibilityElement().accessibilityLabel(name).accessibilityActions { ForEach(turns.indices, id: \.self) { i in Button(turns[i].0) { turns[i].1() } } }
        }
    }
}
