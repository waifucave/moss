import XCTest
@testable import MossPhoneKit

/// The words of a search, by the desktop's rules (Android's `SearchWordsTest`).
final class SearchWordsTests: XCTestCase {
    private func finds(_ query: String, _ text: String) -> Bool { SearchWords.fits(text, SearchWords.typed(query)) }
    private func mark(_ query: String, _ text: String) -> String? { SearchWords.place(of: SearchWords.typed(query), in: text).map { String(text[$0]) } }

    func testWordsInAnyOrderAccentsWideLettersAndKana() {
        XCTAssertTrue(finds("lisbon CAFE", "The café in Lisbon"))
        XCTAssertFalse(finds("lisbon tea", "The café in Lisbon"))
        XCTAssertTrue(finds("2026", "予定 ２０２６"))
        XCTAssertTrue(finds("ガス", "ｶﾞｽの請求"))
        XCTAssertFalse(finds("か", "がっこう"), "か is not が")
        XCTAssertTrue(finds("が", "か\u{3099}っこう"))
        XCTAssertTrue(finds("", "anything"))
    }

    func testWhatStandsBetweenQuotesIsOneWord() {
        XCTAssertEqual(SearchWords.typed("drawn \"harbour map\" 27\""), ["drawn", "harbour map", "27\""])
        XCTAssertEqual(SearchWords.typed("“harbour map” drawn"), ["harbour map", "drawn"])
        XCTAssertEqual(SearchWords.typed("\"harbour ma"), ["harbour ma"])
        XCTAssertEqual(SearchWords.typed("昨日「港 地図」描いた『青い 船』"), ["昨日", "港 地図", "描いた", "青い 船"])
        XCTAssertEqual(SearchWords.typed("｢港 地図｣"), ["港 地図"])
        XCTAssertEqual(SearchWords.typed("「港 地"), ["港 地"])
        XCTAssertEqual(SearchWords.typed("「」 船"), ["船"])
    }

    func testTheMarkStandsOnTheFoundWordsAsWritten() {
        XCTAssertEqual(mark("cafe in", "The Café  in Lisbon"), "Café  in")
        XCTAssertEqual(mark("lisbon cafe", "The Café in Lisbon"), "Café", "apart: the first of them")
        XCTAssertEqual(mark("港", "ｶﾞｷﾞ 港の地図"), "港")
        XCTAssertEqual(mark("ガ", "港のｶﾞｽ"), "ｶﾞ")
        XCTAssertNil(mark("tea", "The café"))
    }
}
