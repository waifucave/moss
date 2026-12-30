package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.ui.phoneText
import org.json.JSONArray
import org.json.JSONObject

// What Settings does on the paired environment beside its settings list, as the desktop's Settings does: plugins, one tool at a time,
// the private files, the saved secrets, the providers with no key yet and the devices. Each request is one of the engine's own calls;
// its answer is read here, every drawn string through the core's visible-text rule, and what goes back to the engine is kept exactly.
// The same calls, rows and words as the iPhone's `HostSettings.swift`.

/** One call of the engine's, and how its answer reads. A typed key or secret never goes this way: the client has its own calls for them. */
class HostRequest<T>(val method: String, val params: JSONObject = JSONObject(), private val read: (JSONObject, (String) -> String) -> T) {
    fun answer(json: String, visible: (String) -> String): T = read(JSONObject(json), visible)
}

/** What became of a change: kept, or waiting for the person's answer on the engine's own card. */
sealed class HostOutcome {
    data object Applied : HostOutcome()
    data class Card(val id: String?) : HostOutcome()
}

/** One plugin of the environment, as its row draws it (`plugin.list`). `provider`: it brings a provider's models and nothing else. */
data class HostPlugin(val id: String, val name: String, val state: State = State.running, val enabled: Boolean = true, val reason: String? = null,
                      val source: String = "bundled", val provider: Boolean = false,
                      /** What the person does once, by hand, before it works. */ val setUp: PluginSetUp? = null,
                      /** One of the person's own apps: macOS asks on the environment before it works. */ val macAsks: Boolean = false) {
    enum class State(val words: String) {
        found("Waits for your OK"), refused("Refused"), invalid("Invalid"), off("Off"), waiting("Waiting"), running("On"), stopped("Stopped after an error")
    }
    /** MOSS's own plugin this build can't run yet: its reason is all there is to it. */
    val notYet get() = state == State.off && reason == "not available in this build yet"
    private val part get() = '/' in id || id == "moss"
    /** MOSS's own parts and a plugin's parts have no notifications of their own to mute. */
    val mutable get() = !part
    /** What came with MOSS is switched off, never removed; a development folder is removed at the environment. */
    val removable get() = !part && source != "bundled" && source != "dev"
}

/** The connector whose page a yes opens, and the other environment it is on; null for the one this phone is with. */
data class SetUpPlace(val plugin: String, val there: String? = null)

/** How a connector is set up by hand (`plugin.list`'s `setUp`): its steps, the id its card names it by, and whether a sign-in follows, which ends on
 *  the environment and so is made there. */
data class PluginSetUp(val steps: List<Step>, val connector: String, val signIn: Boolean = false) {
    /** `page`: the maker's, for the phone's browser. */
    data class Step(val text: String, val page: String? = null)
}
/** One of the sign-ins that follow, as the environment has it now. */
data class ServiceSignIn(val index: Int, val name: String?, val signedIn: Boolean, val words: String)

enum class ToolPermission(val title: String) { allow("Always allow"), ask("Ask"), deny("Always block") }
enum class ToolAvailability(val wire: String, val title: String) { Off("off", "Off"), OnDemand("on-demand", "On demand"), Always("always", "Always on") }

/** What a card's "Always allow" kept for one bot's use of one tool. An empty `bot` is the person's own coding sessions. */
data class HostToolRule(val bot: String, val environments: List<String> = emptyList())
/** `readOnly`: its server marks it as changing nothing; null from an engine that doesn't say it, which takes no several tools at once either. */
data class HostTool(val name: String, val title: String, val permission: ToolPermission = ToolPermission.ask, val availability: ToolAvailability? = null,
                    val declared: ToolAvailability? = null, val isNew: Boolean = false, val rules: List<HostToolRule> = emptyList(), val readOnly: Boolean? = null)
