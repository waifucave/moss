package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.platform.LocalContext
import com.waifucave.moss.phone.vm.*
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

internal fun effortNote(value: String) = when (value.lowercase()) {
    "none", "minimal" -> phoneText("Minimal reasoning for quick, direct answers.")
    "low" -> phoneText("Less time on reasoning for simple tasks.")
    "medium", "normal" -> phoneText("Balances reasoning time and detail.")
    "high" -> phoneText("More time to reason through complex tasks.")
    "xhigh", "max", "extra-high" -> phoneText("The most reasoning time for difficult tasks. May use more tokens.")
    else -> phoneText("Higher effort gives the model more time to reason and may use more tokens.")
}

@Composable
internal fun NextWords(model: ConversationModel) {
    val last = model.messages.lastOrNull { it.role in listOf(MessageRole.user, MessageRole.agent) } ?: return
    if (model.isRunning || model.draft.isNotEmpty() || last.role != MessageRole.agent || model.reconnecting ||
        model.question != null || model.box == null || model.currentSession?.sideOf != null) return
    var suggestions by remember(model, last.id) { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(model, last.id) { suggestions = workReply { model.suggestions() }.orEmpty() }
    if (suggestions.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        suggestions.forEach { words -> SuggestionChip({ if (model.draft.isEmpty()) model.draft = words }, { Text(words) }) }
    }
}

@Composable
internal fun SessionTools(page: CodePage, row: SessionRow, model: ConversationModel, sessions: SessionsListModel, browser: () -> Unit) {
    val context = LocalContext.current
    val code = model.engine.code
    val box = model.box
    val id = row.id
    val action = rememberSheetOperation()
    fun close() { model.page = null }
    fun show(page: CodePage) { model.page = page }
    var choose by remember { mutableStateOf(false) }
    var clone by remember { mutableStateOf<String?>(null) }
    if (choose) {
        FolderBrowser(code, row.computer, null, clone, { clone = it }, { choose = false }, worktrees = false) { path, _ ->
            choose = false
            action.run { code.changeFolder(id, path); sessions.load(); close() }
        }
        return
    }
    if (page == CodePage.Simulator) {
        val column = LocalPanelColumn.current
        if (column != null) Beside(column) { SimulatorPanel(model.engine, row, ::close) }
        else Dialog(::close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            SimulatorPanel(model.engine, row, ::close)
        }
        return
    }
    if (page == CodePage.Plugins) {
        Dialog(::close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            val settings = remember(id) { SettingsModel(model.engine, appVersion(context), PhoneApp.code) }
            SettingsScreen(settings, "MOSS Code", {}, ::close, only = "plugins")
        }
        return
    }
    if (page == CodePage.Copy) {
        LaunchedEffect(id) {
            val answer = model.messages.lastOrNull { it.role == MessageRole.agent && it.text.isNotBlank() }
            if (answer != null) copyMessage(context, answer.text, false)
            else android.widget.Toast.makeText(context, phoneText("No answer to copy."), android.widget.Toast.LENGTH_SHORT).show()
            close()
        }
        return
    }
    val panel = page in setOf(CodePage.Terminal, CodePage.Browser, CodePage.Connectors)
    val drawn: @Composable ColumnScope.() -> Unit = {
        action.Status()
        when (page) {
            CodePage.Usage, CodePage.Projects, CodePage.MoveProject, CodePage.Memory, CodePage.Routines ->
                WorkspacePage(page, sessions, row, { model.opens = BoxPanel.Version(it, null, null); close() }, { words ->
                    if (model.draft.isEmpty()) model.draft = words else model.draft += "\n" + words
                    close()
                }, close = ::close)
            CodePage.Terminal -> if (model.terminalOffered) SessionTerminal(model, row, action) else CodeNote(phoneText("The terminal isn’t available on this connection."))
            CodePage.Export -> ExportPanel(model.engine, row)
            CodePage.Turns -> {
                if (model.hasEarlier) TextButton(onClick = { action.run { model.loadEarlier() } }) { Text(phoneText("Load earlier answers")) }
                model.messages.asReversed().filter { it.role == MessageRole.agent && it.text.isNotBlank() }.forEach { m ->
                    EarlierShown.seqOfMessage(m.id)?.let { seq ->
                        SheetRow(m.text.lineSequence().first().take(140), TimeText.stamp(m.at, nowMs()), false, "turn-jump") {
                            model.targetSeq = seq; close()
                        }
                    }
                }
            }
            CodePage.Transcript -> SheetGroup {
                listOf("short" to phoneText("Short"), "standard" to phoneText("Group steps"), "all" to phoneText("Every step")).forEach { (mode, title) ->
                    SheetRow(title, null, model.turnInfo.mode == mode, "mode-" + mode, enabled = !action.busy) {
                        action.run { sessions.organize(id, SessionEdit.Transcript(mode)); model.turnInfo = model.turnInfo.copy(mode = mode); close() }
                    }
                }
            }
            CodePage.Label -> {
                var label by remember { mutableStateOf(model.turnInfo.label.orEmpty()) }
                // Those that are in use already, to be used again.
                var used by remember { mutableStateOf(emptyList<String>()) }
                LaunchedEffect(id) { used = workReply { usedLabels(model.engine.codeDirectory().details.values.mapNotNull { it.turn?.label }) }.orEmpty() }
                CodeField(phoneText("Label"), label, "session-label") { label = it }
                val offered = used.filter { it != label.trim() }
                if (offered.isNotEmpty()) SheetSection(phoneText("Labels")) { offered.forEach { name -> SheetRow(name, null, false, "label-use", enabled = !action.busy) { label = name } } }
                TextButton(enabled = label.trim().length <= 40 && !action.busy, onClick = {
                    val value = label.trim().ifEmpty { null }
                    action.run { sessions.organize(id, SessionEdit.Label(value)); model.turnInfo = model.turnInfo.copy(label = value); close() }
                }) { Text(if (label.isBlank()) phoneText("Remove label") else phoneText("Save")) }
            }
            CodePage.Tools -> {
                var query by remember { mutableStateOf("") }
                if (!row.chat && "pluginPanels" in code.controls.collectAsState().value.features) LaunchedEffect(id) { workReply { model.engine.host(PanelCalls.list(id)) }?.let(model.panels::know) }
                CodeField(phoneText("Find an action"), query, "action-search") { query = it }
                SheetGroup {
                    val pages = listOfNotNull(CodePage.Overview.takeUnless { row.chat }, CodePage.Tasks.takeUnless { row.chat }, CodePage.Files, CodePage.Browser,
                        CodePage.Terminal.takeIf { model.terminalOffered },
                        CodePage.Simulator.takeIf { !row.chat && "simulator" in code.controls.collectAsState().value.features },
                        CodePage.Branch.takeUnless { row.chat }, CodePage.Rewind.takeUnless { row.chat },
                        CodePage.Folders.takeIf { FoldersModel.can(row) && box?.folders != null },
                        CodePage.Move.takeIf { MoveModel.can(row) }, CodePage.Context,
                        CodePage.Style.takeIf { !box?.styles.isNullOrEmpty() }, CodePage.Turns, CodePage.Transcript, CodePage.Label, CodePage.Export,
                        CodePage.Projects, CodePage.MoveProject.takeUnless { row.chat || row.isProjectLead || row.parent != null },
                        CodePage.Usage, CodePage.Memory, CodePage.Routines,
                        CodePage.Options, CodePage.Connectors, CodePage.Plugins, CodePage.Help)
                    pages.filter { phoneText(it.title).contains(query, true) }.forEach { to ->
                        SheetRow(phoneText(to.title), null, false, "tool-" + to.name) { show(to) }
                    }
                    if (!row.chat && phoneText("Changes").contains(query, true)) SheetRow(phoneText("Changes"), null, false, "tool-changes") { close(); model.opens = BoxPanel.Changes }
                    model.panels.added.filter { it.title.contains(query, true) }.forEach { added -> SheetRow(added.title, phoneText("From plugins"), false, "tool-plugin-" + added.id) { close(); model.pluginPanel = added } }
                    if (phoneText("Permissions").contains(query, true)) SheetRow(phoneText("Permissions"), null, false, "tool-level") { close(); model.opens = BoxPanel.Permissions }
                }
                box?.many?.let { group ->
                    SheetSection(phoneText("Next turn")) {
                        SheetRow(phoneText("Many agents"), if (group.helpers) phoneText("Use the agent’s helpers") else phoneText("Up to {0} agents at once", group.atOnce),
                            group.on, "many-agents", enabled = !action.busy) { action.run { code.setMany(id, !group.on); model.reloadBox() } }
                    }
                }
            }
            CodePage.Connectors -> {
                SheetRow(phoneText("Set up plugins"), row.computer, false, "setup-plugins") { show(CodePage.Plugins) }
                SheetRow(phoneText("Session switches"), null, false, "connector-switches") { show(CodePage.Options) }
                CodeRead(id, { model.engine.sessionOptions(id) }) { options ->
                    val features = code.controls.collectAsState().value.features
                    options.connectors.forEach { item ->
                        CodeNote(item.name + if (item.on) phoneText(" · On") else phoneText(" · Off"))
                        SessionPageLinks(item, id, model.engine)
                        if (item.signIn && "plugins" in features) TextButton(enabled = !action.busy, onClick = {
                            action.run(phoneText("Finish sign-in on {0}.", row.computer)) {
                                code.connectorSignIn(id, item.id)
                                action.notice = phoneText("Finish sign-in on {0}.", row.computer)
                            }
                        }) { Text(phoneText("Sign in to {0}", item.name)) }
                    }
                }
            }
            CodePage.Help -> {
                var query by remember { mutableStateOf("") }
                CodeField(phoneText("Find command"), query, "command-search") { query = it }
                SheetGroup {
                    model.commands.filter { it.name.contains(query.trimStart('/'), true) || phoneText(it.about).contains(query, true) }.forEach { command ->
                        SheetRow("/" + command.name, phoneText(command.off ?: command.about), false, "insert-command", enabled = command.off == null) {
                            model.draft = "/" + command.name + " " + model.draft
                            close()
                        }
                    }
                }
            }
            CodePage.Context -> ContextPanel(model, id, action)
            CodePage.Style -> SheetGroup {
                box?.styles?.forEach { style ->
                    SheetRow(style.name, style.about, style.id == box.style, "set-style", enabled = !action.busy) {
                        action.run { code.setStyle(id, style.id); model.reloadBox() }
                    }
                }
            }
            CodePage.Branch -> {
                row.root?.let { path -> SheetRow(phoneText("Copy folder path"), path, false, "copy-root") { copyMessage(context, path, false) } }
                if (row.root != null) FolderPrograms(model.engine, id, action)
                if (box?.changesFolder == true) SheetRow(phoneText("Change working folder"), row.computer, false, "change-folder", enabled = !model.isRunning && !action.busy) { choose = true }
                BranchPicker(id, code, !model.isRunning, action) { sessions.load() }
            }
            CodePage.Rewind -> RewindPanel(code, id, !model.isRunning, action)
            CodePage.Simulator -> Unit // shown in its own full-height dialog above
            CodePage.Browser -> BrowserPanel(row, model, action) { close(); browser() }
            else -> Unit
        }
    }
    val column = LocalPanelColumn.current?.takeIf { panel }
    if (column != null) Beside(column) {
        Column(Modifier.fillMaxSize().testTag("tools-" + page.name)) {
            PanelHead(PanelTab.Own(page), ::close)
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 20.dp), content = drawn)
        }
    } else BottomSheet(phoneText(page.title), "tools-" + page.name, ::close, under = { if (panel) PanelTabs(PanelTab.Own(page), Modifier.padding(horizontal = 16.dp)) }, content = drawn)
}

