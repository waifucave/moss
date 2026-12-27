import SwiftUI
import XCTest
@testable import MossPhoneKit

/// How a bot's messages move and what its thinking bubble says, on a clock of its own; the desktop's `motion.test.ts` and Android's
/// `MessageMotionTest.kt` hold the same rows. The owner's values are not held by a row: they change in one place.
final class MessageMotionTests: XCTestCase {
    /// How far past its place a bubble swings, as a part of the way it had to go.
    private func swing(_ between: Int) -> Double {
        -min(0, (0...2000).map { MessageMotion.springAt(Double($0) / 1000, MessageMotion.near(between)) }.min()!)
    }

    func testTheSwingFallsEvenlyWithTheDistance() {
        let reach = Int(MessageMotion.reach)
        let swings = (0...reach + 2).map(swing)
        XCTAssertGreaterThan(swings[0], 0)
        for i in 0..<reach { XCTAssertEqual(swings[i] - swings[i + 1], swings[0] / Double(reach), accuracy: swings[0] * 0.02, "\(i)") }
        for i in reach...reach + 2 { XCTAssertEqual(swings[i], 0, accuracy: 1e-4, "from there on they only glide") }
        for i in 0...reach { XCTAssertEqual(MessageMotion.springAt(MessageMotion.over, MessageMotion.near(i)), 0, accuracy: 0.01, "over by then") }
        XCTAssertEqual(MessageMotion.damping(1), 1 - MessageMotion.bounce, accuracy: 1e-9)
    }

    /// A bubble on its way is one further from the end when the next one comes: its ways add up, it never jumps, and the clock
    /// stops once it stands. What is out of sight has no way to go.
    @MainActor func testABubbleOnItsWayGoesOnWhenTheNextOneComes() {
        let room = ChatRoom(), bubble = Moves()
        bubble.stands(at: BubblePlace(after: 0, below: 0), in: room)
        XCTAssertFalse(room.runs)
        bubble.stands(at: BubblePlace(after: 1, below: 60, moves: true), in: room)
        XCTAssertEqual(bubble.way(in: room), 60, "drawn where it was")
        XCTAssertTrue(room.runs)
        room.tick(from: 100, to: 100.1)
        let before = bubble.way(in: room)
        XCTAssertLessThan(before, 60)
        bubble.stands(at: BubblePlace(after: 2, below: 100, moves: true), in: room)
        XCTAssertEqual(bubble.way(in: room), before + 40, accuracy: 0.001)
        room.tick(from: 100.1, to: 100.1 + 1.0 / 60)
        XCTAssertEqual(bubble.way(in: room), before + 40, accuracy: 12, "a frame later it is still about there")
        var now = 100.12
        while room.runs, now < 105 { now += 1.0 / 60; room.tick(from: now - 1.0 / 60, to: now) }
        XCTAssertEqual(now, 101.1, accuracy: 0.1)
        XCTAssertEqual(bubble.way(in: room), 0)
        bubble.stands(at: BubblePlace(after: 30), in: room)
        bubble.stands(at: BubblePlace(after: 3, below: 100, moves: true), in: room)
        XCTAssertFalse(room.runs)
    }

    /// The thinking bubble grows into the message: from its own size, a little past the new one, to it.
    @MainActor func testTheThinkingBubbleGrowsIntoTheMessage() {
        let room = ChatRoom(), growth = Growth()
        XCTAssertEqual(growth.since(in: room), 0)
        room.tick(from: 50, to: 50.05)
        XCTAssertEqual(growth.since(in: room), 0.05, accuracy: 1e-9)
        XCTAssertEqual(MessageMotion.changed(0), 0, accuracy: 1e-6)
        XCTAssertEqual(MessageMotion.changed(MessageMotion.change), 1)
        let way = (0...100).map { MessageMotion.changed(MessageMotion.change * Double($0) / 100) }
        XCTAssertGreaterThan(way.max()!, 1)
        room.tick(from: 51.1, to: 51.2)
        XCTAssertEqual(growth.since(in: room), .infinity)
        XCTAssertFalse(room.runs)
        let ground = GrowingGround(from: CGSize(width: 90, height: 40), grown: 0, radius: 20).path(in: CGRect(x: 0, y: 0, width: 200, height: 60)).boundingRect
        XCTAssertEqual(ground, CGRect(x: 0, y: 20, width: 90, height: 40), "it stays at the bottom of its leading edge")
    }

