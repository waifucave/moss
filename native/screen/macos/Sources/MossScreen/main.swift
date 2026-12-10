import AppKit

// moss-screen: the macOS remote-control helper. It speaks the framed wire of native/screen/README.md
// on stdin and stdout and nothing else.
_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)
let helper = Helper()
helper.startReading()
dispatchMain()
