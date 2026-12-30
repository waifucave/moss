package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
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

/** The messages round a started session's own block that leave it out, so that it doesn't stand twice at its start: message and session. */
internal val LocalRepeatedSessions = staticCompositionLocalOf<Set<Pair<String, String>>> { emptySet() }
/** So near its start a session the bot shows is the same one said twice. */
private const val SAME_START_MS = 120_000L
/** Round each started session's block, up to a word of the person's and no further off than that: later the bot shows it again on purpose. The Mac's `repeatedSessions`. */
internal fun repeatedSessions(messages: List<ChatMessage>): Set<Pair<String, String>> {
    val out = mutableSetOf<Pair<String, String>>(); val seen = mutableSetOf<String>()
    for ((i, start) in messages.withIndex()) {
        val session = start.opened ?: continue
        // Its block is there already: one is enough.
        if (!seen.add(session)) { out += start.id to session; continue }
        for (round in listOf(messages.subList(0, i).asReversed(), messages.subList(i + 1, messages.size))) for (m in round) {
            if (m.role == MessageRole.user || kotlin.math.abs(m.at - start.at) > SAME_START_MS) break
            if (m.opened == null) out += m.id to session
        }
    }
    return out
}
internal val LocalLinkedSessions = staticCompositionLocalOf<SessionsListModel?> { null }

/** What a coding session is doing, in the lists' own words, and "Done" when it has finished; nothing where there is nothing to say. */
internal val SessionRow.word: String?
    // Between two of its turns a task waits for something it started.
    get() = if (isTask && status == SessionStatus.stopped) "Ended" else if (isTask && status == SessionStatus.idle && badge == SessionBadge.none) "Waiting" else badge.text.ifEmpty { if (badge == SessionBadge.none && status == SessionStatus.idle) "Done" else "" }.ifEmpty { null }

/** The quiet words of a block that stands on the bubble's ground. */
internal const val SESSION_LINE = .68f

/** Keeps what is known of the sessions current while the conversation on the screen points to one. */
@Composable
internal fun KeepSessions(messages: List<ChatMessage>, known: SessionsListModel?) {
    val points = remember(messages) { messages.any { (it.role == MessageRole.bot || it.opened != null) && it.text.contains("```moss-bot") && it.text.contains("\"session\"") } }
    if (!points || known == null) return
    LaunchedEffect(known) { known.run() }
    LaunchedEffect(known, known.connection) { if (known.loadFailed && known.connection == ConnectionState.Connected) known.load() }
}

/** The coding sessions a bot points to: each a block of its own, one under the other as bubbles are, all of one width and one height. */
@Composable
internal fun SessionBlocks(items: List<BasicItem>) {
    val known = LocalLinkedSessions.current
    BlockColumn { for (item in items) key(item.session) { SessionBlock(item.session.orEmpty(), item.title, known) } }
}

/** Blocks one under the other, all as wide as a bubble of plain words gets; the largest letters get the whole width, for a name's two lines. */
@Composable
internal fun BlockColumn(content: @Composable ColumnScope.() -> Unit) = Column(Modifier.widthIn(max = if (largeText()) 420.dp else 280.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp), content = content)

/** A web page a bot points to, drawn as a session is: a globe, its title, and what the bot says of it, or the site where it says nothing. */
@Composable
internal fun LinkBlock(title: String, line: String, enabled: Boolean, url: String? = null, open: () -> Unit) {
    val c = MossTheme.colors
    val lines = if (largeText()) 2 else 1
    Row(Modifier.fillMaxWidth().testTag("link-block").clip(BUBBLE_SHAPE).background(c.cardGround).bubbleRim().clickable(enabled = enabled, role = Role.Button, onClickLabel = phoneText("Open the website"), onClick = open)
        .heightIn(min = 60.dp).padding(horizontal = BubbleSize.horizontal, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(26.dp), contentAlignment = Alignment.Center) {
            val known = url?.let(KnownSite::of)?.site
            Icon(known?.vector ?: MossIcon.Globe.vector, null, Modifier.size(22.dp), tint = if (known == null) c.quiet else known.ink ?: c.text)
        }
        Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            FadingText(title, MossType.chat.copy(fontWeight = FontWeight.Medium), c.text, maxLines = lines)
            FadingText(line, MossType.footnote, c.quiet, maxLines = lines)
        }
        Icon(MossIcon.Open.vector, null, Modifier.size(18.dp), tint = c.quiet)
    }
}

