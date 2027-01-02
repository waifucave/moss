import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// A bubble that can be held: which one it is (`ChatMessage.reactions`), what of it is quoted and copied, and the reactions to it.
struct HeldPiece: Equatable {
    let name: String
    let words: String
    let outgoing: Bool
    /// The other side's reaction, and the person's own.
    let theirs, own: String?
    /// The environment keeps reactions to it and what answers it.
    let kept: Bool
    /// What a reply says it answers; none where the message is one bubble.
    let on: HeldBubble?
    init(_ message: ChatMessage, _ name: String, words: String, inReply: String? = nil, outgoing: Bool = false, theirs: String? = nil) {
        on = inReply.map { HeldBubble(piece: name, words: $0) }
        self.name = name; self.words = words; self.outgoing = outgoing; self.theirs = theirs
        own = message.reactions[name]; kept = message.message != nil
    }
}
private struct HeldPieceKey: EnvironmentKey { static let defaultValue: HeldPiece? = nil }
private struct HeldMessageKey: EnvironmentKey { static let defaultValue = "" }
private struct HeldPlacesKey: EnvironmentKey { static let defaultValue: HeldPlaces? = nil }
private struct HoldsInKey: EnvironmentKey { static let defaultValue: ConversationModel? = nil }
extension EnvironmentValues {
    var heldPiece: HeldPiece? { get { self[HeldPieceKey.self] } set { self[HeldPieceKey.self] = newValue } }
    /// The message the bubble is of.
    var heldMessage: String { get { self[HeldMessageKey.self] } set { self[HeldMessageKey.self] = newValue } }
    var heldPlaces: HeldPlaces? { get { self[HeldPlacesKey.self] } set { self[HeldPlacesKey.self] = newValue } }
    /// The conversation whose messages can be held; nil where they can't.
    var holdsIn: ConversationModel? { get { self[HoldsInKey.self] } set { self[HoldsInKey.self] = newValue } }
}

/// Where the bubbles of one message stand: a swipe answers the one the finger went down on.
@MainActor final class HeldPlaces {
    var all: [String: (piece: HeldPiece, place: ViewPlace)] = [:]
    /// Where the finger went down, in the window.
    var finger: CGFloat?
    var under: HeldPiece? { finger.flatMap { y in all.values.first { $0.place.frame.map { $0.minY <= y && y <= $0.maxY } ?? false }?.piece } }
    nonisolated init() {}
}

extension View {
    /// A long press lifts it over the darkened page, with the reactions over it and what can be done with it under it.
    func holds() -> some View { Holds(content: self) }
}

struct Holds<Content: View>: View {
    let content: Content
    @Environment(\.heldMessage) private var message
    @Environment(\.heldPiece) private var piece
    @Environment(\.holdsIn) private var model
    @Environment(\.heldPlaces) private var places
    @Environment(\.answeredPieces) private var answered
    @Environment(\.threadMessage) private var threadMessage
    @Environment(\.self) private var values
    @State private var place = ViewPlace()
    @State private var held: CGRect?
    @State private var links = LinkPlaces()
    /// The link that was held, where it was one.
    @State private var link: URL?

    /// Another bubble of this message is the one that is answered.
    private var beside: Bool { if let answered, let piece { !answered.contains(piece.name) } else { false } }