/** The tools of one kind: those that only read, or those that can change things. `title` is null where the engine doesn't say which is which. */
data class HostToolPart(val id: String, val title: String?, val tools: List<HostTool>) {
    val permission get() = tools.map { it.permission }.distinct().singleOrNull()
}
/** One plugin's tools (`tool.permissions`), or a connector that lists none until it is connected (`waits`). */
data class HostToolGroup(val plugin: String, val name: String, val server: String, val tools: List<HostTool>, val waits: Boolean = false,
                         /** Its server says of none of its tools whether it only reads. */ val unmarked: Boolean = false) {
    /** Why every tool stands in one group, under a connector that marks none. */
    val unmarkedLine get() = if (unmarked) phoneText("{0} doesn't say which of its tools only read, so all of them start at Ask.", name) else null
    /** The engine's own two groups, the empty one left out. */
    val parts: List<HostToolPart> get() = if (tools.any { it.readOnly == null }) listOf(HostToolPart("all", null, tools)) else
        listOf(HostToolPart("read-only", "Read only", tools.filter { it.readOnly == true }), HostToolPart("can-change", "Can change things", tools.filter { it.readOnly != true })).filter { it.tools.isNotEmpty() }
    /** The value every tool shares, or null when they are set apart. */
    val permission get() = tools.map { it.permission }.distinct().singleOrNull()
    val availability get() = tools.map { it.availability }.distinct().singleOrNull()
    val offers get() = tools.isNotEmpty() && tools.all { it.availability != null }
}

/** One of the person's devices (`device.list`). `isSelf`: the environment this phone is linked to, which can't remove itself. `isCaller`: this phone's own
 *  row, whichever of its apps asks; only an environment that keeps the person's devices as one group says it. */
data class HostDevice(val id: String, val name: String, val kind: Kind = Kind.Environment, val apps: List<PhoneApp> = emptyList(), val isSelf: Boolean = false,
                      val isMain: Boolean = false, val online: Boolean = false, val lastSeen: Long? = null, val isCaller: Boolean = false,
                      /** When it was paired. */
                      val added: Long? = null,
                      /** Named in the environment's list, but never confirmed by its MOSS: not let in. */
                      val isUnconfirmed: Boolean = false) {
    enum class Kind { Environment, Phone, Browser }
    /** Another device of the same kind has the same name. */
    fun isTwin(devices: List<HostDevice>) = devices.any { it.id != id && it.kind == kind && it.name == name }
    /** What a device's own page offers. */
    enum class Offer { Leave, TransferMain, MakeMain, Remove }

    /** In one group: this phone leaves, the main environment hands that on, any other device is removed; the environment that is asked can't remove itself.
     *  An environment from before the group makes another one the main one from that one's page. */
    fun offers(devices: List<HostDevice>): List<Offer> = when {
        isUnconfirmed -> listOf(Offer.Remove)
        devices.none { it.isCaller } -> listOfNotNull(Offer.MakeMain.takeIf { kind == Kind.Environment && !isMain }, Offer.Remove.takeIf { !isSelf })
        isCaller -> listOf(Offer.Leave)
        isMain -> listOf(Offer.TransferMain)
        isSelf -> emptyList()
        else -> listOf(Offer.Remove)
    }
}

/** A secret saved for the bots: named, never shown (`secret.saved`). */
data class SavedSecret(val name: String, val purpose: String, val lastUsed: Long? = null) {
    companion object { fun named(name: String) = Regex("[A-Za-z0-9._-]{1,96}").matches(name) }
}
/** One of a plugin's sign-ins that takes a key, and a provider that has none yet (`plugin.auth.list`). `onComputer`: only a computer can do it (`core`: with the person's MOSS account). */
/** `saved`: the sign-in that takes over a key the environment already has for another provider, when there is one that fits. */
data class KeySignIn(val index: Int, val secret: String?, val stored: Boolean, val onComputer: Boolean = false, val saved: Int? = null)
data class KeylessProvider(val plugin: String, val index: Int, val name: String, val onComputer: Boolean = false, val saved: Int? = null) { val id get() = "$plugin#$index" }

/** A read rule, handed back exactly, and the place it names (`~/Private`). */
data class ReadRule(val rule: String, val place: String = placeOf(rule)) {
    companion object {
        fun placeOf(rule: String): String {
            val inner = Regex("Read\\((.*)\\)", RegexOption.DOT_MATCHES_ALL).matchEntire(rule)?.groupValues?.get(1) ?: return "Every file"
            return inner.replace(Regex("^//(?=[A-Za-z]:)"), "").replace(Regex("^//"), "/").replace(Regex("(?<=.)/\\*\\*$"), "").replace(Regex("\\\\+(.)"), "$1")
        }
    }
}

/** The paired environment runs a MOSS that keeps these pages to itself. */
class HostSettingsNotOffered : Exception("Update MOSS on this environment to change this here.")
/** A typed value wasn't confirmed as kept. It carries nothing of what was sent, nor of what the environment said. */
class NotSaved : Exception("not saved")
/** The environment's MOSS is too old to take a key for a setting. Nothing was sent. */
class KeyNeedsUpdate : Exception("update MOSS on this environment first")

