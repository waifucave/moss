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
        CardList {
            switch model.state {
            case .loading:
                DaybreakConnecting(loading: phoneText("Opening displays"), compact: true, retry: { await model.load() })
            case .loaded(let displays):
                Section {
                    ForEach(displays) { d in
                        Button { watching = model.watchModel(for: d) } label: {
                            LabeledContent(d.name, value: d.sizeText).foregroundStyle(.primary)
                        }
                        .accessibilityIdentifier("screen-display-\(d.id)")
                    }
                } footer: {
                    Text(phoneText("You see the screen live and can control it with touches and the keyboard. Anyone at {0} sees what you do.", computerName))
                        .foregroundStyle(Theme.subtle).cardNote()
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
            NavigationStack { ScreenWatchScreen(model: m, computerName: computerName, displays: model.displays, away: model.away, watch: { model.watchModel(for: $0) }) }
        }
    }
}

/// The live view of a display of the person's computer, with the person's touches and keys going to it: upright with its controls below, and on its side
/// with the picture over the whole phone.
public struct ScreenWatchScreen: View {
    @State private var model: ScreenWatchModel
    /// All the computer's displays, the watched one among them.
    let displays: [ComputerDisplay]
    /// What can't be done from here while no one is there.
    let away: [String]
    let watch: (ComputerDisplay) -> ScreenWatchModel
    let computerName: String
    @State private var typing: Bool
    @State private var zoom = ScreenZoom()
    /// The buttons that lie over the picture's edge are there.
    @State private var buttonsOver = true
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    public init(model: ScreenWatchModel, computerName: String, displays: [ComputerDisplay], away: [String] = [], watch: @escaping (ComputerDisplay) -> ScreenWatchModel, typing: Bool = false) {
        _model = State(initialValue: model); self.computerName = computerName; self.displays = displays; self.away = away; self.watch = watch; _typing = State(initialValue: typing)
    }

