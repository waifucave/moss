package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import androidx.compose.ui.platform.LocalContext
import com.waifucave.moss.phone.vm.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.Alignment
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

@Composable
internal fun SearchAcross(model: SessionsListModel, query: String, environment: String?, open: (SessionRow, Long?) -> Unit,
                          page: (CodePage) -> Unit, library: () -> Unit, settings: () -> Unit, create: () -> Unit, openRoutine: (CodingRoutine) -> Unit) {
    val code = model.client.code
    var revision by remember(query) { mutableIntStateOf(0) }
    val op = rememberSheetOperation()
    Column {
        val actions = listOf(phoneText("Settings") to settings, phoneText("Library") to library, phoneText("New session") to create) +
            if (LocalDemoExamples.current != null) emptyList() else listOf(CodePage.Projects, CodePage.Routines, CodePage.Usage, CodePage.Memory).map { to -> phoneText(to.title) to { page(to) } }
        actions.filter { fits(it.first, searchWords(query)) }.forEach { (title, go) -> TextButton(go) { Text(title) } }
        CodeRead(query to revision, { delay(300); code.search(query.take(200)) }) { found ->
            val rows = found.hits.mapNotNull { hit ->
                model.rows.firstOrNull { it.id == hit.session && it.archived != true && (environment == null || it.computer == environment) }?.let { it to hit }
            }
            if (rows.isNotEmpty()) WorkHeading(phoneText("Messages"))
            rows.forEach { (row, hit) ->
                SheetRow(row.title ?: phoneText(row.untitled), (if (hit.mine) phoneText("You · ") else phoneText("Agent · ")) + hit.text, false, "message-hit") { open(row, hit.seq) }
            }
            if (found.away.isNotEmpty()) CodeNote(phoneText("Offline · ") + found.away.joinToString())
            if (found.cut) CodeNote(phoneText("Only recent sessions were searched."))
            if (found.reading) TextButton({ revision++ }) { Text(phoneText("Search more sessions")) }
        }
        op.Status()
        CodeRead(query to environment, {
            delay(350)
            val files = workReply { model.client.library(LibraryAsk(query.take(200), computer = environment), null).items.take(5) }.orEmpty()
            val routines = workReply { code.routines().rows.filter { fits(it.name + " " + it.computer, searchWords(query)) && (environment == null || it.computer == environment) } }.orEmpty()
            files to routines
        }) { (files, routines) ->
            if (files.isNotEmpty()) WorkHeading(phoneText("Library"))
            val context = LocalContext.current
            val kept = remember(model) { KeptFiles(model.client).also { it.onThisPhone(context) } }
            files.forEach { file ->
                SheetRow(file.name, file.on, false, "file-hit") { op.run(phoneText("Couldn’t open this file.")) {
                    val got = kept.fetch(file.kept.firstOrNull() ?: file.id, file.kept.isNotEmpty(), file.name, FileAt.Library(file.id))
                    view(context, requireNotNull(got), file.kind == "picture")
                } }
            }
            AsksBeforeLarge(kept)
            if (routines.isNotEmpty()) WorkHeading(phoneText("Routines"))
            routines.forEach { r -> SheetRow(r.name, r.computer, false, "routine-hit", enabled = !r.offline) { openRoutine(r) } }
        }
    }
}

@Composable
internal fun OlderConversations(code: CodeTools) {
    var query by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf<OlderRow?>(null) }
    val row = selected
    if (row == null) CodeField(phoneText("Find conversation"), query, "archive-query") { query = it }
    else TextButton({ selected = null }) { Text(phoneText("Earlier conversations")) }
    key(query, row) {
        var cursor by remember { mutableStateOf<String?>(null) }
        var previous by remember { mutableStateOf(emptyList<OlderRow>()) }
        CodeRead(cursor, {
            if (row == null) { delay(250); code.archived(query.take(1000), cursor) } else code.archivedMessages(row.id, cursor)
        }) { page ->
            val visible = previous + page.items
            visible.forEach { item ->
                if (row == null) SheetRow(item.title, item.detail, false, "archive-open") { selected = item }
                else { WorkHeading(item.title); SelectionContainer { Text(item.detail, Modifier.padding(12.dp)) } }
            }
            if (visible.isEmpty() && page.cursor == null) CodeNote(phoneText("No messages found."))
            if (page.cursor != null && page.cursor != cursor) TextButton({ previous = visible; cursor = page.cursor }) { Text(phoneText("Load more")) }
        }
    }
}

