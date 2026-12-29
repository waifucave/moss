package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.ui.phoneText

/** Where a new session can go on from: any finished answer, or the last one only (`agent.backends`' `branches`; an agent that can't copy its
 *  conversation says nothing). */
enum class BranchesFrom { answer, end }

/** Where a session that goes on from an answer works. */
enum class BranchPlace(val said: String, val about: String) {
    folder("In the same folder", "Both sessions work on the same files."),
    worktree("In a worktree of its own", "A folder and a branch of its own, from the last commit."),
}

/** Going on from an answer in a new session: the desktop's rules (`beside.tsx`, `Shell.tsx`) and its words. The iPhone's `Branches`, line for line. */
object Branches {
    const val TITLE = "Go on from here in a new session"
    const val MENU = "Branch off"
    const val FAILED = "That didn't work. Try again."
    const val OLDER = "Update MOSS on your environment to go on in a new session from here."
    fun off(agent: String) = phoneText("{0} can't copy its conversation, so a new session can't go on from here.", agent)

    /** There is a choice where the session has a branch and its agent copies the conversation up to any answer. */
    fun places(row: SessionRow, from: BranchesFrom): List<BranchPlace> =
        if (row.branch != null && from == BranchesFrom.answer) listOf(BranchPlace.folder, BranchPlace.worktree) else listOf(BranchPlace.folder)

    /** A running turn's own replies aren't finished; an agent that copies its conversation only as it stands goes on from the last one, once
     *  it is at rest. */
    fun can(m: ChatMessage, messages: List<ChatMessage>, running: Boolean, from: BranchesFrom, seq: (ChatMessage) -> Long?): Boolean {
        fun said(m: ChatMessage) = m.role == MessageRole.agent || m.role == MessageRole.bot
        if (!said(m) || m.text.isEmpty()) return false
        val at = seq(m) ?: return false
        if (from == BranchesFrom.end) return !running && messages.lastOrNull(::said)?.id == m.id
        if (!running) return true
        return messages.lastOrNull { it.role == MessageRole.user }?.let(seq)?.let { at < it } ?: false
    }
}