    var body: some View {
        if let piece, let model, !piece.words.isEmpty {
            let reaction = piece.own, threads = piece.kept && model.keepsReplies(to: message)
            content
                // Lifted, it is drawn over the page; its place stays.
                .opacity(held == nil ? 1 : 0)
                // The finger that held it presses nothing in it as it lets go.
                .disabled(held != nil)
                .environment(\.openURL, OpenURLAction { url in
                    if !links.holding { values.openURL(url) }
                    return .handled
                })
                .alignmentGuide(.bubbleMiddle) { $0[VerticalAlignment.center] }
                .background { PlaceReader(place: place) }
                .onChange(of: piece, initial: true) { places?.all[piece.name] = (piece, place) }
                .backgroundPreferenceValue(Text.LayoutKey.self) { texts in GeometryReader { room in let _ = links.read(texts, in: room); Color.clear } }
                .gesture(HoldPress { press(at: $0) })
                // Its reactions are lifted with it.
                .overlay(alignment: piece.outgoing ? .bottomLeading : .bottomTrailing) { marks(piece) { react(nil, piece, model) }.opacity(held == nil ? 1 : 0) }
                .padding(.bottom, reaction == nil && piece.theirs == nil ? 0 : 16)
                .animation(values.accessibilityReduceMotion ? nil : .snappy(duration: 0.3, extraBounce: 0.2), value: reaction)
                .accessibilityAction(named: phoneText("Copy")) { copy(piece) }
                .background {
                    AboveKeyboard(isPresented: held != nil) {
                        if let held {
                            HeldMessage(frame: held, outgoing: piece.outgoing, threads: threads, link: link, open: { values.openURL($0) }, chosen: reaction,
                                        react: { react(reaction == $0 ? nil : $0, piece, model) },
                                        reply: { if threads { model.open(threadOf: message, answer: true, lifted: $0, on: piece.on) } else { model.reply = MessageQuote(piece.words) } },
                                        copy: { copy(piece) }, report: piece.outgoing ? nil : values.reportAnswer.map { report in { report(piece.words) } }, gone: { self.held = nil; links.holding = false; model.flight.held = nil }) {
                                content.environment(\.self, values).environment(\.holdsIn, nil)
                            }
                        }
                    }
                }
        } else if let piece, let threadMessage {
            // In its thread nothing is held or pressed, and the reactions stand there as they do in the chat.
            content.overlay(alignment: piece.outgoing ? .bottomLeading : .bottomTrailing) { marks(piece) }.padding(.bottom, piece.own == nil && piece.theirs == nil ? 0 : 16)
                .opacity(beside ? Self.pale : 1)
                // By this it is brought into sight, with the room over it that the page's soft edge takes.
                .padding(.top, ThreadOver.edge).id(ThreadOver.place(of: piece.name, in: threadMessage)).padding(.top, -ThreadOver.edge)
        } else if let piece, piece.own != nil || piece.theirs != nil {
            content.overlay(alignment: piece.outgoing ? .bottomLeading : .bottomTrailing) { marks(piece) }.padding(.bottom, 16)
        } else { content }
    }

    private static var pale: Double { 0.55 }

    /// The reactions it has, under its outer corner; `takeAway`: a tap on the person's own.
    private func marks(_ piece: HeldPiece, takeAway: (() -> Void)? = nil) -> some View {
        HStack(spacing: -4) {
            if let theirs = piece.theirs { ReactionMark(emoji: theirs, yours: false) }
            if let own = piece.own {
                if let takeAway {
                    // The finger gets the free space beside and under it; over it are the message's own words.
                    ReactionMark(emoji: own).padding(EdgeInsets(top: 0, leading: 7, bottom: 6, trailing: 7)).contentShape(.rect).onTapGesture(perform: takeAway)
                        .padding(EdgeInsets(top: 0, leading: -7, bottom: -6, trailing: -7)).transition(.scale(scale: 0.4).combined(with: .opacity))
                } else { ReactionMark(emoji: own, stands: true) }
            }
        }
        .offset(x: piece.outgoing ? -8 : 8, y: 14)
    }

    private func press(at point: CGPoint) {
        guard held == nil, let frame = place.frame else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        links.holding = true
        link = links.at(point)
        held = frame; model?.flight.held = message
    }
    private func react(_ emoji: String?, _ piece: HeldPiece, _ model: ConversationModel) {
        Task { await model.react(emoji, to: message, piece: piece.name, words: piece.words) }
    }
    private func copy(_ piece: HeldPiece) { UIPasteboard.general.setItems([piece.outgoing ? [UTType.utf8PlainText.identifier: piece.words] : Markdown.copied(piece.words)]) }
}

/// Where a view stands in the window, asked for only when it is needed.
@MainActor final class ViewPlace {
    weak var view: UIView?
    var frame: CGRect? { view.flatMap { $0.window == nil ? nil : $0.convert($0.bounds, to: nil) } }
}
struct PlaceReader: UIViewRepresentable {
    let place: ViewPlace
    func makeUIView(context: Context) -> UIView { let v = UIView(); v.isUserInteractionEnabled = false; place.view = v; return v }
    func updateUIView(_ view: UIView, context: Context) { place.view = view }
}

/// A hold; a finger that scrolls or pulls is none.
private struct HoldPress: UIGestureRecognizerRepresentable {
    let began: (CGPoint) -> Void
    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { !(other is UIPanGestureRecognizer) }
    }
    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }
    func makeUIGestureRecognizer(context: Context) -> StillPress {
        let r = StillPress()
        r.delegate = context.coordinator
        return r
    }
    func handleUIGestureRecognizerAction(_ r: StillPress, context: Context) { if r.state == .began { began(context.converter.localLocation) } }
}

/// A finger that lies still for the time of a hold. The system's own long press asks the app's clock: when the app was busy just after the finger went
/// down, the time was up before what the finger did meanwhile had come in, and a quick swipe or scroll opened the menu. What a finger does comes in as a
/// picture is drawn: this one lets two be drawn once the time is up, however long the app takes for them, and is a hold only if the finger still lies.
final class StillPress: UIGestureRecognizer {
    static let time: TimeInterval = 0.35
    static let reach: CGFloat = 8
    private var down = CGPoint.zero
    private var pictures: CADisplayLink?
    private var due: TimeInterval = 0
    private var drawn = 0

