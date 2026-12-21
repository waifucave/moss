import SwiftUI
import UIKit

/// The picker owns selection, touch tracking, and the glass effect.
struct PhoneTabRow<Choice: Hashable>: View {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    var shardChoice: Choice? = nil
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale
    @Environment(\.personalShard) private var design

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

    var body: some View {
        Picker("Tabs", selection: $selection) {
            ForEach(items.indices, id: \.self) { index in
                Image(uiImage: icon(at: index))
                    .accessibilityLabel(items[index].1)
                    .tag(items[index].0)
            }
        }
        .labelsHidden()
        .pickerStyle(.segmented)
        .controlSize(.large)
        .backgroundStyle(.clear)
        .frame(width: 252, height: 44)
        .accessibilityIdentifier("phone-tabs")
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
