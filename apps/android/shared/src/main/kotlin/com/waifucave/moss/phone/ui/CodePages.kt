package com.waifucave.moss.phone.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CodeHome(model: NewSessionModel, open: () -> Unit, start: () -> Unit, options: () -> Unit, pending: Boolean, starting: Boolean,
                      newProject: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var agents by remember { mutableStateOf(false) }
    var folders by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf(false) }
    var showLevel by remember { mutableStateOf(false) }
    val focusManager = LocalFocusManager.current
    val box = rememberBoxText(model, { model.prompt }, { model.prompt = it })
    val dictation = rememberDictation(model, covered = showLevel || agents || folders)
    var spoken by remember(model) { mutableStateOf(false) }
    if (dictation.isOn) spoken = true else if (model.prompt.isEmpty()) spoken = false
    if (showLevel) AlertDialog(onDismissRequest = { showLevel = false }, title = { Text("Approval level") },
        text = { Text("The new ${if (model.chat) "chat" else "session"} follows your environment’s level. You can change it once the ${if (model.chat) "chat" else "session"} starts.") },
        confirmButton = { TextButton(onClick = { showLevel = false }) { Text("Done") } })
    LaunchedEffect(model) { if (model.backends.isEmpty()) model.load() }
    Scaffold(containerColor = c.background, topBar = {
        CenterAlignedTopAppBar(modifier = Modifier.softTop(),
            colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = Color.Transparent),
            title = { Text(if (model.chat) "New chat" else "New session", style = MossType.title) },
            navigationIcon = { PanelButton(open) },
            actions = {
                RoundButton(MossIcon.PeopleAdd.vector, "New project", onClick = newProject)
                RoundButton(MossIcon.Controls.vector, "Session options", onClick = options)
            })
    }, bottomBar = {
        Box(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(bottom = LocalTabSpace.current)
            .dismissOnDown { focusManager.clearFocus() }) {
            ComposerFrame(editing, field = { modifier ->
                Box(modifier, contentAlignment = Alignment.CenterStart) {
                    if (model.prompt.isEmpty()) FadingText(dictationHint(dictation, if (model.chat) "Ask or tell me anything" else "Message"), MossType.body, c.secondary, Modifier.fillMaxWidth(),
                        textAlign = if (editing) TextAlign.Start else TextAlign.Center)
                    BasicTextField(box.value, { if (it.text != box.value.text) dictation.off(); box.value = it }, enabled = !starting && !model.starting,
                        textStyle = MossType.body.copy(color = c.text), cursorBrush = SolidColor(c.text), maxLines = 5,
                        modifier = Modifier.fillMaxWidth().onFocusChanged { editing = it.isFocused }.testTag("new-prompt"))
                }
            }, plus = {
                IconButton(onClick = { dictation.end(); options() }, modifier = Modifier.size(44.dp)) { Icon(MossIcon.Plus.vector, "Choose session options", tint = c.text) }
            }, trailing = {
                val mic = ComposerRules.showsMic(starting || model.starting, model.prompt, dictation.here, editing || spoken, dictation.isOn)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (mic) DictationButton(dictation, box, editing)
                    if (model.prompt.isNotBlank()) InverseCircle(36.dp, "Start and send", !starting && !pending && model.canStart, { dictation.off(); start() }) {
                        Icon(MossIcon.ArrowUp.vector, null, tint = c.onInverse)
                    } else if (!mic) Spacer(Modifier.size(44.dp))
                }
            }) {
                val name = model.modelChoices.firstOrNull { it.id == model.model }?.name ?: "Model and effort"
                ModelEffortChip(name, model.effort, { dictation.end(); options() }, Modifier.weight(1f))
                LevelButton(null, null) { showLevel = true }
            }
        }
    }) { pad ->
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(pad).padding(horizontal = 22.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            when {
                starting -> LinearProgressIndicator(Modifier.fillMaxWidth())
                model.loading -> Connecting(compact = true, loading = "Opening Home", retry = { model.load() })
                pending -> TextButton(onClick = start) { Text("Session created. Try opening it again") }
                model.loadFailed -> UnreachableNotice(null, null, { scope.launch { model.load() } })
                else -> {
                    Box(Modifier.fillMaxWidth().padding(vertical = 14.dp), contentAlignment = Alignment.Center) {
                        PersonalShard(null, 64.dp, working = starting)
                    }
                    if (model.chat) Text(chatGreeting(LocalNow.current?.let { 19 } ?: java.time.LocalTime.now().hour), style = MossType.title, color = c.secondary,
                        textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
                    if (model.canChat) StartIn(model)
                    if (!model.chat) Text("Folder", style = MossType.footnote, color = c.secondary)
                    if (!model.chat) Box {
                        OutlinedTextField(model.typedFolder.ifEmpty { model.pickedFolder.orEmpty() },
                            { model.typedFolder = it; model.pickedFolder = null }, modifier = Modifier.fillMaxWidth(),
                            placeholder = { Text("Folder path") }, singleLine = true, shape = RoundedCornerShape(20.dp),
                            colors = OutlinedTextFieldDefaults.colors(unfocusedBorderColor = Color.Transparent,
                                focusedBorderColor = c.secondary, focusedContainerColor = c.softButton, unfocusedContainerColor = c.softButton),
                            leadingIcon = { Icon(MossIcon.FolderOpen.vector, null) },
                            trailingIcon = { IconButton(onClick = { folders = true }, enabled = model.folders.isNotEmpty()) {
                                Icon(MossIcon.ChevronDown.vector, "Recent folders")
                            } })
                        DropdownMenu(folders, { folders = false }) {
                            model.folders.forEach { path ->
                                DropdownMenuItem(text = { NameText(path, MossType.body, c.text) },
                                    onClick = { model.pickedFolder = path; model.typedFolder = ""; folders = false })
                            }
                        }
                    }
                    if (!model.chat) Text("Agent", style = MossType.footnote, color = c.secondary)
                    if (!model.chat) Box {
                        FilledTonalButton(onClick = { agents = true }, shape = RoundedCornerShape(20.dp),
                            colors = ButtonDefaults.filledTonalButtonColors(containerColor = c.softButton, contentColor = c.text),
                            modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
                            AgentMark(model.backend, 24.dp)
                            Spacer(Modifier.width(10.dp))
                            NameText(model.backends.find { it.id == model.backend }?.name ?: "Choose an agent", MossType.body, c.text, Modifier.weight(1f))
                            Icon(MossIcon.ChevronDown.vector, null)
                        }
                        DropdownMenu(agents, { agents = false }) {
                            model.backends.forEach { backend ->
                                DropdownMenuItem(text = { Text(backend.name) }, leadingIcon = { AgentMark(backend.id, 24.dp) },
                                    onClick = { agents = false; scope.launch { model.chooseBackend(backend.id) } })
                            }
                        }
                    }
                    val details = listOfNotNull(model.modelChoices.find { it.id == model.model }?.name, model.effort).joinToString(" · ")
                    if (details.isNotBlank()) TextButton(onClick = options) { NameText(details, MossType.line, c.secondary) }
                    model.errorText?.let { Text(it, color = c.destructive) }
                    // A chat begins with its first message.
                    if (model.prompt.isBlank() && !model.chat) Button(onClick = start, enabled = model.canStart, modifier = Modifier.align(Alignment.End)) {
                        Text("Start session")
                    }
                }
            }
        }
    }
}

