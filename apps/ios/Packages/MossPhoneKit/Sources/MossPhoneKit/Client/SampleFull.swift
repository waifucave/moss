#if DEBUG
import AVFoundation
import UIKit

/// Something in every tab, for looking at the whole app (`-scenario everything`).
extension SampleData {
    static func libraryKind(_ file: ChatReplyFile) -> String {
        if file.picture { return "picture" }
        return switch (file.name as NSString).pathExtension.lowercased() {
        case "pdf", "md", "txt", "docx": "document"
        case "csv", "xlsx": "sheet"
        case "pptx", "key": "slides"
        default: "file"
        }
    }
    static func routines(for bot: String) -> [PhoneRoutine] {
        func r(_ id: String, _ name: String, _ when: String, _ state: String = "active", _ thread: RoutineThread = .fork) -> PhoneRoutine {
            PhoneRoutine(id: "\(bot)-\(id)", bot: bot, name: name, state: state, triggers: [.init(summary: when)], once: when.hasPrefix("at ") ? true : nil, thread: thread)
        }
        switch bot {
        case "luna": return [r("receipts", "Sort the week's receipts", "0 18 * * 5"), r("bank", "Check the bank statement", "0 8 * * 1"), r("scans", "Name new scans", "0 20 * * *", "paused")]
        case "juniper": return [PhoneRoutine(id: "juniper-prices", bot: bot, name: "Watch train prices", state: "active", triggers: [.init(summary: "0 7 * * *")], thread: .fork, zone: "America/New_York"), r("weather", "Weather for the weekend", "0 17 * * 4"),
                                PhoneRoutine(id: "juniper-ferry", bot: bot, name: "Look up the ferry timetable for the weekend trips", state: "active", triggers: [.init(summary: "every 12h")], lately: .init(runs: 9, brought: 2), thread: .new),
                                r("passport", "Pick up the passport", "at \(Date(timeIntervalSinceNow: 90_000).formatted(.iso8601))", "active", .main)]
        case "tansy": return [r("dinner", "Plan next week's dinners", "0 10 * * 6"),
                              PhoneRoutine(id: "tansy-anna", bot: bot, name: "Tell me when Anna writes", state: "active", triggers: [.init(summary: slackWords(annaWrites.fields), type: "slack")], thread: .main),
                              // Its plugin is off, or its environment's MOSS older: what starts it is only said.
                              PhoneRoutine(id: "tansy-tickets", bot: bot, name: "Tickets for the harbour concert", state: "active", triggers: [.init(summary: "When example.com/tickets changes, looked at every 15 minutes", type: "page")], thread: .new)]
        case "ember": return [r("calendar", "Tomorrow's calendar", "0 21 * * *"), r("birthdays", "Remind me of birthdays", "0 9 * * 1"),
                              PhoneRoutine(id: "ember-cake", bot: bot, name: "Remind them of the cake", state: "paused", triggers: [.init(summary: "at \(Date(timeIntervalSinceNow: -90_000).formatted(.iso8601))")],
                                           pausedWhy: "It didn't run: its environment was asleep. Its bot is told as soon as it can work.", once: true, thread: .main)]
        case "pip": return [r("invites", "Answer new invitations", "0 12 * * 1-5"),
                            PhoneRoutine(id: "pip-orders", bot: bot, name: "A new order came", state: "active", triggers: [.init(summary: "a webhook URL with its key", type: "webhook")], thread: .new),
                            PhoneRoutine(id: "pip-door", bot: bot, name: "Somebody rang", state: "active", triggers: [.init(summary: "a webhook URL with its key", type: "webhook")], thread: .new)]
        case "wren": return [r("links", "Look for broken links", "0 6 * * 1"), r("numbers", "Weekly numbers", "0 9 * * 1")]
        default: return [r("tidy", "Tidy the downloads folder", "0 19 * * 5")]
        }
    }
    /// Made up: where a service would call to start Pip's; the second has none yet.
    static let addresses = ["pip-orders": "https://hooks.example.com/t0sample/pip-orders", "pip-door": ""]
    /// What starts Tansy's "Tell me when Anna writes": Slack's trigger, as its plugin describes it.
    static let annaWrites = RoutineTrigger(type: "slack", title: "When a Slack message comes", fields: ["in": "U0ANNA00001"], names: ["in": "Anna Example"],
        note: "MOSS looks by itself. With one more key Slack tells it at once, and anywhere: Settings, Plugins, Slack says how. It can be added at any time.", form: [
        .init(key: "in", title: "Channel or person", required: true, example: "https://example.slack.com/archives/C0123456789", max: 200),
        .init(key: "from", title: "From", required: nil, example: nil, max: 200), .init(key: "words", title: "With the words", required: nil, example: nil, max: 200),
        .init(key: "every", title: "Looks every", required: nil, example: "30m", max: 20)])
    /// What the bundled plugins' triggers ask for (their manifests), and what has to be connected first here.
    static let starts = [
        RoutineStart(type: "slack", title: "When a Slack message comes", form: [
            .init(key: "in", title: "Channel or person", required: nil, example: "https://example.slack.com/archives/C0123456789", max: 200),
            .init(key: "from", title: "From", required: nil, example: nil, max: 200), .init(key: "words", title: "With the words", required: nil, example: nil, max: 200),
            .init(key: "every", title: "Looks every", required: nil, example: "10m", max: 20)]),
        RoutineStart(type: "page", title: "When a web page changes", form: [
            .init(key: "url", title: "Page", required: true, example: "https://example.com/tickets", max: 2000), .init(key: "part", title: "The part that matters", required: nil, example: nil, max: 200),
            .init(key: "every", title: "Looks every", required: nil, example: "15m", max: 20), .init(key: "browser", title: "Use the bot’s sign-in", required: nil, example: "bot", max: 3, only: "bot")]),
        RoutineStart(type: "gmail", title: "When a mail comes in Gmail", form: [
            .init(key: "from", title: "From", required: nil, example: "anna@example.com", max: 200), .init(key: "subject", title: "Words in the subject", required: nil, example: nil, max: 200),
            .init(key: "label", title: "Label", required: nil, example: nil, max: 200), .init(key: "every", title: "Looks every", required: nil, example: "15m", max: 20)],
                     connect: .init(plugin: "moss/google", name: "Google")),
        RoutineStart(type: "calendar", title: "Before an appointment in Calendar", form: [
            .init(key: "before", title: "How long before", required: nil, example: "10m", max: 20), .init(key: "words", title: "Words in it", required: nil, example: nil, max: 200),
            .init(key: "calendar", title: "Calendar", required: nil, example: nil, max: 200)],
                     connect: .init(plugin: "moss/mac-calendar", name: "Apple Calendar", card: true)),
    ]
    /// How a routine's line says what starts it, as each plugin does.
    static func startWords(_ type: String, _ f: [String: String]) -> String {
        switch type {
        case "slack": slackWords(f)
        case "page": "When \(URL(string: f["url"] ?? "")?.host() ?? "a page") changes, looked at every 15 minutes\(f["browser"] == "bot" ? " with the bot’s sign-in" : "")"
        case "gmail": "When a mail comes\(f["from"].map { " from \($0)" } ?? "") in Gmail"
        case "calendar": "\(f["before"] ?? "10m") before an appointment"
        default: "a webhook URL with its key"
        }
    }
    /// Whom this Slack knows, by name.
    static let slackPeople = ["Anna Example": "U0ANNA00001", "Anna Sample": "U0ANNA00009", "Ben Sample": "U0BEN000002"]
    static func slackWords(_ f: [String: String]) -> String {
        "When \(slackPeople.first { $0.value == f["in"] }?.key ?? "somebody") writes to you in Slack\(f["words"].map { " (\u{201C}\($0)\u{201D})" } ?? ""), looked at every \(f["every"] == "30m" ? 30 : 15) minutes"
    }
    static func memory(for bot: String) -> [(name: String, text: String, at: Int64)] {
        let more: [(name: String, text: String, at: Int64)] = switch bot {
        case "alpha": [(name: "Release checklist", text: "Run the checks first. Write the notes before the build. Never on a Friday evening.", at: ago(7_200))]
        case "luna": [(name: "Receipts", text: "One table a month, a total for each week. Hotels count as travel. Keep the paper ones as scans.", at: ago(90_000))]
        case "juniper": [(name: "Trips", text: "The coast in January, by train, window seats. A cabin rather than a hotel.", at: ago(180_000))]
        default: []
        }
        return [(name: "About you", text: "Prefers short answers. Up at seven, no messages after ten in the evening.", at: ago(3_600)),
                (name: "People", text: "Jo likes window seats. Kim is vegetarian. The book club meets every other Thursday.", at: ago(260_000))] + more
    }
    /// Four seconds over a drawn picture, made when they are asked for.
    static func film() async throws -> Data {
        guard let image = Data(base64Encoded: picture(0.52)).flatMap(UIImage.init(data:)) else { return Data() }
        let to = FileManager.default.temporaryDirectory.appendingPathComponent("sample-\(UUID().uuidString).mp4"), size = image.size
        defer { try? FileManager.default.removeItem(at: to) }
        let wide = Int(size.width) / 2 * 2, high = Int(size.height) / 2 * 2, writer = try AVAssetWriter(outputURL: to, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: wide, AVVideoHeightKey: high])
        let frames = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: wide, kCVPixelBufferHeightKey as String: high])
        writer.add(input); writer.startWriting(); writer.startSession(atSourceTime: .zero)
        for i in 0..<96 {
            while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(5)) }
            var made: CVPixelBuffer?
            guard let pool = frames.pixelBufferPool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &made) == kCVReturnSuccess, let buffer = made, let picture = image.cgImage else { continue }
            CVPixelBufferLockBaseAddress(buffer, [])
            let by = 1 + 0.35 * CGFloat(i) / 96, area = CGRect(x: -CGFloat(wide) * (by - 1) / 2, y: -CGFloat(high) * (by - 1) / 2, width: CGFloat(wide) * by, height: CGFloat(high) * by)
            CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: wide, height: high, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
                      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)?.draw(picture, in: area)
            CVPixelBufferUnlockBaseAddress(buffer, [])
            frames.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(i), timescale: 24))
        }
        input.markAsFinished()
        await writer.finishWriting()
        return try Data(contentsOf: to)
    }
    /// More files, so that every bot sent some.
    static func more(for bot: String) -> [ChatMessage] {
        func doc(_ n: Int, _ name: String, _ size: Int64) -> ChatReplyFile { ChatReplyFile(n: n, name: name, picture: false, state: "ok", size: size) }
        let day: Int64 = 86_400
        func shot(_ n: Int, _ name: String, _ hue: CGFloat, night: Bool = false) -> ChatReplyFile { ChatReplyFile(n: n, name: name, picture: true, state: "ok", size: 280_000 + Int64(n) * 40_000, preview: picture(hue, night: night)) }
        func said(_ n: Int, _ text: String, _ days: Int64, _ files: [ChatReplyFile]) -> ChatMessage { ChatMessage(id: "s_\(bot)#\(n)", role: .bot, text: text, at: ago(days * day + Int64(n)), files: files) }
        switch bot {
        case "pip": return [said(41, "The guest list, with who can come.", 4, [doc(0, "Guest list.xlsx", 24_000)]),
                            said(42, "Two invitations to choose from.", 7, [shot(0, "Garden invitation.png", 0.22), shot(1, "Evening invitation.png", 0.7, night: true)])]
        case "juniper": return [said(41, "The ferry, and the walk from the harbour.", 6, [shot(0, "Ferry.jpg", 0.48), doc(1, "Coast walk.gpx", 71_000), doc(2, "Ferry times.pdf", 120_000)]),
                                ChatMessage(id: "s_juniper#5", role: .bot, text: "The cabin's owner sent this one this morning.", at: ago(16_000), files: [ChatReplyFile(n: 0, name: "View from the porch.jpg", picture: true, state: "ok", size: 620_000, preview: picture(0.56))]),
                                ChatMessage(id: "s_juniper#6", role: .user, text: "Is this the walk you meant? https://www.youtube.com/watch?v=aqz-KE-bpKQ", at: ago(900)),
                                ChatMessage(id: "s_juniper#7", role: .bot, text: "Yes, that one: https://youtu.be/aqz-KE-bpKQ\n\nThe map I made for it is in https://github.com/example/coast-walks and the question about the ferry is https://github.com/example/coast-walks/issues/42\n\nI fixed the ferry times in https://github.com/example/coast-walks/commit/4f1c9a27be03d5586ac1f0e97d2b84c6a5e3107d\n\nThe ferry's own page is https://example.org/ferry\n\nDelays are on https://x.com/example_rail and people share tips in https://www.reddit.com/r/example/\n\nI read https://en.wikipedia.org/wiki/Narrow-gauge_railway for the history, made https://open.spotify.com/playlist/example for the way and found https://mp.weixin.qq.com/s/example too", at: ago(840))]
        case "tansy": return [said(41, "Dinners for the week, and what to buy for them.", 8, [doc(0, "Week of dinners.md", 2_400), doc(1, "Shopping list.txt", 900)]),
                              said(42, "The market on Saturday, as a short film.", 14, [shot(0, "Market.jpg", 0.02), doc(1, "Market walk.mp4", 18_600_000)]),
                              ChatMessage(id: "s_tansy#8", role: .bot, text: "The harbour this morning, as a short film.", at: ago(600), files: [ChatReplyFile(n: 0, name: "Harbour.mp4", picture: false, state: "ok", size: 2_100_000, preview: picture(0.52))]),
                              ChatMessage(id: "s_tansy#3", role: .bot, text: "The first page of the album.", at: ago(30_000), files: [ChatReplyFile(n: 0, name: "Album page.png", picture: true, state: "ok", size: 540_000, preview: picture(0.96))])]
        case "wren": return [said(41, "Everything from the old site, in case we need it.", 13, [doc(0, "Old site.zip", 42_000_000)]),
                             said(42, "The colours of the new one.", 17, [doc(0, "Theme colours.json", 1_800)]),
                             ChatMessage(id: "s_wren#1", role: .bot, text: "The numbers for December.", at: ago(3 * day - 900), files: [doc(0, "Weekly numbers.xlsx", 88_000)]),
                             ChatMessage(id: "s_wren#2", role: .bot, text: "The broken links, with what I put in their place.", at: ago(day + 4_000), files: [doc(0, "Broken links.md", 6_200)])]
        case "ember": return [said(41, "The birthdays of this year, for your calendar.", 10, [doc(0, "Birthdays.ics", 5_200)]),
                              said(42, "Your talk from Tuesday, written down.", 12, [doc(0, "Tuesday talk.m4a", 9_400_000), doc(1, "Tuesday talk.docx", 38_000)]),
                              ChatMessage(id: "s_ember#1", role: .bot, text: "The dentist's form, filled in as far as I could.", at: ago(4 * day), files: [doc(0, "Dentist form.pdf", 190_000)])]
        case "fig": return [said(41, "How the shelves go together, in slides.", 11, [doc(0, "Shelf steps.key", 6_300_000)]),
                            said(42, "A shelf bracket for the printer.", 11, [doc(0, "Bracket.stl", 210_000)]),
                            ChatMessage(id: "s_fig#1", role: .bot, text: "The floor plan with the new shelves.", at: ago(8 * day), files: [ChatReplyFile(n: 0, name: "Shelf plan.png", picture: true, state: "ok", size: 410_000, preview: picture(0.14))]),
                            ChatMessage(id: "s_fig#2", role: .bot, text: "And the parts to buy.", at: ago(8 * day - 60), files: [doc(0, "Parts to buy.csv", 3_100)])]
        default: return []
        }
    }
}
#endif