    /// The blocks a conversation is drawn in stay as they are when messages come after or before them; only the last one changes.
    @MainActor func testABlockOfRowsStaysWhileMessagesCome() {
        func said(_ range: Range<Int>) -> [ChatMessage] { range.map { ChatMessage(id: "m\($0)", role: $0 % 2 == 0 ? .user : .bot, text: "\($0)", at: Int64($0) * 1000) } }
        let blocks = RowBlocks(), size = RowBlocks.size
        let all = said(100..<100 + 2 * size + 3), first = blocks.of(all, whole: false)
        XCTAssertEqual(first.map(\.rows.count), [size, size, 3])
        XCTAssertEqual(first.flatMap(\.rows), all)
        XCTAssertEqual(first[1].before, first[0].rows.last)
        XCTAssertEqual(first[0].replies["m101"], "102")
        let more = blocks.of(all + said(100 + all.count..<100 + all.count + size), whole: false)
        XCTAssertEqual(more.map(\.rows.count), [size, size, size, 3])
        XCTAssertEqual(Array(more.prefix(2)), Array(first.prefix(2)), "what stood stays")
        XCTAssertEqual(more[2].id, first[2].id)
        let earlier = blocks.of(said(70..<100) + all, whole: false)
        let before = stride(from: 70, to: 100, by: size).map { "m\($0)" }
        XCTAssertEqual(earlier.map(\.id), before + first.map(\.id))
        XCTAssertEqual(earlier.flatMap(\.rows), said(70..<100) + all)
        XCTAssertEqual(earlier[before.count + 1], first[1])
        XCTAssertEqual(RowBlocks().of(all, whole: true).count, 1)
        XCTAssertEqual(blocks.of([], whole: false), [])
    }

    /// Only the blocks near the screen are live; a far one keeps its exact height, and one that changed, or is scrolled to, is there.
    @MainActor func testBlocksFarFromTheScreenAreSpaceOfTheirOwnHeight() {
        func said(_ n: Int) -> [ChatMessage] { (0..<n).map { ChatMessage(id: "m\($0)", role: $0 % 2 == 0 ? .user : .bot, text: "\($0)", at: Int64($0) * 1000) } }
        func look(_ b: RowBlocks.Block, seen: String? = nil) -> BlockSight.Look { .init(version: b.version, seen: seen) }
        func live(_ count: Int) -> Int {
            let rows = RowBlocks(), sight = BlockSight(), blocks = rows.of(said(count), whole: false)
            sight.holds(blocks)
            XCTAssertTrue(blocks.allSatisfy { sight.space(for: $0.id, look($0)) == nil }, "nothing is known yet: all are drawn")
            for b in blocks { sight.measured(b.id, .init(look: look(b), height: 400)) }
            sight.shows(.init(above: 0, height: 800, width: 390))
            return blocks.filter { sight.space(for: $0.id, look($0)) == nil }.count
        }
        XCTAssertEqual(live(240), live(1000), "as many whatever the length")
        XCTAssertLessThan(live(1000) * RowBlocks.size, 50)

        let rows = RowBlocks(), sight = BlockSight(), all = said(240), blocks = rows.of(all, whole: false)
        sight.holds(blocks)
        for b in blocks { sight.measured(b.id, .init(look: look(b), height: 400)) }
        sight.shows(.init(above: 0, height: 800, width: 390))
        XCTAssertEqual(sight.space(for: blocks[0].id, look(blocks[0])), 400)
        // What the scrolling row on the phone counts: none of the far ones' space is in sight here, and all of it is where only they stand.
        XCTAssertEqual(sight.empty(above: 0, height: 800), 0)
        XCTAssertGreaterThan(sight.empty(above: 6000, height: 800), 700)
        sight.want(blocks[0].id)
        XCTAssertNil(sight.space(for: blocks[0].id, look(blocks[0])))
        sight.want(nil)
        // Read further up: what is there is live, the end is always.
        sight.shows(.init(above: 6000, height: 800, width: 390))
        XCTAssertNil(sight.space(for: blocks[blocks.count - 1 - 15].id, look(blocks[blocks.count - 1 - 15])))
        XCTAssertNil(sight.space(for: blocks.last!.id, look(blocks.last!)))
        XCTAssertEqual(sight.space(for: blocks[blocks.count - 4].id, look(blocks[blocks.count - 4])), 400)
        // Something in a far block changed: it is drawn, and measured, again.
        var changed = all
        changed[1].text = "another"
        let after = rows.of(changed, whole: false)
        XCTAssertNil(sight.space(for: after[0].id, look(after[0])))
        XCTAssertEqual(sight.space(for: after[1].id, look(after[1])), 400)
        // So is one that gets a mark ("Seen") under a row.
        XCTAssertNil(sight.space(for: after[1].id, look(after[1], seen: "m9")))
        // One that comes back keeps the height it had while what it holds loads, and is never lower meanwhile.
        XCTAssertNil(sight.least(for: after[1].id, look(after[1])))
        sight.want(after[1].id)
        XCTAssertEqual(sight.least(for: after[1].id, look(after[1])), 400)
        sight.measured(after[1].id, .init(look: look(after[1]), height: 180))
        XCTAssertEqual(sight.least(for: after[1].id, look(after[1])), 400)
        sight.want(nil)
        // Another width: every height is another.
        sight.shows(.init(above: 0, height: 390, width: 800))
        XCTAssertTrue(after.allSatisfy { sight.space(for: $0.id, look($0)) == nil })
    }

