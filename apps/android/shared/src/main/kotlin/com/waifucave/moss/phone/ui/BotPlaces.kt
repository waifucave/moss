package com.waifucave.moss.phone.ui

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.res.painterResource
import com.waifucave.moss.phone.R
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.BotState
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.HostDraftStore
import com.waifucave.moss.phone.vm.SessionBadge
import com.waifucave.moss.phone.vm.SettingsModel
import com.waifucave.moss.phone.vm.badge
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.role
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.waifucave.moss.phone.model.Pt
import com.waifucave.moss.phone.model.ScreenWork
import com.waifucave.moss.phone.vm.BotScreenModel
import com.waifucave.moss.phone.vm.ScreenDisplaysModel
import com.waifucave.moss.phone.vm.TabWatchModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/** What a bot has beside its chat: each a block of the last tab, and may stand in the bar itself. */
internal val botPlaces = listOf(PhoneTab.Plugins, PhoneTab.Routines, PhoneTab.Computer, PhoneTab.Agents, PhoneTab.Library, PhoneTab.Screen)

/** The order of the blocks and which of them stand in the bar, kept on this phone; [prefs] null: a picture's or a test's. */
internal class BotPlacesBar(private val prefs: SharedPreferences?) {
    constructor(context: Context, real: Boolean) : this(if (real) context.getSharedPreferences("moss.places", Context.MODE_PRIVATE) else null)
    private fun read(key: String) = prefs?.getString(key, null)?.split(",")?.mapNotNull { name -> botPlaces.firstOrNull { it.name == name } }
    private fun keep(key: String, all: List<PhoneTab>) { prefs?.edit()?.putString(key, all.joinToString(",") { it.name })?.apply() }
    var pinned by mutableStateOf(read("bar") ?: listOf(PhoneTab.Routines, PhoneTab.Library))
        private set
    var order by mutableStateOf(read("order").orEmpty().let { kept -> kept + botPlaces.filter { it !in kept } })
        private set
    val full: Boolean get() = pinned.size >= MOST
    /** The bar: the chat, what is pinned, and the blocks' own tab. */
    val tabs: List<PhoneTab> get() = listOf(PhoneTab.Chat) + pinned + PhoneTab.More
    fun toggle(place: PhoneTab) {
        if (place in pinned) pinned = pinned - place else if (!full) pinned = pinned + place else return
        keep("bar", pinned)
    }
    fun move(place: PhoneTab, to: Int) {
        val rest = order - place
        order = rest.take(to.coerceIn(0, rest.size)) + place + rest.drop(to.coerceIn(0, rest.size))
        keep("order", order)
    }
    /** With the chat and the blocks' own tab, five is what the bar holds. */
    companion object { const val MOST = 3 }
}

private val BLOCK = RoundedCornerShape(26.dp)

/** The other app on this phone. It is only brought to the front, as a press on its icon does: nothing is given to it. */
internal const val MOSS_CODE = "com.waifucave.moss.code.android"
internal fun openMossCode(context: Context): Boolean {
    val open = context.packageManager.getLaunchIntentForPackage(MOSS_CODE) ?: return false
    return runCatching { context.startActivity(open) }.isSuccess
}

