package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.BotInstructionsModel
import kotlinx.coroutines.launch

/** The Instructions tab of a bot's settings: what it should do, as the environment holds it now, edited in place. */
@Composable
internal fun BotInstructions(name: String, model: BotInstructionsModel) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    LaunchedEffect(model) { model.load() }
    Column(Modifier.fillMaxWidth().imePadding().padding(24.dp)) {
        if (model.saved == null && model.note == null) Loading { model.load() }
        else if (model.saved == null) TextButton(onClick = { scope.launch { model.load() } }) { Text(phoneText("Try again"), color = c.text) }
        if (model.saved != null) {
            // (By the bot and its environment: two bots may have one name.)
            KeptField("instructions/${model.computer.orEmpty()}/${model.bot}", model.draft, { model.draft = it }, of = model, base = model.saved.orEmpty(), label = phoneText("Instructions"))
            OutlinedTextField(
                model.draft, { model.draft = it }, label = { Text(phoneText("What should {0} do?", name)) }, minLines = 6, maxLines = 20, enabled = !model.saving,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                modifier = Modifier.fillMaxWidth().testTag("bot-instructions"),
                colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = c.text, unfocusedBorderColor = c.stroke, cursorColor = c.text, focusedLabelColor = c.text),
            )
        }
        Text(model.note?.let { phoneText(it) } ?: if (model.saved != null) phoneText("{0} follows this from the next message.", name) else "", style = MossType.footnote, color = c.secondary,
            modifier = Modifier.padding(start = 4.dp, top = 6.dp, bottom = 16.dp))
        if (model.saved != null) Button(onClick = { scope.launch { model.save() } }, enabled = model.changed && !model.saving,
            colors = ButtonDefaults.buttonColors(containerColor = c.text, contentColor = c.background), modifier = Modifier.fillMaxWidth().height(52.dp)) { Text(phoneText("Save instructions")) }
    }
}

/** Leaving with words that aren't saved: they are never dropped without a question. */
@Composable
internal fun AskToSave(name: String, save: () -> Unit, leave: () -> Unit, stay: () -> Unit) {
    val c = MossTheme.colors
    AlertDialog(
        onDismissRequest = stay, containerColor = c.card,
        title = { Text(phoneText("Save what {0} should do?", name), style = MossType.title, color = c.text) },
        confirmButton = { TextButton(onClick = save) { Text(phoneText("Save"), color = c.text) } },
        dismissButton = { TextButton(onClick = leave) { Text(phoneText("Don’t save"), color = c.text) } },
    )
}
