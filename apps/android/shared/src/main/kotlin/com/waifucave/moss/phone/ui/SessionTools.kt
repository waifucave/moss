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
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

internal fun effortNote(value: String) = when (value.lowercase()) {
    "none", "minimal" -> "Minimal reasoning for quick, direct answers."
    "low" -> "Less time on reasoning for simple tasks."
    "medium", "normal" -> "Balances reasoning time and detail."
    "high" -> "More time to reason through complex tasks."
    "xhigh", "max", "extra-high" -> "The most reasoning time for difficult tasks. May use more tokens."
    else -> "Higher effort gives the model more time to reason and may use more tokens."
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
    if (page == CodePage.Icon) {
        fun set(icon: String?) = action.run {
            model.engine.setSessionIcon(id, icon)
            sessions.load()
            close()
        }
        IconPickerSheet(row, SessionIcons.shown(row.icon, row.id), { set(it) }, { set(null) }, ::close)
        if (action.notice != null) AlertDialog(onDismissRequest = ::close, title = { Text("Couldn’t change the icon") }, confirmButton = { TextButton(::close) { Text("Done") } })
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
            else android.widget.Toast.makeText(context, "No answer to copy.", android.widget.Toast.LENGTH_SHORT).show()
            close()
        }
        return
    }
    BottomSheet(page.title, "tools-" + page.name, ::close) {
        action.Status()
        when (page) {
            CodePage.Usage, CodePage.Projects, CodePage.MoveProject, CodePage.Memory, CodePage.Routines ->
                WorkspacePage(page, sessions, row, { model.opens = BoxPanel.Version(it, null, null); close() }, { words ->
                    if (model.draft.isEmpty()) model.draft = words else model.draft += "\n" + words
                    close()
                }, close = ::close)
            CodePage.Terminal -> if (model.terminalOffered) SessionTerminal(model, row, action) else CodeNote("The terminal isn’t available on this connection.")
            CodePage.Export -> ExportPanel(model.engine, row)
            CodePage.Turns -> {
                if (model.hasEarlier) TextButton(onClick = { action.run { model.loadEarlier() } }) { Text("Load earlier answers") }
                model.messages.asReversed().filter { it.role == MessageRole.agent && it.text.isNotBlank() }.forEach { m ->
                    EarlierShown.seqOfMessage(m.id)?.let { seq ->
                        SheetRow(m.text.lineSequence().first().take(140), TimeText.stamp(m.at, nowMs()), false, "turn-jump") {
                            model.targetSeq = seq; close()
                        }
                    }
                }
            }
            CodePage.Transcript -> SheetGroup {
                listOf("short" to "Short", "standard" to "Group steps", "all" to "Every step").forEach { (mode, title) ->
                    SheetRow(title, null, model.turnInfo.mode == mode, "mode-" + mode, enabled = !action.busy) {
                        action.run { sessions.organize(id, SessionEdit.Transcript(mode)); model.turnInfo = model.turnInfo.copy(mode = mode); close() }
                    }
                }
            }
            CodePage.Label -> {
                var label by remember { mutableStateOf(model.turnInfo.label.orEmpty()) }
                CodeField("Label", label, "session-label") { label = it }
                TextButton(enabled = label.trim().length <= 40 && !action.busy, onClick = {
                    val value = label.trim().ifEmpty { null }
                    action.run { sessions.organize(id, SessionEdit.Label(value)); model.turnInfo = model.turnInfo.copy(label = value); close() }
                }) { Text(if (label.isBlank()) "Remove label" else "Save") }
            }
            CodePage.Tools -> {
                var query by remember { mutableStateOf("") }
                CodeField("Find an action", query, "action-search") { query = it }
                SheetGroup {
                    val pages = listOfNotNull(CodePage.Overview.takeUnless { row.chat }, CodePage.Tasks.takeUnless { row.chat }, CodePage.Files, CodePage.Browser,
                        CodePage.Terminal.takeIf { model.terminalOffered },
                        CodePage.Branch.takeUnless { row.chat }, CodePage.Rewind.takeUnless { row.chat },
                        CodePage.Folders.takeIf { FoldersModel.can(row) && box?.folders != null },
                        CodePage.Move.takeIf { MoveModel.can(row) }, CodePage.Context,
                        CodePage.Style.takeIf { !box?.styles.isNullOrEmpty() }, CodePage.Turns, CodePage.Transcript, CodePage.Label, CodePage.Icon, CodePage.Export,
                        CodePage.Projects, CodePage.MoveProject.takeUnless { row.chat || row.isProjectLead || row.parent != null },
                        CodePage.Usage, CodePage.Memory, CodePage.Routines,
                        CodePage.Options, CodePage.Plugins, CodePage.Help)
                    pages.filter { it.title.contains(query, true) }.forEach { to ->
                        SheetRow(to.title, null, false, "tool-" + to.name) { show(to) }
                    }
                    if (!row.chat && "Changes".contains(query, true)) SheetRow("Changes", null, false, "tool-changes") { close(); model.opens = BoxPanel.Changes }
                    if ("Permissions".contains(query, true)) SheetRow("Permissions", null, false, "tool-level") { close(); model.opens = BoxPanel.Permissions }
                }
                box?.many?.let { group ->
                    SheetSection("Next turn") {
                        SheetRow("Many agents", if (group.helpers) "Use the agent’s helpers" else "Up to ${group.atOnce} agents at once",
                            group.on, "many-agents", enabled = !action.busy) { action.run { code.setMany(id, !group.on); model.reloadBox() } }
                    }
                }
            }
            CodePage.Connectors -> {
                SheetRow("Set up plugins", row.computer, false, "setup-plugins") { show(CodePage.Plugins) }
                SheetRow("Session switches", null, false, "connector-switches") { show(CodePage.Options) }
                CodeRead(id, { model.engine.sessionOptions(id) }) { options ->
                    val features = code.controls.collectAsState().value.features
                    options.connectors.forEach { item ->
                        CodeNote(item.name + if (item.on) " · On" else " · Off")
                        if (item.signIn && "plugins" in features) TextButton(enabled = !action.busy, onClick = {
                            action.run("Finish sign-in on ${row.computer}.") {
                                code.connectorSignIn(id, item.id)
                                action.notice = "Finish sign-in on ${row.computer}."
                            }
                        }) { Text("Sign in to ${item.name}") }
                    }
                }
            }
            CodePage.Help -> {
                var query by remember { mutableStateOf("") }
                CodeField("Find command", query, "command-search") { query = it }
                SheetGroup {
                    model.commands.filter { it.name.contains(query.trimStart('/'), true) || it.about.contains(query, true) }.forEach { command ->
                        SheetRow("/" + command.name, command.off ?: command.about, false, "insert-command", enabled = command.off == null) {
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
                row.root?.let { path -> SheetRow("Copy folder path", path, false, "copy-root") { copyMessage(context, path, false) } }
                if (box?.changesFolder == true) SheetRow("Change working folder", row.computer, false, "change-folder", enabled = !model.isRunning && !action.busy) { choose = true }
                BranchPicker(id, code, !model.isRunning, action) { sessions.load() }
            }
            CodePage.Rewind -> RewindPanel(code, id, !model.isRunning, action)
            CodePage.Browser -> BrowserPanel(row, model, action) { close(); browser() }
            else -> Unit
        }
    }
}

@Composable
private fun ContextPanel(model: ConversationModel, id: String, action: SheetOperation) {
    val box = model.box
    val code = model.engine.code
    var refresh by remember { mutableIntStateOf(0) }
    val number = remember { java.text.NumberFormat.getIntegerInstance() }
    CodeRead(refresh, { code.context(id) }) { report ->
        val n = report.tokens
        val window = report.window
        if (n == null || window == null || window <= 0) CodeNote("The agent hasn’t reported context usage.")
        else {
            Text("${if (report.measured) "" else "About "}${number.format(n)} of ${number.format(window)} tokens", style = MossType.name)
            LinearProgressIndicator(progress = { (n.toFloat() / window).coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp))
            report.place?.let { CodeNote("Summary at ${it.limit - it.room} tokens") }
        }
        if (report.compacting != null) CodeNote(if (report.compacting == "now") "Summarising" else "Will summarise after this turn")
        if (box?.compacts == true) TextButton(enabled = !action.busy && !model.isRunning && report.compacting == null,
            contentPadding = PaddingValues(vertical = 8.dp),
            onClick = { action.run { model.compactNow(); refresh++ } }) { Text("Summarise now") }
        box?.auto?.let { auto ->
            SheetSection("Automatic summary") {
                (listOf<CompactSize?>(null) + box.sizes).forEach { choice ->
                    val size = choice ?: auto
                    SheetRow(if (choice == null) "Automatic" else "${number.format(size.limit)} tokens", "Reserve ${number.format(size.room)} tokens",
                        choice?.limit == box.compactAt, "compact-size", enabled = !action.busy) {
                        action.run { code.setCompactAt(id, choice?.limit); model.reloadBox(); refresh++ }
                    }
                }
            }
        }
        if (report.parts.isNotEmpty()) SheetSection("Token counts") {
            report.parts.forEach { part ->
                var open by remember(part) { mutableStateOf(false) }
                SheetRow(part.name, number.format(part.tokens) + (when (part.items.size) { 0 -> ""; 1 -> " · 1 item"; else -> " · ${part.items.size} items" }), open, "context-part",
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
        if (list.current == null && list.branches.isEmpty()) { CodeNote("No branches in this folder."); return@CodeRead }
        fun switch(branch: String, create: Boolean) = action.run("Couldn’t switch branches. Check the working folder on your environment.") {
            val picked = code.switchBranch(id, branch, create)
            action.notice = "On $picked"
            changed()
            refresh++
        }
        list.current?.let { SheetRow("Copy branch", it, false, "copy-branch") { copyMessage(context, it, false) } }
        if (!idle) CodeNote("Switch branches when the turn ends.")
        var name by remember { mutableStateOf("") }
        CodeField("Find or create branch", name, "branch-search") { name = it }
        SheetGroup {
            if (name.isNotBlank() && list.branches.none { it.id == name.trim() }) SheetRow("Create " + name.trim(), "From current commit", false, "branch-create",
                enabled = idle && !action.busy) { switch(name.trim(), true) }
            list.branches.filter { it.title.contains(name, true) }.forEach { branch ->
                SheetRow(branch.title, when { branch.elsewhere -> "In another worktree"; branch.remote -> "Remote"; else -> null },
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
        if (points.isEmpty()) CodeNote("No restore points for this folder.")
        points.forEach { p -> SheetRow(p.text.ifBlank { "Before message" }, java.util.Date(p.at).toString(), false, "choose-point") { point = p } }
    } else {
        TextButton({ point = null }, enabled = !action.busy) { Text("All restore points") }
        CodeRead(chosen, { code.pointLook(id, chosen.id) }) { preview ->
            CodeNote("Restore ${preview.total} files to before “${chosen.text}”. Your conversation stays. The current files are kept as a restore point.")
            if (preview.after > 0) CodeNote("${preview.after} files also changed outside the agent’s turns.")
            if (preview.largeTotal > 0) CodeNote("${preview.largeTotal} large files stay unchanged. " + preview.large.joinToString())
            preview.files.forEach { (path, what) -> CodeNote("$what · $path") }
            if (preview.total > preview.files.size) CodeNote("${preview.total - preview.files.size} more files")
            Button(enabled = idle && preview.total > 0 && !action.busy, onClick = {
                action.run("Couldn’t restore. Review the current files again.") {
                    val total = code.goBack(id, chosen.id, preview.now)
                    point = null
                    action.notice = "Restored $total files."
                }
            }) { Text("Restore files") }
        }
    }
}

@Composable
private fun BrowserPanel(row: SessionRow, model: ConversationModel, action: SheetOperation, watch: () -> Unit) {
    val code = model.engine.code
    var url by remember { mutableStateOf(model.requestedPanel?.takeIf { it.what == "page" }?.url.orEmpty()) }
    fun open(address: String, tab: String? = null) = action.run("Couldn’t open this page on ${row.computer}.") {
        val wanted = code.openPage(row.id, address, tab)
        model.refreshBrowser(wanted)
        if (model.browserTab?.id == wanted) watch() else action.notice = "Page opened. The live view isn’t available yet."
    }
    CodeField("Web address", url, "page-url") { url = it }
    val valid = url.trim().substringBefore(':').lowercase() in listOf("http", "https") && "://" in url && !action.busy
    TextButton(onClick = { open(url.trim()) }, enabled = valid) { Text("Open in new tab") }
    model.browserTab?.let { tab ->
        TextButton(onClick = { open(url.trim(), tab.id) }, enabled = valid) { Text("Open in current tab") }
        SheetRow(tab.title, "Watch this tab", false, "watch-current") { watch() }
    }
    CodeRead(row.id, { code.servers(row.id) }) { list ->
        SheetSection("Development servers") {
            list.notice?.let { CodeNote(it) }
            if (list.servers.isEmpty() && list.notice == null) CodeNote("No running servers found.")
            list.servers.forEach { server ->
                SheetRow(server.title, if (server.inside) "Only session commands can reach this server" else server.url,
                    false, "server-open", enabled = !server.inside && !action.busy) { open(server.url) }
            }
        }
    }
}
