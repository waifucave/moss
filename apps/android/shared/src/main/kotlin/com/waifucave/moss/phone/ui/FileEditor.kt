package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.FileEdit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** A text file being changed, in its colours, with Save. A file that changed on the environment meanwhile is asked about, never written over unseen. */
@Composable
internal fun FileEditor(edit: FileEdit, /** A card asks the person about this save: goes to it, the words kept. */ answer: (() -> Unit)? = null,
                        /** Goes away from the file while it is being saved, which goes on. */ away: () -> Unit = {}, done: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val look = LocalCodeAppearance.current
    var leaving by remember(edit) { mutableStateOf(false) }
    val may = edit.dirty && !edit.saving && !edit.tooLarge
    fun save() { if (may) edit.saveNow() }
    Column(Modifier.fillMaxSize().imePadding()) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            // What is on its way can't be called back: nothing is asked then.
            TextButton({ if (edit.saving) away() else if (edit.dirty) leaving = true else done() }, Modifier.testTag("edit-close")) {
                Text(phoneText(if (edit.dirty && !edit.saving) "Cancel" else "Close")) }
            Text(if (edit.dirty) phoneText("Unsaved changes") else "", style = MossType.footnote, color = c.secondary, modifier = Modifier.weight(1f).padding(horizontal = 8.dp))
            Button(::save, enabled = may, modifier = Modifier.testTag("edit-save")) { Text(phoneText("Save")) }
        }
        if (edit.saving) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (answer != null && (edit.saving || edit.unanswered)) Row(verticalAlignment = Alignment.CenterVertically) {
            Text(phoneText("This save waits for your answer."), style = MossType.footnote, color = c.secondary, modifier = Modifier.weight(1f).padding(horizontal = 8.dp).testTag("edit-waits"))
            TextButton(answer, Modifier.testTag("edit-answer")) { Text(phoneText("Show")) }
        } else if (edit.unanswered) CodeNote(phoneText("No answer came yet: this save may still wait for yours. Your changes are still here."))
        if (edit.failed) CodeNote(phoneText("The environment didn’t confirm the save. Your changes are still here."))
        edit.refused?.let { CodeNote(phoneText(it)) }
        if (edit.tooLarge) CodeNote(phoneText("This file is too large to save from here."))
        val language = edit.path.substringAfterLast('.', "")
        val colours = remember(language, c, look) {
            VisualTransformation { words -> TransformedText(CodeColours.coloured(words.text, language, c.dark, c.secondary, look?.theme ?: "theme"), OffsetMapping.Identity) }
        }
        Box(Modifier.weight(1f).fillMaxWidth().padding(vertical = 8.dp).clip(RoundedCornerShape(12.dp)).background(c.code)
            .verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState())) {
            BasicTextField(edit.value, { edit.value = it }, textStyle = MossType.footnote.copy(fontFamily = look?.font ?: FontFamily.Monospace, color = c.text),
                cursorBrush = SolidColor(c.text), visualTransformation = colours,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Text),
                modifier = Modifier.widthIn(min = 320.dp).padding(12.dp).testTag("file-editor").semantics { contentDescription = phoneText("File text") }.onPreviewKeyEvent { e ->
                    val k = e.nativeKeyEvent
                    if (k.keyCode != android.view.KeyEvent.KEYCODE_S || !(k.isCtrlPressed || k.isMetaPressed) || k.isAltPressed) return@onPreviewKeyEvent false
                    if (e.type == KeyEventType.KeyDown && k.repeatCount == 0) save()
                    true
                })
        }
    }
    edit.clash?.let { said ->
        AlertDialog(onDismissRequest = { edit.clash = null }, modifier = Modifier.testTag("edit-clash"),
            title = { Text(phoneText(if (said.gone) "This file isn’t there any more" else "This file changed since you opened it")) },
            text = { Text(phoneText("Your changes aren’t saved yet.")) },
            confirmButton = {
                Column(horizontalAlignment = Alignment.End) {
                    TextButton({ edit.clash = null; edit.saveNow(replace = true) }, Modifier.testTag("clash-replace")) {
                        Text(phoneText(if (said.gone) "Save it again" else "Replace with mine"), color = if (said.gone) c.text else c.destructive) }
                    if (!said.gone) TextButton({ scope.launch { edit.reload() } }, Modifier.testTag("clash-load")) { Text(phoneText("Drop mine and load the new one"), color = c.destructive) }
                    TextButton({ edit.clash = null }) { Text(phoneText("Keep editing")) }
                }
            })
    }
    if (leaving) UnsavedFile(edit, scope, { leaving = false }) { leaving = false; done() }
}

/**
 * Asked before a file with unsaved words is left. [then]: it may be left now. [here]: ends when the file isn't the one on the screen any more, so that a
 * save that ends later leads nowhere.
 */
@Composable
internal fun UnsavedFile(edit: FileEdit, here: CoroutineScope, stay: () -> Unit, then: () -> Unit) {
    val c = MossTheme.colors
    AlertDialog(onDismissRequest = stay, modifier = Modifier.testTag("edit-unsaved"), title = { Text(phoneText("Save your changes to {0}?", edit.path.substringAfterLast('/'))) },
        confirmButton = {
            Column(horizontalAlignment = Alignment.End) {
                // The file stands there until it is saved: one that didn't go through, or waits for a card, says so over it.
                TextButton({
                    stay()
                    // What was typed while it was saved isn't saved: then the file stays.
                    val save = edit.saveNow()
                    here.launch { if (save.await() && !edit.dirty) then() }
                }, enabled = !edit.saving && !edit.tooLarge) { Text(phoneText("Save")) }
                TextButton(then, Modifier.testTag("edit-drop")) { Text(phoneText("Don’t save"), color = c.destructive) }
                TextButton(stay) { Text(phoneText("Keep editing")) }
            }
        })
}
