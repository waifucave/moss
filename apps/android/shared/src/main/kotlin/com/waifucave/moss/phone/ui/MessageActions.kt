package com.waifucave.moss.phone.ui

import android.os.Build
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.unit.Velocity
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import kotlin.math.abs

/**
 * The keyboard follows a finger that pulls it down (Android 11 and newer). Compose's `imeNestedScroll` ends the app when it is taken
 * away while it waits for the keyboard, and closing the keyboard by the finger is such a moment. So it stays, and with the keyboard
 * closed it is not told of a pull up, which would open it.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Modifier.keyboardFollowsFinger(open: Boolean): Modifier {
    if (Build.VERSION.SDK_INT < 30) return this
    val isOpen by rememberUpdatedState(open)
    val whileClosed = remember {
        object : NestedScrollConnection {
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource) =
                if (isOpen) Offset.Zero else Offset(0f, available.y.coerceAtMost(0f))

            override suspend fun onPostFling(consumed: Velocity, available: Velocity) =
                if (isOpen) Velocity.Zero else Velocity(0f, available.y.coerceAtMost(0f))
        }
    }
    return imeNestedScroll().nestedScroll(whileClosed)
}

/** Observe vertical drags without consuming the scroll, including a drag at the end of the list. */
internal fun Modifier.dismissOnDown(taps: Boolean = false, drags: Boolean = true, dismiss: () -> Unit): Modifier = pointerInput(taps, drags, dismiss) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        var tap = taps
        while (true) {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            val change = event.changes.singleOrNull() ?: break
            if (change.id != down.id) break
            val move = change.position - down.position
            if (move.getDistance() > viewConfiguration.touchSlop) tap = false
            if (!change.pressed) {
                if (tap && change.uptimeMillis - down.uptimeMillis < viewConfiguration.longPressTimeoutMillis) dismiss()
                break
            }
            if (abs(move.x) > 24.dp.toPx() || move.y < -viewConfiguration.touchSlop) break
            if (move.y > 32.dp.toPx()) { if (drags) dismiss(); break }
        }
    }
}

@Composable
internal fun QuoteStrip(text: String, edits: Boolean = false, close: (() -> Unit)? = null) {
    val c = MossTheme.colors
    Row(Modifier.fillMaxWidth().padding(horizontal = if (close == null) 0.dp else 16.dp, vertical = 4.dp)
        .background(c.softButton, RoundedCornerShape(14.dp)).padding(start = 12.dp, end = 4.dp)
        .testTag(if (edits) "edit-preview" else if (close == null) "quoted-message" else "reply-preview"),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(3.dp).height(28.dp).background(c.secondary, RoundedCornerShape(2.dp)))
        FadingText(text, MossType.footnote, c.text, Modifier.weight(1f).padding(10.dp), maxLines = 2)
        if (close != null) IconButton(onClick = close) { Icon(MossIcon.Close.vector, if (edits) phoneText("Cancel edit") else phoneText("Cancel reply"), tint = c.text) }
    }
}

