package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.RoutineEditModel
import com.waifucave.moss.phone.vm.RoutinesModel
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.text.DateFormatSymbols
import java.util.Calendar
import java.util.Date

/** Every bot's routines, a card for each bot in the order of the person's list: when each runs and how it stands, and what the person does with it. The iPhone's `BotRoutines`. */
@Composable
internal fun BotRoutines(bot: Bot, all: List<Bot>, client: EngineClient, settings: SettingsModel, cards: CardsModel, nav: @Composable () -> Unit, onChat: () -> Unit = {}) {
    val examples = LocalDemoExamples.current
    if (examples != null) return DemoExamplePage(examples, true, nav)
    val bots = if (all.any { it.id == bot.id }) all else listOf(bot) + all
    val models = remember(client, bots.map { it.id to it.name }) { bots.map { RoutinesModel(it, client) } }
    var editing by remember { mutableStateOf<RoutineEditModel?>(null) }
    /** The page a service is connected on, in the form's place: what was typed stays in [editing], and the form comes back with it. */
    var connecting by remember { mutableStateOf<SetUpPlace?>(null) }
    val scope = rememberCoroutineScope()
    val c = MossTheme.colors
    suspend fun load() = kotlinx.coroutines.coroutineScope { models.forEach { m -> launch { m.load() } } }
    LaunchedEffect(models) { load() }
    var shown by rememberSaveable { mutableStateOf(RoutineKind.All) }
    var words by rememberSaveable { mutableStateOf("") }
    val list = androidx.compose.foundation.lazy.rememberLazyListState()
    PlacePage(phoneText("Routines"), nav, foot = { FootSearch(words, phoneText("Search routines"), Modifier.fillMaxWidth().padding(horizontal = 22.dp).padding(bottom = 10.dp), tag = "routines-search") { words = it } }) { pad ->
        val cards = routineCards(models, shown, words)
        when {
            models.all { it.failed } -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { TextButton(onClick = { scope.launch { load() } }) { Text(phoneText("Couldn’t load routines. Try again"), color = c.text) } }
            models.none { it.routines != null } -> Loading { load() }
            else -> LazyColumn(Modifier.fillMaxSize().softFoot(pad.calculateBottomPadding()) { list.canScrollForward }.testTag("routines"), list, contentPadding = PaddingValues(start = 20.dp, top = pad.calculateTopPadding() + 4.dp, end = 20.dp, bottom = 20.dp + pad.calculateBottomPadding()),
                verticalArrangement = Arrangement.spacedBy(14.dp)) {
                item("kinds") { PlaceTabs(RoutineKind.entries.map { Triple(it, phoneText(it.title), "routines-" + it.name) }, shown, wrap = largeText()) { shown = it } }
                if (cards.isEmpty()) item("none") { EmptyLine(if (words.isNotBlank()) phoneText("Nothing found.") else when (shown) { RoutineKind.Active -> phoneText("None is active."); RoutineKind.Paused -> phoneText("None is paused."); else -> phoneText("None is completed.") }, Modifier.padding(top = 40.dp)) }
                items(cards, key = { it.first.bot.id }) { (model, rows) -> RoutineCard(model, rows, model.bot.id == bot.id, { editing = RoutineEditModel.newIn(model) }, { editing = RoutineEditModel(it, model) }, onChat) }
            }
        }
    }
    editing?.let { e ->
        val model = models.firstOrNull { it.bot.id == e.bot.id } ?: return@let
        val place = connecting
        if (place == null) RoutineEditor(e, e.bot, { act -> editing = null; scope.launch { act(model, e.routine) } }, scope, onConnect = { scope.launch { val page = e.connectPlace(); if (editing === e) connecting = page } }) { e.close(); if (editing === e) editing = null }
        else {
            fun back() { connecting = null; scope.launch { e.look() } }
            Dialog(::back, DialogProperties(usePlatformDefaultWidth = false)) { SettingsScreen(setUpModel(place, client, settings), "MOSS", onUnpaired = {}, onBack = ::back, cards = cards, plugin = place.plugin) }
        }
    }
}

