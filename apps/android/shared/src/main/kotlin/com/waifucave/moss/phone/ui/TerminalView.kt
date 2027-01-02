package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.Ink
import com.waifucave.moss.phone.model.InkSpan
import com.waifucave.moss.phone.model.KeyedText
import com.waifucave.moss.phone.model.TerminalLook
import com.waifucave.moss.phone.model.TerminalText
import com.waifucave.moss.phone.vm.TerminalKey
import com.waifucave.moss.phone.vm.TerminalKeys

/** The eight colours a program names by number, and their brighter ones: dark enough on the light ground, light enough on the dark one. */
private val ON_LIGHT = longArrayOf(0xFF1F1F1F, 0xFFB3261E, 0xFF1E7A34, 0xFF8A6100, 0xFF2456B8, 0xFF8E3A9D, 0xFF0B7285, 0xFF5C5C5C,
    0xFF5C5C5C, 0xFFC9372C, 0xFF2B8A3E, 0xFF9A6E00, 0xFF2F66CF, 0xFFA147B1, 0xFF0F8297, 0xFF1F1F1F)
private val ON_DARK = longArrayOf(0xFF8C8C8C, 0xFFF28B82, 0xFF81C995, 0xFFFDD663, 0xFF8AB4F8, 0xFFD7AEFB, 0xFF78D9EC, 0xFFE8E8E8,
    0xFFA6A6A6, 0xFFFFA59E, 0xFF9BE0AE, 0xFFFFE28A, 0xFFA9C8FF, 0xFFE4C6FF, 0xFF9BE8F5, 0xFFFFFFFF)

/** One of the six steps of a colour of the 216. */
private fun cube(step: Int): Int = if (step == 0) 0 else 55 + step * 40

private fun terminalColour(n: Int, dark: Boolean): Color = when {
    n >= Ink.OWN -> Color(0xFF000000 or (n and 0xFFFFFF).toLong())
    n < 16 -> Color((if (dark) ON_DARK else ON_LIGHT)[n])
    n >= 232 -> (8 + (n - 232) * 10).let { Color(it, it, it) }
    else -> (n - 16).let { x -> Color(cube(x / 36), cube(x / 6 % 6), cube(x % 6)) }
}

/** The terminal's words with their colours, and the cursor as a block on its place. */
internal fun terminalWords(look: TerminalLook, c: MossColors, cursor: Boolean): AnnotatedString {
    val text = look.text
    val at = look.cursor?.takeIf { cursor }
    // At the end of a line there is no letter to stand on: it gets a place of its own. (A stretch always ends where the cursor is.)
    var spans = look.spans
    if (at != null && (at >= text.length || text[at] == '\n')) {
        var before = 0
        val n = spans.indexOfFirst { span -> (before >= at).also { before += span.text.length } }
        spans = spans.toMutableList().also { it.add(if (n < 0) it.size else n, InkSpan(" ", Ink())) }
    }
    return buildAnnotatedString {
        for (span in spans) {
            val ink = span.ink
            if (ink == Ink()) { append(span.text); continue }
            // Plain black and white on no ground of their own are the page's own ink.
            val plain = ink.back == null && ink.front in listOf(null, 0, 7, 15)
            val front = if (plain) c.text else ink.front?.let { terminalColour(it, c.dark) } ?: c.text
            val back = ink.back?.let { terminalColour(it, c.dark) }
            withStyle(SpanStyle(color = if (ink.turned) back ?: c.code else front, background = if (ink.turned) front else back ?: Color.Unspecified,
                fontWeight = if (ink.bold) FontWeight.Bold else null)) { append(span.text) }
        }
        if (at != null) addStyle(SpanStyle(color = c.onInverse, background = c.inverse), at, at + if (at < text.length) Character.charCount(text.codePointAt(at)) else 1)
    }
}

/**
 * A terminal of the session's: what stands on it, and every key at once to the program, as on the desktop. A press on it brings the keyboard; the keys a
 * phone's keyboard lacks stand in a row under it.
 */
