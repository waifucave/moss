import SwiftUI

/// Preview changes during a drag. Only release commits a destination.
struct TabHitMap {
    let count: Int
    let rtl: Bool
    static let slot: CGFloat = 84
    var width: CGFloat { CGFloat(count) * Self.slot }

    func index(at x: CGFloat) -> Int {
        let local = rtl ? width - x : x
        return max(0, min(count - 1, Int(local / Self.slot)))
    }

    func release(at x: CGFloat, from current: Int) -> Int? {
        let next = index(at: x)
        return next == current ? nil : next
    }
}

struct PhoneTabRow<Choice: Hashable>: View {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    var shardChoice: Choice? = nil
    @Namespace private var glass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.layoutDirection) private var direction
    @GestureState private var touch: CGFloat?
    @State private var destination: Int?
    @State private var generation = 0

    private let slot = TabHitMap.slot
    private var hitMap: TabHitMap { TabHitMap(count: items.count, rtl: direction == .rightToLeft) }
    private var width: CGFloat { slot * CGFloat(items.count) }
    private var current: Int { items.firstIndex { $0.0 == selection } ?? 0 }
    private var still: Bool { reduceMotion || Motion.stillForTests }
    private var lifted: Bool { touch != nil || destination != nil }
    private func centre(_ index: Int) -> CGFloat {
        let x = (CGFloat(index) + 0.5) * slot
        return direction == .rightToLeft ? width - x : x
    }
    private var target: Int { touch.map { hitMap.index(at: $0) } ?? destination ?? current }
    private var x: CGFloat {
        if let touch, !still { return min(width - slot / 2, max(slot / 2, touch)) }
        return centre(target)
    }

    private func settle(_ index: Int) {
        generation += 1
        let request = generation
        guard !still else { selection = items[index].0; return }
        withAnimation(.spring, completionCriteria: .logicallyComplete) {
            destination = index
        } completion: {
            guard generation == request else { return }
            selection = items[index].0
            withAnimation(.spring) { destination = nil }
        }
    }

    var body: some View {
        GlassEffectContainer {
            ZStack {
                Capsule()
                    .fill(reduceTransparency ? Theme.barPill : Color.primary.opacity(lifted ? 0.04 : 0.10))
                    .frame(width: slot, height: 44)
                    .glassEffect(lifted && !reduceTransparency ? .clear.interactive() : .identity, in: .capsule)
                    .glassEffectID("phone-selection", in: glass)
                    .scaleEffect(lifted && !still ? 1.08 : 1)
                    .animation(still ? nil : .spring, value: lifted)
                    .offset(x: x - width / 2)
                    .accessibilityHidden(true)
                HStack(spacing: 0) {
                    ForEach(items.indices, id: \.self) { i in
                        let (choice, title, symbol) = items[i]
                        Button { settle(i) } label: {
                            Group {
                                if choice == shardChoice {
                                    ShardFrame(size: 23, time: nil).opacity(i == target ? 1 : 0.65)
                                } else {
                                    Image(systemName: symbol)
                                }
                            }
                            .font(.system(size: 19, weight: .medium))
                            .foregroundStyle(i == target ? Color.primary : Theme.subtle)
                            .scaleEffect(lifted && i == target && !still ? 1.12 : 1)
                            .animation(still ? nil : .spring, value: lifted && i == target)
                            .frame(width: slot, height: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(title)
                        .accessibilityValue("\(i + 1) of \(items.count)")
                        .accessibilityIdentifier("tab-" + title.lowercased())
                        .accessibilityAddTraits(choice == selection ? .isSelected : [])
                    }
                }
            }
            .frame(width: width, height: 44)
            .contentShape(Rectangle())
            .highPriorityGesture(DragGesture(minimumDistance: 0, coordinateSpace: .local)
                .updating($touch) { value, point, transaction in
                    transaction.animation = still || point != nil ? nil : .spring
                    point = value.location.x
                }
                .onEnded { value in
                    if let index = hitMap.release(at: value.location.x, from: current) {
                        settle(index)
                    } else {
                        generation += 1
                        withAnimation(still ? nil : .spring) { destination = nil }
                    }
                })
        }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
        .accessibilityIdentifier("phone-tabs")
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
    @ViewBuilder let accessory: () -> Accessory

    var body: some View {
        VStack(spacing: 0) {
            accessory()
            if let tabs { tabs.padding(.bottom, extra) }
        }
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).maxY }) { edge in
            guard !bounds.isEmpty else { return }
            extra = max(0, min(48, edge - bounds.maxY))
        }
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
            .environment(\.phoneTabRow, keyboard ? nil : AnyView(PhoneTabRow(selection: $selection, items: items, shardChoice: shardChoice)))
            .sensoryFeedback(.selection, trigger: selection)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboard = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboard = false }
    }
}
