package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.RoutineEditModel
import com.waifucave.moss.phone.vm.RoutinesModel
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.text.DateFormatSymbols
import java.util.Calendar
import java.util.Date

/** A bot's routines: when each runs and how it stands, and what the person does with it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BotRoutines(bot: Bot, client: EngineClient, nav: @Composable () -> Unit, onChat: () -> Unit = {}) {
    val model = remember(bot.id, client) { RoutinesModel(bot, client) }
    var editing by remember(bot.id) { mutableStateOf<RoutineEditModel?>(null) }
    val scope = rememberCoroutineScope()
    val c = MossTheme.colors
    LaunchedEffect(model) { model.load() }
    var shown by remember(bot.id) { mutableStateOf(RoutineKind.Active) }
    val list = androidx.compose.foundation.lazy.rememberLazyListState()
    PlacePage(phoneText("Routines"), nav, actions = { RoundButton(MossIcon.Plus.vector, phoneText("Ask {0} for a routine", bot.name), onClick = onChat) }) { pad ->
        val rows = model.routines
        when {
            model.failed -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { TextButton(onClick = { scope.launch { model.load() } }) { Text(phoneText("Couldn’t load routines. Try again"), color = c.text) } }
            rows == null -> Loading { model.load() }
            rows.isEmpty() -> EmptyPage(model.away ?: phoneText("Ask {0} to make one.", bot.name))
            else -> LazyColumn(Modifier.fillMaxSize().softFoot(LocalTabSpace.current) { list.canScrollForward }, list, contentPadding = PaddingValues(start = 20.dp, top = pad.calculateTopPadding() + 4.dp, end = 20.dp, bottom = 20.dp + LocalTabSpace.current),
                verticalArrangement = Arrangement.spacedBy(12.dp)) {
                item {
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        for (kind in RoutineKind.entries) Box(Modifier.clip(CircleShape).background(if (shown == kind) c.barPill else androidx.compose.ui.graphics.Color.Transparent).clickable(role = Role.Tab) { shown = kind }
                            .semantics { selected = shown == kind }.heightIn(min = 48.dp).padding(horizontal = 16.dp).testTag("routines-" + kind.name), contentAlignment = Alignment.Center) {
                            Text(kind.title, style = MossType.chat.copy(fontWeight = FontWeight.Medium), color = if (shown == kind) c.text else c.quiet)
                        }
                    }
                }
                items(rows.filter { RoutineKind.of(it) == shown }, key = { it.id }) { r -> RoutineRow(r, model, { editing = RoutineEditModel(r, model) }, onChat) }
                model.away?.let { item { Text(it, style = MossType.footnote, color = c.quiet) } }
            }
        }
    }
    editing?.let { e -> RoutineEditor(e, bot) { editing = null } }
}

/** Which of them are shown, by how they stand. */
internal enum class RoutineKind(val title: String) { Active("Active"), Paused("Paused"), Done("Completed");
    companion object { fun of(r: PhoneRoutine) = when (r.state) { "paused" -> Paused; "active", "waiting-for-ok" -> Active; else -> Done } }
}