@Composable
internal fun TerminalView(output: TerminalText, keys: TerminalKeys, height: androidx.compose.ui.unit.Dp, enabled: Boolean) {
    val c = MossTheme.colors
    val scroll = rememberScrollState()
    val focus = remember { FocusRequester() }
    val board = LocalSoftwareKeyboardController.current
    var here by remember { mutableStateOf(false) }
    val family = LocalCodeAppearance.current?.font ?: FontFamily.Monospace
    val look = output.look
    LaunchedEffect(look?.applicationKeys) { keys.applicationKeys = look?.applicationKeys == true }
    val words = remember(output, c) { if (look == null) AnnotatedString(output.data) else terminalWords(look, c, !output.ended) }
    fun type() { try { focus.requestFocus() } catch (_: Exception) {}; board?.show() }
    Box(Modifier.fillMaxWidth().height(height).clip(RoundedCornerShape(12.dp)).background(c.code)
        .then(if (here) Modifier.border(1.dp, c.secondary, RoundedCornerShape(12.dp)) else Modifier)) {
        // (A tap brings the keyboard; a hold still selects words.)
        SelectionContainer(Modifier.pointerInput(enabled) { if (enabled) detectTapGestures(onTap = { type() }) }) {
            // What a program draws stands by its places, from the left, in every language.
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                Text(words, style = MossType.footnote.copy(fontFamily = family, textDirection = TextDirection.Ltr), color = c.text, softWrap = false,
                    modifier = Modifier.fillMaxSize().verticalScroll(scroll).horizontalScroll(rememberScrollState()).padding(10.dp).testTag("terminal-output"))
            }
        }
        if (enabled) TypedInTerminal(keys, focus) { here = it }
    }
    LaunchedEffect(output.data) { scroll.scrollTo(scroll.maxValue) }
    if (enabled) TerminalKeyRow(keys, here) { if (here) board?.show() else type() }
}

private fun hardware(keys: TerminalKeys, e: KeyEvent): Boolean {
    val k = e.nativeKeyEvent
    // Ctrl+V and Ctrl+Shift+V are the paste of a phone's or a tablet's keyboard, as on Windows and Linux: the text field has it.
    if (k.keyCode == android.view.KeyEvent.KEYCODE_V && k.isCtrlPressed) return false
    if (e.type != KeyEventType.KeyDown) return e.type == KeyEventType.KeyUp && k.keyCode in OWN_KEYS
    return keys.hardware(k.keyCode, k.getUnicodeChar(k.metaState and android.view.KeyEvent.META_CTRL_MASK.inv() and android.view.KeyEvent.META_ALT_MASK.inv()),
        k.isShiftPressed, k.isCtrlPressed, k.isAltPressed, k.isMetaPressed)
}
/** Their release belongs to the terminal as well: the page must not go on to its next button, or close, on it. */
private val OWN_KEYS = setOf(android.view.KeyEvent.KEYCODE_TAB, android.view.KeyEvent.KEYCODE_ESCAPE, android.view.KeyEvent.KEYCODE_ENTER)

/** An invisible field that takes the keyboard and hands on what is typed as it comes ([KeyedText]). A keyboard's own keys go as keys. */
@Composable
private fun TypedInTerminal(keys: TerminalKeys, focus: FocusRequester, focused: (Boolean) -> Unit) {
    val keyed = remember { KeyedText() }
    var value by remember { mutableStateOf(TextFieldValue(keyed.seen, TextRange(keyed.seen.length))) }
    var asking by remember { mutableStateOf<String?>(null) }
    BasicTextField(
        value = value,
        onValueChange = { next ->
            val change = keyed.changed(next.text)
            repeat(change.back) { keys.press(TerminalKey.Backspace) }
            // Many at once were pasted by the keyboard: a paste goes in whole, and one of several lines is asked about.
            if (change.typed.trimEnd('\n').contains('\n')) asking = change.typed else if (change.typed.length > 200) keys.paste(change.typed) else if (change.typed.isNotEmpty()) keys.type(change.typed)
            value = keyed.after(next)
        },
        textStyle = TextStyle(color = Color.Transparent),
        cursorBrush = SolidColor(Color.Transparent),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Text, imeAction = ImeAction.Send),
        keyboardActions = KeyboardActions(onAny = { keys.press(TerminalKey.Enter) }),
        singleLine = false, maxLines = 1,
        modifier = Modifier.size(1.dp).focusRequester(focus).onFocusChanged { focused(it.isFocused) }.onPreviewKeyEvent { hardware(keys, it) }
            .testTag("terminal-input").semantics { contentDescription = phoneText("Terminal input") },
    )
    asking?.let { AskToPaste(it, { asking = null }) { text -> keys.paste(text) } }
}