@Composable
internal fun ImportConversation(code: CodeTools, op: SheetOperation, open: suspend (String) -> Unit) {
    CodeNote(phoneText("From agents on the linked environment"))
    var selected by remember { mutableStateOf<OlderRow?>(null) }
    CodeRead(code, { code.outside() }) { choices ->
        if (choices.failed.isNotEmpty()) CodeNote(phoneText("Couldn’t read ") + choices.failed.joinToString())
        if (choices.rows.isEmpty()) CodeNote(phoneText("No conversations found."))
        choices.rows.forEach { row -> SheetRow(row.title, row.detail, false, "outside-choice", enabled = !op.busy) { selected = row } }
    }
    selected?.let { choice ->
        AlertDialog(onDismissRequest = { selected = null }, title = { Text(phoneText("Import {0}?", choice.title)) }, text = { Text(choice.detail) },
            confirmButton = { TextButton({ selected = null; op.run(phoneText("Import wasn’t confirmed. Check your sessions.")) { open(code.adopt(choice.id)) } }) { Text(phoneText("Import")) } },
            dismissButton = { TextButton({ selected = null }) { Text(phoneText("Cancel")) } })
    }
}

@Composable
internal fun UsagePanel(sessions: SessionsListModel) {
    val code = sessions.client.code
    var host by remember { mutableStateOf<String?>(null) }
    var days by remember { mutableIntStateOf(7) }
    var measure by remember { mutableStateOf(UsageMeasure.Cost) }
    var group by remember { mutableStateOf(UsageSplit.Source) }
    // The environments whose plans the person has opened here: reading them again for another period is no new opening.
    val seen = remember { mutableSetOf<String?>() }
    val hosts = sessions.rows.map { it.computer }.distinct()
    AdvancedChoice(phoneText("Environment"), listOf(phoneText("Linked")) + hosts, hosts.indexOf(host) + 1) { host = hosts.getOrNull(it - 1) }
    AdvancedChoice(phoneText("Period"), UsagePeriod.all.map(UsagePeriod::title), UsagePeriod.all.indexOf(days)) { days = UsagePeriod.all[it] }
    AdvancedChoice(phoneText("Show"), UsageMeasure.entries.map { phoneText(it.title) }, measure.ordinal) { measure = UsageMeasure.entries[it] }
    AdvancedChoice(phoneText("Group by"), UsageSplit.entries.map { phoneText(it.title) }, group.ordinal) { group = UsageSplit.entries[it] }
    val now = LocalNow.current
    key(host, days) {
        val to = remember { now ?: System.currentTimeMillis() }
        val from = UsagePeriod.from(days, to)
        CodeRead(host, { code.plans(host, opened = seen.add(host)) }) { plans ->
            val lines = plans.rows(to)
            if (lines.isNotEmpty() || plans.unread.isNotEmpty()) WorkHeading(phoneText("Plans"))
            if (lines.isEmpty() && plans.unread.isNotEmpty()) CodeNote(phoneText("No plans read yet"))
            lines.forEach { PlanLine(it) }
        }
        CodeRead(host, { code.usage(host, from, to, UsageSplit.Day.key) }) { perDay ->
            if (perDay.isNotEmpty()) {
                val drawn = perDay.drawn(measure)
                WorkHeading(drawn.perDay(perDay.sum().first.basis))
                UsageChart(perDay.days(from, to, drawn))
            }
        }
        CodeRead(group, {
            val totals = code.usage(host, from, to, group.key)
            val models = if (group == UsageSplit.Model) totals else workReply { code.usage(host, from, to, UsageSplit.Model.key) }
            // Fetch details for the rows that can appear under either measure.
            val names = when (group) {
                UsageSplit.Bot -> workReply { sessions.client.bots() }.orEmpty().associate { it.id to it.name }
                UsageSplit.Session -> sessions.rows.associate { it.id to (it.title ?: phoneText(it.untitled)) }
                else -> emptyMap()
            }
            val parts = if (group != UsageSplit.Bot && group != UsageSplit.Session) emptyMap() else coroutineScope {
                val shown = UsageMeasure.entries.flatMap { by ->
                    totals.sortedWith(compareByDescending<TokenAmount> { if (by == UsageMeasure.Cost) it.usd ?: 0.0 else (it.input + it.output).toDouble() }
                        .thenByDescending { it.input + it.output }.thenBy { it.title }).take(8)
                }
                shown.map { it.title }.distinct().filter { it != "-" }.map { id ->
                    async { id to workReply {
                        if (group == UsageSplit.Bot) code.usage(host, from, to, "kind", bot = id)
                        else code.usage(host, from, to, "kind", session = id)
                    }.orEmpty() }
                }.awaitAll().toMap()
            }
            Triple(totals to models, names, parts)
        }) { (told, names, parts) ->
            val (totals, models) = told
            val own = parts.mapNotNull { (id, kinds) -> kinds.firstOrNull { it.title == "own" }?.let { id to it } }.toMap()
            WorkHeading(phoneText("Totals"))
            if (totals.isEmpty()) CodeNote(phoneText("No usage in this period."))
            else {
                val (large, beside, note) = totals.headline(measure, models)
                AmountLine(large, beside, note = note)
            }
            totals.lines(group, totals.drawn(measure, models ?: totals), names, own, parts).forEachIndexed { i, line ->
                AmountLine(line.title, line.words, line.own || line.service, note = line.speed, share = line.share.takeUnless { line.service }, tag = if (i == 0) "usage-line-first" else if (line.service) "usage-service" else null)
            }
        }
        var show by remember { mutableStateOf(false) }
        TextButton({ show = !show }) { Text(if (show) phoneText("Hide entries") else phoneText("Show entries")) }
        if (show) {
            var cursor by remember { mutableStateOf<String?>(null) }
            CodeRead(cursor, { code.usageRows(host, from, to, cursor) }) { page ->
                page.rows.forEach { row -> AmountLine(planSource(row.title) + (row.at?.let { " · " + TimeText.divider(it, to) } ?: ""), row.words) }
                page.next?.let { TextButton({ cursor = it }) { Text(phoneText("Next entries")) } }
                if (cursor != null) TextButton({ cursor = null }) { Text(phoneText("First entries")) }
            }
        }
    }
}

