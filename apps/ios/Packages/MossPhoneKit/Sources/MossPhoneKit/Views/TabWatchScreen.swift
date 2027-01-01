import SwiftUI
import UIKit

extension TabWatchModel: Identifiable {
    public var id: String { tab.id }
}

/// A tab a bot or a coding session works in on the person's computer: its pictures, and live from "Take over" on.
public struct TabWatchScreen: View {
    static func iwGive(_ k: String) -> Bool { (ProcessInfo.processInfo.arguments.first { $0.hasPrefix("-iwGive=") } ?? "").dropFirst(8).contains(k) }
    @Bindable var model: TabWatchModel
    /// It is part of a page (the bot's Screen) and no sheet of its own: no title and no Done.
    var within = false
    /// That page has the window: the picture runs from edge to edge, and the page's head says what it shows.
    var filled = false
    /// Its page has "Take over" in a bar of its own.
    var barred = false
    /// What the person pointed at is in their message: back to it.
    var added: (() -> Void)?
    /// Its page has a bar of its own.
    var bar = true
    /// Asks its environment for it again; the watch alone starts anew without it.
    var again: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var letters

    public init(model: TabWatchModel) { self.model = model }
    init(model: TabWatchModel, within: Bool, filled: Bool = false, barred: Bool = false) { self.model = model; self.within = within; self.filled = filled; self.barred = barred }
    init(model: TabWatchModel, added: @escaping () -> Void) { self.model = model; self.added = added }
    init(model: TabWatchModel, bar: Bool, again: @escaping () -> Void) { self.model = model; self.bar = bar; self.again = again }

    /// The sheet's own height, and what stands over and under the picture: a tall page is no taller than what is left, and with large letters or
    /// the keyboard up the sheet scrolls to the rest, as the bot's page does.
    @State private var room: CGFloat = 0
    @State private var above: CGFloat = 0
    @State private var below: CGFloat = 0
    private var widest: CGFloat { within || room == 0 ? .infinity : max(180, room - above - below - 32) * aspect }

