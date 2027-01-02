package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.RoutineStart
import com.waifucave.moss.phone.model.RoutineTrigger
import com.waifucave.moss.phone.model.SealedValue
import com.waifucave.moss.phone.model.SettingsRefused
import org.json.JSONArray
import org.json.JSONObject

/**
 * The fake environment behind Settings' own pages: it takes the engine's calls and answers in the engine's JSON, so the screens and the
 * tests read it exactly as they read the real one. A typed value is counted, never kept. The same sample as the iPhone's.
 */
internal class FakeHostSettings(private val name: String, now: Long) {
    data class Rule(val bot: String, val computers: List<String>)
    data class Tool(val name: String, val title: String, var permission: String = "ask", var availability: String = "on-demand", val declared: String = "on-demand",
                    var isNew: Boolean = false, var rules: List<Rule> = emptyList(), val readOnly: Boolean = false)
    data class Group(val plugin: String, val name: String, val server: String, val tools: List<Tool>)
    class Plugin(val id: String, val name: String, val source: String = "bundled", var enabled: Boolean = true, val reason: String? = null,
                 val model: Boolean = false, var stored: Boolean? = null,
                 /** What the person fills in before it can be on, and `plugin.list`'s `setUp`. */ var missing: String? = null, val connector: String = "",
                 val steps: List<Pair<String, String?>> = emptyList(), val signIn: String? = null, val macAsks: Boolean = false,
                 /** A key kept for another provider fits this one too. */ val savedKey: Boolean = false)
    class Device(val id: String, var name: String, val kind: String, val apps: List<String> = emptyList(), val isThis: Boolean = false, var isMain: Boolean = false,
                 var online: Boolean = false, val lastSeenAt: Long? = null, val isCaller: Boolean = false)
    class Routine(val id: String, var name: String, var state: String, var schedule: String, var text: String, val next: Long? = null, val last: Long? = null, val bot: String = "alpha",
                  val lately: Pair<Int, Int>? = null, var thread: String = "fork", var zone: String? = null, var why: String? = null,
                  /** What starts it where that is no schedule ([schedule] is then its words), and the form it is changed in: none where the environment is older or its plugin is off. */
                  val starts: String? = null, var form: com.waifucave.moss.phone.model.RoutineTrigger? = null,
                  /** Of one a call of its web address starts: the address, empty while there is none. */ val address: String? = null) {
        fun view(bot: String) = com.waifucave.moss.phone.model.PhoneRoutine(id, bot, name, state, listOf(schedule), next, pausedWhy = why, lastRunAt = last, schedule = schedule.takeIf { starts == null },
            runs = lately?.first, brought = lately?.second, once = schedule.startsWith("at "), thread = com.waifucave.moss.phone.model.RoutineThread.of(thread), zone = zone, trigger = starts ?: "schedule")
        /** As the engine answers it. */
        fun wire(bot: String) = JSONObject().put("id", id).put("bot", bot).put("name", name).put("state", state).put("nextRunAt", next).put("lastRunAt", last).put("pausedWhy", why).put("thread", thread).put("zone", zone)
            .put("once", if (schedule.startsWith("at ")) true else null).put("lately", lately?.let { JSONObject().put("runs", it.first).put("brought", it.second) })
            .put("triggers", JSONArray().put(JSONObject().put("type", starts ?: "schedule").put("summary", schedule)))
    }
    data class Secret(val name: String, val purpose: String, val lastUsed: Long? = null)

    /** The connectors set up by hand, as MOSS ships them: GitHub off, its token missing or kept; Slack with its app filled in, its sign-in left. Their steps are
     *  their manifests', shortened. */
    fun addSetUp(token: Boolean) {
        plugins[plugins.indexOfFirst { it.id == "moss/slack" }] = Plugin("moss/slack", "Slack", connector = "slack", signIn = "Slack", steps = listOf(
            "Open Slack's page for a new app, signed in to Slack. It is filled in already: choose your workspace, then press Next and Create." to "https://api.slack.com/apps?new_app=1",
            "On the page that opens, under App Credentials, copy the Client ID into App id below, and the Client Secret into App secret." to null,
            "Press Turn on above, then sign in under Sign-ins." to null))
        plugins += Plugin("moss/github", "GitHub", enabled = false, missing = if (token) null else "Token", connector = "github", steps = listOf(
            "Open GitHub's page for a new token, signed in to GitHub. It is filled in already: it reads your code, and reads and writes issues and pull requests." to "https://github.com/settings/personal-access-tokens/new?name=MOSS",
            "Under Repository access choose which repositories it is for. Change what you like, then press Generate token." to null,
            "Copy the token into Token below." to null,
            "Press Turn on above. When the token runs out after 90 days, make a new one here." to null))
        plugins += Plugin("moss/meta", "Meta", enabled = false, missing = "App id", connector = "meta", signIn = "Meta", steps = listOf(
            "Open your apps on Meta's page for developers, signed in with the Facebook account your ads are in, and create an app, or open one you have." to "https://developers.facebook.com/apps",
            "Copy the app's id into App id below." to null,
            "Press Turn on above, then sign in under Sign-ins." to null))
        plugins += Plugin("moss/mac-calendar", "Apple Calendar", enabled = false, macAsks = true)
    }

