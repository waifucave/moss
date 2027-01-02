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
import androidx.core.widget.doAfterTextChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.clearAndSetSemantics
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
internal fun PrivateEntryCard(prompt: SecretPrompt, accent: String?, client: EngineClient, requests: PrivateRequests, secure: Boolean) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    // By the request alone: it is read again with each link, and what was typed stays in its field.
    val slot = remember(prompt.request) { FieldSlot() }
    val active = secure && inFront() && !LocalEntryCovered.current
    val reached = requests.reached
    var filled by remember(prompt.request) { mutableStateOf(false) }
    var busy by remember(prompt.request) { mutableStateOf(false) }
    var help by remember(prompt.request) { mutableStateOf(false) }
    var error by remember(prompt.request) { mutableStateOf<String?>(null) }
    DisposableEffect(slot) { onDispose { slot.field?.wipe(); slot.field = null } }
    fun answer(save: Boolean) {
        if (!active || busy || !requests.reached || prompt !in requests.pending) return
        val value = if (save) slot.field?.take() ?: run { error = phoneText("Enter a value up to 8,192 characters."); return }
                    else { slot.field?.wipe(); null }
        if (!requests.begin(prompt)) return
        busy = true
        error = null
        scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) {
            var confirmed = false
            try { confirmed = if (value == null) client.refuseSecret(prompt) else client.submitSecret(prompt, value) }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { /* Only a fixed message reaches the card. */ }
            finally {
                requests.finish(prompt, confirmed)
                busy = false
                if (!confirmed) {
                    error = phoneText("Couldn’t confirm your answer. Try again.")
                    requests.ask()
                }
            }
        }
    }
    val width = if (LocalConfiguration.current.smallestScreenWidthDp >= 600) 420.dp else androidx.compose.ui.unit.Dp.Infinity
    val fill = CardPalette.answer(accent, c.dark) ?: c.text
    val title = if (prompt.replacing) phoneText("Replace {0}?", prompt.name) else phoneText("Save {0}?", prompt.name)
    Column(Modifier.widthIn(max = width).fillMaxWidth().bubbleRim()
        .background(c.botBubble, BUBBLE_SHAPE).padding(16.dp).testTag("private-entry-card"),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MossType.title, color = c.text, modifier = Modifier.weight(1f))
            IconButton(onClick = { help = !help }, modifier = Modifier.size(32.dp)) {
                Icon(MossIcon.Help.vector, phoneText("Where it is kept"), tint = c.secondary)
            }
        }
        if (help) Text(if (LocalDemoExamples.current == null) phoneText("Kept in your keychain, not in the chat.") else phoneText("This is a demo. Nothing you type here is kept."), style = MossType.footnote, color = c.secondary)
        Text(prompt.purpose, style = MossType.chat, color = c.text)
        Box(Modifier.fillMaxWidth().heightIn(min = 42.dp).background(c.text.copy(alpha = optionFill(c.dark)), OPTION),
            contentAlignment = Alignment.CenterStart) {
            // The hint can wrap at accessibility sizes. Keep its space when typing so the buttons stay put.
            val hint = phoneText("Paste or type it here")
            Text(hint, style = MossType.chat, color = c.secondary, modifier = Modifier.fillMaxWidth()
                .padding(horizontal = 15.dp, vertical = 8.dp).alpha(if (filled) 0f else 1f).clearAndSetSemantics {})
            if (active) AndroidView(factory = { context ->
                PrivateField(context, "").also {
                    slot.field = it
                    it.background = null
                    it.setPadding(0, 0, 0, 0)
                    it.textSize = 17f
                    it.typeface = android.graphics.Typeface.DEFAULT
                    it.doAfterTextChanged { text -> filled = !text.isNullOrEmpty() }
                }
            }, modifier = Modifier.fillMaxWidth().padding(horizontal = 15.dp, vertical = 8.dp).testTag("private-field"),
                onReset = null, onRelease = { it.wipe(); if (slot.field === it) slot.field = null },
                update = { field ->
                    field.contentDescription = "$title $hint"
                    field.isEnabled = !busy
                    field.setTextColor(c.text.toArgb())
                    field.setHintTextColor(c.secondary.toArgb())
                    field.setOnEditorActionListener { _, action, _ ->
                        if (action == EditorInfo.IME_ACTION_DONE) { answer(true); true } else false
                    }
                })
        }
        if (!reached && !busy) Text(phoneText("Your environment can’t be reached right now."), color = c.secondary, style = MossType.footnote, modifier = Modifier.testTag("private-entry-away"))
        else error?.let { Text(it, color = c.destructive, style = MossType.footnote) }
        val grey = c.text.copy(alpha = 0.1f)
        @Composable fun actions(modifier: Modifier) {
            Button(onClick = { answer(true) }, modifier = modifier, enabled = active && reached && !busy && filled,
                colors = ButtonDefaults.buttonColors(containerColor = fill, contentColor = CardPalette.inkFor(fill),
                    disabledContainerColor = grey, disabledContentColor = c.secondary)) { Text(phoneText("Save")) }
            Button(onClick = { answer(false) }, modifier = modifier, enabled = active && reached && !busy,
                colors = ButtonDefaults.buttonColors(containerColor = grey, contentColor = c.secondary)) { Text(phoneText("Not now")) }
        }
        if (largeText()) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { actions(Modifier.fillMaxWidth()) }
        else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { actions(Modifier.weight(1f)) }
    }
}

@Composable
internal fun SavedSecretBlock(name: String, modifier: Modifier) {
    val c = MossTheme.colors
    // As wide as the other blocks beside it, and on their ground.
    Row(modifier.widthIn(max = if (largeText()) 420.dp else 280.dp).fillMaxWidth().bubbleRim().background(c.cardGround, BUBBLE_SHAPE)
        .semantics(mergeDescendants = true) { contentDescription = phoneText("{0}, saved", name) }
        .padding(horizontal = 16.dp, vertical = 11.dp).testTag("private-entry-saved"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(MossIcon.Key.vector, null, tint = c.secondary)
        FadingText(name, MossType.chat, c.text, Modifier.weight(1f), maxLines = if (largeText()) 2 else 1)
        Icon(MossIcon.CheckCircle.vector, null, tint = c.secondary)
    }
}
