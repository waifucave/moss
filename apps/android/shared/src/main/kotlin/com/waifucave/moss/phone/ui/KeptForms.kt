package com.waifucave.moss.phone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import com.waifucave.moss.phone.vm.HostDraftStore

/** Where a form's typed words are held: with the unsent messages, for the environment in use. */
internal class KeptForms(private val words: HostDraftStore, private val hostID: String) {
    operator fun get(field: String) = words.form(hostID, field)
    operator fun set(field: String, value: String?) = words.setForm(hostID, field, value)
}

internal val LocalKeptForms = staticCompositionLocalOf<KeptForms?> { null }

/**
 * Keeps what is typed into one field of a form: it is there again when Android ended the app while the form was open (at once
 * or when the form is next opened), and gone once the person leaves the form ([closes]). Only the fields named at a call are
 * kept, and never one that takes a key or a secret. [of] is what holds the field: another one is read into anew.
 */
@Composable
internal fun KeptField(field: String, value: String, restore: (String) -> Unit, closes: Boolean = true, of: Any? = Unit) {
    val kept = LocalKeptForms.current ?: return
    var read by remember(field, of) { mutableStateOf(false) }
    LaunchedEffect(field, of) {
        kept[field]?.let(restore)
        read = true
    }
    // (Read here, not inside the effect: a field whose words never change is written too, once what was kept is read.)
    val ready = read
    SideEffect { if (ready) kept[field] = value.ifEmpty { null } }
    if (closes) DisposableEffect(field) { onDispose { kept[field] = null } }
}
