package com.waifucave.moss.phone.ui.openui

import com.waifucave.moss.phone.ui.phoneText

import androidx.compose.material3.LocalContentColor
import com.waifucave.moss.phone.model.ChatReplyFile
import com.waifucave.moss.phone.ui.MossTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import com.openui.compose.OpenUIState
import com.openui.compose.OpenUIView
import kotlinx.coroutines.launch

/**
 * What a conversation keeps of its replies' interfaces, in memory only (never on disk, gone when the conversation closes):
 * the verdict on each block (can this library draw it?) and each drawn block's state (what was typed or picked in it), by
 * the block's place: the message's id and the block's number in it. A reply scrolled away and back finds both as they were.
 */
class ReplyBlocks {
    private val verdicts = mutableStateMapOf<String, Boolean>()
    private val states = HashMap<String, OpenUIState>()

    /** `true` when the block was drawn without a fault, `false` when it shows as code, `null` while it is unjudged. */
    fun verdict(key: String): Boolean? = verdicts[key]
    fun judge(key: String, drawable: Boolean) { if (verdicts[key] != drawable) verdicts[key] = drawable }

    fun state(key: String): OpenUIState = states.getOrPut(key) { OpenUIState(null) }

    fun close() {
        states.values.forEach { it.close() }
        states.clear()
        verdicts.clear()
    }
}

/**
 * What a conversation tells its replies' interfaces: which reply is the newest (its controls wait while the turn runs),
 * whether a press may send now, and the send itself (it says whether the message went; a refused send lets the person press
 * again). Without it (cards, questions, anything outside a conversation) a reply's `openui-lang` blocks show as their code.
 */
class ReplyInterface(
    val blocks: ReplyBlocks,
    val newestReplyId: String?,
    val running: Boolean,
    val canPress: Boolean,
    /** The colour a card in a bot's reply wears: one of the ten names, or null (an agent's reply, or a face colour pinned as a hex). */
    val accent: String? = null,
    val send: suspend (String) -> Boolean,
)

/** The conversation's side of the interfaces its replies draw; `null` outside a conversation (blocks then show as code). */
val LocalReplyInterface = androidx.compose.runtime.staticCompositionLocalOf<ReplyInterface?> { null }

/**
 * One `openui-lang` block of a reply, drawn natively by OpenUI's renderer with MOSS's library (the desktop's Block.tsx).
 * Phones receive whole messages, so a block is drawn whole (`isStreaming` is always false).
 *
 * * A block that isn't a program this library can draw (no entry, a component it hasn't, a parse that failed, or more than
 *   [VisualLibrary.MAX_BLOCK] units) shows as `fallback`, the plain code it is; the reply is never broken.
 * * `live`: the conversation's turn is running and this is its newest reply. Fields and buttons wait.
 * * `canSend`: a press may become the person's message (the conversation can take one now). `send` sends it and says
 *   whether it went.
 * * Links open through the system's URI handler: http and https with a host (VisualLinks.safe), at most one per press.
 */
