import AppKit
import ScreenCore

/// The app's icon, which can be dragged into a list of System Settings: what is dragged is the app itself.
final class DragIcon: NSImageView, NSDraggingSource {
    var app: URL?
    var canDrag = false

    override func mouseDown(with event: NSEvent) {}
    override func mouseDragged(with event: NSEvent) {
        guard canDrag, let app = app, let image = image else { return }
        let item = NSDraggingItem(pasteboardWriter: app as NSURL)
        item.setDraggingFrame(bounds, contents: image)
        beginDraggingSession(with: [item], event: event, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { [.copy, .link, .generic] }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { if canDrag { addCursorRect(bounds, cursor: .openHand) } }
}

/// What the small window shows: the step, what to do, the icon, and at most three buttons. It draws nothing of macOS's own windows.
public final class GuideView: NSView {
    public struct Actions {
        public var open: () -> Void
        public var copy: () -> Void
        public var skip: () -> Void
        public init(open: @escaping () -> Void = {}, copy: @escaping () -> Void = {}, skip: @escaping () -> Void = {}) { self.open = open; self.copy = copy; self.skip = skip }
    }

    public static let width: CGFloat = 320
    private var actions = Actions()

    public init(_ words: GuideWords, app: URL, openTitle: String?, actions: Actions) {
        super.init(frame: NSRect(x: 0, y: 0, width: GuideView.width, height: 10))
        self.actions = actions
        let icon = DragIcon()
        // From the app itself: macOS gives an empty frame for an icon it has not made ready yet.
        icon.image = NSImage(contentsOf: app.appendingPathComponent("Contents/Resources/icon.icns")) ?? NSWorkspace.shared.icon(forFile: app.path)
        icon.app = app
        icon.canDrag = words.drag
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.setAccessibilityLabel(app.deletingPathExtension().lastPathComponent)
        let title = label(words.title, .systemFont(ofSize: 12), .secondaryLabelColor)
        let lines = words.lines.map { label($0, .systemFont(ofSize: 14, weight: .medium), .labelColor) }
        var under: [NSView] = []
        if let hint = words.hint { under.append(label(hint, .systemFont(ofSize: 12), .secondaryLabelColor)) }
        if words.copy {
            under.append(label("If a file window opens, press Shift-Command-G there and paste the location.", .systemFont(ofSize: 12), .secondaryLabelColor))
        }
        var buttons: [NSView] = []
        if let t = openTitle { buttons.append(button(t, #selector(openPressed))) }
        if words.copy { buttons.append(button("Copy location", #selector(copyPressed))) }
        if let s = words.skip { buttons.append(button(s, #selector(skipPressed))) }
        let text = NSStackView(views: [title] + lines + under)
        text.orientation = .vertical
        text.alignment = .leading
        text.spacing = 6
        if let last = lines.last { text.setCustomSpacing(10, after: last) }
        let top = NSStackView(views: [icon, text])
        top.orientation = .horizontal
        top.alignment = .top
        top.spacing = 14
        let row = NSStackView(views: buttons)
        row.orientation = buttons.count > 2 ? .vertical : .horizontal
        row.alignment = buttons.count > 2 ? .trailing : .centerY
        row.spacing = 8
        let all = NSStackView(views: buttons.isEmpty ? [top] : [top, row])
        all.orientation = .vertical
        all.alignment = .trailing
        all.spacing = 14
        all.translatesAutoresizingMaskIntoConstraints = false
        addSubview(all)
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 52), icon.heightAnchor.constraint(equalToConstant: 52),
            all.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16), all.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
            all.topAnchor.constraint(equalTo: topAnchor, constant: 14), all.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -16),
            widthAnchor.constraint(equalToConstant: GuideView.width),
            top.widthAnchor.constraint(equalToConstant: GuideView.width - 32),
        ])
        for l in [title] + lines + under { (l as? NSTextField)?.preferredMaxLayoutWidth = GuideView.width - 32 - 52 - 14 }
        layoutSubtreeIfNeeded()
        setFrameSize(NSSize(width: GuideView.width, height: fittingSize.height))
    }

    required init?(coder: NSCoder) { nil }

    private func label(_ s: String, _ font: NSFont, _ color: NSColor) -> NSTextField {
        let l = NSTextField(wrappingLabelWithString: s)
        l.font = font
        l.textColor = color
        l.isSelectable = false
        return l
    }

    private func button(_ s: String, _ action: Selector) -> NSButton {
        let b = NSButton(title: s, target: self, action: action)
        b.bezelStyle = .rounded
        return b
    }

    @objc private func openPressed() { actions.open() }
    @objc private func copyPressed() { actions.copy() }
    @objc private func skipPressed() { actions.skip() }
}
