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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.PanelTab
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.*

internal suspend fun <T> workReply(read: suspend () -> T): T? =
    try { read().also { currentCoroutineContext().ensureActive() } }
    catch (e: CancellationException) { throw e } catch (_: Exception) { null }

/** Shared only by the open session's conversation and its sheet. Output never goes in the index. */
internal class WorkBoard(val id: String, val client: EngineClient, private val scope: CoroutineScope) {
    var list by mutableStateOf<SessionWork?>(null)
    /** The tasks were asked for once, whatever came of it. */
    var asked by mutableStateOf(false)
        private set
    var jump by mutableStateOf<Long?>(null)
    var pins by mutableStateOf<List<AnswerPin>?>(null)
    var pages by mutableStateOf(emptyList<WorkPage>())
    var busy by mutableStateOf(false)
    var failed by mutableStateOf(false)
    /** Why, where the environment says it. */
    var refusal by mutableStateOf<String?>(null)
        private set
    private var reading = 0
    private var readingPins = 0

    suspend fun readPins() {
        val n = ++readingPins
        val got = workReply { client.pins(id) }
        // A reading that fails keeps what was read before.
        if (n == readingPins && got != null) pins = got
    }

    suspend fun refresh() {
        val n = ++reading
        val got = workReply { client.work(id) }
        // A reading that fails keeps what was read before: a moment without the link says nothing about the tasks.
        if (reading == n) { asked = true; if (got != null) list = got }
    }
    fun change(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        scope.launch {
            try {
                refusal = null
                failed = try { action(); false } catch (e: CancellationException) { throw e } catch (e: Exception) { refusal = (e as? EnvironmentRefused)?.words; true }
                refresh()
            } finally { busy = false }
        }
    }
    fun stop(task: String?) = change { check(client.stopTask(id, task) > 0) }
    fun pin(seq: Long, on: Boolean) = change {
        client.pin(id, seq, on)
        readPins()
    }
    fun open(row: WorkRow? = null, overview: Boolean = false, at: WorkBoard = this) {
        pages = pages + WorkPage(at, row, overview)
    }
}

internal data class WorkPage(val board: WorkBoard, val row: WorkRow?, val overview: Boolean)
internal val LocalWork = compositionLocalOf<WorkBoard?> { null }

@Composable
internal fun sessionWork(row: SessionRow?, sessions: SessionsListModel?, actions: List<ChatMessage>, reconnecting: Boolean,
                         model: ConversationModel, openSession: (SessionRow) -> Unit): WorkBoard? {
    if (row == null || sessions == null || row.chat || row.sideOf != null) return null
    val scope = rememberCoroutineScope()
    val board = remember(row.id, sessions) { WorkBoard(row.id, sessions.client, scope) }
    val front = inFront() && !reconnecting
    val last = if (row.waiting == null) null else actions.lastOrNull { it.action != null }?.id
    LaunchedEffect(board, front, sessions.connection, row.waiting, row.status, last, row.manyAgents?.call) {
        if (front) {
            if (board.list != null) delay(250)
            board.refresh()
        }
    }
    LaunchedEffect(board, front, row.pinsAt) { if (front) board.readPins() }
    val page = board.pages.lastOrNull()
    if (page != null) CompositionLocalProvider(LocalPanels provides remember(model, board) { PanelRow(model, board) }) {
        WorkSheet(row, board, page, sessions) { board.pages = emptyList(); openSession(it) }
    }
    val refused = page?.board?.takeIf { it.failed } ?: board.takeIf { it.failed }
    if (refused != null) AlertDialog(onDismissRequest = { refused.failed = false },
        title = { Text(phoneText("Couldn’t update the session")) },
        text = refused.refusal?.let { why -> { Text(Sealed.visible(why)) } },
        confirmButton = { TextButton(onClick = { refused.failed = false }) { Text("OK") } })
    return board
}