/** Where a new one begins: a chat, or a session in a folder. */
@Composable
internal fun StartIn(model: NewSessionModel, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            listOf("Chat" to true, "In a folder" to false).forEachIndexed { i, (words, chat) ->
                SegmentedButton(selected = model.chat == chat, onClick = { scope.launch { model.begin(chat) } }, shape = SegmentedButtonDefaults.itemShape(i, 2),
                    modifier = Modifier.testTag(if (chat) "start-chat" else "start-folder"),
                    colors = SegmentedButtonDefaults.colors(activeContainerColor = c.card, inactiveContainerColor = c.softButton,
                        activeContentColor = c.text, inactiveContentColor = c.text, activeBorderColor = c.stroke, inactiveBorderColor = c.stroke),
                ) { Text(words) }
            }
        }
        if (model.chat) Text("Sees only what you send it", style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
    }
}

/** A chat's greeting, by the hour (the desktop's words). */
internal fun chatGreeting(hour: Int): String = when {
    hour < 5 || hour >= 23 -> "Still awake?"
    hour < 12 -> "Good morning"
    hour < 18 -> "Good afternoon"
    else -> "Good evening"
}

@Composable
internal fun StatusDot(state: String) {
    val c = MossTheme.colors
    val color = when (state.lowercase()) {
        "online" -> c.success
        "running", "working" -> codeAccent()
        "waiting" -> codeAccent()
        "needs you" -> c.destructive
        "failed" -> c.destructive
        else -> c.secondary
    }
    Box(Modifier.size(9.dp).background(color, CircleShape).semantics { contentDescription = state })
}

