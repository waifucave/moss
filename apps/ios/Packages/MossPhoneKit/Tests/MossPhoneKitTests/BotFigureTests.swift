import CryptoKit
import SwiftUI
import Testing
import UIKit
import WebKit
@testable import MossPhoneKit

/// A bot's character on the iPhone: how it comes, what is asked before, what stands where it can't, and what its web view may reach.
@MainActor @Suite(.serialized)
final class BotFigureTests {
    private let folder = FileManager.default.temporaryDirectory.appending(path: "figures-\(UUID().uuidString)")
    private let kept = FigureFiles.folder
    init() { FigureFiles.clear(); FigureFiles.folder = folder }
    deinit { try? FileManager.default.removeItem(at: folder); FigureFiles.folder = kept }

    private func alpha(_ portrait: String? = nil) -> Bot { var b = SampleData.bots[0]; b.portrait = portrait; return b }
    /// (Longer than the app's own patience with her page, 65 s: where the web view takes long to start, a row sees what the app makes of it.)
    private func until(_ what: @autoclosure () -> Bool, seconds: Double = 80) async throws { let end = Date().addingTimeInterval(seconds); while !what(), Date() < end { try await Task.sleep(for: .milliseconds(30)) } }
    private func made(_ c: SampleCharacter? = SampleCharacter(), of bot: String = "alpha", metered: Bool = false) async -> (BotFigureModel, FakeEngineClient) {
        let client = FakeEngineClient(scenario: .quiet)
        await client.setCharacter(c, of: bot, portrait: nil)
        let model = BotFigureModel(bot: alpha(), client: client)
        model.metered = { metered }
        return (model, client)
    }
    /// As it stands in a window: a web view that is in none may not run.
    private func shown(_ model: BotFigureModel, _ bot: Bot? = nil) -> UIWindow {
        let host = UIHostingController(rootView: BotHead(bot: bot ?? model.bot, mood: .idle, size: 64, pose: nil, figure: model)), window = UIWindow(frame: CGRect(x: 0, y: 0, width: 200, height: 200))
        window.rootViewController = host
        window.isHidden = false
        window.layoutIfNeeded()
        return window
    }
    private static func large() -> SampleCharacter {
        var c = SampleCharacter()
        c.files.append(("body.moc3", "application/octet-stream", Data(repeating: 7, count: 4 * 1024 * 1024)))
        return c
    }

    @Test func aBotWithACharacterShowsHer() async throws {
        let (model, client) = await made(), window = shown(model)
        defer { window.isHidden = true; window.rootViewController = nil; model.close() }
        model.open()
        try await until(model.state == .stands)
        #expect(model.state == .stands && model.standing == "Fox")
        // The phone asked for her files by their hashes and named no path.
        let asked = await client.hostCalls.filter { $0.method == "bot.figureRead" }
        #expect(asked.count == 2 && asked.allSatisfy { !$0.params.contains("path") && $0.params.contains("sha256") })
        // Again: everything is here.
        model.close()
        model.open()
        try await until(model.state == .stands)
        #expect(await client.hostCalls.filter { $0.method == "bot.figureRead" }.count == 2)
    }

    @Test func aBotWithoutOneAndAnOlderEnvironmentKeepTheFace() async throws {
        for (c, of) in [(SampleCharacter(), "juniper"), (nil, "alpha")] as [(SampleCharacter?, String)] {
            let (model, client) = await made(c, of: of)
            model.open()
            for _ in 0..<100 where await client.hostCalls.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
            try await Task.sleep(for: .milliseconds(200))
            #expect(model.state == .none && model.web == nil)
        }
    }

    @Test func oneThatIsRemovedWhileItsChatIsOpenGoes() async throws {
        let (model, client) = await made(), window = shown(model)
        defer { window.isHidden = true; window.rootViewController = nil; model.close() }
        let chat = ConversationModel(source: .bot(alpha()), client: client)
        chat.start()
        model.open()
        try await until(model.state == .stands)
        #expect(model.state == .stands)
        // (The chat hears its events a moment after it starts.)
        for _ in 0..<200 where chat.characterRevision == 0 { await client.setCharacter(SampleCharacter(), of: "alpha", portrait: nil); try await Task.sleep(for: .milliseconds(20)) }
        let told = chat.characterRevision
        #expect(told > 0)
        // It is another bot's now: this chat is told, and asked again there is none here.
        await client.setCharacter(SampleCharacter(), of: "juniper", portrait: nil)
        try await until(chat.characterRevision > told)
        #expect(chat.characterRevision == told + 1)
        model.open()
        try await until(model.state == .none)
        #expect(model.state == .none && model.web == nil)
    }