/** Ask for a new label only if this line is still in view four seconds later. */
@Composable
internal fun WorkName(board: WorkBoard?, key: String?, fallback: String, modifier: Modifier = Modifier) {
    var label by remember(board, key) { mutableStateOf<String?>(null) }
    var visible by remember { mutableStateOf(false) }
    var asked by remember(board, key) { mutableStateOf(false) }
    val front = inFront() && visible
    if (board != null && key != null && key.length <= 160) LaunchedEffect(board, front, key) {
        if (!front || label != null) return@LaunchedEffect
        for (ms in listOf(0L, 4000L, 1500L, 2500L, 5000L, 10000L, 20000L)) {
            delay(ms)
            val make = ms == 4000L && !asked
            if (make) asked = true
            val result = workReply { board.client.labels(board.id, listOf(key), make) } ?: break
            label = result.labels[key]
            if (label != null || ms > 0 && key !in result.making) break
        }
    }
    FadingText(label ?: fallback, MossType.body, MossTheme.colors.text,
        modifier.then(if (key == null) Modifier else Modifier.trackVisibility { visible = it }), maxLines = if (largeText()) Int.MAX_VALUE else 2)
}

@Composable
internal fun ProposalLine(board: WorkBoard, proposal: WorkProposal, sessions: SessionsListModel, archived: Boolean, open: (SessionRow) -> Unit) {
    var answering by remember(proposal.id) { mutableStateOf(false) }
    var starting by remember(proposal.id) { mutableStateOf(false) }
    var decided by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun answer(start: Boolean) {
        if (answering) return
        answering = true
        starting = start
        scope.launch {
            failed = try {
                val id = board.client.answerProposal(board.id, proposal.id, start)
                check(!start || id != null)
                decided = id ?: ""
                if (start) sessions.load()
                null
            } catch (e: CancellationException) { throw e } catch (e: Exception) { (e as? EnvironmentRefused)?.words ?: phoneText("Couldn’t answer. Try again.") }
            answering = false
        }
    }
    Card(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val row = sessions.rows.firstOrNull { it.id == (proposal.session ?: decided) }
            when {
                proposal.state == "dismissed" || decided == "" -> Text(phoneText("Not started: {0}", proposal.title))
                proposal.state == "started" || decided != null -> {
                    if (proposal.conversation) Text(phoneText("Started a session that knows this conversation"), style = MossType.footnote)
                    if (row != null) TextButton(onClick = { open(row) }) { Text(row.title ?: proposal.title) }
                    else Text(if (proposal.conversation) proposal.title else phoneText("Started a session · {0}", proposal.title))
                }
                else -> {
                    Text(proposal.title, style = MossType.title, modifier = Modifier.semantics { heading() })
                    proposal.task?.let { task ->
                        SelectionContainer { Text(task) }
                        proposal.root?.let { Text(it + if (proposal.worktree) phoneText(" · New worktree") else "", style = MossType.footnote) }
                        Text(phoneText(proposal.knowledge), style = MossType.name, modifier = Modifier.testTag("proposal-knowledge"))
                        if (!archived) {
                            val answers: @Composable () -> Unit = {
                                TextButton(enabled = !answering, onClick = { answer(false) }, modifier = Modifier.testTag("proposal-dismiss")) { Text(phoneText("Not now")) }
                                Button(enabled = !answering, onClick = { answer(true) }, modifier = Modifier.testTag("proposal-start")) {
                                    Text(if (answering && starting) phoneText("Starting") else phoneText("Start"))
                                }
                            }
                            if (largeText()) Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) { answers() }
                            else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)) { answers() }
                        }
                    }
                    failed?.let { Text(Sealed.visible(it)) }
                }
            }
        }
    }
}

