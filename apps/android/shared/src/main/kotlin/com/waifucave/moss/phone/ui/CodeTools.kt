package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.semantics.*
import kotlinx.coroutines.CoroutineScope

/** An operation belongs to the sheet that started it. Never replay a write on a refresh or a reconnect. */
internal class SheetOperation(private val scope: CoroutineScope) {
    var busy by mutableStateOf(false)
        private set
    var notice by mutableStateOf<String?>(null)
    fun run(failure: String = phoneText("The environment didn’t confirm the change."), task: suspend () -> Unit) {
        if (busy) return
        busy = true
        notice = null
        scope.launch {
            try { task() }
            catch (e: CancellationException) { throw e }
            catch (e: EnvironmentRefused) { notice = e.words }
            catch (e: SettingsRefused) { notice = e.words }
            catch (_: Exception) { notice = failure }
            finally { busy = false }
        }
    }
}

@Composable
internal fun rememberSheetOperation(): SheetOperation {
    val scope = rememberCoroutineScope()
    return remember(scope) { SheetOperation(scope) }
}

@Composable
internal fun CodeNote(words: String) {
    Text(words, color = MossTheme.colors.secondary, style = MossType.line,
        modifier = Modifier.padding(12.dp).semantics { liveRegion = LiveRegionMode.Polite })
}

@Composable
internal fun SheetOperation.Status() {
    if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
    notice?.let { words ->
        // It stands at the page's top, and what was pressed may be far under it.
        val sight = remember { BringIntoViewRequester() }
        Box(Modifier.bringIntoViewRequester(sight)) { CodeNote(words) }
        LaunchedEffect(words) { withFrameNanos {}; sight.bringIntoView() }
    }
}

@Composable
internal fun CodeField(title: String, value: String, tag: String, single: Boolean = true, change: (String) -> Unit) {
    OutlinedTextField(value, change, singleLine = single, label = { Text(title) },
        modifier = Modifier.fillMaxWidth().padding(8.dp).testTag(tag))
}

/** Reads again only for a new selection, explicit refresh or return to this page. */
@Composable
internal fun <T : Any> CodeRead(key: Any?, load: suspend () -> T, content: @Composable (T) -> Unit) {
    var attempt by remember(key) { mutableIntStateOf(0) }
    var data by remember(key, attempt) { mutableStateOf<T?>(null) }
    var failed by remember(key, attempt) { mutableStateOf(false) }
    LaunchedEffect(key, attempt) {
        try { data = load() }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { failed = true }
    }
    val result = data
    when {
        result != null -> content(result)
        failed -> SheetRow(phoneText("Couldn’t load from this environment"), phoneText("Check the connection and MOSS version. Tap to try again."), false, "code-reload") { attempt++ }
        else -> LinearProgressIndicator(Modifier.fillMaxWidth())
    }
}
