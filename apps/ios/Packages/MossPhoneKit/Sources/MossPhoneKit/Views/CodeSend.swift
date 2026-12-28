import SwiftUI

enum CodeSendStyle: Int {
    case lift = 280, slide = 220, unfold = 180
    var animation: Animation { .timingCurve(0.22, 0.72, 0.24, 1, duration: Double(rawValue) / 1000) }
}

private struct Arrival: Equatable {
    let id: String
    let field: CGRect
}

extension EnvironmentValues {
    @Entry fileprivate var codeArrival: Arrival? = nil
}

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
    @State private var arrival: Arrival?

    private struct Layout: Equatable, Sendable {
        let last: String?
        let height: CGFloat
    }

    func body(content: Content) -> some View {
        content
            .environment(\.codeArrival, arrival)
            .modifier(Slide(total: total, animatableData: total))
            .onGeometryChange(for: Layout.self) { [last] in Layout(last: last, height: $0.size.height) } action: { old, new in
                guard enabled, let id = new.last, old.last != id else { return }
                if codeSendStyle != .slide { arrival = Arrival(id: id, field: room.field) }
                if codeSendStyle != .unfold {
                    let by = min(room.sight, max(0, new.height - old.height))
                    withAnimation(codeSendStyle.animation) { total += by }
                }
            }
    }
}

/// Only the fill opens. The words keep their final size and line breaks.
struct CodeSendBubble: ViewModifier {
    let id: String
    let color: Color
    let radius: CGFloat
    let coding: Bool
    @Environment(\.codeArrival) private var arrival
    @State private var start: CGFloat = 0
    @State private var progress: CGFloat = 0

    func body(content: Content) -> some View {
        if !coding || codeSendStyle == .slide {
            content.background(color, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
        } else {
            content
                .modifier(Reveal(color: color, radius: radius, origin: start, total: progress, animatableData: progress))
                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minX } action: { x in
                    if progress == 0 { start = x }
                }
                .onChange(of: arrival) { _, now in
                    guard let now, now.id == id else { return }
                    start = codeSendStyle == .lift && !now.field.isEmpty ? now.field.minX + 14 - start : 0
                    withAnimation(codeSendStyle.animation) { progress += 1 }
                }
        }
    }

    private struct Reveal: ViewModifier, @preconcurrency Animatable {
        let color: Color
        let radius: CGFloat
        let origin: CGFloat
        let total: CGFloat
        var animatableData: CGFloat
        func body(content: Content) -> some View {
            let left = total - animatableData
            content.background {
                RoundedRectangle(cornerRadius: radius, style: .continuous).fill(color)
                    .scaleEffect(x: codeSendStyle == .unfold ? 1 - 0.92 * left : 1, y: 1, anchor: .trailing)
                    .opacity(codeSendStyle == .lift ? max(0, 1 - left / 0.6) : 1 - left)
            }.offset(x: origin * left)
        }
    }
}
