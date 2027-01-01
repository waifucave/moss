package com.waifucave.moss.phone.ui

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.Card
import com.waifucave.moss.phone.vm.CardNote
import com.waifucave.moss.phone.vm.CardsModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** The permission card in a bot's message box: one at a time, the oldest first. One that is over (answered on another device, or out of
 *  time) leaves by itself and the next one comes. */
internal fun CardsModel.asks(waiting: List<Card>): Card? =
    waiting.filter { note(it) != CardNote.expired && note(it) != CardNote.answeredElsewhere }.minByOrNull { it.issuedAt }

/**
 * The card in the message box stays there while a finger is on it, and a moment after it lifted: one that was answered elsewhere or
 * withdrawn meanwhile makes room for the next only then. What comes into the conversation moves no card: the box stands under it.
 */
internal class BoxHold {
    private var held by mutableStateOf<Card?>(null)
    private var down = false
    /** Counts the times the finger lifted: gone after [CardHold.LEFT_MS], unless it comes down again. */
    var lifts by mutableIntStateOf(0)
        private set

    fun shown(asking: Card?): Card? = held ?: asking
    /** The card that waits, whoever has a finger where: once the person answered theirs, nothing is under a finger any more. */
    fun asks(asking: Card?) { if (!down && held != null && held?.id != asking?.id) held = null }
    fun down(on: Card) { down = true; if (held == null) held = on }
    fun up() { if (down) { down = false; lifts++ } }
    suspend fun leaves() { delay(CardHold.LEFT_MS); if (!down) held = null }
}

/** The message box at rest, whose height the card's box begins and ends with. */
private val REST = 48.dp
private val BOX = RoundedCornerShape(24.dp)
/** How much of the page the box takes at most; past it the card scrolls inside. */
private const val PART_OF_PAGE = 0.62f

/**
 * A permission card in the message box's place: the box grows from its own height to what the card needs, and folds back once nothing
 * waits ([gone]). The draft, its cursor and what is attached stay with the conversation.
 */
@Composable
internal fun PermissionBox(card: Card?, hold: BoxHold, cards: CardsModel, accent: String?, gone: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val still = LocalStill.current || animationsOff()
    var last by remember { mutableStateOf(card) }
    val drawn = card ?: last
    SideEffect { if (card != null) last = card }
    var full by remember { mutableStateOf<Dp?>(null) }
    // Leave room for the private input, the third answer and the Mac's reply on a short screen.
    val extra = if (drawn != null && cards.unlocks[drawn]?.about?.field == true) REST * 2 else 0.dp
    val most = maxOf(REST, LocalConfiguration.current.screenHeightDp.dp * PART_OF_PAGE + extra)
    val height by animateDpAsState(if (card == null) REST else (full ?: REST).coerceIn(REST, most), if (still) snap() else tween(350), label = "permission-box")
    LaunchedEffect(card == null) {
        if (card != null) return@LaunchedEffect
        if (last != null) snapshotFlow { height }.first { it.value <= REST.value + 0.5f }
        gone()
    }
    LaunchedEffect(hold.lifts) { if (hold.lifts > 0) hold.leaves() }
    Box(Modifier.padding(horizontal = 22.dp).padding(bottom = if (LocalTabSpace.current > 0.dp) 10.dp else 12.dp).fillMaxWidth()
        .shadow(6.dp, BOX, ambientColor = c.text.copy(alpha = 0.25f), spotColor = c.text.copy(alpha = 0.25f))
        .clip(BOX).background(c.messageBox).border(0.5.dp, c.stroke, BOX).height(height).testTag("permission-box")) {
        if (drawn != null) key(drawn.id) {
            val scroll = rememberScrollState()
            Column(Modifier.fillMaxWidth().verticalScroll(scroll)) {
                Box(Modifier.onSizeChanged { full = with(density) { it.height.toDp() } }.padding(16.dp)) {
                    CardView(drawn, drawn.id in cards.answering, cards.note(drawn),
                        onAnswer = { o -> scope.launch { cards.answer(drawn, o) } },
                        onSettle = { if (cards.note(drawn) == CardNote.failed) cards.clearFailure(drawn) else cards.dismiss(drawn) },
                        changed = drawn.id in cards.changed, wait = cards.waitLeft(drawn), waitKey = cards.armedAt[drawn.id],
                        onOpen = { f -> cards.open(drawn, f) }, onScrolled = { o, e -> cards.scrolled(drawn, o, e) }, refusal = cards.refusals[drawn.id],
                        ticked = { cards.isTicked(it, drawn) }, onTick = { cards.toggle(it, drawn) },
                        boxesSeen = cards.boxesSeen[drawn.id + "#" + drawn.hash] ?: emptySet(), onBoxSeen = { cards.boxSeen(it, drawn) },
                        accent = accent, model = cards, onOpened = { scope.launch { scroll.animateScrollTo(scroll.maxValue) } }, boxed = true,
                        modifier = Modifier.fingers(drawn.id, { hold.down(drawn) }, hold::up).testTag("box-card-" + drawn.id))
                }
            }
        }
    }
}