/** Which of them are shown, by how they stand. */
internal enum class RoutineKind(val title: String) { All("All"), Active("Active"), Paused("Paused"), Done("Completed");
    companion object { fun of(r: PhoneRoutine) = if (r.didntRun) Done else when (r.state) { "paused" -> Paused; "active", "waiting-for-ok" -> Active; else -> Done } }
}
/** Each bot with those of its routines that are shown. A bot's own name finds all of its; one without any has its card where nothing narrows the page. */
internal fun routineCards(models: List<RoutinesModel>, shown: RoutineKind, words: String): List<Pair<RoutinesModel, List<PhoneRoutine>>> {
    val said = words.trim()
    return models.map { m ->
        val named = m.bot.name.contains(said, true)
        m to m.routines.orEmpty().filter { r -> (shown == RoutineKind.All || RoutineKind.of(r) == shown) && (said.isEmpty() || named || r.name.contains(said, true) || r.whens.any { it.contains(said, true) }) }
    }.filter { (m, rows) -> rows.isNotEmpty() || (shown == RoutineKind.All && (said.isEmpty() || m.bot.name.contains(said, true))) }
}

/** The tabs over a page's cards: one word each, the picked one on a grey ground. Where they don't fit they are moved sideways. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun <T> PlaceTabs(items: List<Triple<T, String, String>>, picked: T, modifier: Modifier = Modifier, wrap: Boolean = false, pick: (T) -> Unit) {
    val c = MossTheme.colors
    val tabs: @Composable () -> Unit = {
        for ((choice, title, tag) in items) Box(Modifier.clip(CircleShape).background(if (picked == choice) c.barPill else androidx.compose.ui.graphics.Color.Transparent).clickable(role = Role.Tab) { pick(choice) }
            .semantics { selected = picked == choice }.heightIn(min = 48.dp).padding(horizontal = 16.dp).testTag(tag), contentAlignment = Alignment.Center) {
            Text(title, style = MossType.chat.copy(fontWeight = FontWeight.Medium), color = if (picked == choice) c.text else c.quiet)
        }
    }
    if (wrap) FlowRow(modifier.fillMaxWidth().selectableGroup(), horizontalArrangement = Arrangement.spacedBy(4.dp)) { tabs() }
    else Row(modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { tabs() }
}

/** One bot: its face and name, a plus for a new one, and its routines under each other. */
@Composable
private fun RoutineCard(model: RoutinesModel, rows: List<PhoneRoutine>, isOpen: Boolean, onNew: () -> Unit, onEdit: (PhoneRoutine) -> Unit, onChat: () -> Unit) {
    val c = MossTheme.colors
    val bot = model.bot
    RowsCard(Modifier.testTag("routines-of-" + bot.id)) {
        Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 4.dp, top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.width(32.dp), contentAlignment = Alignment.Center) { BotFace(bot.name, bot.face, (bot.state ?: BotState.idle).faceMood, 28.dp) }
            Spacer(Modifier.width(12.dp))
            Box(Modifier.weight(1f).semantics(mergeDescendants = true) { heading() }) { NameText(bot.name, MossType.chat.copy(fontWeight = FontWeight.SemiBold), c.text) }
            IconButton(onNew, Modifier.testTag("routine-new-" + bot.id)) { Icon(MossIcon.Plus.vector, phoneText("New routine for {0}", bot.name), Modifier.size(22.dp), tint = c.text) }
        }
        rows.forEachIndexed { i, r ->
            if (i > 0) RowLine(58.dp)
            RoutineRow(r, model, isOpen, { onEdit(r) }, onChat)
        }
        model.notMade?.let { Text(it, style = MossType.footnote, color = c.quiet, modifier = Modifier.padding(start = 58.dp, end = 14.dp, top = 6.dp, bottom = 6.dp).testTag("routine-not-made")) }
        model.away?.let { Text(it, style = MossType.footnote, color = c.quiet, modifier = Modifier.padding(start = 58.dp, end = 14.dp, top = 6.dp, bottom = 6.dp).testTag("routines-away")) }
        Spacer(Modifier.height(6.dp))
    }
}

