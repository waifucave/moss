package com.waifucave.moss.phone.model

import org.json.JSONArray
import org.json.JSONObject

// The rest of what the desktop's Settings has for an environment: who is signed in there, its settings file, what other coding agents have set up on it,
// and which of several plugins fills a place only one can. The same calls and words as the iPhone's `AccountSettings.swift`.

/** Who is signed in on an environment with their waifucave account. [who]: their name, or their address. */
data class HostAccount(val signedIn: Boolean, val who: String? = null) {
    enum class Service(val button: String) { discord("Sign in with Discord"), google("Sign in with Google") }
}

/** An environment's settings file as it was read. The keys in it stay on the environment ([hidden]: how many); a sign stands in the place of each. */
data class SettingsFileText(val text: String, val stamp: FileStamp, val hidden: Int)
sealed class SettingsFileSaved {
    data class Yes(val stamp: FileStamp) : SettingsFileSaved()
    /** It isn't the file that was opened any more, and nothing was written. */
    data object Changed : SettingsFileSaved()
    /** MOSS couldn't read this as its settings: nothing was written; the environment says where. */
    data class Invalid(val why: String?) : SettingsFileSaved()
}

/** What another coding agent has set up on an environment, for MOSS to take over. [mode]: how much it may do without asking, in its own word; [near]: the nearest level here. */
data class OtherAgentFound(val id: String, val items: List<Item>, val left: List<Left>, val mode: String? = null, val near: String? = null) {
    /** [id] is handed back to the engine exactly. */
    data class Item(val id: String, val kind: String, val name: String, val about: String? = null, val asksForKey: Boolean = false, val here: Boolean = false) {
        val kindWords get() = mapOf("instructions" to "Added to your own instructions", "connector" to "Connector", "rule" to "Read rule", "skill" to "Skill",
            "command" to "Command, as a skill", "agent" to "Agent")[kind] ?: "Other"
    }
    /** One it leaves where it is, and why. */
    data class Left(val kind: String, val what: String, val why: String)
    val name get() = mapOf("claude-code" to "Claude Code", "codex" to "Codex", "opencode" to "OpenCode")[id] ?: id
}
data class TakenOver(val id: String, val ok: Boolean, val card: String? = null, val why: String? = null)

/** A place that one plugin at a time fills, and which could. [active]: the one that fills it now, by its [Filler.id]. */
data class OnePick(val id: String, val title: String, val fillers: List<Filler>, val active: String?) {
    data class Filler(val plugin: String, val entry: String, val name: String) { val id get() = "$plugin#$entry" }
}

/** A file or folder the person picked for a plugin at the environment. [id] is handed back to the engine exactly; [writes]: the plugin may change it, not only read it. */
data class PickedFile(val id: String, val path: String, val writes: Boolean)

/** `on`: another environment of the person's, by its name; null for the one this phone is with. */
object AccountCalls {
    private fun of(on: String?, vararg more: Pair<String, Any?>) = JSONObject().apply { put("computer", on); more.forEach { (k, v) -> put(k, v) } }
    private fun JSONObject.rows(key: String): List<JSONObject> = getJSONArray(key).let { a -> (0 until a.length()).mapNotNull(a::optJSONObject) }
    private fun JSONObject.text(key: String): String? = when (val v = opt(key)) {
        is String -> v
        is JSONObject -> v.opt("en") as? String ?: v.keys().asSequence().firstNotNullOfOrNull { v.opt(it) as? String }
        else -> null
    }

    /** What this environment's MOSS lets a phone do beyond its lists. */
    val features get() = HostRequest("session.phoneFeatures") { o, _ -> o.getJSONArray("features").let { a -> (0 until a.length()).mapNotNull { a.opt(it) as? String }.toSet() } }

    fun account(on: String?) = HostRequest("account.status", of(on)) { o, visible ->
        val user = o.optJSONObject("user")
        HostAccount(o.getBoolean("signedIn"), listOfNotNull(user?.text("name"), user?.text("email")).map(visible).firstOrNull { it.isNotEmpty() })
    }
    /** Its page opens in the browser of that environment, and comes back there: this phone is told no address. */
    fun signIn(service: HostAccount.Service, on: String?) = HostRequest("account.signIn", of(on, "provider" to service.name)) { o, _ ->
        if (o.opt("opened") != true) throw HostSettingsNotOffered()
    }
    fun signOut(on: String?) = HostRequest("account.signOut", of(on)) { o, _ -> if (o.opt("ok") != true) throw NotSaved() }