/** The labels in use, each once, in their order. */
internal fun usedLabels(all: List<String>): List<String> = all.filter { it.isNotBlank() }.distinct().sortedWith(String.CASE_INSENSITIVE_ORDER)

@Composable
private fun ContextPanel(model: ConversationModel, id: String, action: SheetOperation) {
    val box = model.box
    val code = model.engine.code
    var refresh by remember { mutableIntStateOf(0) }
    val number = remember { java.text.NumberFormat.getIntegerInstance() }
    CodeRead(refresh, { code.context(id) }) { report ->
        val n = report.tokens
        val window = report.window
        if (n == null || window == null || window <= 0) CodeNote(phoneText("The agent hasn’t reported context usage."))
        else {
            Text(phoneText("{0}{1} of {2} tokens", if (report.measured) "" else phoneText("About "), number.format(n), number.format(window)), style = MossType.name)
            LinearProgressIndicator(progress = { (n.toFloat() / window).coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp))
            report.place?.let { CodeNote(phoneText("Summary at {0} tokens", it.limit - it.room)) }
        }
        if (report.compacting != null) CodeNote(if (report.compacting == "now") phoneText("Summarising") else phoneText("Will summarise after this turn"))
        if (box?.compacts == true) TextButton(enabled = !action.busy && !model.isRunning && report.compacting == null,
            contentPadding = PaddingValues(vertical = 8.dp),
            onClick = { action.run { model.compactNow(); refresh++ } }) { Text(phoneText("Summarise now")) }
        box?.auto?.let { auto ->
            SheetSection(phoneText("Automatic summary")) {
                (listOf<CompactSize?>(null) + box.sizes).forEach { choice ->
                    val size = choice ?: auto
                    SheetRow(if (choice == null) phoneText("Automatic") else phoneText("{0} tokens", number.format(size.limit)), phoneText("Reserve {0} tokens", number.format(size.room)),
                        choice?.limit == box.compactAt, "compact-size", enabled = !action.busy) {
                        action.run { code.setCompactAt(id, choice?.limit); model.reloadBox(); refresh++ }
                    }
                }
            }
        }
        if (report.parts.isNotEmpty()) SheetSection(phoneText("Token counts")) {
            report.parts.forEach { part ->
                var open by remember(part) { mutableStateOf(false) }
                SheetRow(part.name, number.format(part.tokens) + (when (part.items.size) { 0 -> ""; 1 -> phoneText(" · 1 item"); else -> phoneText(" · {0} items", part.items.size) }), open, "context-part",
                    enabled = part.items.isNotEmpty()) { open = !open }
                if (open) part.items.forEach { (name, count) -> CodeNote("$name · $count") }
            }
        }
    }
}

