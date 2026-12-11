import AppKit
import ScreenCore

// moss-screen: the macOS remote-control helper. It speaks the framed wire of native/screen/README.md
// on stdin and stdout and nothing else.
_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)
let helper = Helper()
helper.startReading()
// The engine ends the helper with SIGTERM after a broken wire: what a viewer held down is let go before it exits.
let shutdownSignals = ShutdownSignals.install { _ in helper.terminate() }
withExtendedLifetime(shutdownSignals) { dispatchMain() }