    @Test func aLargeOneIsAskedForOnceOnMobileData() async throws {
        UserDefaults.standard.removeObject(forKey: "figureOnMobileData")
        defer { UserDefaults.standard.removeObject(forKey: "figureOnMobileData") }
        let (model, client) = await made(Self.large(), metered: true)
        func reads() async -> Int { await client.hostCalls.filter { $0.method == "bot.figureRead" }.count }
        model.open()
        try await until(model.state != .none)
        guard case .asks("Fox", let size) = model.state else { Issue.record("not asked: \(model.state)"); return }
        #expect(size > 4 * 1024 * 1024)
        #expect(await reads() == 0)
        model.decide(false)
        #expect(model.state == .rests)
        // The next opening of the chat doesn't ask again, and brings nothing.
        model.close(); model.open()
        try await until(model.state == .rests)
        #expect(model.state == .rests)
        #expect(await reads() == 0)
        // On Wi-Fi she comes by herself.
        model.metered = { false }
        let window = shown(model)
        defer { window.isHidden = true; window.rootViewController = nil; model.close() }
        model.open()
        try await until(model.state == .stands)
        #expect(model.state == .stands)
        #expect(await reads() > 8)
    }

    @Test func aSmallOneComesOnMobileDataToo() async throws {
        let (model, _) = await made(metered: true), window = shown(model)
        defer { window.isHidden = true; window.rootViewController = nil; model.close() }
        model.open()
        try await until(model.state == .stands)
        #expect(model.state == .stands)
    }

    @Test func aPageThatCantDrawHerLeavesTheFace() async throws {
        let (model, _) = await made(SampleCharacter(page: Data("webkit.messageHandlers.figure.postMessage('{\"type\":\"ready\"}'); globalThis.mossFigure = () => webkit.messageHandlers.figure.postMessage('{\"type\":\"stands\",\"stands\":false}');".utf8))), window = shown(model)
        defer { window.isHidden = true; window.rootViewController = nil }
        model.open()
        try await until(model.state == .failed)
        #expect(model.state == .failed && model.web == nil)
    }

    @Test func oneThatSaysNothingLeavesTheFaceAfterAWhile() async throws {
        BotFigureModel.patience = .seconds(1)
        defer { BotFigureModel.patience = .seconds(65) }
        // (In no window: these tests have no app in front, so a view would say that nobody sees her, and that time isn't counted.)
        let (model, _) = await made(SampleCharacter(page: Data("throw new Error('broken')".utf8)))
        model.open()
        try await until(model.state == .failed)
        #expect(model.state == .failed && model.web == nil)
    }

    @Test func aPhoneWithLittleMemoryShowsHerPictureAlone() async throws {
        let (model, client) = await made()
        model.memory = { 2 * 1024 * 1024 * 1024 }
        model.open()
        try await until(model.state == .rests)
        #expect(model.state == .rests)
        #expect(await client.hostCalls.isEmpty)
    }

    @Test func nothingMovesOutOfSightAndNothingComesWhilePowerIsSaved() async throws {
        let (model, client) = await made(), window = shown(model)
        defer { window.isHidden = true; window.rootViewController = nil; model.close() }
        model.rests(.init(saves: true))
        model.open()
        try await until(model.state == .rests)
        #expect(model.state == .rests)
        #expect(await client.hostCalls.isEmpty)
        // Power isn't saved any more: she comes.
        model.rests(.init())
        try await until(model.state == .stands)
        #expect(model.state == .stands && !model.paused)
        model.rests(.init(hidden: true))
        #expect(model.paused && model.state == .stands)
        model.rests(.init())
        #expect(!model.paused)
        // A page over her place stops her whatever the chat asks for, and she goes on only once neither keeps her.
        let older = model.placed()
        model.covers(true, at: older)
        #expect(model.paused)
        model.rests(.init(calm: true))
        model.rests(.init())
        #expect(model.paused)
        model.rests(.init(hidden: true))
        model.covers(false, at: older)
        #expect(model.paused)
        model.rests(.init())
        #expect(!model.paused)
        // The chat's top is made anew: she has a newer place, and the older one's word as it goes doesn't stop her.
        let newer = model.placed()
        model.covers(true, at: older)
        #expect(!model.paused)
        model.covers(true, at: newer)
        #expect(model.paused)
        model.covers(false, at: newer)
        #expect(!model.paused)
        model.rests(.init(still: true))
        #expect(model.paused && model.state == .stands)
        // With less motion asked for her page goes on: she stands still in it, and looks as her bot does.
        model.rests(.init(calm: true))
        #expect(!model.paused && model.state == .stands)
        // And when it is saved again, her page goes: her picture stands.
        model.rests(.init(saves: true))
        #expect(model.state == .rests && model.web == nil)
    }