@Composable
private fun RoutineRow(r: PhoneRoutine, model: RoutinesModel, isOpen: Boolean, onEdit: () -> Unit, onChat: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    var going by remember(r.id) { mutableStateOf(false) }
    val edits = r.editable && !model.asks
    // The open bot is asked in the conversation behind this page; another one's row says that it was asked.
    fun ask(what: String) { menu = false; scope.launch { if (model.ask(r, what) && isOpen) onChat() } }
    Row(Modifier.fillMaxWidth().testTag("routine-${r.id}").then(if (edits) Modifier.clickable(enabled = model.busy != r.id, role = Role.Button, onClickLabel = phoneText("Edit"), onClick = onEdit) else Modifier).heightIn(min = 60.dp).padding(start = 14.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(32.dp), contentAlignment = Alignment.Center) { Icon((if (r.state == "paused" && !r.didntRun) MossIcon.Pause else if (r.schedule != null) MossIcon.Clock else MossIcon.Bolt).vector, null, Modifier.size(22.dp), tint = c.text) }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            FadingText(r.name, MossType.chat, c.text, maxLines = if (largeText()) Int.MAX_VALUE else 2)
            Text((listOf(r.whens.joinToString(", "), r.zoneWords.orEmpty()) + if (r.state == "active" || r.didntRun) emptyList() else listOf(when (r.state) {
                "waiting-for-ok" -> phoneText("Waiting for approval")
                "bot-removed" -> phoneText("Bot removed")
                "duplicate" -> phoneText("A copy of another routine")
                else -> phoneText(r.state.replaceFirstChar { it.uppercase() })
            })).filter { it.isNotEmpty() }.joinToString(" · "), style = MossType.footnote, color = c.quiet)
            r.madeWords?.let { Text(it, color = c.quiet, style = MossType.footnote, modifier = Modifier.testTag("routine-made-${r.id}")) }
            if (r.runs != null && r.brought != null) Text(phoneText("{0} of {1} runs brought something", r.brought, r.runs), color = c.quiet, style = MossType.footnote, modifier = Modifier.testTag("routine-lately-${r.id}"))
            r.pausedWhy?.let { Text(it, color = c.quiet, style = MossType.footnote) }
            model.notes[r.id]?.let { Text(phoneText(it), color = c.quiet, style = MossType.footnote, modifier = Modifier.testTag("routine-note-${r.id}")) }
        }
        if (edits) IconButton(onEdit, Modifier.testTag("routine-edit-${r.id}"), enabled = model.busy == null) { Icon(MossIcon.Edit.vector, phoneText("Edit {0}", r.name), Modifier.size(22.dp), tint = c.quiet) }
        // An older MOSS changes none from here, and a copy can't be changed: its bot is asked.
        else if (model.asks || isOpen || r.state != "duplicate") Box {
            IconButton(onClick = { menu = true }, enabled = model.busy == null) { Icon(MossIcon.Edit.vector, phoneText("Options for {0}", r.name), Modifier.size(22.dp), tint = c.quiet) }
            DropdownMenu(menu, { menu = false }, shape = androidx.compose.foundation.shape.RoundedCornerShape(24.dp), containerColor = c.card) {
                @Composable fun choice(title: String, act: () -> Unit) = DropdownMenuItem({ Text(title) }, onClick = { menu = false; act() })
                if (model.asks) {
                    choice(phoneText("Ask {0} to run it now", model.bot.name)) { ask("run") }
                    if (r.state == "active") choice(phoneText("Ask {0} to pause it", model.bot.name)) { ask("pause") }
                    if (r.state == "paused") choice(phoneText("Ask {0} to resume it", model.bot.name)) { ask("resume") }
                    choice(phoneText("Ask {0} to remove it", model.bot.name)) { ask("remove") }
                } else {
                    if (isOpen) choice(phoneText("Ask {0} about it", model.bot.name)) { onChat() }
                    if (r.state != "duplicate") choice(phoneText("Remove")) { going = true }
                }
            }
        }
    }
    if (going) AsksRemove(r.name, { going = false }) { going = false; scope.launch { model.remove(r) } }
}