@Composable
private fun BranchPicker(id: String, code: CodeTools, idle: Boolean, action: SheetOperation, changed: suspend () -> Unit) {
    val context = LocalContext.current
    var refresh by remember { mutableIntStateOf(0) }
    CodeRead(refresh, { code.branches(id) }) { list ->
        if (list.current == null && list.branches.isEmpty()) { CodeNote(phoneText("No branches in this folder.")); return@CodeRead }
        fun switch(branch: String, create: Boolean) = action.run(phoneText("Couldn’t switch branches. Check the working folder on your environment.")) {
            val picked = code.switchBranch(id, branch, create)
            action.notice = phoneText("On {0}", picked)
            changed()
            refresh++
        }
        list.current?.let { SheetRow(phoneText("Copy branch"), it, false, "copy-branch") { copyMessage(context, it, false) } }
        if (!idle) CodeNote(phoneText("Switch branches when the turn ends."))
        var name by remember { mutableStateOf("") }
        CodeField(phoneText("Find or create branch"), name, "branch-search") { name = it }
        SheetGroup {
            if (name.isNotBlank() && list.branches.none { it.id == name.trim() }) SheetRow(phoneText("Create ") + name.trim(), phoneText("From current commit"), false, "branch-create",
                enabled = idle && !action.busy) { switch(name.trim(), true) }
            list.branches.filter { it.title.contains(name, true) }.forEach { branch ->
                SheetRow(branch.title, when { branch.elsewhere -> phoneText("In another worktree"); branch.remote -> phoneText("Remote"); else -> null },
                    branch.id == list.current, "branch-switch", enabled = idle && !action.busy && !branch.elsewhere && branch.id != list.current) { switch(branch.id, false) }
            }
        }
    }
}

