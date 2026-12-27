import SwiftUI
import UIKit

extension ScreenWatchModel: Identifiable {
    nonisolated public var id: ObjectIdentifier { ObjectIdentifier(self) }
}

/// A computer's screen: its main display at once. Another display is chosen there; only what went wrong stands here.
public struct ScreenDisplaysScreen: View {
    @State private var model: ScreenDisplaysModel
    @State private var watching: ScreenWatchModel?
    @Environment(\.dismiss) private var dismiss
    let computerName: String
    /// It has the page to itself, so it brings its own Done.
    let whole: Bool

    public init(model: ScreenDisplaysModel, computerName: String, whole: Bool = false) {
        _model = State(initialValue: model); self.computerName = computerName; self.whole = whole
    }

    public var body: some View {
        if let watching {
            ScreenWatchScreen(model: watching, computerName: computerName, displays: model.displays, watch: { model.watchModel(for: $0) })
                .navigationBarBackButtonHidden()
        } else {
            Group {
                switch model.state {
                case .loading, .loaded:
                    DaybreakConnecting(loading: "Opening the screen", retry: { await model.load() })
                case .empty(let words), .failed(let words):
                    ContentUnavailableView { Label(words, moss: .monitor, size: 48) } actions: {
                        Button("Try again") { Task { await model.load() } }.buttonStyle(.bordered).controlSize(.large).padding(.top, 12)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .navigationTitle(computerName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { if whole { ToolbarItem(placement: .topBarTrailing) { Button { dismiss() } label: { MossGlyph(.close, size: 22) }.accessibilityLabel("Done").accessibilityIdentifier("environment-screen-done") } } }
            .task { await model.load() }
            .onChange(of: model.state) { if let first = model.displays.first { watching = model.watchModel(for: first) } }
        }
    }
}

/// The live view of a display of the person's computer, with the person's touches and keys going to it: upright with its controls below, and on its side
/// with the picture over the whole phone.
public struct ScreenWatchScreen: View {
    @State private var model: ScreenWatchModel
    /// All the computer's displays, the watched one among them.
    let displays: [ComputerDisplay]
    let watch: (ComputerDisplay) -> ScreenWatchModel
    let computerName: String
    /// What the button that ends it says; nil: a cross.
    let done: String?
    @State private var typing: Bool
    @State private var zoom = ScreenZoom()
    @State private var shot: URL?
    @State private var flash = false
    /// The keyboard came up for the computer's search.
    @State private var searching = false
    /// The buttons that lie over the picture's edge are there.
    @State private var buttonsOver = true
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    public init(model: ScreenWatchModel, computerName: String, displays: [ComputerDisplay], watch: @escaping (ComputerDisplay) -> ScreenWatchModel, typing: Bool = false, done: String? = nil) {
        _model = State(initialValue: model); self.computerName = computerName; self.done = done; self.displays = displays; self.watch = watch; _typing = State(initialValue: typing)
    }

    public var body: some View {
        GeometryReader { page in
            let wide = page.size.width > page.size.height + 80
            Group {
                if wide { lying(page) } else { upright(page.size) }
            }
            .overlay { if model.canControl { ScreenFan(acts: ScreenFanAct.allCases, act: fan).ignoresSafeArea() } }
            .overlay { Color.white.opacity(flash ? 0.85 : 0).ignoresSafeArea().allowsHitTesting(false) }
            .toolbar(wide ? .hidden : .visible, for: .navigationBar)
            .statusBarHidden(wide)
        }
        .sheet(isPresented: Binding(get: { shot != nil }, set: { if !$0 { shot = nil } })) { if let shot { ShareSheet(url: shot).presentationDetents([.medium, .large]) } }
        .navigationTitle(computerName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if let done { Button(done) { dismiss() } } else { Button { dismiss() } label: { MossGlyph(.close, size: 22) }.accessibilityLabel("Done") }
            }
        }
        .task(id: ObjectIdentifier(model)) { model.start() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { model.resume() } }
        .onAppear { PhoneOrientation.mayTurn(true) }
        .onDisappear { model.stop(); PhoneOrientation.mayTurn(false) }
    }

    /// From the left edge.
    private func fan(_ act: ScreenFanAct) {
        switch act {
        case .keyboard: searching = false; typing.toggle()
        case .search: model.press(act); searching = true; typing = true
        case .screenshot:
            flash = true
            withAnimation(.easeOut(duration: 0.35)) { flash = false }
            shot = model.screenshot()
        default: model.press(act)
        }
    }

    /// The picture alone near the top, as high as it is, with its buttons under it; made larger it takes what height there is.
    private func upright(_ page: CGSize) -> some View {
        let display = model.display.size
        let high = display.width > 0 ? (page.width - 24) * display.height / display.width * zoom.scale : page.height
        return VStack(spacing: 12) {
            if model.relayed { note(ScreenWatchModel.relayWords, "screen-relay-note") }
            if let notice = model.computerNotice { note(notice, "screen-computer-notice") }
            room(on: .clear).frame(maxHeight: max(1, high)).clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous)).layoutPriority(1)
            status
            if model.canControl {
                HStack(spacing: 12) { keyboardButton; buttons }
                if !typing { Text(help).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true) }
            }
            controlNote
            Spacer(minLength: 0)
            if model.canControl, typing { keys }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
    }

    /// The picture has the whole phone, its buttons at its right whichever way the phone lies (the owner's word); where there is no room for them they lie over its edge until he works.
    private func lying(_ page: GeometryProxy) -> some View {
        let safe = page.safeAreaInsets
        let whole = CGSize(width: page.size.width + safe.leading + safe.trailing, height: page.size.height + safe.top + safe.bottom)
        let side = ScreenSide(page: whole, left: safe.leading, right: safe.trailing, cameraLeft: true, display: model.display.size)
        return VStack(spacing: 6) {
            HStack(spacing: 0) {
                Color.clear.frame(width: side.left)
                room(on: .black, onWork: { if !side.beside, buttonsOver { withAnimation(.easeOut(duration: 0.25)) { buttonsOver = false } } })
                    .overlay(alignment: .trailing) {
                        if !side.beside {
                            if buttonsOver { column.padding(8).transition(.opacity) } else { edgeTap }
                        }
                    }
                    .overlay(alignment: .bottom) { VStack(spacing: 4) { status; controlNote }.padding(8) }
                if side.beside { column.frame(width: side.right) } else { Color.clear.frame(width: side.right) }
            }
            .environment(\.layoutDirection, .leftToRight)
            .ignoresSafeArea(.container, edges: [.vertical, .horizontal])
            if model.canControl, typing { keys.padding(.bottom, 4) }
        }
        .background(Color.black.ignoresSafeArea())
        .environment(\.colorScheme, .dark)
    }

    /// The buttons on its side: the cross on top. The middle stays free, where the camera is when the phone lies the other way round; the ends keep
    /// off the phone's round corners.
    private var column: some View {
        VStack(spacing: 8) {
            control(.close, done ?? "Done", "screen-done") { dismiss() }
            if model.canControl { keyboardButton }
            Spacer(minLength: 0)
            if model.canControl, !typing { moreButton(displaysToo: true) }
        }
        .padding(.vertical, 22)
        .frame(maxHeight: .infinity)
    }

    /// Where the buttons were: a tap at the edge brings them back.
    private var edgeTap: some View {
        Capsule().fill(.white.opacity(0.45)).frame(width: 4, height: 40)
            .padding(.horizontal, 6).frame(maxHeight: .infinity).contentShape(Rectangle())
            .onTapGesture { withAnimation(.easeOut(duration: 0.2)) { buttonsOver = true } }
            .accessibilityElement().accessibilityLabel("Show the buttons").accessibilityAddTraits(.isButton).accessibilityIdentifier("screen-edge")
    }

    @ViewBuilder private var controlNote: some View {
        if let note = model.controlNote {
            Text(note).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func note(_ words: String, _ id: String) -> some View {
        Text(words).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier(id)
    }

    private var help: String {
        model.directTouch ? "Touch where you want to click. Drag with two fingers to scroll, pinch to zoom. Swipe in from the left edge for more."
            : "Drag to move the pointer, tap to click, tap with two fingers to right-click. Drag with two fingers to scroll, pinch to zoom. Hold, then drag, to drag. Swipe in from the left edge for more."
    }

    // MARK: The picture

    /// The room for the picture, and in it the picture as large as the person made it. The whole room takes touches, beside the picture too; `onWork` hears
    /// of each.
    private func room(on ground: Color, onWork: @escaping () -> Void = {}) -> some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                ground
                screen
                    .frame(width: max(1, zoom.size.width), height: max(1, zoom.size.height))
                    .background(Color.black)
                    .overlay { cursorLayer }
                    .offset(x: zoom.origin.x, y: zoom.origin.y)
                    .accessibilityIdentifier("screen-picture")
                ScreenTouchSurface(active: model.canControl, zooms: model.framesShown > 0, onGesture: { g, _ in
                    onWork()
                    model.handle(zoom.onPicture(g), in: zoom.size)
                    if !model.directTouch { zoom.follow(model.pointer.position, display: model.display.size) }
                }, onPinch: { factor, at, by in
                    onWork()
                    zoom.pinch(factor, around: at, by: by)
                })
            }
            .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
            .clipped()
            .onChange(of: geo.size, initial: true) { _, size in
                zoom.lay(room: size, display: model.display.size)
                // The keyboard took its room: what he writes in stays in sight, the last place he clicked or the computer's search near its top.
                if typing { zoom.follow(searching ? CGPoint(x: model.display.width / 2, y: model.display.height * 0.2) : model.pointer.position, display: model.display.size) }
            }
            .onChange(of: ObjectIdentifier(model)) { _, _ in
                zoom = ScreenZoom()
                zoom.lay(room: geo.size, display: model.display.size)
            }
        }
        .background {
            ScreenKeyboard(active: model.canControl, soft: typing,
                           onText: { model.type($0) }, onDelete: { model.deleteBackward() },
                           onKey: { down, hid, mods in model.hardwareKey(down: down, hid: hid, modifiers: mods) },
                           onCancelKeys: { model.cancelKeys() })
                .frame(width: 1, height: 1).accessibilityHidden(true)
        }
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
            if let frame = model.cursorFrame(in: geo.size, least: 0.75), let shape = model.cursorShape {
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
        case .starting: Text("Connecting to your environment…").font(.footnote).foregroundStyle(Theme.subtle)
        case .live: EmptyView()
        case .ended(let words), .failed(let words):
            VStack(spacing: 8) {
                if model.framesShown > 0 { Text(words).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true) }
                Button("Watch again") { model.retry() }
                    .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44)
            }
        }
    }

    // MARK: The controls

    private var keyboardButton: some View {
        control(typing ? .hideKeyboard : .keyboard, typing ? "Hide keyboard" : "Keyboard", "screen-keyboard") { searching = false; typing.toggle() }
    }

    @ViewBuilder private var buttons: some View {
        if displays.count > 1 {
            Menu { displayPicker } label: { MossGlyph(.monitor, size: 20).frame(width: 30, height: 30) }
                .buttonStyle(.glass).buttonBorderShape(.circle).accessibilityLabel("Display").accessibilityIdentifier("screen-displays")
        }
        moreButton(displaysToo: false)
    }

    private var displayPicker: some View {
        Picker("Display", selection: Binding(get: { model.display.id }, set: { show($0) })) {
            ForEach(displays) { d in Text("\(d.name), \(d.sizeText)").tag(d.id) }
        }
    }

    /// `displaysToo`: the other displays are chosen here, where there is no room for a button of their own.
    private func moreButton(displaysToo: Bool) -> some View {
        Menu {
            Button { PhoneOrientation.turn() } label: { Label("Turn the picture", moss: .rotateDevice) }.accessibilityIdentifier("screen-turn")
            if displaysToo, displays.count > 1 { displayPicker }
            Toggle("Direct touch", isOn: Bindable(model).directTouch).accessibilityIdentifier("screen-direct-touch")
        } label: { MossGlyph(.more, size: 20).frame(width: 30, height: 30) }
            .buttonStyle(.glass).buttonBorderShape(.circle).accessibilityLabel("More").accessibilityIdentifier("screen-more")
    }

    private func control(_ icon: MossIcon, _ name: String, _ id: String, _ press: @escaping () -> Void) -> some View {
        Button(action: press) { MossGlyph(icon, size: 20).frame(width: 30, height: 30) }
            .buttonStyle(.glass).buttonBorderShape(.circle).accessibilityLabel(name).accessibilityIdentifier(id)
    }

    /// Another display of the same computer, in the same place.
    private func show(_ id: UInt32) {
        guard id != model.display.id, let next = displays.first(where: { $0.id == id }) else { return }
        let direct = model.directTouch
        model.stop()
        model = watch(next)
        model.directTouch = direct
    }

    /// The keys the phone's keyboard lacks, in one row that scrolls. A modifier is held for the next key.
    private var keys: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach([ScreenKeys.Soft.escape, .tab], id: \.self, content: key)
                ForEach(ScreenKeys.modifiers(model.display.os), id: \.modifier) { m in
                    let on = model.heldForNext.contains(m.modifier)
                    Button { model.toggle(m.modifier) } label: { Text(m.label).frame(minWidth: 20) }
                        .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(on ? Color(uiColor: .systemBackground) : .primary)
                        // Held, it is filled: which one is down must be seen at a glance.
                        .background(on ? Theme.inverse : .clear, in: Capsule())
                        .frame(minWidth: 44, minHeight: 44)
                        .accessibilityLabel(m.name).accessibilityAddTraits(on ? .isSelected : [])
                        .accessibilityIdentifier("screen-key-\(m.modifier.rawValue)")
                }
                ForEach(ScreenKeys.Soft.allCases.dropFirst(2), id: \.self, content: key)
            }
        }
        // Hardware arrows always point in their physical directions.
        .environment(\.layoutDirection, .leftToRight)
        .accessibilityIdentifier("screen-keys")
    }

    private func key(_ k: ScreenKeys.Soft) -> some View {
        Button { model.press(k) } label: {
            switch k {
            case .left: MossGlyph(.arrowLeft, size: 18)
            case .up: MossGlyph(.arrowUp, size: 18)
            case .down: MossGlyph(.arrowDown, size: 18)
            case .right: MossGlyph(.arrowRight, size: 18)
            default: Text(k.label).fixedSize()
            }
        }
        .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary)
        .frame(minWidth: 44, minHeight: 44)
        .accessibilityLabel(k.accessibilityName)
    }
}