/** Before a routine goes for good. */
@Composable
private fun AsksRemove(name: String, onNo: () -> Unit, onYes: () -> Unit) {
    val c = MossTheme.colors
    AlertDialog(onDismissRequest = onNo, containerColor = c.card, title = { Text(phoneText("Remove “{0}”?", name)) }, text = { Text(phoneText("It doesn’t run any more. What its runs did stays.")) },
        confirmButton = { TextButton(onClick = onYes, modifier = Modifier.testTag("routine-remove-yes")) { Text(phoneText("Remove"), color = c.destructive) } },
        dismissButton = { TextButton(onClick = onNo) { Text(phoneText("Cancel"), color = c.text) } })
}

/** A routine's name, when it runs and what it does; and of one that is there, what is done with it as it stands ([onNow], the sheet closes for it). */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun RoutineEditor(model: RoutineEditModel, bot: Bot, onNow: (suspend (RoutinesModel, PhoneRoutine) -> Unit) -> Unit = {},
                           /** The page's own: a change goes on after the sheet is closed. */ scope: kotlinx.coroutines.CoroutineScope = rememberCoroutineScope(),
                           /** Opens the page of the service that has to be connected first. */ onConnect: () -> Unit = {}, onDone: () -> Unit) {
    val c = MossTheme.colors
    val fields = OutlinedTextFieldDefaults.colors(focusedBorderColor = c.text, unfocusedBorderColor = c.stroke, cursorColor = c.text, focusedLabelColor = c.text)
    // (Once: a form that comes back from a service's page keeps what was typed.)
    LaunchedEffect(model) { if (model.loaded == null) model.load() }
    // Connecting ends outside the form: on the service's page here, or at the environment.
    val waits = model.connect != null
    LaunchedEffect(model, waits) { while (waits) { kotlinx.coroutines.delay(4_000); model.look() } }
    ModalBottomSheet(onDismissRequest = onDone, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = c.card) {
        SheetOverFaces()
        Column(Modifier.fillMaxWidth().imePadding().testTag("routine-editor")) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onDone) { Text(if (model.checking) phoneText("Close") else phoneText("Cancel"), color = c.text) }
                Text(if (model.isNew) phoneText("New routine") else phoneText("Edit routine"), style = MossType.title, color = c.text, textAlign = androidx.compose.ui.text.style.TextAlign.Center, modifier = Modifier.weight(1f).semantics { heading() })
                TextButton(onClick = { scope.launch { if (model.save()) onDone() } }, enabled = model.canSave) {
                    Text(if (model.isNew) phoneText("Create") else phoneText("Save"), color = if (model.canSave) c.text else c.secondary, fontWeight = FontWeight.SemiBold)
                }
            }
            Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, top = 8.dp, bottom = 28.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                if (model.loaded == null) {
                    model.why?.let { Text(it, color = c.secondary); TextButton(onClick = { scope.launch { model.load() } }) { Text(phoneText("Try again"), color = c.text) } } ?: Loading { model.load() }
                    return@Column
                }
                if (model.isNew) Text(phoneText("New for {0}", bot.name), style = MossType.footnote, color = c.secondary)
                val kept = "routine/${bot.computer.orEmpty()}/${bot.id}/${model.routine.id}"
                KeptField("$kept/name", model.name, { model.name = it }, of = model, base = model.routine.name, label = phoneText("Name"))
                KeptField("$kept/instructions", model.instructions, { model.instructions = it }, of = model, base = model.loaded.orEmpty(), label = phoneText("What it does"))
                KeptField("$kept/line", model.line, { model.line = it }, of = model, base = model.routine.schedule.orEmpty(), label = phoneText("When"))
                NameField(model.name, { model.name = it }, phoneText("Name"), fields, Modifier.fillMaxWidth().testTag("routine-name"), enabled = !model.checking)
                model.webhook?.let { Address(it.url) }
                val trigger = model.trigger
                if (model.isNew) {
                    if (model.starts.isNotEmpty() || model.missing) WhatStartsIt(model, fields, onConnect)
                    if (model.kind == RoutineEditModel.TIME) Schedule(model, fields)
                } else model.connect?.let { Connecting(it, model.startsOn, onConnect) }
                if (model.isNew) Unit
                else if (trigger != null) Starts(model, trigger, fields)
                else if (model.routine.schedule != null) Schedule(model, fields)
                else if (model.webhook == null) model.routine.whens.forEach { Text(it, color = c.text) }
                OutlinedTextField(model.instructions, { model.instructions = it }, label = { Text(phoneText("What it does")) }, minLines = 4, enabled = !model.checking, modifier = Modifier.fillMaxWidth().testTag("routine-instructions"), colors = fields)
                if (model.thread != null) WhereItRuns(model, bot.name)
                if (!model.isNew) {
                    // Not while something changed isn't saved: it would be lost.
                    val free = !model.changed && !model.saving
                    var going by remember { mutableStateOf(false) }
                    // (One whose only time passed without a run has nothing to resume: another time starts it.)
                    if (!model.routine.didntRun) Column(Modifier.fillMaxWidth().clip(BUBBLE_SHAPE).background(c.softButton)) {
                        val state = model.routine.state
                        if (state == "active") { NowRow(phoneText("Run now"), MossIcon.Play, "routine-run", free) { onNow { m, r -> m.run(r) } }; RowLine(52.dp) }
                        if (state == "paused") NowRow(phoneText("Resume"), MossIcon.Play, "routine-resume", free) { onNow { m, r -> m.pause(r, false) } }
                        else NowRow(phoneText("Pause"), MossIcon.Pause, "routine-pause", free) { onNow { m, r -> m.pause(r, true) } }
                    }
                    TextButton(onClick = { going = true }, enabled = !model.saving, modifier = Modifier.testTag("routine-remove")) { Text(phoneText("Remove"), color = c.destructive) }
                    if (going) AsksRemove(model.routine.name, { going = false }) { going = false; onNow { m, r -> m.remove(r) } }
                }
                if (model.trigger == null) model.why?.let { Text(it, style = MossType.footnote, color = c.secondary, modifier = Modifier.testTag("routine-why")) }
            }
        }
    }
}

