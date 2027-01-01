import Foundation

#if DEBUG
/// The fake environment behind Settings' own pages: it takes the engine's calls and answers in the engine's JSON, so the screens and the
/// tests read it exactly as they read the real one. A typed value is counted, never kept.
struct FakeHostSettings {
    struct Tool { var name: String; var title: String; var permission = "ask"; var availability = "on-demand"; var declared = "on-demand"; var isNew = false; var readOnly = false; var rules: [(bot: String, computers: [String])] = [] }
    struct Plugin { var id: String; var name: String; var source = "bundled"; var enabled = true; var state = "running"; var reason: String?; var labels: [String] = []; var keys: [(secret: String, stored: Bool)] = []; /** What the person fills in before it can be on. */ var missing: String?
        /** A key kept for another provider fits this one too. */ var savedKey = false; /** `plugin.list`'s `setUp`: its steps, its connector's id and the sign-ins that follow. */ var steps: [(text: String, url: String?)] = []; var connector = ""; var signIns: [(name: String, account: String?)] = []; var macAsks = false }
    struct Device { var id: String; var name: String; var kind: String; var apps: [String] = []; var isThis = false; var isMain = false; var online = false; var lastSeenAt: Int64?; var isCaller = false }
    struct Refused: Error { var words: String }

    var plugins: [Plugin]
    var tools: [(plugin: String, name: String, server: String, tools: [Tool])]
    var devices: [Device]
    var muted: [String] = []
    var rules: [String] = []
    var secrets: [(name: String, purpose: String, lastUsed: Int64?)] = []
    struct Routine {
        var id: String, name: String, state: String, schedule: String, text: String
        var lately: PhoneRoutine.Lately?
        var bot = "alpha"
        var thread = RoutineThread.fork
        var zone: String?, why: String?
        /// What starts it where that is no schedule, and the form it is changed in: none where the environment is older or its plugin is off.
        var starts: PhoneRoutine.Trigger?, form: RoutineTrigger?
        /// Of one a call of its web address starts: the address, empty while there is none.
        var address: String?
        var made: PhoneRoutine.Made?
        private var triggers: [PhoneRoutine.Trigger] { [starts ?? .init(summary: schedule)] }
        private var once: Bool? { schedule.hasPrefix("at ") ? true : nil }
        var view: PhoneRoutine { PhoneRoutine(id: id, bot: bot, name: name, state: state, triggers: triggers, pausedWhy: why, lately: lately, once: once, thread: thread, zone: zone, made: made) }
        var wire: [String: Any] {
            var o: [String: Any] = ["id": id, "bot": bot, "name": name, "state": state, "triggers": triggers.map { ["type": $0.type ?? "", "summary": $0.summary] }]
            o["pausedWhy"] = why; o["once"] = once; o["thread"] = thread.rawValue; o["zone"] = zone
            if let made { var m: [String: Any] = ["by": made.by]; m["at"] = made.at; o["made"] = m }
            if let lately { o["lately"] = ["runs": lately.runs, "brought": lately.brought] }
            return o
        }
    }
    var routines = [
        Routine(id: "morning", name: "Morning summary", state: "active", schedule: "0 9 * * 1-5", text: "Read my calendar and the unread mail.\nWrite five lines: what is due today and what can wait.", lately: .init(runs: 9, brought: 2), made: .init(by: "itself", at: SampleData.ago(8640))),
        Routine(id: "weekly", name: "Weekly review", state: "paused", schedule: "0 16 * * 5", text: "Look over the week's notes and list what is still open.", thread: .main),
    ]
    /// An older MOSS doesn't know the call that says what can start a routine, and takes a schedule alone.
    var knowsStarts = true
    /// The services a trigger needs that are connected, beside those whose plugin is on.
    var connected: Set<String> = []
    /// Google as MOSS ships it, for the routine that waits for a mail. Turned on it counts as connected here.
    static let google = Plugin(id: "moss/google", name: "Google", enabled: false, state: "off", steps: [
        ("Open Google's page for a new app, signed in to Google, and make one for the web.", "https://console.cloud.google.com/apis/credentials"),
        ("Press Turn on above.", nil)], connector: "google")
    /// What can be used now, a call of the web address, and last what has to be connected first: the engine's order.
    private var starts: [RoutineStart] {
        let all = SampleData.starts.map { s in
            var s = s
            if let service = s.connect, connected.contains(service.plugin) || plugins.contains(where: { $0.id == service.plugin && $0.enabled }) { s.connect = nil }
            return s
        }
        return all.filter { $0.connect == nil } + [RoutineStart(type: RoutineStart.webhook, title: "Web address", form: [])] + all.filter { $0.connect != nil }
    }
    /// Whom a name means: the one called so, else the only one with these words.
    private static func slack(_ typed: [String: String]) throws -> [String: String] {
        var fields = typed
        guard let said = fields["in"] else { return fields }
        let found = SampleData.slackPeople.keys.filter { $0 == said }.first.map { [$0] } ?? SampleData.slackPeople.keys.filter { $0.contains(said) }.sorted()
        if found.count > 1 { throw Refused(words: "Slack finds several for \u{201C}\(said)\u{201D}: \(found.map { "\($0) (\(SampleData.slackPeople[$0]!))" }.joined(separator: ", ")). Write the whole name, or the id") }
        if let one = found.first { fields["in"] = SampleData.slackPeople[one] }
        guard fields["in"]?.range(of: "(^|/)[CGUW][A-Z0-9]{6,}", options: .regularExpression) != nil else {
            throw Refused(words: "Slack finds neither a person nor a channel called \u{201C}\(said)\u{201D} for the signed-in person. Write the name as Slack shows it, or its link or id")
        }
        return fields
    }
    /// The plugin's word on the fields: how they are to be written, or why it can't work.
    private static func checked(_ type: String, _ typed: [String: String]) throws -> [String: String] {
        if type != "slack", typed["every"] == "1m" { throw Refused(words: "MOSS looks every 10 minutes at the closest") }
        return type == "slack" ? try slack(typed) : typed
    }
    /// Each bot's instructions, by its id.
    var instructions: [String: String] = ["alpha": "Plan our meals for the week and write the shopping list. We don't eat fish."]
    /// An older MOSS that shows them to a phone and keeps changing them to itself.
    var keepsInstructions = false

