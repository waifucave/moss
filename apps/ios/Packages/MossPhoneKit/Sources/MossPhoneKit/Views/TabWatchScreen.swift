import SwiftUI
import UIKit

extension TabWatchModel: Identifiable {
    public var id: String { tab.id }
}

/// The live view of a tab a bot or a coding session is driving on the person's computer. Watching only.
public struct TabWatchScreen: View {
    @Bindable var model: TabWatchModel
    /// It is part of a page (the bot's Screen) and no sheet of its own: no title and no Done.
    var within = false
    /// That page has the window: the picture runs from edge to edge, and the page's head says what it shows.
    var filled = false
    /// What the person pointed at is in their message: back to it.
    var added: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    public init(model: TabWatchModel) { self.model = model }
    init(model: TabWatchModel, within: Bool, filled: Bool = false) { self.model = model; self.within = within; self.filled = filled }
    init(model: TabWatchModel, added: @escaping () -> Void) { self.model = model; self.added = added }

    public var body: some View {
        VStack(spacing: 12) {
            if !filled {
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

            if model.relayed {
                Text(phoneText(TabWatchModel.relayWords)).font(.footnote).foregroundStyle(Theme.subtle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("tab-relay-note")
            }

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
                .background { TabKeyboard(active: model.held && model.pointing == nil, onText: { model.type($0) }, onReturn: { model.pressReturn() }, onBackspace: { model.pressBackspace() }).frame(width: 1, height: 1).accessibilityHidden(true) }
                .accessibilityIdentifier(model.pointing == nil ? "tab-picture" : "page-pointer")

            if let page = model.pointing { PointControls(model: model, page: page) { if let added { added() } else { dismiss() } } }
            else {
                if !filled || model.state != .live { status }
                control
            }
            if model.tab.heldByUser {
                Text("You are using this tab on your environment.").font(.footnote).foregroundStyle(Theme.subtle)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, filled ? 0 : 16).padding(.top, filled ? 0 : 8)
        .modifier(SheetBar(shown: !within) { dismiss() })
        .task { model.start() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { model.resume() } }
        .onDisappear { model.stop() }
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
        default:
            picture
        }
    }

    @ViewBuilder private var picture: some View {
        if model.showsVideo {
            TabVideoRepresentable(view: model.video)
        } else if let image = model.picture {
            Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
                .accessibilityLabel(phoneText("Live view of {0}", model.tab.name))
        } else {
            Color.clear
        }
    }

    /// Take over, and while it is held the line that says so and Give back.
    @ViewBuilder private var control: some View {
        VStack(spacing: 8) {
            if model.held {
                Text(phoneText(TabWatchModel.holdingWords)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                    .accessibilityIdentifier("tab-holding-note")
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { point; hold; resize }
                VStack(spacing: 8) {
                    hold
                    HStack(spacing: 12) { point; resize }
                }
            }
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

    @ViewBuilder private var point: some View {
        if model.canPoint {
            Button { Task { await model.startPointing() } } label: { MossGlyph(.pointer, size: 20) }
                .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44).disabled(model.pointBusy)
                .accessibilityLabel(phoneText("Point at a part of the page")).accessibilityIdentifier("tab-point")
        }
    }
    @ViewBuilder private var hold: some View {
        if model.held {
            Button { Task { await model.giveBack() } } label: { Text("Give back").multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true) }
                .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44)
                .accessibilityIdentifier("tab-give-back")
        } else if model.canTakeOver {
            Button { Task { await model.takeOver() } } label: { Text("Take over").multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true) }
                .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44)
                .accessibilityIdentifier("tab-take-over")
        }
    }
    @ViewBuilder private var resize: some View { if model.canResize, !within { PageSizeMenu(model: model) } }

    @ViewBuilder private var status: some View {
        switch model.state {
        case .starting, .live where !model.seen: Text("Connecting to your environment…").font(.footnote).foregroundStyle(Theme.subtle)
        case .live: Label(phoneText("Live"), moss: .dot).font(.footnote).foregroundStyle(Theme.subtle)
        case .ended(let words), .failed(let words):
            VStack(spacing: 8) {
                if model.seen { Text(phoneText(words)).font(.footnote).foregroundStyle(Theme.subtle) }
                Button("Watch again") { model.retry() }
                    .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary)
                    .frame(minHeight: 44)
            }
        }
    }
}

private struct SheetBar: ViewModifier {
    let shown: Bool
    let done: () -> Void
    func body(content: Content) -> some View {
        if shown {
            content.navigationTitle("Browser").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done") { done() } } }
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
