package com.waifucave.moss.phone.ui

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.Card
import com.waifucave.moss.phone.model.NoticeWords
import com.waifucave.moss.phone.model.warningsFirst
import com.waifucave.moss.phone.vm.CardNote
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.NoticesModel
import kotlinx.coroutines.launch

/** The list behind the bell as Android's own sheet over the page: half open at first, drawn up to the whole page, or by a line that opens. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NotificationsSheet(cards: CardsModel, notices: NoticesModel, bot: (Card) -> Bot?, who: (Card) -> String, accent: (Card) -> String?, opens: Boolean = false,
    /** The card that is open as the sheet comes up, by its id. */ at: String? = null,
    /** A coding agent's session, to show from its card. */ session: suspend (String) -> ConversationModel? = { null }, onDone: () -> Unit) {
    val sheet = rememberModalBottomSheetState()
    val scope = rememberCoroutineScope()
    var linked by remember { mutableStateOf<ConversationModel?>(null) }
    val openLinked: suspend (String) -> Boolean = { id -> linked = session(id); linked != null }
    ModalBottomSheet(onDismissRequest = onDone, sheetState = sheet, containerColor = drawerColor()) {
        SheetOverFaces()
        CompositionLocalProvider(LocalOpenCardSession provides openLinked) {
            NotificationsPage(cards, notices, bot, who, accent, opens, at, opened = { scope.launch { sheet.expand() } }) { onDone() }
        }
    }
    LinkedSession(linked, cards) { linked = null }
}

/**
 * A card that belongs to no conversation shows itself, in a line over whatever page is open: a press opens it. It goes once the card is answered, here or
 * anywhere. Of several, the one that came first stands here, with how many there are. [covered]: its page is open already.
 */
@Composable
internal fun LooseCardLine(cards: CardsModel, covered: Boolean, modifier: Modifier = Modifier, open: (Card) -> Unit, page: @Composable () -> Unit) {
    val c = MossTheme.colors
    val loose = if (covered) emptyList() else cards.loose
    val card = loose.firstOrNull()
    Column(modifier.fillMaxSize().background(c.background)) {
        if (card != null) {
            val title = Sealed.visible(card.about()?.question ?: cardWords(card.heading()))
            val under = if (loose.size > 1) phoneText("Needs you ({0})", loose.size) else phoneText("Needs your answer")
            Row(Modifier.statusBarsPadding().padding(horizontal = 12.dp, vertical = 6.dp).notificationGround().clickable(role = Role.Button) { open(card) }
                .heightIn(min = 56.dp).padding(horizontal = 12.dp, vertical = 10.dp).testTag("loose-card"), verticalAlignment = Alignment.CenterVertically) {
                NotificationSign(MossIcon.Hand)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    if (largeText()) Text(title, style = MossType.chat, color = c.text) else FadingText(title, MossType.chat, c.text)
                    Text(under, style = MossType.footnote, color = c.quiet)
                }
                Spacer(Modifier.width(12.dp))
                Icon(MossIcon.ChevronRight.vector, null, Modifier.size(18.dp), tint = c.quiet)
            }
        }
        Box(Modifier.weight(1f).then(if (card != null) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier)) { page() }
    }
}

/**
 * Behind MOSS's bell: what waits for the person, then what MOSS has to say, a line each. A press opens a line in place: the whole of its title,
 * what it is about, and its answers. One is open at a time.
 */