/** The blocks: a press opens one, a hold offers its place in the bar and their order. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BotPlacesPage(bot: Bot, bar: BotPlacesBar, openPanel: () -> Unit, onSettings: () -> Unit, onSearch: () -> Unit, open: (PhoneTab) -> Unit) {
    val c = MossTheme.colors
    val haptic = LocalHapticFeedback.current
    var ordering by remember { mutableStateOf(false) }
    var dragged by remember { mutableStateOf<PhoneTab?>(null) }
    val demo = LocalDemoExamples.current != null
    val grid = rememberLazyGridState()
    val accent = remember(bot.name, bot.face) { CardPalette.botAccent(bot.name, bot.face) }
    androidx.activity.compose.BackHandler(ordering) { ordering = false }
    Box(Modifier.fillMaxSize().background(c.background)) {
        LazyVerticalGrid(GridCells.Fixed(2), state = grid, horizontalArrangement = Arrangement.spacedBy(15.dp), verticalArrangement = Arrangement.spacedBy(15.dp),
            contentPadding = PaddingValues(start = 22.dp, end = 22.dp, top = 14.dp, bottom = 80.dp + LocalTabSpace.current), userScrollEnabled = dragged == null,
            modifier = Modifier.fillMaxSize().statusBarsPadding().padding(top = 64.dp).testTag("places").then(if (!ordering) Modifier else Modifier.pointerInput(bar) {
                var at = androidx.compose.ui.geometry.Offset.Zero
                fun under() = grid.layoutInfo.visibleItemsInfo.firstOrNull { at.x >= it.offset.x && at.x < it.offset.x + it.size.width && at.y >= it.offset.y && at.y < it.offset.y + it.size.height }?.key as? PhoneTab
                detectDragGestures(onDragStart = { at = it; dragged = under(); if (dragged != null) haptic.performHapticFeedback(HapticFeedbackType.LongPress) },
                    onDragEnd = { dragged = null }, onDragCancel = { dragged = null }) { change, by ->
                    change.consume(); at += by
                    val one = dragged; val over = under()
                    if (one != null && over != null && over != one) bar.move(one, bar.order.indexOf(over))
                }
            })) {
            items(bar.order, key = { it }) { place ->
                var menu by remember { mutableStateOf(false) }
                val on = place in bar.pinned
                Box(Modifier.animateItem()) {
                    Column(Modifier.fillMaxWidth().heightIn(min = 110.dp).alpha(if (dragged == place) 0.35f else 1f).clip(BLOCK).background(c.botBubble)
                        .then(if (ordering) Modifier.semantics {
                            customActions = listOf(CustomAccessibilityAction(phoneText("Move earlier")) { bar.move(place, bar.order.indexOf(place) - 1); true }, CustomAccessibilityAction(phoneText("Move later")) { bar.move(place, bar.order.indexOf(place) + 1); true })
                        } else Modifier.combinedClickable(role = Role.Button, onLongClickLabel = phoneText("More"), onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); menu = true }) { open(place) })
                        .padding(19.dp).testTag("place-" + place.name)) {
                        Text(phoneText(place.title), style = MossType.chat.copy(fontWeight = FontWeight.Medium), color = c.text)
                        Spacer(Modifier.weight(1f).heightIn(min = 12.dp))
                        // The bot's own colour for its screen alone: the others belong to all of MOSS.
                        Icon(place.icon.vector, null, Modifier.size(26.dp), tint = if (place == PhoneTab.Screen && accent != null) CardPalette.readable(CardPalette.bubble(accent, c.dark), c.botBubble, c.dark) else c.text)
                    }
                    DropdownMenu(menu, { menu = false }, shape = RoundedCornerShape(24.dp), containerColor = c.card) {
                        DropdownMenuItem({ Text(phoneText("Reorder")) }, { menu = false; ordering = true }, leadingIcon = { Icon(MossIcon.SwapVertical.vector, null) })
                        DropdownMenuItem({ Text(if (on) phoneText("Unpin from tab bar") else phoneText("Pin to tab bar")) }, { menu = false; bar.toggle(place) }, enabled = on || !bar.full,
                            leadingIcon = { Icon((if (on) MossIcon.Unpin else MossIcon.Pin).vector, null) })
                    }
                }
            }
            if (!demo) item(span = { GridItemSpan(2) }) { MossCodeBlock(enabled = !ordering) }
            item(span = { GridItemSpan(2) }) {
                Text(if (ordering) phoneText("Drag a block to move it") else phoneText("Tap and hold a block to pin it to the tab bar"), style = MossType.footnote, color = c.quiet, textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(top = 9.dp, start = 10.dp, end = 10.dp))
            }
        }
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp)) {
            PanelButton(openPanel, rail = true)
            Spacer(Modifier.weight(1f))
            if (ordering) RoundButton(MossIcon.Check.vector, phoneText("Done")) { ordering = false }
            else RoundButton(MossIcon.Gear.vector, phoneText("Settings"), onClick = onSettings)
        }
        // Where the message box stands on the chat's page: it opens the search over all bots.
        if (!ordering) Row(Modifier.align(Alignment.BottomCenter).padding(bottom = LocalTabSpace.current + 10.dp).padding(horizontal = 22.dp).fillMaxWidth().heightIn(min = 48.dp)
            .shadowed().clip(CircleShape).background(c.messageBox).clickable(role = Role.Button, onClick = onSearch).testTag("places-search").padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(MossIcon.Search.vector, null, Modifier.size(22.dp), tint = c.text)
            Text(phoneText("Search"), style = MossType.chat, color = c.quiet, textAlign = TextAlign.Center, modifier = Modifier.weight(1f).padding(end = 22.dp))
        }
    }
}

/** The other app: under the bot's own blocks, as wide as two, with the sign of what leaves this app. */
@Composable
private fun MossCodeBlock(enabled: Boolean) {
    val c = MossTheme.colors
    val context = androidx.compose.ui.platform.LocalContext.current
    var missing by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().heightIn(min = 110.dp).alpha(if (enabled) 1f else 0.35f).clip(BLOCK).background(c.botBubble)
        .clickable(enabled = enabled, role = Role.Button, onClickLabel = phoneText("Opens the MOSS Code app")) { if (!openMossCode(context)) missing = true }
        .padding(19.dp).testTag("open-moss-code")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("MOSS Code", style = MossType.chat.copy(fontWeight = FontWeight.Medium), color = c.text, modifier = Modifier.weight(1f))
            Icon(MossIcon.ArrowUpRight.vector, null, Modifier.size(18.dp), tint = c.quiet)
        }
        Spacer(Modifier.weight(1f).heightIn(min = 12.dp))
        Icon(MossIcon.Code.vector, null, Modifier.size(26.dp), tint = c.text)
    }
    if (missing) AlertDialog(onDismissRequest = { missing = false }, containerColor = c.card, title = { Text(phoneText("MOSS Code isn’t on this phone")) },
        text = { Text(phoneText("Install it to work with your coding agents from here.")) },
        confirmButton = { TextButton({ missing = false }) { Text("OK") } })
}

