package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.Sealed
import com.waifucave.moss.phone.ui.phoneText
import kotlinx.coroutines.CancellationException
import org.json.JSONObject
import java.util.UUID

/**
 * A bot's routines on the phone: run now, pause, resume and edit, each the engine's own call. An environment whose MOSS doesn't take them
 * from a phone yet ([asks]) is asked through its bot instead, as an ordinary message. The iPhone's `RoutinesModel`.
 */
class RoutinesModel(val bot: Bot, internal val client: EngineClient) {
    var routines by mutableStateOf<List<PhoneRoutine>?>(null)
        private set
    /** Which environments couldn't be asked, as the page says it. */
    var away by mutableStateOf<String?>(null)
        private set
    var failed by mutableStateOf(false)
        private set
    /** The routine a change is on its way for. */
    var busy by mutableStateOf<String?>(null)
        private set
    /** What came of the last press, beside its routine. */
    var notes by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var asks by mutableStateOf(false)
        private set
    /** Why a new one wasn't made whose form was closed while it was checked. */
    var notMade by mutableStateOf<String?>(null)
        private set
    internal fun made(name: String, why: String?) { notMade = why?.let { phoneText("{0}: {1}", name, it) } }
    internal val place get() = bot.computer?.let(Sealed::visible) ?: "your environment"

    suspend fun load() {
        failed = false
        try {
            val listed = client.routines(bot.id)
            routines = listed.routines.filter { it.bot == bot.id }
            away = listed.awayWords
        }
        catch (e: CancellationException) { throw e } catch (_: Exception) { failed = true; routines = null }
    }
    suspend fun run(r: PhoneRoutine) {
        if (change(r) { client.host(HostCalls.runRoutine(r.id)) }) notes = notes + (r.id to "Running now. ${bot.name} tells you when it's done.")
    }
    suspend fun pause(r: PhoneRoutine, paused: Boolean) { change(r) { keep(client.host(HostCalls.editRoutine(r.id, bot.id, RoutinePatch(paused = paused)))) } }
    /** It goes for good: its file and its list of runs. */
    suspend fun remove(r: PhoneRoutine) { if (change(r) { client.host(HostCalls.removeRoutine(r.id, bot.id)) }) routines = routines?.filter { it.id != r.id } }

    private suspend fun change(r: PhoneRoutine, call: suspend () -> Unit): Boolean {
        if (busy != null) return false
        busy = r.id; notes = notes - r.id
        try { call(); return true }
        catch (e: CancellationException) { throw e }
        catch (_: HostSettingsNotOffered) { asks = true; notes = notes + (r.id to "Update MOSS on $place to do this here. Until then, ask ${bot.name}.") }
        catch (e: SettingsRefused) { notes = notes + (r.id to Sealed.visible(e.words)) }
        catch (_: Exception) { notes = notes + (r.id to "That didn't go through. Refresh to see how it stands, then try again.") }
        finally { busy = null }
        return false
    }
    internal fun keep(r: PhoneRoutine) { if (r.bot == bot.id) routines = routines?.map { if (it.id == r.id) r else it } }
    internal fun add(r: PhoneRoutine) { if (r.bot == bot.id) routines = routines.orEmpty().filter { it.id != r.id } + r }
    internal fun mustAsk() { asks = true }
    /** The form of a change that is still checked was closed: its routine says so, and then what came of it. */
    internal fun checks(id: String) { if (busy == null) busy = id; notes = notes + (id to "Checking the change.") }
    internal fun checked(id: String, why: String?) { if (busy == id) busy = null; notes = if (why == null) notes - id else notes + (id to why) }

