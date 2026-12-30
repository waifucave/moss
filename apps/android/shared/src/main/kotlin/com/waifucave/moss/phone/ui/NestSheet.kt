package com.waifucave.moss.phone.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.SessionRow

/** Puts a session under another one: the sessions it can stand under ([places]), each with its folder, and a search over both. [under]: where it stands now. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NestSheet(places: List<SessionRow>, under: String?, close: () -> Unit, pick: (String) -> Unit) {
    val c = MossTheme.colors
    var query by remember { mutableStateOf("") }
    val words = query.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
    val found = places.filter { row -> "${row.title ?: row.untitled} ${row.project}".lowercase().let { own -> words.all { it in own } } }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = c.card) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).testTag("nest-sheet")) {
            Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(phoneText("Nest under"), style = MossType.title, color = c.text, modifier = Modifier.weight(1f).semantics { heading() })
                TextButton(onClick = close) { Text(phoneText("Done"), color = c.text) }
            }
            SheetSearch(query, phoneText("Search sessions"), "nest-search") { query = it }
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(bottom = 24.dp)) {
                if (found.isEmpty()) item { Text(phoneText("No session matches."), style = MossType.line, color = c.secondary, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) }
                items(found, key = { it.id }) { row ->
                    Row(
                        Modifier.fillMaxWidth().clickable(role = Role.Button) { pick(row.id) }.semantics(mergeDescendants = true) { selected = row.id == under }
                            .testTag("nest-under-" + row.id).heightIn(min = 48.dp).padding(horizontal = 20.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        NameText(row.title ?: row.untitled, MossType.line, c.text, Modifier.weight(1f))
                        FadingText(row.project.ifBlank { phoneText("No folder") }, style = MossType.line, color = c.secondary, maxLines = 1)
                        if (row.id == under) Icon(MossIcon.Check.vector, null, tint = c.text, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }
}
