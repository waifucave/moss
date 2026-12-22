import SwiftUI
import UIKit

extension ScreenWatchModel: Identifiable {
    nonisolated public var id: ObjectIdentifier { ObjectIdentifier(self) }
}

/// The computer's displays; choosing one opens its live view.
public struct ScreenDisplaysScreen: View {
    @State private var model: ScreenDisplaysModel
    @State private var watching: ScreenWatchModel?
    /// With one display, its live view opens by itself, once.
    @State private var opensOnly: Bool
    let computerName: String

    public init(model: ScreenDisplaysModel, computerName: String, opensOnlyDisplay: Bool = false) {
        _model = State(initialValue: model); self.computerName = computerName; _opensOnly = State(initialValue: opensOnlyDisplay)
    }

    public var body: some View {
        Form {
            switch model.state {
            case .loading:
                DaybreakConnecting(loading: "Opening displays", compact: true, retry: { await model.load() })
            case .loaded(let displays):
                Section {
                    ForEach(displays) { d in
                        Button { watching = model.watchModel(for: d) } label: {
                            LabeledContent(d.name, value: d.sizeText).foregroundStyle(.primary)
                        }
                        .accessibilityIdentifier("screen-display-\(d.id)")
                    }
                } footer: {
                    Text("You see the screen live and can control it with touches and the keyboard. Anyone at \(computerName) sees what you do.")
                        .foregroundStyle(Theme.subtle)
                }
            case .empty(let words), .failed(let words):
                Text(words).foregroundStyle(Theme.subtle)
                Button("Try again") { Task { await model.load() } }
            }
        }
        .navigationTitle("Screen")
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        .onChange(of: model.state) { _, state in
            guard opensOnly, case .loaded(let displays) = state else { return }
            opensOnly = false
            if displays.count == 1 { watching = model.watchModel(for: displays[0]) }
        }
        .fullScreenCover(item: $watching) { m in
            NavigationStack { ScreenWatchScreen(model: m, computerName: computerName) }
        }
    }
}

/// The live view of one display of the person's computer, with the person's touches and keys going to it.
public struct ScreenWatchScreen: View {
    @Bindable var model: ScreenWatchModel
    let computerName: String
    @State private var typing = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    public init(model: ScreenWatchModel, computerName: String) { self.model = model; self.computerName = computerName }

    public var body: some View {
        VStack(spacing: 10) {
            if model.relayed {
                Text(ScreenWatchModel.relayWords).font(.footnote).foregroundStyle(Theme.subtle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("screen-relay-note")
            }

            if let notice = model.computerNotice {
                Text(notice).font(.footnote).foregroundStyle(Theme.subtle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("screen-computer-notice")
            }

            screen
                .frame(maxWidth: .infinity)
                .aspectRatio(aspect, contentMode: .fit)
                .background(Color.black, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay { cursorLayer }
                .overlay {
                    ScreenTouchSurface(active: model.canControl) { g, size in model.handle(g, in: size) }
                }
                .background {
                    ScreenKeyboard(active: model.canControl, soft: typing,
                                   onText: { model.type($0) }, onDelete: { model.deleteBackward() },
                                   onKey: { down, hid, mods in model.hardwareKey(down: down, hid: hid, modifiers: mods) },
                                   onCancelKeys: { model.cancelKeys() })
                        .frame(width: 1, height: 1).accessibilityHidden(true)
                }
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .accessibilityIdentifier("screen-picture")

            status
            controls
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12).padding(.top, 8)
        .navigationTitle(computerName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } } }
        .task { model.start() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { model.resume() } }
        .onDisappear { model.stop() }
    }

    private var aspect: CGFloat {
        let d = model.display
        guard d.width > 0, d.height > 0 else { return 16.0 / 10.0 }
        return d.width / d.height
    }

    @ViewBuilder private var screen: some View {
        switch model.state {
        case .failed(let words), .ended(let words):
            if model.framesShown > 0 { picture } else {
                Text(words).font(.callout).multilineTextAlignment(.center).foregroundStyle(.white).padding(24)
            }
        case .starting where model.framesShown == 0:
            DaybreakConnecting(loading: "Opening the screen", compact: true, retry: { model.retry() }).environment(\.colorScheme, .dark)
        default:
            picture
        }
    }

    @ViewBuilder private var picture: some View {
        if model.showsVideo {
            TabVideoRepresentable(view: model.video)
        } else if let image = model.picture {
            Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
                .accessibilityLabel("Live view of \(computerName)'s screen")
        } else {
            Color.clear
        }
    }

    /// The computer's pointer, drawn from its shape at its hotspot, scaled with the picture.
    private var cursorLayer: some View {
        GeometryReader { geo in
            if let frame = model.cursorFrame(in: geo.size), let shape = model.cursorShape {
                Image(uiImage: shape.image).resizable().interpolation(.high)
                    .frame(width: frame.width, height: frame.height)
                    .position(x: frame.midX, y: frame.midY)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
    }

    @ViewBuilder private var status: some View {
        switch model.state {
        case .starting: Text("Connecting to your computer…").font(.footnote).foregroundStyle(Theme.subtle)
        case .live: EmptyView()
        case .ended(let words), .failed(let words):
            VStack(spacing: 8) {
                if model.framesShown > 0 { Text(words).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center) }
                Button("Watch again") { model.retry() }
                    .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44)
            }
        }
    }

    @ViewBuilder private var controls: some View {
        if model.canControl {
            VStack(spacing: 8) {
                HStack {
                    Toggle("Direct touch", isOn: $model.directTouch).fixedSize()
                        .accessibilityIdentifier("screen-direct-touch")
                    Spacer()
                    Button { typing.toggle() } label: {
                        Label(typing ? "Hide keyboard" : "Keyboard", moss: typing ? .hideKeyboard : .keyboard)
                    }
                    .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44)
                    .accessibilityIdentifier("screen-keyboard")
                }
                if typing {
                    HStack(spacing: 6) {
                        ForEach(ScreenKeys.Soft.allCases, id: \.self) { k in
                            Button { model.press(k) } label: {
                                switch k {
                                case .escape, .tab: Text(k.label)
                                case .left: MossGlyph(.arrowLeft, size: 18)
                                case .up: MossGlyph(.arrowUp, size: 18)
                                case .down: MossGlyph(.arrowDown, size: 18)
                                case .right: MossGlyph(.arrowRight, size: 18)
                                }
                            }
                            .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary)
                            .frame(minWidth: 44, minHeight: 44)
                            .accessibilityLabel(k.accessibilityName)
                        }
                    }
                    // Hardware arrows always point in their physical directions.
                    .environment(\.layoutDirection, .leftToRight)
                }
                Text(model.directTouch ? "Touch where you want to click. Drag with two fingers to scroll." : "Drag to move the pointer, tap to click, tap with two fingers to right-click, drag with two fingers to scroll. Hold, then drag, to drag.")
                    .font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
            }
        }
        if let note = model.controlNote {
            Text(note).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
        }
    }
}