    /// Who is signed in there, by name.
    var account: String? = "Sam"
    /// The plugins whose version is kept.
    var held: Set<String> = []
    var settingsText = """
    {
      "schemaVersion": 3,
      "model": { "default": "fireworks/kimi-k3" },
      "ui": { "appearance": "system", "language": "en" },
      "mcpServers": {
        "notes": {
          "url": "https://example.com/notes",
          "headers": { "Authorization": "••••••" }
        }
      }
    }
    """
    var settingsAt: Int64 = 1_766_000_000_000
    var notesApp = "moss/mac-notes"
    /// What the person picked for a plugin: its token, its place and what the plugin may do with it.
    var pickedFiles = [("g_1", "/Users/me/Documents/forecast.csv", "read")]
    static let others = """
    {"found":[{"agent":"claude-code","items":[
      {"id":"o_rules","kind":"instructions","name":"CLAUDE.md","about":"Write short answers. Run the tests before you say it is done."},
      {"id":"o_notes","kind":"connector","name":"notes","about":"https://example.com/notes","asksForKey":true},
      {"id":"o_docs","kind":"skill","name":"write-docs","about":"How we write a page of the handbook"},
      {"id":"o_review","kind":"command","name":"review","here":true}],
      "not":[{"kind":"deny","what":"Bash(git push:*)","why":"MOSS has no such rule."}],"mode":{"was":"acceptEdits","near":"accept-edits"}}]}
    """

    /// The connectors that aren't connected yet.
    var waiting: [(String, String)] = [("moss/slack", "Slack")]
    /// A connector of 25 tools: what only reads starts at Always allow, the rest at Ask; one of each was changed, one is new, a card kept two.
    static func connectorTools(_ here: String) -> [Tool] {
        let reads = ["Search", "Fetch a page", "List pages", "Read comments", "List databases", "Read a database", "List people", "Read a person", "List teams", "List views", "Read page history"]
        let changes = ["Create a page", "Update a page", "Move a page", "Duplicate a page", "Delete a page", "Restore a page", "Create a database", "Update a database", "Add a row", "Update a row", "Comment on a page", "Resolve a comment", "Share a page", "Create a view"]
        func name(_ t: String) -> String { t.lowercased().split(separator: " ").filter { $0 != "a" && $0 != "on" }.joined(separator: "_") }
        return reads.map { Tool(name: name($0), title: $0, permission: $0 == "Read a person" ? "ask" : "allow", readOnly: true) }
            + changes.map { Tool(name: name($0), title: $0, permission: $0 == "Delete a page" || $0 == "Share a page" ? "deny" : "ask", isNew: $0 == "Create a view",
                                 rules: $0 == "Create a page" ? [("alpha", [here])] : $0 == "Add a row" ? [("", [here])] : []) }
    }

