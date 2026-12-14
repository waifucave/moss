package com.waifucave.moss.phone.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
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
    val label = NoticeWords.row + if (unseen > 0) ", " + NoticeWords.unseen(unseen) else ""
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onOpen).clearAndSetSemantics { contentDescription = label; role = Role.Button }
            .padding(horizontal = 20.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Info, null, tint = c.secondary, modifier = Modifier.size(24.dp))
        Spacer(Modifier.width(13.dp))
        Text(NoticeWords.row, style = MossType.name, color = c.text, modifier = Modifier.weight(1f))
        if (unseen > 0) Text(NoticeWords.unseen(unseen), style = MossType.line, color = c.waiting)
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = c.secondary)
    }
}

/** "From MOSS": what the engine has to tell the person. Opening it marks every notice seen, as the desktop does. */
@Composable
fun NoticesScreen(model: NoticesModel, onBack: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    // A notice that arrives while the list is open is seen at once too.
    LaunchedEffect(model, model.unseen) { if (model.unseen > 0) model.openedList() }
    Scaffold(
        containerColor = c.grouped,
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text(NoticeWords.title, style = MossType.title) },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
                actions = { if (model.notices.isNotEmpty()) TextButton(onClick = { scope.launch { model.dismissAll() } }) { Text(NoticeWords.dismissAll) } },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = c.grouped),
            )
        },
    ) { pad ->
        Box(Modifier.fillMaxSize().padding(pad)) {
            if (model.notices.isEmpty()) EmptyState(Icons.Outlined.Info, NoticeWords.title, modifier = Modifier.align(Alignment.Center))
            else LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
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
        n.detail?.let {
            Spacer(Modifier.height(6.dp))
            Text(it, style = MossType.line, color = c.secondary)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = onDismiss) { Text(NoticeWords.dismiss) }
        }
    }
}