/** Retain the viewport and filters while another tab or an opened conversation is on screen. */
internal class CodeBrowserState {
    val slots = CanvasSlots()
    val projects = LazyListState()
    val filters = LazyListState()
    var selected by mutableStateOf<String?>(null)
    var folded by mutableStateOf(emptySet<String>())
    var zoom by mutableFloatStateOf(0f)
    var pan by mutableStateOf(Offset.Zero)
}

@Composable
internal fun CodeBrowser(tab: PhoneTab, browser: CodeBrowserState, model: SessionsListModel, client: EngineClient, open: () -> Unit, project: (SessionRow) -> Unit, pick: (SessionRow) -> Unit) {
    var directory by remember { mutableStateOf<CodeDirectory?>(null) }
    var bots by remember { mutableStateOf(emptyList<Bot>()) }
    var refresh by remember { mutableIntStateOf(0) }
    val links = remember(client, browser) { CanvasLinks() }
    LaunchedEffect(client, refresh, tab) {
        // Subscribe first. Keep events in order across snapshot reads, including a link
        // that arrived while session.links was on the wire.
        val inbox = kotlinx.coroutines.channels.Channel<EngineEvent>(128)
        launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) {
            try {
                client.events().collect { event ->
                    when (event) {
                        is EngineEvent.SessionLink, is EngineEvent.SessionRemoved, is EngineEvent.EventsMissed,
                        is EngineEvent.DirectoryChanged, is EngineEvent.SessionChanged -> inbox.send(event)
                        is EngineEvent.Connection -> if (event.state == ConnectionState.Connected) inbox.send(event)
                        else -> Unit
                    }
                }
            } finally { inbox.close() }
        }
        suspend fun refreshDirectory(reconcile: Boolean) {
            try {
                val next = client.codeDirectory()
                if (reconcile) links.snapshot(next)
                directory = next.copy(pairs = links.pairs)
            } catch (e: CancellationException) { throw e } catch (_: Exception) {
                if (directory == null) directory = CodeDirectory(pairs = links.pairs)
            }
            if (tab == PhoneTab.Canvas) try { bots = client.bots() }
            catch (e: CancellationException) { throw e } catch (_: Exception) { /* Keep known bot blocks. */ }
        }
        refreshDirectory(true)
        for (event in inbox) {
            when (event) {
                is EngineEvent.SessionLink -> links.receive(event)
                is EngineEvent.SessionRemoved -> links.remove(event.id)
                is EngineEvent.Connection, is EngineEvent.EventsMissed -> refreshDirectory(true)
                else -> refreshDirectory(false)
            }
            if (directory?.pairs != links.pairs) directory = directory?.copy(pairs = links.pairs)
        }
    }
    val loaded = directory
    if (loaded == null) Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Loading { refresh++ } }
    else CodeBrowserPage(tab, model, loaded, bots, browser, open, project, pick) { refresh++ }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CodeBrowserPage(tab: PhoneTab, model: SessionsListModel, directory: CodeDirectory, bots: List<Bot>,
                            browser: CodeBrowserState, open: () -> Unit, project: (SessionRow) -> Unit, pick: (SessionRow) -> Unit, refresh: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    Scaffold(containerColor = c.background, topBar = {
        CenterAlignedTopAppBar(modifier = Modifier.softTop(), colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = Color.Transparent),
            title = { Text(tab.title, style = MossType.title) }, navigationIcon = { PanelButton(open) },
            actions = { RoundButton(MossIcon.Refresh.vector, "Refresh") { refresh(); scope.launch { model.load() } } })
    }) { pad ->
        Box(Modifier.fillMaxSize()) {
            when {
                !model.loaded -> Loading(Modifier.align(Alignment.Center)) { model.load() }
                model.loadFailed && model.sessions.isEmpty() -> UnreachableNotice(null, null, { refresh(); scope.launch { model.load() } })
                tab == PhoneTab.Environments -> Environments(model.sessions, directory, browser, pad, project, pick)
                else -> {
                    val graph = remember(model.sessions, bots, directory) { canvasGraph(model.sessions, bots, directory) }
                    SessionCanvas(graph, browser, directory, pad, pick)
                }
            }
        }
    }
}

private val CHATS = "" to null as String?