    private fun JSONObject.stamp() = FileStamp(getLong("size"), getLong("modified"))
    /** The text exactly as it is: the person edits it, and what they save replaces the file. */
    fun settingsFile(on: String) = HostRequest("settings.file", of(on)) { o, _ -> SettingsFileText(o.getString("text"), o.stamp(), o.getInt("hidden")) }
    /** While it is still as [was]; without it, over whatever is there (the person chose it). */
    fun saveSettingsFile(on: String, text: String, was: FileStamp?) =
        HostRequest("settings.saveFile", of(on, "text" to text, "was" to was?.let { JSONObject().put("size", it.size).put("modified", it.modified) })) { o, visible ->
            when {
                o.getBoolean("saved") -> SettingsFileSaved.Yes(o.stamp())
                o.text("why") == "changed" -> SettingsFileSaved.Changed
                o.text("why") == "invalid" -> SettingsFileSaved.Invalid(o.text("say")?.let(visible))
                else -> throw NotSaved()
            }
        }

    val otherAgents get() = HostRequest("others.look") { o, visible ->
        o.rows("found").mapNotNull { a ->
            OtherAgentFound(a.text("agent") ?: return@mapNotNull null, a.rows("items").mapNotNull { i ->
                OtherAgentFound.Item(i.text("id") ?: return@mapNotNull null, i.text("kind").orEmpty(), visible(i.text("name") ?: return@mapNotNull null), i.text("about")?.let(visible),
                    i.optBoolean("asksForKey"), i.optBoolean("here"))
            }, a.rows("not").mapNotNull { n -> OtherAgentFound.Left(n.text("kind").orEmpty(), visible(n.text("what") ?: return@mapNotNull null), visible(n.text("why").orEmpty())) },
                a.optJSONObject("mode")?.text("was")?.let(visible), a.optJSONObject("mode")?.text("near"))
        }
    }
    fun takeOver(ids: List<String>) = HostRequest("others.take", JSONObject().put("ids", JSONArray(ids))) { o, visible ->
        o.rows("done").mapNotNull { TakenOver(it.text("id") ?: return@mapNotNull null, it.optBoolean("ok"), it.text("card"), it.text("why")?.let(visible)) }
    }

    fun pickedFiles(plugin: String) = HostRequest("plugin.grant.list", JSONObject().put("pluginId", plugin)) { o, visible ->
        o.rows("grants").mapNotNull { PickedFile(it.text("token") ?: return@mapNotNull null, visible(it.text("path") ?: return@mapNotNull null), it.text("access") != "read") }
    }
    fun takeBack(file: PickedFile, plugin: String) = HostRequest("plugin.grant.remove", JSONObject().put("pluginId", plugin).put("token", file.id)) { o, _ -> if (o.opt("removed") != true) throw NotSaved() }

    /** The places with a choice: two or more could fill each. */
    val onePicks get() = HostRequest("point.active.list") { o, visible ->
        o.rows("points").mapNotNull { p ->
            val fillers = p.rows("fillers").mapNotNull { f ->
                OnePick.Filler(f.text("pluginId") ?: return@mapNotNull null, f.text("entryId") ?: return@mapNotNull null, visible(f.text("name") ?: return@mapNotNull null))
            }
            OnePick(p.text("point") ?: return@mapNotNull null, visible(p.text("title").orEmpty()), fillers,
                p.optJSONObject("active")?.let { "${it.text("pluginId")}#${it.text("entryId")}" }).takeIf { fillers.size > 1 }
        }
    }
    fun setOnePick(point: String, filler: OnePick.Filler) =
        HostRequest("point.active.set", JSONObject().put("point", point).put("entry", JSONObject().put("pluginId", filler.plugin).put("entryId", filler.entry))) { _, _ -> }
}
