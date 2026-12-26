import Foundation

/// A page of a session's log, read on back until it is of use: an engine's page is so many events, and hundreds of calls in a row hold
/// nothing the person is shown. With no `back`, until it holds a message; with one, until it reaches that place, so it joins what is
/// shown there with nothing missing between. Or to the log's beginning. But never on and on behind something to look at: after `most` pages what was
/// read stands by itself, and the person reads further back from there.
public enum PageReach {
    /// 300 events, about a second and a half over a slow link.
    public static let most = 5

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

    /// `page` reads one page that ends before a place (`nil`: the newest). `said`: a message; `drawn`: anything the person is shown.
    public static func read<Item>(from: Int64?, back: Int64?, isolation: isolated (any Actor)? = #isolation, said: (Item) -> Bool, drawn: (Item) -> Bool, page: (Int64?) async throws -> Read<Item>) async throws -> Read<Item> {
        var read = try await page(from)
        var found = back == nil && read.items.contains { said($0.item) }
        var pages = 1, something = read.items.contains { drawn($0.item) }
        while read.hasMore, let low = read.low, !(back.map { low <= $0 + 1 } ?? found), pages < most || !something {
            let older = try await page(low)
            pages += 1
            read.hasMore = older.hasMore
            // (A page that goes no further back would be read for ever.)
            guard let next = older.low, next < low else { break }
            something = something || older.items.contains { drawn($0.item) }
            found = back == nil && older.items.contains { said($0.item) }
            read.items = older.items + read.items
        }
        return read
    }
}
