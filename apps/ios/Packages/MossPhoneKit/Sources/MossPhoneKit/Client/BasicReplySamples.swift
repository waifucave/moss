#if DEBUG
import UIKit

enum BasicReplySamples {
    static func messages(_ page: String) -> [ChatMessage]? {
        let prompt: String, data: String
        var files: [ChatReplyFile] = []
        switch page {
        case "basic-choices":
            prompt = "When could we meet tomorrow?"
            data = #"{"type":"choices","items":["Before lunch","After 3 pm","Friday instead"]}"#
        case "basic-links":
            prompt = "Where can I read about the train and metro?"
            data = #"{"type":"links","items":[{"title":"National rail","caption":"Routes and tickets","url":"https://www.cp.pt/"},{"title":"Lisbon Metro","caption":"Lines and service updates","url":"https://www.metrolisboa.pt/"}]}"#
        case "basic-session":
            prompt = "Open the session for the settings changes."
            data = #"{"type":"session","id":"c2","title":"Move the settings page"}"#
        case "basic-photos":
            prompt = "Show me the icon options."
            data = #"{"type":"photos","items":[{"file":1,"title":"Ball","caption":"The original expression"},{"file":2,"title":"Wink","caption":"One eye closed"}]}"#
            files = [1,2].map { i in
                ChatReplyFile(n: i, name: "Icon \(i)", picture: true, state: "ok",
                              preview: UIImage(named: "AppIconPreview\(i)")?.pngData()?.base64EncodedString())
            }
        case "basic-map":
            prompt = "Show me a few stops for a walk in Lisbon."
            data = #"{"type":"map","items":[{"title":"Rossio","caption":"Start at the fountain","lat":38.7139,"lon":-9.1394},{"title":"Santa Catarina","caption":"Stop at the viewpoint","lat":38.7093,"lon":-9.1474},{"title":"Praça do Comércio","caption":"Finish by the river","lat":38.7075,"lon":-9.1365}]}"#
        default: return nil
        }
        return [ChatMessage(id: "basic-request", role: .user, text: prompt, at: SampleData.ago(100)),
                ChatMessage(id: "basic-reply", role: .bot, text: "```moss-bot\n\(data)\n```", at: SampleData.ago(80), files: files)]
    }
}
#endif