@Composable
private fun Environments(rows: List<SessionRow>, directory: CodeDirectory, browser: CodeBrowserState, pad: PaddingValues, project: (SessionRow) -> Unit, pick: (SessionRow) -> Unit) {
    val c = MossTheme.colors
    val selected = browser.selected
    val folded = browser.folded
    val all = rows.filter { it.archived != true && it.kind != "bot" && it.kind != "side-thread" }.sortedByDescending { it.updatedAt }
    val hosts = (directory.environments + all.map { CodeEnvironment(it.computer, null) }).distinctBy { it.name }
    // The chats are one group: each has a folder of its own that says nothing.
    val groups = all.filter { selected == null || it.computer == selected }.groupBy { if (it.chat) CHATS else it.computer to it.root }
    val list = browser.projects
    val scope = rememberCoroutineScope()
    Column {
        LazyRow(modifier = Modifier.padding(top = pad.calculateTopPadding()), state = browser.filters, horizontalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(horizontal = 16.dp)) {
            item { FilterChip(selected == null, { browser.selected = null; scope.launch { list.scrollToItem(0) } }, shape = CircleShape, border = null, label = { Text("All") }) }
            items(hosts, key = { it.name }) { host ->
                val chosen = selected == host.name
                FilterChip(chosen, { browser.selected = host.name; scope.launch { list.scrollToItem(0) } },
                    border = null, shape = CircleShape, modifier = Modifier.testTag("environment-" + host.name).semantics { this.selected = chosen }, label = { Text(host.name) }, leadingIcon = { StatusDot(host.state ?: "Unknown") })
            }
        }
        LazyColumn(Modifier.fillMaxSize().fadingEdges(list, top = 26.dp, bottom = LocalTabSpace.current).testTag("project-list"), state = list, contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = 18.dp, bottom = LocalTabSpace.current + 18.dp)) {
            (selected ?: hosts.singleOrNull()?.name)?.let { one -> item("screen") { EnvironmentScreenRow(one) } }
            item { Text("Folders", style = MossType.title, modifier = Modifier.padding(vertical = 12.dp)) }
            if (groups.isEmpty()) item { Text("No sessions here yet.", color = c.secondary) }
            groups.forEach { (key, sessions) ->
                val group = key.first + "\u0000" + key.second.orEmpty()
                item("folder-$group") {
                    Row(Modifier.fillMaxWidth().clickable { browser.folded = if (group in folded) folded - group else folded + group }
                        .heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (key == CHATS || !key.second.isNullOrBlank()) IconButton(onClick = { project(sessions.first()) }) {
                            Icon(MossIcon.Pencil.vector, if (key == CHATS) "New chat" else "New session in " + sessions.first().project)
                        }
                        Icon(if (key == CHATS) MossIcon.Chat.vector else if (group in folded) MossIcon.Folder.vector else MossIcon.FolderOpen.vector, null)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            NameText(if (key == CHATS) "Chats" else sessions.first().project.ifBlank { "No folder" }, MossType.name, c.text)
                            if (selected == null && key != CHATS) NameText(key.first, MossType.footnote, c.secondary)
                        }
                        Icon(if (group in folded) MossIcon.ChevronDown.vector else MossIcon.ChevronUp.vector, null, tint = c.secondary)
                    }
                }
                if (group !in folded) items(sessions, key = { it.id }) { row ->
                    Row(Modifier.fillMaxWidth().testTag("project-session-" + row.id).clickable { pick(row) }.padding(start = 36.dp, end = 8.dp)
                        .heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
                            NameText(row.title ?: row.untitled, MossType.body, c.text)
                            NameText(AgentLook.of(row.backend).name + " · " + row.computer, MossType.footnote, c.secondary)
                        }
                        Spacer(Modifier.width(12.dp))
                        SessionMark(row.badge)
                    }
                }
            }
        }
    }
}

