import SwiftUI
import Testing
import UIKit
@testable import MossPhoneKit

/// A short card stands whole in the message box: it counts as seen with nobody scrolling it, also when its place was put away meanwhile or the card was read again.
@Suite(.serialized) @MainActor struct CardSeenTests {
    private struct Box: View {
        let cards: CardsModel
        var page: CGFloat = 0
        var made = 0
        var body: some View { VStack { if let card = cards.cards.first { CardView(card: card, in: cards).inTheBox().id("\(card.id) \(made)") } }.frame(maxHeight: .infinity, alignment: .top).environment(\.pageBounds, page == 0 ? .zero : CGRect(x: 0, y: 0, width: 402, height: page)) }
    }
    @MainActor private final class Place {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let host: UIViewController
        init(_ cards: CardsModel) { host = UIHostingController(rootView: Box(cards: cards)); show(); window.isHidden = false }
        func show() { window.rootViewController = host; window.layoutIfNeeded() }
        func putAway() { window.rootViewController = UIViewController(); window.layoutIfNeeded() }
        func end() { window.isHidden = true; window.rootViewController = nil }
    }
    private func card(_ hash: Character, issued: Int64 = 0) -> Card {
        let c = SampleData.noInternetCard
        return Card(id: c.id, kind: c.kind, session: c.session, bot: c.bot, origin: c.origin, issuedAt: issued, expiresAt: .max, hash: String(repeating: hash, count: 64), fields: c.fields, options: c.options)
    }
    private final class Drawn: @unchecked Sendable {
        private let lock = NSLock()
        private var told = false
        func again() { lock.withLock { told = true } }
        var anew: Bool { lock.withLock { told } }
    }
    private func takesAYes(_ cards: CardsModel) async throws -> Bool {
        let end = Date().addingTimeInterval(10)
        while Date() < end {
            if let c = cards.cards.first, cards.mayAnswer(c) { return true }
            try await Task.sleep(for: .milliseconds(50))
        }
        return false
    }
    private func standing() async throws -> (CardsModel, Place) {
        let cards = CardsModel(client: FakeEngineClient(scenario: .quiet), app: .moss, now: { SampleData.now }, settleWait: .zero)
        await cards.load()
        await cards.apply(.cardRequested(card("1")))
        return (cards, Place(cards))
    }

    @Test func aCardInSightTakesAYes() async throws {
        let (cards, place) = try await standing()
        defer { place.end() }
        #expect(try await takesAYes(cards))
    }

    @Test func aCardWhosePlaceWasPutAwayAndCameBackTakesAYes() async throws {
        let (cards, place) = try await standing()
        defer { place.end() }
        #expect(try await takesAYes(cards))
        place.putAway()
        try await Task.sleep(for: .milliseconds(300))
        await cards.apply(.cardRequested(card("2")))
        #expect(!cards.mayAnswer(try #require(cards.cards.first)), "nobody has seen the new one")
        place.show()
        #expect(try await takesAYes(cards), "it stands in sight again")
    }

    /// What the keyboard and the bars take, and the size of the letters, change under a card that waits.
    @Test func aCardTakesAYesWhateverChangesAroundIt() async throws {
        let (cards, place) = try await standing()
        defer { place.end() }
        for (n, size) in [UIContentSizeCategory.extraLarge, .extraSmall, .large].enumerated() {
            place.host.additionalSafeAreaInsets.bottom = n % 2 == 0 ? 320 : 0
            place.host.traitOverrides.preferredContentSizeCategory = size
            await cards.apply(.cardRequested(card(n % 2 == 0 ? "3" : "4")))
            place.window.layoutIfNeeded()
            place.host.additionalSafeAreaInsets.bottom = 0
            #expect(try await takesAYes(cards), "\(size.rawValue)")
        }
    }

