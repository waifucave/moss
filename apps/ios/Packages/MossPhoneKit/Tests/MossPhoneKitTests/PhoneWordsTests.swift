import XCTest
@testable import MossPhoneKit

final class PhoneWordsTests: XCTestCase {
    func testRegionalJapaneseAndEnglishFallback() {
        XCTAssertEqual(PhoneWords.resolve("system", system: "ja-JP"), "ja")
        XCTAssertEqual(PhoneWords.resolve("system", system: "fr-FR"), "en")
        XCTAssertEqual(PhoneWords.resolve("en", system: "ja-JP"), "en")
        XCTAssertEqual(PhoneWords.resolve("ja", system: "en-GB"), "ja")
    }

    func testBundledWordsAndOnePassSubstitution() throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let words = PhoneWords(defaults: store)
        words.choose("ja")
        XCTAssertEqual(words.text("Settings"), "設定")
        XCTAssertEqual(words.text("Where Claude runs"), "Claude の実行場所")
        XCTAssertEqual(words.text("Only in Seoul"), "ソウルのみ")
        XCTAssertEqual(words.text("Only in Singapore"), "シンガポールのみ")
        XCTAssertEqual(words.text("Page from {0}", ["Walks"]), "Walksからのページ")
        XCTAssertEqual(words.text("You're using this tab. The agent waits until you give it back."), "このタブを操作中です。操作を返すまでエージェントは待機します。")
        XCTAssertEqual(words.text("Give back"), "操作を返す")
        XCTAssertEqual(words.text("Unknown UI word"), "Unknown UI word")
        XCTAssertEqual(words.text("{0} on {1}", ["Folder {1}", "100%"]), "100%のFolder {1}")
        XCTAssertEqual(words.text("Message {0}", ["Settings"]), "Settingsにメッセージ")
        XCTAssertEqual(PhoneWords(defaults: store).choice, "ja")
        let body = "Your account with North has no credit left or has reached its spending limit. Add credit there, or choose another model. North said: Contact {0}."
        XCTAssertTrue(words.failure("billing", body).hasSuffix("Northからのメッセージ：Contact {0}."))
        XCTAssertEqual(words.failure("network", "North stopped answering. Try again."), "Northからの応答が途絶えました。もう一度お試しください。")
        XCTAssertTrue(words.failure("history_still_invalid", "This chat is still too long. Send just the details you need in a new chat.").hasPrefix("このチャットはまだ長すぎます。"))
        XCTAssertEqual(words.failure("future", body), body)
        XCTAssertEqual(words.failure(nil, body), body)
        words.choose("en")
        XCTAssertEqual(words.failure("billing", body), body)
        XCTAssertEqual(words.text("{0} on {1}", ["Folder {1}", "100%"]), "Folder {1} on 100%")
        XCTAssertEqual(words.text("Settings"), "Settings")
    }

    func testAModelsPriceAndWhyItIsNotThereAreSaidInTheLanguageChosen() {
        let before = PhoneWords.current.choice
        defer { PhoneWords.current.choose(before) }
        let off = "Claude Opus 5.6 isn't available with “Only in Europe”. Change where Claude runs."
        PhoneWords.current.choose("en")
        XCTAssertEqual([modelWords("$4.40 in · $22 out / 1M tokens"), modelWords(off), modelWords("Any line.")], ["$4.40 in · $22 out / 1M tokens", off, "Any line."])
        PhoneWords.current.choose("ja")
        XCTAssertEqual(modelWords("$4.40 in · $22 out / 1M tokens"), "100万トークンあたり 入力 $4.40・出力 $22")
        XCTAssertEqual(modelWords(off), "「ヨーロッパのみ」では Claude Opus 5.6 を利用できません。 Claude の実行場所を変更してください。")
        XCTAssertEqual(modelWords("Any line."), "Any line.")
    }

    func testOneHasItsOwnWords() {
        XCTAssertEqual([0, 1, 2].map(CountWords.needYou), ["0 need you", "1 needs you", "2 need you"])
        XCTAssertEqual([1, 3].map(CountWords.sessions), ["1 session", "3 sessions"])
    }

    func testFolderContentsFollowThePhoneLanguage() {
        let previous = PhoneWords.current.choice
        defer { PhoneWords.current.choose(previous) }
        PhoneWords.current.choose("ja")
        XCTAssertEqual(MossFolder.Holds().words, "空")
        XCTAssertTrue(MossFolder.Holds(files: 1, bytes: 500).words.hasPrefix("ファイル1件（"))
        XCTAssertTrue(MossFolder.Holds(files: 2, bytes: 1500).words.hasPrefix("ファイル2件（"))
    }
}