    @Test func aPageThatTakesHersOutOfItsWindowStopsHer() async throws {
        var told: [Bool] = []
        let place = FigurePlace(WKWebView()) { told.append($0) }, window = UIWindow(frame: CGRect(x: 0, y: 0, width: 200, height: 200)), under = UIViewController()
        defer { window.isHidden = true; window.rootViewController = nil; place.ends() }
        window.rootViewController = under
        window.isHidden = false
        place.frame = CGRect(x: 60, y: 60, width: 64, height: 64)
        under.view.addSubview(place)
        try await Task.sleep(for: .milliseconds(400))
        #expect(told.last != true, "seen")
        place.removeFromSuperview()
        try await until(told.last == true)
        #expect(told.last == true, "out of its window")
        under.view.addSubview(place)
        try await until(told.last == false)
        #expect(told.last == false, "back in it")
    }

    @Test func theRowInThePanelShowsTheSameDrawing() async throws {
        let (model, _) = await made(), window = shown(model)
        defer { window.isHidden = true; window.rootViewController = nil; model.close() }
        CharactersShown.shared.shows(model)
        #expect(CharactersShown.shared.figures["alpha"] === model)
        model.open()
        try await until(model.state == .stands)
        #expect(model.small == nil)
        model.row(shows: true)
        try await until(model.small != nil)
        let first = try #require(model.small)
        try await until(model.small !== first)
        #expect(model.small !== first)
        // Nothing is to move: the still picture stands there.
        model.rests(.init(still: true))
        #expect(model.small == nil)
        try await Task.sleep(for: .milliseconds(300))
        #expect(model.small == nil)
        model.rests(.init())
        try await until(model.small != nil)
        model.rests(.init(calm: true))
        #expect(model.small == nil)
        try await Task.sleep(for: .milliseconds(300))
        #expect(model.small == nil)
        model.rests(.init())
        try await until(model.small != nil)
        // The row went: no copy comes any more.
        model.row(shows: false)
        try await Task.sleep(for: .milliseconds(300))
        let last = model.small
        try await Task.sleep(for: .milliseconds(300))
        #expect(model.small === last)
        CharactersShown.shared.leaves(model)
        model.close()
        #expect(CharactersShown.shared.figures["alpha"] == nil && model.small == nil)
    }

    @Test func aFileWithOtherBytesIsNeverKept() async throws {
        let bytes = Data("hers".utf8), sha = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let file = BotFigure.File(path: "a.json", sha256: sha, size: 4, media: "application/json")
        for wrong in ["HERS", "her", "hers and more"] {
            await #expect(throws: (any Error).self) { try await FigureFiles.fetch(file, piece: { _ in FigurePiece(bytes: Data(wrong.utf8), next: nil) }) { _ in } }
            #expect(FigureFiles.at(sha) == nil)
        }
        try await FigureFiles.fetch(file, piece: { from in FigurePiece(bytes: bytes.dropFirst(Int(from)).prefix(2), next: from == 0 ? 2 : nil) }) { _ in }
        #expect(FigureFiles.at(sha).flatMap { try? Data(contentsOf: $0) } == bytes)
        #expect(FigureFiles.at("../" + sha) == nil)
    }

