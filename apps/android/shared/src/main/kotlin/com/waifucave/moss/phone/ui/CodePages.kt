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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.onPreviewKeyEvent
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

/** What the start page has open. */
private enum class StartSheet { Place, Browse, Model, Environment, Level, Confirm }

/** Where a new one begins, as on the iPhone: the person's sign and a word in the middle, the choices as pills over the box, and the
 *  first words begin it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CodeHome(model: NewSessionModel, sessions: SessionsListModel, client: EngineClient, open: () -> Unit, start: () -> Unit, openUnsent: () -> Unit,
                      pending: Boolean, starting: Boolean, newProject: () -> Unit, noted: () -> Unit = {}, resume: (SessionRow) -> Unit = {}) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var editing by remember { mutableStateOf(false) }
    var sheet by remember { mutableStateOf<StartSheet?>(null) }
    val focusManager = LocalFocusManager.current
    val box = rememberBoxText(model, { model.prompt }, { model.prompt = it })
    val dictation = rememberDictation(model, covered = sheet != null)
    var spoken by remember(model) { mutableStateOf(false) }
    if (dictation.isOn) spoken = true else if (model.prompt.isEmpty()) spoken = false
    LaunchedEffect(model) { if (model.backends.isEmpty()) model.load() }
    LaunchedEffect(sessions.connection) { if (sessions.connection == ConnectionState.Connected && model.loadFailed) model.load() }
    fun show(next: StartSheet) { dictation.end(); focusManager.clearFocus(); sheet = next }
    val ready = !model.loading && !model.loadFailed
    StartSheets(model, sessions, client, sheet) { sheet = it }
    var others by remember { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(client) { others = try { client.codeDirectory().environments.map { it.name } } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() } }
    val choosesPlace = (others + sessions.sessions.map { it.computer }).any { it != model.hostName }
    Scaffold(containerColor = c.background, topBar = {
        CenterAlignedTopAppBar(modifier = Modifier.softTop(),
            colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = Color.Transparent),
            title = {},
            navigationIcon = { PanelButton(open) },
            actions = { if (LocalDemoExamples.current == null) RoundButton(MossIcon.PeopleAdd.vector, phoneText("New project"), onClick = newProject) })
    }, bottomBar = {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(bottom = LocalTabSpace.current)
            .dismissOnDown { focusManager.clearFocus() }, horizontalAlignment = Alignment.CenterHorizontally) {
            model.errorText?.let { Text(phoneText(it), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 22.dp, vertical = 6.dp).testTag("start-error")) }
            model.note?.let { Text(phoneText(it), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 22.dp, vertical = 6.dp).testTag("start-note")) }
            if (model.note != null && sessions.sessions.none { it.id == model.made }) TextButton(onClick = noted) { Text("OK") }
            else if (pending && !starting) {
                TextButton(onClick = start) { Text(if (model.chat) phoneText("Open created chat") else phoneText("Open created session")) }
                if (model.errorText != null) TextButton(onClick = openUnsent) { Text(phoneText("Open without sending")) }
            } else if (ready) StartPills(model, choosesPlace) { show(it) }
            ComposerFrame(false, field = { modifier ->
                Box(modifier, contentAlignment = Alignment.CenterStart) {
                    if (model.prompt.isEmpty()) FadingText(dictationHint(dictation, if (model.chat) phoneText("Ask or tell me anything") else phoneText("Message")), MossType.body, c.secondary, Modifier.fillMaxWidth(),
                        textAlign = if (editing) TextAlign.Start else TextAlign.Center)
                    BasicTextField(box.value, { if (it.text != box.value.text) dictation.off(); box.value = it }, enabled = !starting && !model.starting,
                        textStyle = MossType.body.copy(color = c.text), cursorBrush = SolidColor(codeAccent()), maxLines = 5,
                        modifier = Modifier.fillMaxWidth().onFocusChanged { editing = it.isFocused }.onPreviewKeyEvent { event ->
                            val k = event.nativeKeyEvent
                            val does = BoxKey.of(k, PhoneKeys.attached(k), box.value.composition != null, working = false) ?: return@onPreviewKeyEvent false
                            if (k.action != android.view.KeyEvent.ACTION_DOWN || k.repeatCount != 0) return@onPreviewKeyEvent true
                            if (does == BoxKey.line) { dictation.off(); box.value = box.value.let { v -> androidx.compose.ui.text.input.TextFieldValue(v.text.replaceRange(v.selection.min, v.selection.max, "\n"), androidx.compose.ui.text.TextRange(v.selection.min + 1)) } }
                            else if (model.prompt.isNotBlank() && !starting && !pending && model.canStart) { dictation.off(); start() }
                            true
                        }.testTag("new-prompt"))
                }
            // As much room at the start as the microphone has at the end: the resting words stay in the middle.
            }, plus = { Spacer(Modifier.width(if (editing || model.prompt.isNotEmpty()) 10.dp else 44.dp)) }, trailing = {
                val mic = ComposerRules.showsMic(starting || model.starting, model.prompt, dictation.here, editing || spoken, dictation.isOn)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (mic) DictationButton(dictation, box, editing)
                    if (model.prompt.isNotBlank()) InverseCircle(32.dp, phoneText("Start and send"), !starting && !pending && model.canStart, { dictation.off(); start() }, fill = codeAccent()) {
                        Icon(MossIcon.ArrowUp.vector, null, tint = arrowOn(codeAccent()), modifier = Modifier.size(20.dp))
                    } else if (!mic) Spacer(Modifier.size(44.dp))
                }
            }) {}
        }
    }) { pad ->
        Box(Modifier.fillMaxSize().dismissOnDown(taps = true) { focusManager.clearFocus() }.padding(pad).padding(horizontal = 22.dp), contentAlignment = Alignment.Center) {
            when {
                model.loading && !starting -> Connecting(compact = true, loading = phoneText("Opening Home"), retry = { model.load() })
                model.loadFailed -> UnreachableNotice(null, null, { scope.launch { model.load() } })
                else -> Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    PersonalShard(null, 64.dp, working = starting || (editing && model.prompt.isNotEmpty()))
                    Text(if (model.chat) chatGreeting(LocalNow.current?.let { 19 } ?: java.time.LocalTime.now().hour) else phoneText("What shall we work on?"),
                        style = MossType.name, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.testTag("start-words"))
                    sessions.privates.lastOrNull()?.let { chat ->
                        OutlinedButton({ resume(chat) }, Modifier.heightIn(min = 48.dp).testTag("resume-private")) { Text(phoneText("Resume private chat"), color = c.text) }
                    }
                    if (sessions.privateGone) {
                        Text(phoneText("Your private chat was deleted: this phone was disconnected for more than a minute."), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.testTag("private-gone"))
                        TextButton({ sessions.saidGone() }) { Text(phoneText("OK")) }
                    }
                }
            }
        }
    }
}

/** The choices over the box: a chat or the folder, the agent or the model, the environment and the level. */
@Composable
private fun StartPills(model: NewSessionModel, choosesPlace: Boolean, show: (StartSheet) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        val fits = Modifier.weight(1f, fill = false)
        if (model.chat) {
            val chatName = if (model.privateChat) phoneText("Private chat") else phoneText("Chat")
            StartPill(MossIcon.Chat, chatName, chatName, "start-in") { show(StartSheet.Place) }
            val words = listOfNotNull(model.modelChoices.firstOrNull { it.id == model.model }?.name, model.effort?.let { ModelGroup.shown(it) }).joinToString(" ")
            Box(Modifier.weight(1f)) { if (words.isNotEmpty()) StartPill(MossIcon.Chip, words, phoneText("Model, {0}", words), "start-model") { show(StartSheet.Model) } }
            // Which environment it is on is a choice only where there is more than one.
            if (choosesPlace && !model.privateChat) {
                val place = model.environment ?: model.hostName
                StartPill(MossIcon.Monitor, place, phoneText("Environment, {0}", place), "start-environment", fits) { show(StartSheet.Environment) }
            }
        } else {
            val folder = model.folder.trimEnd('/').substringAfterLast('/').ifEmpty { phoneText("Folder") }
            StartPill(if (model.worktree == null) MossIcon.Folder else MossIcon.Worktree, folder, (if (model.worktree == null) phoneText("Folder, ") else phoneText("New worktree, ")) + model.folder, "start-in", fits) { show(StartSheet.Place) }
            val agent = model.backends.firstOrNull { it.id == model.backend }?.name ?: phoneText("Agent")
            // An agent's name is short and stands whole; a folder's and an environment's give way.
            StartPill(MossIcon.Chip, agent, phoneText("Agent, {0}", agent), "start-model") { show(StartSheet.Model) }
            val place = model.environment ?: model.hostName
            StartPill(MossIcon.Monitor, place, phoneText("Environment, {0}", place), "start-environment", fits) { show(StartSheet.Environment) }
        }
        StartPill(MossIcon.ShieldPlain, null, model.permission?.let { phoneText(it.title(model.chat)) } ?: phoneText("Approval level"), "start-level") { show(StartSheet.Level) }
    }
}

