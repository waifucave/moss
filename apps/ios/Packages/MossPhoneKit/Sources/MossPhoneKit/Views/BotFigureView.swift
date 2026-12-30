import SwiftUI
import WebKit

/// The still picture of a bot's character, as its record brings it (a small picture in the text itself, framed for a circle and clear behind her).
@MainActor
enum BotPortraits {
    private static let made = NSCache<NSString, UIImage>()
    /// More than a small picture is none.
    static let most = 64 * 1024
    static func picture(_ portrait: String?) -> UIImage? {
        guard let portrait, portrait.utf8.count <= most else { return nil }
        if let had = made.object(forKey: portrait as NSString) { return had }
        guard let image = read(portrait) else { return nil }
        made.setObject(image, forKey: portrait as NSString)
        return image
    }
    static func read(_ text: String) -> UIImage? {
        guard text.utf8.count <= most, text.hasPrefix("data:image/"), let comma = text.range(of: ";base64,"),
              let bytes = Data(base64Encoded: String(text[comma.upperBound...])), let image = UIImage(data: bytes),
              max(image.size.width * image.scale, image.size.height * image.scale) <= 1024 else { return nil }
        return image
    }
}

/// A bot where it stands small, in a list, a notice or a choice: its character's face in a circle, or its own face where it has none. Nothing moves here.
struct BotPicture: View {
    let bot: Bot
    var mood: BotFaceView.Mood = .idle
    let size: CGFloat
    var inPanel = false
    var pose: FaceAnimator.Frame? = nil
    /// The rail keeps a pose for each of its faces.
    var posed = false

    var body: some View {
        if let picture = BotPortraits.picture(bot.portrait) { InCircle(size: size) { Image(uiImage: picture).resizable().scaledToFill() } }
        else if posed { BotFaceView(name: bot.name, face: bot.face, mood: mood, size: size, inPanel: inPanel).prepared(pose) }
        else { BotFaceView(name: bot.name, face: bot.face, mood: mood, size: size, inPanel: inPanel) }
    }
}

/// The characters that stand at the top of a chat now, by their bots.
@MainActor @Observable
final class CharactersShown {
    static let shared = CharactersShown()
    private(set) var figures: [String: BotFigureModel] = [:]
    func shows(_ f: BotFigureModel) { figures[f.bot.id] = f }
    func leaves(_ f: BotFigureModel) { if figures[f.bot.id] === f { figures[f.bot.id] = nil } }
}

/// A bot in the side panel. The one whose chat is open moves as at its top: its character is drawn once, there, and this shows the same drawing. Any other's
/// still picture stands (one more drawing is one more web view with its textures), or the bot's own face.
struct BotInPanel: View {
    let bot: Bot
    let mood: BotFaceView.Mood
    let pose: FaceAnimator.Frame?
    @Environment(\.drawerFacesPaused) private var hidden
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private struct Key: Equatable { var figure: ObjectIdentifier?, hidden: Bool }

    var body: some View {
        let figure = CharactersShown.shared.figures[bot.id]
        Group {
            if let picture = figure?.small { InCircle(size: 40) { Image(uiImage: picture).resizable().scaledToFill() } }
            else { BotPicture(bot: bot, mood: mood, size: 40, inPanel: true, pose: pose, posed: true) }
        }
        .task(id: Key(figure: figure.map { ObjectIdentifier($0) }, hidden: hidden || reduceMotion)) {
            guard let figure, !hidden, !reduceMotion else { return }
            figure.row(shows: true)
            defer { figure.row(shows: false) }
            while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
        }
    }
}

/// Her face and a little more, cut to a circle. Nothing is drawn behind her, as nothing is behind a bot's own face.
private struct InCircle<Content: View>: View {
    let size: CGFloat
    @ViewBuilder let content: () -> Content
    var body: some View {
        content().frame(width: size, height: size).clipShape(.circle).accessibilityHidden(true)
    }
}