    @Test func anAnswerThatIsNoCharacterIsRefused() throws {
        let sha = String(repeating: "a", count: 64)
        func read(_ file: String, page: String = #"{"sha256":"\#(String(repeating: "b", count: 64))","size":10}"#, main: String = "a.json") throws -> BotFigure? {
            try HostRequest<BotFigure?>.figure(of: "alpha").answer(#"{"figure":{"name":"Fox","page":\#(page),"files":[\#(file)],"main":"\#(main)","about":{"format":"x"}}}"#, visible: { $0 })
        }
        let good = #"{"path":"a.json","sha256":"\#(sha)","size":3,"media":"application/json"}"#
        #expect(try read(good)?.files.count == 1)
        #expect(try HostRequest<BotFigure?>.figure(of: "alpha").answer("{}", visible: { $0 }) == nil)
        for bad in [good.replacingOccurrences(of: "application/json", with: "text/html"), good.replacingOccurrences(of: sha, with: "../../a"), good.replacingOccurrences(of: ":3,", with: ":999999999999,")] {
            #expect(throws: (any Error).self) { try read(bad) }
        }
        #expect(throws: (any Error).self) { try read(good, main: "b.json") }
        #expect(throws: (any Error).self) { try read(good, page: #"{"sha256":"x","size":10}"#) }
    }

    @Test func herWebViewReachesHerFilesAndNothingElse() throws {
        let f = BotFigure(name: "Fox", page: .init(path: "page.js", sha256: String(repeating: "b", count: 64), size: 1, media: "text/javascript"),
                          files: [.init(path: "a b/c.json", sha256: String(repeating: "a", count: 64), size: 1, media: "application/json")], main: "a b/c.json", about: "{}")
        let s = FigureServer(f)
        #expect(s.address(of: "a b/c.json") == "/c/a%20b/c.json")
        #expect(s.answer("/c/../c.json") == nil && s.answer("/c/other.json") == nil && s.answer("/etc/hosts") == nil)
        #expect(s.policy.hasPrefix("default-src 'none'; script-src 'nonce-") && !s.policy.contains("https") && !s.policy.contains("'unsafe-inline' 'nonce") && !s.policy.contains("'unsafe-eval'"))
        #expect(!s.policy.replacing("style-src 'unsafe-inline'", with: "").contains("unsafe-inline"))
        let rules = try #require(JSONSerialization.jsonObject(with: Data(FigureServer.blockList.utf8)) as? [[String: [String: Any]]])
        #expect(rules.first?["action"]?["type"] as? String == "block")
        let open = rules.dropFirst().compactMap { $0["trigger"]?["url-filter"] as? String }
        func loads(_ url: String) -> Bool { open.contains { url.range(of: $0, options: .regularExpression) != nil } }
        #expect(loads("moss-figure://x/c/a.json") && !["https://example.com/", "http://127.0.0.1/", "file:///etc/hosts", "moss-page://x/"].contains(where: loads))
    }

    @Test func aSmallPlaceShowsHerPictureInACircle() {
        #expect(BotPortraits.picture(SampleCharacter.portrait) != nil)
        for none in [nil, "https://example.com/a.png", "data:text/html;base64,PGI+", "data:image/png;base64,AAAA", "data:image/png;base64," + String(repeating: "A", count: 70_000)] { #expect(BotPortraits.picture(none) == nil) }
        func drawn(_ bot: Bot) -> UIImage? { let r = ImageRenderer(content: BotPicture(bot: bot, size: 40)); r.scale = 2; return r.uiImage }
        let her = drawn(alpha(SampleCharacter.portrait))
        #expect(her?.size == CGSize(width: 40, height: 40))
    }

    @Test func herMouthFollowsWhatThePhonePlays() {
        let loud = (0..<2400).map { i in Int16(12_000 * sin(Double(i) / 5)).littleEndian }, pcm = loud.withUnsafeBytes { Data($0) }
        let now = Date(timeIntervalSince1970: 1_000), levels = VoiceLevels.measure(pcm, rate: 24_000, ahead: 0.5, now: now)
        #expect(levels.count == 4 && levels[0].t == 1_000_500 && levels[1].t > levels[0].t)
        #expect(levels.allSatisfy { $0.rms > 0.2 && $0.rms < 0.3 && $0.centroid > 500 && $0.centroid < 1_000 })
        #expect(VoiceLevels.measure(Data(count: 2048), rate: 24_000, ahead: 0).allSatisfy { $0.rms == 0 })
        #expect(VoiceLevels.measure(Data(), rate: 24_000, ahead: 0).isEmpty)
    }
}