    public var body: some View {
        Group {
            if within { parts } else {
                ScrollView { parts }.scrollBounceBehavior(.basedOnSize)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room = $0 }
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        if atFoot { buttons.padding(.horizontal, 16).padding(.vertical, 8).frame(maxWidth: .infinity).background(Self.iwGive("A") ? AnyShapeStyle(Color(uiColor: .systemBackground)) : AnyShapeStyle(.bar)) }
                    }
            }
        }
        .modifier(SheetBar(shown: !within && bar) { dismiss() })
        .task { model.start() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { model.resume() } else if phase == .background { model.rest() } }
        .onDisappear { model.stop() }
    }

    /// While the person holds the tab the keyboard is up: what gives it back stands over the keys at every size of the letters, and isn't scrolled to.
    private var atFoot: Bool { !within && model.held && model.pointing == nil }
    /// At the accessibility sizes the keys and that button leave no room under the picture: what only says how things stand is left out until the tab is given
    /// back, and Give back says it.
    private var crowded: Bool { atFoot && letters.isAccessibilitySize && model.state == .live }

    private var parts: some View {
        VStack(spacing: 12) {
            if !filled || model.relayed { head.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { above = $0 } }
            shown.frame(maxWidth: widest)
            foot.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { below = $0 }
        }
        .padding(.horizontal, filled ? 0 : 16).padding(.top, filled ? 0 : 8)
    }

    private var head: some View {
        VStack(spacing: 12) {
            if !filled, bar {
                HStack {
                    if URL(string: model.tab.url)?.isFileURL == true {
                        MossGlyph(AttachmentSymbol.forName(model.tab.name)).accessibilityHidden(true)
                    } else {
                        SiteMark(icon: model.tab.icon)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(model.tab.name).font(.headline).fadesWhenLong(wrapLines: 2)
                        if let host = URL(string: model.tab.url)?.host {
                            Text(host).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }

            if model.relayed, model.state == .live {
                Text(phoneText(TabWatchModel.relayWords)).font(.footnote).foregroundStyle(Theme.subtle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("tab-relay-note")
            }
        }
    }

    private var shown: some View {
        screen
            .frame(maxWidth: .infinity)
            .aspectRatio(aspect, contentMode: .fit)
            .background(Theme.softButton, in: RoundedRectangle(cornerRadius: filled ? 0 : 10, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: filled ? 0 : 10, style: .continuous))
            // Touches and typing reach the tab only while the person holds it.
            .overlay { if model.pointing == nil { TabTouchSurface(active: model.held) { g, size in model.handle(g, in: size) } } }
            // Where a page of a size of its own ends, also one as light as the sheet.
            .overlay {
                if model.device != nil || model.pointing != nil {
                    RoundedRectangle(cornerRadius: filled ? 0 : 10, style: .continuous).strokeBorder(Color.primary.opacity(0.15)).allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .background { TabKeyboard(active: model.typesInPage, onText: { model.type($0) }, onReturn: { model.pressReturn() }, onBackspace: { model.pressBackspace() }).frame(width: 1, height: 1).accessibilityHidden(true) }
            .accessibilityIdentifier(model.pointing == nil ? "tab-picture" : "page-pointer")
    }

    private var foot: some View {
        VStack(spacing: 12) {
            if let page = model.pointing { PointControls(model: model, page: page) { if let added { added() } else { dismiss() } } }
            else {
                if !crowded { status }
                control
            }
            if model.tab.heldByUser, !crowded {
                Text("You are using this tab on your environment.").font(.footnote).foregroundStyle(Theme.subtle)
            }
        }
    }

    private var aspect: CGFloat {
        guard let s = model.pointing?.size ?? model.size, s.width > 0, s.height > 0 else { return 1280.0 / 800.0 }
        return s.width / s.height
    }

    @ViewBuilder private var screen: some View {
        if let page = model.pointing { PagePointer(model: model, page: page) } else { live }
    }
    @ViewBuilder private var live: some View {
        switch model.state {
        case .failed(let words), .ended(let words):
            if model.seen { picture } else {
                Text(phoneText(words)).font(.callout).multilineTextAlignment(.center).foregroundStyle(Theme.subtle).padding(24)
            }
        case .starting where !model.seen, .live where !model.seen:
            DaybreakConnecting(loading: phoneText("Opening the tab"), compact: true, retry: { model.retry() })
                // The video's layer is on the page before its first picture, as a speck: it says there when it has something to show.
                .background { if model.showsVideo { TabVideoRepresentable(view: model.video).frame(width: 2, height: 2).accessibilityHidden(true).allowsHitTesting(false) } }
        case .pictures where !model.seen && model.loading:
            Text("The page is loading.").font(.callout).multilineTextAlignment(.center).foregroundStyle(Theme.subtle).padding(24).accessibilityIdentifier("tab-loading")
        case .pictures where !model.seen:
            // Its page can't be pictured now (a tab that draws nothing): its room.
            MossGlyph(.globe, size: 40).foregroundStyle(Theme.subtle)
        default:
            picture
        }
    }

    @ViewBuilder private var picture: some View {
        ZStack {
            // The last picture stays until the video over it can be seen.
            if let image = model.picture, !(model.showsVideo && model.videoSeen) {
                Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
                    .accessibilityLabel(Text(verbatim: model.state == .live ? phoneText("Live view of {0}", model.tab.name) : model.tab.name))
            } else { Color.clear }
            if model.showsVideo { TabVideoRepresentable(view: model.video) }
        }
    }

    /// Take over, and while it is held the line that says so and Give back.
    @ViewBuilder private var control: some View {
        VStack(spacing: 8) {
            if model.held, !crowded {
                Text(phoneText(TabWatchModel.holdingWords)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                    .accessibilityIdentifier("tab-holding-note")
            }
            if !atFoot { buttons }
            if let note = model.pointNote { Text(phoneText(note)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center) }
            if let said = model.inputNote {
                Text(phoneText(said)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                    .accessibilityIdentifier("tab-input-note")
            }
            if let note = model.controlNote {
                Text(phoneText(note)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
            }
        }
    }

    /// At the accessibility sizes they stand under each other by the size itself: chosen by what fits, the words of Give back were made anew at another size,
    /// and the system's check then counted a text that may be cut and could name none.
    private var buttons: some View {
        Group {
            if letters.isAccessibilitySize { stacked } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { point; hold; resize }
                    stacked
                }
            }
        }
    }
    private var stacked: some View {
        VStack(spacing: 8) {
            hold
            HStack(spacing: 12) { point; resize }
        }
    }

    @ViewBuilder private var point: some View {
        if model.canPoint {
            Button { Task { await model.startPointing() } } label: { MossGlyph(.pointer, size: 20) }
                .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44).disabled(model.pointBusy)
                .accessibilityLabel(phoneText("Point at a part of the page")).accessibilityIdentifier("tab-point")
        }
    }
    @ViewBuilder private var hold: some View {
        if model.held {
            if Self.iwGive("B") {
                Button { Task { await model.giveBack() } } label: { Text("Give back").foregroundStyle(Color(uiColor: .systemBackground)) }
                    .buttonStyle(.borderedProminent).tint(.primary).frame(minHeight: 44).accessibilityIdentifier("tab-give-back")
            } else if Self.iwGive("C") {
                Button { Task { await model.giveBack() } } label: { Text("Give back").foregroundStyle(.primary).padding(.horizontal, 16).frame(minHeight: 44).background(Color(uiColor: .secondarySystemBackground), in: .capsule) }
                    .buttonStyle(.plain).accessibilityIdentifier("tab-give-back")
            } else {
                Button { Task { await model.giveBack() } } label: { Text("Give back").multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true) }
                    .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44)
                    .accessibilityIdentifier("tab-give-back")
            }
        } else if model.canTakeOver, !barred {
            TakeOverButton { Task { await model.takeOver() } }.frame(maxWidth: 420).accessibilityIdentifier("tab-take-over")
        }
    }
    @ViewBuilder private var resize: some View { if model.canResize, !within { PageSizeMenu(model: model) } }

    @ViewBuilder private var status: some View {
        switch model.state {
        case .starting, .live where !model.seen: Text("Connecting to your environment…").font(.footnote).foregroundStyle(Theme.subtle)
        case .pictures: EmptyView()
        case .live where filled: EmptyView()
        case .live: Label(phoneText("Live"), moss: .dot).font(.footnote).foregroundStyle(Theme.subtle)
        case .ended(let words), .failed(let words):
            VStack(spacing: 8) {
                if model.seen { Text(phoneText(words)).font(.footnote).foregroundStyle(Theme.subtle) }
                Button("Watch again") { if let again { again() } else { model.retry() } }
                    .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary)
                    .frame(minHeight: 44)
            }
        }
    }
}

/// "Take over", for a tab as for a bot's screen.
struct TakeOverButton: View {
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(phoneText("Take over")).foregroundStyle(Color(uiColor: .systemBackground)).frame(maxWidth: .infinity, minHeight: 46).contentShape(.capsule)
        }
        // White glass with black words; on a light page the other way round, where white would not be seen.
        .buttonStyle(.plain).glassEffect(.regular.tint(Color.primary.opacity(0.92)).interactive(), in: .capsule)
    }
}

private struct SheetBar: ViewModifier {
    let shown: Bool
    let done: () -> Void
    @Environment(\.dynamicTypeSize) private var letters
    func body(content: Content) -> some View {
        if shown {
            content.navigationTitle("Browser").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .topBarTrailing) { BarButton(words: phoneText("Done"), sign: .check, large: letters.isAccessibilitySize) { done() } } }
        } else { content }
    }
}

struct TabVideoRepresentable: UIViewRepresentable {
    let view: TabVideoView
    func makeUIView(context: Context) -> Place { Place(video: view) }
    func updateUIView(_ place: Place, context: Context) {}

    /// A place on the page for the one view of a video. The place that came on the page last holds the view, at its own size; one that leaves the page
    /// afterwards takes nothing with it.
    final class Place: UIView {
        private let video: TabVideoView
        init(video: TabVideoView) {
            self.video = video
            super.init(frame: .zero)
        }
        required init?(coder: NSCoder) { fatalError("not from a nib") }
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil, video.superview !== self else { return }
            addSubview(video)
            setNeedsLayout()
        }
        override func layoutSubviews() {
            super.layoutSubviews()
            if video.superview === self { video.frame = bounds }
        }
    }
}