@Composable
private fun WorkSheet(row: SessionRow, root: WorkBoard, page: WorkPage, sessions: SessionsListModel, open: (SessionRow) -> Unit) {
    val board = page.board
    val front = inFront()
    fun close() { root.pages = emptyList() }
    fun back() { root.pages = root.pages.dropLast(1) }
    val column = LocalPanelColumn.current
    val tab = PanelTab.Own(if (root.pages.firstOrNull()?.overview == true) CodePage.Overview else CodePage.Tasks)
    val drawn: @Composable () -> Unit = {
        BackHandler(root.pages.size > 1, ::back)
        Column(Modifier.fillMaxWidth().fillMaxHeight(if (column == null) .9f else 1f)) {
            if (column != null) PanelHead(tab, ::close, within = root.pages.size > 1)
            Column(Modifier.weight(1f).padding(horizontal = 16.dp)) {
            if (column == null || root.pages.size > 1 || page.row != null) Row(verticalAlignment = Alignment.CenterVertically) {
                if (root.pages.size > 1) IconButton(onClick = ::back) { Icon(MossIcon.ArrowLeft.vector, phoneText("Back")) }
                val title = when {
                    page.overview -> phoneText("Overview")
                    page.row?.many != null -> phoneText("Many agents")
                    page.row != null -> phoneText("Task")
                    else -> phoneText("Background tasks")
                }
                NameText(title, MossType.title, MossTheme.colors.text, Modifier.weight(1f))
                if (column == null) TextButton(onClick = ::close) { Text(phoneText("Done")) }
            }
            if (column == null && root.pages.size == 1 && page.row == null) PanelTabs(tab)
            key(page) {
                LaunchedEffect(front) {
                    if (front) do {
                        board.refresh()
                        if ((board.list?.running ?: 0) == 0) break
                        delay(4000)
                    } while (isActive)
                }
                when {
                    page.overview -> WorkOverview(row, board, sessions, ::close, open)
                    page.row != null -> WorkDetail(root, board, page.row, sessions, open)
                    else -> WorkList(root, board)
                }
            }
        }
        }
    }
    if (column != null) Beside(column, drawn) else ModalBottomSheet(onDismissRequest = ::close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MossTheme.colors.background) { drawn() }
}

@Composable
private fun TaskStatus(row: WorkRow) {
    val fixed = LocalNow.current
    var now by remember(row.id) { mutableLongStateOf(System.currentTimeMillis()) }
    if (row.running && fixed == null && inFront()) LaunchedEffect(row.id) {
        while (isActive) { now = System.currentTimeMillis(); delay(1000) }
    }
    val duration = ThinkingBlock.duration(((row.endedAt ?: fixed ?: now) - row.startedAt.coerceAtLeast(0)).coerceAtLeast(0))
    val detail = listOfNotNull(phoneText(row.status).takeUnless { row.running && row.many != null },
        row.many?.let { phoneText("{0} running · {1} finished", it.running, it.finished) },
        if (row.failed > 0) phoneText("Failed") + " · " + row.failed else null,
        row.note, duration.takeIf { row.running || row.endedAt != null })
    Text(detail.joinToString(" · "), color = MossTheme.colors.secondary)
}

internal fun AgentProgress.summary(): String {
    val count = phoneText("{0} running · {1} finished", running, finished)
    return count + (tokens?.takeIf { it > 0 }?.let { phoneText(" · {0} tokens", it) } ?: "")
}

