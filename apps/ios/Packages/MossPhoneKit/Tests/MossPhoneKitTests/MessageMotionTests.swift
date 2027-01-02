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
        let before = stride(from: 70, to: 100, by: RowBlocks.early).map { "m\($0)" }
        XCTAssertEqual(earlier.map(\.id), before + first.map(\.id))
        XCTAssertEqual(earlier.flatMap(\.rows), said(70..<100) + all)
        XCTAssertEqual(earlier[before.count + 1], first[1])
        // A coding session's is one block after its first rows, which are apart: what comes in before them leaves the long one as it is.
        let session = RowBlocks(), one = session.of(all, whole: true)
        XCTAssertEqual(one.map(\.rows.count), [size, size + 3])
        XCTAssertEqual(session.of(said(70..<100) + all, whole: true).last, one.last)
        XCTAssertEqual(session.of(said(70..<100) + all + said(200..<230), whole: true).last?.rows.count, size + 33)
        XCTAssertEqual(blocks.of([], whole: false), [])
    }

    /// Whoever asks for a bubble's height hears when that one changes, and nothing of the others: an earlier page's rows are measured far from the end.
    @MainActor func testOnlyAHeightThatWasAskedForIsHeardOf() {
        let room = ChatRoom()
        final class Heard: @unchecked Sendable { var times = 0 }
        let heard = Heard()
        room.measured("a", 10)
        withObservationTracking { XCTAssertEqual(room.heights["a"], 10) } onChange: { heard.times += 1 }
        room.measured("b", 20)
        room.measured("a", 10)
        XCTAssertEqual(heard.times, 0)
        room.measured("a", 12)
        XCTAssertEqual(heard.times, 1)
        XCTAssertEqual(room.heights["a"], 12)
        XCTAssertEqual(room.heights["b"], 20)
        XCTAssertNil(room.heights["c"])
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
        // While something goes in above, what is said of the screen waits: the blocks in sight stay, and it counts afterwards.
        sight.shows(.init(above: 0, height: 800, width: 390))
        let there = after.filter { sight.space(for: $0.id, look($0)) == nil }.map(\.id)
        sight.keeps(true)
        sight.shows(.init(above: 6000, height: 800, width: 390))
        XCTAssertEqual(after.filter { sight.space(for: $0.id, look($0)) == nil }.map(\.id), there)
        sight.keeps(false)
        XCTAssertNotEqual(after.filter { sight.space(for: $0.id, look($0)) == nil }.map(\.id), there)
        // Another width: every height is another.
        sight.shows(.init(above: 0, height: 390, width: 800))
        XCTAssertTrue(after.allSatisfy { sight.space(for: $0.id, look($0)) == nil })
    }

    /// A page of earlier messages comes in a block at a time, the nearest to what is read first, in a bot's chat and in a coding session: what was there doesn't
    /// wait, and what waits is no view and takes no room, not even the gap beside it.
    @MainActor func testAPageOfEarlierMessagesComesInABlockAtATime() {
        func said(_ range: Range<Int>) -> [ChatMessage] { range.map { ChatMessage(id: "m\($0)", role: $0 % 2 == 0 ? .user : .bot, text: "\($0)", at: Int64($0) * 1000) } }
        for whole in [false, true] {
            let rows = RowBlocks(), sight = BlockSight(), old = rows.of(said(60..<120), whole: whole)
            sight.comes(old)
            XCTAssertFalse(sight.someWait, "a conversation that opens is there at once")
            sight.holds(old)
            let all = rows.of(said(0..<120), whole: whole), new = all.prefix { $0.id != old[0].id }
            XCTAssertEqual(new.map(\.rows.count), Array(repeating: RowBlocks.early, count: 60 / RowBlocks.early), "whole: \(whole)")
            XCTAssertEqual(all.map(\.id).suffix(old.count), old.map(\.id)[...], "what was there stays")
            sight.comes(all)
            sight.comes(all)
            struct Row: View, Equatable { var body: some View { Color.clear.frame(width: 10, height: 20) } }
            func height() -> CGFloat {
                let stack = VStack(spacing: 4) {
                    Color.clear.frame(width: 10, height: 20)
                    ForEach(all) { b in
                        let look = BlockSight.Look(version: b.version)
                        BlockPlace(id: b.id, look: look, sight: nil, line: sight, rows: Row())
                    }
                }
                return UIHostingController(rootView: stack).sizeThatFits(in: CGSize(width: 100, height: 10_000)).height
            }
            for there in 0..<new.count {
                XCTAssertEqual(all.filter { !sight.waits($0.id) }.map(\.id), all.suffix(old.count + there).map(\.id))
                XCTAssertEqual(height(), 20 + 24 * CGFloat(old.count + there))
                sight.brings()
            }
            XCTAssertFalse(sight.someWait)
            XCTAssertEqual(height(), 20 + 24 * CGFloat(all.count))
            // One that is gone to is there at once, with all between it and what is read.
            let more = rows.of(said(-60..<120), whole: whole)
            sight.holds(all)
            sight.comes(more)
            sight.want(more[2].id)
            XCTAssertEqual(more.filter { sight.waits($0.id) }.map(\.id), more.prefix(2).map(\.id))
        }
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
        XCTAssertEqual(r[1].at, ThinkingLine.Timing.reads, accuracy: 1)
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

    /// The change to the next step belongs to its time: it stands as long as the first one, counted from when it is there.
    func testAStepThatTookAnothersPlaceStandsAsLongOnceItIsThere() {
        let r = play([(0, "Thinking"), (3000, "Reading a page"), (3100, "Looking for files")])
        XCTAssertEqual(r.map(\.shown), ["Thinking", "Reading a page", "Looking for files"])
        XCTAssertEqual(r[2].at, 3000 + WrittenStep.change + ThinkingLine.Timing.reads, accuracy: 1)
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

    /// MOSS's own words are said in the app's language by their key; what the model calls its own work stays.
    @MainActor func testWhatTheBotDoesIsSaidInTheAppsLanguage() async throws {
        let before = PhoneWords.current.choice
        PhoneWords.current.choose("ja")
        defer { PhoneWords.current.choose(before) }
        for (told, text, words) in [(Told(key: "step.readingNamed", names: ["a": "notes.md"]), "Reading notes.md", "notes.mdを読んでいます"), (nil, "Comparing two recipes", "Comparing two recipes")] as [(Told?, String, String)] {
            let (model, s) = alpha()
            XCTAssertEqual(model.stepLine, "思考中")
            model.apply(.turnStep(subject: s, text: text, told: told))
            let said = await comes { model.stepLine == words }
            XCTAssertTrue(said, model.stepLine ?? "no step")
        }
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

    /// An answer in the person's own words leaves the field as a message does, and the chat makes room for what a pick changes as well.
    @MainActor func testAnAnswerMovesAsAMessageDoes() async throws {
        let client = FakeEngineClient(scenario: .asking)
        func luna() async throws -> ConversationModel {
            let model = ConversationModel(source: .bot(SampleData.bots.first { $0.id == "luna" }!), client: client)
            await model.load()
            await model.refreshQuestion()
            return model
        }
        let model = try await luna(), s = "s_luna", asked = try XCTUnwrap(model.question)
        model.draft = "With last month's"
        let went = await model.send()
        XCTAssertTrue(went)
        // The card has the answer before it comes back as a message: nothing that was picked goes out for a moment.
        XCTAssertEqual(RowBlocks.read(model.messages.filter { $0.answersQuestion == nil }).given[asked.callId]?.first?.answer, "With last month's")
        model.apply(.message(subject: s, ChatMessage(id: "own", role: .user, text: "With last month's", at: 5, answersQuestion: asked.callId)))
        XCTAssertEqual(model.messages.first { $0.id == "own" }?.sent, true)
        let before = model.movedAt
        try await Task.sleep(for: .milliseconds(20))
        model.apply(.questionResolved(subject: s, callId: asked.callId, state: .answered, given: []))
        XCTAssertGreaterThan(model.movedAt, before)
    }

    /// A card of several picks says so just before it loses its button, or has it again; one of single picks keeps its height.
    @MainActor func testACardSaysWhenItsHeightChanges() {
        func said(_ several: Bool) -> Int {
            var times = 0
            let run = QuestionRun(AskQuestion(callId: "ask_\(several)", header: "", text: "Which?", options: [.init(label: "A"), .init(label: "B")], multiSelect: several), onSubmit: { _, _ in true }, onSkip: nil)
            run.onResize = { times += 1 }
            run.press(0, in: 0)
            if several { run.end(0) }
            return times
        }
        XCTAssertEqual(said(false), 0)
        XCTAssertGreaterThan(said(true), 0)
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
