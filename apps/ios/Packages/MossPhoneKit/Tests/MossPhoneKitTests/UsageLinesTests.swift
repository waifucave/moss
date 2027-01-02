import XCTest
@testable import MossPhoneKit

/// What was used, on the Usage page (the desktop's rules, Android's `UsageLinesTest`).
final class UsageLinesTests: XCTestCase {
    private func of(_ key: String, _ input: Int64, _ output: Int64, _ cost: Double?, reported: Double? = nil) -> UsageTotals.Total { .init(key: key, inputTokens: input, outputTokens: output, costUsd: cost, reportedUsd: reported) }

    func testVoiceUnderASessionAndBot() {
        let totals = UsageTotals(groups: [of("alpha", 1, 0, 0.12)])
        for split in [UsageSplit.bot, .session] {
            let lines = totals.lines(by: split, services: ["alpha": [of("service:Voice", 0, 0, 0.12), of("unpriced:Voice", 0, 0, nil)]])
            XCTAssertEqual(lines.dropFirst().map(\.title), ["Voice"])
            XCTAssertEqual(lines.dropFirst().map(\.words), ["Estimated cost $0.12 + ?"])
        }
    }

    func testPeriodsAndSplits() {
        XCTAssertEqual(UsagePeriod.all.map(UsagePeriod.title), ["24 hours", "7 days", "30 days", "All time"])
        XCTAssertEqual(UsagePeriod.all.map { UsagePeriod.from($0, until: 100 * 86_400_000) / 86_400_000 }, [99, 93, 70, 0])
        XCTAssertEqual(UsageSplit.allCases.map(\.title), ["Source", "Model", "Bot", "Environment", "Day", "Session"])
        XCTAssertEqual(UsageSplit.computer.rawValue, "computer")
    }

    func testTheLargestFirstByNameAndABotsOwnPartUnderIt() {
        let bots = UsageTotals(groups: [of("-", 1000, 0, nil), of("alpha", 1_200_000, 34_000, 3.1), of("luna", 950, 0, 0)])
        let lines = bots.lines(by: .bot, names: ["alpha": "Alpha"], own: ["alpha": of("own", 1500, 20, 0.004)])
        XCTAssertEqual(lines.map(\.title), ["Alpha", "On its own", "No bot", "luna"])
        XCTAssertEqual(lines.map(\.words), ["1.2M in · 34k out · Estimated cost $3.10", "1.5k in · 20 out · Estimated cost <$0.01", "1k in · 0 out · Not priced", "950 in · 0 out · Free of charge"])
        XCTAssertEqual(lines.map(\.own), [false, true, false, false])
        XCTAssertEqual(lines.map(\.share), [100, 0, 0, 0])
        XCTAssertEqual(UsageTotals(groups: [of("moss-cloud", 1, 0, 0), of("private-chats", 2, 0, 0)]).lines(by: .source).map(\.title), ["Private chats", "MOSS Cloud"])
        XCTAssertEqual(UsageTotals(groups: [of("unknown", 1, 0, 0)]).lines(by: .model).map(\.title), ["Unknown"])
        XCTAssertEqual(UsageTotals(groups: [of("-", 1, 0, 0), of("c1", 2, 0, 0)]).lines(by: .session, names: ["c1": "Garden"]).map(\.title), ["Garden", "No session"])
        XCTAssertEqual(UsageTotals(groups: [of("2026-11-24", 9, 0, 1), of("2026-11-25", 1, 0, 0)]).lines(by: .day).map(\.title), ["2026-11-25", "2026-11-24"])
    }

    func testPastEightTheRestIsOneLine() {
        let many = UsageTotals(groups: (1...10).map { of("m\($0)", Int64($0), 0, Double($0)) })
        let lines = many.lines(by: .model)
        XCTAssertEqual(lines.count, 8)
        XCTAssertEqual(lines.last?.title, "3 others")
        XCTAssertEqual(lines.last?.words, "6 in · 0 out · Estimated cost $6.00")
        XCTAssertEqual(lines.last?.share, 11)
    }

