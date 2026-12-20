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
        let opened = try XCTUnwrap(AlertEnvelope.open(pair, nonce: nonce, sealed: sealed))
        XCTAssertEqual(opened.0, "one")
        XCTAssertEqual(opened.1.bot, "demo")
        let other = AlertKey(host: "two", key: SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) })
        XCTAssertNil(AlertEnvelope.open(other, nonce: nonce, sealed: sealed))
    }
}
