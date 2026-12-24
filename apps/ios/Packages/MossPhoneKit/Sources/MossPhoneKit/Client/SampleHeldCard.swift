import Foundation

#if DEBUG
/// A coding session that waits with a card about a folder: here, or on an environment whose MOSS is too old to hand it on.
extension SampleData {
    static func heldSessions(there: Bool) -> [SessionRow] {
        sessions.map { row in
            var r = row
            r.needsYou = nil
            if r.id == "c1" {
                r.title = "Settings as forms"; r.status = .idle; r.needsYou = NeedsYou(cards: 1, questions: 0)
                if there { r.computer = "Laptop"; r.root = "home/Laptop/moss" }
            }
            return r
        }
    }
    static func heldCard(away: Bool) -> Card {
        var card = cards.first { $0.id == "card_9f8e7d6c" }!
        card.session = "c1"
        if away { card.computer = "Laptop"; card.away = "Laptop"; card.fields["computer"] = .text("Laptop") }
        return card
    }
}
#endif