@Composable
private fun StartPill(icon: MossIcon, words: String?, says: String, tag: String, modifier: Modifier = Modifier, press: () -> Unit) {
    val c = MossTheme.colors
    val sign = @Composable { Icon(icon.vector, null, modifier = Modifier.size(18.dp)) }
    AssistChip(press, label = { if (words == null) sign() else NameText(words, MossType.line, c.text) }, leadingIcon = if (words == null) null else sign,
        shape = CircleShape, border = null, modifier = modifier.heightIn(min = 36.dp).clearAndSetSemantics { testTag = tag; contentDescription = says; role = Role.Button; onClick { press(); true } },
        colors = AssistChipDefaults.assistChipColors(containerColor = c.softButton, labelColor = c.text, leadingIconContentColor = c.text))
}

@Composable
private fun StartSheets(model: NewSessionModel, sessions: SessionsListModel, client: EngineClient, open: StartSheet?, show: (StartSheet?) -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val block = Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(c.softButton)
    when (open) {
        null -> {}
        StartSheet.Browse -> StartFolders(model) { scope.launch { model.begin(false) }; show(null) }
        StartSheet.Place -> BottomSheet(if (model.canChat) phoneText("Chat or folder") else phoneText("Folder"), "start-places", { show(null) }) {
            if (model.canChat) Column(block) {
                SheetRow(phoneText("Chat"), phoneText("Sees only what you send it"), model.chat && !model.privateChat, "start-chat", MossIcon.Chat.vector) { scope.launch { model.begin(true) }; show(null) }
                if (model.environment == null && "private" in model.code.controls.collectAsState().value.features) {
                    SheetRow(phoneText("Private chat"), phoneText("Deleted when you close it or stay disconnected for a minute."), model.privateChat, "start-private") {
                        scope.launch { model.privateStart() }; show(null)
                    }
                }
            }
            SheetSection(phoneText("Folders")) {
                if (LocalDemoExamples.current == null) SheetRow(if (model.cloning != null) phoneText("Clone progress") else phoneText("Browse folders and repositories"),
                    model.worktree?.let { phoneText("New worktree from ") + (it.base ?: phoneText("current commit")) }, false, "start-browse", MossIcon.FolderOpen.vector) { show(StartSheet.Browse) }
                model.folders.forEach { path ->
                    SheetRow(path, null, !model.chat && model.folder == path, "start-folder", MossIcon.Folder.vector) {
                        model.chooseFolder(path)
                        scope.launch { model.begin(false) }
                        show(null)
                    }
                }
                TextField(model.typedFolder, { model.typeFolder(it); if (it.isNotEmpty()) scope.launch { model.begin(false) } }, placeholder = { Text(phoneText("Folder path")) }, singleLine = true,
                    modifier = Modifier.fillMaxWidth().testTag("start-path"),
                    colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
                        focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, cursorColor = c.text))
            }
        }
        StartSheet.Model -> BottomSheet(if (model.chat) phoneText("Model") else phoneText("Agent"), "start-models", { show(null) }) {
            val groups = model.modelGroups
            val here = ModelGroup.groupOf(model.model, groups)
            if (model.chat) Column(block) {
                groups.forEach { g -> SheetRow(g.row, null, g == here, "model-" + g.base.id) { if (g != here) model.chooseModel(g.base.id) } }
            } else Column(block) {
                model.backends.forEach { b -> SheetRow(b.name, null, b.id == model.backend, "agent-" + b.id, leading = { AgentMark(b.id, 24.dp) }) { scope.launch { model.chooseBackend(b.id) } } }
            }
            if (model.options?.known == false) Text(phoneText("This agent shows its models once the session starts."), style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(12.dp))
            Spacer(Modifier.height(16.dp))
            Column(block) {
                if (!model.chat && groups.isNotEmpty()) AdvancedChoice(phoneText("Model"), groups.map { it.row }, groups.indexOf(here)) { model.chooseModel(groups[it].base.id) }
                if (model.efforts.isNotEmpty()) AdvancedChoice(phoneText("Effort"), model.efforts.map { ModelGroup.shown(it) }, model.efforts.indexOf(model.effort)) { model.effort = model.efforts[it] }
                if (here != null && here.hasModes) AdvancedChoice(phoneText("Speed"), here.speeds.map { it.label }, here.speeds.indexOfFirst { it.choice.id == model.model }) { model.chooseModel(here.speeds[it].choice.id) }
            }
        }
        StartSheet.Environment -> BottomSheet(phoneText("Environment"), "start-environments", { show(null) }) {
            var listed by remember { mutableStateOf(emptyList<String>()) }
            LaunchedEffect(client) { listed = try { client.codeDirectory().environments.map { it.name } } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() } }
            Column(block) {
                (listOf(model.hostName) + (listed + sessions.sessions.map { it.computer }).sorted()).distinct().forEach { name ->
                    SheetRow(name, null, name == (model.environment ?: model.hostName), "start-on-$name", MossIcon.Monitor.vector) {
                        scope.launch { model.move(name) }
                        show(null)
                    }
                }
            }
        }
        StartSheet.Level -> BottomSheet(null, "start-levels", { show(null) }) {
            LevelsTop(model.chat)
            Column(block) {
                SheetRow(phoneText("Use environment settings"), null, model.permission == null, "level-none", MossIcon.ShieldPlain.vector) { model.permission = null; show(null) }
                PermissionLevel.choices(model.chat, model.permission).forEach { level ->
                    RowLine()
                    SheetRow(phoneText(level.title(model.chat)), phoneText(level.detail(model.chat)), level == model.permission, "level-" + level.id, level.icon(), risk = level.needsConfirmation) {
                        if (level.needsConfirmation && level != model.permission) show(StartSheet.Confirm) else { model.permission = level; show(null) }
                    }
                }
            }
        }
        StartSheet.Confirm -> ConfirmSheet(model.chat, { model.permission = PermissionLevel.Automatic }) { show(if (model.permission == PermissionLevel.Automatic) null else StartSheet.Level) }
    }
}