@Composable
internal fun Modifier.shadowed(shape: androidx.compose.ui.graphics.Shape = CircleShape): Modifier {
    val ink = MossTheme.colors.text.copy(alpha = 0.25f)
    return graphicsLayer { shadowElevation = 6.dp.toPx(); this.shape = shape; ambientShadowColor = ink; spotShadowColor = ink }
}

/** One of the places as a page: with the side panel's button where it stands in the bar, else with the arrow back to the blocks. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PlacePage(title: String, nav: @Composable () -> Unit, actions: @Composable RowScope.() -> Unit = {}, foot: (@Composable () -> Unit)? = null, body: @Composable (PaddingValues) -> Unit) {
    val c = MossTheme.colors
    Scaffold(containerColor = c.background, topBar = {
        CenterAlignedTopAppBar(modifier = Modifier.softTop(), title = { NameText(title, MossType.title, c.text) }, navigationIcon = { Box(Modifier.padding(start = 8.dp)) { nav() } }, actions = { actions(); Spacer(Modifier.width(8.dp)) },
            colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = Color.Transparent))
    }, bottomBar = { foot?.let { Box(Modifier.then(if (LocalTabSpace.current == 0.dp) Modifier.navigationBarsPadding() else Modifier).imePadding().padding(bottom = LocalTabSpace.current)) { it() } } }) { pad -> body(pad) }
}

/** A page with nothing on it: one line, what will be there or what to do. */
@Composable
internal fun EmptyLine(words: String, modifier: Modifier = Modifier) =
    Text(words, style = MossType.chat, color = MossTheme.colors.quiet, textAlign = TextAlign.Center, modifier = modifier.fillMaxWidth().padding(horizontal = 32.dp))
