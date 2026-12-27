package com.waifucave.moss.phone.ui.openui

import com.waifucave.moss.phone.ui.phoneText

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.openui.annotations.OpenUIComponent
import com.openui.annotations.OpenUIName
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType
import androidx.compose.ui.semantics.*
import kotlinx.coroutines.launch
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontFamily
import com.openui.lang.OpenUIValue

@Composable
internal fun CodeInput(label: String, text: String, lines: Int = 1, code: Boolean = false, change: (String) -> Unit) {
    OutlinedTextField(text, change, label = { Text(label) }, modifier = Modifier.fillMaxWidth(),
        singleLine = lines == 1, minLines = lines, maxLines = if (lines == 1) 1 else 10,
        colors = fieldColors(), enabled = !LocalVisualBlock.current.live,
        textStyle = MossType.body.copy(color = MossTheme.colors.text, fontFamily = if (code) FontFamily.Monospace else MossType.body.fontFamily))
}

@Composable
internal fun CodeAsk(label: String, message: String) {
    val block = LocalVisualBlock.current
    FilledTonalButton(onClick = { block.plain(message) }, enabled = block.pressable(message)) { Text(label) }
}

@Composable
internal fun CodeLink(url: String?, label: String = phoneText("Source")) {
    val safe = VisualLinks.safe(url) ?: return
    val uri = android.net.Uri.parse(safe)
    val host = uri.host ?: return
    if (uri.userInfo != null) return
    val handler = LocalUriHandler.current
    TextButton(onClick = { runCatching { handler.openUri(safe) } }, enabled = !LocalVisualBlock.current.live) { Text("$label · $host") }
}

@Composable
internal fun CodeGroup(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
}

@OpenUIName("Badge")
@OpenUIComponent
@Composable
fun CwBadge(label: String) {
    Surface(shape = MaterialTheme.shapes.large, color = MossTheme.colors.softButton) {
        Text(label, color = MossTheme.colors.text, style = MossType.footnote, modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
    }
}

@OpenUIName("Help")
@OpenUIComponent
@Composable
fun CwHelp(label: String, detail: String) {
    var open by remember { mutableStateOf(false) }
    TextButton(onClick = { open = !open }, enabled = !LocalVisualBlock.current.live) { Text((if (open) "− " else "+ ") + label) }
    if (open) Text(visualInlineText(detail), color = MossTheme.colors.text)
}

@OpenUIName("Checklist")
@OpenUIComponent
@Composable
fun CwChecklist(steps: List<String>, done: List<String>? = null) {
    val changes = remember(steps) { mutableStateMapOf<Int, Boolean>() }
    fun checked(i: Int) = changes[i] ?: (steps[i] in done.orEmpty())
    val count = steps.indices.count(::checked)
    CodeGroup {
        if (steps.isEmpty()) Text(phoneText("No steps yet")) else {
            Text(phoneText("{0} of {1}", count, steps.size), style = MossType.footnote)
            LinearProgressIndicator(progress = { count.toFloat() / steps.size }, modifier = Modifier.fillMaxWidth(), color = MossTheme.colors.text)
            steps.forEachIndexed { i, step ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked(i), onCheckedChange = { changes[i] = it }, enabled = !LocalVisualBlock.current.live,
                        modifier = Modifier.semantics { contentDescription = step })
                    Text(step)
                }
            }
        }
    }
}

@Composable
private fun CopyAction(text: String) {
    val context = LocalContext.current
    var notice by remember(text) { mutableStateOf("") }
    OutlinedButton(enabled = !LocalVisualBlock.current.live && text.isNotEmpty(), onClick = {
        notice = runCatching {
            context.getSystemService(android.content.ClipboardManager::class.java)!!.setPrimaryClip(android.content.ClipData.newPlainText("Text", text))
            phoneText("Copied")
        }.getOrDefault(phoneText("Select manually"))
    }) { Text(notice.ifEmpty { phoneText("Copy") }) }
}

@OpenUIName("Copy")
@OpenUIComponent
@Composable
fun CwCopy(text: String) {
    CodeGroup { SelectionContainer { Text(text) }; CopyAction(text) }
}

@OpenUIName("Draft")
@OpenUIComponent
@Composable
fun CwDraft(kind: String, title: String, body: String, recipient: String? = null) {
    var draft by remember(body) { mutableStateOf(body) }
    var subject by remember(title) { mutableStateOf(title) }
    var to by remember(recipient) { mutableStateOf(recipient.orEmpty()) }
    val email = kind == "email"
    val code = kind == "code"
    CodeGroup {
        if (email) {
            CodeInput(phoneText("To"), to) { to = it }
            CodeInput(phoneText("Subject"), subject) { subject = it }
        } else Text(title, style = MossType.title)
        CodeInput(if (code) "Code" else phoneText("Draft"), draft, 4, code) { draft = it }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CopyAction(if (email) "To: $to\nSubject: $subject\n\n$draft" else draft)
            if (code) CodeAsk(phoneText("Ask to run"), if (draft.isBlank()) "" else "Run this code:\n$draft")
        }
        if (!email) {
            var show by remember { mutableStateOf(false) }
            TextButton(enabled = !LocalVisualBlock.current.live, onClick = { show = !show }) { Text(phoneText("Preview")) }
            if (show) {
                if (code) Text(draft, fontFamily = FontFamily.Monospace) else Text(visualInlineText(draft))
            }
        }
    }
}