/** Where a service calls to start it: to be read and copied, never changed. Without one: why. */
@Composable
private fun Address(url: String?) {
    val c = MossTheme.colors
    val context = androidx.compose.ui.platform.LocalContext.current
    var copied by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(phoneText("Web address"), style = MossType.footnote, color = c.secondary, modifier = Modifier.semantics { heading() })
        if (url == null) Text(phoneText("It has no address yet. Calls from other services come in through MOSS’s server, and this environment isn’t connected to it."), color = c.secondary, modifier = Modifier.testTag("routine-address-none"))
        else {
            Column(Modifier.fillMaxWidth().clip(BUBBLE_SHAPE).background(c.softButton)) {
                androidx.compose.foundation.text.selection.SelectionContainer { Text(url, style = MossType.footnote.copy(fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace), color = c.text, modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp).testTag("routine-address")) }
                RowLine(18.dp)
                NowRow(phoneText(if (copied) "Copied" else "Copy"), MossIcon.Copy, "routine-address-copy", true) {
                    // (It isn't shown over the page as other copied text is.)
                    val clip = android.content.ClipData.newPlainText(phoneText("Web address"), url).apply { description.extras = android.os.PersistableBundle().apply { putBoolean(android.content.ClipDescription.EXTRA_IS_SENSITIVE, true) } }
                    context.getSystemService(android.content.ClipboardManager::class.java)?.setPrimaryClip(clip)
                    copied = true
                }
            }
            Text(phoneText("The service needs the key too. Open this routine in MOSS on your environment and choose Copy with key."), style = MossType.footnote, color = c.secondary)
        }
    }
}

/** What a plugin's trigger waits for: its fields under its title, as the plugin names them, and under them what came of a change. */
@Composable
private fun Starts(model: RoutineEditModel, trigger: RoutineTrigger, fields: TextFieldColors) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(phoneText(Sealed.visible(trigger.title)), style = MossType.footnote, color = MossTheme.colors.secondary, modifier = Modifier.semantics { heading() })
        TriggerFields(model, trigger, fields)
        trigger.note?.let { Text(phoneText(Sealed.visible(it)), style = MossType.footnote, color = MossTheme.colors.secondary, modifier = Modifier.testTag("routine-note")) }
        Says(model)
    }
}