/// The touches over the picture: one-finger and two-finger taps, one-finger and two-finger drags, a hold then drag, an iPad
/// pointer's hover, clicks and scrolling. All reported in the surface's own points; the model turns them into input. A
/// drag the system cancels (a call, a system gesture) is reported as cancelled, so every button held is let go.
struct ScreenTouchSurface: UIViewRepresentable {
    var active: Bool
    var onGesture: (ScreenGesture, CGSize) -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.backgroundColor = .clear
        let c = context.coordinator
        let tap = UITapGestureRecognizer(target: c, action: #selector(Coordinator.tapped(_:)))
        let twoTap = UITapGestureRecognizer(target: c, action: #selector(Coordinator.twoTapped(_:)))
        twoTap.numberOfTouchesRequired = 2
        let secondary = UITapGestureRecognizer(target: c, action: #selector(Coordinator.secondaryClicked(_:)))
        secondary.buttonMaskRequired = .secondary
        let pan = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.panned(_:)))
        pan.minimumNumberOfTouches = 1; pan.maximumNumberOfTouches = 1
        pan.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue), NSNumber(value: UITouch.TouchType.pencil.rawValue)]
        // An iPad pointer's drag with its button held drags where it points, in both modes.
        let pointerDrag = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.pointerDragged(_:)))
        pointerDrag.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
        let scroll = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.scrolled(_:)))
        scroll.minimumNumberOfTouches = 2; scroll.maximumNumberOfTouches = 2
        // A trackpad's or mouse's scrolling on an iPad: scroll events only, no touches.
        let wheel = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.scrolled(_:)))
        wheel.allowedScrollTypesMask = .all
        wheel.allowedTouchTypes = []
        let hold = UILongPressGestureRecognizer(target: c, action: #selector(Coordinator.held(_:)))
        hold.minimumPressDuration = 0.35
        let hover = UIHoverGestureRecognizer(target: c, action: #selector(Coordinator.hovered(_:)))
        for g in [tap, twoTap, secondary, pan, pointerDrag, scroll, wheel, hold, hover] as [UIGestureRecognizer] { v.addGestureRecognizer(g) }
        return v
    }

    func updateUIView(_ v: UIView, context: Context) {
        v.isUserInteractionEnabled = active
        context.coordinator.parent = self
    }

    final class Coordinator: NSObject {
        var parent: ScreenTouchSurface?
        private var lastHold: CGPoint = .zero

        private func report(_ g: ScreenGesture, _ v: UIView?) {
            guard let v, let parent, parent.active else { return }
            parent.onGesture(g, v.bounds.size)
        }

        private static func phase(_ s: UIGestureRecognizer.State) -> ScreenGesturePhase? {
            switch s {
            case .began: return .began
            case .changed: return .changed
            case .ended: return .ended
            case .cancelled, .failed: return .cancelled
            default: return nil
            }
        }

        @objc func tapped(_ r: UITapGestureRecognizer) {
            if r.state == .ended { report(.tap(r.location(in: r.view)), r.view) }
        }
        @objc func twoTapped(_ r: UITapGestureRecognizer) {
            if r.state == .ended { report(.twoFingerTap(r.location(in: r.view)), r.view) }
        }
        @objc func secondaryClicked(_ r: UITapGestureRecognizer) {
            guard r.state == .ended else { return }
            let p = r.location(in: r.view)
            report(.pointerDown(p, .right), r.view)
            report(.pointerUp(p, .right), r.view)
        }
        @objc func panned(_ r: UIPanGestureRecognizer) {
            guard let phase = Self.phase(r.state) else { return }
            let t = r.translation(in: r.view)
            r.setTranslation(.zero, in: r.view)
            report(.pan(phase, at: r.location(in: r.view), delta: CGVector(dx: t.x, dy: t.y)), r.view)
        }
        @objc func pointerDragged(_ r: UIPanGestureRecognizer) {
            let p = r.location(in: r.view)
            switch r.state {
            case .began: report(.pointerDown(p, .left), r.view)
            case .changed: report(.hover(p), r.view)
            case .ended: report(.pointerUp(p, .left), r.view)
            case .cancelled, .failed: report(.cancelled, r.view)
            default: break
            }
        }
        @objc func scrolled(_ r: UIPanGestureRecognizer) {
            guard r.state == .began || r.state == .changed else { return }
            let t = r.translation(in: r.view)
            r.setTranslation(.zero, in: r.view)
            report(.scroll(at: r.location(in: r.view), delta: CGVector(dx: t.x, dy: t.y)), r.view)
        }
        @objc func held(_ r: UILongPressGestureRecognizer) {
            guard let phase = Self.phase(r.state) else { return }
            let p = r.location(in: r.view)
            let d = phase == .began ? CGVector.zero : CGVector(dx: p.x - lastHold.x, dy: p.y - lastHold.y)
            lastHold = p
            report(.press(phase, at: p, delta: d), r.view)
        }
        @objc func hovered(_ r: UIHoverGestureRecognizer) {
            if r.state == .began || r.state == .changed { report(.hover(r.location(in: r.view)), r.view) }
        }
    }
}