    /// Plays what a bot does at its times (ms; `nil` words: a message came) and looks when the line asks to be looked at.
    private func play(_ does: [(Double, String?)], until: Double = 10_000) -> [(at: Double, shown: String?)] {
        var line = ThinkingLine(), out: [(at: Double, shown: String?)] = [], now = 0.0, rest = does
        var next: Double?
        while now <= until {
            while let first = rest.first, first.0 <= now {
                next = first.1.map { line.step($0, at: now) } ?? line.said(at: now)
                rest.removeFirst()
            }
            if next == nil || line.shown != out.last?.shown { next = line.look(now) }
            if out.isEmpty || out.last!.shown != line.shown { out.append((now, line.shown)) }
            now = min(now + (next ?? .infinity), rest.first?.0 ?? .infinity)
            next = line.look(now)
        }
        return out
    }

    func testAStepStandsLongEnoughToBeReadAndOnlyTheNewestFollows() {
        let r = play([(0, "Thinking"), (200, "Reading a page"), (400, "Looking for files"), (600, "Starting OpenCode")])
        XCTAssertEqual(r.map(\.shown), ["Thinking", "Starting OpenCode"])
        // Once it is written.
        XCTAssertEqual(r[1].at, WrittenStep.takes(from: 0, to: 8) + ThinkingLine.Timing.reads, accuracy: 1)
        // One that stood long enough gives way at once.
        XCTAssertEqual(play([(0, "Thinking"), (3000, "Reading a page")])[1].at, 3000, accuracy: 1)
    }

    func testAMessageTakesTheBubbleAtOnceAndTheNextOneComesOnlyWhenNothingDoes() {
        let r = play([(0, "Thinking"), (100, nil), (110, "Checking the cooking time")])
        XCTAssertEqual(r.map(\.shown), ["Thinking", nil, "Checking the cooking time"])
        XCTAssertEqual(r[1].at, 100, accuracy: 1)
        XCTAssertEqual(r[2].at, 100 + ThinkingLine.Timing.soon, accuracy: 1)
        // The next message comes sooner: no bubble between them.
        XCTAssertEqual(play([(0, "Thinking"), (1000, nil), (1400, nil), (1800, nil)]).map(\.shown), ["Thinking", nil, "Thinking"])
    }

    func testNothingIsDueWhileItStandsAndNoneOnceTheBotAnswered() {
        var line = ThinkingLine()
        XCTAssertNil(line.step("Thinking", at: 0))
        XCTAssertNil(line.look(60_000))
        _ = line.step(nil, at: 60_001)
        XCTAssertNil(line.shown)
        XCTAssertNil(line.look(90_000))
    }

