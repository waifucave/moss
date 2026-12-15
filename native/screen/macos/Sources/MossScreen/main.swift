import AppKit
import ScreenCore

// moss-screen: the macOS remote-control helper. It speaks the framed wire of native/screen/README.md
// on stdin and stdout and nothing else.
_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)
let helper = Helper()
helper.startReading()
// The engine ends the helper with SIGTERM after a broken wire: what a viewer held down is let go before it exits.
// The handler runs off the main queue and hops to it to let go and exit; if the main queue is stuck, the backstop exits the process.
let shutdownSignals = ShutdownSignals.install { _ in DispatchQueue.main.async { helper.terminate() } }
withExtendedLifetime(shutdownSignals) { dispatchMain() }
