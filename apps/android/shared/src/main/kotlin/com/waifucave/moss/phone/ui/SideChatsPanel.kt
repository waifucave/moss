package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.SideAsk
import com.waifucave.moss.phone.model.sideTitle
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.SessionBadge
import com.waifucave.moss.phone.vm.SessionsListModel
import com.waifucave.moss.phone.vm.SideAskModel
import com.waifucave.moss.phone.vm.badge
import kotlinx.coroutines.launch

/** A session's side chats: the list, and one of them read and answered as any conversation. [chat]: the one it opens at. [ask]: the question a new
 *  one begins with; null: this session can't hold another. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SideChatsPanel(session: String, sessions: SessionsListModel, cards: CardsModel, chat: String?, ask: SideAskModel?, close: () -> Unit) {
    val c = MossTheme.colors
    var shown by remember(session, chat) { mutableStateOf(chat) }
    // The list stays under a chat opened from it; one opened straight away has it once the person goes back.
    var listed by remember(session, chat) { mutableStateOf(chat == null) }
    val chats = sessions.beside.of(session)
    val open = chats.firstOrNull { it.id == shown }
    if (ask != null) DisposableEffect(ask) { ask.restore(sessions); onDispose { ask.keep(sessions) } }
    if (listed || open == null) ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = c.background) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 16.dp).testTag("side-chats")) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                NameText(if (chats.isEmpty() && ask != null) phoneText("Side chat") else phoneText(SideAsk.MENU), MossType.title, c.text, Modifier.weight(1f))
                TextButton(onClick = close) { Text(phoneText("Done")) }
            }
            if (chats.isEmpty() && ask != null) Text(phoneText(SideAsk.HINT), style = MossType.line, color = c.secondary, modifier = Modifier.padding(vertical = 16.dp).testTag("side-chat-hint"))
            else if (chats.isEmpty()) Text(phoneText("No side chats"), style = MossType.body, color = c.secondary, modifier = Modifier.padding(vertical = 24.dp))
            if (chats.isNotEmpty() && ask != null) Text(phoneText(SideAsk.EARLIER), style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(top = 4.dp).semantics { heading() })
            LazyColumn(Modifier.weight(1f, fill = false)) {
                items(chats, key = { it.id }) { row -> SideChatRow(row, Modifier.testTag("side-chat-" + row.id)) { shown = row.id } }
            }
            if (ask != null) AskBeside(ask) { begun ->
                sessions.keepQuestion(begun.unsent, begun.chat)
                if (sessions.beside.of(session).none { it.id == begun.chat }) sessions.load()
                // The chat takes the page's place; going back from it shows the list.
                shown = begun.chat
                listed = sessions.beside.of(session).none { it.id == begun.chat }
            }
        }
    }
    if (open != null) {
        val model = remember(open.id) { sessions.conversation(open) }
        DisposableEffect(model) { onDispose { sessions.keepSideDraft(model) } }
        val back = { listed = true; shown = null }
        var renaming by remember(open.id) { mutableStateOf(false) }
        var deleting by remember(open.id) { mutableStateOf(false) }
        Dialog(onDismissRequest = back, properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false)) {
            ConversationScreen(model, cards, onBack = back, onRename = { renaming = true },
                onDelete = if (sessions.offersDeletion(open)) ({ deleting = true }) else null)
        }
        if (renaming) SessionActionPanel(open, sessions, CodeAction.Rename, {}) { renaming = false }
        if (deleting) DeleteSessionDialog(open, sessions) { deleting = false }
    }
}

/** The box the first question is written in, with the answer it is about quoted over it. The chat begins as it is sent. */
@Composable
private fun AskBeside(ask: SideAskModel, begun: suspend (SideAskModel.Begun) -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    Column(Modifier.fillMaxWidth().padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ask.note?.let { Text(phoneText(it), style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(horizontal = 4.dp).testTag("side-ask-refused")) }
        Column(Modifier.fillMaxWidth().background(c.softButton, RoundedCornerShape(24.dp)).padding(top = if (ask.about == null) 0.dp else 6.dp)) {
            ask.about?.let { about ->
                Row(Modifier.padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.width(3.dp).height(28.dp).background(c.secondary, RoundedCornerShape(2.dp)))
                    FadingText(remember(about) { SideAsk.quote(about) }, MossType.footnote, c.text, Modifier.weight(1f).padding(horizontal = 10.dp).testTag("side-ask-about"), maxLines = 2)
                    IconButton({ ask.about = null }, enabled = !ask.going) { Icon(MossIcon.Close.vector, phoneText("Don't quote this"), tint = c.text) }
                }
            }
            Row(Modifier.padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.Bottom) {
                Box(Modifier.weight(1f).heightIn(min = 48.dp).padding(vertical = 12.dp), contentAlignment = Alignment.CenterStart) {
                    if (ask.draft.isEmpty()) Text(phoneText(SideAsk.PLACEHOLDER), style = MossType.body, color = c.secondary, modifier = Modifier.clearAndSetSemantics {})
                    BasicTextField(ask.draft, { ask.draft = it }, Modifier.fillMaxWidth().focusRequester(focus).testTag("side-ask-field").semantics { contentDescription = phoneText(SideAsk.PLACEHOLDER) },
                        enabled = !ask.going, textStyle = MossType.body.copy(color = c.text), cursorBrush = SolidColor(c.text), maxLines = 6)
                }
                IconButton({ scope.launch { ask.send()?.let { begun(it) } } }, enabled = ask.canSend, modifier = Modifier.testTag("side-ask-send")) {
                    if (ask.going) CircularProgressIndicator(Modifier.size(20.dp), color = c.secondary, strokeWidth = 2.dp)
                    else Box(Modifier.size(32.dp).background(c.text.copy(alpha = if (ask.canSend) 1f else 0.25f), CircleShape), contentAlignment = Alignment.Center) {
                        Icon(MossIcon.ArrowUp.vector, phoneText("Ask"), tint = c.background, modifier = Modifier.size(20.dp))
                    }
                }
            }
        }
    }
    // Asked about an answer, the person writes at once.
    LaunchedEffect(ask) { if (ask.about != null) { withFrameNanos {}; runCatching { focus.requestFocus() } } }
}

