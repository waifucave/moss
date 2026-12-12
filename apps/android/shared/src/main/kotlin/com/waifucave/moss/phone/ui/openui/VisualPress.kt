package com.waifucave.moss.phone.ui.openui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import com.openui.compose.OpenUIActionEvent

// A press inside a reply's interface becomes the person's next message: a port of the desktop's Block.tsx press rules
// (`press`, `handle`, `messageFor`) and of the iPhone's VisualPress. A control's tap arms the block's gate with the words it
// would send and runs the control's OpenUI action; OpenUI delivers the action's events inside that run (its plans run
// synchronously: bots have no tools, so nothing waits on a mutation). Only an armed gate acts on an event:
// * continue the conversation: the armed words are sent, once, as plain text (never the bot's `@ToAssistant` message, its
//   context or the form's state). A button sends its label, a list row its title, a form's button the form's "Label: value" lines.
// * open a link: the first `@OpenUrl` of the press that may open (VisualLinks.safe), at most one per press.
// * anything else: nothing.
// OpenUI 1.3.0 hands the app only http and https `@OpenUrl` links (a mailto never arrives as an event); Markdown links of every
// kind, mailto included, open through VisualLinks.
// After a send the block's presses wait until the send is refused (the person may press again) or the turn changes.

/** What a block's controls read: whether they wait, whether a press may send, and the press itself. */
class VisualBlockApi(
    /** The block's controls wait (the turn runs, or a send is on its way). */
    val live: Boolean = true,
    /** A press can become the person's message now (the conversation can take one). */
    val canSend: Boolean = false,
    /** A tap: arms the gate with `text`, then runs `run` (the control's OpenUI action). */
    val press: (text: String, run: () -> Unit) -> Unit = { _, _ -> },
    /** A tap on a control with no action: sends `text` as the person's message. */
    val plain: (text: String) -> Unit = {},
) {
    /** Whether a control with these words may be pressed now. */
    fun pressable(words: String): Boolean = !live && canSend && words.isNotEmpty()
}

val LocalVisualBlock = staticCompositionLocalOf { VisualBlockApi() }

/** The form a field is drawn in: each field writes its line's words here, and the form's buttons read them. */
class VisualFormLines(
    /** How many buttons the form has: with more than one, the pressed button's label leads the message. */
    val buttons: Int,
) {
    private val fields = HashMap<Int, Pair<String, String>>()

    fun set(index: Int, label: String, words: String) { fields[index] = label to words }
    fun remove(index: Int) { fields.remove(index) }

    /** One "Label: value" line per field with a value, in the form's order. */
    fun lines(): List<String> = fields.keys.sorted().mapNotNull { i ->
        val (label, words) = fields[i] ?: return@mapNotNull null
        if (words.isEmpty()) null else "$label: $words"
    }
}

/**
 * The message a press sends (the desktop's `messageFor`): the label, or a form's lines (led by the label when the form has
 * more than one button).
 */
fun visualMessage(label: String, form: VisualFormLines?): String {
    val lines = form?.lines() ?: return label
    if (lines.isEmpty()) return label
    return (if (form.buttons > 1) listOf(label) + lines else lines).joinToString("\n")
}

/** Where a field sits: the label its FormControl gives it and its place among the form's fields. */
data class VisualFieldSlot(val label: String, val index: Int)

val LocalVisualForm = staticCompositionLocalOf<VisualFormLines?> { null }
/** Set by a Form on each of its FormControls: the control's place among the form's fields. */
val LocalVisualFieldIndex = staticCompositionLocalOf<Int?> { null }
/** Set by a FormControl on its input. */
val LocalVisualFieldSlot = staticCompositionLocalOf<VisualFieldSlot?> { null }

/** One block's press gate. */
class VisualPressGate {
    private class Armed(var text: String?, var open: Boolean)

    private var armed: Armed? = null

    /** A send went and has not been refused or outlived by the turn: presses wait. Read by the controls, so it is state. */
    var sent by mutableStateOf(false)
        private set

    /** Sends the armed words; calls `done(true)` when they went, `done(false)` when the send was refused. */
    var send: (String, (Boolean) -> Unit) -> Unit = { _, done -> done(false) }
    var open: (String) -> Unit = {}

    /** A tap on a control: arms the gate with `text` for the length of `run`. */
    fun press(text: String, run: () -> Unit) {
        if (sent) return
        armed = Armed(text, true)
        try { run() } finally { armed = null }
    }

    /** A tap on a control with no action of its own: its words are the message. */
    fun plain(text: String) {
        if (sent) return
        sent = true
        send(text) { went -> if (!went) sent = false }
    }

    /** An event OpenUI delivered: acted on only inside a press. */
    fun handle(event: OpenUIActionEvent) {
        val press = armed ?: return
        when (event) {
            is OpenUIActionEvent.ContinueConversation -> {
                val text = press.text ?: return
                press.text = null
                sent = true
                send(text) { went -> if (!went) sent = false }
            }
            is OpenUIActionEvent.OpenUrl -> {
                val safe = VisualLinks.safe(event.url)
                if (press.open && safe != null) {
                    press.open = false
                    open(safe)
                }
            }
            else -> Unit
        }
    }

    /** The turn changed: presses may send again. */
    fun turnChanged() { sent = false }
}