data class ArchivedBot(val id: String, val name: String)

object HostCalls {
    val archivedBots get() = HostRequest("bot.archived") { o, visible ->
        o.rows("bots").mapNotNull { r -> ArchivedBot(r.text("id") ?: return@mapNotNull null, visible(r.text("name") ?: return@mapNotNull null)) }
    }
    fun archiveBot(id: String) = change("bot.remove", of("id" to id))
    fun restoreBot(id: String) = HostRequest<HostOutcome>("bot.restore", of("id" to id)) { o, _ ->
        if (o.getJSONObject("bot").getString("id") != id) throw NotSaved()
        HostOutcome.Applied
    }

    private fun of(vararg pairs: Pair<String, Any?>) = JSONObject().apply { pairs.forEach { (k, v) -> if (v != null) put(k, v) } }
    private fun JSONObject.rows(key: String): List<JSONObject> = getJSONArray(key).let { a -> (0 until a.length()).mapNotNull(a::optJSONObject) }
    private fun JSONArray?.words(): List<String> = this?.let { a -> (0 until a.length()).mapNotNull { a.opt(it) as? String } }.orEmpty()
    private fun JSONObject.text(key: String): String? = when (val v = opt(key)) {
        is String -> v
        is JSONObject -> v.opt("en") as? String ?: v.keys().asSequence().firstNotNullOfOrNull { v.opt(it) as? String }
        else -> null
    }
    private fun JSONObject.time(key: String): Long? = (opt(key) as? Number)?.toLong()
    private fun change(method: String, params: JSONObject) = HostRequest(method, params) { o, _ ->
        when {
            o.opt("applied") == false -> HostOutcome.Card(o.opt("card") as? String)
            o.opt("applied") == true || o.opt("ok") == true -> HostOutcome.Applied
            else -> throw NotSaved()
        }
    }

    /** The app's own icon (a small PNG) for its card and its row in Settings; null where the environment has none. */
    fun appIcon(computer: String, row: String) = HostRequest("settings.icon", of("computer" to computer, "id" to row)) { o, _ ->
        (o.opt("png") as? String)?.takeIf { it.length <= 96_000 && it.startsWith("iVBORw0KGgo") }?.let { runCatching { java.util.Base64.getDecoder().decode(it) }.getOrNull() }
    }

    val plugins get() = plugins(null)
    /** One environment's plugins; [there] names another one than this phone is with. An older MOSS answers with its own whoever was asked for: that is no
     *  answer here. */
    fun plugins(there: String?) = HostRequest("plugin.list", of("computer" to there)) { o, visible ->
        if (there != null && o.opt("computer") != there) throw HostSettingsNotOffered()
        o.rows("plugins").mapNotNull { r ->
            val id = r.text("id")?.takeIf { visible(it) == it } ?: return@mapNotNull null
            val state = HostPlugin.State.entries.firstOrNull { it.name == r.text("state") } ?: return@mapNotNull null
            HostPlugin(id, r.text("name")?.let(visible)?.ifEmpty { null } ?: id, state, r.optBoolean("enabled"), r.text("reason")?.let(visible),
                r.text("source") ?: return@mapNotNull null, r.optJSONArray("labels").words() == listOf("Model"),
                setUp = r.optJSONObject("setUp")?.let { up ->
                    PluginSetUp(up.rows("steps").mapNotNull { s -> s.text("text")?.let { PluginSetUp.Step(visible(it), (s.opt("url") as? String)?.takeIf(::webPage)) } },
                        up.text("connector").orEmpty(), up.optBoolean("signIn"))
                }, macAsks = r.optBoolean("macAsks"))
        }
    }
    /** A step's page opens in the browser: a web address, nothing else. */
    private fun webPage(url: String) = runCatching { java.net.URI(url).let { it.scheme == "https" && it.host != null } }.getOrDefault(false)
    fun serviceSignIns(plugin: String, there: String? = null) = HostRequest("plugin.auth.list", of("id" to plugin, "computer" to there)) { o, visible ->
        o.rows("auth").filter { it.text("method") != "api-key" && it.text("method") != "core" && it.text("secret") != "savedKey" }.map { r ->
            val state = r.text("state")
            ServiceSignIn(r.getInt("index"), r.text("name")?.let(visible), state == "signed-in", when (state) {
                "signed-in" -> r.text("account")?.let(visible) ?: "Signed in"
                "expired" -> "The sign-in ended"
                else -> r.text("reason")?.let(visible) ?: "Signed out"
            })
        }
    }
    fun setPlugin(id: String, enabled: Boolean, there: String? = null) = change("plugin.setEnabled", of("id" to id, "enabled" to enabled, "computer" to there))
    /** The engine always asks on its card before a plugin is removed. */
    fun removePlugin(id: String) = change("plugin.remove", of("id" to id, "card" to true))
    /** A plain field that asks on a card first. A key never goes this way. */
    fun setField(plugin: String, key: String, value: SettingValue) = change("plugin.settings.set", of("id" to plugin, "key" to key, "noSecret" to true, "value" to when (value) {
        is SettingValue.Bool -> value.value
        is SettingValue.Number -> value.value
        is SettingValue.Text -> value.value
        SettingValue.Null -> JSONObject.NULL
    }))
    fun signIns(plugin: String) = HostRequest("plugin.auth.list", of("id" to plugin)) { o, visible ->
        val rows = o.rows("auth").filter { it.optInt("index", -1) in 0..31 }
        val saved = rows.firstOrNull { it.text("method") == "custom" && it.text("secret") == "savedKey" }?.getInt("index")
        rows.filter { it.text("method") in setOf("api-key", "core") }
            .map { KeySignIn(it.getInt("index"), it.text("secret")?.let(visible), it.text("state") == "signed-in", it.text("method") == "core", if (it.text("method") == "api-key") saved else null) }
    }