@Composable
private fun RoutineRow(r: PhoneRoutine, model: RoutinesModel, onEdit: () -> Unit, onChat: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    var going by remember(r.id) { mutableStateOf(false) }
    val edits = r.editable && !model.asks
    Row(Modifier.fillMaxWidth().testTag("routine-${r.id}").clip(BUBBLE_SHAPE).background(c.botBubble).bubbleRim().then(if (edits) Modifier.clickable(role = Role.Button, onClickLabel = phoneText("Edit"), onClick = onEdit) else Modifier).padding(start = 18.dp, top = 12.dp, bottom = 12.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon((if (r.schedule != null) MossIcon.Clock else MossIcon.Bolt).vector, null, Modifier.size(24.dp), tint = if (r.state == "active") c.text else c.quiet)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            FadingText(r.name, MossType.chat, c.text, maxLines = 2)
            Text((listOf(r.whens.joinToString(", ")) + if (r.state == "active") emptyList() else listOf(when (r.state) {
                "waiting-for-ok" -> phoneText("Waiting for approval")
                "bot-removed" -> phoneText("Bot removed")
                "duplicate" -> "A copy of another routine"
                else -> r.state.replaceFirstChar { it.uppercase() }
            })).filter { it.isNotEmpty() }.joinToString(" · "), style = MossType.line, color = c.quiet)
            r.own?.let { own ->
                val did = if (r.runs != null && r.brought != null) phoneText(" · {0} of {1} runs brought something", r.brought, r.runs) else ""
                Text(phoneText("{0}’s idea: {1}{2}", model.bot.name, own, did), color = c.quiet, style = MossType.footnote, modifier = Modifier.testTag("routine-own-${r.id}"))
            }
            r.pausedWhy?.let { Text(it, color = c.quiet, style = MossType.footnote) }
            model.notes[r.id]?.let { Text(it, color = c.quiet, style = MossType.footnote, modifier = Modifier.testTag("routine-note-${r.id}")) }
        }
        Box {
            IconButton(onClick = { menu = true }, enabled = model.busy == null) { Icon(MossIcon.More.vector, phoneText("Options for {0}", r.name), tint = c.text) }
            DropdownMenu(menu, { menu = false }) {
                @Composable fun choice(title: String, act: suspend () -> Unit) = DropdownMenuItem({ Text(title) }, onClick = { menu = false; scope.launch { act() } })
                if (model.asks) {
                    choice(phoneText("Ask {0} to run it now", model.bot.name)) { if (model.ask(r, "run")) onChat() }
                    if (r.state == "active") choice(phoneText("Ask {0} to pause it", model.bot.name)) { if (model.ask(r, "pause")) onChat() }
                    if (r.state == "paused") choice(phoneText("Ask {0} to resume it", model.bot.name)) { if (model.ask(r, "resume")) onChat() }
                    choice(phoneText("Ask {0} to remove it", model.bot.name)) { if (model.ask(r, "remove")) onChat() }
                } else {
                    if (r.state == "active") choice(phoneText("Run now")) { model.run(r) }
                    if (r.state == "active" || r.state == "waiting-for-ok") choice(phoneText("Pause")) { model.pause(r, true) }
                    if (r.state == "paused") choice(phoneText("Resume")) { model.pause(r, false) }
                    if (r.editable) choice(phoneText("Edit")) { onEdit() } else choice(phoneText("Ask {0} about it", model.bot.name)) { onChat() }
                    if (r.state != "duplicate") choice(phoneText("Remove")) { going = true }
                }
            }
        }
    }
    if (going) AlertDialog(onDismissRequest = { going = false }, containerColor = c.card, title = { Text(phoneText("Remove “{0}”?", r.name)) }, text = { Text(phoneText("It doesn’t run any more. What its runs did stays.")) },
        confirmButton = { TextButton(onClick = { going = false; scope.launch { model.remove(r) } }, modifier = Modifier.testTag("routine-remove-yes")) { Text(phoneText("Remove"), color = c.text) } },
        dismissButton = { TextButton(onClick = { going = false }) { Text(phoneText("Cancel"), color = c.text) } })
}

private fun effortLabel(level: String) = if (level == "xhigh") phoneText("Extra high") else phoneText(level.replaceFirstChar { it.uppercase() })