/** What starts a new one: a time, or anything else its environment offers, with its fields or its service that has to be connected first. */
@Composable
private fun WhatStartsIt(model: RoutineEditModel, fields: TextFieldColors, onConnect: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        val kinds = listOf(RoutineEditModel.TIME to phoneText("Schedule")) + model.starts.map { it.type to phoneText(Sealed.visible(it.title)) }
        Picker(phoneText("What starts it"), kinds.firstOrNull { it.first == model.kind }?.second ?: phoneText("This trigger is no longer available here."), fields,
            kinds.map { (id, words) -> words to { model.start(id) } }, Modifier.testTag("routine-start"), enabled = !model.saving, whole = true)
        val connect = model.connect
        val trigger = model.trigger
        if (connect != null) Connecting(connect, model.startsOn, onConnect)
        else if (model.kind == RoutineStart.WEBHOOK) Text(phoneText("Open the routine after creating it to copy its address."), style = MossType.footnote, color = MossTheme.colors.secondary, modifier = Modifier.testTag("routine-note"))
        else if (trigger != null) TriggerFields(model, trigger, fields)
        if (trigger != null) Says(model)
    }
}

/** One line about the service that isn't connected, and the way to its page here. One of the Mac's own apps is connected at the environment, and the line says where. */
@Composable
private fun Connecting(connect: RoutineStart.Connect, on: String?, onConnect: () -> Unit) {
    val c = MossTheme.colors
    val name = Sealed.visible(connect.name)
    val where = on ?: phoneText("your environment")
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(if (connect.card) phoneText("Connect {0} on {1} to use this: MOSS, Settings, Plugins.", name, where) else phoneText("Connect {0} on {1} to use this.", name, where), color = c.text, modifier = Modifier.testTag("routine-connect-line"))
        if (!connect.card) OutlinedButton(onClick = onConnect, modifier = Modifier.testTag("routine-connect")) { Text(phoneText("Connect"), color = c.text) }
    }
}

@Composable
private fun TriggerFields(model: RoutineEditModel, trigger: RoutineTrigger, fields: TextFieldColors) {
    val c = MossTheme.colors
    for (f in trigger.form) key(trigger.type, f.key) {
        val title = phoneText(Sealed.visible(f.title))
        if (f.only != null) Row(Modifier.fillMaxWidth().heightIn(min = 52.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MossType.chat, color = c.text, modifier = Modifier.weight(1f))
            SettingsSwitch(model.values[f.key] == f.only, !model.saving, Modifier.testTag("routine-field-" + f.key).semantics { contentDescription = title }) { on -> model.values = model.values + (f.key to if (on) f.only else "") }
        }
        else OutlinedTextField(model.values[f.key].orEmpty(), { typed -> model.values = model.values + (f.key to typed.replace('\n', ' ').take(f.max ?: 4096)) },
            label = { Text(title) }, placeholder = f.example?.let { { Text(phoneText("For example, {0}", Sealed.visible(it)), color = c.quiet) } }, enabled = !model.saving, maxLines = 6,
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false), modifier = Modifier.fillMaxWidth().testTag("routine-field-" + f.key), colors = fields)
    }
}

/** That the trigger is still checked, or why it was refused. */
@Composable
private fun Says(model: RoutineEditModel) {
    val says = (if (model.checking) phoneText("Checking that this works. It can take two minutes. You can close this.") else model.why) ?: return
    // Save stands over the page: what it comes to is brought into sight, wherever the page is.
    val sight = remember { androidx.compose.foundation.relocation.BringIntoViewRequester() }
    LaunchedEffect(says) { withFrameNanos { }; sight.bringIntoView() }
    Text(says, style = MossType.footnote, color = MossTheme.colors.secondary, modifier = Modifier.bringIntoViewRequester(sight).testTag("routine-why").semantics { liveRegion = LiveRegionMode.Polite })
}