    /// The words of a new step: the old ones are deleted letter by letter, the new ones written once, and then they stand for good. The
    /// bubble goes with them in one soft movement from the width it had.
    func testANewStepIsWrittenOnceInPlaceOfTheOneBefore() {
        let had = "Thinking".count, all = "Comparing two recipes".count, frame = 1000.0 / 60
        func wide(_ n: Int) -> [CGFloat] { (0...n).map { CGFloat($0 * 7 + $0 % 3) } }
        for (from, to, start) in [(had, all, wide(had)[had]), (all, had, wide(all)[all]), (5, all, wide(5)[5] + 9), (0, all, 0)] {
            let over = WrittenStep.takes(from: from, to: to), seen = (0...Int(over / frame) + 20).map { WrittenStep.at(Double($0) * frame, from: from, to: to) }
            let turn = seen.firstIndex { !$0.old }!
            XCTAssertEqual(seen[0].letters, from)
            XCTAssertTrue(seen[turn...].allSatisfy { !$0.old })
            XCTAssertTrue(zip(seen[..<turn], seen[..<turn].dropFirst()).allSatisfy { (-2...0).contains($1.letters - $0.letters) })
            XCTAssertTrue(zip(seen[turn...], seen[turn...].dropFirst()).allSatisfy { (0...1).contains($1.letters - $0.letters) })
            for t in [over, over + 5_000, over + 60_000] { XCTAssertEqual(WrittenStep.at(t, from: from, to: to).letters, to) }

            let at = seen.indices.map { WrittenStep.width(Double($0) * frame, from: wide(from), to: wide(to), start: start) }
            let by = zip(at, at.dropFirst()).map { $1 - $0 }, fastest = CGFloat(WrittenStep.erase / 60 * 7)
            XCTAssertEqual(at[0], start, accuracy: 0.001)
            XCTAssertLessThan(by.map(abs).max()!, fastest * 1.3)
            XCTAssertLessThan(zip(by, by.dropFirst()).map { abs($1 - $0) }.max()!, fastest * 0.55, "no jump at a letter")
            XCTAssertTrue(zip(at, seen).allSatisfy { ($1.old ? wide(from) : wide(to))[$1.letters] - $0 < 11 }, "the edge never touches the last letter")
            XCTAssertEqual(WrittenStep.width(over, from: wide(from), to: wide(to), start: start), wide(to)[to], accuracy: 0.001)
        }
    }

    /// Without motion the words stand at once, and there is no light.
    @MainActor func testWithoutMotionAStepStandsAtOnce() {
        let writing = Writing()
        writing.says("Thinking", moves: false)
        writing.laidOut(60, for: "Thinking")
        writing.says("Reading a page", moves: false)
        XCTAssertEqual(writing.there, "Reading a page")
        XCTAssertNil(writing.old); XCTAssertNil(writing.letters); XCTAssertFalse(writing.shines)
        writing.laidOut(90, for: "Reading a page")
        XCTAssertEqual(writing.width, 90 + 2 * ChatRhythm.horizontal)
        // In sight again, with motion: the light, and nothing is written anew.
        writing.may(true)
        XCTAssertTrue(writing.shines); XCTAssertNil(writing.letters)
        writing.may(false)
        XCTAssertFalse(writing.shines)
    }

    /// The first bubble is shown at once and the others one after the other, a little later after a long one; many with shorter pauses.
    func testBubblesAreShownOneAfterTheOther() {
        func shown(_ come: [(at: Double, letters: Int)]) -> [Double] {
            var pace = BubblePace<Int>(), out: [Double] = [], i = 0, now = 0.0
            while out.count < come.count {
                while i < come.count, come[i].at <= now { pace.come(i, letters: come[i].letters, at: now); i += 1 }
                let (show, wait) = pace.next(now)
                if let show { XCTAssertEqual(show, out.count); out.append(now); continue }
                now = min(wait.map { now + $0 } ?? .infinity, i < come.count ? come[i].at : .infinity)
            }
            return out
        }
        func gaps(_ at: [Double]) -> [Double] { zip(at, at.dropFirst()).map { $1 - $0 } }
        let four = shown([(0, 14), (30, 14), (60, 2_000), (90, 14)])
        XCTAssertEqual(four[0], 0)
        XCTAssertTrue(gaps(four).allSatisfy { $0 >= Pace.pause && $0 <= Pace.pause * Pace.long })
        XCTAssertGreaterThan(gaps(four)[2], gaps(four)[0])
        XCTAssertEqual(shown([(0, 20), (5_000, 20)]), [0, 5_000])
        let many = shown((0..<14).map { (Double($0) * 10, 200) })
        XCTAssertLessThanOrEqual(many.last! - 130, Pace.most)
        XCTAssertTrue(gaps(many).allSatisfy { $0 > 100 && $0 < Pace.pause })
        XCTAssertGreaterThan(ThinkingLine.Timing.soon, Pace.pause * Pace.long, "no thinking bubble between two of them")
    }

