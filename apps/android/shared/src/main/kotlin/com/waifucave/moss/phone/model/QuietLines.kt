package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.ui.Sealed
import com.waifucave.moss.phone.ui.phoneText
import kotlin.math.roundToLong

/**
 * A background task of a coding session that is over. [report]: what the environment told the agent of it afterwards; plain text. [id]: among the session's
 * tasks, where it was told with one: its output is opened by it while it can still be had.
 */
data class FinishedTask(val title: String, val end: End, val report: String? = null, val id: String? = null) {
    /** Stopped is neither a success nor a failure. */
    enum class End { completed, failed, stopped }
}

/** What a coding session's conversation says in one quiet line, as the desktop does (`project.ts`). The iPhone's `QuietLine`. */
sealed class QuietLine {
    /** The model was out of reach: one line each time, however often it was asked again. */
    data object Connection : QuietLine()
    /** Background tasks that ended with nothing between them share one line. */
    data class Tasks(val tasks: List<FinishedTask>) : QuietLine()
    /** The session was made shorter; [tokens]: what it held before, where that is known. */
    data class Compacted(val tokens: Long?) : QuietLine()
    /** No lines, only what the ones above go by: a task's end by its id as it is told, and a turn that began. */
    data class Ended(val done: FinishedTask, val task: String?) : QuietLine()
    data object Began : QuietLine()
}

fun quietLine(line: QuietLine, id: String, at: Long) = ChatMessage(id, MessageRole.note, "", at, quiet = line)

/** The turn ended because the model couldn't be reached. */
private val ChatMessage.lostConnection: Boolean get() = turnError && (failureCode == "network" || failureCode == "connection_closed")

object QuietLines {
    /**
     * The conversation with its quiet lines, from all that is held of it: the same whether it was heard, read again, or read page by page.
     * [coding]: a session of the person's own; another agent's keeps the plain line of a turn that failed.
     */
    fun fold(all: List<ChatMessage>, coding: Boolean): List<ChatMessage> {
        if (all.none { it.quiet != null || coding && it.lostConnection }) return all
        val out = ArrayList<ChatMessage>(all.size)
        // The line of the time the model is out of reach now, the line of tasks nothing came after yet, and each task's place by its id.
        var outage: Int? = null
        var group: Int? = null
        val places = HashMap<String, Pair<Int, Int>>()
        fun add(m: ChatMessage) { group = null; out.add(m) }
        for (m in all) {
            val action = m.action
            val place = m.reportOf?.takeIf { m.approval == null }?.let(places::get)
            val told = place?.let { (row, n) -> (out[row].quiet as? QuietLine.Tasks)?.takeIf { it.tasks[n].report == null } }
            when (val line = m.quiet) {
                QuietLine.Began -> { outage = null }
                QuietLine.Connection -> if (outage == null) { outage = out.size; add(m) }
                is QuietLine.Ended -> {
                    val tasks = (group?.let { (out[it].quiet as QuietLine.Tasks).tasks }.orEmpty()) + line.done.copy(id = line.task)
                    val row = group ?: out.size.also { out.add(m) }
                    out[row] = out[row].copy(quiet = QuietLine.Tasks(tasks))
                    group = row
                    line.task?.let { places[it] = row to tasks.size - 1 }
                }
                else -> when {
                    place != null && told != null -> {
                        val tasks = told.tasks.mapIndexed { n, t -> if (n == place.second) t.copy(report = m.text) else t }
                        out[place.first] = out[place.first].copy(quiet = QuietLine.Tasks(tasks))
                    }
                    // Why the turn ended stands in the line of the same time, with what can be done about it.
                    coding && m.lostConnection -> {
                        val row = outage ?: out.size.also { add(quietLine(QuietLine.Connection, m.id, m.at)) }
                        outage = row
                        out[row] = out[row].copy(text = m.text, failureCode = m.failureCode, failureDetails = m.failureDetails)
                    }
                    // A call's end, and a call within another, stand in that call's row.
                    action != null && (action.failed != null || action.parentCallId != null) -> { if (action.failed == null) outage = null; out.add(m) }
                    else -> {
                        if (action != null || m.role == MessageRole.agent || m.role == MessageRole.thinking) outage = null
                        add(m)
                    }
                }
            }
        }
        return out
    }
}

/** The words of a line of finished tasks. The one that failed is named, and "failed" alone wears the red. */
class FinishedWords(tasks: List<FinishedTask>) {
    private val failures = tasks.filter { it.end == FinishedTask.End.failed }
    /** What stands before "failed" is a task's own name, which gives way where the line is short. */
    val named: Boolean = failures.size == 1
    /** The task's name, or how many; `null`: none failed. */
    val before: String? = if (named) Sealed.visible(failures[0].title) else if (failures.isEmpty()) null else phoneText("{0} tasks", failures.size)
    val rest: String = buildString {
        fun add(words: String) { append(if (before == null && isEmpty()) words else phoneText(", {0}", words)) }
        val stopped = tasks.count { it.end == FinishedTask.End.stopped }
        val done = tasks.size - failures.size - stopped
        if (done > 0) add(if (done == 1) phoneText("1 task completed") else phoneText("{0} tasks completed", done))
        if (stopped > 0) add(if (stopped == 1) phoneText("1 task stopped") else phoneText("{0} tasks stopped", stopped))
    }
    /** The whole line, as it is read aloud. */
    val line: String = before?.let { "$it ${failed()}$rest" } ?: rest

    companion object { fun failed(): String = phoneText("failed") }
}

internal val FinishedTask.End.words: String get() = when (this) {
    FinishedTask.End.completed -> phoneText("finished")
    FinishedTask.End.failed -> phoneText("failed")
    FinishedTask.End.stopped -> phoneText("was stopped")
}

object CompactedWords {
    /** "317.8K"; under a thousand as it is. */
    fun size(n: Long): String {
        if (n < 1000) return "$n"
        val tenths = (n / 100.0).roundToLong()
        return if (tenths % 10 == 0L) "${tenths / 10}K" else "${tenths / 10}.${tenths % 10}K"
    }
    fun line(tokens: Long?): String =
        if (tokens == null || tokens <= 0) phoneText("Compacted session") else phoneText("Compacted session · from {0} tokens", size(tokens))
}

/** The provider is asked again for the turn that runs: the [attempt]th time of [most], after [wait] milliseconds. */
data class TurnRetry(val attempt: Int, val most: Int, val wait: Long) {
    val line: String get() = phoneText("Request failed · Retrying ({0}/{1})", attempt, most)
    /** With no newer one this long after the wait, the provider answers (the desktop's `RETRY_ANSWERS_MS`). A wait nobody would believe is no reason to say it for ever. */
    val holds: Long get() = wait.coerceIn(0, 600_000) + ANSWERS
    private companion object { const val ANSWERS = 5_000L }
}
