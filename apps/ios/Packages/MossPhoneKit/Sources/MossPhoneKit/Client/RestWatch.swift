import SwiftUI
import UIKit

extension View {
    /// Tests only (`-restWatch`): of each ten seconds since the start, how much of the processor the app used and what still moved at their end.
    func restWatched() -> some View {
        #if DEBUG
        modifier(RestWatched())
        #else
        self
        #endif
    }
}

#if DEBUG
private struct RestWatched: ViewModifier {
    func body(content: Content) -> some View {
        let asked = ProcessInfo.processInfo.arguments
        if asked.contains("-restWatch") {
            Group { if asked.contains("-emptyPage") { EmptyMenuPage() } else { content } }.overlay(alignment: .top) { RestLabel() }
        } else if CalmWatch.file != nil {
            Group { if asked.contains("-emptyPage") { EmptyMenuPage() } else { content } }.modifier(MenuByItself()).onAppear { CalmWatch.shared.start() }
        } else { content }
    }
}

/// A page of the system's own parts alone, with a menu: what the simulator does by itself. `-menuPart`: with one thing more that the sessions' list has.
private struct EmptyMenuPage: View {
    private static let part: String = {
        let asked = ProcessInfo.processInfo.arguments
        return asked.firstIndex(of: "-menuPart").flatMap { asked.indices.contains($0 + 1) ? asked[$0 + 1] : nil } ?? ""
    }()
    var body: some View {
        if Self.part.hasPrefix("picker") { NavigationStack { TrialPicker(way: Self.part) } } else { empty }
    }
    private var empty: some View {
        NavigationStack {
            Text(verbatim: "Empty")
                .toolbar {
                    if Self.part == "neighbour" {
                        ToolbarItem(placement: .topBarTrailing) { Circle().frame(width: 24, height: 24) }.sharedBackgroundVisibility(.hidden)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu { rows } label: { if Self.part == "label" { Label("Session list actions", moss: .more, mark: .more) } else { MossGlyph(.more, size: 20) } }.menuOrder(Self.part == "order" ? .fixed : .automatic).accessibilityIdentifier("empty-menu")
                    }
                }
        }
    }
    @ViewBuilder private var rows: some View {
        switch Self.part {
        case "within":
            Button("One") {}
            Section {
                Menu("Three") { Button("Four") {} }
                Menu("Five") { Button("Six") {} }
                Button("Seven") {}
            }
        case "tall": ForEach(0..<14, id: \.self) { n in Button("Row \(n)") {} }
        case "keys":
            Button("One") {}.keyboardShortcut("n")
            Button("Two") {}.keyboardShortcut("f")
        case "drawings":
            Button(phoneText("New session"), menu: .edit) {}
            Button(phoneText("New project"), menu: .peopleAdd) {}
            Menu { Button("Four") {} } label: { Label(phoneText("More"), moss: .more, size: CodeMark.menuSide) }
        default:
            Button("One") {}
            Button("Two") {}
        }
    }
}