/** The three places a routine can run, one of them chosen. */
@Composable
private fun WhereItRuns(model: RoutineEditModel, name: String) {
    val c = MossTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(phoneText("Where it runs"), style = MossType.footnote, color = c.secondary, modifier = Modifier.semantics { heading() })
        Column(Modifier.fillMaxWidth().clip(BUBBLE_SHAPE).background(c.softButton).selectableGroup()) {
            RoutineThread.entries.forEachIndexed { i, t ->
                if (i > 0) RowLine(18.dp)
                val on = model.thread == t
                Row(Modifier.fillMaxWidth().selectable(on, role = Role.RadioButton, enabled = !model.checking) { model.thread = t }.heightIn(min = 60.dp).padding(horizontal = 18.dp, vertical = 10.dp).testTag("routine-thread-" + t.name),
                    horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(phoneText(t.title), style = MossType.chat, color = c.text)
                        Text(phoneText(t.says, name), style = MossType.footnote, color = c.secondary)
                    }
                    Box(Modifier.size(20.dp)) { if (on) Icon(MossIcon.Check.vector, null, Modifier.size(20.dp), tint = c.text) }
                }
            }
        }
    }
}

@Composable
private fun NowRow(words: String, icon: MossIcon, tag: String, enabled: Boolean, act: () -> Unit) {
    val ink = if (enabled) MossTheme.colors.text else MossTheme.colors.quiet
    Row(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = act).heightIn(min = 52.dp).padding(horizontal = 18.dp).testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon.vector, null, Modifier.size(20.dp), tint = ink); Spacer(Modifier.width(14.dp)); Text(words, style = MossType.chat, color = ink)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Picker(label: String, value: String, fields: TextFieldColors, choices: List<Pair<String, () -> Unit>>, modifier: Modifier = Modifier, enabled: Boolean = true, /** The value is read to its end, on as many lines as it takes. */ whole: Boolean = false) {
    var open by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(open && enabled, { open = it && enabled }) {
        OutlinedTextField(value, {}, readOnly = true, enabled = enabled, label = { Text(label) }, singleLine = !whole, trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(open) },
            modifier = modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable), colors = fields)
        ExposedDropdownMenu(open && enabled, { open = false }) { choices.forEach { (title, pick) -> DropdownMenuItem({ Text(title) }, onClick = { open = false; pick() }) } }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Schedule(model: RoutineEditModel, fields: TextFieldColors) {
    val zone = model.routine.zone?.let { java.util.TimeZone.getTimeZone(it) } ?: java.util.TimeZone.getDefault()
    val c = MossTheme.colors
    var clock by remember { mutableStateOf(false) }
    var day by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(phoneText("When"), style = MossType.footnote, color = c.secondary, modifier = Modifier.semantics { heading() })
        // At large letters four words don't stand side by side: they are moved sideways, as the tabs over the list are.
        if (androidx.compose.ui.platform.LocalDensity.current.fontScale > 1.3f) PlaceTabs(RoutineEditModel.Form.entries.map { Triple(it, phoneText(it.title), "routine-form-" + it.name) }, model.form) { model.form = it }
        else SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            RoutineEditModel.Form.entries.forEachIndexed { i, f ->
                SegmentedButton(selected = model.form == f, onClick = { model.form = f }, shape = SegmentedButtonDefaults.itemShape(i, RoutineEditModel.Form.entries.size), icon = {},
                    colors = SegmentedButtonDefaults.colors(activeContainerColor = c.text.copy(alpha = 0.1f), activeContentColor = c.text, inactiveContainerColor = c.card, inactiveContentColor = c.text)) { Text(phoneText(f.title)) }
            }
        }
        when (model.form) {
            RoutineEditModel.Form.at -> {
                OutlinedButton(onClick = { clock = true }, modifier = Modifier.testTag("routine-time")) { Text(RoutineSchedule.clock(model.hour, model.minute, PhoneWords.locale), color = c.text) }
                val first = Calendar.getInstance(PhoneWords.locale).firstDayOfWeek - 1
                val names = DateFormatSymbols.getInstance(PhoneWords.locale)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (i in 0..6) {
                        val d = (first + i) % 7
                        val on = d in model.days
                        Box(Modifier.weight(1f).heightIn(min = 48.dp).clip(CircleShape).background(if (on) c.inverse else c.softButton)
                            .clickable(role = Role.Checkbox) { model.days = if (on) model.days - d else model.days + d }
                            .semantics { contentDescription = names.weekdays[d + 1]; selected = on }, contentAlignment = Alignment.Center) {
                            Text(names.shortWeekdays[d + 1].take(1), color = if (on) c.onInverse else c.text, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }
            RoutineEditModel.Form.every -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(if (model.count > 0) model.count.toString() else "", { t -> model.count = t.filter(Char::isDigit).take(3).toIntOrNull() ?: 0 }, label = { Text(phoneText("Every")) }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.width(96.dp).testTag("routine-count"), colors = fields)
                Box(Modifier.weight(1f)) { Picker(phoneText("Unit"), phoneText(model.unit.name.replaceFirstChar { it.uppercase() }), fields, RoutineSchedule.Unit.entries.map { u -> phoneText(u.name.replaceFirstChar { it.uppercase() }) to { model.unit = u } }) }
            }
            RoutineEditModel.Form.once -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton(onClick = { day = true }, modifier = Modifier.testTag("routine-day")) { Text(DateFormat.getDateInstance(DateFormat.MEDIUM, PhoneWords.locale).apply { timeZone = zone }.format(Date(model.moment)), color = c.text) }
                OutlinedButton(onClick = { clock = true }, modifier = Modifier.testTag("routine-time")) { Text(DateFormat.getTimeInstance(DateFormat.SHORT, PhoneWords.locale).apply { timeZone = zone }.format(Date(model.moment)), color = c.text) }
            }
            RoutineEditModel.Form.written -> OutlinedTextField(model.line, { model.line = it.take(200) }, placeholder = { Text("every 6h, or 0 8 * * 1-5") }, singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag("routine-line"), colors = fields)
        }
        val said = listOfNotNull(if (model.form != RoutineEditModel.Form.written && model.schedule.complete) model.schedule.words(zone = zone.id) else null, model.zoneWords)
        if (said.isNotEmpty()) Text(said.joinToString(" · "), style = MossType.footnote, color = c.secondary, modifier = Modifier.testTag("routine-said"))
    }
    val once = model.form == RoutineEditModel.Form.once
    fun moment(change: Calendar.() -> Unit) { model.moment = Calendar.getInstance(zone).apply { timeInMillis = model.moment; change(); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }.timeInMillis }
    if (day) {
        // (The picker's days are at midnight UTC.)
        val here = Calendar.getInstance(zone).apply { timeInMillis = model.moment }
        val utc = java.util.TimeZone.getTimeZone("UTC")
        val picked = rememberDatePickerState(initialSelectedDateMillis = Calendar.getInstance(utc).apply { clear(); set(here.get(Calendar.YEAR), here.get(Calendar.MONTH), here.get(Calendar.DAY_OF_MONTH)) }.timeInMillis)
        DatePickerDialog(onDismissRequest = { day = false }, confirmButton = { TextButton(onClick = {
            picked.selectedDateMillis?.let { ms -> val d = Calendar.getInstance(utc).apply { timeInMillis = ms }; moment { set(d.get(Calendar.YEAR), d.get(Calendar.MONTH), d.get(Calendar.DAY_OF_MONTH)) } }
            day = false
        }) { Text(phoneText("Done"), color = c.text) } }, dismissButton = { TextButton(onClick = { day = false }) { Text(phoneText("Cancel"), color = c.text) } }) { DatePicker(picked) }
    }
    if (clock) {
        val shown = Calendar.getInstance(zone).apply { timeInMillis = model.moment }
        val time = rememberTimePickerState(if (once) shown.get(Calendar.HOUR_OF_DAY) else model.hour, if (once) shown.get(Calendar.MINUTE) else model.minute)
        AlertDialog(onDismissRequest = { clock = false }, containerColor = c.card, text = { TimePicker(time) },
            confirmButton = { TextButton(onClick = { if (once) moment { set(Calendar.HOUR_OF_DAY, time.hour); set(Calendar.MINUTE, time.minute) } else { model.hour = time.hour; model.minute = time.minute }; clock = false }) { Text(phoneText("Done"), color = c.text) } },
            dismissButton = { TextButton(onClick = { clock = false }) { Text(phoneText("Cancel"), color = c.text) } })
    }
}