    private fun JSONObject.routine(visible: (String) -> String): PhoneRoutine {
        val triggers = rows("triggers")
        fun name(key: String) = text(key) ?: throw NotSaved()
        return PhoneRoutine(name("id"), name("bot"), visible(name("name")), visible(name("state")), triggers.mapNotNull { it.text("summary")?.let(visible) }, time("nextRunAt"),
            text("pausedWhy")?.let(visible), time("lastRunAt"), triggers.firstOrNull { it.text("type") == "schedule" }?.text("summary")?.let(visible),
            optJSONObject("lately")?.optInt("runs"), optJSONObject("lately")?.optInt("brought"), optBoolean("once"), RoutineThread.of(text("thread")), text("zone")?.let(visible),
            triggers.singleOrNull()?.text("type"), text("computer")?.let(visible),
            optJSONObject("made")?.text("by"), optJSONObject("made")?.time("at"))
    }
    /** What can start one of the bot's beside a time. An environment from before 2026-12-28 doesn't know the call. */
    fun routineStarts(bot: String) = HostRequest("routine.starts", of("bot" to bot)) { o, visible -> RoutineStarts(visible(o.getString("computer")), o.rows("starts").mapNotNull { RoutineStart.of(it) }) }
    fun routine(id: String, bot: String) = HostRequest("routine.get", of("bot" to bot, "id" to id)) { o, visible ->
        RoutineText(o.getJSONObject("routine").routine(visible), o.getString("instructions"), RoutineTrigger.of(o.optJSONObject("trigger")), o.optJSONObject("webhook")?.let { RoutineAddress(it.opt("url") as? String) })
    }
    fun editRoutine(id: String, bot: String, patch: RoutinePatch) = HostRequest("routine.edit", of("bot" to bot, "id" to id, "patch" to patch.json)) { o, visible ->
        o.getJSONObject("routine").routine(visible)
    }
    /** One the person makes by hand (`routine.create`): [routine] has its name, what starts it (a schedule or a trigger, never both) and its instructions, and what else they chose. */
    fun createRoutine(bot: String, routine: RoutinePatch) = HostRequest("routine.create", routine.json.put("bot", bot)) { o, visible -> o.getJSONObject("routine").routine(visible) }
    fun runRoutine(id: String) = HostRequest("routine.runNow", of("id" to id)) { _, _ -> }
    fun removeRoutine(id: String, bot: String) = HostRequest("routine.remove", of("bot" to bot, "id" to id)) { _, _ -> }

    val muted get() = HostRequest("notify.mutes") { o, _ -> o.getJSONArray("muted").words() }
    fun setMuted(plugin: String, muted: Boolean) = change("notify.setMuted", of("pluginId" to plugin, "muted" to muted))

