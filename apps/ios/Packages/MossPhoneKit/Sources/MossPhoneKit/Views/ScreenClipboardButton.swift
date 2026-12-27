import SwiftUI
import UIKit

/// Copy and paste between the phone and the watched screen: one button, and beside it, once pressed, the two. Paste is the system's own paste button, whose
/// press is the person's word: iOS asks nothing then, and the phone's clipboard is handed over for that press only.
struct ScreenClipboardButton<Face: View>: View {
    let copy: () -> Void
    let paste: (ScreenClip?) -> Void
    @ViewBuilder let face: Face
    @State private var open = false
    /// The system's button has no width of its own: both have this one, whatever the letters' size.
    @ScaledMetric private var letters = 118.0
    @ScaledMetric private var line = 44.0
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        Button { open = true } label: { face }
            .popover(isPresented: $open) {
                let sides = type.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
                sides {
                    Button { open = false; copy() } label: {
                        Label(phoneText("Copy"), moss: .copy).font(.body).lineLimit(1).frame(width: width, height: height)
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
                .presentationCompactAdaptation(.popover)
            }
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

/// What there is to choose and to know beside the buttons: the computer's displays, how touches point, and how the watch runs. A view of its own, so that
/// the figures, new every second, redraw only it.
struct ScreenMoreMenu<Face: View>: View {
    @Bindable var model: ScreenWatchModel
    let displays: [ComputerDisplay]
    let show: (UInt32) -> Void
    @ViewBuilder let face: Face

    var body: some View {
        Menu {
            if displays.count > 1 {
                Picker("Display", selection: Binding(get: { model.display.id }, set: { show($0) })) {
                    ForEach(displays) { d in Text("\(d.name), \(d.sizeText)").tag(d.id) }
                }
                .pickerStyle(.inline)
            }
            Section {
                Toggle("Direct touch", isOn: $model.directTouch).accessibilityIdentifier("screen-direct-touch")
            } header: {
                // A menu's heading: to be read, not pressed, and never as faint as an item that can't be.
                if let n = model.numbers { Text([n.line, n.why].compactMap(\.self).joined(separator: "\n")).accessibilityIdentifier("screen-numbers") }
            }
        } label: { face }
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