    /// GitHub as MOSS ships it: off, and its token is still missing. Its steps are its manifest's, shortened.
    static let github = Plugin(id: "moss/github", name: "GitHub", enabled: false, state: "off", missing: "Token", steps: [
        ("Open GitHub's page for a new token, signed in to GitHub. It is filled in already: it reads your code, and reads and writes issues and pull requests.", "https://github.com/settings/personal-access-tokens/new?name=MOSS"),
        ("Under Repository access choose which repositories it is for. Change what you like, then press Generate token.", nil),
        ("Copy the token into Token below.", nil),
        ("Press Turn on above. When the token runs out after 90 days, make a new one here.", nil)], connector: "github")
    /// Slack with its app filled in: what is left is the sign-in.
    static let slack = Plugin(id: "moss/slack", name: "Slack", steps: [
        ("Open Slack's page for a new app, signed in to Slack. It is filled in already: choose your workspace, then press Next and Create.", "https://api.slack.com/apps?new_app=1"),
        ("On the page that opens, under App Credentials, copy the Client ID into App id below, and the Client Secret into App secret.", nil),
        ("Press Turn on above, then sign in under Sign-ins.", nil)], connector: "slack", signIns: [("Slack", nil)])
    /// Meta, whose one field is a plain one, still empty.
    static let meta = Plugin(id: "moss/meta", name: "Meta", enabled: false, state: "off", missing: "App id", steps: [
        ("Open your apps on Meta's page for developers, signed in with the Facebook account your ads are in, and create an app, or open one you have.", "https://developers.facebook.com/apps"),
        ("Copy the app's id into App id below.", nil),
        ("Press Turn on above, then sign in under Sign-ins.", nil)], connector: "meta", signIns: [("Meta", nil)])
    /// Claude on Google Cloud as MOSS ships it, with a key kept for Gemini that fits it: its steps, its two settings (Belgium chosen, which runs only the older
    /// models) and the environment's models for that place.
    static let claudeOnGoogle = Plugin(id: "moss/model-vertex-anthropic", name: "Claude on Google Cloud", labels: ["Model"], keys: [("gcp-service-account", false)], savedKey: true, steps: [
        ("Turn on Claude in Model Garden: open the page, choose your project, find each Claude model you want and press Enable. The project needs billing.", "https://console.cloud.google.com/vertex-ai/model-garden"),
        ("Make a service account in the same project and give it the role Agent Platform User.", "https://console.cloud.google.com/iam-admin/serviceaccounts"),
        ("Open the account, then Keys, Add key, JSON. Paste the whole file as this provider's key under Keys and sign-ins.", nil),
        ("For Claude Opus 5.6, share data with Anthropic for the project. Without it Google refuses that model alone.", "https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed#data-sharing")], connector: "moss/model-vertex-anthropic")
    static func claudeOnGoogleFields(at: Int64) -> [SettingsEntry] {
        [SettingsEntry(id: "plugin:moss/model-vertex-anthropic.projectId", section: "plugin:moss/model-vertex-anthropic", title: "Project ID", help: "Leave it empty to use the project your key belongs to.", kind: "text", value: .text(""), belongs: .person, asOf: at),
         SettingsEntry(id: "plugin:moss/model-vertex-anthropic.claudeLocation", section: "plugin:moss/model-vertex-anthropic", title: "Where Claude runs",
                       help: "Every choice except Anywhere costs 10% more. Ohio, Belgium and Singapore run only Opus 4.6, Sonnet 4.6 and Haiku 4.5 (Singapore without Haiku 4.5).", kind: "choice", choices: [SettingChoice(value: .text("global"), title: "Anywhere (cheapest)"), SettingChoice(value: .text("us"), title: "Only in the US"), SettingChoice(value: .text("eu"), title: "Only in Europe"), SettingChoice(value: .text("us-east5"), title: "Only in Ohio (older models)"), SettingChoice(value: .text("europe-west1"), title: "Only in Belgium (older models)"), SettingChoice(value: .text("asia-southeast1"), title: "Only in Singapore (older models)")],
                       value: .text("europe-west1"), belongs: .person, asOf: at)]
    }
    static let claudeOnGoogleModels: [SettingChoice] = [
        SettingChoice(value: .text("vertex-anthropic/claude-opus-4-6"), title: "Claude Opus 4.6 · Claude on Google Cloud", detail: "$5.50 in · $27.50 out / 1M tokens"),
        SettingChoice(value: .text("vertex-anthropic/claude-sonnet-4-6"), title: "Claude Sonnet 4.6 · Claude on Google Cloud", detail: "$3.30 in · $16.50 out / 1M tokens"),
        SettingChoice(value: .text("vertex-anthropic/claude-haiku-4-5@20251001"), title: "Claude Haiku 4.5 · Claude on Google Cloud", detail: "$1.10 in · $5.50 out / 1M tokens"),
        SettingChoice(value: .text("vertex-anthropic/claude-opus-5-6"), title: "Claude Opus 5.6 · Claude on Google Cloud", off: "Claude Opus 5.6 isn't available with “Only in Belgium (older models)”. Change where Claude runs."),
        SettingChoice(value: .text("vertex-anthropic/claude-sonnet-5-6"), title: "Claude Sonnet 5.6 · Claude on Google Cloud", off: "Claude Sonnet 5.6 isn't available with “Only in Belgium (older models)”. Change where Claude runs."),
        SettingChoice(value: .text("vertex-anthropic/claude-haiku-5-5"), title: "Claude Haiku 5.5 · Claude on Google Cloud", off: "Claude Haiku 5.5 isn't available with “Only in Belgium (older models)”. Change where Claude runs."),
    ]
    /// Their fields in the settings list. The key is made up and never held: only whether one is kept.
    static func setUpFields(token: Bool, at: Int64) -> [SettingsEntry] {
        [SettingsEntry(id: "plugin:moss/github.token", section: "plugin:moss/github", title: "Token", kind: "secret", set: token, belongs: .person, asOf: at),
         SettingsEntry(id: "plugin:moss/slack.appId", section: "plugin:moss/slack", title: "App id", kind: "text", value: .text("made-up-app"), belongs: .person, asOf: at),
         SettingsEntry(id: "plugin:moss/slack.appSecret", section: "plugin:moss/slack", title: "App secret", kind: "secret", set: true, belongs: .person, asOf: at),
         SettingsEntry(id: "plugin:moss/meta.appId", section: "plugin:moss/meta", title: "App id", kind: "text", value: .text(""), belongs: .person, asOf: at)]
    }