/// An invisible view that takes the keys while the screen can be driven: a hardware keyboard's keys as the computer's
/// virtual key codes (a key with none goes to the system as usual) whenever the view is shown, and the software
/// keyboard's text and delete while the person asked for it (`soft`; otherwise its input view is empty, so no keyboard
/// rises).
struct ScreenKeyboard: UIViewRepresentable {
    var active: Bool
    var soft: Bool
    var onText: (String) -> Void
    var onDelete: () -> Void
    /// Down or up, the key's HID usage, the modifiers held: true when it was sent.
    var onKey: (Bool, Int, UIKeyModifierFlags) -> Bool
    var onCancelKeys: () -> Void

    func makeUIView(context: Context) -> KeyView { KeyView() }

    func updateUIView(_ v: KeyView, context: Context) {
        v.onText = onText; v.onDelete = onDelete; v.onKey = onKey; v.onCancelKeys = onCancelKeys
        v.soft = soft
        if active, !v.isFirstResponder { DispatchQueue.main.async { _ = v.becomeFirstResponder() } }
        if !active, v.isFirstResponder { _ = v.resignFirstResponder() }
    }

    final class KeyView: UIView, UIKeyInput {
        var onText: (String) -> Void = { _ in }
        var onDelete: () -> Void = {}
        var onKey: (Bool, Int, UIKeyModifierFlags) -> Bool = { _, _, _ in false }
        var onCancelKeys: () -> Void = {}
        private let noKeyboard = UIView(frame: .zero)
        var soft = false { didSet { if soft != oldValue, isFirstResponder { reloadInputViews() } } }
        override var inputView: UIView? { soft ? nil : noKeyboard }
        override var canBecomeFirstResponder: Bool { true }
        var hasText: Bool { true }
        var keyboardType: UIKeyboardType = .default
        var autocorrectionType: UITextAutocorrectionType = .no
        var autocapitalizationType: UITextAutocapitalizationType = .none
        var spellCheckingType: UITextSpellCheckingType = .no
        func insertText(_ text: String) { onText(text) }
        func deleteBackward() { onDelete() }

        /// The presses whose keys were sent are not passed on: otherwise the same key would also arrive as typed text.
        private func unsent(_ presses: Set<UIPress>, down: Bool) -> Set<UIPress> {
            presses.filter { p in
                guard let key = p.key else { return true }
                return !onKey(down, key.keyCode.rawValue, key.modifierFlags)
            }
        }
        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            let rest = unsent(presses, down: true)
            if !rest.isEmpty { super.pressesBegan(rest, with: event) }
        }
        override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            let rest = unsent(presses, down: false)
            if !rest.isEmpty { super.pressesEnded(rest, with: event) }
        }
        override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            onCancelKeys()
            super.pressesCancelled(presses, with: event)
        }
    }
}
