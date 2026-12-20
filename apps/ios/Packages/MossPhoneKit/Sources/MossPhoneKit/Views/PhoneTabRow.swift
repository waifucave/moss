import SwiftUI
import UIKit

/// UIKit owns segment tracking, selection, appearance and accessibility traits.
/// The same three destinations are hosted by SwiftUI bars and by the canvas overlay.
struct PhoneTabRow<Choice: Hashable>: UIViewRepresentable {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    var shardChoice: Choice? = nil
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale

    @MainActor final class Coordinator: NSObject {
        var row: PhoneTabRow
        var renderedScheme: ColorScheme?
        var renderedScale: CGFloat?
        init(_ row: PhoneTabRow) { self.row = row }

        @objc func changed(_ sender: UISegmentedControl) {
            let index = sender.selectedSegmentIndex
            guard row.items.indices.contains(index) else { return }
            row.selection = row.items[index].0
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    private func icon(at index: Int) -> UIImage {
        let (choice, title, symbol) = items[index]
        let image: UIImage
        if choice == shardChoice {
            let renderer = ImageRenderer(content: ShardFrame(size: 23, time: nil).environment(\.colorScheme, scheme))
            renderer.scale = scale
            image = renderer.uiImage?.withRenderingMode(.alwaysOriginal) ?? UIImage(systemName: symbol) ?? UIImage()
        } else {
            let size = UIImage.SymbolConfiguration(pointSize: 19, weight: .medium)
            image = UIImage(systemName: symbol, withConfiguration: size)?.withRenderingMode(.alwaysTemplate) ?? UIImage()
        }
        image.accessibilityLabel = title
        return image
    }

    func makeUIView(context: Context) -> UISegmentedControl {
        let control = UISegmentedControl(items: items.indices.map { icon(at: $0) })
        control.accessibilityIdentifier = "phone-tabs"
        control.tintColor = .label
        // UIKit applies the normal image to every state. Keep its input and
        // accessibility, and put the system glass effect below the selected icon.
        control.backgroundColor = .clear
        let clear = UIGraphicsImageRenderer(size: CGSize(width: 1, height: 1)).image { _ in }
        control.setBackgroundImage(clear, for: .normal, barMetrics: .default)
        control.setDividerImage(clear, forLeftSegmentState: .normal, rightSegmentState: .normal, barMetrics: .default)
        control.apportionsSegmentWidthsByContent = false
        control.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .valueChanged)
        context.coordinator.renderedScheme = scheme
        context.coordinator.renderedScale = scale
        return control
    }

    func updateUIView(_ control: UISegmentedControl, context: Context) {
        let coordinator = context.coordinator
        coordinator.row = self
        if scheme != coordinator.renderedScheme || scale != coordinator.renderedScale {
            for i in items.indices { control.setImage(icon(at: i), forSegmentAt: i) }
            coordinator.renderedScheme = scheme
            coordinator.renderedScale = scale
        }
        if let index = items.firstIndex(where: { $0.0 == selection }), control.selectedSegmentIndex != index {
            control.selectedSegmentIndex = index
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UISegmentedControl, context: Context) -> CGSize? {
        CGSize(width: min(proposal.width ?? 252, 252), height: 44)
    }
}

private struct PhoneTabSelection<Choice: Hashable>: View {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    let shardChoice: Choice?
    @Namespace private var glass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        PhoneTabRow(selection: $selection, items: items, shardChoice: shardChoice)
            .background {
                GlassEffectContainer(spacing: 0) {
                    HStack(spacing: 0) {
                        ForEach(items.indices, id: \.self) { index in
                            ZStack {
                                Color.clear
                                if items[index].0 == selection {
                                    Color.clear.frame(maxWidth: 66, maxHeight: 40)
                                        .glassEffect(.regular.interactive(), in: .capsule)
                                        .glassEffectID("selection", in: glass)
                                }
                            }
                        }
                    }
                }
                .animation(reduceMotion || Motion.stillForTests ? nil : .snappy, value: selection)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
    }
}

extension EnvironmentValues {
    @Entry var phoneTabRow: AnyView? = nil
    @Entry var pageBounds: CGRect = .zero
}

/// Each scroll view owns its complete bottom bar. The outer TabView only supplies selection.
struct PhoneBar<Accessory: View>: View {
    @Environment(\.phoneTabRow) private var tabs
    @Environment(\.pageBounds) private var bounds
    @State private var extra: CGFloat = 0
    var compactBottom = false
    @ViewBuilder let accessory: () -> Accessory

    var body: some View {
        let safe = bounds
        VStack(spacing: 0) {
            accessory()
            if let tabs { tabs.padding(.bottom, compactBottom ? min(extra, 24) : extra) }
        }
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self, of: { geo in
            safe.isEmpty ? 0 : max(0, geo.frame(in: .global).maxY - safe.maxY)
        }) { extra = $0 }
    }
}

extension View {
    func phoneTabs<T: Hashable>(_ selection: Binding<T>, items: [(T, String, String)], shardChoice: T? = nil) -> some View {
        modifier(PhoneTabInset(selection: selection, items: items, shardChoice: shardChoice))
    }

    func phoneListBar() -> some View {
        safeAreaBar(edge: .bottom, spacing: 0) { PhoneBar { EmptyView() } }
            .scrollEdgeEffectStyle(.soft, for: .bottom)
    }
}

private struct PhoneTabInset<Choice: Hashable>: ViewModifier {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    let shardChoice: Choice?
    @State private var keyboard = false

    func body(content: Content) -> some View {
        content
            .environment(\.phoneTabRow, keyboard ? nil : AnyView(PhoneTabSelection(selection: $selection, items: items, shardChoice: shardChoice)))
            .sensoryFeedback(.selection, trigger: selection)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboard = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboard = false }
    }
}