@Composable
internal fun EmptyPage(words: String) = Box(Modifier.fillMaxSize().padding(bottom = LocalTabSpace.current), contentAlignment = Alignment.Center) { EmptyLine(words) }

/** Rows that belong together: a message's grey and corner with the rim. */
@Composable
internal fun RowsCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    Column(modifier.fillMaxWidth().clip(BUBBLE_SHAPE).background(c.botBubble).bubbleRim(), content = content)
}
/** The thin line between two rows, from where the words begin. */
@Composable
internal fun RowLine(start: Dp) = Box(Modifier.padding(start = start).fillMaxWidth().height(0.5.dp).background(rimColour()))

/** The person's environments: a press opens that one's screen. */
@Composable
internal fun ComputersPage(model: SettingsModel, nav: @Composable () -> Unit) {
    val c = MossTheme.colors
    val open = LocalOpenEnvironmentScreen.current
    if (inFront()) LaunchedEffect(model) { model.load() }
    PlacePage(phoneText("Environment"), nav) { pad ->
        val all = model.environments
        if (all.isEmpty()) { if (model.loadedSettings) EmptyPage(phoneText("Your environments show up here.")) else Loading { model.load() }; return@PlacePage }
        LazyColumn(Modifier.fillMaxSize().testTag("computers"), contentPadding = PaddingValues(start = 19.dp, end = 19.dp, top = pad.calculateTopPadding() + 10.dp, bottom = LocalTabSpace.current + 20.dp)) {
            item {
                RowsCard {
                    all.forEachIndexed { i, one ->
                        if (i > 0) RowLine(60.dp)
                        Row(Modifier.fillMaxWidth().clickable(enabled = one.online && open != null, role = Role.Button, onClickLabel = phoneText("Open its screen")) { open?.invoke(one.computer) }.heightIn(min = 54.dp).padding(horizontal = 18.dp, vertical = 8.dp).testTag("computer-" + one.computer),
                            verticalAlignment = Alignment.CenterVertically) {
                            Icon(MossIcon.Laptop.vector, null, Modifier.size(24.dp), tint = if (one.online) c.text else c.quiet)
                            Spacer(Modifier.width(18.dp))
                            FadingText(one.computer, MossType.chat, if (one.online) c.text else c.quiet, Modifier.weight(1f))
                            Text(if (one.online) phoneText("Online") else phoneText("Offline"), style = MossType.line, color = c.quiet)
                            Spacer(Modifier.width(8.dp))
                            Icon(MossIcon.ChevronRight.vector, null, Modifier.size(16.dp), tint = c.quiet)
                        }
                    }
                }
                Text(phoneText("See and use an environment’s screen from here."), style = MossType.footnote, color = c.quiet, modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp))
            }
        }
    }
}

/**
 * What the bot works on now: an app or the screen, in the pictures it takes itself, with "Take over"; else the tab it works in, the same way; or the line that says when
 * something will be here.
 */
