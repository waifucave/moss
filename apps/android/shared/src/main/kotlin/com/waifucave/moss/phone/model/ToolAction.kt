package com.waifucave.moss.phone.model

/** A call opens a row. Its result updates the same row, without copying arguments or output. */
data class ToolAction(
    val callId: String,
    val parentCallId: String?,
    val name: String?,
    val failed: Boolean?,
    val depth: Int = 0,
    val childCount: Int = 0,
)

internal fun visibleActions(messages: List<ChatMessage>, expanded: Set<String>): List<ChatMessage> {
    if (messages.none { it.action != null }) return messages
    val calls = mutableMapOf<String, ChatMessage>()
    val children = mutableMapOf<String, MutableList<ChatMessage>>()
    val roots = mutableListOf<ChatMessage>()
    val results = mutableMapOf<String, Boolean>()
    for (message in messages) {
        val action = message.action
        if (action == null) { roots.add(message); continue }
        if (action.failed != null) { results[action.callId] = action.failed; continue }
        // Only a preceding call can be a parent. An older page can supply one later.
        val parent = calls[action.parentCallId]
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
                add(message.copy(action = action.copy(depth = depth, childCount = nested.size, failed = results[action.callId])))
                if (message.id in expanded) nested.asReversed().forEach { stack.addLast(it to depth + 1) }
            }
        }
    }
}
