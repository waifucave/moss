package com.waifucave.moss.phone.model

/** A call opens a row. Its result updates the same row, without copying arguments or output. */
data class ToolAction(
    val callId: String,
    val parentCallId: String?,
    val name: String?,
    val failed: Boolean?,
    val depth: Int = 0,
    val childCount: Int = 0,
    val longLabel: Boolean = false,
    val starts: Boolean = false,
    val started: String? = null,
    val unsent: Boolean = false,
    val stopped: Boolean = false,
    /** Its result drew a page the engine holds for this call. */
    val page: Boolean = false,
    val edited: Boolean = false,
    /** A message to another agent or session, and one line of what it is about: its writer's summary, else how it begins, else whom a notice is of. */
    val sends: Boolean = false,
    val summary: String? = null,
) {
    /** [words] are the app's own, not a tool's name. */
    val ownWords: Boolean get() = starts || sends
    val words: String get() = when {
        sends -> if (stopped) "Messaged an agent (1 stopped)" else if (failed == null) "Messaging an agent" else "Messaged an agent"
        !starts -> name.orEmpty()
        stopped -> "Tried to start a session (1 stopped)"
        unsent -> "Couldn't send the task to the new session"
        failed == true -> "Couldn't start a session"
        started != null -> "Started a session"
        failed == false -> "Tried to start a session"
        else -> "Starting a session"
    }
}

data class WorkProposal(val id: String, val state: String, val title: String, val task: String?, val root: String?,
    val worktree: Boolean, val session: String?, val conversation: Boolean = false) {
    val knowledge get() = if (conversation) "Knows this conversation" else "Knows only its task"

    /** The started receipt names the new session but leaves out the original choice. */
    fun after(previous: WorkProposal?): WorkProposal =
        if (state == "started" && previous?.id == id && previous.conversation) copy(conversation = true) else this
}

internal fun visibleActions(messages: List<ChatMessage>, expanded: Set<String>): List<ChatMessage> {
    if (messages.none { it.action != null || it.proposal != null }) return messages
    val calls = mutableMapOf<String, ChatMessage>()
    val children = mutableMapOf<String, MutableList<ChatMessage>>()
    val roots = mutableListOf<ChatMessage>()
    val results = mutableMapOf<String, ToolAction>()
    val proposals = mutableMapOf<String, Int>()
    for (message in messages) {
        val action = message.action
        val offer = message.proposal
        if (offer != null) {
            val index = proposals.getOrPut(offer.id) { roots.size }
            if (index == roots.size) roots.add(message) else roots[index] = roots[index].copy(proposal = offer.after(roots[index].proposal))
            continue
        }
        if (message.role == MessageRole.note && message.text == DeliveryWords.interrupted) {
            for (call in calls.values) if (call.action?.ownWords == true && call.id !in results) results[call.id] = call.action.copy(stopped = true)
        }
        if (action == null) { roots.add(message); continue }
        if (action.failed != null) { calls[action.callId]?.let { results[it.id] = action }; continue }
        // Only a preceding call can be a parent. An older page can supply one later.
        val parent = action.parentCallId?.let(calls::get)
        if (parent == null) roots.add(message)
        else children.getOrPut(parent.id) { mutableListOf() }.add(message)
        calls[action.callId] = message
    }
    return buildList {
        val stack = ArrayDeque<Pair<ChatMessage, Int>>()
        for (root in roots) {
            stack.addLast(root to 0)
            while (stack.isNotEmpty()) {
                val (message, depth) = stack.removeLast()
                val action = message.action
                if (action == null) { add(message); continue }
                val nested = children[message.id].orEmpty()
                val result = results[message.id]
                add(message.copy(action = action.copy(depth = depth, childCount = nested.size, failed = result?.failed,
                    started = result?.started?.takeIf { action.starts }, unsent = result?.unsent == true, stopped = result?.stopped == true,
                    page = result?.page == true, edited = result?.edited == true)))
                if (message.id in expanded) nested.asReversed().forEach { stack.addLast(it to depth + 1) }
            }
        }
    }
}

/** Completed steps can fold together. A failure, a running call, a page or a session start always stands on its own. */
internal fun stepRuns(messages: List<ChatMessage>, mode: String): Map<String, List<ChatMessage>> {
    if (mode == "all") return emptyMap()
    val runs = mutableMapOf<String, List<ChatMessage>>()
    var start = 0
    for (i in 0..messages.size) {
        val a = messages.getOrNull(i)?.action
        if (a != null && a.failed == false && !a.starts && !a.page && a.depth == 0 && a.childCount == 0) continue
        if (i - start >= (if (mode == "short") 1 else 2)) runs[messages[start].id] = messages.subList(start, i)
        start = i + 1
    }
    return runs
}