    val tools get() = HostRequest("tool.permissions") { o, visible ->
        val waiting = (if (o.has("unconnected")) o.rows("unconnected") else emptyList()).mapNotNull { r -> r.text("pluginId")?.let { HostToolGroup(it, visible(r.text("name") ?: it), "", emptyList(), waits = true) } }
        o.rows("plugins").mapNotNull { g ->
            val server = g.text("server")?.takeIf { visible(it) == it } ?: return@mapNotNull null
            val tools = g.rows("tools").mapNotNull { t ->
                val name = t.text("name")?.takeIf { visible(it) == it } ?: return@mapNotNull null
                val permission = ToolPermission.entries.firstOrNull { it.name == t.text("permission") } ?: return@mapNotNull null
                HostTool(name, visible(t.text("title") ?: name), permission, ToolAvailability.entries.firstOrNull { it.wire == t.text("availability") },
                    t.text("declared")?.let { if (it == "preload") ToolAvailability.Always else ToolAvailability.OnDemand }, t.optBoolean("isNew"),
                    t.rows("cardRules").mapNotNull { r -> r.text("bot").orEmpty().takeIf { visible(it) == it }?.let { HostToolRule(it, r.optJSONArray("computers").words().map(visible)) } },
                    if (t.has("readOnly")) t.optBoolean("readOnly") else null)
            }
            if (tools.isEmpty()) null else HostToolGroup(g.text("pluginId").orEmpty(), visible(g.text("name") ?: server), server, tools, unmarked = g.optBoolean("unmarked"))
        } + waiting
    }
    fun setTool(server: String, tool: String?, permission: ToolPermission) = change("tool.setPermission", of("server" to server, "tool" to tool, "permission" to permission.name))
    fun setTool(server: String, tool: String?, availability: ToolAvailability) = change("tool.setAvailability", of("server" to server, "tool" to tool, "availability" to availability.wire))
    /** Several at once, one of the two groups say. */
    fun setTools(server: String, tools: List<String>, permission: ToolPermission) = change("tool.setPermission", of("server" to server, "tools" to JSONArray(tools), "permission" to permission.name))
    fun takeBack(server: String, tool: String, bot: String) = HostRequest("tool.takeBackRule", of("server" to server, "tool" to tool, "bot" to bot.ifEmpty { null })) { _, _ -> HostOutcome.Applied }

    private fun rules(method: String, params: JSONObject = JSONObject()) = HostRequest(method, params) { o, visible ->
        o.getJSONArray("rules").words().map { ReadRule(it, visible(ReadRule.placeOf(it))) }
    }
    val reads get() = rules("reads.list")
    fun denyRead(place: String) = rules("reads.deny", of("rule" to place))
    fun allowRead(rule: String) = rules("reads.remove", of("rule" to rule))

    private fun saved(method: String, params: JSONObject = JSONObject()) = HostRequest(method, params) { o, visible ->
        o.rows("secrets").mapNotNull { r -> r.text("name")?.takeIf(SavedSecret::named)?.let { SavedSecret(it, visible(r.text("purpose").orEmpty()), r.time("lastUsedHere")) } }
    }
    val secrets get() = saved("secret.saved")
    fun removeSecret(name: String) = saved("secret.remove", of("name" to name))

    val devices get() = HostRequest("device.list") { o, visible ->
        (o.rows("devices").map { it to false } + (if (o.has("unconfirmed")) o.rows("unconfirmed") else emptyList()).map { it to true }).mapNotNull { (r, unconfirmed) ->
            val apps = r.optJSONArray("apps")?.words() ?: listOfNotNull(r.text("app"))
            HostDevice(r.text("id") ?: return@mapNotNull null, visible(r.text("name") ?: return@mapNotNull null),
                when (r.text("kind")) { "phone" -> HostDevice.Kind.Phone; "browser" -> HostDevice.Kind.Browser; else -> HostDevice.Kind.Environment },
                apps.mapNotNull { a -> PhoneApp.entries.firstOrNull { it.name == a } }, r.optBoolean("isThis"), r.optBoolean("isMain"),
                r.optBoolean("online") || r.optBoolean("isThis"), r.time("lastSeenAt"), r.optBoolean("isCaller"), r.time("addedAt"), unconfirmed)
        }
    }
    fun renameDevice(id: String, name: String) = change("device.rename", of("id" to id, "name" to name))
    fun makeMain(id: String) = change("main.set", of("device" to id))
    fun removeDevice(id: String) = change("device.revoke", of("id" to id))
    /** This phone leaves the person's devices, on every environment. */
    fun leaveDevices() = change("device.leave", of())

    /** A bot's instructions exactly as they are: the person edits this text, and what they save replaces it. */
    fun instructions(bot: String) = HostRequest("bot.instructions.get", of("id" to bot)) { o, _ -> o.getString("text") }
    fun setInstructions(bot: String, text: String) = change("bot.instructions.set", of("id" to bot, "text" to text))
}
