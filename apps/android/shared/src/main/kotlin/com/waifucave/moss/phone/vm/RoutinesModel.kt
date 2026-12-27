package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.Sealed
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
    var model by mutableStateOf(first.model)
    var effort by mutableStateOf(first.effort)
    var loaded by mutableStateOf<String?>(null)
        private set
    var models by mutableStateOf<List<ModelChoice>>(emptyList())
        private set
    var why by mutableStateOf<String?>(null)
        private set
    var saving by mutableStateOf(false)
        private set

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
        if (models.isEmpty()) models = try { list.client.newBotOptions().models } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
        if (isNew) { loaded = ""; return }
        try {
            val got = list.client.host(HostCalls.routine(routine.id, list.bot.id))
            // The file may have changed since the list was read: what stands there now is what is edited.
            if (got.routine.name != routine.name) name = got.routine.name
            if (got.routine.schedule != routine.schedule) got.routine.schedule?.let { take(RoutineSchedule.of(it)) }
            if (got.routine.model != routine.model) model = got.routine.model
            if (got.routine.effort != routine.effort) effort = got.routine.effort
            routine = got.routine; list.keep(got.routine)
            instructions = got.instructions.trim('\n', '\r'); loaded = instructions
        } catch (e: CancellationException) { throw e }
        catch (_: HostSettingsNotOffered) { list.mustAsk(); why = "Update MOSS on ${list.place} to edit a routine here. Until then, ask ${list.bot.name}." }
        catch (e: SettingsRefused) { why = Sealed.visible(e.words) }
        catch (_: Exception) { why = "Couldn't read this routine." }
    }

    val schedule: RoutineSchedule get() = when (form) {
        Form.at -> RoutineSchedule.At(hour, minute, days)
        Form.every -> RoutineSchedule.Every(count, unit)
        Form.once -> RoutineSchedule.Once(moment)
        Form.written -> RoutineSchedule.Written(line)
    }
    /** The efforts the picked model lists. */
    val efforts: List<String> get() = models.firstOrNull { it.id == model }?.efforts.orEmpty()
    val patch: RoutinePatch get() {
        val had = routine.schedule
        val said = instructions.trim()
        // An effort the picked model doesn't list goes with the model.
        val kept = effort?.takeIf { models.isEmpty() || it in efforts }
        return RoutinePatch(
            name = name.trim().takeIf { it.isNotEmpty() && it != routine.name },
            schedule = schedule.spec.takeIf { had != null && it != had && schedule != RoutineSchedule.of(had) },
            instructions = said.takeIf { loaded != null && it.isNotEmpty() && it != loaded?.trim() },
            model = if (model != routine.model) RoutinePatch.Pick(model) else null,
            effort = if (kept != routine.effort) RoutinePatch.Pick(kept) else null)
    }
    /** Something was written or chosen that isn't kept yet. */
    val changed: Boolean get() = if (isNew) name.isNotBlank() || instructions.isNotBlank() else !patch.isEmpty
    /** A new one as it is made: all of it. */
    private val whole: RoutinePatch get() = RoutinePatch(name.trim(), schedule.spec, instructions.trim(), model = model?.let(RoutinePatch::Pick), effort = effort?.takeIf { model != null && it in efforts }?.let(RoutinePatch::Pick))
    val canSave: Boolean get() = if (isNew) loaded != null && !saving && name.isNotBlank() && instructions.isNotBlank() && schedule.complete else loaded != null && !saving && !patch.isEmpty && name.isNotBlank() && instructions.isNotBlank() && (routine.schedule == null || schedule.complete)

    /** True once it is kept. */
    suspend fun save(): Boolean {
        if (!canSave) return false
        saving = true; why = null
        try {
            if (isNew) list.add(list.client.host(HostCalls.createRoutine(list.bot.id, whole))) else list.keep(list.client.host(HostCalls.editRoutine(routine.id, list.bot.id, patch)))
            return true
        }
        catch (e: CancellationException) { throw e }
        catch (e: SettingsRefused) { why = Sealed.visible(e.words) }
        catch (e: HostSettingsNotOffered) { why = if (isNew) "Update MOSS on ${list.place} to make a routine here. Until then, ask ${list.bot.name}." else e.message }
        catch (_: Exception) { why = "That may not have been saved. Close this and look before you try again." }
        finally { saving = false }
        return false
    }
    companion object {
        /** A new one of a bot's: every day at 9:00 to begin with. */
        fun newIn(list: RoutinesModel) = RoutineEditModel(PhoneRoutine("", list.bot.id, "", "active", listOf("0 9 * * *"), schedule = "0 9 * * *"), list)
    }
}