/** Several lines would run one after the other: the person says so first, as on the desktop. */
@Composable
private fun AskToPaste(text: String, close: () -> Unit, paste: (String) -> Unit) {
    val lines = text.trimEnd('\n').lines()
    AlertDialog(onDismissRequest = close, title = { Text(phoneText("Paste {0} lines?", lines.size)) },
        text = { FadingText(lines.take(6).joinToString("\n"), style = MossType.footnote.copy(fontFamily = FontFamily.Monospace), color = androidx.compose.material3.LocalContentColor.current, maxLines = 8) },
        confirmButton = { TextButton({ close(); paste(text) }) { Text(phoneText("Paste")) } },
        dismissButton = { TextButton(close) { Text(phoneText("Cancel")) } })
}

/** The keys a phone's keyboard lacks, in one row that scrolls: as over the remote screen. Ctrl and Alt go with the next key. */
@Composable
private fun TerminalKeyRow(keys: TerminalKeys, typing: Boolean, type: () -> Unit) {
    val c = MossTheme.colors
    val context = LocalContext.current
    var asking by remember { mutableStateOf<String?>(null) }
    var tooLong by remember { mutableStateOf(false) }
    @Composable fun button(name: String, tag: String, label: String? = null, icon: MossIcon? = null, press: () -> Unit) = OutlinedButton(
        onClick = press, contentPadding = PaddingValues(horizontal = 12.dp),
        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp).testTag("terminal-key-$tag").semantics { contentDescription = name },
    ) { if (icon == null) NameText(label ?: name, androidx.compose.material3.LocalTextStyle.current, c.text) else Icon(icon.vector, null, modifier = Modifier.size(18.dp), tint = c.text) }
    @Composable fun held(label: String, on: Boolean, change: (Boolean) -> Unit) = OutlinedIconToggleButton(checked = on, onCheckedChange = change,
        colors = IconButtonDefaults.outlinedIconToggleButtonColors(contentColor = c.text, checkedContainerColor = c.inverse, checkedContentColor = c.onInverse),
        border = ButtonDefaults.outlinedButtonBorder(), modifier = Modifier.width(60.dp).height(48.dp).testTag("terminal-key-$label"),
    ) { NameText(label, androidx.compose.material3.LocalTextStyle.current, androidx.compose.material3.LocalContentColor.current) }
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(vertical = 8.dp).testTag("terminal-keys"),
            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (!typing) button(phoneText("Keyboard"), "keyboard", icon = MossIcon.Keyboard, press = type)
            button("Escape", "escape", "Esc") { keys.press(TerminalKey.Escape) }
            button("Tab", "tab") { keys.press(TerminalKey.Tab) }
            held("Ctrl", keys.control) { keys.control = it; if (it && !typing) type() }
            held("Alt", keys.alt) { keys.alt = it; if (it && !typing) type() }
            button("Ctrl+C", "interrupt") { keys.control = true; keys.type("c") }
            button(phoneText("Left"), "left", icon = MossIcon.ArrowLeft) { keys.press(TerminalKey.Left) }
            button(phoneText("Up"), "up", icon = MossIcon.ArrowUp) { keys.press(TerminalKey.Up) }
            button(phoneText("Down"), "down", icon = MossIcon.ArrowDown) { keys.press(TerminalKey.Down) }
            button(phoneText("Right"), "right", icon = MossIcon.ArrowRight) { keys.press(TerminalKey.Right) }
            button(phoneText("Enter"), "enter") { keys.press(TerminalKey.Enter) }
            button(phoneText("Paste"), "paste") {
                val text = context.getSystemService(android.content.ClipboardManager::class.java)?.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty()
                tooLong = text.length > TerminalKeys.MOST
                if (!tooLong) { if (text.trimEnd('\n').contains('\n')) asking = text else keys.paste(text) }
            }
            button(phoneText("Home"), "home") { keys.press(TerminalKey.Home) }
            button(phoneText("End"), "end") { keys.press(TerminalKey.End) }
            button(phoneText("Page up"), "page-up") { keys.press(TerminalKey.PageUp) }
            button(phoneText("Page down"), "page-down") { keys.press(TerminalKey.PageDown) }
            button(phoneText("Delete"), "delete") { keys.press(TerminalKey.Delete) }
        }
    }
    if (tooLong) CodeNote(phoneText("That’s too much to paste at once."))
    if (keys.failed) CodeNote(phoneText("Input wasn’t confirmed. Check the terminal before sending again."))
    asking?.let { AskToPaste(it, { asking = null }) { text -> keys.paste(text) } }
}
