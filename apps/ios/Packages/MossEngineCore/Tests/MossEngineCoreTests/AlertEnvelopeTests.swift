import CryptoKit
import XCTest
@testable import MossEngineCore

final class AlertEnvelopeTests: XCTestCase {
    func testOnlyTheMatchingPairOpensThePreviewAndTap() throws {
        let key = SymmetricKey(size: .bits256)
        let pair = AlertKey(host: "one", key: key.withUnsafeBytes { Data($0) })
        let text = Data(#"{"title":"MOSS","body":"Ready","bot":"demo"}"#.utf8)
        let box = try AES.GCM.seal(text, using: key)
        let nonce = box.nonce.withUnsafeBytes { Data($0) }
        let sealed = box.ciphertext + box.tag
        let opened: (String, AlertText) = try XCTUnwrap(AlertEnvelope.open(pair, nonce: nonce, sealed: sealed))
        XCTAssertEqual(opened.0, "one")
        XCTAssertEqual(opened.1.bot, "demo")
        let other = AlertKey(host: "two", key: SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) })
        let none: (String, AlertText)? = AlertEnvelope.open(other, nonce: nonce, sealed: sealed)
        XCTAssertNil(none)
    }

    func testOurOwnWordsAreSaidInThePhonesLanguageAndABotsStay() throws {
        let read = { (json: String) in try JSONDecoder().decode(AlertText.self, from: Data(json.utf8)) }
        let ours = try read(#"{"title":"Alpha","body":"Needs your OK","told":{"key":"alert.card"}}"#)
        XCTAssertEqual(ours.words(in: "ja-JP"), "承認が必要です")
        let card = try read(#"{"title":"Remove a plugin?","body":"Needs your OK","card":"one"}"#)
        XCTAssertEqual(card.heading(in: "ja-JP"), "プラグインを削除しますか？")
        XCTAssertEqual(card.heading(in: "en"), "Remove a plugin?")
        XCTAssertEqual(try read(#"{"title":"Allow Harbour?","body":"","card":"one"}"#).heading(in: "ja"), "Harbourを許可しますか？")
        XCTAssertEqual(try read(#"{"title":"Allow Harbour?","body":"","session":"one"}"#).heading(in: "ja"), "Allow Harbour?")
        XCTAssertEqual(try read(#"{"title":"Other words","body":"","card":"one"}"#).heading(in: "ja"), "Other words")
        XCTAssertEqual(ours.words(in: "en-US"), "Needs your OK")
        XCTAssertEqual(try read(#"{"title":"Alpha","body":"Needs your OK"}"#).words(in: "ja"), "Needs your OK")
        XCTAssertEqual(try read(#"{"title":"Alpha","body":"A later one","told":{"key":"alert.later"}}"#).words(in: "ja"), "A later one")
    }

    func testAQuietPushNamesWhatStillWaitsAndEveryOtherNotificationOfThatEnvironmentIsOver() throws {
        let key = SymmetricKey(size: .bits256)
        let pair = AlertKey(host: "one", key: key.withUnsafeBytes { Data($0) })
        let box = try AES.GCM.seal(Data(#"{"waits":["luna"]}"#.utf8), using: key)
        let said: (String, AlertWaits) = try XCTUnwrap(AlertEnvelope.open(pair, nonce: box.nonce.withUnsafeBytes { Data($0) }, sealed: box.ciphertext + box.tag))
        let shown = [
            (id: "a", host: "one", text: AlertText(title: "MOSS", body: "Ready", bot: "luna", session: "b_luna")),
            (id: "b", host: "one", text: AlertText(title: "MOSS", body: "Your answer is needed", bot: "alpha", session: "b_alpha")),
            (id: "c", host: "one", text: AlertText(title: "MOSS Code", body: "Agent finished", bot: nil, session: "s_1")),
            (id: "d", host: "two", text: AlertText(title: "MOSS", body: "Ready", bot: "alpha", session: nil)),
        ]
        XCTAssertEqual(AlertEnvelope.over(shown, host: said.0, waits: try XCTUnwrap(said.1.waits)), ["b", "c"])
        XCTAssertEqual(AlertEnvelope.over(shown, host: "one", waits: []), ["a", "b", "c"])
        // A card of no chat goes by its own name.
        let loose = [(id: "e", host: "one", text: AlertText(title: "Allow a plugin?", body: "Needs your OK", bot: nil, session: nil, card: "card_1"))]
        XCTAssertEqual(AlertEnvelope.over(loose, host: "one", waits: ["card:card_1"]), [])
        XCTAssertEqual(AlertEnvelope.over(loose, host: "one", waits: ["luna"]), ["e"])
        // A new one takes the place of its own thing's alone.
        XCTAssertEqual(AlertEnvelope.earlier(shown, host: "one", than: AlertText(title: "Harbour", body: "Is done", bot: nil, session: "s_1")), ["c"])
        XCTAssertEqual(AlertEnvelope.earlier(shown, host: "one", than: AlertText(title: "MOSS", body: "Ready", bot: nil, session: nil)), [])
    }
}