@Composable
internal fun CodeCarousel(count: Int, slide: @Composable (Int) -> Unit) {
    if (count < 2) {
        if (count == 1) slide(0)
        return
    }
    val pager = rememberPagerState(pageCount = { count })
    val scope = rememberCoroutineScope()
    HorizontalPager(state = pager, userScrollEnabled = !LocalVisualBlock.current.live, modifier = Modifier.fillMaxWidth()) { i -> slide(i) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(enabled = !LocalVisualBlock.current.live && pager.currentPage > 0, onClick = { scope.launch { pager.scrollToPage(pager.currentPage - 1) } }) { Text(phoneText("Previous")) }
        Text("${pager.currentPage + 1} / $count", style = MossType.footnote)
        TextButton(enabled = !LocalVisualBlock.current.live && pager.currentPage < count - 1, onClick = { scope.launch { pager.scrollToPage(pager.currentPage + 1) } }) { Text(phoneText("Next")) }
    }
}

@OpenUIName("Explorer")
@OpenUIComponent
@Composable
fun CwExplorer(title: String, items: List<CwItem>, mode: String? = null) {
    var search by remember { mutableStateOf("") }
    var group by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf<Int?>(null) }
    val groups = items.mapNotNull { it.group }.distinct()
    val shown = items.indices.filter { i ->
        val item = items[i]
        (group.isEmpty() || item.group == group) && listOfNotNull(item.title, item.summary, item.detail).joinToString(" ").contains(search.trim(), true)
    }
    @Composable fun Result(i: Int) {
        val item = items[i]
        CodeGroup {
            if (mode == "grid") FilterChip(selected == i, onClick = { selected = i }, label = { Text(item.title) }, enabled = !LocalVisualBlock.current.live)
            else Text(item.title, style = MossType.title)
            Text(item.summary)
            item.detail?.let { CwHelp(phoneText("Details"), it) }
            CodeLink(item.url)
        }
    }
    CodeGroup {
        Text(title, style = MossType.title)
        if (mode != "carousel") {
            CodeInput(phoneText("Search"), search) { search = it }
            if (groups.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                groups.forEach { g -> FilterChip(group == g, enabled = !LocalVisualBlock.current.live, onClick = { group = if (group == g) "" else g }, label = { Text(g) }) }
            }
        }
        when {
            shown.isEmpty() -> Text(phoneText("No matches"))
            mode == "carousel" -> CodeCarousel(shown.size) { Result(shown[it]) }
            mode == "grid" -> shown.chunked(2).forEach { pair ->
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) { pair.forEach { i -> Box(Modifier.weight(1f)) { Result(i) } } }
            }
            else -> shown.forEach { i -> key(i) { Result(i); HorizontalDivider(color = MossTheme.colors.stroke) } }
        }
        selected?.let { items.getOrNull(it) }?.let { Text(phoneText("Selected · {0}", it.title)) }
    }
}

@OpenUIName("DataTable")
@OpenUIComponent
@Composable
fun CwDataTable(headers: List<String>, rows: List<List<OpenUIValue>>) {
    var query by remember { mutableStateOf("") }
    var column by remember { mutableIntStateOf(-1) }
    var ascending by remember { mutableStateOf(true) }
    val filtered = rows.filter { r -> r.joinToString(" ") { VisualWords.of(it) }.contains(query.trim(), true) }
    val sorted = if (column < 0) filtered else filtered.sortedWith { a,b ->
        val x = VisualWords.of(a.getOrNull(column))
        val y = VisualWords.of(b.getOrNull(column))
        val n = x.toDoubleOrNull()
        val m = y.toDoubleOrNull()
        if (x.isEmpty() || y.isEmpty()) x.isEmpty().compareTo(y.isEmpty())
        else (if (n != null && m != null) n.compareTo(m) else x.compareTo(y)) * (if (ascending) 1 else -1)
    }
    CodeGroup {
        CodeInput(phoneText("Filter rows"), query) { query = it }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            headers.forEachIndexed { i,h ->
                FilterChip(column == i, enabled = !LocalVisualBlock.current.live, onClick = { ascending = column != i || !ascending; column = i },
                    label = { Text(h + if (column != i) "" else if (ascending) " ↑" else " ↓") })
            }
        }
        if (sorted.isEmpty()) Text(phoneText("No matches")) else VaTable(headers, sorted.map { r ->
            headers.indices.map { i -> r.getOrNull(i)?.takeIf { VisualWords.of(it).isNotEmpty() } ?: OpenUIValue.of("Unavailable") }
        })
    }
}
