package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.FoldersModel
import kotlinx.coroutines.launch

/** The folders a session or chat works in beside its own: the ones it has, each to take back, and the ones to give it. */
@Composable
internal fun FoldersSheet(folders: () -> FoldersModel, close: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val model = remember { folders() }
    LaunchedEffect(model) { model.load() }
    val kind = if (model.row.chat) phoneText("chat") else phoneText("session")
    @Composable fun title(words: String) = Text(words, style = MossType.name, color = c.text, modifier = Modifier.semantics { heading() })
    @Composable fun quiet(words: String, tag: String = "") = Text(words, style = MossType.footnote, color = c.secondary, modifier = Modifier.testTag(tag))
    BottomSheet(phoneText("Folders"), "folders-sheet", close) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val given = model.given
            if (given == null) { CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally), color = c.secondary); return@Column }
            if (given.isNotEmpty()) {
                title(phoneText("In this {0}", kind))
                given.forEach { path ->
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Icon(MossIcon.Folder.vector, null, tint = c.text, modifier = Modifier.size(22.dp))
                        FadingText(Sealed.visible(FoldersModel.words(path)), MossType.body, c.text, maxLines = 2, modifier = Modifier.weight(1f))
                        TextButton({ scope.launch { model.remove(path) } }, enabled = !model.busy, modifier = Modifier.semantics { contentDescription = phoneText("Remove {0}", FoldersModel.words(path)) }) {
                            Text(phoneText("Remove"), color = c.secondary)
                        }
                    }
                }
                quiet(phoneText("The {0} reads and changes the files in them. Removing one leaves the folder as it is.", kind))
            }
            title(phoneText("Add a folder on {0}", model.row.computer))
            SheetGroup {
                model.offered.forEach { path ->
                    SheetRow(Sealed.visible(FoldersModel.words(path)), null, false, "folder-add", MossIcon.Folder.vector, enabled = !model.busy, adds = true) { scope.launch { model.add(path) } }
                }
                // One more quiet row, to type a folder that isn't offered.
                TextField(model.typed, { model.typed = it }, Modifier.fillMaxWidth().testTag("folder-path"), placeholder = { Text(phoneText("Folder path")) }, singleLine = true,
                    textStyle = MossType.body,
                    trailingIcon = { if (model.typed.isNotBlank()) TextButton({ scope.launch { model.addTyped() } }, enabled = !model.busy) { Text(phoneText("Add"), color = c.text) } },
                    colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
                        focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
                        focusedPlaceholderColor = c.secondary, unfocusedPlaceholderColor = c.secondary, focusedTextColor = c.text, unfocusedTextColor = c.text, cursorColor = c.text))
            }
            model.refused?.let { quiet(it, "folder-refused") }
        }
    }
}
