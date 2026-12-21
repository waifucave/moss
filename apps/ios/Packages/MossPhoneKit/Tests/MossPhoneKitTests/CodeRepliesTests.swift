import Foundation
import OpenUI
import OpenUILang
import XCTest
@testable import MossPhoneKit

final class CodeRepliesTests: XCTestCase {
    @MainActor func testEveryDesktopComponentAndPosition() throws {
        let root = VisualSpecTests.specURL.deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let text = try String(contentsOf: root.appendingPathComponent("packages/core/src/agents/code-answers.md"), encoding: .utf8)
        let signatures = text.components(separatedBy: "## Built-in Functions")[0].components(separatedBy: "\n")
        var names = Set<String>()
        for line in signatures where line.contains(") — ") {
            let signature = line.components(separatedBy: ") — ")[0]
            guard let start = signature.firstIndex(of: "(") else { continue }
            let name = String(signature[..<start])
            let props = signature[signature.index(after: start)...].split(separator: ",").map {
                String($0.prefix { $0 != ":" && $0 != "?" }).trimmingCharacters(in: .whitespaces)
            }
            names.insert(name)
            XCTAssertEqual(CodeLibrary.library.component(named: name)?.props, props, name)
        }
        XCTAssertEqual(names.count, 66)
        XCTAssertEqual(Set(CodeLibrary.library.componentNames), names)
        XCTAssertEqual(VisualLibrary.library.componentNames.count, 24)
        XCTAssertFalse(VisualLibrary.drawable(#"root = Card([Badge("Ready")])"#))
        let parser = try XCTUnwrap(CodeLibrary.parser)
        for (page, sample) in CodeReplySamples.pages {
            XCTAssertTrue(VisualLibrary.drawable(sample.program, coding: true), page)
            let result = parser.parse(LangText(sample.program))
            XCTAssertNotNil(result.evaluateRoot(OpenUILang.EvaluationContext()), page)
        }
    }

    @MainActor func testNumericInputsAndFunctions() throws {
        XCTAssertEqual(CWExchange.converted("12,50", rate: 0.8), "10")
        XCTAssertEqual(CWExchange.converted("", rate: 0.8), "")
        let f = try XCTUnwrap(CodeExpression.parse("x^2"))
        let g = try XCTUnwrap(CodeExpression.parse("2*x+3"))
        for x in [-1.0, 3.0] { XCTAssertEqual(f(x), g(x)) }
        XCTAssertFalse(try XCTUnwrap(CodeExpression.parse("1/x"))(0).isFinite)
        XCTAssertNil(CodeExpression.parse("sin("))
        XCTAssertEqual(codeNotation(#"\sqrt{x^2}"#), "√(x²)")
        XCTAssertEqual(codeNotation(#"x_1 = \frac{-b + \sqrt{b^2-4ac}}{2a}"#), "x₁ = (-b + √(b²-4ac))⁄(2a)")
    }
}