@Composable
internal fun BotScreenPage(bot: Bot, model: ConversationModel, client: EngineClient, screen: BotScreenModel = remember(bot.id, client) { BotScreenModel(bot, client) }, /** The card that opened it, as it was pressed: its environment and its tab alone are shown. */ card: ScreenWork? = null, nav: @Composable () -> Unit) {
    if (LocalDemoExamples.current != null) {
        PlacePage(phoneText("{0}’s screen", bot.name), nav) { EmptyPage(phoneText("With a paired environment, you can watch your bot use the browser here.")) }
        return
    }
    if (inFront()) LaunchedEffect(screen) { screen.follow() }
    val kept = LocalOpenScreens.current
    // In the person's hands as Android started the window again: it still is.
    var taken by remember(screen) { mutableStateOf(kept?.held?.takeIf { it.of == bot.id }?.let { screen.takeOver(it.on) }) }
    // Looked at again while the page is open: the bot may begin or end with a tab.
    var cards by remember(model, card) { mutableStateOf<TabWatchModel?>(null) }
    if (inFront()) LaunchedEffect(model, card) {
        while (true) {
            if (card == null) model.refreshBrowser()
            else cards = model.watchCard(card.computer, card.tab, cards)
            delay(4_000)
        }
    }
    // Whose it is (its block and its tab are called "Screen"); at the foot, where the message box stands on the chat's page and as large.
    val tab = model.browserTab.takeIf { card == null }
    val live = remember(tab?.id, model) { if (tab == null) null else model.watchModel() }
    val watched = if (card == null) live else cards
    val foot: (@Composable () -> Unit)? = when {
        screen.canTakeOver -> ({ TakeOver { taken = screen.takeOver() } })
        screen.now == null && screen.read && watched?.canTakeOver == true -> ({ TakeOver(tag = "tab-take-over") { watched.takeOverNow() } })
        else -> null
    }
    PlacePage(phoneText("{0}’s screen", bot.name), nav, foot = foot) { pad ->
        val under = maxOf(pad.calculateBottomPadding(), LocalTabSpace.current) + 20.dp
        if (screen.now != null) Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = pad.calculateTopPadding() + 10.dp, bottom = under).padding(horizontal = 19.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            BotAtWork(screen)
        } else if (!screen.read) Unit
        else if (watched == null) EmptyPage(if (screen.away) phoneText("Your environment can’t be reached right now.") else phoneText("When {0} uses a tool that shows its work, like the browser, you can watch it here.", bot.name))
        else {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = pad.calculateTopPadding() + 10.dp, bottom = under).padding(horizontal = 19.dp)) { TabWatchInPlace(watched) }
        }
    }
    // The bot goes on however the page is left; the environment gives it back by itself if this phone is gone.
    taken?.let { displays ->
        Dialog(onDismissRequest = { taken = null }, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
            val context = LocalContext.current
            Stands(kept, displays, put = { held = OpenScreens.Held(bot.id, displays.on) }, gone = { held = null })
            // (Not while the window starts again: the environment waits a few seconds for the page that comes then, which takes it once more, and nobody is told to go on.)
            DisposableEffect(displays) { onDispose { if (!context.startsAgain()) CoroutineScope(Dispatchers.Main).launch { displays.giveBack(); screen.look() } } }
            Box(Modifier.coversFaces()) { ScreenFlow(displays, bot.name, title = phoneText("{0}’s screen", bot.name), leave = phoneText("Give back")) { taken = null } }
        }
    }
}