@Composable
private fun PlanLine(row: PlanRow) {
    val c = MossTheme.colors
    Row(Modifier.testTag("usage-plan").padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        // What has no bar keeps its place, so the names stand under each other.
        Box(Modifier.size(32.dp)) {
            row.part?.let { part -> CircularProgressIndicator(progress = { part.toFloat() }, modifier = Modifier.fillMaxSize(), color = if (row.quiet) c.secondary else c.text, trackColor = c.softButton) }
        }
        Column(Modifier.weight(1f).padding(10.dp)) {
            Text(row.title, color = if (row.quiet) c.secondary else c.text)
            Text(listOf(row.status, row.detail).filter { it.isNotEmpty() }.joinToString(" · "), style = MossType.footnote, color = c.secondary)
            row.note?.let { CodeNote(it) }
        }
    }
}

/** What each day used, as bars in the page's width; the day tapped, or the latest, in words above them. A screen reader reads each day. */
@Composable
private fun UsageChart(days: List<UsageDay>) {
    val c = MossTheme.colors
    var chosen by remember { mutableStateOf<String?>(null) }
    val shown = days.firstOrNull { it.key == chosen } ?: days.lastOrNull() ?: return
    val most = days.maxOf { it.value }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        Text(shown.words, Modifier.testTag("usage-day-chosen"), color = c.text)
        Row(Modifier.padding(top = 8.dp).fillMaxWidth().height(120.dp).testTag("usage-chart").pointerInput(days) {
            detectTapGestures { at -> chosen = days[(at.x / size.width * days.size).toInt().coerceIn(days.indices)].key }
        }) {
            days.forEach { day ->
                Box(Modifier.weight(1f).fillMaxHeight().testTag("usage-day").semantics {
                    contentDescription = day.words
                    selected = day.key == shown.key
                    onClick { chosen = day.key; true }
                }, contentAlignment = Alignment.BottomCenter) {
                    // A day with little use still has a bar one can see.
                    if (day.value > 0) Box(Modifier.fillMaxWidth(0.7f).fillMaxHeight((day.value / most).toFloat().coerceIn(0.02f, 1f))
                        .background(if (day.key == shown.key) c.text else c.secondary.copy(alpha = 0.55f), RoundedCornerShape(topStart = 2.dp, topEnd = 2.dp)))
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 6.dp).clearAndSetSemantics {}, horizontalArrangement = Arrangement.SpaceBetween) {
            Text(days.first().date, style = MossType.footnote, color = c.secondary)
            if (days.size > 1) Text(days.last().date, style = MossType.footnote, color = c.secondary)
        }
    }
}