    func testHowFastAModelAnswers() throws {
        XCTAssertEqual(UsageTotals.Speed(tokensPerSecond: 62.3, firstWordMs: 1430, answers: 120).words, "62 tokens a second · first word after 1.4 s · 120 answers")
        XCTAssertEqual(UsageTotals.Speed(tokensPerSecond: 9.42, answers: 1000).words, "9.4 tokens a second · 1,000 answers")
        XCTAssertEqual(UsageTotals.Speed(firstWordMs: 12_300, answers: 1).words, "first word after 12 s · 1 answer")
        let read = try JSONDecoder().decode(UsageTotals.self, from: Data(#"{"groups":[{"key":"a/b","inputTokens":5,"outputTokens":2,"speed":{"tokensPerSecond":62.3,"firstWordMs":1430,"answers":120}},{"key":"a/d","inputTokens":1,"outputTokens":1}]}"#.utf8))
        XCTAssertEqual(read.lines(by: .model).map(\.speed), ["62 tokens a second · first word after 1.4 s · 120 answers", nil])
        XCTAssertEqual(read.lines(by: .source).map(\.speed), [nil, nil])
    }

    func testAllTogetherSaysWhatIsNotPriced() {
        let some = UsageTotals(groups: [of("a", 10, 1, 1234.4), of("b", 5, 0, nil)]).sum
        XCTAssertEqual(some.total.costWords, "$1,234")
        XCTAssertTrue(some.partly)
        let free = UsageTotals(groups: [of("a", 10, 1, 0), of("b", 5, 0, nil)]).sum
        XCTAssertEqual(free.total.costWords, "Not priced")
        XCTAssertFalse(free.partly)
        XCTAssertEqual(UsageTotals(groups: [of("a", 10, 1, 0)]).sum.total.costWords, "Free of charge")
    }

    func testMissingModelTotalsNeverMakeTheCostLookComplete() {
        let sources = UsageTotals(groups: [of("source", 100, 40, 3)])
        for measure in UsageMeasure.allCases {
            XCTAssertEqual(sources.headline(measure, models: nil).note, "Cost is incomplete. Usage by model couldn’t be loaded.")
            XCTAssertNil(sources.headline(measure, models: sources).note)
        }
        XCTAssertEqual(sources.headline(.cost, models: nil).large, "$3.00")
        XCTAssertEqual(UsageTotals(groups: [of("source", 100, 40, 0)]).headline(.cost, models: nil).large, "Not priced")
    }

    func testSharesAndBarsCountCostOrTokensAndTokensWhereAllWasFree() {
        let paid = UsageTotals(groups: [of("a", 100, 0, 3), of("b", 300, 0, 1)])
        XCTAssertEqual(paid.lines(by: .model, drawn: paid.drawn(.cost)).map { "\($0.title) \($0.share)" }, ["a 75", "b 25"])
        XCTAssertEqual(paid.lines(by: .model, drawn: paid.drawn(.tokens)).map { "\($0.title) \($0.share)" }, ["b 75", "a 25"])
        let free = UsageTotals(groups: [of("a", 100, 0, 0), of("b", 300, 0, 0)])
        XCTAssertEqual(free.drawn(.cost), .tokens)
        XCTAssertEqual(free.lines(by: .model, drawn: free.drawn(.cost)).map(\.share), [75, 25])
        XCTAssertEqual([paid.headline(.cost).large, paid.headline(.cost).beside], ["$4.00", "Estimated cost · 400 in · 0 out"])
        XCTAssertEqual([paid.headline(.tokens).large, paid.headline(.tokens).beside], ["400 tokens", "400 in · 0 out · Estimated cost $4.00"])
    }

    /// One source's own sum holds only what has a price: the models say that some of it has none.
    func testTheSumSaysWhatIsNotPricedHoweverItIsGrouped() {
        let sources = UsageTotals(groups: [of("moss", 1000, 100, 3)]), models = UsageTotals(groups: [of("a", 600, 60, 3), of("b", 400, 40, nil)])
        XCTAssertNil(sources.headline(.cost).note)
        XCTAssertEqual(sources.headline(.cost, models: models).large, "$3.00")
        XCTAssertEqual(sources.headline(.cost, models: models).beside, "Estimated cost · 1k in · 100 out")
        XCTAssertEqual(sources.headline(.cost, models: models).note, "Some of it is not priced: the cost is at least this")
        XCTAssertEqual(sources.headline(.tokens, models: models).note, "Some of it is not priced: the cost is at least this")
        // A day of free use and use without a price is not told as free.
        let day = UsageTotals(groups: [of("2026-11-05", 1000, 100, nil)]), mixed = UsageTotals(groups: [of("a", 600, 60, 0), of("b", 400, 40, nil)])
        XCTAssertEqual(day.headline(.cost, models: mixed).large, "Not priced")
        XCTAssertEqual(day.drawn(.cost, models: mixed), .cost)
    }

    func testEveryDayHasItsPlaceAlsoOneWithoutUse() throws {
        func at(_ time: String) throws -> Int64 { Int64(try XCTUnwrap(ISO8601DateFormatter().date(from: time)).timeIntervalSince1970 * 1000) }
        let day: Int64 = 86_400_000, to = try at("2026-11-05T12:00:00Z"), utc = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let used = UsageTotals(groups: [of("2026-11-05", 1000, 500, 1.2), of("2026-11-03", 10, 0, nil), of("2026-11-02", 10, 0, 0)])
        let voice = UsageTotals(groups: [of("2026-11-05", 0, 0, nil)])
        XCTAssertEqual(voice.days(from: to, to: to, by: .cost, zone: utc).first?.amount, "Not priced")
        XCTAssertEqual(used.days(from: to - 3 * day, to: to, by: .cost, zone: utc).map(\.words), ["Nov 2: Free of charge", "Nov 3: Not priced", "Nov 4: $0", "Nov 5: $1.20"])
        XCTAssertEqual(used.days(from: to - 3 * day, to: to, by: .tokens, zone: utc).map(\.value), [10, 10, 0, 1500])
        XCTAssertEqual(used.days(from: to, to: to, by: .tokens, zone: utc).map(\.words), ["Nov 5: 1.5k tokens"])
        // Money spent with no token counted and no sum known (a picture): not zero.
        XCTAssertEqual(UsageTotals(groups: [of("2026-11-05", 0, 0, nil)]).days(from: to, to: to, by: .cost, zone: utc).map(\.words), ["Nov 5: Not priced"])
        // All time: the latest sixty.
        let all = used.days(from: 0, to: to, by: .cost, zone: utc)
        XCTAssertEqual(all.count, 60)
        XCTAssertEqual(all.first?.key, "2026-09-07")
        // The person's own days, over the change of the clocks too.
        let berlin = try XCTUnwrap(TimeZone(identifier: "Europe/Berlin"))
        XCTAssertEqual(used.days(from: try at("2026-10-23T22:30:00Z"), to: try at("2026-10-25T23:30:00Z"), by: .cost, zone: berlin).map(\.key), ["2026-10-24", "2026-10-25", "2026-10-26"])
    }

    /// What MOSS reckoned is estimated, what the provider reported is a cost; of both the sum says so, and each part which.
    func testACostIsCalledWhatItIs() throws {
        let reported = of("a", 100, 0, 0.4, reported: 0.4), reckoned = of("b", 100, 0, 0.3), free = of("c", 100, 0, 0)
        XCTAssertEqual([reported, reckoned, free, of("d", 1, 0, nil)].map(\.basis), [.reported, .estimated, nil, nil])
        XCTAssertEqual(UsageTotals(groups: [reported]).headline(.cost).beside, "Cost · 100 in · 0 out")
        let both = UsageTotals(groups: [reported, reckoned, free])
        XCTAssertEqual([both.headline(.cost).large, both.headline(.cost).beside], ["$0.70", "Partly estimated · 300 in · 0 out"])
        XCTAssertEqual(both.headline(.tokens).beside, "300 in · 0 out · $0.70, partly estimated")
        XCTAssertEqual(both.lines(by: .model).map(\.words), ["100 in · 0 out · $0.40", "100 in · 0 out · Estimated cost $0.30", "100 in · 0 out · Free of charge"])
        XCTAssertEqual([CostBasis.estimated, .partly, .reported, nil].map(UsageMeasure.cost.perDay), ["Estimated cost per day", "Cost per day", "Cost per day", "Cost per day"])
        XCTAssertEqual(UsageMeasure.tokens.perDay(.estimated), "Tokens per day")
        let to: Int64 = 1_793_880_000_000, utc = try XCTUnwrap(TimeZone(identifier: "UTC")) // 2026-11-05T12:00:00Z
        func days(_ used: UsageTotals.Total...) -> [String] { UsageTotals(groups: used).days(from: to - 86_400_000, to: to, by: .cost, zone: utc).map(\.amount) }
        XCTAssertEqual(days(of("2026-11-04", 1, 0, 0.4, reported: 0.4), of("2026-11-05", 1, 0, 0.3)), ["$0.40", "Estimated cost $0.30"])
        XCTAssertEqual(days(of("2026-11-05", 1, 0, 0.3)), ["$0", "$0.30"])
        let read = try JSONDecoder().decode(UsageTotals.self, from: Data(#"{"groups":[{"key":"a","inputTokens":5,"outputTokens":2,"costUsd":0.5,"reportedUsd":0.2},{"key":"b","inputTokens":1,"outputTokens":1,"costUsd":0.1}]}"#.utf8))
        XCTAssertEqual(read.groups.map(\.basis), [.partly, .estimated])
    }

    /// What comes with a plan has no price missing: beside paid use the sum is whole, alone the tokens are drawn.
    func testWhatComesWithAPlan() throws {
        let read = try JSONDecoder().decode(UsageTotals.self, from: Data(#"{"groups":[{"key":"a","inputTokens":300,"outputTokens":0,"inPlan":true}]}"#.utf8))
        let plan = try XCTUnwrap(read.groups.first), paid = of("b", 100, 0, 0.3), free = of("c", 100, 0, 0), unknown = of("d", 100, 0, nil)
        func all(_ groups: UsageTotals.Total...) -> UsageTotals { UsageTotals(groups: groups) }
        XCTAssertEqual([read.headline(.cost).large, read.headline(.cost).beside], ["In your plan", "300 in · 0 out"])
        XCTAssertEqual(read.headline(.tokens).beside, "300 in · 0 out · In your plan")
        XCTAssertEqual(all(plan, free).drawn(.cost), .tokens)
        XCTAssertEqual([all(plan, paid).headline(.cost).large, all(plan, paid).headline(.cost).beside], ["$0.30", "Estimated cost · 400 in · 0 out"])
        XCTAssertNil(all(plan, paid).headline(.cost).note)
        XCTAssertEqual(all(plan, paid).lines(by: .model).map(\.words), ["100 in · 0 out · Estimated cost $0.30", "300 in · 0 out · In your plan"])
        XCTAssertEqual(all(plan, unknown).headline(.cost).large, "Not priced")
    }

    func testCompactInBothLanguages() {
        XCTAssertEqual([999, 1000, 1290, 34_900, 999_950, 3_400_000_000].map { UsageWords.compact($0, language: "en") }, ["999", "1k", "1.2k", "34k", "999k", "3.4B"])
        XCTAssertEqual([9999, 12_000, 1_200_000, 230_000_000].map { UsageWords.compact($0, language: "ja") }, ["9999", "1.2万", "120万", "2.3億"])
    }
}
