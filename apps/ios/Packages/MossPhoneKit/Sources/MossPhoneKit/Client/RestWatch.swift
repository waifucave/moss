import SwiftUI
import UIKit

extension View {
    /// Tests only (`-restWatch`): of each ten seconds since the start, how much of the processor the app used and what still moved at their end.
    /// (`-calmWatch <file>`): `CalmWatch`.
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
        } else { Group { if asked.contains("-emptyPage") { if let way = UserDefaults.standard.string(forKey: "menuWay") { WaysPage(way: way) } else { EmptyMenuPage() } } else { content } }.onAppear { CalmWatch.shared.start() } }
    }
}

/// A page of the system's own parts alone, with a menu: what the simulator does by itself. `-menuPart`: with one thing more that the sessions' list has.
private struct EmptyMenuPage: View {
    private static let part: String = {
        let asked = ProcessInfo.processInfo.arguments
        return asked.firstIndex(of: "-menuPart").flatMap { asked.indices.contains($0 + 1) ? asked[$0 + 1] : nil } ?? ""
    }()
    var body: some View {
        NavigationStack {
            Text(verbatim: "Empty")
                .toolbar {
                    if Self.part == "neighbour" {
                        ToolbarItem(placement: .topBarTrailing) { Circle().frame(width: 24, height: 24) }.sharedBackgroundVisibility(.hidden)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu { rows } label: { MossGlyph(.more, size: 20) }.menuOrder(Self.part == "order" ? .fixed : .automatic).accessibilityIdentifier("empty-menu")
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

/// Temporary: a menu opened by the app itself, each way there is.
private struct WaysPage: View {
    let way: String
    var body: some View { VStack { Text(verbatim: "Empty"); Way(way: way).frame(width: 200, height: 56) } }
}
private struct Way: UIViewRepresentable {
    let way: String
    final class Plain: UIButton {
        var way = ""
        override func contextMenuInteraction(_ i: UIContextMenuInteraction, configuration c: UIContextMenuConfiguration, highlightPreviewForItemWithIdentifier id: any NSCopying) -> UITargetedPreview? {
            switch way {
            case "nil", "nils": return nil
            case "apart": return UITargetedPreview(view: UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1)), parameters: UIPreviewParameters(), target: UIPreviewTarget(container: self, center: CGPoint(x: bounds.midX, y: bounds.midY)))
            default: return super.contextMenuInteraction(i, configuration: c, highlightPreviewForItemWithIdentifier: id)
            }
        }
        override func contextMenuInteraction(_ i: UIContextMenuInteraction, configuration c: UIContextMenuConfiguration, dismissalPreviewForItemWithIdentifier id: any NSCopying) -> UITargetedPreview? {
            way == "nils" ? nil : super.contextMenuInteraction(i, configuration: c, dismissalPreviewForItemWithIdentifier: id)
        }
        override func contextMenuInteraction(_ i: UIContextMenuInteraction, willEndFor c: UIContextMenuConfiguration, animator: (any UIContextMenuInteractionAnimating)?) {
            super.contextMenuInteraction(i, willEndFor: c, animator: animator); CalmWatch.note("closed")
        }
    }
    struct Hosted: View {
        var body: some View {
            Menu { Button("One") {}.onAppear { CalmWatch.note("content appears") }.onDisappear { CalmWatch.note("content disappears") }; Button("Two") {} } label: { Color.clear.contentShape(.rect) }.menuStyle(.button).buttonStyle(.plain)
        }
    }
    func makeUIView(context: Context) -> UIView {
        let box = UIView(), menu = UIMenu(children: [UIAction(title: "One") { _ in }, UIAction(title: "Two") { _ in }])
        box.frame = CGRect(x: 0, y: 0, width: 200, height: 56)
        let inner: UIView
        if way == "hosted" { let h = UIHostingController(rootView: Hosted()); context.coordinator.keep = h; h.view.backgroundColor = .clear; inner = h.view }
        else {
            let b = Plain(type: way == "system" ? .system : .custom); b.way = way; b.menu = menu; b.showsMenuAsPrimaryAction = true
            if way == "glass" { b.configuration = .glass() }
            if way == "borderless" { b.configuration = .borderless() }
            if way == "fixed" { b.preferredMenuElementOrder = .fixed }
            if way == "noanim" { b.configurationUpdateHandler = { _ in }; b.isPointerInteractionEnabled = false; b.adjustsImageWhenHighlighted = false }
            inner = b
        }
        inner.frame = box.bounds; inner.autoresizingMask = [.flexibleWidth, .flexibleHeight]; box.addSubview(inner)
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(6))
            guard let b = Self.button(box) else { CalmWatch.note("no button"); return }
            var c: AnyClass? = type(of: b)
            while let k = c, k != UIButton.self, k != UIView.self {
                var n: UInt32 = 0
                let list = class_copyMethodList(k, &n)
                var names: [String] = []
                if let list { for at in 0..<Int(n) { names.append(NSStringFromSelector(method_getName(list[at]))) } }
                CalmWatch.note("class \(NSStringFromClass(k)): " + names.joined(separator: " "))
                free(list); c = class_getSuperclass(k)
            }
            CalmWatch.note("frame \(b.convert(b.bounds, to: nil)) type \(b.buttonType.rawValue) config \(b.configuration != nil) order \(b.preferredMenuElementOrder.rawValue) menu \(String(describing: b.menu).prefix(200))")
            for n in 1...2 {
                CalmWatch.note("opens \(n)"); b.performPrimaryAction()
                for _ in 0..<5 { try? await Task.sleep(for: .seconds(1)); var seen = false; b.contextMenuInteraction?.updateVisibleMenu { seen = true; return $0 }; CalmWatch.note("visible \(seen) held \(b.isHeld)") }
                b.contextMenuInteraction?.dismissMenu()
                for _ in 0..<3 { try? await Task.sleep(for: .milliseconds(700)); var seen = false; b.contextMenuInteraction?.updateVisibleMenu { seen = true; return $0 }; CalmWatch.note("after: visible \(seen) held \(b.isHeld)") }
            }
        }
        return box
    }
    final class Coordinator { var keep: UIViewController? }
    func makeCoordinator() -> Coordinator { Coordinator() }
    static func button(_ v: UIView) -> UIButton? { if let b = v as? UIButton { return b }; for s in v.subviews { if let b = button(s) { return b } }; return nil }
    func updateUIView(_ v: UIView, context: Context) {}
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
