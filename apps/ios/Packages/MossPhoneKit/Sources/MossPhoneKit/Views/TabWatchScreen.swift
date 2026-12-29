import SwiftUI
import UIKit

extension TabWatchModel: Identifiable {
    public var id: String { tab.id }
}

/// A tab a bot or a coding session works in on the person's computer: its pictures, and live from "Take over" on.
public struct TabWatchScreen: View {
    @Bindable var model: TabWatchModel
    /// It is part of a page (the bot's Screen) and no sheet of its own: no title and no Done.
    var within = false
    /// That page has the window: the picture runs from edge to edge, and the page's head says what it shows.
    var filled = false
    /// Its page has "Take over" in a bar of its own.
    var barred = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    public init(model: TabWatchModel) { self.model = model }
    init(model: TabWatchModel, within: Bool, filled: Bool = false, barred: Bool = false) { self.model = model; self.within = within; self.filled = filled; self.barred = barred }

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

            if model.relayed, model.state == .live {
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
                .overlay { TabTouchSurface(active: model.held) { g, size in model.handle(g, in: size) } }
                .background { TabKeyboard(active: model.held, onText: { model.type($0) }, onReturn: { model.pressReturn() }, onBackspace: { model.pressBackspace() }).frame(width: 1, height: 1).accessibilityHidden(true) }
                .accessibilityIdentifier("tab-picture")

            status
            control
            if model.tab.heldByUser {
                Text("You are using this tab on your environment.").font(.footnote).foregroundStyle(Theme.subtle)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, filled ? 0 : 16).padding(.top, filled ? 0 : 8)
        .modifier(SheetBar(shown: !within) { dismiss() })
        .task { model.start() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { model.resume() } else if phase == .background { model.rest() } }
        .onDisappear { model.stop() }
    }

    private var aspect: CGFloat {
        guard let s = model.size, s.width > 0, s.height > 0 else { return 1280.0 / 800.0 }
        return s.width / s.height
    }

    @ViewBuilder private var screen: some View {
        switch model.state {
        case .failed(let words), .ended(let words):
            if model.seen { picture } else {
                Text(phoneText(words)).font(.callout).multilineTextAlignment(.center).foregroundStyle(Theme.subtle).padding(24)
            }
        case .starting where !model.seen, .live where !model.seen:
            DaybreakConnecting(loading: phoneText("Opening the tab"), compact: true, retry: { model.retry() })
                // The video's layer is on the page before its first picture, as a speck: it says there when it has something to show.
                .background { if model.showsVideo { TabVideoRepresentable(view: model.video).frame(width: 2, height: 2).accessibilityHidden(true).allowsHitTesting(false) } }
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
            if model.held {
                Text(phoneText(TabWatchModel.holdingWords)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                    .accessibilityIdentifier("tab-holding-note")
                Button("Give back") { Task { await model.giveBack() } }
                    .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44)
                    .accessibilityIdentifier("tab-give-back")
            } else if model.canTakeOver, !barred {
                TakeOverButton { Task { await model.takeOver() } }.frame(maxWidth: 420).accessibilityIdentifier("tab-take-over")
            }
            if let said = model.inputNote {
                Text(phoneText(said)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                    .accessibilityIdentifier("tab-input-note")
            }
            if let note = model.controlNote {
                Text(phoneText(note)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
            }
        }
    }

    @ViewBuilder private var status: some View {
        switch model.state {
        case .starting, .live where !model.seen: Text("Connecting to your environment…").font(.footnote).foregroundStyle(Theme.subtle)
        case .pictures: EmptyView()
        case .live where filled: EmptyView()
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
