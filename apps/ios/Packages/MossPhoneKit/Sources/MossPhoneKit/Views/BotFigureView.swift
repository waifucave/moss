import SwiftUI
import WebKit

/// The still picture of a bot's character, as its record brings it (a small picture in the text itself, framed for a circle and clear behind her).
@MainActor
enum BotPortraits {
    private static let made = NSCache<NSString, UIImage>()
    /// More than a small picture is none.
    static let most = 64 * 1024
    static func picture(_ portrait: String?) -> UIImage? {
        guard let portrait, portrait.utf8.count <= most, portrait.hasPrefix("data:image/"), let comma = portrait.range(of: ";base64,") else { return nil }
        if let had = made.object(forKey: portrait as NSString) { return had }
        guard let bytes = Data(base64Encoded: String(portrait[comma.upperBound...])), let image = UIImage(data: bytes),
              max(image.size.width * image.scale, image.size.height * image.scale) <= 1024 else { return nil }
        made.setObject(image, forKey: portrait as NSString)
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

/// Her face and a little more, in a circle on a plain ground.
private struct InCircle<Content: View>: View {
    let size: CGFloat
    @ViewBuilder let content: () -> Content
    var body: some View {
        content().frame(width: size, height: size).background(Theme.softButton).clipShape(.circle).accessibilityHidden(true)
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
    @State private var saves = ProcessInfo.processInfo.isLowPowerModeEnabled

    private var rest: BotFigureModel.Rest {
        .init(hidden: !seen || phase != .active || drawerPaused, saves: saves, still: reduceMotion || Motion.stillForTests)
    }
    private var stands: Bool { figure?.state == .stands }

    var body: some View {
        ZStack {
            // One that can't be drawn here leaves the bot's face, never an empty place.
            if !stands {
                if figure?.state == .failed { BotFaceView(name: bot.name, face: bot.face, mood: mood, size: size, tracksScroll: false).prepared(pose) }
                else if bot.portrait != nil, BotPortraits.picture(bot.portrait) != nil { BotPicture(bot: bot, size: size) }
                else { BotFaceView(name: bot.name, face: bot.face, mood: mood, size: size, tracksScroll: false).prepared(pose) }
            }
            if let figure, let web = figure.web {
                InCircle(size: size) { FigureWeb(web: web) }.opacity(stands ? 1 : 0).allowsHitTesting(false).id(ObjectIdentifier(web))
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
    func makeUIView(context: Context) -> WKWebView { web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

/// A chat's bot brings its character: asked for as the chat opens and when its record changed; gone with the chat.
struct BringsCharacter: ViewModifier {
    let bot: Bot?
    let model: ConversationModel
    @Binding var figure: BotFigureModel?
    private struct Key: Hashable { var bot: String?, portrait: String? }

    func body(content: Content) -> some View {
        content
            .task(id: Key(bot: bot?.id, portrait: bot?.portrait)) {
                guard let bot else { leave(); return }
                if figure?.bot.id != bot.id { leave(); figure = model.character(of: bot) }
                figure?.open()
            }
            .onDisappear(perform: leave)
    }
    private func leave() { figure?.close(); figure = nil }
}