/** One session: the bubble's grey and corners with a thin rim, the agent's mark, its name, and where it runs and what it is doing as far
 *  as that is known. Both are one line, so every block is as high as the next; at the largest text sizes every name has the room of two. The whole block opens it; its id is never shown. */
@Composable
internal fun SessionBlock(session: String, title: String?, known: SessionsListModel?, modifier: Modifier = Modifier, /** What a page that read the sessions itself knows of this one. */ given: SessionRow? = null, opens: (suspend (String) -> Boolean)? = null) {
    val c = MossTheme.colors
    val open = opens ?: LocalOpenSession.current
    val scope = rememberCoroutineScope()
    var opening by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val row = given ?: known?.sessions?.firstOrNull { it.id == session && (it.kind == "coding" || it.isBots || it.isTask) }
    val task = row?.isTask == true
    val missing = known != null && known.loaded && row == null
    val line = when {
        missing -> if (known?.loadFailed == true) phoneText("Can’t be reached.") else phoneText("Can’t be found.")
        failed -> phoneText("Couldn’t open it.")
        row != null -> listOfNotNull(row.computer.ifEmpty { null }, row.word?.let { phoneText(it) }).joinToString(" · ")
        else -> ""
    }
    val quiet = c.quiet
    val large = largeText()
    // The largest letters are a little smaller here, so that a name's two lines hold what one does at the usual size.
    val name = if (large) MossType.body else MossType.chat
    val word = row?.word?.takeIf { !failed }?.let { phoneText(it) }
    Row(modifier.fillMaxWidth().testTag("session-block").clip(BUBBLE_SHAPE).background(c.cardGround).bubbleRim()
        .clickable(enabled = !opening && !task, role = Role.Button) {
            opening = true
            scope.launch {
                try { failed = !open(session); if (failed) known?.load() } finally { opening = false }
            }
        }
        .heightIn(min = 60.dp).padding(horizontal = BubbleSize.horizontal, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        if (task) Box(Modifier.size(26.dp), contentAlignment = Alignment.Center) { Icon(MossIcon.Agent.vector, null, Modifier.size(22.dp), tint = quiet) }
        else if (row != null) AgentMark(row.backend, 26.dp)
        else Box(Modifier.size(26.dp), contentAlignment = Alignment.Center) { if (missing) Icon(MossIcon.Terminal.vector, null, Modifier.size(22.dp), tint = quiet) }
        Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            FadingText(row?.title ?: title.orEmpty(), name.copy(fontWeight = FontWeight.Medium), if (missing) quiet else c.text,
                // Twice one line, which grows as its letters do (a larger size by itself grows less). A little more, so that nothing is ever rounded away.
                if (large) Modifier.height(with(LocalDensity.current) { name.run { fontSize.toDp() * (lineHeight.value / fontSize.value) } * 2 } + 2.dp) else Modifier, maxLines = if (large) 2 else 1)
            // Its place is kept while nothing is known yet. What the session is doing is always read whole: a long environment's name gives way.
            Row(if (line.isEmpty()) Modifier.clearAndSetSemantics { } else if (failed || missing) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier) {
                FadingText(if (word != null) row!!.computer else line.ifEmpty { " " }, MossType.footnote, quiet, Modifier.weight(1f, fill = false))
                if (word != null) FadingText((if (row!!.computer.isEmpty()) "" else " · ") + word, style = MossType.footnote, color = quiet, maxLines = 1, softWrap = false)
            }
        }
        if (!missing && !task) Icon(MossIcon.Open.vector, null, Modifier.size(18.dp), tint = quiet)
    }
}