/** What something used; [own]: the part a bot did by itself, set in under the bot's line; [share]: its part of all, in percent. */
@Composable
private fun AmountLine(title: String, words: String, own: Boolean = false, note: String? = null, share: Int? = null, tag: String? = null) {
    val c = MossTheme.colors
    Row(Modifier.fillMaxWidth().testTag(tag ?: if (own) "usage-own" else "usage-line").semantics(mergeDescendants = true) {}
        .padding(start = if (own) 32.dp else 16.dp, end = 16.dp, top = 10.dp, bottom = 10.dp)) {
        Column(Modifier.weight(1f).alignByBaseline()) {
            Text(title, color = if (own) c.secondary else c.text)
            Text(words, style = MossType.footnote, color = c.secondary)
            note?.let { Text(it, style = MossType.footnote, color = c.secondary) }
        }
        share?.let {
            val part = phoneText("{0}% of all", it)
            Text("$it%", Modifier.alignByBaseline().padding(start = 12.dp).semantics { contentDescription = part }, style = MossType.footnote, color = c.secondary)
        }
    }
}

@Composable
internal fun AccountActions(sessions: SessionsListModel, visible: Boolean, usage: () -> Unit, settings: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    val context = LocalContext.current
    var plan by remember(sessions) { mutableStateOf<PlanAmount?>(null) }
    LaunchedEffect(visible, sessions.connection) {
        if (visible) plan = workReply { sessions.client.code.plans(null).readings.firstOrNull() }
    }
    fun visit(address: String) {
        menu = false
        if (runCatching { context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(address))) }.isFailure)
            android.widget.Toast.makeText(context, phoneText("Couldn’t open this page."), android.widget.Toast.LENGTH_SHORT).show()
    }
    Box {
        TextButton({ menu = true }) {
            plan?.let { amount ->
                CircularProgressIndicator(progress = { (amount.percent / 100).toFloat().coerceIn(0f, 1f) }, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(6.dp))
            }
            Text(phoneText("Account"))
        }
        DropdownMenu(menu, { menu = false }) {
            DropdownMenuItem({ Text(phoneText("Settings")) }, { menu = false; settings() })
            if (LocalDemoExamples.current == null) DropdownMenuItem({ Text(plan?.let { phoneText("Usage · {0}% used", it.percent.roundToInt()) } ?: phoneText("Usage")) }, { menu = false; usage() })
            DropdownMenuItem({ Text(phoneText("Help")) }, { visit("https://moss.waifucave.com/docs/") })
            DropdownMenuItem({ Text(phoneText("Feedback")) }, { visit("https://github.com/waifucave/moss/issues") })
        }
    }
}