    /** Claude on Google Cloud as MOSS ships it, with a key kept for Gemini that fits it. */
    fun addClaudeOnGoogle() {
        plugins += Plugin("moss/model-vertex-anthropic", "Claude on Google Cloud", model = true, stored = false, savedKey = true, connector = "moss/model-vertex-anthropic", steps = listOf(
            "Turn on Claude in Model Garden: open the page, choose your project, find each Claude model you want and press Enable. The project needs billing." to "https://console.cloud.google.com/vertex-ai/model-garden",
            "Make a service account in the same project and give it the role Agent Platform User." to "https://console.cloud.google.com/iam-admin/serviceaccounts",
            "Open the account, then Keys, Add key, JSON. Paste the whole file as this provider's key under Keys and sign-ins." to null,
            "For Claude Opus 5.6, share data with Anthropic for the project. Without it Google refuses that model alone." to "https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed#data-sharing"))
    }

    val plugins = mutableListOf(
        Plugin("moss/web", "Web"), Plugin("moss/voice", "Voice"), Plugin("moss/memory", "Memory"),
        Plugin("weather", "Weather", source = "index"), Plugin("mcp-notes", "Notes", source = "wrapped"), Plugin("mcp-billing", "Billing", source = "wrapped"), Plugin("moss/slack", "Slack"), Plugin("reading-list", "Reading list", source = "npm", enabled = false),
        Plugin("moss/maps", "Maps", enabled = false, reason = "not available in this build yet"),
        Plugin("moss/model-anthropic", "Anthropic", model = true, stored = true), Plugin("moss/model-fireworks", "Fireworks", model = true, stored = true),
        Plugin("moss/model-mistral", "Mistral", model = true, stored = false), Plugin("moss/model-groq", "Groq", model = true, stored = false), Plugin("moss/model-xai", "xAI", model = true, stored = false),
    )
    private val tools = mutableListOf(
        Group("moss/web", "Web", "web", listOf(Tool("WebSearch", "Search the web", "allow", "always", "preload", readOnly = true),
            Tool("WebFetch", "Read a page", rules = listOf(Rule("alpha", listOf(name))), readOnly = true))),
        Group("weather", "Weather", "weather", listOf(Tool("Forecast", "Forecast", isNew = true), Tool("Alerts", "Weather alerts"))),
        Group("mcp-notes", "Notes", "notes", connectorTools(name)),
        // One whose server says of none of its tools whether it only reads.
        Group("mcp-billing", "Billing", "billing", listOf("List customers", "Find a payment", "Create an invoice", "Refund a payment").map { Tool(it.lowercase().replace(' ', '_'), it) }),
    )
    /** The connectors that aren't connected yet. */
    private val waiting = listOf("moss/slack" to "Slack")
    private val devices = mutableListOf(
        Device("studio0000000001", name, "desktop", isThis = true, isMain = true, online = true),
        Device("laptop0000000002", "Laptop", "desktop", lastSeenAt = now - 7_200_000),
        Device("phone00000000003", "My phone", "phone", apps = listOf("moss", "code"), online = true, isCaller = true),
    )
    /** Another environment of the person's is on now. */
    fun turnOn(device: String) { devices.first { it.id == device }.online = true }
    private val muted = mutableListOf<String>()
    val routines = mutableListOf(
        Routine("morning", "Morning brief", "active", "0 9 * * 1-5", "Read my calendar and the unread mail.\nWrite five lines: what is due today and what can wait.", now + 23 * 3_600_000, now - 3_600_000, lately = 9 to 2),
        Routine("week", "Weekly review", "paused", "0 17 * * 5", "Look over the week's notes and list what is still open.", thread = "main"),
        Routine("receipts", "Sort the week's receipts", "active", "0 18 * * 5", "File this week's receipts by month and tell me what is missing.", now + 2 * 86_400_000, bot = "luna"),
        Routine("statement", "Check the bank statement against this month's receipts", "active", "0 8 * * 1", "Compare the statement with the receipts.", now + 5 * 86_400_000, bot = "luna", thread = "new"),
        Routine("fares", "Watch flight prices", "active", "0 7 * * *", "Look up the fares for the spring trip and say when one falls.", now + 9 * 3_600_000, bot = "juniper", zone = "America/New_York"),
        Routine("visa", "Visa paperwork reminders", "paused", "30 8 * * 1", "Say what is still missing for the visa.", bot = "juniper"),
        Routine("passport", "Pick up the passport", "paused", "at ${java.time.Instant.ofEpochMilli((now - 26 * 3_600_000) / 3_600_000 * 3_600_000)}", "Remind them to pick up the passport.", bot = "juniper", thread = "main",
            why = "It didn't run: its environment was asleep. Its bot is told as soon as it can work."),
        Routine("anna", "Tell me when Anna writes", "active", slackWords(ANNA_WRITES.fields), "Tell them in one line what she wants.", bot = "tansy", thread = "main", starts = "slack", form = ANNA_WRITES),
        // Its plugin is off, or its environment's MOSS older: what starts it is only said.
        Routine("tickets", "Tickets for the harbour concert", "active", "When example.com/tickets changes, looked at every 15 minutes", "Say when tickets are there.", bot = "tansy", thread = "new", starts = "page"),
        // Made up: where a service would call; the second has none yet.
        Routine("orders", "A new order came", "active", "a webhook URL with its key", "Say what was ordered.", bot = "ember", thread = "new", starts = "webhook", address = "https://hooks.example.com/t0sample/orders"),
        Routine("door", "Somebody rang", "active", "a webhook URL with its key", "Say who it was.", bot = "ember", thread = "new", starts = "webhook", address = ""),
    )
    private val rules = mutableListOf("Read(~/Private/**)", "Read(~/Documents/taxes.pdf)")
    val secrets = mutableListOf(Secret("calendar", "Read the calendar", now - 86_400_000), Secret("home-hub", "Turn lights on and off"))

