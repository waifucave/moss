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
import java.util.UUID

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
                            var words by remember { mutableStateOf("") }
                            val message = remember(words) { UUID.randomUUID().toString() }
                            if (!project.finished) {
                                CodeField(phoneText("Message all active conversations"), words, "tell-all", false) { words = it }
                                TextButton(enabled = words.isNotBlank() && !op.busy, onClick = {
                                    val sent = words
                                    op.run {
                                        val (told, missed) = code.tellProject(id, sent, message)
                                        op.notice = phoneText("Sent to {0}.", told) + if (missed.isEmpty()) "" else phoneText(" Not confirmed for ") + missed.joinToString()
                                        if (words == sent) words = ""
                                    }
                                }) { Text(phoneText("Send to all")) }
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
        CodeRead(current, { code.note(current.first, current.second) }) { text ->
            var words by remember(text) { mutableStateOf(text) }
            CodeField(current.second ?: phoneText("Instructions"), words, "note-editor", false) { words = it }
            Button(enabled = !op.busy && words != text && words.length <= 65536, onClick = {
                op.run { code.saveNote(current.first, current.second, words); selected = null }
            }) { Text(phoneText("Save")) }
            if (current.second != null) {
                var removing by remember { mutableStateOf(false) }
                TextButton({ removing = true }) { Text(phoneText("Delete note")) }
                if (removing) AlertDialog(onDismissRequest = { removing = false }, title = { Text(phoneText("Delete {0}?", current.second)) },
                    confirmButton = { TextButton({ op.run { code.saveNote(current.first, current.second, null); selected = null } }) { Text(phoneText("Delete")) } },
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
        val places = sessions.rows.filter { !it.chat && it.kind == "coding" && it.root != null && it.backend != null }.distinctBy { it.computer to it.root }
        var place by remember { mutableStateOf(session?.takeIf { it in places } ?: places.firstOrNull()) }
        if (places.isNotEmpty()) AdvancedChoice(phoneText("Start in"), places.map { it.computer + " · " + it.project }, places.indexOf(place)) { place = places[it] }
        place?.let { row -> TextButton({ selected = CodingRoutine(null, row.computer, "", "0 9 * * 1-5", row.root.orEmpty(), row.backend.orEmpty(), row.model) }) { Text(phoneText("New routine")) } }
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
        var draft by remember(r) { mutableStateOf(r) }
        fun update(task: suspend () -> Unit) = op.run { task(); reload() }
        CodeNote(r.computer)
        // A line that is longer than its field fades, everywhere in the form.
        @Composable fun line(title: String, value: String, tag: String, keepsEnd: Boolean = false, change: (String) -> Unit) =
            NameField(value, change, title, OutlinedTextFieldDefaults.colors(), Modifier.fillMaxWidth().padding(8.dp).testTag(tag), most = 4096, keepsEnd = keepsEnd)
        line(phoneText("Name"), draft.name, "routine-name") { draft = draft.copy(name = it) }
        line(phoneText("Schedule"), draft.schedule, "routine-schedule") { draft = draft.copy(schedule = it) }
        CodeNote(RoutineSchedule.of(draft.schedule).words())
        CodeField(phoneText("Instructions"), draft.instructions, "routine-instructions", false) { draft = draft.copy(instructions = it) }
        line(phoneText("Working folder"), draft.root, "routine-root", keepsEnd = true) { draft = draft.copy(root = it) }
        CodeRead(r.computer, { sessions.client.backends(r.computer) }) { agents ->
            AdvancedChoice(phoneText("Agent"), agents.map { it.name }, agents.indexOfFirst { it.id == draft.backend }) { draft = draft.copy(backend = agents[it].id, model = null, effort = null) }
        }
        line(phoneText("Model"), draft.model.orEmpty(), "routine-model") { draft = draft.copy(model = it.ifBlank { null }) }
        line(phoneText("Effort"), draft.effort.orEmpty(), "routine-effort") { draft = draft.copy(effort = it.ifBlank { null }) }
        Button(enabled = !op.busy && draft.name.isNotBlank() && draft.instructions.isNotBlank() && draft.schedule.isNotBlank() && draft != r,
            onClick = { update { code.saveRoutine(draft) } }) { Text(phoneText("Save routine")) }
        if (r.id != null) {
            r.next?.let { CodeNote(phoneText("Next run · ") + java.util.Date(it)) }
            TextButton(enabled = !op.busy, onClick = { update { code.pauseRoutine(r, !r.paused) } }) { Text(if (r.paused) phoneText("Resume") else phoneText("Pause")) }
            if (r.running == null) TextButton(enabled = !op.busy, onClick = { op.run { open(code.runRoutine(r)) } }) { Text(phoneText("Run now")) }
            else TextButton(enabled = !op.busy, onClick = { update { code.stopRoutine(r) } }) { Text(phoneText("Stop run")) }
            var deleting by remember { mutableStateOf(false) }
            TextButton({ deleting = true }) { Text(phoneText("Delete routine")) }
            if (deleting) AlertDialog(onDismissRequest = { deleting = false }, title = { Text(phoneText("Delete {0}?", r.name)) },
                confirmButton = { TextButton({ update { code.deleteRoutine(r) } }) { Text(phoneText("Delete")) } },
                dismissButton = { TextButton({ deleting = false }) { Text(phoneText("Cancel")) } })
            details.runs.forEach { run ->
                SheetRow("${run.outcome} · ${java.util.Date(run.at)}", run.summary, false, "routine-run") {
                    op.run { code.openRun(r.computer, run.id); open(run.id) }
                }
            }
        }
    }
}