/// Temporary: a row of Settings with its menu, as it is and in other ways.
private struct TrialPicker: View {
    let way: String
    @State private var chosen = "One"
    private var options: [MenuOption] { ["One", "Two", "Three"].map { .init(id: $0, title: $0, selected: $0 == chosen) } }
    var body: some View {
        List {
            HStack {
                Text(verbatim: "Row")
                Spacer()
                switch way {
                case "picker": FadingMenuPicker(accessibilityLabel: "Pick", currentTitle: chosen, options: options) { chosen = $0 }
                case "picker-menu":
                    Menu { ForEach(options) { o in Button(o.title) { chosen = o.id } } } label: {
                        HStack(spacing: 4) { Text(chosen).fadesWhenLong(wrapLines: 2); MossGlyph(.chevronsVertical, size: 14) }.frame(minWidth: 44, minHeight: 44)
                    }.accessibilityLabel(Text(verbatim: "Pick"))
                case "picker-system": Picker("Pick", selection: $chosen) { ForEach(options) { Text($0.title).tag($0.id) } }.pickerStyle(.menu)
                case "picker-clear":
                    Text(chosen).frame(minWidth: 44, minHeight: 44).accessibilityHidden(true).overlay {
                        Menu { ForEach(options) { o in Toggle(o.title, isOn: Binding(get: { o.selected }, set: { _ in chosen = o.id })) } } label: { Color.clear.contentShape(.rect) }.menuStyle(.button).buttonStyle(.plain)
                            .accessibilityLabel(Text(verbatim: "Pick")).accessibilityValue(Text(chosen))
                    }
                default: Text(chosen).frame(minWidth: 44, minHeight: 44).accessibilityHidden(true).overlay { TrialButton(way: way, options: options) { chosen = $0 } }
                }
            }
        }
    }
}
private struct TrialButton: UIViewRepresentable {
    let way: String
    let options: [MenuOption]
    let choose: (String) -> Void
    func makeUIView(context: Context) -> UIButton {
        let button = way == "picker-config" ? UIButton(configuration: .plain()) : way == "picker-preview" ? ItsOwnPreview(type: .custom) : UIButton(type: .custom)
        if way == "picker-image" { button.setImage(UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in }, for: .normal) }
        if way == "picker-titled" { button.setTitle("One", for: .normal); button.setTitleColor(.clear, for: .normal) }
        button.showsMenuAsPrimaryAction = true
        button.accessibilityLabel = "Pick"
        return button
    }
    func updateUIView(_ button: UIButton, context: Context) {
        button.menu = UIMenu(children: options.map { o in UIAction(title: o.title, state: o.selected ? .on : .off) { _ in choose(o.id) } })
    }
}

private final class ItsOwnPreview: UIButton {
    override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration, highlightPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
        let p = UIPreviewParameters()
        p.backgroundColor = .clear
        return UITargetedPreview(view: self, parameters: p)
    }
}

private struct RestLabel: View {
    @State private var said: [String] = []
    var body: some View {
        Text(verbatim: "Rest").font(.caption2).opacity(0.02).accessibilityIdentifier("rest-watch").accessibilityLabel(said.joined(separator: "\n")).allowsHitTesting(false)
            .task {
                var used = RestWatch.used(), faces = FaceProbe.work.withLock { $0 }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(10))
                    let now = RestWatch.used(), drawn = FaceProbe.work.withLock { $0 }
                    said.append(String(format: "cpu=%.1f%% ", (now - used) * 10)
                        + String(format: "faces=%d/10s work=%.1f%% ", drawn.pictures - faces.pictures, Double(drawn.nanoseconds - faces.nanoseconds) / 100_000_000) + RestWatch.moves())
                    faces = drawn
                    used = RestWatch.used()
                }
            }
    }
}

@MainActor private enum RestWatch {
    /// The app's own processor time, in seconds.
    static func used() -> Double {
        var r = rusage()
        getrusage(RUSAGE_SELF, &r)
        return Double(r.ru_utime.tv_sec + r.ru_stime.tv_sec) + Double(r.ru_utime.tv_usec + r.ru_stime.tv_usec) / 1_000_000
    }
    /// Each layer that carries an animation: whose it is, which, how long and how often.
    static func moves() -> String {
        var seen: [String: Int] = [:]
        func walk(_ layer: CALayer, _ owner: String) {
            let owner = (layer.delegate as? UIView).map { String(describing: type(of: $0)).prefix(60) }.map(String.init) ?? owner
            for key in layer.animationKeys() ?? [] {
                guard let a = layer.animation(forKey: key) else { continue }
                seen["\(owner)/\(key):\(String(format: "%.1f", a.duration))s x\(a.repeatCount.isInfinite || a.repeatCount > 1e6 ? "always" : String(format: "%.0f", a.repeatCount))\(layer.isHidden || layer.opacity == 0 ? " unseen" : "")", default: 0] += 1
            }
            for sub in layer.sublayers ?? [] { walk(sub, owner) }
        }
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) { for window in scene.windows { walk(window.layer, "window") } }
        return "moves=" + (seen.isEmpty ? "none" : seen.sorted { $0.key < $1.key }.prefix(24).map { "\($0.key) (\($0.value))" }.joined(separator: "; "))
    }
}
#endif