    /** An older MOSS doesn't know the call that says what can start a routine, and takes a schedule alone. */
    var knowsStarts = true
    /** The services a trigger needs that are connected, beside those whose plugin is on. */
    val connected = mutableSetOf<String>()
    /** What can be used now, a call of the web address, and last what has to be connected first: the engine's order. */
    private val starts: List<RoutineStart> get() {
        val all = STARTS.map { s ->
            val service = s.connect?.plugin
            if (service != null && (service in connected || plugins.any { it.id == service && it.enabled })) s.copy(connect = null) else s
        }
        return all.filter { it.connect == null } + RoutineStart(RoutineStart.WEBHOOK, "Web address", emptyList()) + all.filter { it.connect != null }
    }
    /** The plugin's word on the fields: how they are to be written, or why it can't work. */
    private fun checked(type: String, typed: Map<String, String>): Map<String, String> {
        if (type != "slack" && typed["every"] == "1m") throw SettingsRefused("MOSS looks every 10 minutes at the closest")
        val said = typed["in"]
        if (type != "slack" || said == null) return typed
        val fields = typed.toMutableMap()
        // A name is looked up: the one called so, else the only one with these words.
        val found = SLACK_PEOPLE.keys.filter { it == said }.ifEmpty { SLACK_PEOPLE.keys.filter { said in it } }
        if (found.size > 1) throw SettingsRefused("Slack finds several for \u201C$said\u201D: ${found.joinToString { "$it (${SLACK_PEOPLE[it]})" }}. Write the whole name, or the id")
        found.firstOrNull()?.let { fields["in"] = SLACK_PEOPLE.getValue(it) }
        if (!Regex("(^|/)[CGUW][A-Z0-9]{6,}").containsMatchIn(fields["in"].orEmpty())) throw SettingsRefused("Slack finds neither a person nor a channel called \u201C$said\u201D for the signed-in person. Write the name as Slack shows it, or its link or id")
        return fields
    }
    private fun names(fields: Map<String, String>) = SLACK_PEOPLE.entries.firstOrNull { it.value == fields["in"] }?.let { mapOf("in" to it.key) }.orEmpty()
    private fun wire(form: List<RoutineTrigger.Field>) = JSONArray(form.map { f ->
        JSONObject().put("key", f.key).put("title", f.title).put("required", if (f.required) true else null).put("example", f.example).put("max", f.max).put("only", f.only) })