    /** The bot is asked in its own conversation; true once the message is sent. */
    suspend fun ask(r: PhoneRoutine, what: String): Boolean {
        if (busy != null || r.bot != bot.id) return false
        busy = r.id
        val name = JSONObject.quote(Sealed.visible(r.name))
        try {
            client.send(bot.mainSession, if (what == "run") "Please run the routine named $name now." else "Please $what the routine named $name.", UUID.randomUUID().toString())
            return true
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { notes = notes + (r.id to "Couldn't send the request."); return false }
        finally { busy = null }
    }
}

/**
 * One routine being edited. Its words are read from its file first, so a save never writes over what the person couldn't see, and only
 * what they changed is sent.
 */
class RoutineEditModel(first: PhoneRoutine, private val list: RoutinesModel) {
    /** Made by hand: it has no file yet. */
    val isNew: Boolean = first.id.isEmpty()
    /** The bot it is of. */
    val bot: Bot get() = list.bot
    enum class Form(val title: String) { at("At a time"), every("Every"), once("Once"), written("Written") }
    var routine by mutableStateOf(first)
        private set
    var name by mutableStateOf(first.name)
    var form by mutableStateOf(Form.at)
    var hour by mutableIntStateOf(9)
    var minute by mutableIntStateOf(0)
    var days by mutableStateOf(RoutineSchedule.EVERY_DAY)
    var count by mutableIntStateOf(1)
    var unit by mutableStateOf(RoutineSchedule.Unit.hours)
    var moment by mutableStateOf(System.currentTimeMillis() / 60_000 * 60_000 + 3_600_000)
    var line by mutableStateOf("")
    var instructions by mutableStateOf("")
    /** Where it runs; null where its environment has no choice of it. */
    var thread by mutableStateOf(first.thread)
    var loaded by mutableStateOf<String?>(null)
        private set
    var why by mutableStateOf<String?>(null)
        private set
    var saving by mutableStateOf(false)
        private set
    /** What starts it, where that is a plugin's trigger, and what the person has in its fields. */
    var trigger by mutableStateOf<RoutineTrigger?>(null)
        private set
    var values by mutableStateOf<Map<String, String>>(emptyMap())
    /** Where a service calls to start it, for one that is started so. */
    var webhook by mutableStateOf<RoutineAddress?>(null)
        private set
    /** Its plugin looks whether the changed trigger can work, which can take two minutes. */
    var checking by mutableStateOf(false)
        private set
    private var closed = false
    /** What can start one beside a time, where the bot runs. None where that can't be read, as from an older MOSS: a time is all there is then. */
    var starts by mutableStateOf<List<RoutineStart>>(emptyList())
        private set
    /** The environment they are of. */
    var startsOn by mutableStateOf<String?>(null)
        private set
    /** What starts a new one: a time, or the type of one of [starts]. */
    var kind by mutableStateOf(TIME)
        private set
    /** What was typed for each kind: it is there again when the person comes back to it. */
    private val drafts = mutableMapOf<String, Map<String, String>>()

    init { first.schedule?.let { take(RoutineSchedule.of(it)) } }
    private fun take(s: RoutineSchedule) {
        line = s.spec
        when (s) {
            is RoutineSchedule.At -> { form = Form.at; hour = s.hour; minute = s.minute; days = s.days }
            is RoutineSchedule.Every -> { form = Form.every; count = s.count; unit = s.unit }
            is RoutineSchedule.Once -> { form = Form.once; moment = s.at }
            is RoutineSchedule.Written -> form = Form.written
        }
    }

    suspend fun load() {
        why = null
        if (isNew) { loaded = ""; list.made("", null); look(); return }
        try {
            val got = list.client.host(HostCalls.routine(routine.id, list.bot.id))
            // The file may have changed since the list was read: what stands there now is what is edited.
            if (got.routine.name != routine.name) name = got.routine.name
            if (got.routine.schedule != routine.schedule) got.routine.schedule?.let { take(RoutineSchedule.of(it)) }
            if (got.routine.thread != routine.thread) thread = got.routine.thread
            routine = got.routine; list.keep(got.routine)
            instructions = got.instructions.trim('\n', '\r'); loaded = instructions
            webhook = got.webhook; trigger = got.trigger; values = got.trigger?.shown.orEmpty()
        } catch (e: CancellationException) { throw e }
        catch (_: HostSettingsNotOffered) { list.mustAsk(); why = "Update MOSS on ${list.place} to edit a routine here. Until then, ask ${list.bot.name}." }
        catch (e: SettingsRefused) { why = Sealed.visible(e.words) }
        catch (_: Exception) { why = "Couldn't read this routine." }
        if (loaded != null && routine.schedule == null) look()
    }

    /** Reads what can start one, and reads it again: a service may have been connected meanwhile. What can't be read leaves what was read before. */
    suspend fun look() {
        val got = try { list.client.host(HostCalls.routineStarts(list.bot.id)) } catch (e: CancellationException) { throw e } catch (_: Exception) { return }
        startsOn = got.computer; starts = got.starts
        takeStart()
    }
    /** Another thing starts it; what was typed for the one before is kept. */
    fun start(next: String) {
        if (!isNew || saving || next == kind) return
        drafts[kind] = values
        kind = next; values = drafts[next].orEmpty(); why = null
        takeStart()
    }
    private val start get() = starts.firstOrNull { it.type == kind }
    private fun takeStart() { if (isNew) trigger = start?.let { RoutineTrigger(it.type, it.title, emptyMap(), it.form) } }
    /** What was chosen can't start one there any more. */
    val missing: Boolean get() = isNew && kind != TIME && start == null
    /** The service that has to be connected first. (A routine on another environment than its bot is no matter of the bot's.) */
    val connect: RoutineStart.Connect? get() = when {
        isNew -> start?.connect
        routine.trigger == null || routine.computer != null && routine.computer != startsOn -> null
        else -> starts.firstOrNull { it.type == routine.trigger }?.connect
    }
    /** The page it is connected on. None for one of the Mac's own apps: macOS asks at the environment. */
    suspend fun connectPlace(): SetUpPlace? {
        val service = connect?.takeIf { !it.card } ?: return null
        val own = try { list.client.settingsList(null).firstOrNull { it.isSelf }?.computer } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        return SetUpPlace(service.plugin, startsOn.takeIf { it != own })
    }

