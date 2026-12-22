import AppKit
import ScreenCore
import ScreenGuide

// moss-screen: the macOS remote-control helper. It speaks the framed wire of native/screen/README.md
// on stdin and stdout and nothing else. Three arguments start it as something else, each a process of its own:
//   --grants   prints what macOS gives it now, and ends; never a prompt
//   --guide    the small window that takes the person through macOS's two permissions (their own press on Allow…)
//   --picture  takes one picture and keeps nothing (the guide's last step)
switch CommandLine.arguments.dropFirst().first {
case "--grants": GuideAnswers.grants()
case "--picture": GuideAnswers.picture()
case "--guide": GuideRun.main()
default: break
}
_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)
let helper = Helper()
helper.startReading()
// The engine ends the helper with SIGTERM after a broken wire: what a viewer held down is let go before it exits.
// The handler runs off the main queue and hops to it to let go and exit; if the main queue is stuck, the backstop exits the process.
let shutdownSignals = ShutdownSignals.install { _ in DispatchQueue.main.async { helper.terminate() } }
withExtendedLifetime(shutdownSignals) { dispatchMain() }
