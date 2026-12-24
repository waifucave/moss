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
        Button { open = true } label: { face }
            .popover(isPresented: $open) {
                HStack(spacing: 10) {
                    Button { open = false; copy() } label: {
                        Label("Copy", moss: .copy).font(.body).frame(height: Self.height).padding(.horizontal, 16)
                            .background(Theme.quietButtonFill, in: Capsule()).contentShape(Capsule())
                    }
                    .buttonStyle(.plain).accessibilityIdentifier("screen-copy")
                    PasteControl { given in
                        open = false
                        Task { @MainActor in paste(await ScreenClipboard.clip(from: given)) }
                    }
                    .frame(height: Self.height).fixedSize().accessibilityIdentifier("screen-paste")
                }
                .padding(14)
                .presentationCompactAdaptation(.popover)
            }
    }

    private static var height: CGFloat { 44 }
}

/// `UIPasteControl`, in the look of the button beside it.
private struct PasteControl: UIViewRepresentable {
    let pasted: ([NSItemProvider]) -> Void

    func makeUIView(context: Context) -> Holder { Holder() }
    func updateUIView(_ v: Holder, context: Context) { v.pasted = pasted }
    func sizeThatFits(_ proposal: ProposedViewSize, uiView v: Holder, context: Context) -> CGSize? {
        CGSize(width: v.control.intrinsicContentSize.width, height: max(44, v.control.intrinsicContentSize.height))
    }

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
            Section { Toggle("Direct touch", isOn: $model.directTouch).accessibilityIdentifier("screen-direct-touch") }
            if let n = model.numbers {
                Section {
                    Button {} label: {
                        Text(n.line)
                        if let why = n.why { Text(why) }
                    }
                    .disabled(true).accessibilityIdentifier("screen-numbers")
                }
            }
        } label: { face }
    }
}

/// The phone doesn't lock itself while a screen is watched: only while that view is in front and its pictures come, never once the watch has ended.
@MainActor enum PhoneAwake {
    static func keep(_ on: Bool) {
        if UIApplication.shared.isIdleTimerDisabled != on { UIApplication.shared.isIdleTimerDisabled = on }
    }
}
