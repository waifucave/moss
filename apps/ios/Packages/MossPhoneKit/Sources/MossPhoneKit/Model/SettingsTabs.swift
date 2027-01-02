import Foundation

/// Settings on the phone is a first page of tabs, as on the desktop: this phone's own tab at the top, then one tab per
/// section of the engine's settings list, in the list's order and under the desktop's names. Each setting sits under
/// exactly one tab: the section its entry names.
public enum SettingsPage: Hashable, Sendable {
    /// This phone's own things: the hosts (switch, add, remove), this phone's pairing, Screen, Unpair and About.
    case phone
    /// What this build is.
    case about
    /// The software of others in the app, and one licence of it.
    case licences
    case licence(Licences.Part)
    case shard
    /// One section of the engine's list, opened at its top or at one setting (`focus`, from a search).
    case tab(String, focus: String?)
    /// The paired environment's own pages: one plugin, the model providers' plugins, one plugin's tools, one tool, a provider's key
    /// (nil: the list of providers with none), a saved secret (nil: a new one) and one device.
    case plugin(String, focus: String?)
    case modelPlugins
    case tools(server: String)
    case tool(server: String, name: String)
    case provider(String?)
    case secret(String?)
    case device(String)
    /// The Account tab's own pages: the guide's steps, the environment's settings file, and the plan and what was used.
    case setup, settingsFile, usage
    /// What other coding agents have set up on the environment.
    case otherAgents
    /// A choice's own page, opened at once (for pictures and from the guide).
    case choices(String)
}

/// One result of the search over every setting: the setting and the tab it is under.
public struct SettingsSearchHit: Identifiable, Hashable, Sendable {
    public var id: String { "\(tabID)|\(entryID ?? title)" }
    public var title: String
    public var tabID: String
    public var tabTitle: String
    /// The engine entry's id, or nil for one of this phone's own rows.
    public var entryID: String?
    /// Where it opens when that isn't its tab at the setting.
    var opens: SettingsPage?
    public var page: SettingsPage { opens ?? (entryID == nil ? .phone : .tab(tabID, focus: entryID)) }
}

extension SettingsModel {
    /// The phone tab's name.
    nonisolated public static let phoneTabTitle = "This phone"

    /// The rows of this phone's own tab that a search finds (they are not in the engine's list).
    nonisolated public static let phoneRows = ["Environments", "Add an environment", "Environment", "This phone", "Status", "Language", "Screen", "Unpair"]

    /// A tab's symbol: the desktop's own line icons (a plugin's own section and a bot's have one each).
    nonisolated public static func tabSymbol(for sectionId: String) -> MossIcon {
        switch sectionId {
        case "account": return .account
        case "keys": return .key
        case "models": return .chip
        case "privacy": return .documentLock
        case "telemetry": return .chart
        case "devices": return .devices
        case "appearance": return .palette
        case "notifications": return .bell
        case "plugins": return .plugin
        case "plugin:moss/character": return .character
        case "plugin:moss/voice": return .microphone
        case "plugin:moss/usage": return .chart
        case "plugin:moss/delegation": return .link
        case "tools": return .tools
        case "opensky": return .computerUse
        case "levels": return .shield
        default:
            if sectionId.hasPrefix("bot:") { return .smile }
            if sectionId.hasPrefix("plugin:") { return .plugin }
            return .gear
        }
    }

    /// A setting's name inside its tab: a bot's entries carry the bot's name first ("Alpha: model"), which the tab already says.
    nonisolated public static func nameInTab(_ entry: SettingsEntry) -> String {
        guard entry.section.hasPrefix("bot:"), let colon = entry.title.range(of: ": ") else { return fieldWords(entry.title) }
        let rest = String(entry.title[colon.upperBound...])
        return rest.prefix(1).uppercased() + rest.dropFirst()
    }

    /// A field a plugin names by its key (`accountId`) reads "Account id".
    nonisolated static func fieldWords(_ title: String) -> String {
        guard !title.contains(where: \.isWhitespace), title.first?.isLowercase == true, title.first?.isASCII == true else { return title }
        let words = title.replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression).lowercased()
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    /// Plugins with a page of settings of their own on the desktop too; every other plugin's fields are on its page under Plugins.
    nonisolated private static let ownPages: Set<String> = ["plugin:moss/voice", "plugin:moss/character"]
    nonisolated private static let hostOrder = ["account", "keys", "models", "devices", "appearance", "notifications", "plugins", "tools", "opensky", "privacy", "telemetry", "levels"]

    /// The first page's tabs. On the paired environment they are the desktop's, in its order, its own pages among them; on another one,
    /// or with an older MOSS, the settings list's.
    public var tabs: [SettingsSectionGroup] {
        let listed = appSections
        guard hostHere else {
            // Another environment's list, with who is signed in there and its settings file.
            guard offersAccount, !listed.contains(where: { $0.id == "account" }) else { return listed }
            return [SettingsSectionGroup(id: "account", title: Self.sectionTitle(for: "account"), entries: [])] + listed
        }
        let own = Self.hostOrder.compactMap { id -> SettingsSectionGroup? in
            if id == "plugins" { return SettingsSectionGroup(id: id, title: Self.sectionTitle(for: id), entries: listed.filter { $0.id.hasPrefix("plugin:") && !Self.ownPages.contains($0.id) }.flatMap(\.entries)) }
            if let section = listed.first(where: { $0.id == id }) { return section }
            return ["keys", "devices", "tools", "opensky", "privacy"].contains(id) || (id == "account" && offersAccount) ? SettingsSectionGroup(id: id, title: Self.sectionTitle(for: id), entries: []) : nil
        }
        return own + listed.filter { !Self.hostOrder.contains($0.id) && (!$0.id.hasPrefix("plugin:") || Self.ownPages.contains($0.id)) }
    }

