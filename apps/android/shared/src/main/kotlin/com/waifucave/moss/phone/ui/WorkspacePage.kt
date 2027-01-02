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
import androidx.compose.ui.Alignment

@Composable
internal fun WorkspacePage(page: CodePage, sessions: SessionsListModel, row: SessionRow?, open: (String) -> Unit,
                           suggest: ((String) -> Unit)?, initialRoutine: CodingRoutine? = null, close: () -> Unit) {
    val code = sessions.client.code
    val op = rememberSheetOperation()
    op.Status()
    var refresh by remember { mutableIntStateOf(0) }
    suspend fun show(id: String) {
        sessions.load()
        if (sessions.rows.any { it.id == id }) open(id) else op.notice = phoneText("Session isn’t available yet.")
    }
    when (page) {
        CodePage.Memory -> Notes(code, op)
        CodePage.Usage -> UsagePanel(sessions)
        CodePage.Older -> OlderConversations(code)
        CodePage.Import -> ImportConversation(code, op, ::show)
        CodePage.Routines -> CodingSchedules(sessions, row, op, initialRoutine, ::show)
        CodePage.Projects, CodePage.MoveProject -> {
            var selected by remember { mutableStateOf(row?.codingProject?.id.takeIf { page == CodePage.Projects }) }
            val id = selected
            fun move(project: String?) {
                val session = row ?: return
                op.run { code.moveToProject(session.id, project); sessions.load(); close() }
            }
            if (id == null) {
                var query by remember { mutableStateOf("") }
                var finished by remember { mutableStateOf(false) }
                var byName by remember { mutableStateOf(false) }
                CodeField(phoneText("Find project"), query, "project-search") { query = it }
                Row {
                    if (page == CodePage.Projects) FilterChip(finished, { finished = !finished }, { Text(phoneText("Finished")) })
                    TextButton({ byName = !byName }) { Text(if (byName) phoneText("Sort by activity") else phoneText("Sort by name")) }
                }
                if (page == CodePage.MoveProject && row?.codingProject != null) TextButton({ move(null) }) { Text(phoneText("Remove from project")) }
                CodeRead(refresh, { code.projects() }) { projects ->
                    val shown = projects.filter { it.finished == finished && it.name.contains(query, true) }
                    val sorted = if (byName) shown.sortedBy { it.name.lowercase() } else shown.sortedByDescending { it.last }
                    if (shown.isEmpty()) CodeNote(phoneText("No matching projects."))
                    sorted.sortedByDescending { it.pinned }.forEach { project ->
                        SheetRow(project.name, listOfNotNull(project.computer, phoneText("Pinned").takeIf { project.pinned }, phoneText("Offline").takeIf { project.offline }).joinToString(" · "),
                            row?.codingProject?.id == project.id, "project-select", enabled = !op.busy) {
                            if (page == CodePage.MoveProject) move(project.id) else selected = project.id
                        }
                    }
                }
            } else {
                TextButton({ selected = null; refresh++ }) { Text(phoneText("All projects")) }
                CodeRead(id to refresh, { code.project(id) }) { content ->
                    val project = content.project
                    var section by remember { mutableIntStateOf(0) }
                    AdvancedChoice(project.name, listOf(phoneText("Conversations"), phoneText("Context"), phoneText("Edit project")), section) { section = it }
                    when (section) {
                        1 -> {
                            CodeNote(project.root)
                            project.folders.forEach { CodeNote(it) }
                            CodeNote(project.goal.ifBlank { phoneText("No goal set.") })
                            CodeNote(project.instructions.ifBlank { phoneText("No project instructions.") })
                        }
                        2 -> ProjectEditor(project, op) { code.saveProject(project, it); sessions.load(); refresh++ }
                        else -> {
                            fun member(session: String) = op.run { code.openMember(id, session); show(session) }
                            if (!project.finished) SheetRow(phoneText("Main conversation"), project.computer, false, "open-lead") { member(id) }
                            if (suggest != null && id == row?.id) {
                                content.suggestions.forEach { (title, text) -> SheetRow(title, text, false, "project-suggestion") { suggest(text) } }
                                if (content.looking) TextButton({ refresh++ }) { Text(phoneText("Refresh suggestions")) }
                            }
                            var query by remember { mutableStateOf("") }
                            var status by remember { mutableStateOf("All") }
                            val states = listOf("All", "Needs you") + content.members.map { it.status }.distinct()
                            CodeField(phoneText("Find conversation"), query, "member-query") { query = it }
                            AdvancedChoice(phoneText("Status"), states.map { phoneText(it) }, states.indexOf(status)) { status = states[it] }
                            content.members.filter { it.title.contains(query, true) && (status == "All" || status == it.status || (status == "Needs you" && it.attention)) }.forEach { m ->
                                SheetRow(m.title, m.computer + " · " + if (m.attention) phoneText("Needs you") else phoneText(m.status), false, "open-member") { member(m.id) }
                            }
                            val message = sessions.projectMessage(id)
                            val scope = rememberCoroutineScope()
                            if (!project.finished) {
                                CodeField(phoneText("Message all active conversations"), message.words, "tell-all", false) { if (!message.sending) message.words = it }
                                TextButton(enabled = message.canSend && !op.busy, modifier = Modifier.testTag("tell-all-send"), onClick = {
                                    // (Not the page's own: leaving it doesn't end the sending.)
                                    sessions.beyond(scope) { message.send { words, id2 -> code.tellProject(id, words, id2).let { (told, missed) -> ProjectMessage.Delivery(told, missed) } } }
                                }) { Text(phoneText("Send to all")) }
                                if (message.sending) LinearProgressIndicator(Modifier.fillMaxWidth())
                                message.refusal?.let { CodeNote(it) }
                                message.report?.let { CodeNote(phoneText("Sent to {0}.", it.told) + if (it.missed.isEmpty()) "" else phoneText(" Not confirmed for ") + it.missed.joinToString()) }
                                if (message.unconfirmed && message.report == null) CodeNote(phoneText("The environment didn’t confirm the request. Check the project before trying again."))
                            }
                        }
                    }
                }
            }
        }
        else -> Unit
    }
}

