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
import androidx.compose.ui.semantics.role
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
    // Opening the list marks everything seen; a notice that arrives while it is open (the count changes) is seen at once too.
    // Keyed on the count, never on the unseen number: marking seen changes that, and must not cancel its own call.
    LaunchedEffect(model, model.notices.size) { model.openedList() }
    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { Text(NoticeWords.title, style = MossType.title) },
                navigationIcon = { RoundButton(Icons.AutoMirrored.Filled.ArrowBack, "Back", onClick = onBack) },
                actions = { if (model.notices.isNotEmpty()) TextButton(onClick = { scope.launch { model.dismissAll() } }) { Text(NoticeWords.dismissAll) } },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = androidx.compose.ui.graphics.Color.Transparent),
            )
        },
    ) { pad ->
        Box(Modifier.fillMaxSize().padding(bottom = pad.calculateBottomPadding())) {
            if (model.notices.isEmpty()) EmptyState(Icons.Outlined.Info, NoticeWords.title, modifier = Modifier.align(Alignment.Center))
            else LazyColumn(contentPadding = PaddingValues(top = pad.calculateTopPadding() + 12.dp, start = 22.dp, end = 22.dp, bottom = 22.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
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