    /// Whether who is signed in on this environment, or its settings file, is looked at from here.
    var offersAccount: Bool { there == nil && (host.offers("account") || host.offers("settingsFile")) && selectedList.map { $0.online && !$0.older } == true }

    /// The fields on one plugin's page.
    public func fields(ofPlugin id: String) -> [SettingsEntry] { there != nil ? sections.first { $0.id == "plugin:" + id }?.entries ?? [] : tabs.first { $0.id == "plugins" }?.entries.filter { $0.section == "plugin:" + id } ?? [] }
    /// Whether a plugin's row opens a page: everything but one this build can't run yet.
    public func opens(_ plugin: HostPlugin) -> Bool { !plugin.notYet }

    private func hostLine(_ id: String) -> String? {
        guard hostHere else { return nil }
        switch id {
        case "account" where offersAccount: return host.accounts[""].map { $0.signedIn ? $0.who ?? "Signed in" : "Not signed in" } ?? "Who is signed in here"
        case "plugins": return host.plugins.filter { !$0.provider && !$0.notYet }.map(\.name).joined(separator: ", ")
        case "privacy": return host.rules.isEmpty ? "No private files yet" : host.rules.map(\.place).joined(separator: ", ")
        case "devices": return host.devices.map(\.name).joined(separator: ", ")
        case "tools": return "What each tool may do"
        default: return nil
        }
    }

    /// The tab row's one quiet line: a tab of one setting shows its value; otherwise the names of what is in it.
    public func tabLine(_ section: SettingsSectionGroup) -> String {
        if let line = hostLine(section.id), !line.isEmpty { return line }
        if section.id == "keys", section.entries.isEmpty { return "No provider connected yet" }
        if section.id == "opensky", section.entries.isEmpty { return "No apps yet" }
        if section.entries.count == 1, let only = section.entries.first {
            return "\(Self.nameInTab(only)): \(valueText(only))"
        }
        return section.entries.map { Self.nameInTab($0) }.joined(separator: ", ")
    }

    /// The phone tab's line: the host in use.
    public var phoneLine: String { computer.map { phoneText("Paired with {0}", $0.shown) } ?? phoneText("Not paired") }

    /// A setting's current value as plain words (never a secret).
    public func valueText(_ entry: SettingsEntry) -> String {
        switch entry.knownKind {
        case .secret: return entry.set == true ? "Saved" : "Not set"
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
        func matches(_ title: String) -> Bool {
            title.localizedStandardContains(q) || phoneText(title).localizedStandardContains(q)
        }
        let phoneTabMatches = matches(Self.phoneTabTitle)
        for row in Self.phoneRows where phoneTabMatches || matches(row) {
            hits.append(SettingsSearchHit(title: row, tabID: "phone", tabTitle: Self.phoneTabTitle, entryID: nil))
        }
        for section in tabs {
            let tabMatches = matches(section.title)
            hits += hostHits(section, q, tabMatches)
            // One plugin's tools are found as the page they are on.
            let entries = hostHere ? section.entries.filter { !$0.id.hasPrefix("tools:") } : section.entries
            for entry in entries where tabMatches || matches(entry.title) || matches(Self.nameInTab(entry)) || (entry.help.map(matches) ?? false) {
                hits.append(SettingsSearchHit(title: Self.nameInTab(entry), tabID: section.id, tabTitle: section.title, entryID: entry.id,
                                              opens: section.id == "plugins" ? .plugin(String(entry.section.dropFirst("plugin:".count)), focus: entry.id) : nil))
            }
        }
        return hits
    }

    /// The rows of the paired environment's own pages that a search finds.
    private func hostHits(_ section: SettingsSectionGroup, _ q: String, _ tabMatches: Bool) -> [SettingsSearchHit] {
        guard hostHere else { return [] }
        let rows: [(String, SettingsPage)]
        switch section.id {
        case "account": rows = (host.offers("account") ? [("Sign out", .tab("account", focus: nil))] : []) + (host.offers("account") && app == .code ? [("Setup guide", .setup)] : []) + (host.offers("settingsFile") ? [("Settings file", .settingsFile)] : []) + (app == .code ? [("Plan and usage", .usage)] : [])
        case "coding": rows = host.offers("otherAgents") ? [("From other agents", .otherAgents)] : []
        case "keys": rows = [("Add a provider", .provider(nil))] + (app == .moss ? [("Saved secrets", .tab("keys", focus: "secrets"))] : [])
        case "devices": rows = host.devices.map { ($0.name, .device($0.id)) } + [("Main environment", .tab("devices", focus: nil)), ("Rename", .tab("devices", focus: nil))]
        case "plugins": rows = host.plugins.filter { !$0.notYet }.map { ($0.name, .plugin($0.id, focus: nil)) }
        case "tools": rows = [("What each tool may do", .tab("tools", focus: nil))]
        case "privacy": rows = [("Private files", .tab("privacy", focus: nil))]
        default: rows = []
        }
        return rows.filter { tabMatches || $0.0.localizedStandardContains(q) || phoneText($0.0).localizedStandardContains(q) }.enumerated().map { i, row in
            SettingsSearchHit(title: row.0, tabID: section.id, tabTitle: section.title, entryID: "host.\(section.id).\(i).\(row.0)", opens: row.1)
        }
    }
}
