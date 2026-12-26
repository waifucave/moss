import AVFoundation
import UIKit

/// One file of what a bot remembers.
public struct BotMemoryFile: Identifiable, Hashable, Sendable {
    public var name: String, text: String, at: Int64
    public var id: String { name }
    public init(name: String, text: String, at: Int64) { self.name = name; self.text = text; self.at = at }
}
/// What a bot is looking at now: the picture of its page (base64), the page's title and address.
public struct BotScreenNow: Hashable, Sendable {
    public var picture: String, title: String, address: String
    public init(picture: String, title: String, address: String) { self.picture = picture; self.title = title; self.address = address }
}

/// Something in every tab, for looking at the whole app (`-scenario everything`).
extension SampleData {
    static func routines(for bot: String) -> [PhoneRoutine] {
        func r(_ id: String, _ name: String, _ when: String, _ state: String = "active") -> PhoneRoutine {
            PhoneRoutine(id: "\(bot)-\(id)", bot: bot, name: name, state: state, triggers: [.init(summary: when)])
        }
        switch bot {
        case "luna": return [r("receipts", "Sort the week's receipts", "0 18 * * 5"), r("bank", "Check the bank statement", "0 8 * * 1"), r("scans", "Name new scans", "0 20 * * *", "paused")]
        case "juniper": return [r("prices", "Watch train prices", "0 7 * * *"), r("weather", "Weather for the weekend", "0 17 * * 4")]
        case "tansy": return [r("dinner", "Plan next week's dinners", "0 10 * * 6")]
        case "ember": return [r("calendar", "Tomorrow's calendar", "0 21 * * *"), r("birthdays", "Remind me of birthdays", "0 9 * * 1")]
        case "pip": return [r("invites", "Answer new invitations", "0 12 * * 1-5")]
        case "wren": return [r("links", "Look for broken links", "0 6 * * 1"), r("numbers", "Weekly numbers", "0 9 * * 1")]
        default: return [r("tidy", "Tidy the downloads folder", "0 19 * * 5")]
        }
    }
    static func memory(for bot: String) -> [BotMemoryFile] {
        let more: [BotMemoryFile] = switch bot {
        case "alpha": [.init(name: "Release checklist", text: "Run the checks first. Write the notes before the build. Never on a Friday evening.", at: ago(7_200))]
        case "luna": [.init(name: "Receipts", text: "One table a month, a total for each week. Hotels count as travel. Keep the paper ones as scans.", at: ago(90_000))]
        case "juniper": [.init(name: "Trips", text: "The coast in January, by train, window seats. A cabin rather than a hotel.", at: ago(180_000))]
        default: []
        }
        return [.init(name: "About you", text: "Prefers short answers. Up at seven, no messages after ten in the evening.", at: ago(3_600)),
                .init(name: "People", text: "Jo likes window seats. Kim is vegetarian. The book club meets every other Thursday.", at: ago(260_000))] + more
    }
    /// A drawn page with a timetable.
    static let screen: BotScreenNow = {
        let size = CGSize(width: 800, height: 540), format = UIGraphicsImageRendererFormat(); format.scale = 1
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.85) { c in
            UIColor.white.setFill(); c.fill(CGRect(origin: .zero, size: size))
            UIColor(red: 0.1, green: 0.42, blue: 0.5, alpha: 1).setFill(); c.fill(CGRect(x: 0, y: 0, width: 800, height: 92))
            func say(_ s: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ weight: UIFont.Weight, _ colour: UIColor) { (s as NSString).draw(at: CGPoint(x: x, y: y), withAttributes: [.font: UIFont.systemFont(ofSize: size, weight: weight), .foregroundColor: colour]) }
            say("Coast Railway", 40, 28, 30, .bold, .white); say("Friday 15 January, one way, 2 people", 40, 122, 24, .semibold, .black)
            for (i, row) in [("9:40", "11:32", "2 changes", "24.00"), ("10:10", "11:58", "direct", "31.50"), ("12:40", "14:31", "1 change", "22.00"), ("15:10", "16:57", "direct", "35.00")].enumerated() {
                let y = 176 + CGFloat(i) * 84
                (i == 1 ? UIColor(red: 0.88, green: 0.95, blue: 0.96, alpha: 1) : UIColor(white: 0.96, alpha: 1)).setFill(); UIBezierPath(roundedRect: CGRect(x: 40, y: y, width: 720, height: 70), cornerRadius: 12).fill()
                say(row.0, 64, y + 20, 25, .bold, .black); say(row.1, 170, y + 20, 25, .regular, .darkGray); say(row.2, 320, y + 22, 21, .regular, .darkGray); say(row.3, 660, y + 20, 25, .semibold, .black)
            }
        }
        return BotScreenNow(picture: data.base64EncodedString(), title: "Coast Railway: trains on Friday", address: "example.org/timetable")
    }()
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
        case "ember": return [ChatMessage(id: "s_ember#51", role: .user, text: "Open my wallpaper app and find the picture of the harbour.", at: ago(240)),
                              .turnError(id: "s_ember#52", text: "Anthropic refused this message. Try again, or choose another model.", at: ago(235)),
                              said(41, "The birthdays of this year, for your calendar.", 10, [doc(0, "Birthdays.ics", 5_200)]),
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