@Composable
internal fun NotificationsPage(cards: CardsModel, notices: NoticesModel, bot: (Card) -> Bot?, who: (Card) -> String, accent: (Card) -> String?, opens: Boolean = false, at: String? = null, opened: () -> Unit = {}, onDone: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val still = LocalStill.current || animationsOff()
    var open by remember { mutableStateOf(at?.let { "card-$it" }) }
    LaunchedEffect(cards) { cards.run() }
    // Opening the list marks what MOSS says as seen, also what comes while it is open.
    LaunchedEffect(notices, notices.notices.size) { notices.openedList() }
    if (opens) LaunchedEffect(cards.loaded) { if (open == null) open = cards.cards.firstOrNull()?.let { "card-" + it.id } }
    LaunchedEffect(open) { if (open != null) opened() }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp), contentAlignment = Alignment.Center) {
            Text(phoneText("Notifications"), style = MossType.title, color = c.text, modifier = Modifier.padding(horizontal = 56.dp).semantics { heading() })
            Box(Modifier.align(Alignment.CenterStart)) { RoundButton(MossIcon.Close.vector, phoneText("Close"), onClick = onDone) }
        }
        if (!cards.loaded) { Loading { cards.load() }; return@Column }
        if (cards.cards.isEmpty() && notices.notices.isEmpty() && !cards.loadFailed) { EmptyLine(phoneText("When a bot needs your answer, it shows up here."), Modifier.padding(top = 80.dp)); return@Column }
        LazyColumn(Modifier.fillMaxSize().testTag("notifications"), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (cards.loadFailed) item { UnreachableNotice(null, null, { scope.launch { cards.load() } }, Modifier.notificationGround().padding(14.dp)) }
            // In the order they came: a new one never moves the list under the person's finger.
            items(cards.cards, key = { "card-" + it.id }) { card ->
                val id = "card-" + card.id; val whose = bot(card)
                NotificationLine(id, Sealed.visible(card.about()?.question ?: cardWords(card.heading())), whose?.name ?: if (card.bot == null && card.session == null) cards.place(card) ?: "MOSS" else who(card), open == id, still, { open = if (open == id) null else id },
                    sign = { if (whose != null) BotPicture(whose, size = 30.dp) else NotificationSign(MossIcon.Hand) }) {
                    CardView(card, card.id in cards.answering, cards.note(card),
                        onAnswer = { o -> scope.launch { cards.answer(card, o) } },
                        onSettle = { if (cards.note(card) == CardNote.failed) cards.clearFailure(card) else cards.dismiss(card) },
                        changed = card.id in cards.changed, wait = cards.waitLeft(card), waitKey = cards.armedAt[card.id], onOpen = { f -> cards.open(card, f) },
                        onScrolled = { o, e -> cards.scrolled(card, o, e) }, refusal = cards.refusals[card.id],
                        ticked = { cards.isTicked(it, card) }, onTick = { cards.toggle(it, card) },
                        boxesSeen = cards.boxesSeen[card.id + "#" + card.hash] ?: emptySet(), onBoxSeen = { cards.boxSeen(it, card) }, accent = accent(card), model = cards, boxed = true, titled = false)
                }
            }
            if (notices.notices.isNotEmpty()) notices.dismissalError?.let { why -> item { Text(why, style = MossType.footnote, color = c.secondary) } }
            items(notices.notices.warningsFirst, key = { "notice-" + it.id }) { n ->
                val id = "notice-" + n.id; val tint = n.warning?.tint()
                NotificationLine(id, PhoneWords.told(n.told, n.text, n.warning?.code), "MOSS", open == id, still, { open = if (open == id) null else id }, tint, sign = { NotificationSign(if (n.warning == null) MossIcon.Info else MossIcon.Alert, tint) }) {
                    n.said?.let { Text(PhoneWords.told(n.toldSaid, it, n.warning?.code), style = MossType.chat, color = tint?.ink ?: c.text, modifier = Modifier.padding(bottom = 12.dp)) }
                    n.detail?.let { Text(it, style = MossType.line, color = c.quiet, modifier = Modifier.padding(bottom = 12.dp)) }
                    FilledTonalButton({ scope.launch { notices.dismiss(n.id) } }, Modifier.fillMaxWidth(), colors = if (tint == null) answerColours(null, true) else ButtonDefaults.filledTonalButtonColors(tint.ink.copy(alpha = .1f), tint.ink)) { Text(phoneText(NoticeWords.dismiss), style = MossType.chat) }
                }
            }
        }
    }
}

@Composable
private fun Modifier.notificationGround(tint: CardTint? = null): Modifier = fillMaxWidth().clip(BUBBLE_SHAPE).let {
    if (tint == null) it.background(MossTheme.colors.cardGround).bubbleRim() else it.background(tint.ground).border(1.dp, tint.rim, BUBBLE_SHAPE)
}

/** One line: whose it is, what it is, and an arrow. Open, the whole of its title, and the rest under it. */
@Composable
private fun NotificationLine(id: String, title: String, whose: String, open: Boolean, still: Boolean, press: () -> Unit, tint: CardTint? = null, sign: @Composable () -> Unit, more: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    val turn by animateFloatAsState(if (open) 180f else 0f, if (still) snap() else tween(300), label = "notification")
    Column(Modifier.notificationGround(tint).then(if (still) Modifier else Modifier.animateContentSize(tween(300)))) {
        Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = press).semantics(mergeDescendants = true) { contentDescription = "$whose: $title"; stateDescription = if (open) phoneText("Open") else phoneText("Closed") }
            .heightIn(min = 56.dp).padding(start = 12.dp, end = 16.dp, top = 12.dp, bottom = 12.dp).testTag(id), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) { sign() }
            Spacer(Modifier.width(12.dp))
            if (open || largeText()) Text(title, Modifier.weight(1f), style = MossType.chat, color = tint?.ink ?: c.text) else FadingText(title, MossType.chat, tint?.ink ?: c.text, Modifier.weight(1f))
            Spacer(Modifier.width(12.dp))
            Icon(MossIcon.ChevronDown.vector, null, Modifier.size(18.dp).rotate(turn), tint = tint?.ink ?: c.quiet)
        }
        if (open) Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 16.dp), content = more)
    }
}

@Composable
private fun NotificationSign(icon: MossIcon, tint: CardTint? = null) {
    val c = MossTheme.colors
    Box(Modifier.size(32.dp).background(tint?.ground ?: c.softButton, CircleShape), contentAlignment = Alignment.Center) { Icon(icon.vector, null, Modifier.size(20.dp), tint = tint?.ink ?: c.quiet) }
}