    public var body: some View {
        GeometryReader { page in
            let wide = page.size.width > page.size.height + 80
            Group {
                if wide { lying(page) } else { upright(page.size) }
            }
            .toolbar(wide ? .hidden : .visible, for: .navigationBar)
            .statusBarHidden(wide)
        }
        .navigationTitle(computerName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } } }
        .task(id: ObjectIdentifier(model)) { model.start() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { model.resume() } else if phase == .background { model.rest() }
        }
        .onChange(of: scenePhase == .active && model.state == .live, initial: true) { _, seen in PhoneAwake.keep(seen) }
        .onAppear { PhoneOrientation.mayTurn(true) }
        .onDisappear { model.stop(); PhoneAwake.keep(false); PhoneOrientation.mayTurn(false) }
    }

    /// The picture alone near the top, as high as it is, with its buttons under it; made larger it takes what height there is.
    private func upright(_ page: CGSize) -> some View {
        let display = model.display.size
        let high = display.width > 0 ? (page.width - 24) * display.height / display.width * zoom.scale : page.height
        return VStack(spacing: 12) {
            if model.relayed { note(phoneText(ScreenWatchModel.relayWords), "screen-relay-note") }
            if let notice = model.computerNotice { note(notice, "screen-computer-notice") }
            if let words = model.session?.words { note(words, "screen-session") }
            room(on: .clear).overlay(alignment: .bottom) { said }.frame(maxHeight: max(1, high)).clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous)).layoutPriority(1)
            status
            if model.canControl {
                HStack(spacing: 12) { keyboardButton; buttons }
                Text(phoneText(ScreenWatchModel.inControlWords)).font(.footnote).foregroundStyle(Theme.subtle).accessibilityIdentifier("screen-in-control")
                if !typing { Text(help).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true) }
            }
            controlNote
            if !typing, !away.isEmpty, model.state == .live {
                ScrollView { awayLines.padding(.top, 8) }.scrollBounceBehavior(.basedOnSize).frame(maxHeight: .infinity)
            } else { Spacer(minLength: 0) }
            if model.canControl, typing { keys }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
    }

    /// The picture has the whole phone, its buttons beside it; where there is no room for them they lie over its edge until he works.
    private func lying(_ page: GeometryProxy) -> some View {
        let safe = page.safeAreaInsets
        let whole = CGSize(width: page.size.width + safe.leading + safe.trailing, height: page.size.height + safe.top + safe.bottom)
        let side = ScreenSide(page: whole, left: safe.leading, right: safe.trailing, cameraLeft: PhoneOrientation.cameraLeft, display: model.display.size)
        let edge: Alignment = side.onLeft ? .leading : .trailing
        return VStack(spacing: 6) {
            HStack(spacing: 0) {
                if side.onLeft, side.beside { column.frame(width: side.left) } else { Color.clear.frame(width: side.left) }
                room(on: .black, onWork: { if !side.beside, buttonsOver { withAnimation(.easeOut(duration: 0.25)) { buttonsOver = false } } })
                    .overlay(alignment: edge) {
                        if !side.beside {
                            if buttonsOver { column.padding(8).transition(.opacity) } else { edgeTap }
                        }
                    }
                    .overlay(alignment: .bottom) { VStack(spacing: 4) { said; status; controlNote }.padding(8) }
                if !side.onLeft, side.beside { column.frame(width: side.right) } else { Color.clear.frame(width: side.right) }
            }
            .environment(\.layoutDirection, .leftToRight)
            .ignoresSafeArea(.container, edges: [.vertical, .horizontal])
            if model.canControl, typing { keys.padding(.bottom, 4) }
        }
        .background(Color.black.ignoresSafeArea())
        .environment(\.colorScheme, .dark)
    }

    /// The buttons on its side, one under the other; while he types only what the little height needs.
    private var column: some View {
        VStack(spacing: 8) {
            control(.close, phoneText("Done"), "screen-done") { dismiss() }
            if model.canControl {
                keyboardButton
                if !typing { buttons }
            }
        }
        .frame(maxHeight: .infinity)
    }

    /// Where the buttons were: a tap at the edge brings them back.
    private var edgeTap: some View {
        Capsule().fill(.white.opacity(0.45)).frame(width: 4, height: 40)
            .padding(.horizontal, 6).frame(maxHeight: .infinity).contentShape(Rectangle())
            .onTapGesture { withAnimation(.easeOut(duration: 0.2)) { buttonsOver = true } }
            .accessibilityElement().accessibilityLabel("Show the buttons").accessibilityAddTraits(.isButton).accessibilityIdentifier("screen-edge")
    }

    /// About what he just did, over the picture's lower edge for a moment.
    @ViewBuilder private var said: some View {
        if let words = model.said {
            Text(words).font(.footnote).multilineTextAlignment(.center).padding(.horizontal, 14).padding(.vertical, 8)
                .glassEffect(.regular, in: .rect(cornerRadius: 16, style: .continuous)).padding(8)
                .transition(.opacity).accessibilityIdentifier("screen-said")
                .onAppear { AccessibilityNotification.Announcement(words).post() }
                .id(words)
        }
    }

    /// The computer's own sentences, said before he relies on it.
    private var awayLines: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("When no one is there").font(.footnote.weight(.semibold)).accessibilityAddTraits(.isHeader)
            ForEach(away, id: \.self) { Text($0).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("screen-away")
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
        model.directTouch ? phoneText("Touch where you want to click. Drag with two fingers to scroll, pinch to zoom.")
            : phoneText("Drag to move the pointer, tap to click, tap with two fingers to right-click. Drag with two fingers to scroll, pinch to zoom. Hold, then drag, to drag.")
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
            .onChange(of: geo.size, initial: true) { _, size in zoom.lay(room: size, display: model.display.size) }
            .onChange(of: ObjectIdentifier(model)) { _, _ in
                zoom = ScreenZoom()
                zoom.lay(room: geo.size, display: model.display.size)
            }
        }
        .background {
            ScreenKeyboard(active: model.canControl, soft: typing,
                           onText: { model.type($0) }, onDelete: { model.deleteBackward() },
                           onKey: { down, hid, mods in model.hardwareKey(down: down, hid: hid, modifiers: mods) },
                           onCancelKeys: { model.cancelKeys() },
                           pastes: model.canShareClipboard, onPaste: { given in
                               guard let given else { return model.pasteKeys() }
                               Task { model.paste(await ScreenClipboard.clip(from: given)) }
                           })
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
            DaybreakConnecting(loading: phoneText("Opening the screen"), compact: true, retry: { model.retry() }).environment(\.colorScheme, .dark)
        default:
            picture
        }
    }

    @ViewBuilder private var picture: some View {
        if model.showsVideo {
            TabVideoRepresentable(view: model.video)
        } else if let image = model.picture {
            Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
                .accessibilityLabel(phoneText("Live view of {0}'s screen", computerName))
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
        control(typing ? .hideKeyboard : .keyboard, typing ? phoneText("Hide keyboard") : phoneText("Keyboard"), "screen-keyboard") { typing.toggle() }
    }

    @ViewBuilder private var buttons: some View {
        if model.canShareClipboard {
            ScreenClipboardButton(copy: { model.copy() }, paste: { model.paste($0) }) { face(.clipboard) }
                .buttonStyle(.glass).buttonBorderShape(.circle).accessibilityLabel("Clipboard").accessibilityIdentifier("screen-clipboard")
        }
        if model.canHear {
            control(model.hears ? .volume : .mute, phoneText("Sound"), "screen-sound") { model.setSound(!model.hears) }
                .accessibilityValue(model.hears ? phoneText("On") : phoneText("Off"))
        }
        control(.rotateDevice, phoneText("Turn the picture"), "screen-turn") { PhoneOrientation.turn() }
        ScreenMoreMenu(model: model, displays: displays, show: show) { face(.more) }
            .buttonStyle(.glass).buttonBorderShape(.circle).accessibilityLabel("More").accessibilityIdentifier("screen-more")
    }

    private func face(_ icon: MossIcon) -> some View { MossGlyph(icon, size: 20).frame(width: 30, height: 30) }

    private func control(_ icon: MossIcon, _ name: String, _ id: String, _ press: @escaping () -> Void) -> some View {
        Button(action: press) { face(icon) }
            .buttonStyle(.glass).buttonBorderShape(.circle).accessibilityLabel(name).accessibilityIdentifier(id)
    }

    /// Another display of the same computer, in the same place.
    private func show(_ id: UInt32) {
        guard id != model.display.id, let next = displays.first(where: { $0.id == id }) else { return }
        let direct = model.directTouch, hears = model.hears
        model.stop()
        model = watch(next)
        model.directTouch = direct
        model.wantsSound = hears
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
    /// ⌘V on a keyboard attached to the phone pastes what is on the phone, as on a computer.
    var pastes = false
    /// What that paste brings; nil: iOS brought nothing, and the keys go there as they are.
    var onPaste: ([NSItemProvider]?) -> Void = { _ in }

    func makeUIView(context: Context) -> KeyView { KeyView() }

    func updateUIView(_ v: KeyView, context: Context) {
        v.onText = onText; v.onDelete = onDelete; v.onKey = onKey; v.onCancelKeys = onCancelKeys
        v.pastes = pastes; v.onPaste = onPaste
        v.soft = soft
        if active, !v.isFirstResponder { DispatchQueue.main.async { _ = v.becomeFirstResponder() } }
        if !active, v.isFirstResponder { _ = v.resignFirstResponder() }
    }

    final class KeyView: UIView, UIKeyInput {
        var onText: (String) -> Void = { _ in }
        var onDelete: () -> Void = {}
        var onKey: (Bool, Int, UIKeyModifierFlags) -> Bool = { _, _, _ in false }
        var onCancelKeys: () -> Void = {}
        var pastes = false
        var onPaste: ([NSItemProvider]?) -> Void = { _ in }
        private var pasting: DispatchWorkItem?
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

        /// The system's own Paste, by its keys: what is on the phone's clipboard is read here and nowhere else.
        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            action == #selector(paste(_:)) ? pastes : super.canPerformAction(action, withSender: sender)
        }
        override func paste(_ sender: Any?) {
            pasting?.cancel(); pasting = nil
            onPaste(UIPasteboard.general.itemProviders)
        }
        private func isPaste(_ key: UIKey) -> Bool {
            pastes && key.keyCode == .keyboardV && key.modifierFlags.intersection([.command, .shift, .alternate, .control]) == .command
        }

        /// The presses whose keys were sent are not passed on: otherwise the same key would also arrive as typed text.
        private func unsent(_ presses: Set<UIPress>, down: Bool) -> Set<UIPress> {
            presses.filter { p in
                guard let key = p.key else { return true }
                if isPaste(key) {
                    guard down else { return true }
                    // iOS turns it into its Paste; where it doesn't, the keys do there what they do.
                    let late = DispatchWorkItem { [weak self] in self?.pasting = nil; self?.onPaste(nil) }
                    pasting?.cancel(); pasting = late
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: late)
                    return true
                }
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
