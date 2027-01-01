package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phonecore.CoreException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull

/**
 * THE ONE FILE that reads engine JSON on Android. The engine's payloads are decoded once, in the Rust core, as typed calls
 * (the controller's ruling of 2026-11-24; `Typed` maps those records). What is left here is what the core doesn't type yet,
 * each a small function to swap for the core's typed call:
 *   - [Decode.card] (with [CardReadable]): a card's JSON as the screens draw it (the core hands `CardView.card_json`, checked, and says to draw it);
 *   - [EngineCalls.sessionAttach] / [EngineCalls.sessionDetach]: following a session live (`session.attach`, `session.detach`);
 *   - [EngineCalls.devices]: `device.list`, for other devices' names and which phone app each paired phone is;
 *   - [EngineCalls.selfComputerName]: `computer.list`'s `self` entry, the linked computer's folder-tree name.
 * Every string from the computer that is drawn goes through `clean` (the core's `visible_text`).
 */
object Decode {
    val json = Json { ignoreUnknownKeys = true }

    fun parse(text: String): JsonElement? = try { json.parseToJsonElement(text) } catch (e: Exception) { null }

    /** A `Text`: a plain string, or a map by language with `en` required. The phone shows English, or the first it has. */
    fun text(e: JsonElement?): String? {
        e.str()?.let { return it }
        val o = e.obj() ?: return null
        return o["en"].str() ?: o.values.firstNotNullOfOrNull { it.str() }
    }

    fun sessionLink(event: JsonElement?): EngineEvent.SessionLink? {
        if (event["type"].str() != "session_link") return null
        return liveSessionLink(event["from"]["end"].str(), event["link"].str(),
            event["from"]["session"].str(), event["to"]["session"].str())
    }

    fun activity(item: JsonElement?, kind: String = "bots"): BotActivity? {
        val subject = item["subject"]
        if (subject["kind"].str() != kind) return null
        val id = subject["id"].str()?.takeIf { it.length in 1..256 } ?: return null
        val mood = BotMood.entries.firstOrNull { it.name == item["state"].str() } ?: return null
        return BotActivity(id, mood, item["since"].long() ?: return null)
    }

    /**
     * A `Card` as the screens draw it, read from a card's JSON exactly as the core checked it (`CardView.card_json`), every
     * string through `clean`. Nothing is a reason to send the person elsewhere: a field of any shape is read into something
     * the phone draws ([CardReadable]), an answer of any kind keeps its label and its id. What can't be read at all is said
     * (`Card.unreadable`), and the card is then only ever refused. Null only for something that is no card (no JSON object, no id).
     * `expiresAt: null` (a card the user's own turn raised never expires) reads as never.
     */
    fun card(cardJson: String, hash: String, clean: (String) -> String = { it }): Card? {
        val o = parse(cardJson).obj() ?: return null
        val id = o["id"].str() ?: return null
        val fields = linkedMapOf<String, SealedValue>()
        for ((name, v) in o["fields"].obj() ?: JsonObject(emptyMap())) fields[name] = CardReadable.value(v, clean)
        for ((name, v) in CardReadable.extras(o)) fields[if (name in fields) "$name 2" else name] = CardReadable.value(v, clean)
        var unreadable: String? = null
        val options = o["options"].arr().mapNotNull { op ->
            val oid = op["id"].str()?.ifEmpty { null } ?: run { unreadable = "One of its answers came without a name."; return@mapNotNull null }
            val k = when (op["kind"].str()) { "approve" -> CardOption.Kind.approve; "deny" -> CardOption.Kind.deny; else -> CardOption.Kind.other }
            CardOption(oid, k, clean(text(op["label"])?.ifBlank { null } ?: humanLabel(oid)), op["remember"].str() == "always", (op["more"] as? JsonPrimitive)?.booleanOrNull == true)
        }
        val children = o["children"].arr().mapNotNull { ch ->
            val cid = ch["id"].str()?.ifEmpty { null } ?: run { unreadable = "One of its boxes came without a name."; return@mapNotNull null }
            CardChild(cid, clean(text(ch["label"]) ?: ""), (ch["checked"] as? JsonPrimitive)?.booleanOrNull == true)
        }
        val say = o["say"].obj()?.let { s ->
            text(s["ask"])?.ifBlank { null }?.let { ask ->
                CardSay(clean(ask), (s["labels"].obj() ?: JsonObject(emptyMap())).mapNotNull { (k, v) -> text(v)?.ifBlank { null }?.let { k to clean(it) } }.toMap(),
                    text(s["always"])?.ifBlank { null }?.let(clean), s["said"].arr().mapNotNull { it.str() }.toSet(),
                    title = text(s["title"])?.ifBlank { null }?.let(clean), line = text(s["line"])?.ifBlank { null }?.let(clean),
                    acts = if (s["acts"] == null) null else s["acts"].arr().mapNotNull { it.str() }, words = text(s["words"])?.ifBlank { null }?.let(clean))
            }
        }
        return Card(
            id = id, kind = o["kind"].str() ?: "", computer = o["computer"].str()?.let(clean), session = o["session"].str(), bot = o["bot"].str(), origin = o["origin"].str(),
            issuedAt = o["issuedAt"].long() ?: 0, expiresAt = o["expiresAt"].long() ?: Long.MAX_VALUE, hash = hash, fields = fields, options = options,
            children = children, say = say, unreadable = unreadable, access = o["access"].str(), accessRow = o["accessRow"].str(), away = o["away"].str()?.let(clean),
        )
    }

    /**
     * An issue of the core's that is no card at all (`card` gave null): shown, never hidden, as one that arrived damaged. It
     * replaces an earlier card of the same id, so stale text never keeps live buttons.
     */
    fun unreadable(id: String, hash: String, bot: String?, session: String?): Card = Card(
        id = id, kind = "unreadable", session = session, bot = bot, issuedAt = 0, expiresAt = Long.MAX_VALUE, hash = hash,
        fields = mapOf("title" to SealedValue.Text("A request that arrived damaged")), options = emptyList(), unreadable = "What it asks didn't come through.",
    )

    data class Device(val id: String, val name: String, val phone: Boolean, val app: PhoneApp?)

    fun devices(e: JsonElement?, clean: (String) -> String = { it }): List<Device> = e["devices"].arr().mapNotNull { d ->
        val id = d["id"].str() ?: return@mapNotNull null
        val phone = d["kind"].str() == "phone"
        val app = if (!phone) null else when (d["app"].str()) { "moss" -> PhoneApp.moss; "code" -> PhoneApp.code; else -> null }
        Device(id, clean(d["name"].str() ?: id), phone, app)
    }
}