@Composable
internal fun MessageActions(message: ChatMessage, reply: (ChatMessage) -> Unit, /** A message of a chat the person can write anew. */ edit: (() -> Unit)? = null,
    /** An answer a side chat can be begun about. */ ask: (() -> Unit)? = null,
    /** An answer a new session can go on from. */ branch: (() -> Unit)? = null,
    /** Its pieces are held one by one ([Held]): here is only the pull to the left. */ holds: Boolean = false,
    /** And that pull answers the piece it began on. */ pull: (HeldPlace?) -> Unit = {}, content: @Composable () -> Unit) {
    if (message.takenBack || message.question != null || message.role !in setOf(MessageRole.bot, MessageRole.user, MessageRole.agent) || message.text.isBlank() && message.files.isEmpty() || message.opened != null) {
        content()
        return
    }
    val haptic = LocalHapticFeedback.current
    var menu by remember(message.id) { mutableStateOf(false) }
    var offset by remember(message.id) { mutableFloatStateOf(0f) }
    val startReply by rememberUpdatedState(reply)
    val pulled by rememberUpdatedState(pull)
    val places = remember(message.id) { HeldPlaces() }
    val plain = remember(message.text, message.role) { if (message.role == MessageRole.user) MessageQuote.split(message.text).second else message.text }
    val context = androidx.compose.ui.platform.LocalContext.current
    fun copy() = copyMessage(context, plain, message.role == MessageRole.user)
    Box(Modifier.semantics {
            customActions = listOfNotNull(edit?.let { e -> CustomAccessibilityAction(phoneText("Edit")) { e(); true } }, CustomAccessibilityAction(phoneText("Reply")) { startReply(message); true },
                CustomAccessibilityAction(phoneText("Copy")) { copy(); true }, ask?.let { a -> CustomAccessibilityAction(phoneText(SideAsk.ABOUT)) { a(); true } }, branch?.let { b -> CustomAccessibilityAction(phoneText(Branches.TITLE)) { b(); true } })
        }
        .then(if (holds) Modifier else Modifier.pointerInput(message.id, message.text, "menu") {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val held = awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
                held.consume()
                menu = true
                waitForUpOrCancellation()?.consume()
            }
        })
        .onGloballyPositioned { places.message = it }
        .pointerInput(message.id, message.text) {
            val threshold = 60.dp.toPx()
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val drag = awaitTouchSlopOrCancellation(down.id) { change, _ ->
                    val d = change.position - down.position
                    if (-d.x > abs(d.y) * 1.5f && change.uptimeMillis - down.uptimeMillis < viewConfiguration.longPressTimeoutMillis) change.consume()
                } ?: return@awaitEachGesture
                var ticked = false
                // How far the finger went decides, from where it went down; the bubble goes with it from where it is.
                var gone = 0f
                fun move(x: Float) {
                    gone = x - down.position.x
                    offset = (x - drag.position.x).coerceIn(-threshold * 1.3f, 0f)
                    if (!ticked && gone <= -threshold) {
                        ticked = true
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    }
                }
                try {
                    move(drag.position.x)
                    val ended = horizontalDrag(drag.id) { change -> move(change.position.x); change.consume() }
                    if (ended && gone <= -threshold) { if (holds) pulled(places.at(down.position)) else startReply(message) }
                } finally { offset = 0f }
            }
        }) {
        Box(Modifier.graphicsLayer { translationX = offset }) { CompositionLocalProvider(LocalHeldPlaces provides places) { content() } }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            if (edit != null) DropdownMenuItem(text = { Text(phoneText("Edit")) }, onClick = { menu = false; edit() })
            DropdownMenuItem(text = { Text(phoneText("Reply")) }, onClick = { menu = false; startReply(message) })
            DropdownMenuItem(text = { Text(phoneText("Copy")) }, onClick = { menu = false; copy() })
            if (ask != null) DropdownMenuItem(text = { Text(phoneText(SideAsk.ABOUT)) }, onClick = { menu = false; ask() })
            if (branch != null) DropdownMenuItem(text = { Text(phoneText(Branches.TITLE)) }, onClick = { menu = false; branch() })
        }
    }
}

/** An answer with a table goes with its page as well: pasted where tables are, it is one; anywhere else it is its words. */
internal fun copyMessage(context: android.content.Context, words: String, mine: Boolean) {
    val page = if (mine) null else MarkdownTables.page(words)
    context.getSystemService(android.content.ClipboardManager::class.java)
        ?.setPrimaryClip(if (page == null) android.content.ClipData.newPlainText(phoneText("Message"), words) else android.content.ClipData.newHtmlText(phoneText("Message"), words, page))
}

/** Under a message with versions: which of them is shown, with an arrow to each side. */
@Composable
internal fun VersionsLine(place: ChatVersions.Place, open: (String) -> Unit) {
    val c = MossTheme.colors
    @Composable fun arrow(icon: MossIcon, name: String, to: Int) {
        val there = to in place.ids.indices
        IconButton(onClick = { open(place.ids[to]) }, enabled = there) { Icon(icon.vector, name, tint = c.secondary.copy(alpha = if (there) 1f else 0.35f), modifier = Modifier.size(18.dp)) }
    }
    Column(Modifier.fillMaxWidth().testTag("versions"), horizontalAlignment = Alignment.End) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            arrow(MossIcon.ChevronLeft, phoneText("Version before"), place.now - 1)
            Text("${place.now + 1} / ${place.ids.size}", style = MossType.footnote, color = c.secondary,
                modifier = Modifier.semantics { contentDescription = phoneText("Version {0} of {1}", place.now + 1, place.ids.size) })
            arrow(MossIcon.ChevronRight, phoneText("Version after"), place.now + 1)
        }
        if (place.files) Text(phoneText("The files in this chat are as they are now, with what was changed after this message."), style = MossType.footnote, color = c.secondary,
            textAlign = androidx.compose.ui.text.style.TextAlign.End, modifier = Modifier.padding(start = 44.dp, bottom = 8.dp))
    }
}
