package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.sideTitle
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.SessionBadge
import com.waifucave.moss.phone.vm.SessionsListModel
import com.waifucave.moss.phone.vm.badge

/** A session's side chats: the list, and one of them read and answered as any conversation. [chat]: the one it opens at. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SideChatsPanel(session: String, sessions: SessionsListModel, cards: CardsModel, chat: String?, close: () -> Unit) {
    val c = MossTheme.colors
    var shown by remember(session, chat) { mutableStateOf(chat) }
    // The list stays under a chat opened from it; one opened straight away has it once the person goes back.
    var listed by remember(session, chat) { mutableStateOf(chat == null) }
    val chats = sessions.beside.of(session)
    val open = chats.firstOrNull { it.id == shown }
    if (listed || open == null) ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = c.background) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 16.dp).testTag("side-chats")) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                NameText("Side chats", MossType.title, c.text, Modifier.weight(1f))
                TextButton(onClick = close) { Text("Done") }
            }
            if (chats.isEmpty()) Text("No side chats", style = MossType.body, color = c.secondary, modifier = Modifier.padding(vertical = 24.dp))
            LazyColumn {
                items(chats, key = { it.id }) { row -> SideChatRow(row, Modifier.testTag("side-chat-" + row.id)) { shown = row.id } }
            }
        }
    }
    if (open != null) {
        val model = remember(open.id) { sessions.conversation(open) }
        val back = { listed = true; shown = null }
        Dialog(onDismissRequest = back, properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false)) {
            ConversationScreen(model, cards, onBack = back)
        }
    }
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
                NameText(SessionBadge.needsYou.text, MossType.caption, c.destructive)
            }
        }
    }
}
