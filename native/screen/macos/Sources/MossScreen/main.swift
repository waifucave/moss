import AppKit
import ScreenCore
import ScreenGuide

// moss-screen: the macOS remote-control helper. It speaks the framed wire of native/screen/README.md
// on stdin and stdout and nothing else. These arguments start it as something else, each a process of its own; all but the last, `--awake` and `--unlock` end by themselves:
//   --grants              prints what macOS gives it now; never a prompt
//   --ask screen|control  asks macOS for the one permission; only the guide (`moss-guide`) starts it, after the person's own press on Allow…
//   --copy text|png       puts what comes on its input on this Mac's clipboard
//   --awake               keeps the display on while a bot or an agent works on the screen, until its input ends (KeepAwake.swift)
//   --unlock              opens this Mac's lock screen with the person's password, on their yes each time, and locks it again after (UnlockPart.swift)
//   --picture             takes one picture and keeps nothing (the guide's last step)
//   --part <name> …       runs a part built into this app beside it (scripts/bundled-binaries.ts), with the arguments that follow: a helper that needs the
//                         same two permissions and so asks for none of its own. macOS opens it, and it talks over the socket it is told
switch CommandLine.arguments.dropFirst().first {
case "--grants": GuideAnswers.grants()
case "--picture": GuideAnswers.picture()
case "--awake": KeepAwake.run()
case "--unlock": UnlockPart.run()
case "--copy": Clipboard.copyInput(CommandLine.arguments.dropFirst(2).first)
case "--ask": GuideAnswers.ask(CommandLine.arguments.dropFirst(2).first)
case "--part": Part.run(CommandLine.arguments.dropFirst(2).first)
default: break
}
// Opened by macOS and not by the engine, which holds both ends of a pipe: "Quit & Reopen" in System Settings does it. There is nothing to do here, so
// the permission window, if one is open, comes to the front and goes on.
if !Opened.byTheEngine(stdin: 0) {
    GuideRun.goOn(id: Bundle.main.bundleIdentifier)
    exit(0)
}
_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)
let helper = Helper()
helper.startReading()
// The engine ends the helper with SIGTERM after a broken wire: what a viewer held down is let go before it exits.
// The handler runs off the main queue and hops to it to let go and exit; if the main queue is stuck, the backstop exits the process.
let shutdownSignals = ShutdownSignals.install { _ in DispatchQueue.main.async { helper.terminate() } }
// A run loop and not `dispatchMain()`: what macOS and MOSS's apps tell a program (an app came to the front, a window of MOSS's comes) arrives on it.
withExtendedLifetime(shutdownSignals) { while true { RunLoop.main.run(mode: .default, before: .distantFuture) } }
