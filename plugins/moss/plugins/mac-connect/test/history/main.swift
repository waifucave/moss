// The message history over a made-up store: `history <chat.db> <call> <args as JSON>`.
import Foundation
let a = CommandLine.arguments
let args = (try? JSONSerialization.jsonObject(with: Data(a[3].utf8))) as? Args ?? [:]
var out: [String: Any]
do { out = try History(file: a[1]).answer(a[2], args) } catch let r as Refused { out = ["error": r.words, "why": r.why] }
print(String(data: try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys, .withoutEscapingSlashes]), encoding: .utf8)!)
