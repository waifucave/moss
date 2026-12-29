package com.waifucave.moss.phone.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.CompactedWords
import com.waifucave.moss.phone.model.FinishedWords
import com.waifucave.moss.phone.model.QuietLine
import com.waifucave.moss.phone.model.ThinkingBlock
import com.waifucave.moss.phone.model.TurnRetry
import com.waifucave.moss.phone.model.words
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

/**
 * A coding session's quiet lines: grey words, and where there is more to say a small chevron that opens it in place. The desktop's, in the phone's own
 * letters ([ThinkingRow]'s fold).
 */
@Composable
internal fun QuietLineRow(message: ChatMessage, model: ConversationModel, modifier: Modifier = Modifier, work: WorkBoard? = null) {
    val c = MossTheme.colors
    when (val line = message.quiet) {
        QuietLine.Connection -> Fold(message.id, phoneText("Connection problem"), "connection-problem", modifier, title = {
            NameText(phoneText("Connection problem"), MossType.line, c.secondary, it)
        }) {
            if (message.text.isEmpty()) Text(phoneText("The provider didn’t respond. MOSS tried the request again."), style = MossType.footnote, color = c.secondary)
            else TurnFailure(message, model, card = false, Modifier)
        }
        is QuietLine.Tasks -> {
            val words = FinishedWords(line.tasks)
            Fold(message.id, words.line, "finished-tasks", modifier, title = { FinishedTitle(words, it) }) {
                // What can still be had is known by the session's tasks as they are now.
                LaunchedEffect(work) { work?.refresh() }
                for (task in line.tasks) Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    val said = "${Sealed.visible(task.title)} · ${task.end.words}"
                    val printed = work?.list?.tasks?.firstOrNull { it.id == task.id && it.output }
                    if (work != null && printed != null) Row(
                        Modifier.fillMaxWidth().heightIn(min = 40.dp).clickable(role = Role.Button, onClickLabel = phoneText("Open the output")) { work.open(printed) }.testTag("finished-task-" + printed.id),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(said, style = MossType.footnote, color = c.secondary, modifier = Modifier.weight(1f, fill = false))
                        Icon(MossIcon.ChevronRight.vector, null, tint = c.secondary, modifier = Modifier.size(14.dp))
                    } else Text(said, style = MossType.footnote, color = c.secondary)
                    task.report?.takeIf { it.isNotBlank() }?.let { SelectionContainer { Text(it, style = MossType.footnote, color = c.secondary) } }
                }
            }
        }
        is QuietLine.Compacted -> Box(modifier.fillMaxWidth().heightIn(min = 40.dp).testTag("compacted-session"), contentAlignment = Alignment.CenterStart) {
            Text(CompactedWords.line(line.tokens), style = MossType.line, color = c.secondary)
        }
        else -> {}
    }
}

@Composable
private fun Fold(id: String, label: String, tag: String, modifier: Modifier, title: @Composable (Modifier) -> Unit, more: @Composable () -> Unit) {
    val c = MossTheme.colors
    var open by rememberSaveable(id) { mutableStateOf(false) }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 40.dp)
                .clickable(role = Role.Button, onClickLabel = if (open) phoneText("Hide details") else phoneText("Show details")) { open = !open }
                .semantics { contentDescription = label; stateDescription = if (open) phoneText("Open") else phoneText("Closed") }
                .testTag(tag),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            title(Modifier.weight(1f, fill = false).clearAndSetSemantics {})
            // The arrow grows with the text.
            val arrow = with(LocalDensity.current) { (MossType.line.fontSize * 1.15f).toDp() }
            Icon(MossIcon.ChevronRight.vector, null, tint = c.secondary, modifier = Modifier.size(arrow).rotate(if (open) 90f else 0f))
        }
        if (open) {
            val rule = c.stroke
            Column(
                Modifier.fillMaxWidth().padding(start = 2.dp, bottom = 4.dp)
                    .drawBehind { drawRect(rule, size = Size(2.dp.toPx(), size.height)) }
                    .padding(start = 14.dp).testTag("$tag-details"),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) { more() }
        }
    }
}

/** "Check the labels failed, 2 tasks completed": a long name fades, how it ended stays in sight. The largest letters wrap instead. */
@Composable
private fun FinishedTitle(words: FinishedWords, modifier: Modifier) {
    val c = MossTheme.colors
    val before = words.before
    val end = buildAnnotatedString {
        if (before != null) withStyle(SpanStyle(color = c.failedWord)) { append(FinishedWords.failed()) }
        append(words.rest)
    }
    if (before != null && words.named && !largeText()) Row(modifier, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        NameText(before, MossType.line, c.secondary, Modifier.weight(1f, fill = false).alignByBaseline())
        FadingText(end, style = MossType.line, color = c.secondary, maxLines = 1, softWrap = false, modifier = Modifier.alignByBaseline())
    } else Text(if (before == null) end else buildAnnotatedString { append("$before "); append(end) }, style = MossType.line, color = c.secondary, modifier = modifier)
}

/** What the working line says while a request is tried again, with how long the turn has run ([since], by the environment's clock; `null`: not known here). */
@Composable
internal fun RetryWords(retry: TurnRetry, since: Long?, modifier: Modifier = Modifier) {
    val fixed = LocalNow.current
    var now by remember { mutableLongStateOf(fixed ?: System.currentTimeMillis()) }
    if (fixed == null && since != null && inFront()) LaunchedEffect(since) { while (isActive) { now = System.currentTimeMillis(); delay(1000) } }
    Text(listOfNotNull(retry.line, since?.let { ThinkingBlock.duration((now - it).coerceAtLeast(0)) }).joinToString("  "), style = MossType.line, color = MossTheme.colors.secondary, modifier = modifier)
}