@Composable
private fun SessionCanvas(graph: CanvasGraph, browser: CodeBrowserState, directory: CodeDirectory, pad: PaddingValues, pick: (SessionRow) -> Unit) {
    val c = MossTheme.colors
    val density = LocalDensity.current.density
    val initialZoom = (androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp / 584f).coerceIn(.5f, 1f)
    val placed = remember(graph) { browser.slots.place(graph.blocks) }
    val zoom = browser.zoom.takeIf { it > 0 } ?: initialZoom
    val panX = browser.pan.x
    val topInset = pad.calculateTopPadding().value
    val panY = browser.pan.y + topInset
    val lines = c.secondary.copy(alpha = .65f)
    if (graph.blocks.isEmpty()) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("No sessions yet", color = c.secondary) }
        return
    }
    BoxWithConstraints(Modifier.fillMaxSize().background(c.background).clipToBounds().testTag("session-canvas")
        .semantics { stateDescription = "${(zoom * 100).roundToInt()}% zoom, ${graph.lines.size} connections" }
        .pointerInput(browser, density, initialZoom, topInset) {
            detectTransformGestures { centroid, pan, change, _ ->
                val old = browser.zoom.takeIf { it > 0 } ?: initialZoom
                val next = (old * change).coerceIn(.25f, 2.5f)
                val pivot = centroid / density - Offset(0f, topInset)
                browser.pan = (browser.pan - pivot) * (next / old) + pivot + pan / density
                browser.zoom = next
            }
        }) {
        val width = constraints.maxWidth
        val height = constraints.maxHeight
        val points = placed.mapValues { (_, slot) ->
            Offset((panX + (24 + slot.first * 304) * zoom) * density, (panY + (24 + slot.second * 128) * zoom) * density)
        }
        val scale = zoom * density
        val blockWidth = 232 * scale
        val blockHeight = 96 * scale
        Canvas(Modifier.fillMaxSize()) {
            val dash = PathEffect.dashPathEffect(floatArrayOf(6f * scale, 6f * scale))
            for (edge in graph.lines) {
                val from = points[edge.from] ?: continue
                val to = points[edge.to] ?: continue
                val forward = from.x < to.x
                val x0 = if (forward) from.x + blockWidth else from.x
                val x1 = if (forward) to.x else to.x + blockWidth
                val y0 = from.y + blockHeight / 2
                val y1 = to.y + blockHeight / 2
                val sameColumn = from.x == to.x
                val mid = if (sameColumn) from.x + blockWidth + 44 * scale else (x0 + x1) / 2
                val path = Path().apply {
                    moveTo(if (sameColumn) x0 + blockWidth else x0, y0)
                    cubicTo(mid, y0, mid, y1, x1, y1)
                }
                drawPath(path, lines, style = Stroke(width = 2.5f * scale, pathEffect = if (edge.peer) dash else null))
            }
        }
        graph.blocks.forEach { block ->
            val pos = points[block.key] ?: return@forEach
            if (pos.x > width || pos.y > height || pos.x + blockWidth < 0 || pos.y + blockHeight < 0) return@forEach
            key(block.key) {
                val row = block.row
                val state = when {
                    block.agent != null -> block.agent.state
                    row == null -> block.bot?.state?.name ?: "Bot"
                    directory.environments.any { it.name == row.computer && it.state in listOf("offline", "asleep") } -> "Offline"
                    else -> row.badge.text.ifEmpty { "Idle" }
                }
                val meta = when {
                    block.agent != null -> block.agent.model
                    row?.isProjectLead == true -> "Project lead"
                    row?.codingProject != null -> row.codingProject.name
                    else -> listOfNotNull(row?.model, block.effort).joinToString(" · ")
                }
                Surface(modifier = Modifier.offset { IntOffset(pos.x.roundToInt(), pos.y.roundToInt()) }
                    .requiredSize(232.dp, 96.dp).graphicsLayer {
                        transformOrigin = androidx.compose.ui.graphics.TransformOrigin(0f, 0f)
                        scaleX = zoom; scaleY = zoom
                    }.testTag("block-" + block.key),
                    shape = RoundedCornerShape(20.dp), color = c.botBubble) {
                    Row(Modifier.fillMaxSize().then(if (row != null) Modifier.clickable { pick(row) } else Modifier)
                        .padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (row == null) {
                            BotFace(block.title, block.bot?.face, block.bot?.state?.faceMood ?: FaceMood.idle, 34.dp)
                            Spacer(Modifier.width(10.dp))
                        }
                        Column(Modifier.weight(1f)) {
                            NameText(block.title, MossType.name, c.text)
                            if (row != null) NameText(AgentLook.of(row.backend).name + " · " + row.computer, MossType.footnote, c.secondary)
                            if (!meta.isNullOrBlank()) NameText(meta, MossType.footnote, c.secondary)
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                StatusDot(state)
                                Spacer(Modifier.width(6.dp))
                                NameText(state, MossType.footnote, c.secondary)
                            }
                        }
                    }
                }
            }
        }
        if (!directory.linksAvailable) Text("Session links unavailable", style = MossType.footnote,
            color = c.secondary, modifier = Modifier.align(Alignment.BottomStart).padding(bottom = LocalTabSpace.current).background(c.card).padding(10.dp))
        FilledTonalIconButton(onClick = { browser.zoom = initialZoom; browser.pan = Offset.Zero },
            modifier = Modifier.align(Alignment.BottomEnd).padding(bottom = LocalTabSpace.current).padding(12.dp)) { Icon(MossIcon.Focus.vector, "Reset view") }
    }
}
