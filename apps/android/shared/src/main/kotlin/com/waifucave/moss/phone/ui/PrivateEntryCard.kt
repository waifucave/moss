package com.waifucave.moss.phone.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import android.text.InputType
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.SecretPrompt
import com.waifucave.moss.phone.vm.PrivateRequests
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal val LocalPrivateRequests = compositionLocalOf<PrivateRequests?> { null }
internal val LocalEntryCovered = compositionLocalOf { false }

private tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

/** Do not create the native input until the activity window has screenshot protection. */
@Composable
internal fun secureEntryWindow(needed: Boolean): Boolean {
    if (!needed) return false
    val window = LocalView.current.context.activity()?.window ?: return false
    var ready by remember(window) { mutableStateOf(false) }
    DisposableEffect(window) {
        val flag = WindowManager.LayoutParams.FLAG_SECURE
        val alreadySecure = window.attributes.flags and flag != 0
        if (!alreadySecure) window.addFlags(flag)
        ready = window.attributes.flags and flag != 0
        onDispose { if (!alreadySecure) window.clearFlags(flag) }
    }
    return ready
}

/** No Compose text state, view hierarchy state, autofill, clipboard export or learning. */
private class PrivateField(context: Context) : EditText(context) {
    init {
        isSaveEnabled = false
        isSaveFromParentEnabled = false
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        if (Build.VERSION.SDK_INT >= 30) importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
        setSingleLine(true)
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or EditorInfo.IME_FLAG_NO_EXTRACT_UI
        isLongClickable = false
        filterTouchesWhenObscured = true
        hint = "Private value"
    }
    override fun onTextContextMenuItem(id: Int) = false
    override fun onDragEvent(event: android.view.DragEvent) = false
    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        if (!hasWindowFocus) wipe()
        super.onWindowFocusChanged(hasWindowFocus)
    }
    fun wipe() { text?.clear(); clearFocus() }
    fun take(): String? {
        val value = text?.takeIf { it.length in 1..8192 }?.toString()
        wipe()
        return value
    }
}

internal fun View.hasPrivateFocus() = rootView.findFocus() is PrivateField

private class FieldSlot { var field: PrivateField? = null }

@Composable
internal fun PrivateEntryCard(prompt: SecretPrompt, bot: String, client: EngineClient, requests: PrivateRequests, secure: Boolean) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val slot = remember(prompt) { FieldSlot() }
    val active = secure && inFront() && !LocalEntryCovered.current
    var later by remember(prompt) { mutableStateOf(false) }
    var busy by remember(prompt) { mutableStateOf(false) }
    var error by remember(prompt) { mutableStateOf<String?>(null) }
    DisposableEffect(slot) { onDispose { slot.field?.wipe(); slot.field = null } }
    Surface(Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("private-entry-card"),
        shape = RoundedCornerShape(20.dp), color = c.botBubble) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Private request from $bot", style = MossType.name, color = c.text)
            if (later) {
                TextButton(onClick = { later = false }) { Text("Enter privately") }
            } else {
                Text((if (prompt.replacing) "Replace " else "Save ") + prompt.name, style = MossType.title)
                Text(prompt.purpose, modifier = Modifier.heightIn(max = 132.dp).verticalScroll(rememberScrollState()))
                Text("Save directly to your environment’s keychain. The value stays out of chat and the model never sees it.",
                    style = MossType.footnote, color = c.secondary)
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                else {
                    if (active) AndroidView(factory = { context ->
                        PrivateField(context).also { slot.field = it }
                    }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("private-field"),
                        onReset = null, onRelease = { it.wipe(); if (slot.field === it) slot.field = null },
                        update = { it.setTextColor(c.text.toArgb()); it.setHintTextColor(c.secondary.toArgb()) })
                    error?.let { Text(it, color = c.destructive, style = MossType.footnote) }
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Button(enabled = active, onClick = {
                            val value = slot.field?.take()
                            if (value == null) error = "Enter a value up to 8,192 characters."
                            else if (requests.begin(prompt)) {
                                busy = true
                                error = null
                                scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) {
                                    var saved = false
                                    try { saved = client.submitSecret(prompt, value) }
                                    catch (e: CancellationException) { throw e }
                                    catch (_: Exception) { /* Never display a remote error body. */ }
                                    finally {
                                        requests.finish(prompt, saved)
                                        busy = false
                                        if (!saved) {
                                            error = "Couldn’t confirm the save. Check the environment before trying again."
                                            scope.launch { requests.refresh() }
                                        }
                                    }
                                }
                            }
                        }) { Text("Save") }
                        OutlinedButton(onClick = { slot.field?.wipe(); error = null; later = true }) { Text("Not now") }
                    }
                }
            }
        }
    }
}
