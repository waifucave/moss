import XCTest
@testable import MossPhoneKit

/// What was used, on the Usage page (the desktop's rules, Android's `UsageLinesTest`).
final class UsageLinesTests: XCTestCase {
    private func of(_ key: String, _ input: Int64, _ output: Int64, _ cost: Double?) -> UsageTotals.Total { .init(key: key, inputTokens: input, outputTokens: output, costUsd: cost) }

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
        XCTAssertEqual(lines.map(\.words), ["1.2M in · 34k out · $3.10", "1.5k in · 20 out · <$0.01", "1k in · 0 out · Not priced", "950 in · 0 out · Free of charge"])
        XCTAssertEqual(lines.map(\.own), [false, true, false, false])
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
        XCTAssertEqual(lines.last?.words, "6 in · 0 out · $6.00")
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

    func testCompactInBothLanguages() {
        XCTAssertEqual([999, 1000, 1290, 34_900, 999_950, 3_400_000_000].map { UsageWords.compact($0, language: "en") }, ["999", "1k", "1.2k", "34k", "999k", "3.4B"])
        XCTAssertEqual([9999, 12_000, 1_200_000, 230_000_000].map { UsageWords.compact($0, language: "ja") }, ["9999", "1.2万", "120万", "2.3億"])
    }
}
