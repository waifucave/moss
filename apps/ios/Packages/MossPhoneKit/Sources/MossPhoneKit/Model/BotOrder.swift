import Foundation

/// The person's own order of their bots, as their environment keeps it (`bot.order`): the pinned ones on top; the others by their
/// last message until one is moved, from then on in this order, and a bot it doesn't name (a new one) at the end. The same rules as
/// `packages/protocol/src/bot-order.ts`, held to the same cases (`packages/protocol/test/bot-order-cases.json`).
public struct BotOrder: Hashable, Sendable {
    public var pinned: [String]
    public var others: [String]?
    public init(pinned: [String] = [], others: [String]? = nil) { self.pinned = pinned; self.others = others }

    public struct Place: Hashable, Sendable {
        public var pinned: Bool
        /// Counted without the bot itself.
        public var index: Int
        public init(pinned: Bool, index: Int) { self.pinned = pinned; self.index = index }
    }

    func arrange(_ rows: [BotRow]) -> (pinned: [BotRow], others: [BotRow]) {
        var left = rows
        func take(_ ids: [String]) -> [BotRow] {
            ids.compactMap { id in left.firstIndex { $0.id == id }.map { left.remove(at: $0) } }
        }
        let top = take(pinned)
        guard let others else { return (top, left.sorted { ($0.lastAt, $1.bot.name) > ($1.lastAt, $0.bot.name) }) }
        let placed = take(others)
        return (top, placed + left)
    }

    func placing(_ id: String, at place: Place, among rows: [BotRow]) -> BotOrder {
        let now = arrange(rows)
        var top = now.pinned.map(\.id).filter { $0 != id }, rest = now.others.map(\.id).filter { $0 != id }
        if place.pinned { top.insert(id, at: max(0, min(top.count, place.index))) } else { rest.insert(id, at: max(0, min(rest.count, place.index))) }
        return BotOrder(pinned: top, others: rest)
    }

    /// Pin puts a bot last among the pinned, Unpin first among the others. Neither is a move.
    func pinning(_ id: String, _ pin: Bool, among rows: [BotRow]) -> BotOrder {
        if others != nil { return placing(id, at: Place(pinned: pin, index: pin ? .max : 0), among: rows) }
        let top = pinned.filter { $0 != id }
        return BotOrder(pinned: pin ? top + [id] : top)
    }

    /// One place up or down (`by` -1 or 1); past the line under the pinned it is let go, or pinned. `nil` where there is no further.
    func step(_ id: String, by: Int, among rows: [BotRow]) -> Place? {
        let now = arrange(rows)
        if let i = now.pinned.firstIndex(where: { $0.id == id }) {
            if by > 0, i == now.pinned.count - 1 { return Place(pinned: false, index: 0) }
            return i + by < 0 ? nil : Place(pinned: true, index: i + by)
        }
        guard let i = now.others.firstIndex(where: { $0.id == id }) else { return nil }
        if by < 0, i == 0 { return now.pinned.isEmpty ? nil : Place(pinned: true, index: now.pinned.count) }
        return i + by >= now.others.count ? nil : Place(pinned: false, index: i + by)
    }
}