@Composable
private fun ProjectEditor(original: ProjectInfo, op: SheetOperation, save: suspend (ProjectInfo) -> Unit) {
    var draft by remember(original) { mutableStateOf(original) }
    var folders by remember(original) { mutableStateOf(original.folders.joinToString("\n")) }
    // What is changed and not saved is there again when the page was left.
    val kept = "project/${original.id}"
    KeptField("$kept/name", draft.name, { draft = draft.copy(name = it) }, closes = false, of = original, base = original.name, label = phoneText("Name"))
    KeptField("$kept/goal", draft.goal, { draft = draft.copy(goal = it) }, closes = false, of = original, base = original.goal, label = phoneText("Goal"))
    KeptField("$kept/folders", folders, { folders = it }, closes = false, of = original, base = original.folders.joinToString("\n"), label = phoneText("Folders"))
    KeptField("$kept/instructions", draft.instructions, { draft = draft.copy(instructions = it) }, closes = false, of = original, base = original.instructions, label = phoneText("Instructions"))
    CodeField(phoneText("Name"), draft.name, "edit-project-name") { draft = draft.copy(name = it) }
    CodeField(phoneText("Goal"), draft.goal, "edit-goal", false) { draft = draft.copy(goal = it) }
    CodeField(phoneText("Repository and folder paths, one per line"), folders, "project-folders", false) { folders = it }
    CodeField(phoneText("Instructions"), draft.instructions, "edit-instructions", false) { draft = draft.copy(instructions = it) }
    val colours = listOf("Default", "grey", "red", "orange", "yellow", "green", "teal", "purple", "pink", "brown")
    AdvancedChoice(phoneText("Colour"), colours.map { phoneText(it) }, colours.indexOf(draft.colour ?: "Default")) { draft = draft.copy(colour = colours[it].takeIf { it != "Default" }) }
    val icons = listOf("Default") + SessionIcons.ids
    AdvancedChoice(phoneText("Icon"), icons.map { phoneText(it) }, icons.indexOf(draft.icon ?: "Default")) { draft = draft.copy(icon = icons[it].takeIf { it != "Default" }) }
    SheetRow(phoneText("Pinned"), null, draft.pinned, "project-pin") { draft = draft.copy(pinned = !draft.pinned) }
    val next = draft.copy(folders = folders.lines().filter { it.isNotBlank() })
    Button(enabled = next != original && next.name.isNotBlank() && next.name.length <= 120 && next.goal.length <= 2000 &&
        next.instructions.length <= 16000 && next.folders.size <= 20 && !op.busy, onClick = { op.run { save(next) } }) { Text(phoneText("Save project")) }
}