/** A routine's name, when it runs, what it does and the model it runs on. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun RoutineEditor(model: RoutineEditModel, bot: Bot, onDone: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val fields = OutlinedTextFieldDefaults.colors(focusedBorderColor = c.text, unfocusedBorderColor = c.stroke, cursorColor = c.text, focusedLabelColor = c.text)
    LaunchedEffect(model) { model.load() }
    ModalBottomSheet(onDismissRequest = onDone, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = c.card) {
        Column(Modifier.fillMaxWidth().imePadding().testTag("routine-editor")) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onDone) { Text(phoneText("Cancel"), color = c.text) }
                Text(phoneText("Edit routine"), style = MossType.title, color = c.text, textAlign = androidx.compose.ui.text.style.TextAlign.Center, modifier = Modifier.weight(1f).semantics { heading() })
                TextButton(onClick = { scope.launch { if (model.save()) onDone() } }, enabled = model.canSave) {
                    Text(phoneText("Save"), color = if (model.canSave) c.text else c.secondary, fontWeight = FontWeight.SemiBold)
                }
            }
            Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, top = 8.dp, bottom = 28.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                if (model.loaded == null) {
                    model.why?.let { Text(it, color = c.secondary); TextButton(onClick = { scope.launch { model.load() } }) { Text(phoneText("Try again"), color = c.text) } } ?: Loading { model.load() }
                    return@Column
                }
                OutlinedTextField(model.name, { model.name = it.take(200) }, label = { Text(phoneText("Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("routine-name"), colors = fields)
                if (model.routine.schedule != null) Schedule(model, fields)
                else model.routine.whens.forEach { Text(it, color = c.text) }
                OutlinedTextField(model.instructions, { model.instructions = it }, label = { Text(phoneText("What it does")) }, minLines = 4, modifier = Modifier.fillMaxWidth().testTag("routine-instructions"), colors = fields)
                val groups = ModelGroup.groups(model.models)
                val group = ModelGroup.groupOf(model.model, groups)
                Picker(phoneText("Model"), group?.title ?: model.model?.let(Sealed::visible) ?: phoneText("{0}'s own", bot.name), fields,
                    listOf<Pair<String, () -> Unit>>(phoneText("{0}'s own", bot.name) to { model.model = null }) + groups.map { g -> g.row to { model.model = g.base.id } })
                if (group != null && group.hasModes) Picker(phoneText("Speed"), group.speedOf(model.model) ?: phoneText("Standard"), fields, group.speeds.map { sp -> sp.label to { model.model = sp.choice.id } })
                if (model.efforts.isNotEmpty()) Picker(phoneText("Effort"), model.effort?.takeIf { it in model.efforts }?.let(::effortLabel) ?: phoneText("Default"), fields,
                    listOf<Pair<String, () -> Unit>>(phoneText("Default") to { model.effort = null }) + model.efforts.map { e -> effortLabel(e) to { model.effort = e } })
                model.why?.let { Text(it, style = MossType.footnote, color = c.secondary, modifier = Modifier.testTag("routine-why")) }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Picker(label: String, value: String, fields: TextFieldColors, choices: List<Pair<String, () -> Unit>>) {
    var open by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(open, { open = it }) {
        OutlinedTextField(value, {}, readOnly = true, label = { Text(label) }, singleLine = true, trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(open) },
            modifier = Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable), colors = fields)
        ExposedDropdownMenu(open, { open = false }) { choices.forEach { (title, pick) -> DropdownMenuItem({ Text(title) }, onClick = { open = false; pick() }) } }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Schedule(model: RoutineEditModel, fields: TextFieldColors) {
    val c = MossTheme.colors
    var clock by remember { mutableStateOf(false) }
    var day by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(phoneText("When"), style = MossType.footnote, color = c.secondary, modifier = Modifier.semantics { heading() })
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            RoutineEditModel.Form.entries.forEachIndexed { i, f ->
                SegmentedButton(selected = model.form == f, onClick = { model.form = f }, shape = SegmentedButtonDefaults.itemShape(i, RoutineEditModel.Form.entries.size), icon = {},
                    colors = SegmentedButtonDefaults.colors(activeContainerColor = c.text.copy(alpha = 0.1f), activeContentColor = c.text, inactiveContainerColor = c.card, inactiveContentColor = c.text)) { Text(f.title) }
            }
        }
        when (model.form) {
            RoutineEditModel.Form.at -> {
                OutlinedButton(onClick = { clock = true }, modifier = Modifier.testTag("routine-time")) { Text(RoutineSchedule.clock(model.hour, model.minute), color = c.text) }
                val first = Calendar.getInstance().firstDayOfWeek - 1
                val names = DateFormatSymbols.getInstance()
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
                OutlinedButton(onClick = { day = true }, modifier = Modifier.testTag("routine-day")) { Text(DateFormat.getDateInstance(DateFormat.MEDIUM).format(Date(model.moment)), color = c.text) }
                OutlinedButton(onClick = { clock = true }, modifier = Modifier.testTag("routine-time")) { Text(DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(model.moment)), color = c.text) }
            }
            RoutineEditModel.Form.written -> OutlinedTextField(model.line, { model.line = it.take(200) }, placeholder = { Text("every 6h, or 0 8 * * 1-5") }, singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag("routine-line"), colors = fields)
        }
        if (model.form != RoutineEditModel.Form.written && model.schedule.complete) Text(model.schedule.words(), style = MossType.footnote, color = c.secondary)
    }
    val once = model.form == RoutineEditModel.Form.once
    fun moment(change: Calendar.() -> Unit) { model.moment = Calendar.getInstance().apply { timeInMillis = model.moment; change(); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }.timeInMillis }
    if (day) {
        // (The picker's days are at midnight UTC.)
        val here = Calendar.getInstance().apply { timeInMillis = model.moment }
        val utc = java.util.TimeZone.getTimeZone("UTC")
        val picked = rememberDatePickerState(initialSelectedDateMillis = Calendar.getInstance(utc).apply { clear(); set(here.get(Calendar.YEAR), here.get(Calendar.MONTH), here.get(Calendar.DAY_OF_MONTH)) }.timeInMillis)
        DatePickerDialog(onDismissRequest = { day = false }, confirmButton = { TextButton(onClick = {
            picked.selectedDateMillis?.let { ms -> val d = Calendar.getInstance(utc).apply { timeInMillis = ms }; moment { set(d.get(Calendar.YEAR), d.get(Calendar.MONTH), d.get(Calendar.DAY_OF_MONTH)) } }
            day = false
        }) { Text(phoneText("Done"), color = c.text) } }, dismissButton = { TextButton(onClick = { day = false }) { Text(phoneText("Cancel"), color = c.text) } }) { DatePicker(picked) }
    }
    if (clock) {
        val shown = Calendar.getInstance().apply { timeInMillis = model.moment }
        val time = rememberTimePickerState(if (once) shown.get(Calendar.HOUR_OF_DAY) else model.hour, if (once) shown.get(Calendar.MINUTE) else model.minute)
        AlertDialog(onDismissRequest = { clock = false }, containerColor = c.card, text = { TimePicker(time) },
            confirmButton = { TextButton(onClick = { if (once) moment { set(Calendar.HOUR_OF_DAY, time.hour); set(Calendar.MINUTE, time.minute) } else { model.hour = time.hour; model.minute = time.minute }; clock = false }) { Text(phoneText("Done"), color = c.text) } },
            dismissButton = { TextButton(onClick = { clock = false }) { Text(phoneText("Cancel"), color = c.text) } })
    }
}
