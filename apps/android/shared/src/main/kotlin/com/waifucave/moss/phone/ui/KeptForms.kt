package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.HostDraftStore
import com.waifucave.moss.phone.vm.markOf

/** Where a form's typed words are held: with the unsent messages, for the environment in use. */
internal class KeptForms(private val words: HostDraftStore, private val hostID: String) {
    operator fun get(field: String) = words.form(hostID, field)
    operator fun set(field: String, value: String?) = words.setForm(hostID, field, value)
}

internal val LocalKeptForms = staticCompositionLocalOf<KeptForms?> { null }

/**
 * Keeps what is typed into one field of a form: it is there again when Android ended the app while the form was open (at once
 * or when the form is next opened), and gone once the person leaves the form ([closes]). Only the fields named at a call are
 * kept, and never one that takes a key or a secret. [of] is what holds the field: another one is read into anew. [base] is
 * what the environment holds for it: where that changed meanwhile, the person is told under [label] and chooses.
 */
@Composable
internal fun KeptField(field: String, value: String, restore: (String) -> Unit, closes: Boolean = true, of: Any? = Unit, base: String = "", label: String = "") {
    val kept = LocalKeptForms.current ?: return
    var read by remember(field, of) { mutableStateOf(false) }
    var mine by remember(field, of) { mutableStateOf<String?>(null) }
    LaunchedEffect(field, of) {
        // (Which text it was written over, then the words.)
        val before = kept[field]?.split('\u0001', limit = 2)?.takeIf { it.size == 2 }
        when {
            before == null -> read = true
            before[0] == markOf(base) -> { restore(before[1]); read = true }
            before[1] == base -> read = true
            else -> mine = before[1]
        }
    }
    // (Read here, not inside the effect: a field whose words never change is written too, once what was kept is read.)
    val ready = read
    SideEffect { if (ready) kept[field] = value.takeIf { it.isNotEmpty() && it != base }?.let { markOf(base) + "\u0001" + it } }
    if (closes) DisposableEffect(field) { onDispose { kept[field] = null } }
    mine?.let { words ->
        val c = MossTheme.colors
        AlertDialog(
            // (Nothing is chosen by tapping beside it: one of the two is the person's words.)
            onDismissRequest = {},
            title = { Text(phoneText("Changed on your environment")) },
            text = {
                Column(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState())) {
                    Text(phoneText("{0} was changed on your environment in the meantime. Keep what you wrote, or use what is there now?", label))
                    Spacer(Modifier.height(12.dp))
                    Text(words, color = c.secondary)
                }
            },
            confirmButton = { TextButton(onClick = { restore(words); mine = null; read = true }) { Text(phoneText("Keep mine"), color = c.text) } },
            dismissButton = { TextButton(onClick = { mine = null; read = true }) { Text(phoneText("Use what is there"), color = c.text) } },
            containerColor = c.card,
        )
    }
}
