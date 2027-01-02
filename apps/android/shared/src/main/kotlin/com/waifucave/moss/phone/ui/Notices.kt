package com.waifucave.moss.phone.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.EngineNotice
import com.waifucave.moss.phone.model.NoticeWords
import com.waifucave.moss.phone.vm.NoticesModel
import kotlinx.coroutines.launch

/** The "Notices" row at the top of a list: with "{n} unseen" when some are unseen. Only drawn while the list is not empty. */
@Composable
fun NoticesRow(model: NoticesModel, onOpen: () -> Unit) {
    val c = MossTheme.colors
    val unseen = model.unseen
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onOpen).semantics(mergeDescendants = true) { role = Role.Button }
            .padding(horizontal = 20.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(MossIcon.Info.vector, null, tint = c.secondary, modifier = Modifier.size(24.dp))
        Spacer(Modifier.width(13.dp))
        Text(phoneText(NoticeWords.row), style = MossType.name, color = c.text, modifier = Modifier.weight(1f))
        if (unseen > 0) Text(NoticeWords.unseen(unseen), style = MossType.line, color = c.waitingText)
        Icon(MossIcon.ChevronRight.vector, null, tint = c.secondary)
    }
}

/** "From MOSS": what the engine has to tell the person. Opening it marks every notice seen, as the desktop does. */
@Composable
fun NoticesScreen(model: NoticesModel, onBack: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val large = largeText()
    val dismissAll: @Composable () -> Unit = {
        TextButton(onClick = { scope.launch { model.dismissAll() } }) { Text(phoneText(NoticeWords.dismissAll)) }
    }
    // Opening the list marks everything seen; a notice that arrives while it is open (the count changes) is seen at once too.
    // Keyed on the count, never on the unseen number: marking seen changes that, and must not cancel its own call.
    LaunchedEffect(model, model.notices.size) { model.openedList() }
    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { Text(phoneText(NoticeWords.title), style = MossType.title) },
                navigationIcon = { RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back"), onClick = onBack) },
                actions = { if (!large && model.notices.isNotEmpty()) dismissAll() },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = androidx.compose.ui.graphics.Color.Transparent),
            )
        },
    ) { pad ->
        Box(Modifier.fillMaxSize().padding(bottom = pad.calculateBottomPadding())) {
            if (model.notices.isEmpty()) EmptyState(MossIcon.Info.vector, phoneText(NoticeWords.title), modifier = Modifier.align(Alignment.Center))
            else LazyColumn(contentPadding = PaddingValues(top = pad.calculateTopPadding() + 12.dp, start = 22.dp, end = 22.dp, bottom = 22.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                model.dismissalError?.let { why -> item { Text(why, style = MossType.footnote, color = c.secondary) } }
                if (large) item { dismissAll() }
                items(model.notices, key = { it.id }) { n -> NoticeCard(n) { scope.launch { model.dismiss(n.id) } } }
            }
        }
    }
}

@Composable
private fun NoticeCard(n: EngineNotice, onDismiss: () -> Unit) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxWidth().cardSurface(c).padding(14.dp)) {
        Text(n.text, style = MossType.body, color = c.text)
        n.said?.let {
            Spacer(Modifier.height(6.dp))
            Text(it, style = MossType.body, color = c.text)
        }
        n.detail?.let {
            Spacer(Modifier.height(6.dp))
            Text(it, style = MossType.line, color = c.secondary)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            val label = phoneText(NoticeWords.dismiss)
            TextButton(onClick = onDismiss, modifier = Modifier.semantics { contentDescription = "$label, ${n.text}" }) { Text(label) }
        }
    }
}
