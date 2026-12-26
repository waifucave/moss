package com.waifucave.moss.phone.model

/** A navigable place in the Code app. Sessions are looked up again when a person returns. */
data class CodeVisit(val tab: String, val session: String? = null, val panel: String? = null)

data class CodeEnvironment(val name: String, val state: String?)
data class SessionDetail(val starter: String?, val parent: String?, val effort: String?, val agents: List<AgentRow>, val turn: TurnInfo = TurnInfo(), val prs: List<PullRequest> = emptyList())
data class AgentRow(val id: String, val name: String, val state: String, val model: String? = null)
data class CodeDirectory(
    val environments: List<CodeEnvironment> = emptyList(),
    val details: Map<String, SessionDetail> = emptyMap(),
    val pairs: List<Pair<String, String>> = emptyList(),
    val linksAvailable: Boolean = false,
)

private val sessionId = Regex("[A-Za-z0-9._:-]{1,128}")

fun liveSessionLink(source: String?, kind: String?, from: String?, to: String?): EngineEvent.SessionLink? {
    if (source != "session" || kind !in listOf("message", "spawn", "report")) return null
    if (from == null || to == null || from == to || !sessionId.matches(from) || !sessionId.matches(to)) return null
    return EngineEvent.SessionLink(from, to)
}

/** The live stream carries directed links. Only the renderer combines reciprocal lines. */
internal class CanvasLinks {
    var pairs: List<Pair<String, String>> = emptyList()
        private set

    fun snapshot(directory: CodeDirectory) {
        if (directory.linksAvailable) pairs = directory.pairs.asSequence()
            .filter { (a, b) -> a != b && sessionId.matches(a) && sessionId.matches(b) }.distinct().take(1024).toList()
    }

    fun receive(event: EngineEvent.SessionLink) {
        val pair = event.from to event.to
        pairs = listOf(pair) + pairs.asSequence().filterNot { it == pair }.take(1023).toList()
    }

    fun remove(id: String) { pairs = pairs.filterNot { it.first == id || it.second == id } }
}

data class CanvasBlock(val key: String, val title: String, val row: SessionRow?, val parent: String?,
    val bot: Bot? = null, val agent: AgentRow? = null, val effort: String? = null)
data class CanvasLine(val from: String, val to: String, val peer: Boolean)
data class CanvasGraph(val blocks: List<CanvasBlock>, val lines: List<CanvasLine>)

fun canvasGraph(sessions: List<SessionRow>, bots: List<Bot>, directory: CodeDirectory): CanvasGraph {
    val rows = sessions.filter { it.archived != true }.sortedWith(compareByDescending<SessionRow> { it.isProjectLead }
        .thenBy { it.startedAt }.thenBy { it.id })
    val leads = rows.filter { it.isProjectLead }.mapTo(mutableSetOf()) { it.id }
    val blocks = linkedMapOf<String, CanvasBlock>()
    val botById = bots.associateBy { it.id }
    val sessionKeys = mutableMapOf<String, String>()
    fun botBlock(id: String, fallback: String? = null): String {
        val key = "bot:$id"
        val bot = botById[id]
        blocks.getOrPut(key) { CanvasBlock(key, bot?.name ?: fallback ?: "Bot", null, null, bot) }
        return key
    }
    for (row in rows) {
        if (row.kind == "bot" || row.kind == "side-thread") {
            if (row.bot != null) sessionKeys[row.id] = botBlock(row.bot, row.title)
        } else sessionKeys[row.id] = row.id
    }
    for (row in rows) {
        if (sessionKeys[row.id] != row.id) continue
        val details = directory.details[row.id]
        // Layout only. A durable member has no session parent and can have children of its own.
        val projectLead = row.codingProject?.id?.takeIf { it != row.id && it in leads }
        val parent = projectLead ?: if (row.placed) row.under?.let(sessionKeys::get) else when (details?.starter) {
            "bot" -> details.parent?.let { botBlock(it) }
            "session" -> details.parent?.let(sessionKeys::get)
            null -> row.parent?.let(sessionKeys::get) ?: row.bot?.takeIf { row.kind == "agent" }?.let { botBlock(it) }
            else -> null
        }
        val title = if (row.isProjectLead) row.codingProject?.name else row.title
        blocks[row.id] = CanvasBlock(row.id, title?.ifBlank { null } ?: row.untitled, row,
            parent?.takeUnless { it == row.id }, effort = details?.effort)
        for (agent in details?.agents.orEmpty()) {
            val key = "sub:${row.id}:${agent.id}"
            blocks[key] = CanvasBlock(key, agent.name.ifBlank { "Subagent" }, row, row.id, agent = agent)
        }
    }
    val lines = mutableListOf<CanvasLine>()
    val joined = mutableSetOf<Pair<String, String>>()
    fun connect(a: String?, b: String?, peer: Boolean) {
        if (a == null || b == null || a == b || a !in blocks || b !in blocks) return
        if (joined.add(if (a < b) a to b else b to a)) lines += CanvasLine(a, b, peer)
    }
    blocks.values.forEach { connect(it.parent, it.key, false) }
    directory.pairs.forEach { (a, b) -> connect(sessionKeys[a], sessionKeys[b], true) }
    return CanvasGraph(blocks.values.toList(), lines)
}

/** A child occupies the next column, in its parent's row or the next free one. */
class CanvasSlots {
    private val slots = mutableMapOf<String, Pair<Int, Int>>()
    private val occupied = mutableSetOf<Pair<Int, Int>>()
    private var next = 0
    fun place(blocks: List<CanvasBlock>): Map<String, Pair<Int, Int>> {
        val byKey = blocks.associateBy { it.key }
        for (block in blocks) {
            val chain = linkedMapOf<String, CanvasBlock>()
            var at: CanvasBlock? = block
            while (at != null && at.key !in slots && at.key !in chain) {
                chain[at.key] = at
                at = at.parent?.let(byKey::get)
            }
            for (item in chain.values.toList().asReversed()) {
                val parent = item.parent?.let(slots::get)
                val col = if (parent == null) (next / 8) * 2 else parent.first + 1
                var row = parent?.second ?: (next++ % 8)
                while (!occupied.add(col to row)) row++
                slots[item.key] = col to row
            }
        }
        return slots.toMap()
    }
}
