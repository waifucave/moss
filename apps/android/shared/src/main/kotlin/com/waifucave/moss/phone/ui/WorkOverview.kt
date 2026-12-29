package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.SessionsListModel

/** Same section names and default positions as moss/panel, client/order.ts. */
internal object OverviewOrder {
    val names = listOf("environment", "agents", "connectors", "outputs", "changes", "pins", "tasks")
    fun sections(kept: String): List<String> {
        val order = kept.split(',').map { it.trim() }.filter { it in names }.distinct().toMutableList()
        names.forEachIndexed { index, key ->
            if (key !in order) order.add(if (index == 0) 0 else order.indexOf(names[index - 1]) + 1, key)
        }
        return order
    }
    /** Unrecognised sections retain their slots when this phone saves a new order. */
    fun merged(previous: String, changed: List<String>): String {
        val known = changed.iterator()
        val out = previous.split(',').map { it.trim() }.filter { it.isNotBlank() }.distinct().mapNotNull {
            if (it !in names) it else if (known.hasNext()) known.next() else null
        }
        return (out + known.asSequence().toList()).joinToString(",")
    }
    fun title(key: String) = when (key) {
        "pins" -> phoneText("Pinned answers")
        "tasks" -> phoneText("Background tasks")
        else -> phoneText(key.replaceFirstChar { it.uppercase() })
    }
}

