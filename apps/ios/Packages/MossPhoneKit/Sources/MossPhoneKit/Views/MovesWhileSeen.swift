import SwiftUI

/// What moves without an end moves only while somebody sees it: scrolled out of its page it stands still, and is drawn for nobody no more. (A sign in a bar of
/// the page is no part of what scrolls and always moves.)
struct MovesWhileSeen<Content: View>: View {
    @ViewBuilder let content: (_ seen: Bool) -> Content
    @State private var seen = true
    #if DEBUG
    /// To compare with (`-movesUnseen`): as if it were always seen.
    private static var always: Bool { ProcessInfo.processInfo.arguments.contains("-movesUnseen") }
    #else
    private static var always: Bool { false }
    #endif
    var body: some View {
        content(seen || Self.always).onScrollVisibilityChange(threshold: 0.01) { seen = $0 }
    }
}

/// A few pictures a second, by a clock that wakes the app for those alone: the one for animations (`.animation`) wakes it for every picture of the display,
/// 160 times a second for four of them.
struct FewPictures: TimelineSchedule {
    let every: TimeInterval
    var paused = false
    func entries(from start: Date, mode: TimelineScheduleMode) -> AnySequence<Date> {
        if paused { return AnySequence(CollectionOfOne(start)) }
        let first = (start.timeIntervalSinceReferenceDate / every).rounded(.down) * every
        return AnySequence(sequence(first: first) { $0 + every }.lazy.map { Date(timeIntervalSinceReferenceDate: $0) })
    }
}