/** The bot's own picture with its pointer, and what it does. */
@Composable
internal fun BotAtWork(screen: BotScreenModel) {
    val c = MossTheme.colors
    val shape = RoundedCornerShape(12.dp)
    Column(Modifier.widthIn(max = 640.dp).fillMaxWidth()) {
        val says = phoneText("{0}'s screen: {1}", screen.bot.name, screen.title)
        val image = screen.picture?.image
        Box(Modifier.fillMaxWidth().aspectRatio(if (image == null) 1.6f else image.width / image.height.toFloat()).clip(shape).background(c.softButton).border(0.5.dp, c.stroke, shape)
            .testTag("bot-screen-picture").clearAndSetSemantics { contentDescription = says; role = Role.Image }) {
            if (image == null) Icon(MossIcon.Monitor.vector, null, Modifier.size(40.dp).align(Alignment.Center), tint = c.quiet)
            else {
                Image(image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                screen.now?.pointer?.let { BotPointer(screen.bot, it) }
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 12.dp, start = 4.dp, end = 4.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            FadingText(screen.title, MossType.body, c.text, Modifier.weight(1f).testTag("bot-screen-line"),
                // (Whole with large letters, and always where it names the device that has the screen.)
                maxLines = if (LocalDensity.current.fontScale > 1.3f || screen.now?.work?.taken != null) Int.MAX_VALUE else 1)
            // What it works the screen with.
            Image(painterResource(R.drawable.opensky), phoneText("OpenSky"), Modifier.size(28.dp))
        }
    }
}

@Composable
internal fun TakeOver(modifier: Modifier = Modifier.padding(horizontal = 22.dp).padding(bottom = 10.dp).fillMaxWidth(), tag: String = "screen-take-over", onTake: () -> Unit) {
    val c = MossTheme.colors
    Box(modifier.heightIn(min = 48.dp).clip(CircleShape).background(c.inverse).clickable(role = Role.Button, onClick = onTake).testTag(tag), Alignment.Center) {
        Text(phoneText("Take over"), style = MossType.body, color = c.onInverse)
    }
}

/** A bot's pointer over its picture: in its colour, with its name, at a place given as parts of the picture. It grows with the picture, and stays readable on a phone. */
@Composable
internal fun BotPointer(bot: Bot, at: Pt) {
    val tint = CardPalette.botAccent(bot.name, bot.face)?.let { CardPalette.bubble(it, false) } ?: Color.Black
    val d = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val scale = (maxWidth.value / 640f).coerceIn(0.75f, 1.6f)
        val x = maxWidth.value * at.x.toFloat()
        val y = maxHeight.value * at.y.toFloat()
        Canvas(Modifier.fillMaxSize()) {
            val u = scale * density
            val arrow = Path().apply {
                listOf(0f to 0f, 0f to 16.2f, 3.9f to 12.6f, 6.4f to 18.4f, 9f to 17.3f, 6.6f to 11.6f, 11.8f to 11.4f).forEachIndexed { i, (px, py) ->
                    val tx = x * density + px * u
                    val ty = y * density + py * u
                    if (i == 0) moveTo(tx, ty) else lineTo(tx, ty)
                }
                close()
            }
            drawPath(arrow, tint)
            drawPath(arrow, Color.White, style = Stroke(1.4f * u, join = StrokeJoin.Round))
        }
        val room = constraints
        FadingText(bot.name, color = Color.White, style = androidx.compose.material3.LocalTextStyle.current.copy(fontSize = with(d) { (9.5f * scale).dp.toSp() }, lineHeight = with(d) { (12f * scale).dp.toSp() }, fontWeight = FontWeight.SemiBold),
            modifier = Modifier.layout { m, _ ->
                val p = m.measure(Constraints(maxWidth = room.maxWidth))
                val edge = 4.dp.roundToPx()
                layout(p.width, p.height) {
                    p.place(((x + 13 * scale).dp.roundToPx()).coerceIn(edge, maxOf(edge, room.maxWidth - p.width - edge)), ((y + 17 * scale).dp.roundToPx()).coerceIn(edge, maxOf(edge, room.maxHeight - p.height - edge)))
                }
            }.background(tint, CircleShape).padding(horizontal = (6 * scale).dp, vertical = (2.5f * scale).dp))
    }
}
internal val LIVE = Color(0xFF34C759)

/** The coding agents every bot started, by the bot: what each is doing now; one opens over the page. */
internal class AgentsOf(val bot: Bot, val agents: List<SessionRow>)
/** What runs or waits for the person stands first, then the newest; and the bot whose agent moved last. */
internal fun agentsByBot(bots: List<Bot>, sessions: List<SessionRow>): List<AgentsOf> {
    val by = sessions.filter { it.isBotsWork && it.archived != true }.sortedWith(compareByDescending<SessionRow> { it.stillGoing }.thenByDescending { it.updatedAt }).groupBy { it.bot }
    return bots.mapNotNull { bot -> by[bot.id]?.let { AgentsOf(bot, it) } }.sortedByDescending { g -> g.agents.maxOf { it.updatedAt } }
}
/** It runs, waits on something, or waits for the person. */
internal val SessionRow.stillGoing: Boolean get() = badge == SessionBadge.running || badge == SessionBadge.waiting || badge == SessionBadge.needsYou || isTask
/** So many of a bot's agents stand there at once, and all that still do something. */
internal const val AGENTS_FIRST = 3
internal fun shownAgents(all: List<SessionRow>, whole: Boolean, first: Int = AGENTS_FIRST): List<SessionRow> =
    if (whole || all.size <= first + 1) all else all.filterIndexed { i, row -> i < first || row.stillGoing }

@Composable
internal fun AgentsPage(client: EngineClient, cards: CardsModel, hostID: String, draftStore: HostDraftStore, nav: @Composable () -> Unit) {
    val c = MossTheme.colors
    var groups by remember { mutableStateOf<List<AgentsOf>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var whole by remember { mutableStateOf(emptySet<String>()) }
    var opened by remember { mutableStateOf<ConversationModel?>(null) }
    if (inFront()) LaunchedEffect(client) {
        while (true) {
            try { groups = agentsByBot(client.bots(), client.sessions()); failed = false }
            catch (e: CancellationException) { throw e } catch (_: Exception) { failed = groups == null }
            if (client is com.waifucave.moss.phone.demo.DemoEngineClient) break
            delay(5_000)
        }
    }
    PlacePage(phoneText("Agents"), nav) { pad ->
        val all = groups
        when {
            failed -> EmptyPage(phoneText("Your environment can’t be reached right now."))
            all == null -> Loading { }
            all.isEmpty() -> EmptyPage(phoneText("When a bot hands work to a coding agent, you can follow it here."))
            else -> {
                val list = rememberLazyListState()
                BoxWithConstraints {
                    // Two blocks stand beside each other where there is room; two rows of a bot's agents are there at once, three where one stands alone.
                    val beside = if (maxWidth - 40.dp >= 520.dp) 2 else 1
                    LazyColumn(Modifier.fillMaxSize().softFoot(LocalTabSpace.current) { list.canScrollForward }.testTag("agents"), list, contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = pad.calculateTopPadding() + 8.dp, bottom = LocalTabSpace.current + 24.dp), verticalArrangement = Arrangement.spacedBy(28.dp)) {
                        items(all, key = { it.bot.id }) { group ->
                            val shown = shownAgents(group.agents, group.bot.id in whole, if (beside == 2) 4 else AGENTS_FIRST)
                            Column(Modifier.testTag("agents-" + group.bot.id), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp).semantics(mergeDescendants = true) { heading() }, verticalAlignment = Alignment.CenterVertically) {
                                    BotPicture(group.bot, (group.bot.state ?: BotState.idle).faceMood, 28.dp)
                                    Spacer(Modifier.width(10.dp))
                                    NameText(group.bot.name, MossType.chat.copy(fontWeight = FontWeight.SemiBold), c.text)
                                }
                                for (line in shown.chunked(beside)) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    for (row in line) SessionBlock(row.id, if (row.isTask) phoneText("A copy of it") else AgentLook.of(row.backend).name, null, Modifier.weight(1f), given = row) {
                                        opened = ConversationModel(ConversationModel.Source.OfSession(row), client, hostID = hostID, draftStore = draftStore); true
                                    }
                                    repeat(beside - line.size) { Spacer(Modifier.weight(1f)) }
                                }
                                val more = group.agents.size - shown.size
                                if (more > 0) Text(phoneText("Show {0} more", more), style = MossType.line, color = c.quiet, modifier = Modifier.clickable(role = Role.Button) { whole = whole + group.bot.id }.heightIn(min = 48.dp).padding(horizontal = 4.dp, vertical = 14.dp).testTag("agents-more"))
                            }
                        }
                    }
                }
            }
        }
    }
    LinkedSession(opened, cards) { opened = null }
}