@Composable
internal fun WorkOverview(row: SessionRow, board: WorkBoard, sessions: SessionsListModel, close: () -> Unit, open: (SessionRow) -> Unit) {
    val prefs = LocalContext.current.getSharedPreferences("code.overview", 0)
    var order by remember { mutableStateOf(OverviewOrder.sections(prefs.getString("sections", null).orEmpty())) }
    val op = rememberSheetOperation()
    var remote by remember(board) { mutableStateOf<String?>(null) }
    val features = board.client.code.controls.collectAsState().value.features
    LaunchedEffect(board, features) {
        remote = if ("plugins" in features) workReply { board.client.code.panelOrder() } else null
        remote?.let { order = OverviewOrder.sections(it) }
    }
    var editing by remember { mutableStateOf(false) }
    var folded by remember { mutableStateOf(emptySet<String>()) }
    var options by remember { mutableStateOf<SessionOptions?>(null) }
    var repositories by remember(board) { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(board, row.branch, row.changes, row.updatedAt, sessions.connection) {
        val info = workReply { board.client.code.turnInfo(row.id) }
        val changes = workReply { board.client.code.overview(row.id) }
        repositories = repositoriesForSession(info, changes)
    }
    var outputs by remember { mutableStateOf<SessionOutputs?>(null) }
    var panel by remember { mutableStateOf<CodeAction?>(null) }
    val groups = board.list?.tasks.orEmpty().filter { it.many != null }
    val agents = sessions.rows.filter { (it.parent == board.id || it.startedBy == board.id) && it.archived != true && it.sideOf == null }
    SessionActionPanel(row, sessions, panel, {}, toSession = { panel = null; close() }) { panel = null }
    LaunchedEffect(board, panel) {
        if (panel == null) options = workReply { sessions.options(row.id) }
    }
    LaunchedEffect(board) {
        outputs = workReply { board.client.outputs(board.id) }
        board.readPins()
    }
    fun finish() {
        val previous = remote
        if (previous == null) { editing = false; return }
        op.run(phoneText("Couldn’t save the section order.")) {
            val current = requireNotNull(board.client.code.panelOrder())
            board.client.code.setPanelOrder(OverviewOrder.merged(current, order))
            remote = requireNotNull(board.client.code.panelOrder())
            order = OverviewOrder.sections(remote.orEmpty())
            editing = false
        }
    }
    fun keep(changed: List<String>) {
        order = changed
        prefs.edit().putString("sections", changed.joinToString(",")).apply()
    }
    BackHandler(editing) { finish() }
    LazyColumn(Modifier.testTag("work-overview")) {
        item { Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextButton(enabled = !op.busy, onClick = { if (editing) finish() else editing = true }) { Text(if (editing) phoneText("Finish reordering") else phoneText("Reorder")) }
            if (editing) TextButton(onClick = { keep(OverviewOrder.names) }) { Text(phoneText("Reset order")) }
        } }
        item { op.Status() }
        if (editing) items(order, key = { it }) { key ->
            val at = order.indexOf(key)
            val title = OverviewOrder.title(key)
            fun move(by: Int) { keep(order.toMutableList().apply { removeAt(at); add(at + by, key) }) }
            Row(Modifier.fillMaxWidth().padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(title, modifier = Modifier.weight(1f))
                IconButton(enabled = at > 0, onClick = { move(-1) }) { Icon(MossIcon.ArrowUp.vector, phoneText("Move {0} up", title)) }
                IconButton(enabled = at < order.lastIndex, onClick = { move(1) }) { Icon(MossIcon.ArrowDown.vector, phoneText("Move {0} down", title)) }
            }
        } else for (key in order) {
            val show = when (key) {
                "agents" -> agents.isNotEmpty() || groups.isNotEmpty()
                "connectors" -> !options?.connectors.isNullOrEmpty()
                "outputs" -> !outputs?.items.isNullOrEmpty()
                "pins" -> !board.pins.isNullOrEmpty()
                "tasks" -> board.list != null
                else -> true
            }
            if (!show) continue
            item(key) {
                HorizontalDivider()
                Row(Modifier.fillMaxWidth().clickable { folded = if (key in folded) folded - key else folded + key }
                    .heightIn(min = 52.dp).padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(OverviewOrder.title(key), style = MossType.title, modifier = Modifier.weight(1f))
                    Icon(if (key in folded) MossIcon.ChevronRight.vector else MossIcon.ChevronDown.vector,
                        if (key in folded) phoneText("Expand") else phoneText("Collapse"))
                }
            }
            if (key in folded) continue
            when (key) {
                "environment" -> {
                    item { ListItem(headlineContent = { Text(row.computer) },
                        supportingContent = { Text(listOfNotNull(row.root, row.branch).joinToString(" · ")) }) }
                    if (row.root != null) item { FolderPrograms(board.client, row.id, op) }
                    if (repositories.isNotEmpty()) item { WorkHeading(phoneText("Repositories")) }
                    items(repositories) { repo ->
                        SelectionContainer { Text(repo, Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) }
                    }
                }
                "agents" -> {
                    items(groups) { TaskLink(board, board, it) }
                    items(agents) { agent -> ListItem(headlineContent = { Text(agent.title ?: agent.untitled) },
                        supportingContent = { Text(agent.word.orEmpty()) }, modifier = Modifier.clickable { open(agent) }) }
                }
                "connectors" -> {
                    item { TextButton(onClick = { panel = CodeAction.Options }) { Text(phoneText("Manage connectors")) } }
                    items(options?.connectors.orEmpty()) { item -> ListItem(headlineContent = { Text(item.name) },
                        trailingContent = { Text(if (item.on) phoneText("On") else phoneText("Off")) }) }
                }
                "outputs" -> outputs?.let { files ->
                    items(files.items) { file -> OutputRow(board.client, row.id, file) }
                    if (files.more > 0) item { OutputPages(board.client, row.id, files) }
                    files.away?.let { away -> item { Text(phoneText("{0} is offline", away)) } }
                }
                "changes" -> item { TextButton(onClick = { panel = CodeAction.Changes }) { Text(phoneText("View changes")) } }
                "pins" -> items(board.pins.orEmpty()) { pin -> ListItem(modifier = Modifier.clickable { board.pages = emptyList(); board.jump = pin.seq }, headlineContent = { Text(pin.text) },
                    trailingContent = { IconButton(onClick = { board.pin(pin.seq, false) }, enabled = !board.busy) { Icon(MossIcon.Unpin.vector, phoneText("Unpin answer")) } }) }
                "tasks" -> board.list?.let { list ->
                    items(list.top.filter { it.running && it.many == null }.take(3)) { TaskLink(board, board, it) }
                    item { TextButton(onClick = { board.open() }) { Text(phoneText("All tasks ({0})", list.running + list.finished)) } }
                }
            }
        }
    }
}
