package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ModelGroup
import com.waifucave.moss.phone.model.RoutineSchedule
import com.waifucave.moss.phone.vm.CodingRoutineModel
import kotlinx.coroutines.launch
import java.text.DateFormatSymbols

/** The form of a coding routine: as the desktop's, on a phone's own controls. [places]: the environments a new one can work on. */
@Composable
internal fun CodingRoutineForm(model: CodingRoutineModel, code: com.waifucave.moss.phone.model.CodeTools, places: List<String>, folders: List<String>) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val draft = model.draft
    LaunchedEffect(model) { model.load() }
    // A line that is longer than its field fades, everywhere in the form.
    @Composable fun line(title: String, value: String, tag: String, most: Int, keepsEnd: Boolean = false, change: (String) -> Unit) =
        NameField(value, change, title, OutlinedTextFieldDefaults.colors(), Modifier.fillMaxWidth().padding(8.dp).testTag(tag), most = most, keepsEnd = keepsEnd)
    line(phoneText("Name"), draft.name, "routine-name", CodingRoutineModel.NAME) { model.draft = draft.copy(name = it) }
    OutlinedTextField(draft.instructions, { model.draft = draft.copy(instructions = it.take(CodingRoutineModel.WORDS)) }, label = { Text(phoneText("What it should do")) },
        minLines = 3, modifier = Modifier.fillMaxWidth().padding(8.dp).testTag("routine-instructions"))
    CodeNote(phoneText("Every run starts a new session with these words, and is told how the last run went. When it needs an answer it waits for you, and the runs due meanwhile are skipped."))
    WhenItRuns(model) { title, value, change -> line(title, value, "routine-schedule", CodingRoutineModel.LINE, change = change) }
    WhereItWorks(model, code, places, folders) { title, value, change -> line(title, value, "routine-root", 4096, true, change) }
    SheetSection(phoneText("Agent")) {
        val agents = model.agents
        if (model.failed) SheetRow(phoneText("Couldn’t load from this environment"), phoneText("Check the connection and MOSS version. Tap to try again."), false, "routine-agents-again") { scope.launch { model.load() } }
        else if (agents == null) LinearProgressIndicator(Modifier.fillMaxWidth())
        // (One that isn't offered there now still says its name.)
        else AdvancedChoice(phoneText("Agent"), agents.map { it.name } + listOfNotNull(draft.backend.takeIf { b -> b.isNotEmpty() && agents.none { it.id == b } }),
            agents.indexOfFirst { it.id == draft.backend }.let { if (it < 0 && draft.backend.isNotEmpty()) agents.size else it }) { i -> agents.getOrNull(i)?.let { scope.launch { model.agent(it.id) } } }
        val groups = model.groups
        val here = ModelGroup.groupOf(draft.model, groups)
        val gone = draft.model?.takeIf { here == null }
        if (groups.isNotEmpty() || gone != null) AdvancedChoice(phoneText("Model"), groups.map { it.row } + listOfNotNull(gone), if (gone != null) groups.size else groups.indexOf(here)) { i -> groups.getOrNull(i)?.let { model.choose(it.base.id) } }
        if (here != null && here.hasModes) AdvancedChoice(phoneText("Speed"), here.speeds.map { it.label }, here.speeds.indexOfFirst { it.choice.id == draft.model }) { model.choose(here.speeds[it].choice.id) }
        if (model.efforts.isNotEmpty()) AdvancedChoice(phoneText("Effort"), model.efforts.map { ModelGroup.shown(it) }, model.efforts.indexOf(draft.effort)) { model.draft = draft.copy(effort = model.efforts[it]) }
        if (model.options?.known == false) CodeNote(phoneText("This agent shows its models once the session starts."))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WhenItRuns(model: CodingRoutineModel, line: @Composable (String, String, (String) -> Unit) -> Unit) {
    val c = MossTheme.colors
    var clock by remember { mutableStateOf(false) }
    val kinds = CodingRoutineModel.Every.entries
    SheetSection(phoneText("When")) {
        AdvancedChoice(phoneText("Runs"), kinds.map { phoneText(it.title) }, kinds.indexOf(model.every)) { model.choose(kinds[it]) }
        if (model.every == CodingRoutineModel.Every.Week) {
            // From Monday on; the engine counts from Sunday.
            val days = (1..7).map { it % 7 }
            val names = DateFormatSymbols.getInstance(PhoneWords.locale).weekdays
            AdvancedChoice(phoneText("Day"), days.map { names[it + 1] }, days.indexOf(model.day)) { model.on(days[it]) }
        }
        when (model.every) {
            CodingRoutineModel.Every.Hour, CodingRoutineModel.Every.Own -> {}
            else -> SheetRow(phoneText("Time"), RoutineSchedule.clock(model.hour, model.minute, PhoneWords.locale), false, "routine-time") { clock = true }
        }
    }
    if (model.every == CodingRoutineModel.Every.Own) {
        line(phoneText("Schedule"), model.own) { model.write(it) }
        CodeNote(phoneText("“every 2h”, or five cron fields: minute, hour, day, month, weekday. At least five minutes apart."))
        RoutineSchedule.of(model.own).let { if (it !is RoutineSchedule.Written && it !is RoutineSchedule.Once) CodeNote(it.words()) }
    }
    if (clock) {
        val time = rememberTimePickerState(model.hour, model.minute)
        AlertDialog(onDismissRequest = { clock = false }, containerColor = c.card, text = { TimePicker(time) },
            confirmButton = { TextButton({ model.at(time.hour, time.minute); clock = false }) { Text(phoneText("Done"), color = c.text) } },
            dismissButton = { TextButton({ clock = false }) { Text(phoneText("Cancel"), color = c.text) } })
    }
}

/** Which environment, and which folder there: one used before, one looked for there or cloned from GitHub, or its path. */
@Composable
private fun WhereItWorks(model: CodingRoutineModel, code: com.waifucave.moss.phone.model.CodeTools, places: List<String>, folders: List<String>, line: @Composable (String, String, (String) -> Unit) -> Unit) {
    val scope = rememberCoroutineScope()
    val draft = model.draft
    var browsing by remember { mutableStateOf(false) }
    var cloning by remember(draft.computer) { mutableStateOf<String?>(null) }
    SheetSection(phoneText("Folder")) {
        if (model.isNew && places.size > 1) AdvancedChoice(phoneText("Environment"), places, places.indexOf(draft.computer)) { scope.launch { model.move(places[it]) } }
        else SheetRow(phoneText("Environment"), draft.computer, false, "routine-environment", enabled = false) {}
        val used = folders.filter { it.startsWith("home/${draft.computer}/") }.distinct().take(8)
        if (used.isNotEmpty()) AdvancedChoice(phoneText("Used before"), used.map { it.removePrefix("home/${draft.computer}/") }, used.indexOf(draft.root)) { model.draft = draft.copy(root = used[it]) }
        SheetRow(phoneText("Browse folders and repositories"), null, false, "routine-browse", MossIcon.FolderOpen.vector) { browsing = true }
    }
    line(phoneText("Working folder"), draft.root) { model.draft = draft.copy(root = it) }
    if (browsing) FolderBrowser(code, draft.computer, draft.root.takeIf { it.startsWith("home/${draft.computer}/") }, cloning, { cloning = it }, { browsing = false }, worktrees = false) { path, _ ->
        model.draft = model.draft.copy(root = path)
        browsing = false
    }
}
