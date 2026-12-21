import Foundation

/// Settings on the phone is a first page of tabs, as on the desktop: this phone's own tab at the top, then one tab per
/// section of the engine's settings list, in the list's order and under the desktop's names. Each setting sits under
/// exactly one tab: the section its entry names.
public enum SettingsPage: Hashable, Sendable {
    /// This phone's own things: the hosts (switch, add, remove), this phone's pairing, Screen, Unpair and About.
    case phone
    case shard
    /// One section of the engine's list, opened at its top or at one setting (`focus`, from a search).
    case tab(String, focus: String?)
}

/// One result of the search over every setting: the setting and the tab it is under.
public struct SettingsSearchHit: Identifiable, Hashable, Sendable {
    public var id: String { "\(tabID)|\(entryID ?? title)" }
    public var title: String
    public var tabID: String
    public var tabTitle: String
    /// The engine entry's id, or nil for one of this phone's own rows.
    public var entryID: String?
    public var page: SettingsPage { entryID == nil ? .phone : .tab(tabID, focus: entryID) }
}

extension SettingsModel {
    /// The phone tab's name.
    nonisolated public static let phoneTabTitle = "This phone"

    /// The rows of this phone's own tab that a search finds (they are not in the engine's list).
    nonisolated public static let phoneRows = ["Hosts", "Add a host", "Environment", "This phone", "Status", "Screen", "Unpair", "Version"]

    /// A tab's symbol: the desktop's own line icons (a plugin's own section and a bot's have one each).
    nonisolated public static func tabSymbol(for sectionId: String) -> MossIcon {
        switch sectionId {
        case "account": return .account
        case "keys": return .key
        case "devices": return .devices
        case "appearance": return .palette
        case "notifications": return .bell
        case "plugins": return .plugin
        case "plugin:moss/character": return .character
        case "plugin:moss/voice": return .microphone
        case "plugin:moss/usage": return .chart
        case "plugin:moss/delegation": return .link
        case "tools": return .tools
        case "levels": return .shield
        default:
            if sectionId.hasPrefix("bot:") { return .smile }
            if sectionId.hasPrefix("plugin:") { return .plugin }
            return .gear
        }
    }

    /// A setting's name inside its tab: a bot's entries carry the bot's name first ("Alpha: model"), which the tab already says.
    nonisolated public static func nameInTab(_ entry: SettingsEntry) -> String {
        guard entry.section.hasPrefix("bot:"), let colon = entry.title.range(of: ": ") else { return entry.title }
        let rest = String(entry.title[colon.upperBound...])
        return rest.prefix(1).uppercased() + rest.dropFirst()
    }

    /// The tab row's one quiet line: a tab of one setting shows its value; otherwise the names of what is in it.
    public func tabLine(_ section: SettingsSectionGroup) -> String {
        if section.entries.count == 1, let only = section.entries.first {
            return "\(Self.nameInTab(only)): \(valueText(only))"
        }
        return section.entries.map { Self.nameInTab($0) }.joined(separator: ", ")
    }

    /// The phone tab's line: the host in use.
    public var phoneLine: String { computer?.name ?? "Not paired" }

    /// A setting's current value as plain words (never a secret).
    public func valueText(_ entry: SettingsEntry) -> String {
        switch entry.knownKind {
        case .secret: return entry.set == true ? "Set" : "Not set"
        case .choice: return displayTitle(forChoice: entry)
        default: return entry.value?.displayText ?? "—"
        }
    }

    public var appSections: [SettingsSectionGroup] {
        sections.filter { !$0.id.hasPrefix("bot:") }.compactMap { section in
            var copy = section
            copy.entries.removeAll {
                if case .bot = $0.belongs { return true }
                // Shard has a dedicated editor. Never expose the design as plain text.
                return $0.id == ShardDesign.setting
            }
            return copy.entries.isEmpty ? nil : copy
        }
    }

    /// The engine keeps a bot's built-ins and its plugins in one section.
    /// Keep the original entry ids so changes still reach the right host and bot.
    public func botTabs(_ bot: String) -> [SettingsSectionGroup] {
        let prefix = "bot:" + bot + "."
        let entries = sections.first { $0.id == "bot:" + bot }?.entries.filter {
            $0.belongs == .bot(bot) && $0.id.hasPrefix(prefix)
        } ?? []
        var tabs = [SettingsSectionGroup(id: "look", title: "Look", entries: [])]
        for entry in entries {
            let key = String(entry.id.dropFirst(prefix.count))
            let tab: String
            if key.hasPrefix("plugin:") { tab = String(key.prefix { $0 != "." }) }
            else if ["name", "shape", "color", "eyes", "temper", "material", "face"].contains(key) { tab = "look" }
            else { tab = "conversation" }
            if let i = tabs.firstIndex(where: { $0.id == tab }) { tabs[i].entries.append(entry) }
            else {
                let title = tab == "conversation" ? "Conversation" : Self.sectionTitle(for: tab)
                tabs.insert(SettingsSectionGroup(id: tab, title: title, entries: [entry]), at: tab == "conversation" ? 1 : tabs.count)
            }
        }
        return tabs
    }

    /// Every app setting (and this phone's own rows) whose name, help or tab matches the words, in the tabs' order.
    public func search(_ query: String) -> [SettingsSearchHit] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return [] }
        var hits: [SettingsSearchHit] = []
        let phoneTabMatches = Self.phoneTabTitle.localizedStandardContains(q)
        for row in Self.phoneRows where phoneTabMatches || row.localizedStandardContains(q) {
            hits.append(SettingsSearchHit(title: row, tabID: "phone", tabTitle: Self.phoneTabTitle, entryID: nil))
        }
        for section in appSections {
            let tabMatches = section.title.localizedStandardContains(q)
            for entry in section.entries where tabMatches || entry.title.localizedStandardContains(q) || (entry.help?.localizedStandardContains(q) ?? false) {
                hits.append(SettingsSearchHit(title: Self.nameInTab(entry), tabID: section.id, tabTitle: section.title, entryID: entry.id))
            }
        }
        return hits
    }
}