// Small readers that never throw.
internal fun JsonElement?.obj(): JsonObject? = this as? JsonObject
internal fun JsonElement?.arr(): List<JsonElement> = (this as? JsonArray) ?: emptyList()
internal fun JsonElement?.str(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
internal fun JsonElement?.long(): Long? = (this as? JsonPrimitive)?.takeIf { !it.isString }?.let { it.longOrNull ?: it.contentOrNull?.toDoubleOrNull()?.toLong() }
internal fun JsonElement?.bool(): Boolean? = (this as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
internal operator fun JsonElement?.get(key: String): JsonElement? = (this as? JsonObject)?.get(key)?.takeIf { it !is JsonNull }

/** The calls the core doesn't type yet, raw over `call(method, paramsJson)`. */
class EngineCalls(private val call: suspend (method: String, params: JsonObject) -> JsonElement?, private val clean: (String) -> String) : CodeTools {
    private fun p(vararg pairs: Pair<String, Any?>) = JsonObject(pairs.mapNotNull { (k, v) ->
        when (v) { null -> null; is JsonElement -> k to v; is String -> k to JsonPrimitive(v); is Number -> k to JsonPrimitive(v); is Boolean -> k to JsonPrimitive(v); else -> error("unsupported parameter") }
    }.toMap())

    private suspend fun change(method: String, params: JsonObject): JsonElement? = try {
        call(method, params)
    } catch (e: EngineRpcError) {
        if (e.words.isBlank() || e.code == -32603L || e.code == -32700L) throw e
        throw EnvironmentRefused(clean(e.words))
    }

    private fun size(o: JsonElement?) = o["limit"].long()?.let { CompactSize(it, o["room"].long() ?: 0) }
    override suspend fun context(id: String): ContextReport {
        val o = call("session.context", p("id" to id, "parts" to true))
        val fill = o["fill"]
        val parts = buildList {
            fun row(key: String, title: String, deferred: Boolean = false) {
                val n = fill[if (deferred) "deferred" else "parts"][key].long() ?: return
                val items = fill["items"][if (deferred) "deferredMcpTools" else key].arr().mapNotNull { item ->
                    val name = item["name"].str() ?: return@mapNotNull null
                    clean(listOfNotNull(item["server"].str(), name).joinToString(" · ")) to (item["tokens"].long() ?: 0)
                }
                add(ContextCount(title, n, items))
            }
            row("messages", "Messages"); row("systemPrompt", "System prompt"); row("systemTools", "Built-in tools")
            row("mcpTools", "Connector tools"); row("memoryFiles", "Memory"); row("skills", "Skills")
            row("mcpInstructions", "Connector instructions"); row("agents", "Agents")
            row("systemTools", "Deferred tools · outside the count", true)
            row("mcpTools", "Deferred connector tools · outside the count", true)
        }
        return ContextReport(o["tokens"].long(), o["window"].long(), o["measured"].bool() != false, parts, size(o["place"]), o["compacting"].str())
    }
    override suspend fun setStyle(id: String, style: String) { check(change("session.setStyle", p("id" to id, "style" to style))["ok"].bool() == true) }
    override suspend fun setMany(id: String, on: Boolean) { check(change("session.setManyAgents", p("id" to id, "on" to on))["ok"].bool() == true) }
    override suspend fun setCompactAt(id: String, size: Long?) { check(change("session.setCompactAt", p("id" to id, "size" to JsonPrimitive(size)))["ok"].bool() == true) }
    override suspend fun suggestions(id: String) = call("session.nextMessages", p("id" to id))["messages"].arr().mapNotNull { it.str()?.let(clean) }
    override suspend fun branches(id: String): BranchList {
        val o = call("session.branches", p("id" to id))
        return BranchList(o["current"].str(), branchesOf(o))
    }
    override suspend fun switchBranch(id: String, branch: String, create: Boolean) =
        clean(requireNotNull(change("session.switchBranch", p("id" to id, "branch" to branch, "create" to create))["branch"].str()))
    override suspend fun changeFolder(id: String, folder: String) { check(change("session.changeFolder", p("id" to id, "folder" to folder))["ok"].bool() == true) }
    override suspend fun points(id: String) = call("session.points", p("id" to id))["points"].arr().mapNotNull {
        FilePoint(it["id"].str() ?: return@mapNotNull null, clean(it["text"].str().orEmpty()), it["at"].long() ?: 0)
    }
    override suspend fun pointLook(id: String, point: String): RewindPreview {
        val o = call("session.pointLook", p("id" to id, "point" to point))
        return RewindPreview(requireNotNull(o["now"].str()), requireNotNull(o["total"].long()), o["after"].long() ?: 0,
            o["files"].arr().mapNotNull { f ->
                val what = when (f["what"].str()) { "goes" -> "Remove"; "comes-back" -> "Restore"; else -> "Change" }
                clean(f["path"].str() ?: return@mapNotNull null) to (what + (if (f["after"].bool() == true) " · Edited outside the turn" else ""))
            }, o["largeTotal"].long() ?: 0, o["large"].arr().mapNotNull { it.str()?.let(clean) })
    }
    override suspend fun goBack(id: String, point: String, now: String) =
        requireNotNull(change("session.goBack", p("id" to id, "point" to point, "now" to now))["files"].long())
    override suspend fun servers(id: String): DevServers {
        val o = call("session.servers", p("id" to id))
        return DevServers(o["servers"].arr().mapNotNull {
            DevServer(clean(it["title"].str().orEmpty()), it["url"].str() ?: return@mapNotNull null, it["inside"].bool() == true)
        }, Decode.text(o["notice"])?.let(clean))
    }
    override suspend fun openPage(id: String, url: String, tab: String?) =
        requireNotNull(change("session.openPage", p("id" to id, "url" to url, "tab" to tab))["tab"]["id"].str())

    private fun info(o: JsonElement?): TurnInfo {
        val group = o["manyAgents"]
        return TurnInfo(o["transcript"].str() ?: "standard", o["turnTokens"].long(), group["running"].long(),
            group["finished"].long(), group["tokens"].long(), o["label"].str()?.let(clean), o["unread"].bool() == true,
            o["terminals"].arr().mapNotNull { t ->
                TerminalTab(t["id"].str() ?: return@mapNotNull null, clean(t["title"].str().orEmpty()), t["running"].bool() == true, t["away"].bool() == true)
            }, o["shows"]?.let { s -> PanelRequest(s["n"].long() ?: return@let null, s["what"].str() ?: return@let null,
                s["tab"].str(), s["path"].str(), s["url"].str()) }, o["repository"].str()?.let(clean))
    }
    override suspend fun turnInfo(id: String) = info(call("session.get", p("id" to id))["session"])
    override suspend fun dismissQuestion(id: String, seq: Long) {
        check(change("session.read", p("id" to id, "dismissQuestion" to seq))["ok"].bool() == true)
    }
    private fun pr(o: JsonElement?): PullRequest? {
        val n = o["number"].long() ?: return null
        val counts = o["counts"]
        val line = listOfNotNull(o["state"].str(), o["checks"].str(), counts?.let {
            "${it["done"].long()}/${it["total"].long()} checks · ${it["failed"].long()} failed"
        }).joinToString(" · ")
        return PullRequest(n, clean(o["title"].str().orEmpty()), o["url"].str() ?: return null, clean(line), o["linked"].bool() == true, o["repo"].str()?.let(clean))
    }
    override suspend fun overview(id: String): ChangeOverview {
        val o = call("session.changes", p("id" to id))
        return ChangeOverview(o["repository"].str()?.let(clean), o["base"].str(), clean(o["label"].str().orEmpty()),
            o["added"].long() ?: 0, o["removed"].long() ?: 0, o["uncommitted"].long() ?: 0,
            o["canCreatePr"].bool() == true, o["prs"].arr().mapNotNull(::pr))
    }
    override suspend fun createPr(id: String, title: String?, body: String?, base: String?, draft: Boolean) =
        requireNotNull(pr(change("session.createPr", p("id" to id, "title" to title, "body" to body, "base" to base, "draft" to draft))["pr"]))
    override suspend fun unlinkPr(id: String, url: String) {
        check(change("session.unlinkPr", p("id" to id, "url" to url))["ok"].bool() == true)
    }
    override suspend fun markSeen(id: String, path: String, mark: String, seen: Boolean) {
        check(change("session.markSeen", p("id" to id, "path" to path, "mark" to mark, "seen" to seen))["ok"].bool() == true)
    }
    override suspend fun diffLines(id: String, path: String, base: String?, target: String?, from: Long, to: Long) =
        requireNotNull(call("session.diffLines", p("id" to id, "path" to path, "base" to base, "target" to target,
            "from" to from, "to" to to))["lines"] as? JsonArray).map { clean(requireNotNull(it.str())) }
    override suspend fun turnChanges(id: String, calls: List<String>): SessionChanges {
        val result = call("session.turnChanges", p("id" to id, "calls" to JsonArray(calls.map { JsonPrimitive(it) })))
        return SessionChanges(result["edits"].arr().map { file ->
            val lines = patchLines(file)
            FileChange(clean(requireNotNull(file["path"].str())), "edit", lines.count { it.kind == "add" },
                lines.count { it.kind == "del" }, lines, tooLarge = file["hunks"] == null)
        }, result["notice"].str()?.let(clean) ?: if (result["dropped"].bool() == true) "Older edits were dropped." else null)
    }
    private fun patchLines(file: JsonElement?) = file["hunks"].arr().flatMap { hunk ->
        listOf(PatchLine("header", clean(hunk["header"].str().orEmpty()))) +
            hunk["lines"].arr().map { PatchLine(it["kind"].str().orEmpty(), clean(it["text"].str().orEmpty()), it["old"].long(), it["new"].long()) }
    }

    override val controls = kotlinx.coroutines.flow.MutableStateFlow(PhoneControls())
    suspend fun phoneFeatures(): PhoneControls {
        val o = call("session.phoneFeatures", p())
        return PhoneControls(o["features"].arr().mapNotNull { it.str() }.toSet(), o["privateChats"].arr().mapNotNull { it.str() }.toSet())
    }
    override suspend fun startPrivate(computer: String, model: String?, effort: String?): String {
        check("private" in controls.value.features)
        val session = requireNotNull(change("agent.startPrivate", p("computer" to computer, "model" to model, "effort" to effort))["session"].str())
        controls.value = controls.value.copy(privateChats = controls.value.privateChats + session)
        return session
    }
    override suspend fun closePrivate(id: String) {
        check(id in controls.value.privateChats)
        check(change("session.closePrivate", p("id" to id))["ok"].bool() == true)
        controls.value = controls.value.copy(privateChats = controls.value.privateChats - id)
    }
    override suspend fun panelOrder() = call("plugin.settings.get", p("id" to "moss/panel"))["settings"].arr()
        .firstOrNull { it["key"].str() == "sections" }?.let { it["value"].str().orEmpty() }
    override suspend fun setPanelOrder(order: String) {
        check(change("plugin.settings.set", p("id" to "moss/panel", "key" to "sections", "value" to order, "noSecret" to true))["applied"].bool() == true)
    }
    private fun projectOf(o: JsonElement?) = ProjectInfo(requireNotNull(o["id"].str()), clean(requireNotNull(o["name"].str())),
        clean(o["computer"].str().orEmpty()), clean(o["root"].str().orEmpty()), o["pinned"].bool() == true,
        o["finishedAt"].long() != null, o["offline"].bool() == true, clean(o["goal"].str().orEmpty()), clean(o["instructions"].str().orEmpty()),
        o["folders"].arr().mapNotNull { it.str()?.let(clean) }, o["icon"].str(), o["colour"].str(), o["state"]["lastAt"].long() ?: o["updatedAt"].long() ?: 0)
    override suspend fun projects() = call("projects.list", p())["projects"].arr().map(::projectOf)
    override suspend fun project(id: String): ProjectContent {
        val o = call("projects.get", p("id" to id))
        return ProjectContent(projectOf(o["project"]), o["sessions"].arr().mapNotNull {
            ProjectMember(it["id"].str() ?: return@mapNotNull null, clean(it["title"].str() ?: "Untitled"),
                clean(it["status"].str().orEmpty()), clean(it["computer"].str().orEmpty()),
                (it["needsYou"]["cards"].long() ?: 0) + (it["needsYou"]["questions"].long() ?: 0) > 0)
        }, o["suggestions"].arr().mapNotNull { s -> clean(s["title"].str() ?: return@mapNotNull null) to clean(s["text"].str() ?: return@mapNotNull null) },
            o["looking"].bool() == true)
    }
    override suspend fun saveProject(before: ProjectInfo, after: ProjectInfo) {
        val patch = buildMap<String, JsonElement> {
            if (before.name != after.name) put("name", JsonPrimitive(after.name))
            if (before.goal != after.goal) put("goal", JsonPrimitive(after.goal.ifBlank { null }))
            if (before.instructions != after.instructions) put("instructions", JsonPrimitive(after.instructions.ifBlank { null }))
            if (before.colour != after.colour) put("colour", JsonPrimitive(after.colour))
            if (before.icon != after.icon) put("icon", JsonPrimitive(after.icon))
            if (before.folders != after.folders) put("folders", JsonArray(after.folders.map { JsonPrimitive(it) }))
            if (before.pinned != after.pinned) put("pinned", JsonPrimitive(after.pinned))
        }
        check(change("projects.edit", p("id" to before.id, "patch" to JsonObject(patch)))["ok"].bool() == true)
    }
    override suspend fun moveToProject(session: String, project: String?) {
        check(change("projects.moveSession", p("session" to session, "project" to JsonPrimitive(project)))["ok"].bool() == true)
    }
    override suspend fun openMember(project: String, session: String) {
        check(change("projects.openSession", p("project" to project, "session" to session))["ok"].bool() == true)
    }
    override suspend fun tellProject(id: String, text: String, message: String): Pair<Long, List<String>> {
        val o = change("projects.tell", p("id" to id, "text" to text, "clientMessageId" to message))
        return requireNotNull(o["told"].long()) to o["missed"].arr().map { m ->
            clean(listOfNotNull(m["title"].str(), m["environment"].str(), m["words"].str() ?: m["why"].str()).joinToString(" · "))
        }
    }
    override suspend fun notes() = call("coding.list", p())["projects"].arr().mapNotNull { row ->
        ProjectNote(row["project"].str() ?: return@mapNotNull null, clean(row["name"].str().orEmpty()), row["file"].str()?.let(clean),
            row["notes"].arr().mapNotNull { it.str()?.let(clean) })
    }
    override suspend fun note(project: String?, name: String?) =
        clean(requireNotNull(call("coding.get", p("project" to project, "note" to name))["text"].str()))
    override suspend fun saveNote(project: String?, name: String?, text: String?) {
        check(change("coding.set", p("project" to project, "note" to name, "text" to JsonPrimitive(text)))["ok"].bool() == true)
    }
    /** `browser.picture`. */
    suspend fun tabPicture(id: String, after: Long?, on: String?): TabStill? {
        val answer = try { call("browser.picture", p("id" to id, "after" to after, "computer" to on)) } catch (e: EngineRpcError) {
            // An engine that has no such call, or that says so of another environment, is told apart. Anything else (out of reach, a slip) passes: it is asked again.
            throw when (e.code) { -32004L -> TabGone(); -32601L, -32600L, -32602L, -32010L, -32001L -> TabPicturesNotOffered(); else -> e }
        }
        val image = answer["image"]
        if (image["number"].long() == null && answer["loading"].bool() == true) throw TabPageLoading()
        return TabStill(image["number"].long() ?: return null, java.util.Base64.getDecoder().decode(image["data"].str() ?: return null))
    }
    override suspend fun pointAt(tab: String, on: String?): PageReading {
        val o = call("browser.point", p("id" to tab, "computer" to on))
        fun number(e: JsonElement?) = requireNotNull((e as? JsonPrimitive)?.doubleOrNull)
        val width = number(o["width"]); val height = number(o["height"])
        require(width > 0 && height > 0)
        return PageReading(clean(o["title"].str().orEmpty()), clean(o["url"].str().orEmpty()), width, height,
            o["parts"].arr().map { PagePart(PageArea(number(it["x"]), number(it["y"]), number(it["width"]), number(it["height"])), it["kind"].str().orEmpty(), clean(it["name"].str().orEmpty())) },
            java.util.Base64.getDecoder().decode(requireNotNull(o["picture"]["data"].str())))
    }
    override suspend fun pointed(tab: String, of: PageChoice, on: String?): PartWords {
        val what = when (of) { is PageChoice.Part -> JsonPrimitive(of.index); is PageChoice.Marked -> p("x" to of.at.x, "y" to of.at.y, "width" to of.at.width, "height" to of.at.height) }
        val o = try { call("browser.point", p("id" to tab, "of" to what, "computer" to on)) } catch (e: EngineRpcError) {
            throw if ("The page has changed." in e.words) PageChanged() else e
        }
        return PartWords(requireNotNull(o["words"].str()), o["place"].str().orEmpty())
    }
    override suspend fun showAs(tab: String, stream: String, device: PageDevice?, on: String?) {
        check(change("browser.device", p("id" to tab, "stream" to stream, "device" to device?.let { p("kind" to it.kind.name, "width" to it.width, "height" to it.height) }, "computer" to on))["ok"].bool() == true)
    }
    private fun routineOf(o: JsonElement?) = CodingRoutine(requireNotNull(o["id"].str()), clean(requireNotNull(o["computer"].str())),
        clean(o["name"].str().orEmpty()), clean(o["schedule"].str().orEmpty()), clean(o["root"].str().orEmpty()),
        clean(o["backend"].str().orEmpty()), o["model"].str()?.let(clean), o["effort"].str()?.let(clean), paused = o["state"].str() == "paused",
        running = o["running"].str(), offline = o["offline"].bool() == true, next = o["nextRunAt"].long(), needsYou = o["needsYou"].bool() == true)
    override suspend fun routines(): CodingRoutines {
        val o = call("coderoutines.list", p())
        return CodingRoutines(o["routines"].arr().map(::routineOf), o["away"].arr().mapNotNull { it.str()?.let(clean) })
    }
    private fun routineKey(row: CodingRoutine) = p("computer" to row.computer, "id" to requireNotNull(row.id))
    override suspend fun routine(row: CodingRoutine): CodingRuns {
        val o = call("coderoutines.get", routineKey(row))
        return CodingRuns(routineOf(o["routine"]).copy(instructions = clean(requireNotNull(o["instructions"].str()))),
            o["runs"].arr().mapNotNull { r -> CodingRun(r["session"].str() ?: return@mapNotNull null, r["startedAt"].long() ?: 0,
                clean(r["outcome"].str().orEmpty()), r["summary"].str()?.let(clean)) })
    }
    override suspend fun saveRoutine(row: CodingRoutine) {
        val details = p("name" to row.name, "schedule" to row.schedule, "instructions" to row.instructions, "root" to row.root,
            "backend" to row.backend, "model" to if (row.id == null) row.model else JsonPrimitive(row.model),
            "effort" to if (row.id == null) row.effort else JsonPrimitive(row.effort))
        // Why one is refused (a schedule it can't read, a folder that isn't there) is the environment's own sentence.
        val answer = try {
            if (row.id == null) call("coderoutines.create", JsonObject(details + ("computer" to JsonPrimitive(row.computer))))
            else call("coderoutines.edit", p("computer" to row.computer, "id" to row.id, "patch" to details))
        } catch (e: EngineRpcError) { throw if (e.words.isBlank()) e else EnvironmentRefused(clean(e.words)) }
        check(answer["routine"]["id"].str() != null)
    }
    override suspend fun pauseRoutine(row: CodingRoutine, paused: Boolean) {
        val answer = change("coderoutines.edit", p("computer" to row.computer, "id" to row.id, "patch" to p("paused" to paused)))
        check(answer["routine"]["state"].str() == if (paused) "paused" else "active")
    }
    override suspend fun runRoutine(row: CodingRoutine) = requireNotNull(change("coderoutines.runNow", routineKey(row))["session"].str())
    override suspend fun openRun(computer: String, session: String) {
        check(change("coderoutines.openRun", p("computer" to computer, "session" to session))["ok"].bool() == true)
    }
    override suspend fun stopRoutine(row: CodingRoutine) { check(change("coderoutines.stop", routineKey(row))["ok"].bool() == true) }
    override suspend fun deleteRoutine(row: CodingRoutine) { check(change("coderoutines.delete", routineKey(row))["ok"].bool() == true) }

    override suspend fun search(query: String): HistoryHits {
        val o = call("session.search", p("query" to query, "limit" to 50))
        return HistoryHits(o["hits"].arr().mapNotNull { h -> HistoryHit(h["session"].str() ?: return@mapNotNull null,
            h["seq"].long(), clean(h["text"].str().orEmpty()), h["by"].str() == "person") }, o["reading"].bool() == true,
            o["cut"].bool() == true, o["away"].arr().mapNotNull { it.str()?.let(clean) })
    }
    override suspend fun archived(query: String, cursor: String?): OlderPage {
        val o = call("archive.list", p("query" to query, "limit" to 50, "cursor" to cursor))
        return OlderPage(o["sessions"].arr().mapNotNull { s -> OlderRow(s["id"].str() ?: return@mapNotNull null,
            clean(s["title"].str() ?: "Untitled"), clean(listOfNotNull(s["project"].str(), s["model"].str()).joinToString(" · "))) }, o["cursor"].str())
    }
    override suspend fun archivedMessages(id: String, cursor: String?): OlderPage {
        val o = call("archive.history", p("id" to id, "cursor" to cursor, "limit" to 60))
        return OlderPage(o["events"].arr().mapNotNull { e ->
            val role = when (e["type"].str()) { "user_message" -> "You"; "assistant_message" -> "Agent"
                "archive_omitted" -> "Message too large to show"; else -> return@mapNotNull null }
            OlderRow(e["seq"].long().toString(), role, clean(e["text"].str().orEmpty()))
        }, o["cursor"].str())
    }
    override suspend fun outside(): OutsideChoices {
        val o = call("agent.listOutside", p())
        return OutsideChoices(o["sessions"].arr().mapNotNull { s -> OlderRow(s["token"].str() ?: return@mapNotNull null,
            clean(s["title"].str().orEmpty()), clean(listOfNotNull(s["backend"].str(), s["folder"].str()).joinToString(" · "))) },
            o["failed"].arr().mapNotNull { it.str()?.let(clean) })
    }
    override suspend fun adopt(choice: String) = requireNotNull(change("agent.adoptOutside", p("token" to choice))["session"].str())
    private fun decimal(o: JsonElement?) = (o as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()?.takeIf { it.isFinite() }
    override suspend fun plans(computer: String?, opened: Boolean): PlansRead {
        val o = call("usage.plans", p("computer" to computer, "opened" to true.takeIf { opened }))
        fun read(rows: JsonElement?) = rows.arr().mapNotNull { r ->
            PlanAmount(clean(r["source"].str().orEmpty()), clean(r["plan"].str().orEmpty()), clean(r["window"].str().orEmpty()),
                decimal(r["usedPercent"]) ?: return@mapNotNull null, r["resetsAt"].long(), r["readAt"].long(), r["note"].str()?.let(clean))
        }
        return PlansRead(read(o["readings"]), read(o["last"]), o["unread"].arr().mapNotNull { it.str()?.let(clean) }, o["waits"].arr().mapNotNull { w ->
            PlanWait(clean(w["source"].str() ?: return@mapNotNull null), clean(w["computer"].str().orEmpty()), w["why"].str() ?: return@mapNotNull null, w["nextAt"].long())
        })
    }
    private fun amounts(rows: JsonElement?) = rows.arr().map { r ->
        TokenAmount(clean(r["key"].str() ?: r["model"].str() ?: r["source"].str().orEmpty()), r["inputTokens"].long() ?: 0,
            r["outputTokens"].long() ?: 0, decimal(r["costUsd"]), r["at"].long(),
            r["speed"].let { s -> s["answers"].long()?.let { AnswerSpeed(decimal(s["tokensPerSecond"]), s["firstWordMs"].long(), it) } }, decimal(r["reportedUsd"]), r["inPlan"].bool() == true)
    }
    override suspend fun usage(computer: String?, from: Long, to: Long, by: String, bot: String?, session: String?) =
        amounts(call("usage.summary", p("computer" to computer, "from" to from, "to" to to, "groupBy" to by, "bot" to bot, "session" to session,
            "timeZone" to java.util.TimeZone.getDefault().id.takeIf { by == "day" }))["groups"])
    override suspend fun usageRows(computer: String?, from: Long, to: Long, cursor: String?): UsagePage {
        val o = call("usage.rows", p("computer" to computer, "since" to from, "until" to to, "cursor" to cursor, "limit" to 50))
        return UsagePage(amounts(o["rows"]), o["next"].str())
    }
    override val terminalText = kotlinx.coroutines.flow.MutableStateFlow<Map<String, TerminalText>>(emptyMap())
    /** The size an agent's terminal has, whoever looks at it (core computers/agent-terminals.ts). */
    private val AGENTS_SIZE = 100 to 30
    /** The screen of each terminal this phone looks at, and the size it was given from here. */
    private val screens = mutableMapOf<String, TerminalScreen>()
    private val sizes = mutableMapOf<String, Pair<Int, Int>>()
    private fun screenOf(tab: String) = TerminalScreen(clean).also { s -> (sizes[tab] ?: AGENTS_SIZE).let { (cols, rows) -> s.resize(cols, rows) } }
    private fun shown(tab: String, screen: TerminalScreen, old: TerminalText, o: JsonElement?) {
        val look = screen.look()
        val exited = o["exited"].obj()
        val now = TerminalText(look.text, exited != null || old.ended, exited["code"].long() ?: old.exitCode, old.pipes || o["pipes"].bool() == true, look)
        terminalText.value = ((terminalText.value - tab).toList().takeLast(31) + (tab to now)).toMap()
        screens.keys.retainAll(terminalText.value.keys)
    }
    @Synchronized fun terminalEvent(o: JsonElement?) {
        val tab = o["terminalId"].str() ?: return
        val screen = screens.getOrPut(tab) { screenOf(tab) }
        screen.write(o["data"].str().orEmpty())
        shown(tab, screen, terminalText.value[tab] ?: TerminalText(), o)
    }
    /** Nothing of a terminal stays when the link ends: it is joined again. */
    @Synchronized fun forgetTerminals() { screens.clear(); terminalText.value = emptyMap() }
    override suspend fun openTerminal(id: String, computer: String, cols: Int, rows: Int) =
        requireNotNull(change("terminal.open", p("session" to id, "computer" to computer, "cols" to cols, "rows" to rows))["terminalId"].str()).also { sized(it, cols, rows) }
    /** Only a terminal opened from here takes this phone's size. */
    @Synchronized private fun sized(tab: String, cols: Int, rows: Int) { sizes[tab] = cols to rows; screens[tab]?.resize(cols, rows) }
    override suspend fun joinTerminal(id: String, tab: String) {
        val kept = call("terminal.join", p("session" to id, "terminalId" to tab))
        synchronized(this) {
            val screen = screenOf(tab).also { screens[tab] = it }
            screen.write(kept["data"].str().orEmpty())
            shown(tab, screen, TerminalText(), kept)
        }
    }
    override suspend fun pauseTerminal(id: String, tab: String) {
        call("terminal.join", p("session" to id, "terminalId" to tab, "watch" to false))
    }
    override suspend fun runLine(id: String, line: TerminalLine) = requireNotNull(change("terminal.runLine",
        p("session" to id, "seq" to line.seq, "at" to line.at, "line" to line.text))["terminalId"].str())
    override suspend fun writeTerminal(id: String, tab: String, text: String, paste: Boolean) {
        check(call("terminal.write", p("session" to id, "terminalId" to tab, "data" to text, "paste" to paste))["ok"].bool() == true)
    }
    override suspend fun resizeTerminal(id: String, tab: String, cols: Int, rows: Int) {
        check(call("terminal.resize", p("session" to id, "terminalId" to tab, "cols" to cols, "rows" to rows))["ok"].bool() == true)
        if (synchronized(this) { tab in sizes }) sized(tab, cols, rows)
    }
    override suspend fun closeTerminal(id: String, tab: String) {
        check(change("terminal.close", p("session" to id, "terminalId" to tab))["ok"].bool() == true)
        synchronized(this) { terminalText.value = terminalText.value - tab; screens.remove(tab); sizes.remove(tab) }
    }
    override suspend fun previews(id: String, callId: String, after: Long) =
        call("session.toolPreview", p("id" to id, "call" to callId, "after" to after))["items"].arr().take(8).mapNotNull { image ->
            val encoded = image["preview"].str()?.takeIf { it.length in 1..90000 } ?: return@mapNotNull null
            val bytes = runCatching { java.util.Base64.getDecoder().decode(encoded) }.getOrNull() ?: return@mapNotNull null
            PreviewImage(clean(image["name"].str().orEmpty()), bytes)
        }
    override suspend fun catalog(query: String) = call("plugin.index.search", p("query" to query, "limit" to 60))["entries"].arr().mapNotNull { item ->
        val id = item["id"].str() ?: return@mapNotNull null
        PluginListing(clean(Decode.text(item["name"]) ?: id), clean(Decode.text(item["description"]).orEmpty()),
            PluginSourceChoice.Indexed(id, item["index"].str() ?: return@mapNotNull null), id.takeIf { item["installed"].str() != null })
    }
    override suspend fun connectors(): List<PluginListing> {
        val o = call("plugin.connector.list", p())
        return o["parts"].arr().mapNotNull { item ->
            val plugin = item["plugin"].str() ?: return@mapNotNull null
            PluginListing(clean(item["name"].str().orEmpty()), clean(item["about"].str().orEmpty()),
                PluginSourceChoice.BuiltIn(plugin), plugin.takeIf { item["on"].bool() == true })
        } + o["connectors"].arr().mapNotNull { item ->
            val url = item["address"].str() ?: return@mapNotNull null
            PluginListing(clean(item["name"].str().orEmpty()), clean(item["about"].str().orEmpty()),
                PluginSourceChoice.Connector(url), item["plugin"].str())
        }
    }
    override suspend fun plugin(id: String): PluginInfo {
        val item = requireNotNull(call("plugin.get", p("id" to id))["plugin"].obj())
        return PluginInfo(clean(item["version"].str().orEmpty()), clean(Decode.text(item["description"]).orEmpty()),
            item["scope"].str().orEmpty(), item["pinned"].bool() == true, listOf("capabilities", "networkHosts", "helperPermissions").flatMap { item[it].arr() }.mapNotNull { it.str()?.let(clean) },
            item["computers"].obj().orEmpty().mapValues { (_, v) -> v.arr().mapNotNull { it.str() } }, item["place"].str())
    }
    private fun pluginResult(o: JsonElement?) = when {
        o["card"].str() != null || o["more"].arr().any { it["card"].str() != null } -> PluginResult.Card
        o["applied"].bool() == true || o["ok"].bool() == true || o["state"].str() == "running" -> PluginResult.Applied
        else -> PluginResult.Waiting
    }
    override suspend fun indexes() = call("plugin.index.list", p())["indexes"].arr().mapNotNull {
        val url = it["url"].str() ?: return@mapNotNull null
        PluginIndex(clean(it["name"].str() ?: java.net.URI(url).host.orEmpty()), url, it["error"].str()?.let(clean))
    }
    override suspend fun addIndex(url: String): PluginResult {
        check("indexApproval" in controls.value.features && validIndexAddress(url))
        return pluginResult(change("plugin.index.add", p("url" to url)))
    }
    override suspend fun removeIndex(url: String) = pluginResult(change("plugin.index.remove", p("url" to url, "card" to true)))
    override suspend fun install(source: PluginSourceChoice): PluginResult {
        val from = when (source) {
            is PluginSourceChoice.Indexed -> p("from" to "index", "id" to source.id, "index" to source.index)
            is PluginSourceChoice.Package -> p("from" to "npm", "name" to source.name)
            is PluginSourceChoice.BuiltIn -> p("from" to "part", "id" to source.id)
            is PluginSourceChoice.Connector -> p("from" to "wrap", "kind" to "mcp-url", "value" to source.address)
        }
        return pluginResult(change("plugin.install", p("source" to from)))
    }
    override suspend fun upgrades(): List<PluginUpgrade> {
        val result = call("plugin.update", p("list" to true))
        fun rows(key: String) = result[key].arr().mapNotNull {
            PluginUpgrade(it["id"].str() ?: return@mapNotNull null, clean(it["to"].str().orEmpty()), clean(it["why"].str().orEmpty()), failed = key == "failed")
        }
        return rows("offered") + rows("failed")
    }
    override suspend fun updatePlugin(id: String): PluginResult {
        val result = change("plugin.update", p("id" to id, "card" to true))
        if (result["updated"].arr().any { it["id"].str() == id }) return PluginResult.Applied
        val failed = result["failed"].arr().firstOrNull { it["id"].str() == id }
        val offer = result["offered"].arr().firstOrNull { it["id"].str() == id }
        val why = (failed ?: offer)["why"].str()
        if (failed == null && why?.endsWith("waiting for your yes on its card") == true) return PluginResult.Card
        if (!why.isNullOrBlank()) throw EnvironmentRefused(clean(why))
        return PluginResult.Waiting
    }
    override suspend fun pinPlugin(id: String, pinned: Boolean) = pluginResult(change("plugin.pin", p("id" to id, "pinned" to pinned)))
    override suspend fun pluginScope(id: String, scope: String?) = pluginResult(change("plugin.setScope", p("id" to id, "scope" to JsonPrimitive(scope))))
    override suspend fun pluginPlace(id: String, place: String) = pluginResult(change("plugin.setPlace", p("id" to id, "place" to place)))
    override suspend fun pluginComputers(id: String, target: String, computers: List<String>) = pluginResult(change("plugin.setComputers",
        p("id" to id, "target" to target, "computers" to JsonArray(computers.map { JsonPrimitive(it) }))))
    override suspend fun optOut(id: String, computer: String, out: Boolean) =
        pluginResult(change("plugin.setOptedOut", p("id" to id, "computer" to computer, "out" to out)))
    override suspend fun signOut(id: String, index: Int) =
        pluginResult(change("plugin.auth.signOut", p("id" to id, "index" to index, "card" to true)))
    override suspend fun connectorSignIn(id: String, plugin: String) {
        check(change("session.connectorSignIn", p("id" to id, "plugin" to plugin))["ok"].bool() == true)
    }
    override suspend fun resend(id: String): Long {
        check(controls.value.features.isNotEmpty())
        return requireNotNull(change("session.resend", p("session" to id))["seq"].long())
    }
    override suspend fun findFiles(id: String, query: String, mode: FileSearchMode, cursor: String?): FileSearchPage {
        check("fileSearch" in controls.value.features)
        val o = call("session.findFiles", p("id" to id, "query" to query, "mode" to mode.wire, "cursor" to cursor, "limit" to 30))
        val hits = requireNotNull(o["hits"] as? JsonArray).mapNotNull { item ->
            val path = item["path"].str() ?: return@mapNotNull null
            if (path.length > 4096 || path.split('/').any { runCatching { childPath("", it) }.isFailure }) return@mapNotNull null
            FolderHit(path, item["folder"].bool() == true, item["line"].long()?.takeIf { it in 1..Int.MAX_VALUE.toLong() }?.toInt(),
                item["text"].str()?.let(clean))
        }
        return FileSearchPage(hits, o["cut"].bool() == true, o["next"].str())
    }
    override suspend fun createFile(name: String, kind: NewLibraryFile): CreatedFile {
        check("libraryCreate" in controls.value.features)
        val o = change("library.create", p("name" to name, "extension" to kind.extension))
        return CreatedFile(requireNotNull(o["id"].str()), clean(requireNotNull(o["name"].str())))
    }
    private fun folder(o: JsonElement?): CodeFolder? {
        val root = o["root"].str() ?: return null
        return CodeFolder(root, clean(o["name"].str() ?: root), o["branch"].str()?.let(clean))
    }
    private fun branchesOf(o: JsonElement?) = o["branches"].arr().mapNotNull { b ->
        val id = b["name"].str() ?: return@mapNotNull null
        CodeBranch(id, clean(id), b["elsewhere"].bool() == true, b["remote"].bool() == true)
    }
    override suspend fun folders(computer: String, root: String?): FolderList {
        val o = call("agent.folders", p("computer" to computer, "root" to root))
        val git = o["git"]
        return FolderList(requireNotNull(folder(o)).copy(branch = git["branch"].str()?.let(clean)), o["parent"].str(),
            o["folders"].arr().mapNotNull(::folder), o["more"].bool() == true, git["repository"].str()?.let(clean), branchesOf(git))
    }
    override suspend fun repositories(computer: String, refresh: Boolean): Repositories {
        val o = call("agent.repositories", p("computer" to computer, "refresh" to refresh))
        return Repositories(o["signedIn"].bool() == true, o["repositories"].arr().mapNotNull {
            Repository(it["repo"].str() ?: return@mapNotNull null, it["root"].str(), it["private"].bool() == true)
        }, o["more"].bool() == true)
    }
    override suspend fun cloneRepo(computer: String, repo: String) =
        requireNotNull(change("agent.clone", p("computer" to computer, "repo" to repo))["clone"].str())
    override suspend fun cloneStatus(computer: String, clone: String): CloneStatus {
        val o = call("agent.cloneStatus", p("computer" to computer, "clone" to clone))
        return when (o["state"].str()) {
            "running" -> CloneStatus.Running(clean(o["step"].str().orEmpty()), o["percent"].long()?.toInt())
            "done" -> CloneStatus.Done(requireNotNull(folder(o["folder"])))
            "failed" -> CloneStatus.Failed(clean(o["why"].str() ?: "Couldn't clone this repository."))
            "stopped" -> CloneStatus.Stopped
            else -> error("Unknown clone state")
        }
    }
    override suspend fun stopClone(computer: String, clone: String) {
        check(change("agent.cloneStop", p("computer" to computer, "clone" to clone))["ok"].bool() == true)
    }
    suspend fun startWorktree(request: StartRequest): String {
        require(!request.chat)
        val o = call("agent.start", p("backend" to request.backend, "computer" to request.computer, "root" to request.root,
            "model" to request.model, "effort" to request.effort, "projectName" to request.projectName,
            "worktree" to p("base" to requireNotNull(request.worktree).base)))
        val id = requireNotNull(o["session"].str()?.takeIf { it.isNotBlank() })
        o["note"].str()?.takeIf { it.isNotBlank() }?.let { throw StartedElsewhere(id, clean(it)) }
        return id
    }

    /** Follows a session live (its events come as the core's `SessionEvent`s); with `since`, the ones after it come first. */
    suspend fun sessionAttach(id: String, since: Long?) { call("session.attach", p("id" to id, "since" to since)) }
    suspend fun sessionDetach(id: String) { call("session.detach", p("id" to id)) }
    /** What a coding session's message box can do now; how full its context is only colours a hint, so without it the box is whole. */
    suspend fun messageBox(id: String): MessageBox {
        val o = call("session.offers", p("id" to id))
        val compacts = o["compacts"].bool() == true
        return MessageBox(
            changesFolder = o["changesFolder"].bool() == true,
            many = o["manyAgents"]["on"].bool()?.let { AgentGroup(it, o["manyAgents"]["atOnce"].long()?.toInt() ?: 1, o["manyAgents"]["helpers"].bool() == true) },
            style = o["style"]["now"].str(),
            styles = o["style"]["list"].arr().mapNotNull { item ->
                val name = item["name"].str() ?: return@mapNotNull null
                StyleOption(name, clean(name), clean(Decode.text(item["description"]).orEmpty()))
            },
            auto = size(o["compactAt"]["auto"]), compactAt = o["compactAt"]["size"].long(),
            sizes = o["compactAt"]["sizes"].arr().mapNotNull(::size),
            joins = o["joins"].bool() == true, compacts = compacts, sideChats = o["sideChats"].bool() == true,
            commands = o["commands"].arr().mapNotNull { c ->
                val name = c["name"].str()?.ifBlank { null } ?: return@mapNotNull null
                MessageBox.Command(name, clean(Decode.text(c["description"]) ?: ""), Decode.text(c["hint"])?.let(clean), c["kind"].str() == "skill")
            },
            folders = o["folders"]?.let { l -> l.arr().mapNotNull { it.str() } },
            waiting = o["waiting"].arr().mapNotNull { w ->
                MessageBox.Waiting(w["seq"].long() ?: return@mapNotNull null, w["text"].str() ?: "", (w["images"].long() ?: 0).toInt(), (w["files"].long() ?: 0).toInt())
            },
            used = if (!compacts) null else try { (call("session.context", p("id" to id))["used"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull() }
                catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null },
        )
    }
    /** What a bot remembers, read only. */
    suspend fun memory(bot: String): List<BotMemoryFile> = call("memory.list", p("bot" to bot))["entries"].arr().take(500).mapNotNull { e ->
        BotMemoryFile(e["path"].str() ?: return@mapNotNull null, e["modifiedAt"].long() ?: 0)
    }
    suspend fun memoryText(bot: String, path: String): String = clean(call("memory.read", p("bot" to bot, "path" to path))["text"].str().orEmpty().take(100_000))
    suspend fun act(id: String, act: BoxAct): String? = when (act) {
        is BoxAct.TakeBack -> call("session.takeBack", p("id" to id, "seq" to act.seq))["text"].str()
        is BoxAct.SendNow -> { call("session.sendWaiting", p("id" to id, "seq" to act.seq)); null }
        BoxAct.Compact -> { call("session.compact", p("id" to id)); null }
        BoxAct.SideChat -> call("session.sideChat", p("id" to id))["id"].str()
        is BoxAct.Anew -> call("session.branch", p("id" to id, "place" to "folder", "instead" to act.seq))["id"].str()
        is BoxAct.Branch -> call("session.branch", p("id" to id, "place" to act.place.name, "seq" to act.seq))["id"].str()
        is BoxAct.Folder -> { call(if (act.on) "session.addFolder" else "session.removeFolder", p("id" to id, "folder" to act.path)); null }
    }

    suspend fun moveStand(id: String): MoveStand? {
        val o = call("session.moveStatus", p("id" to id))
        val said = o["state"].str() ?: return null
        val state = MoveStand.State.entries.firstOrNull { it.name == said } ?: return null
        return MoveStand(state, clean(o["computer"].str() ?: return null), o["asking"].bool() == true, o["agent"].str(), o["note"].str()?.let(clean), o["place"].str()?.let(clean),
            o["worktree"].bool() == true, o["size"].long(), o["free"].long(),
            o["things"].arr().mapNotNull { t ->
                MoveStand.Thing(t["id"].str() ?: return@mapNotNull null, clean(t["name"].str() ?: return@mapNotNull null), t["kind"].str() ?: "file", t["size"].long() ?: 0, t["by"].str().orEmpty(),
                    t["why"].str()?.let(clean), t["where"].str()?.let(clean), t["ticked"].bool() == true)
            },
            o["step"].str(), o["percent"].long()?.toInt(), o["copy"].str(), o["root"].str()?.let(clean), o["why"].str()?.let(clean), o["left"].arr().mapNotNull { it.str()?.let(clean) })
    }
    suspend fun move(id: String, act: MoveAct): String? = when (act) {
        is MoveAct.Begin -> { call("session.move", if (act.asks) p("id" to id, "computer" to act.to) else p("id" to id, "computer" to act.to, "ask" to false)); null }
        is MoveAct.Go -> { call("session.moveGo", JsonObject(mapOf("id" to JsonPrimitive(id), "take" to JsonArray(act.take.map(::JsonPrimitive))))); null }
        MoveAct.Stop -> { call("session.moveStop", p("id" to id)); null }
        MoveAct.Copy -> call("session.moveCopy", p("id" to id))["id"].str()
    }

    /** Extra canvas fields the shared session row does not carry. Never read conversation text for a line. */
    suspend fun organizeSession(id: String, edit: SessionEdit) {
        val field = when (edit) {
            is SessionEdit.Label -> "label" to JsonPrimitive(edit.value)
            is SessionEdit.Transcript -> "transcript" to JsonPrimitive(edit.value)
            SessionEdit.Unread -> "unread" to JsonPrimitive(true)
            is SessionEdit.Title -> "title" to JsonPrimitive(edit.value.trim())
            is SessionEdit.Pinned -> "pinned" to JsonPrimitive(edit.value)
            is SessionEdit.Archived -> "archived" to JsonPrimitive(edit.value)
            is SessionEdit.Under -> "under" to JsonPrimitive(edit.session)
        }
        val payload = JsonObject(mapOf("id" to JsonPrimitive(id), "edit" to JsonObject(mapOf(field))))
        check(call("session.organize", payload)["ok"].bool() == true)
    }

    suspend fun sessionOptions(id: String): SessionOptions {
        val shown = call("session.get", p("id" to id))["session"]
        val items = call("session.connectors", p("id" to id))["items"].arr().mapNotNull { item ->
            val plugin = item["plugin"].str() ?: return@mapNotNull null
            SessionConnector(plugin, clean(Decode.text(item["name"]) ?: plugin), item["off"].bool() != true,
                item["needSignIn"].bool() == true && item["canSignIn"].bool() == true,
                item["pages"].arr().mapNotNull page@{ p ->
                    SessionPage(p["id"].str() ?: return@page null, clean(p["name"].str() ?: return@page null))
                })
        }
        return SessionOptions(shown["awake"].bool() == true, items)
    }

    suspend fun setSessionOption(id: String, change: SessionOption) {
        val fields = when (change) {
            is SessionOption.Awake -> mapOf("on" to JsonPrimitive(change.on))
            is SessionOption.Connector -> mapOf("plugin" to JsonPrimitive(change.id), "on" to JsonPrimitive(change.on))
        }
        val method = if (change is SessionOption.Awake) "session.keepAwake" else "session.setPlugin"
        check(call(method, JsonObject(mapOf("id" to JsonPrimitive(id)) + fields))["ok"].bool() == true)
    }

    suspend fun work(id: String): SessionWork {
        val result = call("session.tasks", p("id" to id))
        val rows = (result["tasks"] as? JsonArray ?: error("No task list")).mapNotNull { t ->
            WorkRow(t["id"].str() ?: return@mapNotNull null, t["kind"].str() ?: return@mapNotNull null,
                clean(t["title"].str() ?: return@mapNotNull null), t["state"].str() ?: return@mapNotNull null,
                t["startedAt"].long() ?: return@mapNotNull null, t["endedAt"].long(), t["failed"].long()?.toInt() ?: 0,
                t["canStop"].bool() == true, t["session"].str(), t["step"].str(), t["note"].str()?.let(clean), t["of"].str(),
                t["steps"].bool() == true, t["output"].bool() == true, t["connector"].bool() == true,
                t["many"]?.let { WorkRow.Group(it["running"].long()?.toInt() ?: 0, it["finished"].long()?.toInt() ?: 0) },
                t["server"]?.let { WorkRow.Server(clean(it["url"].str() ?: return@let null),
                    clean(it["computer"].str() ?: return@let null), it["inside"].bool() == true) })
        }
        return SessionWork(rows, requireNotNull(result["running"].long()).toInt(), requireNotNull(result["finished"].long()).toInt())
    }

    suspend fun taskPrint(id: String, task: String): TaskPrint {
        val o = call("session.taskOutput", p("id" to id, "task" to task))
        return TaskPrint(o["command"].str()?.let(clean), clean(requireNotNull(o["text"].str())), o["cut"].bool() == true)
    }
    suspend fun taskSteps(id: String, task: String): TaskSteps {
        val o = call("session.taskSteps", p("id" to id, "task" to task, "limit" to 200))
        return TaskSteps(o["steps"].arr().mapNotNull { t ->
            TaskSteps.Step(clean(t["title"].str() ?: return@mapNotNull null), clean(t["state"].str() ?: return@mapNotNull null))
        }, o["more"].long()?.toInt() ?: 0)
    }
    suspend fun labels(id: String, of: List<String>, make: Boolean): WorkLabels {
        val params = p("id" to id, "make" to true.takeIf { make }) + ("of" to JsonArray(of.map { JsonPrimitive(it) }))
        val o = call("session.labels", JsonObject(params))
        return WorkLabels(o["labels"].arr().mapNotNull { l ->
            (l["of"].str() ?: return@mapNotNull null) to clean(l["label"].str() ?: return@mapNotNull null)
        }.toMap(), o["making"].arr().mapNotNull { it.str() })
    }
    suspend fun stopTask(id: String, task: String?): Int =
        requireNotNull(change("session.stopTask", p("id" to id, "task" to task))["stopped"].long()).toInt()
    suspend fun clearTasks(id: String) { change("session.clearTasks", p("id" to id)) }
    suspend fun putAway(id: String, card: String) { change("session.putAway", p("id" to id, "card" to card)) }
    suspend fun answerProposal(id: String, proposal: String, start: Boolean): String? =
        change("session.answerProposal", p("id" to id, "proposal" to proposal, "start" to start))["session"].str()
    suspend fun pins(id: String): List<AnswerPin> = (call("session.pins", p("id" to id))["pins"] as JsonArray).mapNotNull {
        AnswerPin(it["seq"].long() ?: return@mapNotNull null, clean(it["text"].str() ?: return@mapNotNull null))
    }
    suspend fun pin(id: String, seq: Long, on: Boolean) { change("session.pin", p("id" to id, "seq" to seq, "on" to on)) }
    suspend fun outputs(id: String): SessionOutputs {
        val o = call("session.outputs", p("id" to id, "limit" to 100))
        return SessionOutputs((o["items"] as JsonArray).mapNotNull {
            SessionOutputs.Item(it["id"].str() ?: return@mapNotNull null, clean(it["name"].str() ?: return@mapNotNull null),
                it["kind"].str() ?: return@mapNotNull null)
        }, o["more"].long()?.toInt() ?: 0, o["away"].str()?.let(clean))
    }

    suspend fun sessionChanges(id: String) = compare(id, null, null)
    override suspend fun compare(id: String, base: String?, target: String?): SessionChanges {
        val result = call("session.diff", p("id" to id, "base" to base, "target" to target))
        require(result["files"] is JsonArray)
        return SessionChanges(result["files"].arr().map { file ->
            val lines = patchLines(file)
            FileChange(clean(requireNotNull(file["path"].str())), clean(file["status"].str().orEmpty()),
                file["added"].long()?.toInt() ?: 0, file["removed"].long()?.toInt() ?: 0, lines,
                file["from"].str()?.let(clean), file["binary"].bool() == true, file["tooLarge"].bool() == true,
                file["mark"].str(), file["seen"].bool() == true, requireNotNull(file["path"].str()))
        }, result["notice"].str()?.let(clean), result["base"].str(), result["bases"].arr().mapNotNull { it.str() },
            result["target"].str(), result["targets"].arr().mapNotNull { it.str() })
    }

    suspend fun saveFile(id: String, path: String, bytes: ByteArray, was: FileStamp?): FileSaved {
        // Why it is refused (the folder's own environment may allow no change at its level) is the environment's own sentence.
        val o = try {
            call("session.saveFile", p("id" to id, "path" to path, "data" to java.util.Base64.getEncoder().encodeToString(bytes),
                "was" to was?.let { p("size" to it.size, "modified" to it.modified) }))
        } catch (e: EngineRpcError) { throw if (e.words.isBlank()) e else EnvironmentRefused(clean(e.words)) }
        // It may still wait for the person's answer to a card there, and be written after it.
        catch (_: CoreException.Timeout) { return FileSaved.Unanswered }
        return if (o["saved"].bool() == true) FileSaved.Yes(FileStamp(requireNotNull(o["size"].long()), requireNotNull(o["modified"].long())))
            else FileSaved.Not(gone = when (o["why"].str()) { "gone" -> true; "changed" -> false; else -> error("not saved") })
    }
    suspend fun sessionFiles(id: String, path: String, offset: Long): SessionFilePage {
        val result = call("session.files", p("id" to id, "path" to path, "offset" to offset))
        val entries = (result["entries"] as? JsonArray)?.mapNotNull { item ->
            val name = item["name"].str() ?: return@mapNotNull null
            if (clean(name) != name || runCatching { childPath(path, name) }.isFailure) return@mapNotNull null
            FolderItem(name, item["folder"].bool() ?: return@mapNotNull null)
        }
        val bytes = result["data"].str()?.let {
            require(it.length <= 700000)
            java.util.Base64.getDecoder().decode(it)
        }
        return SessionFilePage(entries, bytes, result["next"].long(), result["size"].long(), result["modified"].long())
    }

    suspend fun codeDirectory(): CodeDirectory {
        suspend fun read(method: String): JsonElement? = try { call(method, p()) }
            catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
        val computers = read("computer.list")["computers"].arr().mapNotNull { item ->
            val name = item["name"].str()?.let(clean) ?: return@mapNotNull null
            CodeEnvironment(name, item["state"].str())
        }
        val details = read("session.list")["sessions"].arr().mapNotNull { item ->
            val id = item["id"].str() ?: return@mapNotNull null
            val starter = item["startedBy"]
            val kind = starter["kind"].str()
            val parent = if (kind == "bot") starter["bot"].str() else starter["session"].str()
            val agents = item["subagents"].arr().mapNotNull agent@{ agent ->
                AgentRow(agent["id"].str() ?: return@agent null, clean(agent["name"].str().orEmpty()),
                    clean(agent["state"].str() ?: return@agent null), agent["model"].str()?.let(clean))
            }
            id to SessionDetail(kind, parent, item["effort"].str()?.let(clean), agents, info(item), item["prs"].arr().mapNotNull(::pr))
        }.toMap()
        val pairs = read("session.links")["pairs"]
        val edges = pairs.arr().mapNotNull { item ->
            val from = item["from"]["session"].str() ?: return@mapNotNull null
            val target = item["to"]["session"].str() ?: return@mapNotNull null
            from to target
        }
        return CodeDirectory(computers, details, edges, linksAvailable = pairs is JsonArray)
    }

    suspend fun routines(bot: String): RoutineListing {
        val answer = call("routine.list", p("bot" to bot))
        val listed = answer["routines"] as? JsonArray
            ?: throw IllegalStateException("Routines unavailable")
        return RoutineListing(listed.mapNotNull { item ->
            if (item["bot"].str() != bot) return@mapNotNull null
            PhoneRoutine(item["id"].str() ?: return@mapNotNull null, bot,
                clean(item["name"].str() ?: return@mapNotNull null),
                clean(item["state"].str() ?: return@mapNotNull null),
                item["triggers"].arr().mapNotNull { it["summary"].str()?.let(clean) },
                item["nextRunAt"].long(), item["pausedWhy"].str()?.let(clean), item["lastRunAt"].long(),
                item["triggers"].arr().firstOrNull { it["type"].str() == "schedule" }?.get("summary").str()?.let(clean),
                item["lately"]["runs"].long()?.toInt(), item["lately"]["brought"].long()?.toInt(),
                item["once"].bool() == true, RoutineThread.of(item["thread"].str()), item["zone"].str()?.let(clean),
                item["triggers"].arr().singleOrNull()?.get("type").str(), item["computer"].str()?.let(clean),
                item["made"]["by"].str(), item["made"]["at"].long())
        }, answer["away"].arr().mapNotNull { it.str()?.let(clean) })
    }

    suspend fun botActivity(kind: String = "bots") = call("activity.list", p("kind" to kind))["activity"].arr().take(4096).mapNotNull { Decode.activity(it, kind) }
    suspend fun devices(): List<Decode.Device> = Decode.devices(call("device.list", p()), clean)
    /** Each bot's stored model (`bot.records`: as it was asked for; absent when none was), by id. */
    suspend fun botStoredModels(): Map<String, String?> =
        call("bot.records", p())["bots"].arr().mapNotNull { b -> b["id"].str()?.let { id -> id to b["model"].str() } }.toMap()

    /** The option that resolved a card (`card.get`'s `option`), when the engine names one: an id, never drawn. */
    suspend fun cardResolvedOption(id: String): String? =
        call("card.get", p("id" to id))["option"].str()?.takeIf { it.length <= 64 && it.all { c -> c.isLetterOrDigit() || c == '_' || c == '-' || c == '.' } }

    suspend fun selfComputerName(): String? =
        call("computer.list", p())["computers"].arr().firstOrNull { it["link"].str() == "self" }?.get("name").str()?.let(clean)
}

/** A single voice transport. The connection is captured at creation, never looked up from a session ID. */
internal class TalkCalls(private val send: suspend (String, JsonObject) -> JsonElement?) : PhoneTalk {
    private fun talk(id: String) = JsonObject(mapOf("id" to JsonPrimitive(id)))
    override suspend fun ready(): TalkReady {
        val o = send("talk.phoneReady", JsonObject(emptyMap()))
        return TalkReady(o["on"].bool() == true, o["available"].bool() == true)
    }
    override suspend fun open(session: String): OpenTalk {
        val o = send("talk.phoneOpen", JsonObject(mapOf("session" to JsonPrimitive(session))))
        return OpenTalk(requireNotNull(o["id"].str()), requireNotNull(o["rate"].long()).toInt(), requireNotNull(o["until"].long()))
    }
    override suspend fun write(id: String, pcm: ByteArray) {
        require(pcm.size in 2..PhoneTalk.MAX_BYTES && pcm.size % 2 == 0)
        val data = java.util.Base64.getEncoder().encodeToString(pcm)
        val reply = send("talk.phoneWrite", JsonObject(talk(id) + ("pcm" to JsonPrimitive(data))))
        check(reply["ok"].bool() == true)
    }
    override suspend fun read(id: String): TalkAudio {
        val o = requireNotNull(send("talk.phoneRead", talk(id)).obj())
        val bytes = o["pcm"].str()?.let { java.util.Base64.getDecoder().decode(it) }
        check(bytes == null || bytes.size % 2 == 0)
        return TalkAudio(bytes, o["cut"].bool() == true, o["ended"].bool() == true)
    }
    override suspend fun end(id: String) { check(send("talk.phoneEnd", talk(id))["ok"].bool() == true) }
}