/** A chat's greeting, by the hour (the desktop's words). */
internal fun chatGreeting(hour: Int): String = when {
    hour < 5 || hour >= 23 -> phoneText("Still awake?")
    hour < 12 -> phoneText("Good morning")
    hour < 18 -> phoneText("Good afternoon")
    else -> phoneText("Good evening")
}

@Composable
internal fun StatusDot(state: String) {
    val c = MossTheme.colors
    val color = when (state.lowercase()) {
        "online" -> c.success
        "running", "working" -> codeAccent()
        "waiting" -> codeAccent()
        "needs you" -> c.destructive
        else -> c.secondary
    }
    Box(Modifier.size(10.dp).background(color, CircleShape).semantics { contentDescription = state })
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
            actions = { RoundButton(MossIcon.Refresh.vector, phoneText("Refresh")) { refresh(); scope.launch { model.load() } } })
    }) { pad ->
        Box(Modifier.fillMaxSize()) {
            when {
                !model.loaded -> Loading(Modifier.align(Alignment.Center)) { model.load() }
                model.loadFailed && model.sessions.isEmpty() -> UnreachableNotice(null, null, { refresh(); scope.launch { model.load() } })
                tab == PhoneTab.Environments -> Environments(model.rows, directory, browser, pad, project, pick)
                else -> {
                    val graph = remember(model.rows, bots, directory) { canvasGraph(model.rows, bots, directory) }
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
            item { FilterChip(selected == null, { browser.selected = null; scope.launch { list.scrollToItem(0) } }, shape = CircleShape, border = null, label = { Text(phoneText("All")) }) }
            items(hosts, key = { it.name }) { host ->
                val chosen = selected == host.name
                FilterChip(chosen, { browser.selected = host.name; scope.launch { list.scrollToItem(0) } },
                    border = null, shape = CircleShape, modifier = Modifier.testTag("environment-" + host.name).semantics { this.selected = chosen }, label = { Text(host.name) }, leadingIcon = { StatusDot(host.state ?: "Unknown") })
            }
        }
        LazyColumn(Modifier.fillMaxSize().fadingEdges(list, top = 26.dp, bottom = LocalTabSpace.current).testTag("project-list"), state = list, contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = 18.dp, bottom = LocalTabSpace.current + 18.dp)) {
            (selected ?: hosts.singleOrNull()?.name)?.let { one -> item("screen") { EnvironmentScreenRow(one) } }
            item { Text(phoneText("Folders"), style = MossType.title, modifier = Modifier.padding(vertical = 12.dp)) }
            if (groups.isEmpty()) item { Text(phoneText("No sessions here yet."), color = c.secondary) }
            groups.forEach { (key, sessions) ->
                val group = key.first + "\u0000" + key.second.orEmpty()
                item("folder-$group") {
                    Row(Modifier.fillMaxWidth().clickable { browser.folded = if (group in folded) folded - group else folded + group }
                        .heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (key == CHATS) MossIcon.Chat.vector else if (group in folded) MossIcon.Folder.vector else MossIcon.FolderOpen.vector, null)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            NameText(if (key == CHATS) phoneText("Chats") else sessions.first().project.ifBlank { phoneText("No folder") }, MossType.name, c.text)
                            if (selected == null && key != CHATS) NameText(key.first, MossType.footnote, c.secondary)
                        }
                        if (key == CHATS || !key.second.isNullOrBlank()) IconButton(onClick = { project(sessions.first()) }) {
                            Icon(MossIcon.Edit.vector, if (key == CHATS) phoneText("New chat") else phoneText("New session in ") + sessions.first().project, tint = c.secondary, modifier = Modifier.size(22.dp))
                        }
                        Icon(if (group in folded) MossIcon.ChevronDown.vector else MossIcon.ChevronUp.vector, null, tint = c.secondary)
                    }
                }
                if (group !in folded) items(sessions, key = { it.id }) { row ->
                    Row(Modifier.fillMaxWidth().testTag("project-session-" + row.id).clickable { pick(row) }.padding(start = 36.dp, end = 8.dp)
                        .heightIn(min = 52.dp).semantics { stateDescription = AgentLook.of(row.backend).name + ", " + row.computer }, verticalAlignment = Alignment.CenterVertically) {
                        // One line, as in the side panel's list: whose agent it is and where it runs is said, not drawn.
                        NameText(row.title ?: row.untitled, MossType.body, c.text, Modifier.weight(1f))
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
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text(phoneText("No sessions yet"), color = c.secondary) }
        return
    }
    BoxWithConstraints(Modifier.fillMaxSize().background(c.background).clipToBounds().testTag("session-canvas")
        .semantics { stateDescription = phoneText("{0}% zoom, {1} connections", (zoom * 100).roundToInt(), graph.lines.size) }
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
                    row == null -> block.bot?.state?.name ?: phoneText("Bot")
                    directory.environments.any { it.name == row.computer && it.state in listOf("offline", "asleep") } -> phoneText("Offline")
                    else -> row.badge.text.ifEmpty { "Idle" }
                }
                val meta = when {
                    block.agent != null -> block.agent.model
                    row?.isProjectLead == true -> phoneText("Project lead")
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
                            block.bot?.let { BotPicture(it, it.state?.faceMood ?: FaceMood.idle, 34.dp) } ?: BotFace(block.title, null, FaceMood.idle, 34.dp)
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
        if (!directory.linksAvailable) Text(phoneText("Session links unavailable"), style = MossType.footnote,
            color = c.secondary, modifier = Modifier.align(Alignment.BottomStart).padding(bottom = LocalTabSpace.current).background(c.card).padding(10.dp))
        FilledTonalIconButton(onClick = { browser.zoom = initialZoom; browser.pan = Offset.Zero },
            modifier = Modifier.align(Alignment.BottomEnd).padding(bottom = LocalTabSpace.current).padding(12.dp)) { Icon(MossIcon.Focus.vector, phoneText("Reset view")) }
    }
}
