package com.waifucave.moss.phone.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import android.text.InputType
import android.text.method.PasswordTransformationMethod
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.DialogWindowProvider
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

/** The private fields on screen, by window: the last to go takes the protection with it. */
private val secureHolds = java.util.WeakHashMap<android.view.Window, Int>()

/** Do not create the native input until its window (including a sheet over the activity) has screenshot protection. */
@Composable
internal fun secureEntryWindow(needed: Boolean): Boolean {
    if (!needed) return false
    val view = LocalView.current
    val window = (view.parent as? DialogWindowProvider)?.window ?: view.context.activity()?.window ?: return false
    var ready by remember(window) { mutableStateOf(false) }
    DisposableEffect(window) {
        val flag = WindowManager.LayoutParams.FLAG_SECURE
        val held = secureHolds[window] ?: 0
        // Somebody else keeps it secure: it stays theirs.
        val others = held == 0 && window.attributes.flags and flag != 0
        if (!others) { secureHolds[window] = held + 1; if (held == 0) window.addFlags(flag) }
        ready = window.attributes.flags and flag != 0
        onDispose {
            if (!others) { val left = (secureHolds[window] ?: 1) - 1; secureHolds[window] = left; if (left == 0) window.clearFlags(flag) }
        }
    }
    return ready
}

/** No Compose text state, view hierarchy state, autofill, clipboard export or learning. A key made on a maker's page can be pasted in, as on the iPhone. */
internal class PrivateField(context: Context, label: String = phoneText("Private value")) : EditText(context) {
    init {
        isSaveEnabled = false
        isSaveFromParentEnabled = false
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        if (Build.VERSION.SDK_INT >= 30) importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
        setSingleLine(true)
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or EditorInfo.IME_FLAG_NO_EXTRACT_UI
        filterTouchesWhenObscured = true
        hint = label
    }
    override fun onTextContextMenuItem(id: Int) = (id == android.R.id.paste || id == android.R.id.pasteAsPlainText) && super.onTextContextMenuItem(android.R.id.pasteAsPlainText)
    override fun onDragEvent(event: android.view.DragEvent) = false
    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        if (!hasWindowFocus) wipe()
        super.onWindowFocusChanged(hasWindowFocus)
    }
    var revealed by mutableStateOf(false)
        private set
    fun reveal(show: Boolean) {
        if (show == revealed) return
        val cursor = selectionEnd
        // Change only the drawing. The keyboard still sees a password, even while the person reads it.
        transformationMethod = if (show) null else PasswordTransformationMethod.getInstance()
        if (cursor >= 0) setSelection(cursor.coerceAtMost(length()))
        revealed = show
    }
    fun wipe() { reveal(false); setText(""); clearFocus() }
    fun take(): String? {
        val value = text?.takeIf { it.length in 1..8192 }?.toString()
        wipe()
        return value
    }
}

internal fun View.hasPrivateFocus() = rootView.findFocus() is PrivateField

internal class FieldSlot { var field by mutableStateOf<PrivateField?>(null) }

/** The private field in Settings and on unlock cards. Only the native input holds what is typed. */
@Composable
internal fun PrivateKeyField(slot: FieldSlot, label: String, hint: String, modifier: Modifier = Modifier, showPassword: Boolean = false, enabled: Boolean = true) {
    val c = MossTheme.colors
    val active = secureEntryWindow(true) && inFront()
    DisposableEffect(slot) { onDispose { slot.field?.wipe(); slot.field = null } }
    // The light message box itself wears softButton. Give its field the same contrast on either ground.
    val fill = if (showPassword) c.text.copy(alpha = 0.07f) else c.softButton
    Row(modifier.heightIn(min = 44.dp).background(fill, RoundedCornerShape(10.dp)), verticalAlignment = Alignment.CenterVertically) {
        if (active) AndroidView(factory = { context ->
            PrivateField(context, hint).also { it.background = null; it.textSize = 16f; it.typeface = android.graphics.Typeface.DEFAULT; it.contentDescription = label; slot.field = it }
        }, modifier = Modifier.weight(1f).padding(horizontal = 6.dp).testTag("private-field"), onReset = null, onRelease = { it.wipe(); if (slot.field === it) slot.field = null },
            update = { it.isEnabled = enabled; it.setTextColor(c.text.toArgb()); it.setHintTextColor(c.secondary.toArgb()) })
        if (showPassword && active) {
            val field = slot.field
            val shown = field?.revealed == true
            IconButton(onClick = { field?.reveal(!shown) }, enabled = enabled && field != null) {
                Icon(if (shown) MossIcon.EyeOff.vector else MossIcon.Eye.vector, if (shown) phoneText("Hide password") else phoneText("Show password"), tint = c.quiet)
            }
        }
    }
}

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
            Text(phoneText("Private request from {0}", bot), style = MossType.name, color = c.text)
            if (later) {
                TextButton(onClick = { later = false }) { Text(phoneText("Enter privately")) }
            } else {
                Text((if (prompt.replacing) phoneText("Replace ") else phoneText("Save ")) + prompt.name, style = MossType.title)
                Text(prompt.purpose, modifier = Modifier.heightIn(max = 132.dp).verticalScroll(rememberScrollState()))
                Text(phoneText("Save directly to your environment’s keychain. The value stays out of chat and the model never sees it."),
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
                            if (value == null) error = phoneText("Enter a value up to 8,192 characters.")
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
                                            error = phoneText("Couldn’t confirm the save. Check the environment before trying again.")
                                            scope.launch { requests.refresh() }
                                        }
                                    }
                                }
                            }
                        }) { Text(phoneText("Save")) }
                        OutlinedButton(onClick = { slot.field?.wipe(); error = null; later = true }) { Text(phoneText("Not now")) }
                    }
                }
            }
        }
    }
}