    static func sample(_ name: String, now: Int64) -> FakeHostSettings {
        FakeHostSettings(
            plugins: [
                Plugin(id: "moss/web", name: "Web"), Plugin(id: "moss/voice", name: "Voice"), Plugin(id: "moss/memory", name: "Memory"),
                Plugin(id: "weather", name: "Weather", source: "index"),
                Plugin(id: "mcp-notes", name: "Notes", source: "wrapped"), Plugin(id: "mcp-billing", name: "Billing", source: "wrapped"), Plugin(id: "moss/slack", name: "Slack"),
                Plugin(id: "reading-list", name: "Reading list", source: "npm", enabled: false, state: "off"),
                Plugin(id: "moss/maps", name: "Maps", enabled: false, state: "off", reason: "not available in this build yet"),
                Plugin(id: "moss/model-anthropic", name: "Anthropic", labels: ["Model"], keys: [("API key", true)]),
                Plugin(id: "moss/model-fireworks", name: "Fireworks", labels: ["Model"], keys: [("API key", true)]),
                Plugin(id: "moss/model-mistral", name: "Mistral", labels: ["Model"], keys: [("API key", false)]),
                Plugin(id: "moss/model-groq", name: "Groq", labels: ["Model"], keys: [("API key", false)]),
                Plugin(id: "moss/model-xai", name: "xAI", labels: ["Model"], keys: [("API key", false)]),
            ],
            tools: [
                ("moss/web", "Web", "web", [Tool(name: "WebSearch", title: "Search the web", permission: "allow", availability: "always", declared: "preload", readOnly: true),
                                            Tool(name: "WebFetch", title: "Read a page", readOnly: true, rules: [("alpha", [name])])]),
                ("weather", "Weather", "weather", [Tool(name: "Forecast", title: "Forecast", isNew: true), Tool(name: "Alerts", title: "Weather alerts")]),
                ("mcp-notes", "Notes", "notes", connectorTools(name)),
                // One whose server says of none of its tools whether it only reads.
                ("mcp-billing", "Billing", "billing", ["List customers", "Find a payment", "Create an invoice", "Refund a payment"].map { Tool(name: $0.lowercased().replacingOccurrences(of: " ", with: "_"), title: $0) }),
            ],
            devices: [
                Device(id: "studio0000000001", name: name, kind: "desktop", isThis: true, isMain: true, online: true),
                Device(id: "laptop0000000002", name: "Laptop", kind: "desktop", online: FakeEngineClient.refusesOnce, lastSeenAt: now - 7_200_000),
                Device(id: "phone00000000003", name: "My phone", kind: "phone", apps: ["moss", "code"], online: true, isCaller: true),
            ],
            rules: ["Read(~/Private/**)", "Read(~/Documents/taxes.pdf)"],
            secrets: [("calendar", "Read the calendar", now - 86_400_000), ("home-hub", "Turn lights on and off", nil)])
    }

