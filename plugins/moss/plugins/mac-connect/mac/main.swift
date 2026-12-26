// MOSS Connect: the one program that reaches the person's own apps on this Mac (Calendar, Reminders, Contacts, Notes, Mail, Messages, Music) for MOSS's
// parts of those names. macOS asks for each of them by this app's name and keeps the answer with its signature. It has no window and no Dock
// icon, runs only while a part uses it (spec §5.2, the helper's start contract), and does nothing but the calls named in `calls`: it takes no path,
// no command and no script from outside.
//
//   MOSS Connect --socket <path> --data <folder>     listens there; one JSON line in, one JSON line out, for each connection
//   MOSS Connect --history                           its own short second process, which reads the message history (Full Disk Access is judged at a
//                                                    program's start, so a fresh one knows of a switch turned on a moment ago)
//
// `{"op":"status","service":"calendar"}`   what macOS allows now. It never asks.
// `{"op":"ask","service":"calendar"}`      has macOS ask, or opens its settings page. Sent only for the person's press on Connect.
// `{"op":"call","call":"calendar.events","args":{…}}`   a call; without the permission it says so and does nothing.
import AppKit
import Foundation

if CommandLine.arguments.dropFirst().first == "--history" { history(); exit(0) }

func option(_ name: String) -> String? {
    let a = CommandLine.arguments
    guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
    return a[i + 1]
}
guard let socketPath = option("--socket") else {
    FileHandle.standardError.write(Data("MOSS Connect is started by MOSS.\n".utf8))
    exit(64)
}

signal(SIGPIPE, SIG_IGN)
let ending = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
signal(SIGTERM, SIG_IGN)
ending.setEventHandler { unlink(socketPath); exit(0) }
ending.resume()

let listener = Listener(path: socketPath)
do { try listener.start() } catch {
    FileHandle.standardError.write(Data("MOSS Connect: \(error)\n".utf8))
    exit(1)
}
let pidFile = URL(fileURLWithPath: socketPath).deletingLastPathComponent().appendingPathComponent("helper.pid")
try? Data("\(getpid())\n".utf8).write(to: pidFile)

NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.run()