    /// A whole answer that comes at once is shown bubble by bubble; what belongs together stays together.
    @MainActor func testAWholeAnswerIsCutBeforeEachBubble() {
        func parts(_ text: String) -> [String] { Pace.parts(text) { Markdown.pieces(Markdown.cachedBlocks($0)).count } }
        let answer = "Soup it is.\n\nYou need:\n\n- bread\n- butter\n\n```\nboil\n\nstir\n```\n\nEnjoy."
        XCTAssertEqual(parts(answer).joined(), answer)
        XCTAssertEqual(parts(answer).first, "Soup it is.\n\n")
        XCTAssertEqual(parts(answer).last, "Enjoy.")
        XCTAssertTrue(parts(answer).contains { $0.contains("You need:") && $0.contains("- butter") })
        XCTAssertEqual(parts("Only this."), ["Only this."])
    }

    /// Bubbles that wait are there at once when the person writes, reads further up or leaves, and none is lost or shown twice.
    @MainActor func testWhatWaitsIsNeverLost() async throws {
        let answer = "One.\n\nTwo.\n\nThree.\n\nFour."
        func begun(_ watched: Bool) -> (ConversationModel, String) {
            let (model, s) = alpha()
            model.watched = watched
            model.hears(.statusLine(subject: s, line: "Alpha is thinking"))
            model.hears(.replyBubble(subject: s, text: "One.\n\n", first: true))
            model.hears(.replyBubble(subject: s, text: "Two.\n\n", first: false))
            model.hears(.message(subject: s, ChatMessage(id: "a1", role: .bot, text: answer, at: 5)))
            model.hears(.statusLine(subject: s, line: nil))
            return (model, s)
        }
        // Not looked at: everything stands.
        XCTAssertEqual(begun(false).0.messages.map(\.text), [answer])
        let (model, s) = begun(true)
        XCTAssertEqual(model.messages.map(\.text), ["One.\n\n"])
        let row = model.messages[0].rowID
        try await Task.sleep(for: .milliseconds(Pace.pause * Pace.long + 100))
        XCTAssertEqual(model.messages.count, 1)
        XCTAssertGreaterThan(MessageRow.bubbles(of: model.messages[0]), 1)
        XCTAssertLessThan(MessageRow.bubbles(of: model.messages[0]), 4)
        model.hears(.message(subject: s, ChatMessage(id: "u1", role: .user, text: "thanks", at: 6)))
        XCTAssertEqual(model.messages.map(\.text), [answer, "thanks"])
        XCTAssertEqual(model.messages[0].rowID, row)
        XCTAssertFalse(model.isRunning)
        // Left in the middle.
        let left = begun(true).0
        left.watched = false
        XCTAssertEqual(left.messages.map(\.text), [answer])
        XCTAssertFalse(left.isRunning)
        // Left alone, all of it comes.
        let whole = begun(true).0
        try await Task.sleep(for: .milliseconds(Pace.most))
        XCTAssertEqual(whole.messages.map(\.text), [answer])
        XCTAssertEqual(whole.messages.first?.stood, 3)
    }

    @MainActor func testTheBubbleIsOneLineHighWhateverTheStepSays() {
        func height(_ step: String) -> CGFloat {
            UIHostingController(rootView: ThinkingBubble(step: step)).sizeThatFits(in: CGSize(width: 280, height: 400)).height
        }
        for step in ["T", "Comparing every train and every flight between two towns"] { XCTAssertEqual(height(step), height("Thinking"), accuracy: 0.5, step) }
    }

