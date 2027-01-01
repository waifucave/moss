import SwiftUI

/// Whose sound of the watched computer is heard: everything, whichever app is in front there, one of the apps that play something now, or none. The button says
/// which. Only for a computer that can send one app's sound; for another the button is a plain switch.
struct ScreenSoundButton: View {
    let model: ScreenWatchModel
    let says: Bool

    var body: some View {
        Menu { ScreenSoundRows(model: model) } label: {
            HStack(spacing: 6) {
                MossGlyph(model.hears && !model.soundGone ? .volume : .mute, size: 20).frame(width: 30, height: 30)
                if named { Text(verbatim: model.soundWords).font(.footnote.weight(.medium)).modifier(FadingName(alwaysFade: true)).frame(maxWidth: 104).padding(.trailing, 6) }
            }
        }
        .buttonStyle(.glass).buttonBorderShape(named ? .capsule : .circle)
        .accessibilityLabel("Sound").accessibilityValue(model.soundWords).accessibilityIdentifier("screen-sound")
    }

    /// Everything and nothing are said by the sign alone.
    private var named: Bool { says && model.hears && model.soundSource != .all }
}

/// The same under More, where there is no room for its button.
struct ScreenSoundUnderMore: View {
    let model: ScreenWatchModel
    var body: some View {
        Menu { ScreenSoundRows(model: model) } label: {
            Label { Text("Sound"); Text(model.soundWords) } icon: { MossGlyph(model.hears && !model.soundGone ? .volume : .mute, size: 20) }
        }
        .accessibilityIdentifier("screen-sound")
    }
}

private struct ScreenSoundRows: View {
    let model: ScreenWatchModel

    var body: some View {
        Section {
            row(.all, phoneText("All sound"))
            row(.front, phoneText("Only the app in front"))
        }
        if !model.soundApps.isEmpty {
            Section("Only one app") {
                ForEach(model.soundApps) { app in row(.app(app), app.name, model.soundGone && model.soundSource == .app(app) ? phoneText("Not open there now") : nil) }
            }
        }
        Section { Toggle("No sound", isOn: Binding(get: { !model.hears }, set: { _ in model.choose(nil) })) }
    }

    private func row(_ source: ScreenSoundSource, _ name: String, _ more: String? = nil) -> some View {
        Toggle(isOn: Binding(get: { model.hears && model.soundSource == source }, set: { _ in model.choose(source) })) {
            Text(verbatim: name)
            if let more { Text(verbatim: more) }
        }
    }
}