/// What stands at the top of a bot's chat: its character, alive, where it has one and this phone can draw her; until then her still picture, or the bot's face.
struct BotHead: View {
    let bot: Bot
    let mood: BotFaceView.Mood
    let size: CGFloat
    var pose: FaceAnimator.Frame?
    let figure: BotFigureModel?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.drawerFacesPaused) private var drawerPaused
    @State private var seen = false
    @State private var covered = false
    @State private var saves = ProcessInfo.processInfo.isLowPowerModeEnabled

    private var rest: BotFigureModel.Rest {
        .init(hidden: !seen || covered || phase != .active || drawerPaused, saves: saves, still: Motion.stillForTests, calm: reduceMotion)
    }
    private var stands: Bool { figure?.state == .stands }

    var body: some View {
        ZStack {
            // One that can't be drawn here leaves her still picture or the bot's face, never an empty place.
            if !stands {
                if BotPortraits.picture(bot.portrait) != nil { BotPicture(bot: bot, size: size) }
                else { BotFaceView(name: bot.name, face: bot.face, mood: mood, size: size, tracksScroll: false).prepared(pose) }
            }
            if let figure, let web = figure.web {
                InCircle(size: size) { FigureWeb(web: web, covered: $covered) }.opacity(stands ? 1 : 0.01).allowsHitTesting(false).id(ObjectIdentifier(web))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .onAppear { seen = true; figure?.themed(dark: scheme == .dark); figure?.moves(as: mood.rawValue); figure?.rests(rest) }
        .onDisappear { seen = false; figure?.rests(.init(hidden: true, saves: saves)) }
        .onChange(of: rest) { figure?.rests($1) }
        .onChange(of: mood) { figure?.moves(as: $1.rawValue) }
        .onChange(of: scheme) { figure?.themed(dark: $1 == .dark) }
        .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange).receive(on: RunLoop.main)) { _ in saves = ProcessInfo.processInfo.isLowPowerModeEnabled }
        // Her files are large: on mobile data the person is asked once.
        .alert("Get it on mobile data?", isPresented: Binding(get: { asked != nil }, set: { _ in }), presenting: asked) { _ in
            Button("Get it") { figure?.decide(true) }
            Button("Not now", role: .cancel) { figure?.decide(false) }
        } message: { Text(phoneText("{0} is {1}.", $0.name, KeptFiles.words($0.size))) }
    }
    private var asked: (name: String, size: Int64)? { if case .asks(let name, let size) = figure?.state { (name, size) } else { nil } }
}

private struct FigureWeb: UIViewRepresentable {
    let web: WKWebView
    @Binding var covered: Bool
    func makeUIView(context: Context) -> FigurePlace { FigurePlace(web) { covered = $0 } }
    func updateUIView(_ view: FigurePlace, context: Context) {}
    static func dismantleUIView(_ view: FigurePlace, coordinator: ()) { view.ends() }
}

/// Where her page stands. It says when another page lies over it, as a bot's own face knows it (`FaceCover`): she stops then, and goes on when it is gone.
/// (A page over the whole screen takes this view out of its window.)
@MainActor final class FigurePlace: UIView {
    private var tell: ((Bool) -> Void)?
    private var covered = false
    private var looking: Task<Void, Never>?

    init(_ web: WKWebView, _ tell: @escaping (Bool) -> Void) {
        self.tell = tell
        super.init(frame: .zero)
        web.frame = bounds
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(web)
    }
    required init?(coder: NSCoder) { nil }

    func ends() { looking?.cancel(); looking = nil; tell = nil }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        looking?.cancel()
        looking = nil
        look()
        guard window != nil, tell != nil else { return }
        looking = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: FaceCanvas.looksAgain)
                guard let self, !Task.isCancelled else { return }
                self.look()
            }
        }
    }
    private func look() {
        let now = window == nil || FaceCover.covers(self)
        guard now != covered else { return }
        covered = now
        // (Not while the page is being put together: it is a state of the view around this one.)
        Task { [weak self] in self?.tell?(now) }
    }
}

/// A chat's bot brings its character: asked for as the chat opens and when its record changed; gone with the chat.
struct BringsCharacter: ViewModifier {
    let bot: Bot?
    let model: ConversationModel
    @Binding var figure: BotFigureModel?
    private struct Key: Hashable { var bot: String?, portrait: String?, told: Int }

    func body(content: Content) -> some View {
        content
            .task(id: Key(bot: bot?.id, portrait: bot?.portrait, told: model.characterRevision)) {
                guard let bot else { leave(); return }
                if figure?.bot.id != bot.id {
                    leave()
                    figure = model.character(of: bot)
                    if let figure { CharactersShown.shared.shows(figure) }
                }
                figure?.open()
            }
            .onDisappear(perform: leave)
    }
    private func leave() { if let figure { CharactersShown.shared.leaves(figure); figure.close() }; figure = nil }
}