/// The touches over the picture: one-finger and two-finger taps, one-finger and two-finger drags, a hold then drag, an iPad
/// pointer's hover, clicks and scrolling. All reported in the surface's own points; the model turns them into input. A
/// drag the system cancels (a call, a system gesture) is reported as cancelled, so every button held is let go.
struct ScreenTouchSurface: UIViewRepresentable {
    /// The touches go to the computer.
    var active: Bool
    /// There is a picture to make larger, whether or not it can be controlled.
    var zooms: Bool
    var onGesture: (ScreenGesture, CGSize) -> Void
    /// Two fingers apart or together: the factor since the last report, where, and how far both moved.
    var onPinch: (CGFloat, CGPoint, CGVector) -> Void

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
        // The button is only asked of a pointer: without this a finger's tap is a right-click too.
        secondary.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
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
        let pinch = UIPinchGestureRecognizer(target: c, action: #selector(Coordinator.pinched(_:)))
        let hover = UIHoverGestureRecognizer(target: c, action: #selector(Coordinator.hovered(_:)))
        for g in [tap, twoTap, secondary, pan, pointerDrag, scroll, wheel, pinch, hold, hover] as [UIGestureRecognizer] { v.addGestureRecognizer(g) }
        return v
    }

    func updateUIView(_ v: UIView, context: Context) {
        v.isUserInteractionEnabled = active || zooms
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
        private var lastPinch: CGPoint = .zero
        @objc func pinched(_ r: UIPinchGestureRecognizer) {
            guard let parent, parent.zooms, r.numberOfTouches >= 2 || r.state == .began else { return }
            let p = r.location(in: r.view)
            if r.state == .began { lastPinch = p }
            guard r.state == .began || r.state == .changed else { return }
            parent.onPinch(r.scale, p, CGVector(dx: p.x - lastPinch.x, dy: p.y - lastPinch.y))
            r.scale = 1
            lastPinch = p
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
