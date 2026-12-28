import SwiftUI

/// The scroll view already stands at its final end. Undo the new height in paint
/// alone. Another send adds to the part of the previous movement still to go.
private struct Slide: ViewModifier, @preconcurrency Animatable {
    let total: CGFloat
    var animatableData: CGFloat
    func body(content: Content) -> some View { content.offset(y: total - animatableData) }
}

struct CodeSend: ViewModifier {
    let last: String?
    let enabled: Bool
    let room: ChatRoom
    @State private var total: CGFloat = 0

    private struct Layout: Equatable, Sendable {
        let last: String?
        let height: CGFloat
    }

    func body(content: Content) -> some View {
        content
            .modifier(Slide(total: total, animatableData: total))
            .onGeometryChange(for: Layout.self) { [last] in Layout(last: last, height: $0.size.height) } action: { old, new in
                guard enabled, new.last != nil, old.last != new.last, new.height > old.height else { return }
                let by = min(room.sight, new.height - old.height)
                withAnimation(.timingCurve(0.22, 0.72, 0.24, 1, duration: 0.22)) { total += by }
            }
    }
}