    @MainActor private func alpha() -> (ConversationModel, String) {
        let bot = SampleData.bots[0]
        return (ConversationModel(source: .bot(bot), client: FakeEngineClient(scenario: .idle)), bot.mainSession)
    }

    /// Until it holds, for ten seconds at most.
    @MainActor private func comes(_ there: () -> Bool) async -> Bool {
        let end = ContinuousClock.now + .seconds(10)
        while !there() { if ContinuousClock.now >= end { return false }; try? await Task.sleep(for: .milliseconds(20)) }
        return true
    }

    /// The answer takes the bubble at once, in whatever part of a step it comes; work after it has its bubble again, a moment later.
    @MainActor func testTheAnswerTakesTheBubblesPlaceAtOnce() async throws {
        let (model, s) = alpha()
        model.apply(.statusLine(subject: s, line: "Alpha is thinking"))
        XCTAssertEqual(model.stepLine, "Thinking")
        model.apply(.turnStep(subject: s, text: "Starting OpenCode"))
        model.apply(.turnStep(subject: "another", text: "Reading a page"))
        XCTAssertEqual(model.stepLine, "Thinking", "a step stands long enough to be read")
        // (On a Mac that stands almost still the next one comes late: it is waited for, not counted.)
        let started = await comes { model.stepLine == "Starting OpenCode" }
        XCTAssertTrue(started, model.stepLine ?? "no step")
        model.apply(.message(subject: s, ChatMessage(id: "a1", role: .bot, text: "It is running.", at: 5)))
        XCTAssertNil(model.stepLine)
        XCTAssertEqual(model.messages.last?.became, "Starting OpenCode")
        model.apply(.turnStep(subject: s, text: nil))
        model.apply(.turnStep(subject: s, text: "Checking the environments"))
        XCTAssertNil(model.stepLine)
        let checking = await comes { model.stepLine == "Checking the environments" }
        XCTAssertTrue(checking, model.stepLine ?? "no step")
        model.apply(.statusLine(subject: s, line: nil))
        XCTAssertNil(model.stepLine)
        model.apply(.statusLine(subject: s, line: "Alpha is thinking"))
        XCTAssertEqual(model.stepLine, "Thinking")
    }

    /// Its bubbles come one by one; the answer takes their place, and what stands stays the same row.
    @MainActor func testAnAnswerComesBubbleByBubble() {
        let (model, s) = alpha()
        model.apply(.statusLine(subject: s, line: "Alpha is thinking"))
        model.apply(.replyBubble(subject: s, text: "Cut off before it began.", first: false))
        XCTAssertTrue(model.messages.isEmpty)
        model.apply(.replyBubble(subject: s, text: "Egg fried rice.\n\n", first: true))
        XCTAssertNil(model.stepLine, "the thinking bubble is the message")
        XCTAssertEqual(model.messages.last?.became, "Thinking")
        let row = model.messages.last?.rowID
        model.apply(.turnStep(subject: s, text: "Writing"))
        model.apply(.replyBubble(subject: s, text: "Beat two eggs.\n\n", first: false))
        model.apply(.replyBubble(subject: "another", text: "Not here.", first: false))
        XCTAssertEqual(model.messages.map(\.text), ["Egg fried rice.\n\nBeat two eggs.\n\n"])
        XCTAssertEqual(model.messages.last?.stood, 1)
        XCTAssertNil(model.messages.last?.became, "it came soon enough: no thinking bubble between them")
        model.apply(.message(subject: s, ChatMessage(id: "a1", role: .bot, text: "Egg fried rice.\n\nBeat two eggs.\n\nWant a list?", at: 5)))
        XCTAssertEqual(model.messages.map(\.id), ["a1"])
        XCTAssertEqual(model.messages.last?.rowID, row)
        XCTAssertEqual(model.messages.last?.stood, 2)
        XCTAssertEqual(model.messages.last?.coming, false)
        // A turn that ended without its answer: the next one's bubbles begin anew.
        model.apply(.replyBubble(subject: s, text: "Half.\n\n", first: true))
        model.apply(.statusLine(subject: s, line: nil))
        model.apply(.statusLine(subject: s, line: "Alpha is thinking"))
        model.apply(.replyBubble(subject: s, text: "Whole.\n\n", first: true))
        XCTAssertEqual(model.messages.map(\.text).suffix(1), ["Whole.\n\n"])
        XCTAssertEqual(model.messages.count, 2)
    }