@Composable
private fun RewindPanel(code: CodeTools, id: String, idle: Boolean, action: SheetOperation) {
    var point by remember { mutableStateOf<FilePoint?>(null) }
    val chosen = point
    if (chosen == null) CodeRead(id, { code.points(id) }) { points ->
        if (points.isEmpty()) CodeNote(phoneText("No restore points for this folder."))
        points.forEach { p -> SheetRow(p.text.ifBlank { phoneText("Before message") }, java.util.Date(p.at).toString(), false, "choose-point") { point = p } }
    } else {
        TextButton({ point = null }, enabled = !action.busy) { Text(phoneText("All restore points")) }
        CodeRead(chosen, { code.pointLook(id, chosen.id) }) { preview ->
            CodeNote(phoneText("Restore {0} files to before “{1}”. Your conversation stays. The current files are kept as a restore point.", preview.total, chosen.text))
            if (preview.after > 0) CodeNote(phoneText("{0} files also changed outside the agent’s turns.", preview.after))
            if (preview.largeTotal > 0) CodeNote(phoneText("{0} large files stay unchanged. ", preview.largeTotal) + preview.large.joinToString())
            preview.files.forEach { (path, what) -> CodeNote("$what · $path") }
            if (preview.total > preview.files.size) CodeNote(phoneText("{0} more files", preview.total - preview.files.size))
            Button(enabled = idle && preview.total > 0 && !action.busy, onClick = {
                action.run(phoneText("Couldn’t restore. Review the current files again.")) {
                    val total = code.goBack(id, chosen.id, preview.now)
                    point = null
                    action.notice = phoneText("Restored {0} files.", total)
                }
            }) { Text(phoneText("Restore files")) }
        }
    }
}