    private func watch() {
        due = CACurrentMediaTime() + Self.time
        drawn = 0
        let link = CADisplayLink(target: self, selector: #selector(drew))
        link.add(to: .main, forMode: .common)
        pictures = link
    }
    private func unwatch() { pictures?.invalidate(); pictures = nil }
    @objc private func drew() {
        guard state == .possible else { return unwatch() }
        guard CACurrentMediaTime() >= due else { return }
        drawn += 1
        if drawn > 2 { unwatch(); state = .began }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard due == 0, touches.count == 1, let touch = touches.first else {
            // A second finger: it is no hold, and a hold goes on without it.
            if state == .possible { state = .failed } else { touches.forEach { ignore($0, for: event) } }
            return
        }
        down = touch.location(in: nil)
        watch()
    }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard state == .possible else { state = .changed; return }
        let now = location(in: nil)
        if hypot(now.x - down.x, now.y - down.y) > Self.reach { state = .failed }
    }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { state = state == .possible ? .failed : .ended }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = state == .possible ? .failed : .cancelled }
    override func reset() { super.reset(); unwatch(); due = 0 }
}

/// The reaction a message has, on its lower outer corner.
struct ReactionMark: View {
    let emoji: String
    var yours = true
    /// It can't be taken away here.
    var stands = false
    var body: some View {
        Text(emoji).font(.system(size: 15)).frame(width: 30, height: 26)
            .background(Theme.cardGround, in: Capsule()).overlay { Capsule().strokeBorder(BubbleRim.colour, lineWidth: 1) }
            .overlay { Capsule().stroke(Color(uiColor: .systemBackground), lineWidth: 2).padding(-1) }
            .accessibilityLabel((yours ? phoneText("Your reaction: ") : phoneText("Its reaction: ")) + emoji).accessibilityAddTraits(yours && !stands ? .isButton : [])
    }
}

/// The page darkened, the message over it where it stood (moved only as far as the rest needs room), the reactions over it and its menu under it.
private struct HeldMessage<Bubble: View>: View {
    let frame: CGRect
    let outgoing: Bool
    /// Threads and reactions are kept; without them there are no reactions over it.
    let threads: Bool
    /// A link was held, not the message: what can be done with that, and no reactions.
    let link: URL?
    let open: (URL) -> Void
    let chosen: String?
    let react: (String) -> Void
    /// How far down it was moved: the thread takes it from there.
    let reply: (CGFloat) -> Void
    let copy: () -> Void
    /// Only for what a bot wrote (`AnswerReport`).
    let report: (() -> Void)?
    let gone: () -> Void
    @ViewBuilder let bubble: () -> Bubble
    @State private var up = false
    @State private var picking = false
    /// The thread has it now.
    @State private var over = false
    /// How high the emoji keys stand.
    @State private var keys: CGFloat = 0
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var still

    static var emojis: [String] { ["❤️", "👍", "👎", "😂", "‼️", "✅"] }
    private let gap: CGFloat = 10
    private var bar: CGSize { CGSize(width: 308, height: link == nil ? 50 : 0) }
    /// As high as its rows: they grow with the letters.
    @State private var menuHeight: CGFloat?
    @Environment(\.dynamicTypeSize) private var letters
    private var menu: CGSize {
        CGSize(width: letters.isAccessibilitySize ? bar.width : link == nil && report == nil ? 230 : 264, height: menuHeight ?? (link == nil ? report == nil ? 104 : 148 : 140))
    }