    /// A table and a coding session's block come in like any other bubble: each is one of the message's, and only what is new moves in.
    @MainActor func testATableAndASessionsBlockComeInLikeAnyBubble() {
        let (model, s) = alpha()
        let table = "| Train | Price |\n|---|---|\n| Early | 20 |\n\n", session = "```moss-bot\n{\"type\":\"session\",\"id\":\"s_1\",\"title\":\"Fares\"}\n```\n\n"
        model.apply(.statusLine(subject: s, line: "Alpha is thinking"))
        model.apply(.replyBubble(subject: s, text: table, first: true))
        XCTAssertEqual(model.messages.last?.became, "Thinking", "the thinking bubble becomes the table")
        XCTAssertEqual(model.messages.last?.stood, 0)
        model.apply(.replyBubble(subject: s, text: "Take the early one.\n\n", first: false))
        model.apply(.replyBubble(subject: s, text: table, first: false))
        XCTAssertEqual(model.messages.last?.stood, 2)
        model.apply(.replyBubble(subject: s, text: session, first: false))
        XCTAssertEqual(model.messages.last?.stood, 3)
        XCTAssertEqual(model.messages.last.map(MessageRow.bubbles(of:)), 4)
        XCTAssertTrue(MessageMotion.comes(model.messages.last?.cameAt))
        model.apply(.replyBubble(subject: s, text: "```sh\nnpm test\n```\n\n", first: false))
        XCTAssertEqual(model.messages.last?.stood, 4, "code is one more bubble")
        XCTAssertEqual(model.messages.last.map(MessageRow.bubbles(of:)), 5)
        // The first bar of a table is no bubble of its own yet; its heads are.
        func count(_ text: String) -> Int { MessageRow.bubbles(of: ChatMessage(id: "t", role: .bot, text: text, at: 1)) }
        XCTAssertEqual(["The fares:\n\n|", "The fares:\n\n| Train | Price |", "The fares:\n\n\(table)"].map(count), [1, 2, 2])
    }

    /// Opened in the middle of an answer: the bubbles there are stand at once, and only later ones come in.
    @MainActor func testBubblesThatWereThereStand() {
        let (model, s) = alpha()
        model.apply(.replyBubble(subject: s, text: "One.\n\nTwo.\n\n", first: true))
        XCTAssertNil(model.messages.last?.cameAt)
        model.apply(.replyBubble(subject: s, text: "Three.\n\n", first: false))
        XCTAssertNotNil(model.messages.last?.cameAt)
        XCTAssertEqual(model.messages.last?.stood, 2)
        XCTAssertFalse(MessageMotion.comes(nil))
        XCTAssertFalse(MessageMotion.comes(10, now: 10 + MessageMotion.fresh), "a row drawn again later stands")
    }

    /// Only a message sent from here comes out of the text field.
    @MainActor func testThePersonsOwnMessageComesOutOfTheField() async {
        let (model, s) = alpha()
        model.draft = "Yes, a spring onion"
        _ = await model.send()
        model.apply(.message(subject: s, ChatMessage(id: "u1", role: .user, text: "Yes, a spring onion", at: 5)))
        model.apply(.message(subject: s, ChatMessage(id: "u2", role: .user, text: "And rice", at: 6, device: "Laptop")))
        XCTAssertEqual(model.messages.filter { $0.id.hasPrefix("u") }.map(\.sent), [true, false])
    }

    /// A coding session has none of it.
    @MainActor func testACodingSessionStaysAsItIs() {
        let session = SampleData.sessions[0]
        let model = ConversationModel(source: .session(session), client: FakeEngineClient(scenario: .idle))
        model.apply(.statusLine(subject: session.id, line: "Working"))
        XCTAssertNil(model.stepLine)
        model.apply(.message(subject: session.id, ChatMessage(id: "a1", role: .agent, text: "Done.", at: 5)))
        model.apply(.message(subject: session.id, ChatMessage(id: "u1", role: .user, text: "Thanks", at: 6)))
        XCTAssertTrue(model.messages.allSatisfy { $0.cameAt == nil && !$0.sent && $0.became == nil })
    }
}
