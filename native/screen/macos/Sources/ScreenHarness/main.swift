import AppKit

// A small window on the runner's screen is captured, encoded, decoded and read back in this
// process; every row prints as `[screen] <runner> <row>=<value>`.
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
Thread.detachNewThread {
    Harness.run(mode: CommandLine.arguments.dropFirst().first ?? "all")
    exit(0)
}
app.run()
