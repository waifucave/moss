import UIKit

/// Pictures, files and links in the sample conversations, for looking at the search's tabs.
extension SampleData {
    /// A small drawn landscape, as the engine sends a picture's preview (base64 JPEG).
    private static func picture(_ hue: CGFloat, night: Bool = false, tall: Bool = false) -> String {
        let size = tall ? CGSize(width: 240, height: 320) : CGSize(width: 320, height: 240)
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.8) { c in
            let g = c.cgContext
            let sky = [UIColor(hue: hue, saturation: night ? 0.6 : 0.28, brightness: night ? 0.28 : 0.98, alpha: 1).cgColor,
                       UIColor(hue: hue + 0.06, saturation: 0.45, brightness: night ? 0.5 : 0.94, alpha: 1).cgColor]
            if let fill = CGGradient(colorsSpace: nil, colors: sky as CFArray, locations: [0, 1]) {
                g.drawLinearGradient(fill, start: .zero, end: CGPoint(x: 0, y: size.height), options: [])
            }
            UIColor(white: 1, alpha: 0.9).setFill()
            g.fillEllipse(in: CGRect(x: size.width * 0.64, y: size.height * 0.16, width: 44, height: 44))
            for (i, top) in [0.56, 0.7, 0.84].enumerated() {
                UIColor(hue: hue + 0.1, saturation: 0.55, brightness: (night ? 0.34 : 0.74) - CGFloat(i) * 0.12, alpha: 1).setFill()
                let hill = UIBezierPath()
                hill.move(to: CGPoint(x: 0, y: size.height))
                hill.addLine(to: CGPoint(x: 0, y: size.height * top))
                let up: CGFloat = i % 2 == 0 ? -50 : 50
                hill.addCurve(to: CGPoint(x: size.width, y: size.height * top), controlPoint1: CGPoint(x: size.width * 0.3, y: size.height * top + up),
                              controlPoint2: CGPoint(x: size.width * 0.7, y: size.height * top - up))
                hill.addLine(to: CGPoint(x: size.width, y: size.height))
                hill.fill()
            }
        }.base64EncodedString()
    }

    /// What each bot sent besides its usual sample conversation, oldest first.
    static func found(for bot: String) -> [ChatMessage] {
        func shot(_ n: Int, _ name: String, _ hue: CGFloat, night: Bool = false, tall: Bool = false) -> ChatReplyFile {
            ChatReplyFile(n: n, name: name, picture: true, state: "ok", size: 240_000 + Int64(n) * 31_000, preview: picture(hue, night: night, tall: tall))
        }
        func doc(_ name: String, _ size: Int64) -> ChatReplyFile { ChatReplyFile(n: 0, name: name, picture: false, state: "ok", size: size) }
        let day: Int64 = 86_400
        switch bot {
        case "luna": return [
            ChatMessage(id: "luna-f1", role: .user, text: "Can you put this month's receipts in one table?", at: ago(3 * day)),
            ChatMessage(id: "luna-f2", role: .bot, text: "Here it is, with a total for each week.", at: ago(3 * day - 60), files: [doc("Receipts December.xlsx", 48_200)]),
            ChatMessage(id: "luna-f3", role: .bot, text: "The hotel sent the invoice again: https://example.com/hotel/invoice-2041", at: ago(2 * day)),
            ChatMessage(id: "luna-f4", role: .bot, text: "I scanned the two paper ones.", at: ago(day), files: [doc("Paper receipts.pdf", 1_240_000)])]
        case "juniper": return [
            ChatMessage(id: "juniper-f1", role: .user, text: "Find us a place by the coast for the weekend.", at: ago(5 * day)),
            ChatMessage(id: "juniper-f2", role: .bot, text: "Three with a view of the water.", at: ago(5 * day - 90),
                        files: [shot(0, "Harbour house.jpg", 0.54), shot(1, "Dune cabin.jpg", 0.08), shot(2, "Lighthouse room.jpg", 0.62, night: true)]),
            ChatMessage(id: "juniper-f3", role: .bot, text: "The cabin can be booked at https://example.com/stays/dune-cabin and the train leaves at 9:12, see https://example.org/timetable/coast", at: ago(4 * day)),
            ChatMessage(id: "juniper-f4", role: .bot, text: "Your tickets for the coast.", at: ago(2 * day - 500), files: [doc("Train tickets.pdf", 310_000)])]
        case "tansy": return [
            ChatMessage(id: "tansy-f1", role: .user, text: "Try three covers for the trip album.", at: ago(6 * day)),
            ChatMessage(id: "tansy-f2", role: .bot, text: "The second one is my favourite.", at: ago(6 * day - 200),
                        files: [shot(0, "Cover one.png", 0.92), shot(1, "Cover two.png", 0.76, night: true, tall: true), shot(2, "Cover three.png", 0.3)])]
        default: return []
        }
    }
}
