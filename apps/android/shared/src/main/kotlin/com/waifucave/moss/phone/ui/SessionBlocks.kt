package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ConnectionState
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.SessionStatus
import com.waifucave.moss.phone.vm.SessionBadge
import com.waifucave.moss.phone.vm.SessionsListModel
import com.waifucave.moss.phone.vm.badge
import kotlinx.coroutines.launch

internal val LocalLinkedSessions = staticCompositionLocalOf<SessionsListModel?> { null }

/** What a coding session is doing, in the lists' own words, and "Done" when it has finished; nothing where there is nothing to say. */
internal val SessionRow.word: String?
    get() = badge.text.ifEmpty { if (badge == SessionBadge.none && status == SessionStatus.idle) "Done" else "" }.ifEmpty { null }

/** How much of the text's colour a session's rim takes: a step darker than the block on light, lighter on dark. */
internal const val SESSION_RIM = .16f
/** The quiet words of a block that stands on the bubble's ground. */
internal const val SESSION_LINE = .68f

/** Keeps what is known of the sessions current while the conversation on the screen points to one. */
@Composable
internal fun KeepSessions(messages: List<ChatMessage>, known: SessionsListModel?) {
    val points = remember(messages) { messages.any { it.role == MessageRole.bot && it.text.contains("```moss-bot") && it.text.contains("\"session\"") } }
    if (!points || known == null) return
    LaunchedEffect(known) { known.run() }
    LaunchedEffect(known, known.connection) { if (known.loadFailed && known.connection == ConnectionState.Connected) known.load() }
}

/** The coding sessions a bot points to: each a block of its own, one under the other as bubbles are and all of one width. */
@Composable
internal fun SessionBlocks(items: List<BasicItem>) {
    val known = LocalLinkedSessions.current
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) { for (item in items) key(item.session) { SessionBlock(item, known) } }
}

/** One session: the bubble's grey and corners with a thin rim, the agent's mark, its name, and where it runs and what it is doing as far
 *  as that is known. The whole block opens it; its id is never shown. */
@Composable
private fun SessionBlock(item: BasicItem, known: SessionsListModel?) {
    val c = MossTheme.colors
    val open = LocalOpenSession.current
    val scope = rememberCoroutineScope()
    var opening by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val row = known?.sessions?.firstOrNull { it.id == item.session && it.kind == "coding" }
    val missing = known != null && known.loaded && row == null
    val line = when {
        missing -> if (known?.loadFailed == true) "Can’t be reached right now." else "This session can’t be found."
        failed -> "Couldn’t open it. Try again."
        row != null -> listOfNotNull(row.computer.ifEmpty { null }, row.word).joinToString(" · ")
        else -> ""
    }
    val quiet = c.text.copy(alpha = SESSION_LINE)
    val shape = RoundedCornerShape(20.dp)
    Row(Modifier.fillMaxWidth(SESSION_WIDTH).testTag("session-block").clip(shape).background(c.botBubble).border(1.dp, c.text.copy(alpha = SESSION_RIM).compositeOver(c.botBubble), shape)
        .clickable(enabled = !opening, role = Role.Button) {
            opening = true
            scope.launch {
                try { failed = !open(item.session.orEmpty()); if (failed) known?.load() } finally { opening = false }
            }
        }
        .heightIn(min = 60.dp).padding(horizontal = BubbleSize.horizontal, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        if (row != null) AgentMark(row.backend, 26.dp)
        else Box(Modifier.size(26.dp), contentAlignment = Alignment.Center) { if (missing) Icon(MossIcon.Terminal.vector, null, Modifier.size(22.dp), tint = quiet) }
        Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            Text(row?.title ?: item.title, style = MossType.body, fontWeight = FontWeight.Medium, color = if (missing) quiet else c.text)
            // Its place is kept while nothing is known yet, so the block doesn't grow.
            Text(line.ifEmpty { " " }, Modifier.then(if (line.isEmpty()) Modifier.clearAndSetSemantics { } else if (failed || missing) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier),
                style = MossType.footnote, color = quiet)
        }
        if (!missing) Icon(MossIcon.Open.vector, null, Modifier.size(18.dp), tint = quiet)
    }
}

/** A block is as wide as a bubble of a bot's words may be. */
private const val SESSION_WIDTH = .76f