    val schedule: RoutineSchedule get() = when (form) {
        Form.at -> RoutineSchedule.At(hour, minute, days)
        Form.every -> RoutineSchedule.Every(count, unit)
        Form.once -> RoutineSchedule.Once(moment)
        Form.written -> RoutineSchedule.Written(line)
    }
    val patch: RoutinePatch get() {
        val had = routine.schedule
        val said = instructions.trim()
        return RoutinePatch(
            name = name.trim().takeIf { it.isNotEmpty() && it != routine.name },
            schedule = schedule.spec.takeIf { had != null && it != had && schedule != RoutineSchedule.of(had) },
            thread = thread.takeIf { it != routine.thread },
            instructions = said.takeIf { loaded != null && it.isNotEmpty() && it != loaded?.trim() },
            trigger = trigger?.let { t -> t.form.filter { filled(it.key) != t.shown[it.key].orEmpty().trim() }.takeIf { it.isNotEmpty() }?.let { f -> RoutinePatch.Trigger(t.type, f.associate { it.key to filled(it.key) }) } })
    }
    private fun filled(key: String) = values[key].orEmpty().trim()
    /** The zone its hours are in, until another time is chosen: that one is in the person's own. */
    val zoneWords: String? get() = routine.zoneWords.takeIf { patch.schedule == null }
    /** Something was written or chosen that isn't kept yet. */
    val changed: Boolean get() = if (isNew) name.isNotBlank() || instructions.isNotBlank() else !patch.isEmpty
    private val filledIn get() = trigger?.form.orEmpty().none { it.required && filled(it.key).isEmpty() }
    /** A new one as it is made: one start, a time or a trigger with what was filled in, which may be nothing. */
    private val whole: RoutinePatch get() {
        val by = trigger?.let { t -> RoutinePatch.Trigger(t.type, t.form.associate { it.key to filled(it.key) }.filterValues { it.isNotEmpty() }) }
        return RoutinePatch(name.trim(), schedule.spec.takeIf { by == null }, instructions.trim(), thread = thread, trigger = by)
    }
    val canSave: Boolean get() = loaded != null && !saving && name.isNotBlank() && instructions.isNotBlank() && filledIn &&
        if (isNew) !missing && connect == null && (trigger != null || schedule.complete) else !patch.isEmpty && (routine.schedule == null || schedule.complete)

    /** The form goes while its change is still checked: that goes on, and what comes of it stands beside the routine. */
    fun close() { if (checking && !closed) { closed = true; if (!isNew) list.checks(routine.id) } }
    /** True once it is kept and the form is there to be closed. */
    suspend fun save(): Boolean {
        if (!canSave) return false
        val patch = patch
        val called = name.trim()
        // (Of a web address nobody is asked.)
        saving = true; why = null; checking = if (isNew) trigger != null && kind != RoutineStart.WEBHOOK else patch.trigger != null
        try {
            if (isNew) list.add(list.client.host(HostCalls.createRoutine(list.bot.id, whole))) else list.keep(list.client.host(HostCalls.editRoutine(routine.id, list.bot.id, patch)))
            return !closed
        }
        catch (e: CancellationException) { throw e }
        catch (e: SettingsRefused) { why = Sealed.visible(e.words) }
        catch (e: HostSettingsNotOffered) { why = if (isNew) "Update MOSS on ${list.place} to make a routine here. Until then, ask ${list.bot.name}." else e.message }
        catch (_: Exception) { why = "That may not have been saved. Close this and look before you try again." }
        finally { saving = false; checking = false; if (closed) { if (isNew) list.made(called, why) else list.checked(routine.id, why) } }
        return false
    }
    companion object {
        const val TIME = "schedule"
        /** A new one of a bot's: every day at 9:00 to begin with, on the side with what the chat says (where its environment knows no such choice: none). */
        fun newIn(list: RoutinesModel) = RoutineEditModel(PhoneRoutine("", list.bot.id, "", "active", listOf("0 9 * * *"), schedule = "0 9 * * *",
            thread = RoutineThread.fork.takeIf { list.routines.orEmpty().none { it.thread == null } }), list)
    }
}
