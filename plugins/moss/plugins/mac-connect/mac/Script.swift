// Apple's own scripting of Mail, Notes, Messages and Music. The scripts are the ones in this app; what a call says goes in as a value, never as a word
// of a script.
import AppKit

final class Script {
    private let source: String
    private var ready: NSAppleScript?
    init(_ source: String) { self.source = source }

    func run(_ handler: String, _ values: [Any]) throws -> NSAppleEventDescriptor {
        try DispatchQueue.main.sync {
            let script = try ready ?? {
                guard let s = NSAppleScript(source: source) else { throw Refused("The script couldn't be read.") }
                var bad: NSDictionary?
                guard s.compileAndReturnError(&bad) else { throw Script.said(bad) }
                ready = s
                return s
            }()
            let list = NSAppleEventDescriptor.list()
            for (i, v) in values.enumerated() { list.insert(Script.value(v), at: i + 1) }
            let e = NSAppleEventDescriptor(eventClass: AEEventClass(0x61736372), eventID: AEEventID(0x70736272), targetDescriptor: .null(),
                                           returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
            e.setDescriptor(NSAppleEventDescriptor(string: handler.lowercased()), forKeyword: 0x736e616d)
            e.setDescriptor(list, forKeyword: keyDirectObject)
            var bad: NSDictionary?
            let out = script.executeAppleEvent(e, error: &bad)
            if let bad { throw Script.said(bad) }
            return out
        }
    }
    private static func value(_ v: Any) -> NSAppleEventDescriptor {
        switch v {
        case let b as Bool: return NSAppleEventDescriptor(boolean: b)
        case let i as Int: return NSAppleEventDescriptor(int32: Int32(clamping: i))
        case let l as [String]: let d = NSAppleEventDescriptor.list(); for (i, t) in l.enumerated() { d.insert(NSAppleEventDescriptor(string: t), at: i + 1) }; return d
        default: return NSAppleEventDescriptor(string: "\(v)")
        }
    }
    private static func said(_ bad: NSDictionary?) -> Refused {
        let n = bad?[NSAppleScript.errorNumber] as? Int
        if n == -1743 { return Refused("macOS doesn't let MOSS Connect use this app.", why: "not-allowed") }
        if n == -1712 { return Refused("The app took too long to answer.") }
        return Refused("The app answered: \(bad?[NSAppleScript.errorMessage] as? String ?? "it didn't work").")
    }
}

extension NSAppleEventDescriptor {
    var items: [NSAppleEventDescriptor] { numberOfItems == 0 ? [] : (1...numberOfItems).compactMap { atIndex($0) } }
    var word: String { stringValue ?? "" }
}
