#if DEBUG
import Foundation

extension SampleData {
    /// The environments' settings, this one's with the local model's rows when a picture asks for them.
    static func withLocalModel(_ all: [SettingsComputerList]) -> [SettingsComputerList] {
        all.map { one in
            var list = one
            if list.isSelf { list.entries += localModelEntries(asOf: ago(30)) }
            return list
        }
    }

    /// For pictures (Debug, `-localModel <state>`): Settings' Models, with the local model's download as the engine's list says it
    /// (core/src/settings-list/entries.ts). Nothing without the argument.
    static func localModelEntries(asOf: Int64, state: String? = UserDefaults.standard.string(forKey: "localModel")) -> [SettingsEntry] {
        guard let state else { return [] }
        let now: (value: String, title: String)
        let can: [(value: String, title: String)]
        switch state {
        case "waiting": (now, can) = (("waiting", "Starts by itself in a few minutes"), [("on", "Download now"), ("paused", "Pause"), ("removed", "Remove")])
        case "paused": (now, can) = (("paused", "Paused, 42% of 1.2 GB"), [("on", "Go on"), ("removed", "Remove")])
        case "no-room": (now, can) = (("stopped", "It needs 3 GB of free space, and there is 1.2 GB."), [("on", "Try again"), ("removed", "Remove")])
        case "proxy": (now, can) = (("waiting", "MOSS's downloads don't go through your proxy, and GitHub can't be reached without it."), [("on", "Download now"), ("paused", "Pause"), ("removed", "Remove")])
        case "folder": (now, can) = (("stopped", "It can't be saved in /Users/sam/.moss/run/local-model/lfm3. See whether that disk works and MOSS may write there."), [("on", "Try again"), ("removed", "Remove")])
        case "tight": (now, can) = (("here", "On this environment, 1.2 GB"), [("again", "No room for both: remove it and download again"), ("removed", "Remove")])
        default: (now, can) = (("coming", "Downloading, 42% of 1.2 GB"), [("paused", "Pause"), ("removed", "Remove")])
        }
        return [
            SettingsEntry(
                id: "model.local", section: "models", title: "Local model",
                help: "LFM3-VL 2B runs on this environment. It answers when no provider is set up, and with no internet as you choose below.",
                apps: ["moss", "moss-code"], kind: "toggle", value: .bool(true), belongs: .computer, change: .yes, asOf: asOf),
            SettingsEntry(
                id: "model.localFiles", section: "models", title: "Local model download",
                help: "MOSS downloads the local model once, by itself, from its own releases on GitHub, and both apps use the one copy. Its first download needs 3 GB of free space.",
                apps: ["moss", "moss-code"], kind: "choice",
                choices: ([now] + can).map { SettingChoice(value: .text($0.value), title: $0.title, confirm: state == "tight" && $0.value == "again") },
                value: .text(now.value), belongs: .computer, change: .yes, asOf: asOf, downloadBytes: 1_252_647_520),
        ]
    }
}
#endif
