package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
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
            listOf(CodePage.Projects, CodePage.Routines, CodePage.Usage, CodePage.Memory).map { to -> phoneText(to.title) to { page(to) } }
        actions.filter { it.first.contains(query, true) }.forEach { (title, go) -> TextButton(go) { Text(title) } }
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
            val routines = workReply { code.routines().rows.filter { it.name.contains(query, true) && (environment == null || it.computer == environment) } }.orEmpty()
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
    var group by remember { mutableStateOf(UsageSplit.Source) }
    val hosts = sessions.rows.map { it.computer }.distinct()
    AdvancedChoice(phoneText("Environment"), listOf(phoneText("Linked")) + hosts, hosts.indexOf(host) + 1) { host = hosts.getOrNull(it - 1) }
    AdvancedChoice(phoneText("Period"), UsagePeriod.all.map(UsagePeriod::title), UsagePeriod.all.indexOf(days)) { days = UsagePeriod.all[it] }
    AdvancedChoice(phoneText("Group by"), UsageSplit.entries.map { it.title }, group.ordinal) { group = UsageSplit.entries[it] }
    key(host, days) {
        val to = remember { System.currentTimeMillis() }
        val from = UsagePeriod.from(days, to)
        CodeRead(host, { code.plans(host) }) { plans ->
            val lines = plans.rows(LocalNow.current ?: to)
            if (lines.isNotEmpty() || plans.unread.isNotEmpty()) WorkHeading(phoneText("Plans"))
            if (lines.isEmpty() && plans.unread.isNotEmpty()) CodeNote(phoneText("No plans read yet"))
            lines.forEach { PlanLine(it) }
        }
        CodeRead(group, {
            val totals = code.usage(host, from, to, group.key)
            // Whose lines they are, and how much of each was the bot's own doing, for the first twenty as on the desktop. Neither coming leaves the lines as they are.
            val names = when (group) {
                UsageSplit.Bot -> workReply { sessions.client.bots() }.orEmpty().associate { it.id to it.name }
                UsageSplit.Session -> sessions.rows.associate { it.id to (it.title ?: phoneText(it.untitled)) }
                else -> emptyMap()
            }
            val own = if (group != UsageSplit.Bot) emptyMap() else coroutineScope {
                totals.map { it.title }.filter { it != "-" }.take(20).map { id ->
                    async { id to workReply { code.usage(host, from, to, "kind", id) }?.firstOrNull { it.title == "own" } }
                }.awaitAll().mapNotNull { (id, part) -> part?.let { id to it } }.toMap()
            }
            totals to totals.lines(group, names, own)
        }) { (totals, lines) ->
            WorkHeading(phoneText("Totals"))
            if (totals.isEmpty()) CodeNote(phoneText("No usage in this period."))
            else {
                val (all, partly) = totals.sum()
                AmountLine(all.costWords, all.tokenWords, note = phoneText("Some of it is not priced: the cost is at least this").takeIf { partly })
            }
            lines.forEach { AmountLine(it.title, it.words, it.own) }
        }
        var show by remember { mutableStateOf(false) }
        TextButton({ show = !show }) { Text(if (show) phoneText("Hide entries") else phoneText("Show entries")) }
        if (show) {
            var cursor by remember { mutableStateOf<String?>(null) }
            CodeRead(cursor, { code.usageRows(host, from, to, cursor) }) { page ->
                page.rows.forEach { row -> AmountLine(planSource(row.title) + (row.at?.let { " · " + TimeText.divider(it, LocalNow.current ?: to) } ?: ""), row.words) }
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

/** What something used; [own]: the part a bot did by itself, set in under the bot's line. */
@Composable
private fun AmountLine(title: String, words: String, own: Boolean = false, note: String? = null) {
    val c = MossTheme.colors
    Column(Modifier.testTag(if (own) "usage-own" else "usage-line").padding(start = if (own) 32.dp else 16.dp, end = 16.dp, top = 10.dp, bottom = 10.dp)) {
        Text(title, color = if (own) c.secondary else c.text)
        Text(words, style = MossType.footnote, color = c.secondary)
        note?.let { Text(it, style = MossType.footnote, color = c.secondary) }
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
            DropdownMenuItem({ Text(plan?.let { phoneText("Usage · {0}% used", it.percent.roundToInt()) } ?: phoneText("Usage")) }, { menu = false; usage() })
            DropdownMenuItem({ Text(phoneText("Help")) }, { visit("https://moss.waifucave.com/docs/") })
            DropdownMenuItem({ Text(phoneText("Feedback")) }, { visit("https://github.com/waifucave/moss/issues") })
        }
    }
}
