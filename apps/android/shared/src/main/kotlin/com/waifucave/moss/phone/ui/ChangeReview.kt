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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.ui.Alignment
import androidx.compose.ui.text.font.FontFamily
import android.content.Intent
import android.net.Uri

/** The new side numbers the unchanged lines between two hunks. */
internal fun patchGaps(lines: List<PatchLine>): Map<Int, LongRange> {
    var previous = 0L
    var header: Int? = null
    val gaps = mutableMapOf<Int, LongRange>()
    for ((i, line) in lines.withIndex()) {
        if (line.kind == "header") header = i
        val next = line.new ?: continue
        header?.let { if (next > previous + 1) gaps[it] = (previous + 1) until next }
        previous = next
        header = null
    }
    return gaps
}

@Composable
internal fun UnchangedLines(gap: LongRange, code: CodeTools, id: String, path: String, base: String?, target: String?) {
    var from by remember(gap) { mutableLongStateOf(gap.first) }
    var text by remember(gap) { mutableStateOf(emptyList<String>()) }
    val op = rememberSheetOperation()
    text.forEach { Text(it, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace)) }
    op.Status()
    if (from <= gap.last) TextButton(enabled = !op.busy, onClick = {
        op.run(phoneText("Couldn’t read these lines.")) {
            val lines = code.diffLines(id, path, base, target, from, minOf(from + 99, gap.last))
            check(lines.isNotEmpty())
            text = text + lines
            from += lines.size
        }
    }) { Text(phoneText("Show unchanged lines ({0})", gap.last - from + 1)) }
}

/** A pull request's address, where it is a page to open: a web address with no sign-in in it. */
internal fun pullLink(address: String): String? = address.takeIf {
    runCatching { java.net.URI(it) }.getOrNull()?.let { url -> url.scheme.equals("https", true) && !url.host.isNullOrEmpty() && url.userInfo == null } == true
}

@Composable
internal fun PullRequests(id: String, code: CodeTools) {
    val context = LocalContext.current
    var revision by remember { mutableIntStateOf(0) }
    // What is written of a new one is there again when the page was left; Cancel lets it go.
    val kept = LocalKeptForms.current
    val fields = listOf("title", "body", "base").map { "pull/$id/$it" }
    var writing by remember { mutableStateOf(fields.any { kept?.get(it) != null }) }
    fun forget() = fields.forEach { kept?.set(it, null) }
    val op = rememberSheetOperation()
    op.Status()
    CodeRead(id to revision, { code.overview(id) }) { overview ->
        val heading = listOfNotNull(overview.repo, overview.branch.ifBlank { null }, overview.base).joinToString(" · ")
        if (heading.isNotBlank()) CodeNote(heading)
        overview.prs.forEach { pr ->
            SheetRow("#${pr.number}  ${pr.title}", pr.status, false, "pr-open") {
                val url = pullLink(pr.url)?.let(Uri::parse)
                if (url == null || runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url)) }.isFailure)
                    op.notice = phoneText("Couldn’t open the pull request.")
            }
            pullLink(pr.url)?.let { url -> TextButton({ copyMessage(context, url, false) }, Modifier.testTag("pr-copy")) { Text(phoneText("Copy link")) } }
            if (pr.linked) TextButton(enabled = !op.busy, onClick = { op.run { code.unlinkPr(id, pr.url); revision++ } }) { Text(phoneText("Unlink #{0}", pr.number)) }
        }
        if (overview.canCreate) TextButton(enabled = !op.busy, onClick = { writing = true }) { Text(phoneText("Create pull request")) }
        if (overview.prs.isNotEmpty()) TextButton({ revision++ }) { Text(phoneText("Refresh checks")) }
        if (writing) {
            var title by remember { mutableStateOf("") }
            var body by remember { mutableStateOf("") }
            var draft by remember { mutableStateOf(false) }
            var base by remember { mutableStateOf(overview.base.orEmpty()) }
            KeptField(fields[0], title, { title = it }, closes = false)
            KeptField(fields[1], body, { body = it }, closes = false)
            KeptField(fields[2], base, { base = it }, closes = false, base = overview.base.orEmpty(), label = phoneText("Base branch"))
            CodeField(phoneText("Title from commits if blank"), title, "pr-title") { title = it }
            CodeField(phoneText("Description"), body, "pr-body", false) { body = it }
            CodeField(phoneText("Base branch"), base, "pr-base") { base = it }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(draft, { draft = it }); Text(phoneText("Draft"))
            }
            CodeNote(phoneText("Push this branch and open a pull request on GitHub. Uncommitted files stay out."))
            Button(enabled = !op.busy && title.length <= 300 && body.length <= 20000 && base.length <= 256, onClick = {
                op.run(phoneText("Creation wasn’t confirmed. Check GitHub before trying again.")) {
                    val pr = code.createPr(id, title.trim().ifEmpty { null }, body.ifBlank { null }, base.trim().ifEmpty { null }, draft)
                    op.notice = phoneText("Created #{0}", pr.number)
                    writing = false
                    forget()
                    revision++
                }
            }) { Text(if (draft) phoneText("Push and create draft") else phoneText("Push and create pull request")) }
            TextButton({ writing = false; forget() }, enabled = !op.busy) { Text(phoneText("Cancel")) }
        }
    }
}

@Composable
internal fun TurnChanges(model: ConversationModel, message: ChatMessage) {
    val session = model.currentSession ?: return
    if (session.chat || session.sideOf != null || message.role != MessageRole.agent) return
    val calls = remember(model.messages, message.id) {
        val end = model.messages.indexOfFirst { it.id == message.id }
        if (end < 0) emptyList() else model.messages.subList(0, end).asReversed().takeWhile { it.role != MessageRole.user }
            .mapNotNull { it.action?.callId }.distinct().asReversed()
    }
    if (calls.isEmpty()) return
    var open by remember { mutableStateOf(false) }
    TextButton({ open = true }) { Text(phoneText("Changes in this turn")) }
    if (open) BottomSheet(phoneText("Changes in this turn"), "turn-changes", { open = false }) {
        CodeRead(calls, { calls.chunked(500).map { model.engine.code.turnChanges(session.id, it) } }) { pages ->
            val files = pages.flatMap { it.files }
            pages.mapNotNull { it.notice }.distinct().forEach { CodeNote(it) }
            if (files.isEmpty()) CodeNote(phoneText("No saved edits for this turn."))
            files.forEach { change ->
                var expanded by remember(change) { mutableStateOf(false) }
                SheetRow(change.path, "+${change.added}   −${change.removed}", expanded, "turn-patch") { expanded = !expanded }
                if (expanded) Box(Modifier.fillMaxWidth().heightIn(max = 360.dp)) { Column { PatchView(change) } }
            }
        }
    }
}