    /** Who is signed in there, by name. */
    var account: String? = "Sam"
    private var settingsText = """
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
    """.trimIndent()
    private var settingsAt = 1_766_000_000_000
    private var notesApp = "moss/mac-notes"
    /** What the person picked for a plugin: its token, its place and what the plugin may do with it. */
    private val pickedFiles = mutableListOf(Triple("g_1", "/Users/me/Documents/forecast.csv", "read"))

    /** Each bot's instructions, by its id. */
    val instructions = mutableMapOf("alpha" to "Plan our meals for the week and write the shopping list. We don't eat fish.")

    /** The answer, or the card the engine raises before the change. */
    sealed class Answer {
        data class Json(val json: String) : Answer()
        data class Asks(val fields: Map<String, SealedValue>) : Answer()
    }

    private fun asks(title: String, vararg more: Pair<String, SealedValue>) = Answer.Asks(linkedMapOf<String, SealedValue>("title" to SealedValue.Text(title)).apply { putAll(more) })
    private fun rows(vararg pairs: Pair<String, String>) = SealedValue.Rows(pairs.map { SealedValue.Row(it.first, it.second) })
    private fun list(items: Iterable<Any>) = JSONArray(items.toList())
    private fun json(vararg pairs: Pair<String, Any?>) = JSONObject().apply { pairs.forEach { (k, v) -> put(k, v) } }
    private fun answer(vararg pairs: Pair<String, Any?>) = Answer.Json(json(*pairs).toString())
    private fun ruleList() = answer("rules" to list(rules))
    private fun secretList() = answer("secrets" to list(secrets.map { json("name" to it.name, "purpose" to it.purpose, "lastUsedHere" to (it.lastUsed ?: JSONObject.NULL)) }))

