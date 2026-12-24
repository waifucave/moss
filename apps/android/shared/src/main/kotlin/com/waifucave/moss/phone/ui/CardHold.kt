package com.waifucave.moss.phone.ui

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.AskQuestion
import com.waifucave.moss.phone.model.Card
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.SecretPrompt
import com.waifucave.moss.phone.model.SessionRow
import kotlinx.coroutines.delay

/** What a conversation draws. */
internal data class Drawn(val messages: List<ChatMessage>, val cards: List<Card>, val private: List<SecretPrompt>, val question: AskQuestion?, val writing: Boolean, val sent: Long)

/**
 * A permission card someone has a finger on stays where it is (the computers' `card-hold.ts`): while the finger is down, and a moment
 * after it lifted, the conversation is drawn as it was when the finger came. What comes in meanwhile stands there once they let go.
 * Their own scrolling goes on as always, and their own message ends it. A question stands in the box's place, where nothing that
 * comes in moves it.
 */
internal class CardHold {
    private var look by mutableStateOf<Drawn?>(null)
    private var card: String? = null
    /** The finger lifted: gone after [LEFT_MS], unless it comes down again. */
    var leaving by mutableStateOf(false)
        private set

    /** What to draw where [live] is what there is: a card that was answered, or a message of the person's own, ends the hold. */
    fun drawn(live: Drawn, waits: (Card) -> Boolean): Drawn = look?.takeIf { it.sent == live.sent && live.cards.any { c -> c.id == card && waits(c) } } ?: live

    fun down(on: Card, live: Drawn) { leaving = false; if (look == null || card != on.id) { card = on.id; look = live } }
    fun up() { if (look != null) leaving = true }
    fun drop() { look = null; card = null; leaving = false }
    suspend fun leaves() { delay(LEFT_MS); drop() }

    companion object {
        /** Gone only after this long: a press is made as the finger lifts, and it may come down again. */
        const val LEFT_MS = 250L
    }
}

/** Told when a finger comes down here and when the last one lifted; takes nothing from anyone. */
internal fun Modifier.fingers(key: Any?, down: () -> Unit, up: () -> Unit): Modifier = pointerInput(key) {
    awaitEachGesture {
        awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        down()
        try { do { val e = awaitPointerEvent(PointerEventPass.Initial) } while (e.changes.any { it.pressed }) } finally { up() }
    }
}

/** The environment this phone is linked to. */
internal val LocalLinkedEnvironment = compositionLocalOf<String?> { null }

/** Before the answers: the environment that takes them can't be reached now. */
@Composable
internal fun CardAway(card: Card) {
    card.away?.let { CardLine(MossIcon.Timeout, "$it can’t be reached now. You can answer once it is back.", "card-away") }
}

/** The environment to name for this session, if its card can only be answered there: its MOSS is too old to hand the card on. */
internal fun answerThere(row: SessionRow?, linked: String?, cards: List<Card>): String? =
    row?.computer?.takeIf { linked != null && it != linked && (row.needsYou?.cards ?: 0) > 0 && cards.none { c -> c.session == row.id } }

@Composable
internal fun CardLine(icon: MossIcon, words: String, tag: String, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    Row(modifier.fillMaxWidth().testTag(tag), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        Icon(icon.vector, null, tint = c.secondary, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(6.dp))
        Text(words, style = MossType.footnote, color = c.secondary)
    }
}
