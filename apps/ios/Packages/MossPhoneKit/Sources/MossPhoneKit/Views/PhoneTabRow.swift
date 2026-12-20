import SwiftUI
import UIKit

/// UIKit owns segment tracking, selection, appearance and accessibility traits.
struct PhoneTabRow<Choice: Hashable>: UIViewRepresentable {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    var shardChoice: Choice? = nil
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale
    @Environment(\.personalShard) private var design

    @MainActor final class Coordinator: NSObject {
        var row: PhoneTabRow
        var renderedScheme: ColorScheme?
        var renderedScale: CGFloat?
        var renderedDesign: ShardDesign?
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
            let renderer = ImageRenderer(content: ShardFrame(size: 23, time: nil)
                .environment(\.personalShard, design).environment(\.colorScheme, scheme))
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
        // Keep UIKit's material and tracking. A background image switches off
        // the native lens. The unselected fill blends over the page colour.
        control.backgroundColor = .systemBackground
        control.selectedSegmentTintColor = UIColor { traits in
            UIColor(white: traits.userInterfaceStyle == .dark ? 0.45 : 0.80, alpha: 1)
        }
        control.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .valueChanged)
        context.coordinator.renderedScheme = scheme
        context.coordinator.renderedScale = scale
        context.coordinator.renderedDesign = design
        return control
    }

    func updateUIView(_ control: UISegmentedControl, context: Context) {
        let coordinator = context.coordinator
        coordinator.row = self
        if scheme != coordinator.renderedScheme || scale != coordinator.renderedScale || design != coordinator.renderedDesign {
            for i in items.indices { control.setImage(icon(at: i), forSegmentAt: i) }
            coordinator.renderedScheme = scheme
            coordinator.renderedScale = scale
            coordinator.renderedDesign = design
        }
        if !control.isTracking, let index = items.firstIndex(where: { $0.0 == selection }), control.selectedSegmentIndex != index {
            control.selectedSegmentIndex = index
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UISegmentedControl, context: Context) -> CGSize? {
        CGSize(width: min(proposal.width ?? 252, 252), height: 44)
    }
}

extension EnvironmentValues {
    @Entry var pageBounds: CGRect = .zero
    @Entry var phoneTabTop: CGFloat? = nil
}

/// A full-bleed transcript can extend through the outer safe area. Reserve only
/// the part of its composer that would otherwise overlap the system selector.
struct PhoneBar<Accessory: View>: View {
    @Environment(\.phoneTabTop) private var tabTop
    @State private var overlap: CGFloat = 0
    @ViewBuilder let accessory: () -> Accessory

    var body: some View {
        let top = tabTop
        accessory()
            .frame(maxWidth: .infinity)
            .padding(.bottom, top == nil ? 0 : overlap)
            .onGeometryChange(for: CGFloat.self, of: { geo in
                guard let top else { return 0 }
                return max(0, geo.frame(in: .global).maxY - top)
            }) { overlap = $0 }
    }
}

extension View {
    func phoneTabs<T: Hashable>(_ selection: Binding<T>, items: [(T, String, String)], shardChoice: T? = nil) -> some View {
        modifier(PhoneTabInset(selection: selection, items: items, shardChoice: shardChoice))
    }
}

/// One bar outside the changing destinations. Its position depends only on
/// the window, never on a tab's navigation stack, list or composer.
private struct PhoneTabInset<Choice: Hashable>: ViewModifier {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    let shardChoice: Choice?
    @Environment(\.pageBounds) private var bounds
    @Environment(\.colorScheme) private var scheme
    @State private var keyboard = false

    func body(content: Content) -> some View {
        GeometryReader { page in
            let bottom = page.frame(in: .global).maxY
            let clearance = bounds.isEmpty ? 0 : min(24, max(0, bottom - bounds.maxY))
            // The bar must participate in the page proposal. Giving the destination
            // the entire window height first would put the bar below the window.
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .environment(\.phoneTabTop, keyboard ? nil : bottom - clearance - 44)
                .safeAreaBar(edge: .bottom, spacing: 0) {
                    if !keyboard {
                        PhoneTabRow(selection: $selection, items: items, shardChoice: shardChoice)
                            // UIKit's dark track uses a translucent fill. The same
                            // contrast as light mode leaves a visible grey strip.
                            .contrast(scheme == .dark ? 5 : 1.38)
                            .padding(.bottom, clearance)
                    }
                }
                .frame(width: page.size.width, height: page.size.height, alignment: .bottom)
        }
        .ignoresSafeArea(.container, edges: .bottom)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboard = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboard = false }
    }
}