    fun answer(method: String, p: JSONObject): Answer {
        val id = p.optString("id")
        val plugin = plugins.firstOrNull { it.id == id }
        return when (method) {
            "plugin.list" -> answer("plugins" to list(plugins.map { x ->
                json("id" to x.id, "name" to json("en" to x.name), "state" to if (x.enabled) "running" else "off", "enabled" to x.enabled, "source" to x.source,
                    "labels" to list(if (x.model) listOf("Model") else emptyList()), "reason" to x.reason, "macAsks" to if (x.macAsks) true else null,
                    "setUp" to if (x.steps.isEmpty()) null else json("connector" to x.connector, "signIn" to if (x.signIn != null) true else null, "steps" to list(x.steps.map { json("text" to it.first, "url" to it.second) })))
            }))
            "routine.runNow" -> {
                if (routines.none { it.id == id && it.state == "active" }) throw SettingsRefused("the routine is paused")
                answer("session" to "s_side_1")
            }
            "routine.remove" -> { if (!routines.removeAll { it.id == id }) throw SettingsRefused("no routine $id of this bot on this environment"); answer() }
            "routine.starts" -> {
                if (!knowsStarts) throw com.waifucave.moss.phone.model.HostSettingsNotOffered()
                if (plugins.none { it.id == "moss/google" }) plugins += Plugin("moss/google", "Google", enabled = false, connector = "google", steps = listOf(
                    "Open Google's page for a new app, signed in to Google, and make one for the web." to "https://console.cloud.google.com/apis/credentials", "Press Turn on above." to null))
                answer("computer" to name, "starts" to list(starts.map { s -> JSONObject().put("type", s.type).put("title", s.title).put("form", wire(s.form))
                    .put("connect", s.connect?.let { JSONObject().put("plugin", it.plugin).put("name", it.name).put("card", if (it.card) true else null) }) }))
            }
            "routine.create" -> {
                val line = p.opt("schedule") as? String
                val asked = p.optJSONObject("trigger")
                if ((line == null) == (asked == null)) throw SettingsRefused("a routine has one start: a schedule or a trigger")
                if (line != null && com.waifucave.moss.phone.model.RoutineSchedule.of(line) is com.waifucave.moss.phone.model.RoutineSchedule.Written) throw SettingsRefused("the schedule \u201C$line\u201D doesn't read")
                val newId = "made-${routines.size}"
                fun routine(schedule: String, starts: String? = null, form: RoutineTrigger? = null, address: String? = null) =
                    Routine(newId, p.getString("name"), "active", schedule, p.getString("instructions"), bot = p.getString("bot"), thread = p.optString("thread", "fork"), starts = starts, form = form, address = address)
                val made = if (asked == null) routine(line!!) else {
                    val type = asked.getString("type")
                    val start = starts.takeIf { knowsStarts }?.firstOrNull { it.type == type } ?: throw SettingsRefused("nothing on this environment starts a routine by \"$type\"")
                    start.connect?.let { throw SettingsRefused("${it.name} has to be connected first") }
                    if (type == RoutineStart.WEBHOOK) routine(startWords(type, emptyMap()), type, address = "https://hooks.example.com/t0sample/$newId")
                    else {
                        val typed = asked.getJSONObject("fields")
                        val fields = checked(type, typed.keys().asSequence().associateWith(typed::getString))
                        routine(startWords(type, fields), type, RoutineTrigger(type, start.title, fields, start.form, names(fields)))
                    }
                }
                routines += made
                answer("routine" to made.wire(made.bot))
            }
            "routine.get", "routine.edit" -> {
                val r = routines.firstOrNull { it.id == id } ?: throw SettingsRefused("no routine $id of this bot on this environment")
                p.optJSONObject("patch")?.let { patch ->
                    (patch.opt("schedule") as? String)?.let {
                        if (com.waifucave.moss.phone.model.RoutineSchedule.of(it) is com.waifucave.moss.phone.model.RoutineSchedule.Written) throw SettingsRefused("the schedule \u201C$it\u201D doesn't read")
                        r.schedule = it; r.zone = null
                        if (r.why != null) { r.why = null; r.state = "active" }
                    }
                    patch.optJSONObject("trigger")?.let { t ->
                        val form = r.form?.takeIf { it.type == t.getString("type") } ?: throw SettingsRefused("what starts the routine has changed meanwhile; open it again")
                        val typed = t.getJSONObject("fields")
                        val fields = checked(form.type, (form.fields + typed.keys().asSequence().associateWith(typed::getString)).filterValues { it.isNotEmpty() })
                        r.form = form.copy(fields = fields, names = names(fields)); r.schedule = startWords(form.type, fields)
                    }
                    (patch.opt("name") as? String)?.let { r.name = it }
                    (patch.opt("thread") as? String)?.let { r.thread = it }
                    (patch.opt("instructions") as? String)?.let { r.text = it }
                    (patch.opt("paused") as? Boolean)?.let { r.state = if (it) "paused" else "active" }
                }
                answer("routine" to r.wire(p.getString("bot")), "instructions" to r.text + "\n", "webhook" to r.address?.let { JSONObject().put("url", it.ifEmpty { null }) }, "trigger" to r.form?.let { t -> JSONObject().put("type", t.type).put("title", t.title).put("fields", JSONObject(t.fields)).put("names", if (t.names.isEmpty()) null else JSONObject(t.names)).put("note", t.note).put("form", wire(t.form)) })
            }
            "settings.icon" -> answer("png" to if (id == "opensky:com.example.notebook") SampleData.APP_ICON_PNG else if (id.startsWith("opensky:connect") || id.startsWith("opensky:unlock") || id.startsWith("opensky:question")) SampleData.openSkyLogo ?: JSONObject.NULL else SampleData.CONNECT_ICONS[id] ?: JSONObject.NULL)
            "plugin.setEnabled" -> {
                if (plugin == null) throw SettingsRefused("$id isn't installed")
                if (p.getBoolean("enabled")) plugin.missing?.let { throw SettingsRefused("Fill in $it first: the steps on ${plugin.name}'s page say where it comes from.") }
                plugin.enabled = p.getBoolean("enabled"); answer("applied" to true)
            }
            "plugin.remove" -> {
                if (plugin == null || p.opt("card") != true) throw SettingsRefused("$id isn't installed")
                asks("Remove this plugin?", "source" to rows("Plugin" to plugin.name, "Id" to plugin.id),
                    "detail" to SealedValue.ListOf(listOf("Its saved keys and settings on this environment are deleted. Its data is set aside.")))
            }
            "plugin.settings.set" -> asks("Change this setting?", "detail" to SealedValue.ListOf(listOf(p.getString("key"))))
            "plugin.auth.list" -> if (plugin?.signIn != null) answer("auth" to list(listOf(json("index" to 0, "method" to "oauth-pkce", "name" to plugin.signIn, "state" to "signed-out")))) else answer("auth" to list(listOfNotNull(plugin?.stored?.let {
                json("index" to 0, "method" to "api-key", "secret" to "API key", "state" to if (it) "signed-in" else "signed-out")
            }, plugin?.takeIf { it.savedKey && it.stored == false }?.let {
                // Listed as the engine lists it: only while this one has no key of its own.
                json("index" to 1, "method" to "custom", "secret" to "savedKey", "name" to "The key saved for Google Vertex AI", "state" to "signed-out")
            })))
            "notify.mutes" -> answer("muted" to list(muted))
            "notify.setMuted" -> { val x = p.getString("pluginId"); muted.remove(x); if (p.getBoolean("muted")) muted.add(x); answer("ok" to true) }
            "tool.permissions" -> answer("unconnected" to list(waiting.map { json("pluginId" to it.first, "name" to it.second) }), "plugins" to list(tools.map { g ->
                json("pluginId" to g.plugin, "name" to g.name, "server" to g.server, "unmarked" to (g.plugin == "mcp-billing"), "tools" to list(g.tools.map { t ->
                    json("name" to t.name, "title" to t.title, "permission" to t.permission, "availability" to t.availability, "declared" to t.declared, "isNew" to t.isNew, "readOnly" to t.readOnly,
                        "cardRules" to list(t.rules.map { json("bot" to it.bot.ifEmpty { null }, "computers" to list(it.computers)) }))
                }))
            }))
            "tool.setPermission", "tool.setAvailability", "tool.takeBackRule" -> {
                val group = tools.firstOrNull { it.server == p.getString("server") } ?: throw SettingsRefused("that plugin gives no tools here")
                val several = p.optJSONArray("tools")?.let { a -> (0 until a.length()).map(a::getString) }
                group.tools.filter { several?.contains(it.name) ?: (!p.has("tool") || it.name == p.getString("tool")) }.forEach { t ->
                    if (p.has("permission")) { t.permission = p.getString("permission"); t.isNew = false }
                    if (p.has("availability")) t.availability = p.getString("availability")
                    if (method == "tool.takeBackRule") t.rules = t.rules.filter { it.bot != p.optString("bot") }
                }
                answer("ok" to true)
            }
            "account.status" -> account?.let { answer("signedIn" to true, "provider" to "discord", "user" to json("id" to "u_1", "name" to it)) } ?: answer("signedIn" to false)
            // Its page opens there: the next look says who signed in.
            "account.signIn" -> { account = "Sam"; answer("opened" to true) }
            "account.signOut" -> { account = null; answer("ok" to true) }
            "settings.file" -> answer("text" to settingsText, "size" to settingsText.encodeToByteArray().size, "modified" to settingsAt, "hidden" to 1)
            "settings.saveFile" -> {
                val text = p.getString("text")
                val was = p.optJSONObject("was")
                if (was != null && was.getLong("modified") != settingsAt) answer("saved" to false, "why" to "changed")
                else if (runCatching { JSONObject(text) }.isFailure) answer("saved" to false, "why" to "invalid", "say" to "Line 3: a comma is missing.")
                else { settingsText = text; settingsAt++; answer("saved" to true, "size" to text.encodeToByteArray().size, "modified" to settingsAt) }
            }
            "others.look" -> Answer.Json(OTHERS)
            "others.take" -> answer("done" to list(p.getJSONArray("ids").let { a -> (0 until a.length()).map(a::getString) }.map {
                if (it == "o_docs") json("id" to it, "ok" to false, "why" to "It changed since you looked. Look again.") else json("id" to it, "ok" to true) }))
            "point.active.list" -> answer("points" to list(listOf(json("point" to "notes.app", "title" to json("en" to "Where notes go"), "declaredBy" to "core",
                "active" to json("pluginId" to notesApp, "entryId" to "notes"),
                "fillers" to list(listOf("moss/mac-notes" to "Apple Notes", "mcp-notes" to "Notes").map { json("pluginId" to it.first, "entryId" to "notes", "name" to it.second) })))))
            "point.active.set" -> { notesApp = p.getJSONObject("entry").getString("pluginId"); answer("ok" to true) }
            "plugin.grant.list" -> answer("grants" to list((if (p.getString("pluginId") == "weather") pickedFiles else emptyList()).map { json("token" to it.first, "path" to it.second, "kind" to "file", "access" to it.third, "addedAt" to 1_766_000_000_000) }))
            "plugin.grant.remove" -> answer("removed" to pickedFiles.removeAll { it.first == p.getString("token") })
            "reads.list" -> ruleList()
            "reads.deny" -> {
                val typed = p.getString("rule")
                if (!typed.startsWith("~") && !typed.startsWith("/")) throw SettingsRefused("Type a folder or file, like ~/Private")
                rules.add("Read($typed/**)"); ruleList()
            }
            "reads.remove" -> { rules.remove(p.getString("rule")); ruleList() }
            "secret.saved" -> secretList()
            "bot.instructions.get" -> answer("text" to instructions[id].orEmpty())
            "bot.instructions.set" -> { instructions[id] = p.getString("text"); answer("applied" to true) }
            "secret.remove" -> { secrets.removeAll { it.name == p.getString("name") }; secretList() }
            "device.list" -> answer("devices" to list(devices.map { d ->
                json("id" to d.id, "name" to d.name, "kind" to d.kind, "runsCore" to (d.kind == "desktop"), "isThis" to d.isThis, "isMain" to d.isMain, "online" to d.online,
                    "apps" to d.apps.ifEmpty { null }?.let { list(it) }, "lastSeenAt" to d.lastSeenAt, "isCaller" to true.takeIf { d.isCaller })
            }))
            "device.rename" -> { (devices.firstOrNull { it.id == id } ?: throw SettingsRefused("no such device")).name = p.getString("name"); answer("applied" to true) }
            "main.set" -> asks("Make this the main environment?", "detail" to rows("This environment" to devices.first { it.id == p.getString("device") }.name))
            "device.revoke" -> asks("Remove this device?", "detail" to rows("The device" to devices.first { it.id == id }.name))
            "device.leave" -> asks("Leave your devices?", "detail" to rows("The device" to devices.first { it.isCaller }.name))
            else -> throw SettingsRefused("no such method $method")
        }
    }

