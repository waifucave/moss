import Foundation

/// A page of a session's log, read on back until it is of use: an engine's page is so many events, and hundreds of calls in a row hold
/// nothing the person is shown. With no `back`, until it holds a message; with one, until it reaches that place, so it joins what is
/// shown there with nothing missing between. Or to the log's beginning.
public enum PageReach {
    public struct Read<Item> {
        /// Oldest first, as in one page.
        public var items: [(seq: UInt64, item: Item)]
        public var hasMore: Bool
        public init(items: [(seq: UInt64, item: Item)], hasMore: Bool) { self.items = items; self.hasMore = hasMore }
        /// Where the next page back ends: the oldest place in the log (a record shown as set aside has one of its own, past every place).
        public var low: Int64? { (items.map(\.seq).filter { !EarlierShown.isShown($0) }.min() ?? items.map(\.seq).min()).flatMap { Int64(exactly: $0) } }
        /// The newest place in the log it holds.
        public var high: Int64? { items.map(\.seq).filter { !EarlierShown.isShown($0) }.max().flatMap { Int64(exactly: $0) } }
    }

    /// `page` reads one page that ends before a place (`nil`: the newest).
    public static func read<Item>(from: Int64?, back: Int64?, isolation: isolated (any Actor)? = #isolation, said: (Item) -> Bool, page: (Int64?) async throws -> Read<Item>) async throws -> Read<Item> {
        var read = try await page(from)
        var found = back == nil && read.items.contains { said($0.item) }
        while read.hasMore, let low = read.low, !(back.map { low <= $0 + 1 } ?? found) {
            let older = try await page(low)
            read.hasMore = older.hasMore
            // (A page that goes no further back would be read for ever.)
            guard let next = older.low, next < low else { break }
            found = back == nil && older.items.contains { said($0.item) }
            read.items = older.items + read.items
        }
        return read
    }
}
