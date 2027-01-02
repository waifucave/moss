import AppKit

// A small window on the runner's screen is captured, encoded, decoded and read back in this
// process; every row prints as `[screen] <runner> <row>=<value>`.
let app = NSApplication.shared
// One of the run's own small apps (Fixtures.swift).
let words = Array(CommandLine.arguments.dropFirst())
if let first = words.first, ["window", "tone", "web-tone"].contains(first) {
    app.setActivationPolicy(Bundle.main.object(forInfoDictionaryKey: "LSUIElement") as? Bool == true || first == "window" ? .accessory : .regular)
    if first == "window" { Fixture.window(says: words.contains("says")); print("up"); fflush(stdout) }
    if first == "tone" { Fixture.tone(Array(words.dropFirst())) }
    if first == "web-tone" { Fixture.webTone(Array(words.dropFirst())) }
    app.run()
}
app.setActivationPolicy(.accessory)
Thread.detachNewThread {
    Harness.run(mode: CommandLine.arguments.dropFirst().first ?? "all")
    exit(0)
}
app.run()