@Composable
internal fun AgentStep(board: WorkBoard, progress: AgentProgress) {
    Row(Modifier.fillMaxWidth().clickable { board.open(board.list?.activeGroup) }
        .heightIn(min = 48.dp).padding(vertical = 6.dp).testTag("agent-step"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Icon(MossIcon.Agent.vector, null, tint = MossTheme.colors.secondary)
        Column(Modifier.weight(1f)) {
            Text(phoneText("Agents"), style = MossType.name, color = MossTheme.colors.text)
            Text(progress.summary(), style = MossType.footnote, color = MossTheme.colors.secondary)
        }
        Icon(MossIcon.ChevronRight.vector, null, tint = MossTheme.colors.secondary)
    }
}

@Composable
internal fun RunningCommand(board: WorkBoard, job: WorkRow) {
    var visible by remember(job.id) { mutableStateOf(false) }
    var command by remember(board.id, job.id, job.startedAt) { mutableStateOf<String?>(null) }
    val read = visible && inFront() && board.pages.isEmpty()
    LaunchedEffect(read, job.id, job.startedAt) {
        if (read && command == null) {
            command = workReply { board.client.taskPrint(board.id, job.id).command }?.takeIf { it.isNotBlank() }
        }
    }
    Column(Modifier.fillMaxWidth().trackVisibility { visible = it }) {
        SelectionContainer {
            Text(command ?: job.title, style = MossType.line.copy(fontFamily = FontFamily.Monospace),
                modifier = Modifier.testTag("running-command"))
        }
        TextButton(onClick = { board.open(job) }) { Text(phoneText("View live output")) }
    }
}

@Composable
internal fun TaskLink(root: WorkBoard, board: WorkBoard, row: WorkRow) {
    ListItem(headlineContent = {
        if (row.of != null || row.many != null) Text(row.title)
        else WorkName(board, row.labelKey, row.title)
    },
        supportingContent = { TaskStatus(row) },
        leadingContent = { Icon(when { row.connector -> MossIcon.Plugin; row.kind == "command" -> MossIcon.Terminal; row.kind == "agent" -> MossIcon.Agent; else -> MossIcon.List }.vector, null) },
        trailingContent = { Icon(MossIcon.ChevronRight.vector, null) },
        modifier = Modifier.clickable { root.open(row, at = board) }.testTag("task-" + row.id))
}

@Composable
internal fun WorkHeading(text: String) {
    Text(text, style = MossType.name, color = MossTheme.colors.secondary, modifier = Modifier.padding(start = 16.dp, top = 18.dp, bottom = 8.dp))
}

@Composable
private fun WorkList(root: WorkBoard, board: WorkBoard) {
    val list = board.list
    if (list == null) { if (board.asked) Text(phoneText("Couldn’t load tasks")) else LinearProgressIndicator(Modifier.fillMaxWidth()); return }
    val (active, ended) = list.top.partition { it.running }
    LazyColumn {
        if (list.tasks.isEmpty()) item { WorkHeading(phoneText("No background tasks")) }
        if (active.isNotEmpty()) {
            item { WorkHeading(phoneText("Running · {0}", list.running)) }
            items(active, key = { it.id }) { TaskLink(root, board, it) }
            if (active.any { it.canStop }) item {
                TextButton(onClick = { board.stop(null) }, enabled = !board.busy) { Text(phoneText("Stop all"), color = MossTheme.colors.destructive) }
            }
        }
        if (ended.isNotEmpty()) {
            item { WorkHeading(phoneText("Finished · {0}", list.finished)) }
            items(ended.sortedWith(compareByDescending<WorkRow> { it.state == "failed" || it.failed > 0 }.thenByDescending { it.endedAt }), key = { it.id }) { TaskLink(root, board, it) }
            item { TextButton(onClick = { board.change { board.client.clearTasks(board.id) } }, enabled = !board.busy) { Text(phoneText("Clear finished")) } }
        }
    }
}

@Composable
private fun WorkDetail(root: WorkBoard, board: WorkBoard, initial: WorkRow, sessions: SessionsListModel, open: (SessionRow) -> Unit) {
    val current = board.list?.tasks?.firstOrNull { it.id == initial.id }
    val row = current ?: initial
    val running = current?.running == true
    val front = inFront()
    val child = remember(row.session) { row.session?.takeIf { it != board.id } }
    val scope = rememberCoroutineScope()
    val nested = remember(child) { child?.let { WorkBoard(it, board.client, scope) } }
    var steps by remember { mutableStateOf<TaskSteps?>(null) }
    var output by remember { mutableStateOf<TaskPrint?>(null) }
    var error by remember { mutableStateOf(false) }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(front, running, row.steps, nested) {
        if (!front || (!row.steps && nested == null)) return@LaunchedEffect
        do {
            if (row.steps) steps = workReply { board.client.taskSteps(board.id, row.id) }
            nested?.refresh()
            if (!running) break
            delay(4000)
        } while (isActive)
    }
    LazyColumn(Modifier.fillMaxWidth()) {
        item {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (row.output && row.labelKey != null) WorkName(board, row.labelKey, phoneText("Background command"))
                else SelectionContainer { Text(row.title, style = MossType.title) }
                if (current != null) TaskStatus(row) else Text(phoneText("No longer listed"), color = MossTheme.colors.secondary)
                row.server?.let { server ->
                    SelectionContainer { Text(server.url, style = MossType.line.copy(fontFamily = FontFamily.Monospace)) }
                    Text(if (server.inside) phoneText("Only within this session") else phoneText("On {0}", server.computer))
                }
                sessions.rows.firstOrNull { it.id == row.session }?.let { other ->
                    TextButton(onClick = { open(other) }) { Text(phoneText("Open session")) }
                }
                if (running && row.canStop) TextButton(onClick = { board.stop(row.id) }, enabled = !board.busy) {
                    Text(phoneText("Stop"), color = MossTheme.colors.destructive)
                }
            }
        }
        output?.let { got ->
            val command = got.command ?: row.title.takeIf { row.labelKey != null }
            if (!command.isNullOrBlank()) item("command") { WorkHeading(if (got.command == null) phoneText("Task title") else phoneText("Command")); Printed(command) }
        }
        if (row.output) item("output") {
            var visible by remember { mutableStateOf(false) }
            Column(Modifier.fillMaxWidth().trackVisibility { visible = it }) {
                WorkHeading(phoneText("Output"))
                if (error) TextButton(onClick = { retry++ }) { Text(phoneText("Retry")) }
                val got = output
                if (got == null) { if (!error) CircularProgressIndicator(Modifier.padding(16.dp)) }
                else {
                    if (got.cut) Text(phoneText("Earlier output omitted"), style = MossType.footnote, modifier = Modifier.padding(horizontal = 16.dp))
                    Printed(got.text.ifEmpty { if (running) phoneText("Waiting for output") else phoneText("No output") })
                }
            }
            LaunchedEffect(front, visible, running, retry) {
                if (!front || !visible) return@LaunchedEffect
                error = false
                do {
                    val got = workReply { board.client.taskPrint(board.id, row.id) }
                    if (got == null) { error = true; break }
                    output = got
                    if (!running) break
                    delay(if (got.text.length > 32_000) 5000L else 2000L)
                } while (isActive)
            }
        }
        steps?.let { got ->
            item { WorkHeading(phoneText("Steps")) }
            if (got.more > 0) item { Text(phoneText("{0} earlier steps", got.more)) }
            items(got.steps) { step -> ListItem(headlineContent = { Text(step.title) }, supportingContent = { Text(step.state) }) }
        }
        if (row.many != null) {
            item { WorkHeading(phoneText("Agents")) }
            items(board.list?.agentsOf(row.id).orEmpty(), key = { "agent-" + it.id }) { TaskLink(root, board, it) }
        }
        if (nested != null && !nested.list?.tasks.isNullOrEmpty()) {
            item { WorkHeading(phoneText("Background tasks")) }
            items(nested.list?.top.orEmpty()) { TaskLink(root, nested, it) }
        }
    }
}

@Composable
private fun Printed(words: String) {
    SelectionContainer { Text(words, style = MossType.line.copy(fontFamily = FontFamily.Monospace),
        modifier = Modifier.fillMaxWidth().padding(16.dp)) }
}