    /** What the person's yes on the card does. */
    fun approved(method: String, p: JSONObject) {
        when (method) {
            "plugin.remove" -> { plugins.removeAll { it.id == p.getString("id") }; tools.removeAll { it.plugin == p.getString("id") } }
            "main.set" -> devices.forEach { it.isMain = it.id == p.getString("device") }
            "device.revoke" -> devices.removeAll { it.id == p.getString("id") }
            "device.leave" -> devices.removeAll { it.isCaller }
        }
    }
}

/** What Claude Code has set up there, as the engine finds it. The iPhone's own. */
private const val OTHERS = """{"found":[{"agent":"claude-code","items":[
  {"id":"o_rules","kind":"instructions","name":"CLAUDE.md","about":"Write short answers. Run the tests before you say it is done."},
  {"id":"o_notes","kind":"connector","name":"notes","about":"https://example.com/notes","asksForKey":true},
  {"id":"o_docs","kind":"skill","name":"write-docs","about":"How we write a page of the handbook"},
  {"id":"o_review","kind":"command","name":"review","here":true}],
  "not":[{"kind":"deny","what":"Bash(git push:*)","why":"MOSS has no such rule."}],"mode":{"was":"acceptEdits","near":"accept-edits"}}]}"""

/** A connector of 25 tools: what only reads starts at Always allow, the rest at Ask; one of each was changed, one is new, a card kept two. The iPhone's own. */
private fun connectorTools(here: String): List<FakeHostSettings.Tool> {
    val reads = listOf("Search", "Fetch a page", "List pages", "Read comments", "List databases", "Read a database", "List people", "Read a person", "List teams", "List views", "Read page history")
    val changes = listOf("Create a page", "Update a page", "Move a page", "Duplicate a page", "Delete a page", "Restore a page", "Create a database", "Update a database", "Add a row", "Update a row", "Comment on a page", "Resolve a comment", "Share a page", "Create a view")
    fun name(t: String) = t.lowercase().split(' ').filter { it != "a" && it != "on" }.joinToString("_")
    return reads.map { FakeHostSettings.Tool(name(it), it, if (it == "Read a person") "ask" else "allow", readOnly = true) } +
        changes.map {
            val kept = when (it) { "Create a page" -> listOf(FakeHostSettings.Rule("alpha", listOf(here))); "Add a row" -> listOf(FakeHostSettings.Rule("", listOf(here))); else -> emptyList() }
            FakeHostSettings.Tool(name(it), it, if (it == "Delete a page" || it == "Share a page") "deny" else "ask", isNew = it == "Create a view", rules = kept)
        }
}

