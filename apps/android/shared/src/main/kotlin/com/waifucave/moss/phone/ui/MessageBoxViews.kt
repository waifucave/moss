package com.waifucave.moss.phone.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.MessageBox
import com.waifucave.moss.phone.model.SlashCommand

// What stands over a coding session's composer: the commands of a typed `/`, and the messages that wait for the running turn's end.

@Composable
internal fun CommandList(rows: List<SlashCommand>, pick: (SlashCommand) -> Unit) {
    val c = MossTheme.colors
    Surface(Modifier.padding(horizontal = 12.dp).padding(bottom = 8.dp).fillMaxWidth().testTag("commands"), shape = RoundedCornerShape(24.dp), color = c.card, shadowElevation = 3.dp) {
        // Four rows stand whole; more scroll.
        val list = rememberLazyListState()
        LazyColumn(Modifier.heightIn(max = 240.dp).fadesAtItsFoot { list.canScrollForward }, list, contentPadding = PaddingValues(vertical = 8.dp)) {
            items(rows, key = { it.name }) { row ->
                Column(Modifier.fillMaxWidth().clickable(enabled = row.off == null, role = Role.Button) { pick(row) }.testTag("command-${row.name}").heightIn(min = 56.dp).padding(horizontal = 20.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.Center) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        NameText("/" + row.name, MossType.body, if (row.off == null) c.text else c.secondary)
                        row.takes?.let { NameText(phoneText(it), MossType.line, c.secondary, Modifier.weight(1f, fill = false)) }
                    }
                    if (row.off != null) Text(row.off, style = MossType.footnote, color = c.secondary)
                    else if (row.about.isNotEmpty()) NameText(phoneText(row.about), MossType.footnote, c.secondary)
                }
            }
        }
    }
}

/** What stands at its foot fades out while there is more below, never cut through its words. */
private fun Modifier.fadesAtItsFoot(more: () -> Boolean): Modifier = graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
    drawContent()
    if (more()) {
        val from = size.height - 32.dp.toPx()
        drawRect(Brush.verticalGradient(listOf(Color.Black, Color.Transparent), startY = from, endY = size.height), topLeft = Offset(0f, from), blendMode = BlendMode.DstIn)
    }
}

/** The messages that wait: each a line with what can be done with it. [joins]: one sent now joins the running turn; false: it takes its place. */
@Composable
internal fun WaitingMessages(messages: List<MessageBox.Waiting>, joins: Boolean, sendNow: (MessageBox.Waiting) -> Unit, takeBack: (MessageBox.Waiting) -> Unit) {
    val c = MossTheme.colors
    Surface(Modifier.padding(horizontal = 12.dp).padding(bottom = 8.dp).fillMaxWidth().testTag("waiting-messages"), shape = RoundedCornerShape(24.dp), color = c.card, shadowElevation = 3.dp) {
        Column(Modifier.heightIn(max = 172.dp).verticalScroll(rememberScrollState()).padding(vertical = 2.dp)) {
            for (m in messages) key(m.seq) {
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 20.dp, end = 4.dp).testTag("waiting-${m.seq}"), verticalAlignment = Alignment.CenterVertically) {
                    NameText(m.words.replace('\n', ' '), MossType.line, c.text, Modifier.weight(1f))
                    val files = m.images + m.files
                    if (files > 0) FadingText(if (files == 1) phoneText("1 file") else phoneText("{0} files", files), style = MossType.footnote, color = c.secondary, maxLines = 1, modifier = Modifier.padding(start = 8.dp))
                    LineButton(MossIcon.ArrowUp.vector, if (joins) phoneText("Send now") else phoneText("Stop and send now")) { sendNow(m) }
                    LineButton(MossIcon.Close.vector, phoneText("Take back")) { takeBack(m) }
                }
            }
        }
    }
}

@Composable
private fun LineButton(icon: ImageVector, label: String, onClick: () -> Unit) {
    IconButton(onClick, Modifier.size(48.dp).semantics { contentDescription = label }) { Icon(icon, null, tint = MossTheme.colors.secondary, modifier = Modifier.size(20.dp)) }
}

/** Stop beside Send: Send is the thing to press while something is typed. */
@Composable
internal fun QuietStop(interrupting: Boolean, onClick: () -> Unit) {
    val c = MossTheme.colors
    Box(Modifier.size(44.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = phoneText("Stop") }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(36.dp).background(c.text.copy(alpha = 0.08f), CircleShape), contentAlignment = Alignment.Center) {
            if (interrupting) CircularProgressIndicator(Modifier.size(18.dp), color = c.text, strokeWidth = 2.dp)
            else Icon(MossIcon.Stop.vector, null, tint = c.text, modifier = Modifier.size(20.dp))
        }
    }
}

/** Where the agent takes a message inside its turn a press sends it in at once, and holding lets it wait; elsewhere it waits by itself. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SendWhileWorking(joins: Boolean, enabled: Boolean, fill: androidx.compose.ui.graphics.Color, ink: androidx.compose.ui.graphics.Color, size: androidx.compose.ui.unit.Dp, send: (queue: Boolean) -> Unit) {
    val c = MossTheme.colors
    var menu by remember { mutableStateOf(false) }
    Box {
        Box(Modifier.size(44.dp).clip(CircleShape).combinedClickable(enabled = enabled, role = Role.Button, onLongClickLabel = if (joins) phoneText("Queue") else null,
            onLongClick = if (joins) ({ menu = true }) else null, onClick = { send(false) })
            .semantics { contentDescription = if (joins) phoneText("Send") else phoneText("Queue") }.testTag("send-while-working"), contentAlignment = Alignment.Center) {
            Box(Modifier.size(size).background(fill, CircleShape).alpha(if (enabled) 1f else 0.5f), contentAlignment = Alignment.Center) {
                Icon(MossIcon.ArrowUp.vector, null, tint = ink, modifier = Modifier.size(20.dp))
            }
        }
        DropdownMenu(menu, { menu = false }, shape = RoundedCornerShape(24.dp), containerColor = c.card, properties = androidx.compose.ui.window.PopupProperties(focusable = false)) {
            DropdownMenuItem({ Text(phoneText("Queue")) }, { menu = false; send(true) }, leadingIcon = { Icon(MossIcon.Clock.vector, null) })
        }
    }
}
