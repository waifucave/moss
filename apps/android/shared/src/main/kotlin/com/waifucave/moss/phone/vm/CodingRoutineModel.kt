package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException

/**
 * A coding routine being made or changed, with what the desktop's form offers: its name, what it should do, when, the folder on one of the person's
 * environments, the agent, its model and how much it thinks. One that exists stays on its environment, since that one runs it.
 */
class CodingRoutineModel(private val client: EngineClient, val first: CodingRoutine) {
    /** The plain choices of the desktop's form; any other line is the person's own. */
    enum class Every(val title: String) { Hour("Every hour"), Day("Every day"), Weekdays("Weekdays"), Week("Every week"), Own("Own schedule") }

    val isNew get() = first.id == null
    var draft by mutableStateOf(first)
    var every by mutableStateOf(Every.Own); private set
    var hour by mutableStateOf(9); private set
    var minute by mutableStateOf(0); private set
    /** 0 is Sunday. */
    var day by mutableStateOf(1); private set
    var own by mutableStateOf(first.schedule.trim()); private set

    var agents by mutableStateOf<List<AgentBackend>?>(null); private set
    var options by mutableStateOf<BackendOptions?>(null); private set
    var failed by mutableStateOf(false); private set

    init {
        val line = first.schedule.trim()
        val read = RoutineSchedule.of(line)
        when {
            line == "0 * * * *" || read == RoutineSchedule.Every(1, RoutineSchedule.Unit.hours) -> every = Every.Hour
            read is RoutineSchedule.At -> {
                val kind = when { read.days == RoutineSchedule.EVERY_DAY -> Every.Day; read.days == RoutineSchedule.WEEKDAYS -> Every.Weekdays; read.days.size == 1 -> Every.Week; else -> null }
                if (kind != null) { every = kind; hour = read.hour; minute = read.minute; if (kind == Every.Week) day = read.days.single() }
            }
        }
    }

    /** As it is kept: untouched, the line stays as it was written. */
    val schedule: String get() = when (every) {
        Every.Hour -> "0 * * * *"
        Every.Day -> RoutineSchedule.At(hour, minute, RoutineSchedule.EVERY_DAY).spec
        Every.Weekdays -> RoutineSchedule.At(hour, minute, RoutineSchedule.WEEKDAYS).spec
        Every.Week -> RoutineSchedule.At(hour, minute, setOf(day)).spec
        Every.Own -> own.trim()
    }
    private fun rescheduled() { draft = draft.copy(schedule = schedule) }
    fun choose(kind: Every) { if (kind == Every.Own && every != Every.Own) own = schedule; every = kind; rescheduled() }
    fun at(hour: Int, minute: Int) { this.hour = hour; this.minute = minute; rescheduled() }
    fun on(day: Int) { this.day = day; rescheduled() }
    fun write(line: String) { own = line; rescheduled() }

    // The agent and its model

    val groups: List<ModelGroup> get() = ModelGroup.groups(options?.models.orEmpty().map { it.choice })
    private val chosen get() = options?.models?.firstOrNull { it.id == draft.model }
    val efforts: List<String> get() = chosen?.efforts.orEmpty()

    /** The agents of the routine's environment, and the models of the one it has. */
    suspend fun load() {
        failed = false
        val there = draft.computer
        try {
            val all = client.backends(there)
            if (draft.computer != there) return
            agents = all
            if (all.none { it.id == draft.backend } && isNew) {
                val last = client.recentStart().last?.backend
                draft = draft.copy(backend = (all.firstOrNull { it.id == last } ?: all.firstOrNull())?.id.orEmpty(), model = null, effort = null)
            }
            models()
        } catch (e: CancellationException) { throw e } catch (_: Exception) { if (draft.computer == there) failed = true }
    }

    private suspend fun models() {
        val there = draft.computer; val agent = draft.backend
        if (agent.isEmpty()) return
        val got = client.startOptions(agent, there)
        if (draft.computer != there || draft.backend != agent) return
        options = got
        // A new one begins with the agent's usual model; one that exists keeps what it has, also where it isn't in the list.
        if (isNew && draft.model == null) choose(got.defaultModel ?: got.models.firstOrNull()?.id, got.defaultEffort)
    }

    suspend fun agent(id: String) {
        if (id == draft.backend) return
        draft = draft.copy(backend = id, model = null, effort = null)
        options = null; failed = false
        try {
            models()
            if (draft.backend == id && draft.model == null) options?.let { choose(it.defaultModel ?: it.models.firstOrNull()?.id, it.defaultEffort) }
        } catch (e: CancellationException) { throw e } catch (_: Exception) { if (draft.backend == id) failed = true }
    }

    /** The model, with the thinking it had where the model has that too. */
    fun choose(model: String?, usual: String? = null) {
        val m = options?.models?.firstOrNull { it.id == model }
        val effort = listOf(draft.effort, usual, m?.defaultEffort).firstOrNull { it != null && it in m?.efforts.orEmpty() } ?: m?.efforts?.firstOrNull()
        draft = draft.copy(model = model, effort = effort)
    }

    /** Another environment, for a new one: its own folders and agents. */
    suspend fun move(computer: String) {
        if (!isNew || computer == draft.computer) return
        val folder = try { client.recentStart().roots.firstOrNull { it.startsWith("home/$computer/") } } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        draft = draft.copy(computer = computer, root = folder.orEmpty(), model = null, effort = null)
        agents = null; options = null
        load()
    }

    val canSave: Boolean get() = draft.name.isNotBlank() && draft.instructions.isNotBlank() && draft.schedule.isNotBlank() && draft.root.isNotBlank() && draft.backend.isNotEmpty() && draft != first

    companion object {
        const val NAME = 120
        const val WORDS = 32_000
        const val LINE = 200
    }
}