/** What starts Tansy's "Tell me when Anna writes": Slack's trigger, as its plugin describes it. */
private val ANNA_WRITES = com.waifucave.moss.phone.model.RoutineTrigger("slack", "When a Slack message comes", mapOf("in" to "U0ANNA00001"), listOf(
    com.waifucave.moss.phone.model.RoutineTrigger.Field("in", "Channel or person", true, "https://example.slack.com/archives/C0123456789", 200),
    com.waifucave.moss.phone.model.RoutineTrigger.Field("from", "From", max = 200), com.waifucave.moss.phone.model.RoutineTrigger.Field("words", "With the words", max = 200),
    com.waifucave.moss.phone.model.RoutineTrigger.Field("every", "Looks every", example = "30m", max = 20)), mapOf("in" to "Anna Example"),
    "MOSS looks by itself. With one more key Slack tells it at once, and anywhere: Settings, Plugins, Slack says how. It can be added at any time.")
/** Whom this Slack knows, by name. */
private val SLACK_PEOPLE = linkedMapOf("Anna Example" to "U0ANNA00001", "Anna Sample" to "U0ANNA00009", "Ben Sample" to "U0BEN000002")
/** What the bundled plugins' triggers ask for (their manifests), and what has to be connected first here. The iPhone's own. */
internal val STARTS = listOf(
    RoutineStart("slack", "When a Slack message comes", listOf(RoutineTrigger.Field("in", "Channel or person", example = "https://example.slack.com/archives/C0123456789", max = 200),
        RoutineTrigger.Field("from", "From", max = 200), RoutineTrigger.Field("words", "With the words", max = 200), RoutineTrigger.Field("every", "Looks every", example = "10m", max = 20))),
    RoutineStart("page", "When a web page changes", listOf(RoutineTrigger.Field("url", "Page", true, "https://example.com/tickets", 2000), RoutineTrigger.Field("part", "The part that matters", max = 200),
        RoutineTrigger.Field("every", "Looks every", example = "15m", max = 20), RoutineTrigger.Field("browser", "Use the bot\u2019s sign-in", example = "bot", max = 3, only = "bot"))),
    RoutineStart("gmail", "When a mail comes in Gmail", listOf(RoutineTrigger.Field("from", "From", example = "anna@example.com", max = 200), RoutineTrigger.Field("subject", "Words in the subject", max = 200),
        RoutineTrigger.Field("label", "Label", max = 200), RoutineTrigger.Field("every", "Looks every", example = "15m", max = 20)), RoutineStart.Connect("moss/google", "Google")),
    RoutineStart("calendar", "Before an appointment in Calendar", listOf(RoutineTrigger.Field("before", "How long before", example = "10m", max = 20), RoutineTrigger.Field("words", "Words in it", max = 200),
        RoutineTrigger.Field("calendar", "Calendar", max = 200)), RoutineStart.Connect("moss/mac-calendar", "Apple Calendar", card = true)),
)
/** How a routine's line says what starts it, as each plugin does. */
private fun startWords(type: String, f: Map<String, String>) = when (type) {
    "slack" -> slackWords(f)
    "page" -> "When ${f["url"].orEmpty().substringAfter("://").substringBefore('/')} changes, looked at every 15 minutes${if (f["browser"] == "bot") " with the bot\u2019s sign-in" else ""}"
    "gmail" -> "When a mail comes${f["from"]?.let { " from $it" }.orEmpty()} in Gmail"
    "calendar" -> "${f["before"] ?: "10m"} before an appointment"
    else -> "a webhook URL with its key"
}
private fun slackWords(f: Map<String, String>) =
    "When ${SLACK_PEOPLE.entries.firstOrNull { it.value == f["in"] }?.key ?: "somebody"} writes to you in Slack${f["words"]?.let { " (\u201C$it\u201D)" }.orEmpty()}, looked at every ${if (f["every"] == "30m") 30 else 15} minutes"