    @Test func aCardWhoseWordsScrollTakesAYesOnceTheirLastLineWasInSight() async throws {
        let cards = CardsModel(client: FakeEngineClient(scenario: .quiet), app: .moss, now: { SampleData.now }, settleWait: .zero)
        await cards.load()
        let short = card("5"), words = (1...60).map { "Line \($0) of what it does." }.joined(separator: "\n")
        await cards.apply(.cardRequested(Card(id: short.id, kind: short.kind, session: short.session, bot: short.bot, origin: short.origin, issuedAt: 0, expiresAt: .max, hash: short.hash,
                                              fields: ["title": .text("Go on?"), "what": .text(words)], options: short.options)))
        let place = Place(cards)
        defer { place.end() }
        try await Task.sleep(for: .seconds(2))
        let waiting = try #require(cards.cards.first)
        #expect(!cards.mayAnswer(waiting))
        for name in waiting.cutFields { cards.open(name, of: waiting) }
        try await Task.sleep(for: .seconds(1))
        #expect(!cards.mayAnswer(waiting), "opening is not reading")
        // It may wait for hours: while nobody scrolls it, nothing a view watches is written.
        let drawn = Drawn()
        withObservationTracking { _ = cards.mayAnswer(waiting); _ = cards.waitReason(waiting); _ = cards.presentations } onChange: { drawn.again() }
        try await Task.sleep(for: .seconds(2))
        #expect(!drawn.anew)
        func scroll(_ v: UIView) -> UIScrollView? { v as? UIScrollView ?? v.subviews.lazy.compactMap(scroll).first }
        let box = try #require(scroll(place.host.view))
        #expect(box.contentSize.height > box.bounds.height + 1)
        box.setContentOffset(CGPoint(x: 0, y: box.contentSize.height - box.bounds.height), animated: false)
        #expect(try await takesAYes(cards))
    }