/** Words of the instructions and notes not saved yet, by environment and file: the page may be left. */
internal object UnsavedNotes {
    private val kept = mutableMapOf<String, Pair<String, String>>()
    fun place(host: String?, project: String?, note: String?) = listOf(host.orEmpty(), project.orEmpty(), note.orEmpty()).joinToString("\n")
    /** What the box holds as the file is opened: the person's own words while some wait, and whether the file changed under them. */
    fun open(place: String, file: String): Pair<String, Boolean> {
        val waiting = kept[place]
        if (waiting == null || waiting.second == file) { kept.remove(place); return file to false }
        return waiting.second to (waiting.first != file)
    }
    fun wrote(place: String, file: String, words: String) { if (words == file) kept.remove(place) else kept[place] = (kept[place]?.first ?: file) to words }
    fun forget(place: String) { kept.remove(place) }
}

@Composable
private fun Notes(code: CodeTools, op: SheetOperation) {
    var selected by remember { mutableStateOf<Pair<String?, String?>?>(null) }
    val current = selected
    if (current == null) {
        CodeNote(phoneText("On the linked environment"))
        SheetRow(phoneText("Personal instructions"), phoneText("Every project"), false, "all-instructions") { selected = null to null }
        CodeRead(Unit, { code.notes() }) { projects ->
            projects.forEach { project ->
                SheetSection(project.name) {
                    SheetRow(project.file ?: "MOSS.md", phoneText("Project instructions"), false, "project-instructions") { selected = project.project to null }
                    project.notes.forEach { name -> SheetRow(name, null, false, "memory-note") { selected = project.project to name } }
                }
            }
        }
    } else {
        TextButton({ selected = null }) { Text(phoneText("All instructions and notes")) }
        val kept = LocalKeptForms.current
        CodeRead(current, { code.note(current.first, current.second) }) { text ->
            val place = remember(kept, current) { UnsavedNotes.place(kept?.hostID, current.first, current.second) }
            var saved by remember(text, place) { mutableStateOf(text) }
            var words by remember(text, place) { mutableStateOf(UnsavedNotes.open(place, text).first) }
            var changed by remember(text, place) { mutableStateOf(UnsavedNotes.open(place, text).second) }
            fun write(next: String) { words = next; UnsavedNotes.wrote(place, saved, next) }
            CodeField(current.second ?: phoneText("Instructions"), words, "note-editor", false) { write(it) }
            if (changed) {
                CodeNote(phoneText("This file changed since you wrote this. Saving replaces it with your words."))
                TextButton({ write(saved); changed = false }) { Text(phoneText("Discard my changes")) }
            }
            Button(enabled = !op.busy && words != saved && words.length <= 65536, onClick = {
                val sent = words
                op.run {
                    code.saveNote(current.first, current.second, sent)
                    saved = sent
                    changed = false
                    UnsavedNotes.forget(place)
                    UnsavedNotes.wrote(place, sent, words)
                    if (words == sent && selected == current) selected = null
                }
            }) { Text(phoneText("Save")) }
            if (current.second != null) {
                var removing by remember { mutableStateOf(false) }
                TextButton({ removing = true }, enabled = !op.busy) { Text(phoneText("Delete note")) }
                if (removing) AlertDialog(onDismissRequest = { removing = false }, title = { Text(phoneText("Delete {0}?", current.second)) },
                    confirmButton = { TextButton({
                        removing = false
                        val before = words
                        op.run {
                            code.saveNote(current.first, current.second, null)
                            if (words == before) {
                                UnsavedNotes.forget(place)
                                if (selected == current) selected = null
                            }
                        }
                    }) { Text(phoneText("Delete")) } },
                    dismissButton = { TextButton({ removing = false }) { Text(phoneText("Cancel")) } })
            }
        }
    }
}

