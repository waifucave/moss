import XCTest
@testable import MossPhoneKit

/// The Usage page's plans: what runs now, what was last known, what was never read (the desktop's rules, Android's `PlanRowsTest`).
final class PlanRowsTests: XCTestCase {
    private let hour: Int64 = 3_600_000
    /// Noon here, so that some hours ago is still today.
    private let now = Int64(Calendar.current.startOfDay(for: Date(timeIntervalSince1970: 1_795_600_800)).timeIntervalSince1970 * 1000) + 12 * 3_600_000
    private func read(_ percent: Double, age: Int64?, source: String = "codex", plan: String = "pro", window: String = "weekly", resets: Int64 = 72) -> PlanUsage.Reading {
        .init(source: source, computer: "Studio", plan: plan, window: window, usedPercent: percent, resetsAt: now + resets * hour, readAt: age.map { now - $0 }, note: "A note")
    }

    func testRunningThenLastKnownThenNeverRead() {
        let rows = PlanUsage(readings: [read(46, age: 2 * hour), read(100, age: 60_000, source: "claude-code", plan: "max", window: "five_hour", resets: 4)],
                             last: [read(80, age: 2 * hour, window: "five_hour", resets: -1), read(70, age: nil, window: "five_hour", resets: -1)], unread: ["antigravity"]).rows(now: now)
        XCTAssertEqual(rows.map(\.title), ["Claude Code · Max · 5-hour", "Codex · Pro · Weekly", "Codex · Pro · 5-hour", "Antigravity"])
        XCTAssertEqual(rows.map(\.part), [1, 0.46, nil, nil])
        XCTAssertEqual(rows.map { $0.status.replacingOccurrences(of: "\u{202f}", with: " ") }, ["Limit reached", "46% used", "80% at 10:00 AM", "Not read yet"])
        XCTAssertEqual(rows.map(\.detail), ["Resets in 4 hours", "Resets in 3 days · Read 2 hours ago", "", ""])
        XCTAssertEqual(rows.map(\.quiet), [false, false, true, true])
        XCTAssertEqual(Set(rows.map(\.id)).count, 4)
    }

    func testAnOldReadingIsQuietAndOnlyItsAgeIsSaid() {
        let rows = PlanUsage(readings: [read(90, age: 7 * hour), read(10, age: 60_000, window: "other:everyone, this month"), read(5, age: 60_000)]).rows(now: now)
        XCTAssertEqual(rows.map(\.status), ["5% used", "10% used", "90% used"])
        XCTAssertEqual(rows.last?.detail, "Read 7 hours ago")
        XCTAssertEqual(rows.last?.quiet, true)
        XCTAssertNil(rows.last?.note)
        let yesterday = PlanUsage(readings: [], last: [read(80, age: 16 * hour)]).rows(now: now)
        XCTAssertEqual(yesterday.map { $0.status.replacingOccurrences(of: "\u{202f}", with: " ") }, ["80% · Yesterday 8:00 PM"])
    }

    func testNothingReadOfAnyAppHasNoRows() {
        XCTAssertEqual(PlanUsage(readings: [], unread: ["codex"]).rows(now: now), [])
    }

    func testWhatAnAppWaitsForStandsInItsPlace() throws {
        let asked = "macOS asks about Claude Code before its first start. Open it once on Studio, then its usage shows here."
        var said = PlanUsage(readings: [read(46, age: 60_000)], unread: ["claude-code", "antigravity"])
        said.waits = [.init(source: "claude-code", computer: "Studio", why: "not-opened"), .init(source: "opencode", computer: "Studio", why: "slow", nextAt: now + 40 * 60_000), .init(source: "codex", computer: "Studio", why: "of tomorrow")]
        let rows = said.rows(now: now)
        XCTAssertEqual(rows.map(\.title), ["Codex · Pro · Weekly", "Claude Code", "OpenCode", "Antigravity"])
        XCTAssertEqual(rows.map(\.status), ["46% used", asked, "OpenCode didn’t answer in time. MOSS asks it again in 40 minutes.", "Not read yet"])
        // Also where nothing was ever read.
        let fresh = try JSONDecoder().decode(PlanUsage.self, from: Data(#"{"readings":[],"unread":["claude-code"],"waits":[{"source":"claude-code","computer":"Studio","why":"not-opened"}]}"#.utf8))
        XCTAssertEqual(fresh.rows(now: now).map(\.status), [asked])
    }

    /// An environment from before the two fields tells neither; one that does is read whole.
    func testAnOlderEnvironmentAndANewOne() throws {
        let weekly = #"{"source":"codex","computer":"Studio","plan":"pro","window":"weekly","usedPercent":46,"resetsAt":9000,"readAt":5000}"#
        let old = try JSONDecoder().decode(PlanUsage.self, from: Data("{\"readings\":[\(weekly)]}".utf8))
        XCTAssertNil(old.last)
        XCTAssertNil(old.unread)
        XCTAssertEqual(old.rows(now: 6000).map(\.status), ["46% used"])
        let new = try JSONDecoder().decode(PlanUsage.self, from: Data("{\"readings\":[],\"last\":[\(weekly)],\"unread\":[\"antigravity\"]}".utf8))
        XCTAssertEqual(new.last?.first?.readAt, 5000)
        XCTAssertEqual(new.rows(now: 10_000).count, 2)
    }

    func testWindowsAndPlansInWords() {
        XCTAssertEqual(["five_hour", "weekly_scoped:opus", "other@1440", "monthly", "other:everyone, this month", "session"].map(PlanWords.window),
                       ["5-hour", "Weekly · Opus", "Daily", "Monthly", "Everyone, this month", "session"])
        // An app that names no plan stands alone.
        XCTAssertEqual(read(1, age: 0, source: "antigravity", plan: "antigravity").title, "Antigravity · Weekly")
    }
}
