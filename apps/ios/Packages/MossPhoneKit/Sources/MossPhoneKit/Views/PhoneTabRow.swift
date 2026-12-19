import SwiftUI

struct PhoneTabRow<Choice: Hashable>: View {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    var shardChoice: Choice? = nil
    @Namespace private var capsule
    @Environment(\.accessibilityReduceMotion) private var reduce

    var body: some View {
        HStack(spacing: 0) {
            ForEach(items.indices, id: \.self) { i in
                let (choice, title, symbol) = items[i]
                let selected = choice == selection
                Button { selection = choice } label: {
                    Group {
                        if choice == shardChoice {
                            ShardFrame(size: 23, time: nil).opacity(selected ? 1 : 0.65)
                        } else {
                            Image(systemName: symbol)
                        }
                    }
                        .font(.system(size: 19, weight: .medium))
                        .foregroundStyle(selected ? Color.primary : Theme.subtle)
                        .frame(width: 84, height: 44)
                        .background {
                            if selected {
                                Capsule().fill(Color.primary.opacity(0.10))
                                    .matchedGeometryEffect(id: "selection", in: capsule)
                            }
                        }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(title)
                .accessibilityIdentifier("tab-" + title.lowercased())
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .animation(reduce || Motion.stillForTests ? nil : .snappy(duration: 0.24), value: selection)
        .sensoryFeedback(.selection, trigger: selection)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
        .accessibilityIdentifier("phone-tabs")
    }
}

extension View {
    func phoneTabs<T: Hashable>(_ selection: Binding<T>, items: [(T, String, String)], shardChoice: T? = nil) -> some View {
        modifier(PhoneTabInset(selection: selection, items: items, shardChoice: shardChoice))
    }
}

private struct PhoneTabInset<Choice: Hashable>: ViewModifier {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    let shardChoice: Choice?
    @State private var keyboard = false

    func body(content: Content) -> some View {
        VStack(spacing: 0) {
            content
            if !keyboard {
                PhoneTabRow(selection: $selection, items: items, shardChoice: shardChoice)
                    .padding(.bottom, 12)
            }
        }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboard = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboard = false }
    }
}
