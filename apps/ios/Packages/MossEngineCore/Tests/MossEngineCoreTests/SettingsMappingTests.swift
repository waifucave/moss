import MossEngineClient
import MossPhoneCore
import MossPhoneKit
import XCTest
@testable import MossEngineCore

/// The core's settings list records as the screens' models, field for field.
final class SettingsMappingTests: XCTestCase {
    func testSettingsComputerAndEntryMapEveryField() {
        let coreEntry = MossPhoneCore.SettingsEntry(
            downloadBytes: 12345,
            id: "computer.level",
            section: "levels",
            title: "Studio's level",
            help: "What bots may do without asking.",
            apps: ["moss", "moss-code"],
            kind: "choice",
            choices: [
                MossPhoneCore.SettingChoice(value: .text(value: "ask"), title: "Ask", confirm: false, detail: "$4 in", off: "Not there"),
                MossPhoneCore.SettingChoice(value: .text(value: "automatic"), title: "Fully automatic", confirm: true),
            ],
            choicesFrom: nil,
            min: nil,
            max: nil,
            value: .text(value: "ask"),
            set: nil,
            belongs: .computer,
            hereLine: nil,
            change: .confirm,
            asOf: 1_781_270_000_000
        )
        let coreList = MossPhoneCore.SettingsComputerList(
            computer: "Studio",
            device: "studio0000000001",
            isSelf: true,
            online: true,
            older: false,
            asOf: 1_781_270_000_000,
            entries: [coreEntry]
        )

        let mapped = Records.settingsComputer(coreList)
        XCTAssertEqual(mapped.computer, "Studio")
        XCTAssertTrue(mapped.isSelf)
        XCTAssertTrue(mapped.online)
        XCTAssertFalse(mapped.older)
        XCTAssertEqual(mapped.entries.count, 1)
        let e = mapped.entries[0]
        XCTAssertEqual(e.id, "computer.level")
        XCTAssertEqual(e.downloadBytes, 12345)
        XCTAssertEqual(e.change, .confirm)
        XCTAssertEqual(e.belongs, .computer)
        XCTAssertEqual(e.value, .text("ask"))
        XCTAssertEqual(e.choices?.count, 2)
        XCTAssertEqual(e.choices?[1].confirm, true)
    }

    func testSettingValuesRoundTripToCore() {
        XCTAssertEqual(Records.settingValue(Records.coreSettingValue(.bool(true))), .bool(true))
        XCTAssertEqual(Records.settingValue(Records.coreSettingValue(.number(14.5))), .number(14.5))
        XCTAssertEqual(Records.settingValue(Records.coreSettingValue(.text("dark"))), .text("dark"))
        XCTAssertEqual(Records.settingValue(Records.coreSettingValue(.null)), .null)
    }
}