@Composable
private fun SideChatRow(row: SessionRow, modifier: Modifier, open: () -> Unit) {
    val c = MossTheme.colors
    Surface(onClick = open, color = androidx.compose.ui.graphics.Color.Transparent, modifier = modifier.fillMaxWidth().semantics { if (row.badge != SessionBadge.none) stateDescription = row.badge.text }) {
        Row(Modifier.heightIn(min = 52.dp).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(MossIcon.Chat.vector, null, tint = c.text)
            NameText(row.sideTitle, MossType.name, c.text, Modifier.weight(1f))
            if (row.badge != SessionBadge.none) NameText(row.badge.text, MossType.caption, if (row.badge == SessionBadge.needsYou) c.destructive else c.secondary)
        }
    }
}

@Composable
internal fun sideChatWaitsHeight() = with(LocalDensity.current) { maxOf(48.dp, MossType.name.lineHeight.toDp() + 20.dp) + 8.dp }

/** Under a session's title while a side chat of it needs the person: the way straight to that side chat. */
@Composable
internal fun SideChatWaits(chat: SessionRow, open: () -> Unit) {
    val c = MossTheme.colors
    Box(Modifier.fillMaxWidth().height(sideChatWaitsHeight()).padding(start = 16.dp, end = 16.dp, bottom = 8.dp)) {
        Surface(onClick = open, shape = RoundedCornerShape(18.dp), color = c.softButton,
            modifier = Modifier.fillMaxSize().testTag("side-chat-waits").semantics { stateDescription = SessionBadge.needsYou.text }) {
            Row(Modifier.padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Icon(MossIcon.Chat.vector, null, tint = c.text)
                NameText(chat.sideTitle, MossType.name, c.text, Modifier.weight(1f))
                NameText(phoneText(SessionBadge.needsYou.text), MossType.caption, c.destructive)
            }
        }
    }
}