@Composable
private fun CodingSchedules(sessions: SessionsListModel, session: SessionRow?, op: SheetOperation, initial: CodingRoutine?, open: suspend (String) -> Unit) {
    val code = sessions.client.code
    var revision by remember { mutableIntStateOf(0) }
    var selected by remember(initial) { mutableStateOf(initial) }
    fun reload() { selected = null; revision++ }
    val chosen = selected
    if (chosen == null) {
        // A new one begins where the person is: in this session's folder with its agent, else as the last session was started.
        TextButton({ op.run(phoneText("Couldn’t load from this environment")) { selected = newRoutine(sessions, session) } }, enabled = !op.busy) { Text(phoneText("New routine")) }
        CodeRead(revision, { code.routines() }) { list ->
            if (list.away.isNotEmpty()) CodeNote(phoneText("Offline · ") + list.away.joinToString())
            if (list.rows.isEmpty()) CodeNote(phoneText("No coding routines."))
            list.rows.forEach { r ->
                val state = when { r.offline -> phoneText("Offline"); r.needsYou -> phoneText("Needs you"); r.running != null -> phoneText("Running"); r.paused -> phoneText("Paused"); else -> RoutineSchedule.of(r.schedule).words() }
                SheetRow(r.name, r.computer + " · " + state, false, "routine-open", enabled = !r.offline) { selected = r }
            }
        }
        return
    }
    TextButton({ reload() }) { Text(phoneText("All routines")) }
    CodeRead(chosen, { if (chosen.id == null) CodingRuns(chosen, emptyList()) else code.routine(chosen) }) { details ->
        val r = details.routine
        val form = remember(r) { CodingRoutineModel(sessions.client, r) }
        fun update(task: suspend () -> Unit) = op.run { task(); reload() }
        var others by remember { mutableStateOf(emptyList<String>()) }
        var used by remember { mutableStateOf(emptyList<String>()) }
        LaunchedEffect(r) {
            others = workReply { sessions.client.codeDirectory().environments.map { it.name } }.orEmpty()
            used = workReply { sessions.client.recentStart().roots }.orEmpty()
        }
        CodingRoutineForm(form, code, (listOf(r.computer) + others + sessions.sessions.map { it.computer }).distinct().let { listOf(it.first()) + it.drop(1).sorted() },
            used + sessions.sessions.mapNotNull { it.root.takeIf { _ -> !it.chat } })
        Button(enabled = !op.busy && form.canSave, onClick = { update { code.saveRoutine(form.draft.let { it.copy(name = it.name.trim(), instructions = it.instructions.trim(), root = it.root.trim()) }) } }) {
            Text(if (r.id == null) phoneText("Create routine") else phoneText("Save routine")) }
        if (r.id != null) {
            r.next?.let { CodeNote(phoneText("Next run · ") + java.util.Date(it)) }
            TextButton(enabled = !op.busy, onClick = { update { code.pauseRoutine(r, !r.paused) } }) { Text(if (r.paused) phoneText("Resume") else phoneText("Pause")) }
            if (r.running == null) TextButton(enabled = !op.busy, onClick = { op.run { open(code.runRoutine(r)) } }) { Text(phoneText("Run now")) }
            else TextButton(enabled = !op.busy, onClick = { update { code.stopRoutine(r) } }) { Text(phoneText("Stop run")) }
            var deleting by remember { mutableStateOf(false) }
            TextButton({ deleting = true }, enabled = !op.busy) { Text(phoneText("Delete routine")) }
            if (deleting) AlertDialog(onDismissRequest = { deleting = false }, title = { Text(phoneText("Delete {0}?", r.name)) },
                confirmButton = { TextButton({ deleting = false; update { code.deleteRoutine(r) } }) { Text(phoneText("Delete")) } },
                dismissButton = { TextButton({ deleting = false }) { Text(phoneText("Cancel")) } })
            details.runs.forEach { run ->
                SheetRow("${run.outcome} · ${java.util.Date(run.at)}", run.summary, false, "routine-run") {
                    op.run { code.openRun(r.computer, run.id); open(run.id) }
                }
            }
        }
    }
}

private suspend fun newRoutine(sessions: SessionsListModel, session: SessionRow?): CodingRoutine {
    fun of(computer: String, root: String?, backend: String?) = CodingRoutine(null, computer, "", "0 9 * * 1-5", root.orEmpty(), backend.orEmpty())
    if (session != null && !session.chat && session.root != null) return of(session.computer, session.root, session.backend)
    val last = sessions.client.recentStart()
    val here = sessions.client.pairedComputer()?.name ?: last.roots.firstOrNull()?.split('/')?.getOrNull(1).orEmpty()
    return of(here, last.roots.firstOrNull { it.startsWith("home/$here/") }, last.last?.backend)
}
