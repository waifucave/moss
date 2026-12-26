package com.waifucave.moss.phone.model

data class WorkRow(
    val id: String, val kind: String, val title: String, val state: String, val startedAt: Long,
    val endedAt: Long? = null, val failed: Int = 0, val canStop: Boolean = false, val session: String? = null,
    val step: String? = null, val note: String? = null, val of: String? = null, val steps: Boolean = false,
    val output: Boolean = false, val connector: Boolean = false, val many: Group? = null, val server: Server? = null,
) {
    data class Group(val running: Int, val finished: Int)
    data class Server(val url: String, val computer: String, val inside: Boolean)
    val running get() = state == "running" && endedAt == null
    val labelKey get() = if (session == null && (title.length > 40 || '\n' in title)) "task:$id" else null
    val status get() = when (state) { "done" -> "Done"; "running" -> "Running"; "failed" -> "Failed"; else -> "Unknown" }
    val detail get() = listOfNotNull(status, many?.let { "${it.finished} of ${it.running + it.finished} agents finished" },
        if (failed > 0) "$failed failed" else null, note).joinToString(" · ")
}

data class SessionWork(val tasks: List<WorkRow>, val running: Int, val finished: Int) {
    val top: List<WorkRow> get() {
        val groups = tasks.filter { it.many != null }.map { it.id }.toSet()
        return tasks.filter { it.of !in groups }
    }
    fun live(call: String) = tasks.firstOrNull { it.step == call && it.running && it.output && it.kind == "command" }
}

data class TaskPrint(val command: String?, val text: String, val cut: Boolean)
data class TaskSteps(val steps: List<Step>, val more: Int) {
    data class Step(val title: String, val state: String)
}
data class WorkLabels(val labels: Map<String, String>, val making: List<String>)
data class SessionOutputs(val items: List<Item>, val more: Int, val away: String? = null) {
    data class Item(val id: String, val name: String, val kind: String)
}
data class AnswerPin(val seq: Long, val text: String)

/** A session's last successful task snapshot outlives its visible sheet. Never turn a missing row into a completion. */
class WorkChanges {
    private var running = emptyMap<String, Long>()
    private var awaySince: Long? = null
    fun leave(at: Long) { if (awaySince == null) awaySince = at }
    fun update(snapshot: SessionWork): List<WorkRow> {
        val since = awaySince
        val ended = snapshot.tasks.filter { row ->
            row.state in setOf("done", "failed") && (running[row.id] == row.startedAt ||
                (since != null && row.endedAt != null && row.endedAt > since))
        }
        running = snapshot.tasks.filter { it.running }.associate { it.id to it.startedAt }
        awaySince = null
        return ended
    }
}