    /// It stood whole while its page was still being laid out, or before the letters grew: what is cut off since was never read.
    @Test(arguments: [0, 1]) func aCardThatStoodWholeAndIsCutShortWaitsForItsLastLine(anew: Int) async throws {
        let cards = CardsModel(client: FakeEngineClient(scenario: .quiet), app: .moss, now: { SampleData.now }, settleWait: .zero)
        await cards.load()
        let c = card("7")
        await cards.apply(.cardRequested(Card(id: c.id, kind: c.kind, session: c.session, bot: c.bot, origin: c.origin, issuedAt: 0, expiresAt: .max, hash: c.hash,
                                              fields: ["title": .text("Go on?"), "what": .text((1...12).map { "Line \($0) of what it does." }.joined(separator: "\n"))], options: c.options)))
        let host = UIHostingController(rootView: Box(cards: cards, page: 1600)), window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 1600))
        window.rootViewController = host; window.isHidden = false; window.layoutIfNeeded()
        defer { window.isHidden = true; window.rootViewController = nil }
        #expect(try await takesAYes(cards))
        host.rootView = Box(cards: cards, page: 420, made: anew)
        window.layoutIfNeeded()
        try await Task.sleep(for: .seconds(2))
        #expect(!cards.mayAnswer(try #require(cards.cards.first)))
        func scroll(_ v: UIView) -> UIScrollView? { v as? UIScrollView ?? v.subviews.lazy.compactMap(scroll).first }
        let box = try #require(scroll(host.view))
        #expect(box.contentSize.height > box.bounds.height + 1)
        box.setContentOffset(CGPoint(x: 0, y: box.contentSize.height - box.bounds.height), animated: false)
        #expect(try await takesAYes(cards))
    }

    /// The card that spends money in the conversation itself, a little higher than its room, as the app lays it out.
    @Test(arguments: [0, 34, 120] as [CGFloat]) func aCardThatSpendsWaitsForItsLastLineInTheConversation(bars: CGFloat) async throws {
        let client = FakeEngineClient(scenario: .pictureCard)
        let model = ConversationModel(source: .bot(try #require(SampleData.bots.first { $0.id == "alpha" })), client: client), cards = CardsModel(client: client, app: .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        await cards.load()
        let host = UIHostingController(rootView: ConversationScreen(model: model, cards: cards).environment(\.pageBounds, CGRect(x: 0, y: 0, width: 402, height: 811))), window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 811))
        // What the system's own bars take of a real phone, which a bare window hasn't.
        host.additionalSafeAreaInsets = UIEdgeInsets(top: bars / 2, left: 0, bottom: bars, right: 0)
        window.rootViewController = host; window.isHidden = false; window.layoutIfNeeded()
        defer { window.isHidden = true; window.rootViewController = nil }
        try await Task.sleep(for: .seconds(3))
        let card = try #require(cards.cards.first)
        func mark(_ v: UIView) -> UIScrollView? {
            if v is CardEyeView { return sequence(first: v.superview, next: { $0?.superview }).lazy.compactMap { $0 as? UIScrollView }.first }
            return v.subviews.lazy.compactMap(mark).first
        }
        let box = try #require(mark(host.view), "\(cards.standings)")
        #expect(box.contentSize.height > box.bounds.height + 1, "\(cards.standings)")
        #expect(!cards.mayAnswer(card), "\(cards.standings) box \(box.bounds) of \(box.contentSize) insets \(box.adjustedContentInset)")
        box.setContentOffset(CGPoint(x: 0, y: box.contentSize.height - box.bounds.height), animated: false)
        #expect(try await takesAYes(cards), "\(cards.standings)")
    }

    /// In larger letters the card scrolls as one where its answers would leave the words a slit; where they leave enough, its words scroll over them. Either way a
    /// yes waits for the last line, comes with it, and stays.
    @Test(arguments: [DynamicTypeSize.accessibility5, .accessibility2]) func aCardInLargeLettersTakesAYesAtItsLastLineAndKeepsIt(letters: DynamicTypeSize) async throws {
        let client = FakeEngineClient(scenario: .tallCardChat)
        let model = ConversationModel(source: .bot(try #require(SampleData.bots.first { $0.id == "alpha" })), client: client), cards = CardsModel(client: client, app: .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        await cards.load()
        let host = UIHostingController(rootView: ConversationScreen(model: model, cards: cards).environment(\.pageBounds, CGRect(x: 0, y: 0, width: 402, height: 811)).environment(\.dynamicTypeSize, letters))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        host.additionalSafeAreaInsets = UIEdgeInsets(top: 60, left: 0, bottom: 82, right: 0)
        window.rootViewController = host; window.isHidden = false; window.layoutIfNeeded()
        defer { window.isHidden = true; window.rootViewController = nil }
        try await Task.sleep(for: .seconds(4))
        let card = try #require(cards.cards.first)
        func mark(_ v: UIView) -> UIScrollView? {
            if v is CardEyeView { return sequence(first: v.superview, next: { $0?.superview }).lazy.compactMap { $0 as? UIScrollView }.first }
            return v.subviews.lazy.compactMap(mark).first
        }
        let box = try #require(mark(host.view), "\(cards.standings)")
        #expect(!cards.mayAnswer(card), "\(cards.standings)")
        box.setContentOffset(CGPoint(x: 0, y: box.contentSize.height - box.bounds.height), animated: false)
        #expect(try await takesAYes(cards), "\(cards.standings)")
        // (What it waited for is no longer said among its answers: it stands as it stood.)
        try await Task.sleep(for: .seconds(3))
        #expect(cards.mayAnswer(card), "\(cards.standings)")
    }

    /// The view never says that the last line came into sight: the slow look reads it from the screen.
    @Test func theSlowLookFindsWhatNobodySaid() async throws {
        let cards = CardsModel(client: FakeEngineClient(scenario: .quiet), app: .moss, now: { SampleData.now }, settleWait: .zero)
        await cards.load()
        await cards.apply(.cardRequested(card("6")))
        let waiting = try #require(cards.cards.first), eye = CardEye()
        let host = UIHostingController(rootView: ScrollView { VStack(spacing: 0) { Color.gray.frame(height: 900); CardEyeMark(eye: eye).frame(height: 8) } }.frame(height: 300))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = host; window.isHidden = false; window.layoutIfNeeded()
        defer { window.isHidden = true; window.rootViewController = nil }
        cards.stands("here", .init(waiting, height: 908, room: 300, scrolls: true, endInSight: false, inFront: true), eye: eye)
        try await Task.sleep(for: .seconds(1))
        #expect(!cards.mayAnswer(waiting))
        func scroll(_ v: UIView) -> UIScrollView? { v as? UIScrollView ?? v.subviews.lazy.compactMap(scroll).first }
        let box = try #require(scroll(host.view))
        box.setContentOffset(CGPoint(x: 0, y: box.contentSize.height - box.bounds.height), animated: false)
        #expect(try await takesAYes(cards))
    }

    @Test func aCardReadAgainWhereItStandsTakesAYes() async throws {
        let (cards, place) = try await standing()
        defer { place.end() }
        #expect(try await takesAYes(cards))
        await cards.apply(.cardRequested(card("1", issued: 5)))
        #expect(try await takesAYes(cards), "the same words, still in sight")
    }
}