    private func json(_ v: Any) -> String { String(decoding: (try? JSONSerialization.data(withJSONObject: v, options: [.sortedKeys])) ?? Data(), as: UTF8.self) }
    private var ruleList: String { json(["rules": rules]) }
    private var secretList: String { json(["secrets": secrets.map { ["name": $0.name, "purpose": $0.purpose, "lastUsedHere": $0.lastUsed.map { $0 as Any } ?? NSNull()] as [String: Any] }]) }
    private var done: String { json(["applied": true]) }
    private var ok: String { json(["ok": true]) }

    /// The answer, or the card the engine raises before the change (its title and what the change is).
    enum Answer { case json(String), card([String: SealedValue]) }

    /// `says`: the environment's name, where one was asked for by name.
    mutating func answer(_ method: String, _ params: String, says: String? = nil) throws -> Answer {
        let p = (try? JSONSerialization.jsonObject(with: Data(params.utf8)) as? [String: Any]) ?? [:]
        let id = p["id"] as? String ?? ""
        switch method {
        case "account.status": return .json(json(account.map { ["signedIn": true, "provider": "discord", "user": ["id": "u_1", "name": $0]] as [String: Any] } ?? ["signedIn": false]))
        // Its page opens there: the next look says who signed in.
        case "account.signIn": account = "Sam"; return .json(json(["opened": true]))
        case "account.signOut": account = nil; return .json(ok)
        case "settings.file": return .json(json(["text": settingsText, "size": settingsText.utf8.count, "modified": settingsAt, "hidden": 1]))
        case "settings.saveFile":
            let text = p["text"] as? String ?? "", was = p["was"] as? [String: Any]
            if let was, was["modified"] as? Int64 != settingsAt { return .json(json(["saved": false, "why": "changed"])) }
            guard (try? JSONSerialization.jsonObject(with: Data(text.utf8))) != nil else { return .json(json(["saved": false, "why": "invalid", "say": "Line 3: a comma is missing."])) }
            settingsText = text; settingsAt += 1
            return .json(json(["saved": true, "size": text.utf8.count, "modified": settingsAt]))
        case "others.look": return .json(Self.others)
        case "others.take":
            let ids = p["ids"] as? [String] ?? []
            return .json(json(["done": ids.map { id -> [String: Any] in id == "o_docs" ? ["id": id, "ok": false, "why": "It changed since you looked. Look again."] : ["id": id, "ok": true] }]))
        case "point.active.list":
            let fillers = [("moss/mac-notes", "notes", "Apple Notes"), ("mcp-notes", "notes", "Notes")]
            return .json(json(["points": [["point": "notes.app", "title": ["en": "Where notes go"], "declaredBy": "core", "active": ["pluginId": notesApp, "entryId": "notes"],
                                           "fillers": fillers.map { ["pluginId": $0.0, "entryId": $0.1, "name": $0.2] }]]]))
        case "point.active.set": notesApp = (p["entry"] as? [String: Any])?["pluginId"] as? String ?? notesApp; return .json(ok)
        case "plugin.grant.list": return .json(json(["grants": (p["pluginId"] as? String == "weather" ? pickedFiles : []).map { ["token": $0.0, "path": $0.1, "kind": "file", "access": $0.2, "addedAt": 1_766_000_000_000] as [String: Any] }]))
        case "plugin.grant.remove":
            let before = pickedFiles.count
            pickedFiles.removeAll { $0.0 == p["token"] as? String }
            return .json(json(["removed": pickedFiles.count < before]))
        case "plugin.connector.list":
            return .json(json(["connectors": [["id": "notes", "name": "Notes", "about": "Read notes", "address": "https://example.com/notes", "access": "sign-in"]]]))
        case "plugin.get":
            guard let plugin = plugins.first(where: { $0.id == id }) else { throw Refused(words: "Unknown plugin") }
            let lines = p["logTail"] as? Bool == true ? ["Started " + plugin.name, "Ready"] : []
            return .json(json(["plugin": ["id": id, "name": plugin.name, "version": "1.0", "source": plugin.source, "scope": "both", "enabled": plugin.enabled, "pinned": held.contains(id), "logTail": lines]]))
        case "plugin.pin":
            if p["pinned"] as? Bool == true { held.insert(id) } else { held.remove(id) }
            return .json(done)
        case "session.connectorSignIn": return .json(done)
        case "plugin.index.list": return .json(json(["indexes": [["url": "https://example.com/index"]]]))
        case "plugin.index.add": return .card(["title": .text("Add this plugin index?"), "detail": .list([p["url"] as? String ?? ""])])
        case "plugin.index.search": return .json(json(["entries": [["id": "notes", "name": "Notes", "index": "https://example.com/index", "versions": [["version": "1.0.0"]]]]]))
        case "plugin.update":
            if ProcessInfo.processInfo.arguments.contains("-updateRefused") {
                if p["list"] as? Bool == true { return .json(#"{"updated":[],"offered":[{"id":"weather","from":"1","to":"2"}]}"#) }
                return .json(#"{"updated":[],"failed":[{"id":"weather","from":"1","to":"","why":"The new version is incomplete."}]}"#)
            }
            return .json(json(["updated": [], "offered": []]))
        case "plugin.list":
            let rows = plugins.map { x -> [String: Any] in
                var o: [String: Any] = ["id": x.id, "name": ["en": x.name], "state": x.state, "enabled": x.enabled, "source": x.source, "labels": x.labels]
                if let r = x.reason { o["reason"] = r }
                if x.macAsks { o["macAsks"] = true }
                if !x.steps.isEmpty {
                    var up: [String: Any] = ["connector": x.connector, "steps": x.steps.map { step -> [String: Any] in var s: [String: Any] = ["text": step.text]; s["url"] = step.url; return s }]
                    if !x.signIns.isEmpty { up["signIn"] = true }
                    o["setUp"] = up
                }
                return o
            }
            var list: [String: Any] = ["plugins": rows]
            if let says { list["computer"] = says }
            return .json(json(list))
        case "plugin.setEnabled":
            guard let i = plugins.firstIndex(where: { $0.id == id }), let on = p["enabled"] as? Bool else { throw Refused(words: "\(id) isn't installed") }
            if on, let missing = plugins[i].missing { throw Refused(words: "Fill in \(missing) first: the steps on \(plugins[i].name)'s page say where it comes from.") }
            plugins[i].enabled = on; plugins[i].state = on ? "running" : "off"
            return .json(done)
        case "plugin.remove":
            guard let x = plugins.first(where: { $0.id == id }), p["card"] as? Bool == true else { throw Refused(words: "\(id) isn't installed") }
            return .card(["title": .text("Remove this plugin?"), "source": .rows([.init(label: "Plugin", value: x.name), .init(label: "Id", value: x.id)]),
                          "detail": .list(["Its saved keys and settings on this environment are deleted. Its data is set aside."])])
        case "plugin.settings.set": return .card(["title": .text("Change this setting?"), "detail": .list([p["key"] as? String ?? ""])])
        case "plugin.auth.list":
            let x = plugins.first { $0.id == id }
            if let x, !x.signIns.isEmpty {
                return .json(json(["auth": x.signIns.enumerated().map { i, s -> [String: Any] in
                    var o: [String: Any] = ["index": i, "method": "oauth-pkce", "name": s.name, "state": s.account == nil ? "signed-out" : "signed-in"]
                    o["account"] = s.account
                    return o
                }]))
            }
            // Listed as the engine lists it: only while this one has no key of its own.
            let saved: [[String: Any]] = x?.savedKey == true && x?.keys.contains { $0.stored } == false ? [["index": 1, "method": "custom", "secret": "savedKey", "name": "The key saved for Google Vertex AI", "state": "signed-out"]] : []
            return .json(json(["auth": (x?.keys ?? []).enumerated().map { ["index": $0.offset, "method": "api-key", "secret": $0.element.secret, "state": $0.element.stored ? "signed-in" : "signed-out"] as [String: Any] } + saved]))
        case "notify.mutes": return .json(json(["muted": muted]))
        case "notify.setMuted":
            let plugin = p["pluginId"] as? String ?? ""
            muted.removeAll { $0 == plugin }
            if p["muted"] as? Bool == true { muted.append(plugin) }
            return .json(ok)
        case "tool.permissions":
            return .json(json(["unconnected": waiting.map { ["pluginId": $0.0, "name": $0.1] }, "plugins": tools.map { g -> [String: Any] in
                ["pluginId": g.plugin, "name": g.name, "server": g.server, "unmarked": g.plugin == "mcp-billing", "tools": g.tools.map { t -> [String: Any] in
                    ["name": t.name, "title": t.title, "permission": t.permission, "availability": t.availability, "declared": t.declared, "isNew": t.isNew, "readOnly": t.readOnly,
                     "cardRules": t.rules.map { ($0.bot.isEmpty ? ["computers": $0.computers] : ["bot": $0.bot, "computers": $0.computers]) as [String: Any] }]
                }]
            }]))
        case "tool.setPermission", "tool.setAvailability", "tool.takeBackRule":
            guard let g = tools.firstIndex(where: { $0.server == p["server"] as? String }) else { throw Refused(words: "that plugin gives no tools here") }
            let several = p["tools"] as? [String]
            for t in tools[g].tools.indices where several?.contains(tools[g].tools[t].name) ?? (p["tool"] == nil || tools[g].tools[t].name == p["tool"] as? String) {
                if let v = p["permission"] as? String { tools[g].tools[t].permission = v; tools[g].tools[t].isNew = false }
                if let v = p["availability"] as? String { tools[g].tools[t].availability = v }
                if method == "tool.takeBackRule" { tools[g].tools[t].rules.removeAll { $0.bot == p["bot"] as? String ?? "" } }
            }
            return .json(ok)
        case "routine.runNow":
            guard routines.contains(where: { $0.id == id && $0.state == "active" }) else { throw Refused(words: "the routine is paused") }
            return .json(json(["session": "s_side_1"]))
        case "routine.remove":
            guard let i = routines.firstIndex(where: { $0.id == id }), p["bot"] as? String == routines[i].bot else { throw Refused(words: "no routine \(id) of this bot on this environment") }
            routines.remove(at: i)
            return .json(json([String: Any]()))
        case "routine.starts":
            guard knowsStarts else { throw HostSettingsNotOffered() }
            if !plugins.contains(where: { $0.id == Self.google.id }) { plugins.append(Self.google) }
            return .json(json(["computer": devices.first(where: \.isThis)?.name ?? "", "starts": try JSONSerialization.jsonObject(with: JSONEncoder().encode(starts))]))
        case "routine.create":
            guard let bot = p["bot"] as? String, let name = p["name"] as? String, let text = p["instructions"] as? String else { throw Refused(words: "a routine needs a name and instructions") }
            let line = p["schedule"] as? String, asked = p["trigger"] as? [String: Any]
            guard (line == nil) != (asked == nil) else { throw Refused(words: "a routine has one start: a schedule or a trigger") }
            if let line, case .written = RoutineSchedule(line) { throw Refused(words: "the schedule \u{201C}\(line)\u{201D} doesn't read") }
            var made = Routine(id: "\(bot)-made-\(routines.count)", name: name, state: "active", schedule: line ?? "", text: text, bot: bot, thread: (p["thread"] as? String).flatMap(RoutineThread.init(rawValue:)) ?? .fork)
            if let asked {
                let type = asked["type"] as? String ?? "", typed = asked["fields"] as? [String: String] ?? [:]
                guard knowsStarts, let start = starts.first(where: { $0.type == type }) else { throw Refused(words: "nothing on this environment starts a routine by \"\(type)\"") }
                if let service = start.connect { throw Refused(words: "\(service.name) has to be connected first") }
                if type == RoutineStart.webhook { made.address = "https://hooks.example.com/t0sample/\(made.id)" }
                else {
                    let fields = try Self.checked(type, typed)
                    made.form = RoutineTrigger(type: type, title: start.title, fields: fields, names: SampleData.slackPeople.first { $0.value == fields["in"] }.map { ["in": $0.key] }, form: start.form)
                }
                made.starts = .init(summary: SampleData.startWords(type, made.form?.fields ?? [:]), type: type)
            }
            routines.append(made)
            return .json(json(["routine": routines[routines.count - 1].wire]))
        case "routine.get", "routine.edit":
            guard let i = routines.firstIndex(where: { $0.id == id }), p["bot"] as? String == routines[i].bot else { throw Refused(words: "no routine \(id) of this bot on this environment") }
            if let patch = p["patch"] as? [String: Any] {
                if let s = patch["schedule"] as? String, case .written = RoutineSchedule(s) { throw Refused(words: "the schedule \u{201C}\(s)\u{201D} doesn't read") }
                if let t = patch["trigger"] as? [String: Any], let typed = t["fields"] as? [String: String] {
                    guard let form = routines[i].form, form.type == t["type"] as? String else { throw Refused(words: "what starts the routine has changed meanwhile; open it again") }
                    let fields = try Self.checked(form.type, form.fields.merging(typed) { _, new in new }.filter { !$0.value.isEmpty })
                    routines[i].form = RoutineTrigger(type: form.type, title: form.title, fields: fields, names: SampleData.slackPeople.first { $0.value == fields["in"] }.map { ["in": $0.key] }, note: form.note, form: form.form)
                    routines[i].starts = .init(summary: SampleData.startWords(form.type, fields), type: form.type)
                }
                if let v = patch["name"] as? String { routines[i].name = v }
                if let v = patch["schedule"] as? String {
                    routines[i].schedule = v; routines[i].zone = nil
                    if routines[i].why != nil { routines[i].why = nil; routines[i].state = "active" }
                }
                if let v = (patch["thread"] as? String).flatMap(RoutineThread.init(rawValue:)) { routines[i].thread = v }
                if let v = patch["instructions"] as? String { routines[i].text = v }
                if let v = patch["paused"] as? Bool { routines[i].state = v ? "paused" : "active" }
                return .json(json(["routine": routines[i].wire]))
            }
            var got: [String: Any] = ["routine": routines[i].wire, "instructions": routines[i].text + "\n"]
            got["trigger"] = try routines[i].form.map { try JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) }
            got["webhook"] = routines[i].address.map { $0.isEmpty ? [:] : ["url": $0] }
            return .json(json(got))
        case "settings.icon": return .json(json(["png": id == "opensky:com.example.notebook" ? SampleData.appIconPNG as Any : (SampleData.connectIcons[id].map { $0 as Any } ?? NSNull())]))
        case "reads.list": return .json(ruleList)
        case "reads.deny":
            let typed = p["rule"] as? String ?? ""
            guard typed.hasPrefix("~") || typed.hasPrefix("/") else { throw Refused(words: "Type a folder or file, like ~/Private") }
            rules.append("Read(\(typed)/**)")
            return .json(ruleList)
        case "reads.remove":
            rules.removeAll { $0 == p["rule"] as? String }
            return .json(ruleList)
        case "secret.saved": return .json(secretList)
        case "bot.instructions.get": return .json(json(["text": instructions[id] ?? ""]))
        case "bot.instructions.set":
            if keepsInstructions { throw HostSettingsNotOffered() }
            instructions[id] = p["text"] as? String ?? ""
            return .json(done)
        case "secret.remove":
            secrets.removeAll { $0.name == p["name"] as? String }
            return .json(secretList)
        case "device.list":
            return .json(json(["devices": devices.map { d -> [String: Any] in
                var o: [String: Any] = ["id": d.id, "name": d.name, "kind": d.kind, "runsCore": d.kind == "desktop", "isThis": d.isThis, "isMain": d.isMain, "online": d.online]
                if !d.apps.isEmpty { o["apps"] = d.apps }
                if let at = d.lastSeenAt { o["lastSeenAt"] = at }
                if d.isCaller { o["isCaller"] = true }
                return o
            }]))
        case "device.rename":
            guard let i = devices.firstIndex(where: { $0.id == id }), let name = p["name"] as? String else { throw Refused(words: "no such device") }
            devices[i].name = name
            return .json(done)
        case "main.set": return .card(["title": .text("Make this the main environment?"), "detail": .rows([.init(label: "This environment", value: devices.first { $0.id == p["device"] as? String }?.name ?? "")])])
        case "device.revoke": return .card(["title": .text("Remove this device?"), "detail": .rows([.init(label: "The device", value: devices.first { $0.id == id }?.name ?? "")])])
        case "device.leave": return .card(["title": .text("Leave your devices?"), "detail": .rows([.init(label: "The device", value: devices.first(where: \.isCaller)?.name ?? "")])])
        default: throw Refused(words: "no such method \(method)")
        }
    }

    /// What the person's yes on the card does.
    mutating func approved(_ method: String, _ params: String) {
        let p = (try? JSONSerialization.jsonObject(with: Data(params.utf8)) as? [String: Any]) ?? [:]
        switch method {
        case "plugin.remove": plugins.removeAll { $0.id == p["id"] as? String }; tools.removeAll { $0.plugin == p["id"] as? String }
        case "main.set": for i in devices.indices { devices[i].isMain = devices[i].id == p["device"] as? String }
        case "device.revoke": devices.removeAll { $0.id == p["id"] as? String }
        case "device.leave": devices.removeAll(where: \.isCaller)
        default: break
        }
    }
}
#endif