    var body: some View {
        GeometryReader { g in
            let safe = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first?.safeAreaInsets }.first ?? .zero
            let top = max(safe.top, 12) + 8, foot = g.size.height - max(safe.bottom, 12) - 8
            let room = foot - top - bar.height - menu.height - 2 * gap
            let scale = min(1, max(0.2, room / frame.height)), size = CGSize(width: frame.width * scale, height: frame.height * scale)
            let rest = min(max(frame.minY, top + bar.height + gap), foot - menu.height - gap - size.height)
            // While an emoji is chosen the message stands alone, over the keys.
            let y = picking && keys > 0 ? min(rest, g.size.height - keys - 16 - size.height) : rest
            let x = outgoing ? frame.maxX - size.width : frame.minX
            let side = { (w: CGFloat) in min(max(outgoing ? frame.maxX - w : frame.minX, 8), g.size.width - w - 8) }
            ZStack(alignment: .topLeading) {
                Color.black.opacity(up ? (scheme == .dark ? 0.48 : 0.28) : 0).contentShape(.rect).onTapGesture { close() }
                    .accessibilityLabel("Close").accessibilityAddTraits(.isButton)
                bubble().frame(width: frame.width, height: frame.height).allowsHitTesting(false).opacity(over ? 0 : 1)
                    .scaleEffect(up ? scale : 1, anchor: .topLeading)
                    .offset(x: up ? x : frame.minX, y: up ? y : frame.minY)
                if threads, link == nil {
                    reactions.frame(width: bar.width, height: bar.height)
                        .scaleEffect(up ? 1 : 0.5, anchor: outgoing ? .bottomTrailing : .bottomLeading).opacity(up && !picking ? 1 : 0)
                        .offset(x: side(bar.width), y: y - gap - bar.height)
                }
                actions(moved: y - frame.minY).frame(width: menu.width).fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { menuHeight = $0 }
                    .scaleEffect(up ? 1 : 0.5, anchor: outgoing ? .topTrailing : .topLeading).opacity(up && !picking ? 1 : 0)
                    .offset(x: side(menu.width), y: y + size.height + gap)
                if picking { EmojiKeys { e in react(e); close() }.frame(width: 1, height: 1).opacity(0.02) }
            }
        }
        .onAppear { withAnimation(still ? nil : .spring(duration: 0.36, bounce: 0.22)) { up = true } }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
            guard picking, let to = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            withAnimation(still ? nil : .smooth(duration: 0.25)) { keys = max(0, UIScreen.main.bounds.height - to.minY) }
        }
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { close() }
    }

    private var reactions: some View {
        HStack(spacing: 0) {
            ForEach(Self.emojis, id: \.self) { e in
                Button { react(e); close() } label: {
                    Text(e).font(.system(size: 27)).frame(width: 42, height: 42)
                        .background { if chosen == e { Circle().fill(Color.primary.opacity(0.14)) } }.contentShape(.circle)
                }
                .buttonStyle(.plain).hoverEffect(.lift)
                .accessibilityAddTraits(chosen == e ? .isSelected : [])
            }
            Button { withAnimation(.smooth(duration: 0.25)) { picking = true } } label: { MossGlyph(.smile, size: 24).dynamicTypeSize(...ComposerMetrics.iconCap).foregroundStyle(Theme.subtle).frame(width: 42, height: 42).contentShape(.circle) }
                .buttonStyle(.plain).hoverEffect(.lift).accessibilityLabel("Another reaction")
        }
        .padding(.horizontal, 7).frame(height: bar.height)
        .glassEffect(.regular.interactive(), in: .capsule)
    }

    private func actions(moved: CGFloat) -> some View {
        VStack(spacing: 0) {
            if let link {
                Text(verbatim: link.absoluteString.replacing(#/^https?:\/\//#, with: "")).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1)
                    .padding(.horizontal, 22).frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                action(phoneText("Open in browser"), .browser) { open(link); close() }
                action(phoneText("Copy link"), .copy) { UIPasteboard.general.url = link; close() }
            } else {
                action(phoneText("Reply"), .reply) { reply(moved); if threads { Task { await ThreadFlight.ready(); over = true; close() } } else { close() } }
                action(phoneText("Copy"), .copy) { copy(); close() }
                if let report { action(phoneText(AnswerReport.title), .flag) { close(); report() } }
            }
        }
        .padding(.vertical, 8)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 26, style: .continuous))
    }
    private func action(_ title: String, _ icon: MossIcon, _ act: @escaping () -> Void) -> some View {
        Button { act() } label: {
            HStack(spacing: 14) { MossGlyph(icon, size: 21).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 24); Text(title).font(.body); Spacer(minLength: 0) }
                .foregroundStyle(Color.primary).padding(.horizontal, 22).padding(.vertical, 6).frame(minHeight: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private func close() {
        picking = false
        guard !still else { gone(); return }
        withAnimation(.smooth(duration: 0.2), completionCriteria: .logicallyComplete) { up = false } completion: { gone() }
    }
}

/// The system's emoji keys, for a reaction of the person's own choice.
private struct EmojiKeys: UIViewRepresentable {
    let chosen: (String) -> Void
    final class Field: UITextField {
        override var textInputMode: UITextInputMode? { UITextInputMode.activeInputModes.first { $0.primaryLanguage == "emoji" } ?? super.textInputMode }
        override var textInputContextIdentifier: String? { "" }
    }
    final class Coordinator: NSObject, UITextFieldDelegate {
        var chosen: (String) -> Void = { _ in }
        func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString s: String) -> Bool {
            if let c = s.first, c.unicodeScalars.contains(where: { $0.properties.isEmojiPresentation || $0.value == 0xFE0F }) { chosen(String(c)) }
            return false
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> Field {
        let f = Field(); f.delegate = context.coordinator; f.tintColor = .clear
        DispatchQueue.main.async { f.window?.makeKey(); f.becomeFirstResponder() }
        return f
    }
    func updateUIView(_ f: Field, context: Context) { context.coordinator.chosen = chosen }
}