@Composable
private fun BrowserPanel(row: SessionRow, model: ConversationModel, action: SheetOperation, watch: () -> Unit) {
    val code = model.engine.code
    var url by remember { mutableStateOf(model.requestedPanel?.takeIf { it.what == "page" }?.url.orEmpty()) }
    fun open(address: String, tab: String? = null) = action.run(phoneText("Couldn’t open this page on {0}.", row.computer)) {
        val wanted = code.openPage(row.id, address, tab)
        model.refreshBrowser(wanted)
        if (model.browserTab?.id == wanted) watch() else action.notice = phoneText("Page opened. The live view isn’t available yet.")
    }
    CodeField(phoneText("Web address"), url, "page-url") { url = it }
    val valid = url.trim().substringBefore(':').lowercase() in listOf("http", "https") && "://" in url && !action.busy
    TextButton(onClick = { open(url.trim()) }, enabled = valid) { Text(phoneText("Open in new tab")) }
    model.browserTab?.let { tab ->
        TextButton(onClick = { open(url.trim(), tab.id) }, enabled = valid) { Text(phoneText("Open in current tab")) }
        SheetRow(tab.title, phoneText("Watch this tab"), false, "watch-current") { watch() }
    }
    CodeRead(row.id, { code.servers(row.id) }) { list ->
        SheetSection(phoneText("Development servers")) {
            list.notice?.let { CodeNote(it) }
            if (list.servers.isEmpty() && list.notice == null) CodeNote(phoneText("No running servers found."))
            list.servers.forEach { server ->
                SheetRow(server.title, if (server.inside) phoneText("Only session commands can reach this server") else server.url,
                    false, "server-open", enabled = !server.inside && !action.busy) { open(server.url) }
            }
        }
    }
}
