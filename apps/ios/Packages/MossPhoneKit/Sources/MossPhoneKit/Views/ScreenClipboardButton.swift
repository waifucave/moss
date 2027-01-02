import SwiftUI
import UIKit

/// Copy and paste between the phone and the watched screen: one button, and beside it, once pressed, the two. Paste is the system's own paste button, whose
/// press is the person's word: iOS asks nothing then, and the phone's clipboard is handed over for that press only.
struct ScreenClipboardButton<Face: View>: View {
    let copy: () -> Void
    let paste: (ScreenClip?) -> Void
    @ViewBuilder let face: Face
    @State private var open = false

    var body: some View {
        Button { open = true } label: { face }.screenClipboard(open: $open, copy: copy, paste: paste)
    }
}

extension View {
    /// Copy and paste beside this view, once asked for.
    func screenClipboard(open: Binding<Bool>, copy: @escaping () -> Void, paste: @escaping (ScreenClip?) -> Void) -> some View {
        popover(isPresented: open) { ScreenClipboardChoice(open: open, copy: copy, paste: paste).presentationCompactAdaptation(.popover) }
    }
}

private struct ScreenClipboardChoice: View {
    @Binding var open: Bool
    let copy: () -> Void
    let paste: (ScreenClip?) -> Void
    /// The system's button has no width of its own: both have this one, whatever the letters' size.
    @ScaledMetric private var letters = 118.0
    @ScaledMetric private var line = 44.0
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        let sides = type.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
        sides {
            Button { open = false; copy() } label: {
                FadingLabel(phoneText("Copy"), moss: .copy, wrapLines: 1).font(.body).frame(width: width, height: height)
                    .background(Theme.quietButtonFill, in: Capsule()).contentShape(Capsule())
            }
            .buttonStyle(.plain).accessibilityIdentifier("screen-copy")
            PasteControl { given in
                open = false
                Task { @MainActor in paste(await ScreenClipboard.clip(from: given)) }
            }
            .frame(width: width, height: height).accessibilityIdentifier("screen-paste")
        }
        .padding(14)
    }

    private var width: CGFloat { min(letters, 280) }
    private var height: CGFloat { max(44, min(line, 76)) }
}

/// `UIPasteControl`, in the look of the button beside it.
private struct PasteControl: UIViewRepresentable {
    let pasted: ([NSItemProvider]) -> Void

    func makeUIView(context: Context) -> Holder { Holder() }
    func updateUIView(_ v: Holder, context: Context) { v.pasted = pasted }

    final class Holder: UIView {
        var pasted: ([NSItemProvider]) -> Void = { _ in }
        let control: UIPasteControl

        init() {
            let c = UIPasteControl.Configuration()
            c.displayMode = .iconAndLabel
            c.cornerStyle = .capsule
            c.baseBackgroundColor = UIColor(Theme.quietButtonFill)
            c.baseForegroundColor = .label
            control = UIPasteControl(configuration: c)
            super.init(frame: .zero)
            pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: ScreenClipboard.types)
            control.target = self
            control.translatesAutoresizingMaskIntoConstraints = false
            addSubview(control)
            NSLayoutConstraint.activate([
                control.leadingAnchor.constraint(equalTo: leadingAnchor), control.trailingAnchor.constraint(equalTo: trailingAnchor),
                control.topAnchor.constraint(equalTo: topAnchor), control.bottomAnchor.constraint(equalTo: bottomAnchor),
            ])
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        override func paste(itemProviders: [NSItemProvider]) { pasted(itemProviders) }
    }
}

/// The computer's displays, the shown one ticked.
struct ScreenDisplayPicker: View {
    let displays: [ComputerDisplay]
    let shown: UInt32
    let show: (UInt32) -> Void
    var body: some View {
        Picker("Display", selection: Binding(get: { shown }, set: { show($0) })) {
            ForEach(displays) { d in Text(ComputerDisplay.title(d, among: displays)).tag(d.id) }
        }
        .pickerStyle(.inline)
    }
}

/// What has no button of its own where there is little room, and is under More instead.
enum ScreenMoreHolds { case displays, sound, clipboard }

/// What there is to choose and to know beside the buttons: how touches point, how the watch runs, and what has no room beside it. A view of its own, so that
/// the figures, new every second, redraw only it.
struct ScreenMoreMenu<Face: View>: View {
    let model: ScreenWatchModel
    let displays: [ComputerDisplay]
    let holds: Set<ScreenMoreHolds>
    @State private var clipboard = false
    let show: (UInt32) -> Void
    @ViewBuilder let face: Face

    var body: some View {
        Menu {
            Button { PhoneOrientation.turn() } label: { Label(phoneText("Turn the picture"), moss: .rotateDevice) }.accessibilityIdentifier("screen-turn")
            if holds.contains(.displays), displays.count > 1 { ScreenDisplayPicker(displays: displays, shown: model.display.id, show: show) }
            Section {
                if holds.contains(.clipboard), model.canShareClipboard {
                    Button { clipboard = true } label: { Label(phoneText("Clipboard"), moss: .clipboard) }.accessibilityIdentifier("screen-clipboard")
                }
                if holds.contains(.sound), model.canChooseSound {
                    ScreenSoundUnderMore(model: model)
                } else if holds.contains(.sound), model.canHear {
                    Toggle("Sound", isOn: Binding(get: { model.hears }, set: { model.setSound($0) })).accessibilityIdentifier("screen-sound")
                }
                Toggle("Direct touch", isOn: Binding(get: { model.directTouch }, set: { model.directTouch = $0; UserDefaults.standard.set($0, forKey: ScreenWatchModel.touchKey) })).accessibilityIdentifier("screen-direct-touch")
            } header: {
                // A menu's heading: to be read, not pressed, and never as faint as an item that can't be.
                if let n = model.numbers { Text([n.line, n.why].compactMap(\.self).joined(separator: "\n")).accessibilityIdentifier("screen-numbers") }
            }
        } label: { face }
        .screenClipboard(open: $clipboard, copy: { model.copy() }, paste: { model.paste($0) })
    }
}

/// The phone doesn't lock itself while a screen is watched: only while that view is in front and its pictures come, never once the watch has ended.
@MainActor enum PhoneAwake {
    private(set) static var kept = false

    static func keep(_ on: Bool) {
        kept = on
        if UIApplication.shared.isIdleTimerDisabled != on { UIApplication.shared.isIdleTimerDisabled = on }
    }
}