@Composable
fun VisualBlock(
    code: String,
    key: String,
    live: Boolean,
    canSend: Boolean,
    send: suspend (String) -> Boolean,
    blocks: ReplyBlocks,
    accent: String? = null,
    fallback: @Composable () -> Unit,
    /** How wide the block is drawn: MOSS's bubbles fill their column; MOSS Code's reading column lets a form and a small card be narrower. */
    width: VisualWidth = VisualWidth.Fill,
    coding: Boolean = false,
    files: List<ChatReplyFile> = emptyList(),
    onOpenFile: ((ChatReplyFile) -> Unit)? = null,
    onGallery: ((Any, Set<Int>) -> Unit)? = null,
) {
    if (code.length > VisualLibrary.MAX_BLOCK || blocks.verdict(key) == false) {
        fallback()
        return
    }
    val gate = remember(key) { VisualPressGate() }
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    val latestSend = rememberUpdatedState(send)
    SideEffect {
        gate.send = { text, done -> scope.launch { done(latestSend.value(text)) } }
        gate.open = { link -> runCatching { uri.openUri(link) } }
    }
    LaunchedEffect(live) { gate.turnChanged() }
    val api = remember(gate, live, gate.sent, canSend) { VisualBlockApi(live = live || gate.sent, canSend = canSend, press = gate::press, plain = gate::plain) }
    // The bot's colour: given here, else the conversation's (null in a coding session, whose replies have no bot face).
    val botAccent = accent ?: LocalReplyInterface.current?.accent
    CompositionLocalProvider(
        LocalContentColor provides (if (coding) MossTheme.colors.text else LocalContentColor.current),
        LocalCodeFiles provides files, LocalOpenCodeFile provides onOpenFile, LocalGalleryFiles provides onGallery,
        LocalCodingReply provides coding, LocalVisualBlock provides api, LocalCardAccent provides botAccent, LocalNeutralReply provides neutralReply(),
    ) {
        val drawn: @Composable () -> Unit = {
            Box(Modifier.fillMaxWidth().semantics { contentDescription = phoneText(if (coding) "Interactive reply" else VisualStrings.REGION); isTraversalGroup = true }) {
                OpenUIView(
                    source = code,
                    isStreaming = false,
                    library = if (coding) CodeLibrary.library else VisualLibrary.library,
                    state = blocks.state(key),
                    onAction = gate::handle,
                    onError = { errors -> blocks.judge(key, VisualLibrary.drawable(errors)) },
                )
            }
        }
        when (width) {
            VisualWidth.Fill -> drawn()
            VisualWidth.Readable -> Box(Modifier.widthIn(max = VisualWidth.READABLE_MAX.dp).fillMaxWidth()) { drawn() }
            VisualWidth.Content -> HugWidth(VisualWidth.CONTENT_MIN.dp.value, drawn)
        }
    }
}

/**
 * How wide an interactive block is drawn in MOSS Code's reading column (the desktop's rule): a block with a table or a chart
 * takes the whole column, one with a form keeps a readable width (560 dp), any other is as wide as its content (never under
 * 240 dp). In a bubble (MOSS) every block fills the bubble's column.
 */
enum class VisualWidth {
    Fill, Readable, Content;

    companion object {
        const val READABLE_MAX = 560
        const val CONTENT_MIN = 240

        /** Read from the program's own components (a table or chart wins over a form). */
        fun of(code: String): VisualWidth = when {
            uses(code, listOf("Table", "BarChart", "LineChart") + CodeLibrary.wide) -> Fill
            uses(code, listOf("Form")) -> Readable
            else -> Content
        }

        /** A component is used where its name stands alone before an opening bracket (`t = Table(`, `[Table(`), not as part of a longer name. */
        private fun uses(code: String, names: List<String>): Boolean {
            for (name in names) {
                val n = "$name("
                var from = 0
                while (true) {
                    val i = code.indexOf(n, from)
                    if (i < 0) break
                    if (i == 0 || !(code[i - 1].isLetterOrDigit() || code[i - 1] == '_')) return true
                    from = i + 1
                }
            }
            return false
        }
    }
}

/**
 * As wide as the content wants, never wider than offered and not narrower than `minDp` (or what is offered): CSS's
 * `fit-content`. A content that cannot say how wide it wants to be (it measures lazily) fills what is offered.
 */
@Composable
private fun HugWidth(minDp: Float, content: @Composable () -> Unit) {
    Layout(content) { measurables, constraints ->
        val child = measurables.firstOrNull() ?: return@Layout layout(0, 0) {}
        val ideal = try { child.maxIntrinsicWidth(constraints.maxHeight) } catch (e: IllegalStateException) { Constraints.Infinity }
        val min = (minDp * density).toInt()
        val w = minOf(constraints.maxWidth, maxOf(ideal, min))
        val p = child.measure(Constraints(minWidth = w, maxWidth = w, minHeight = 0, maxHeight = constraints.maxHeight))
        layout(p.width, p.height) { p.place(0, 0) }
    }
}
