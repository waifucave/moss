package com.waifucave.moss.phone.ui

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.tween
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

/** The blocks: a press opens one, a hold offers its place in the bar and their order. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BotPlacesPage(bot: Bot, bar: BotPlacesBar, openPanel: () -> Unit, onSettings: () -> Unit, onSearch: () -> Unit, open: (PhoneTab) -> Unit) {
    val c = MossTheme.colors
    val haptic = LocalHapticFeedback.current
    var ordering by remember { mutableStateOf(false) }
    var dragged by remember { mutableStateOf<PhoneTab?>(null) }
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
                            customActions = listOf(CustomAccessibilityAction("Move earlier") { bar.move(place, bar.order.indexOf(place) - 1); true }, CustomAccessibilityAction("Move later") { bar.move(place, bar.order.indexOf(place) + 1); true })
                        } else Modifier.combinedClickable(role = Role.Button, onLongClickLabel = "More", onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); menu = true }) { open(place) })
                        .padding(19.dp).testTag("place-" + place.name)) {
                        Text(place.title, style = MossType.chat.copy(fontWeight = FontWeight.Medium), color = c.text)
                        Spacer(Modifier.weight(1f).heightIn(min = 12.dp))
                        // The bot's own colour for its screen alone: the others belong to all of MOSS.
                        Icon(place.icon.vector, null, Modifier.size(26.dp), tint = if (place == PhoneTab.Screen && accent != null) CardPalette.readable(CardPalette.bubble(accent, c.dark), c.botBubble, c.dark) else c.text)
                    }
                    DropdownMenu(menu, { menu = false }, shape = RoundedCornerShape(24.dp), containerColor = c.card) {
                        DropdownMenuItem({ Text("Reorder") }, { menu = false; ordering = true }, leadingIcon = { Icon(MossIcon.SwapVertical.vector, null) })
                        DropdownMenuItem({ Text(if (on) "Unpin from tab bar" else "Pin to tab bar") }, { menu = false; bar.toggle(place) }, enabled = on || !bar.full,
                            leadingIcon = { Icon((if (on) MossIcon.Unpin else MossIcon.Pin).vector, null) })
                    }
                }
            }
            item(span = { GridItemSpan(2) }) {
                Text(if (ordering) "Drag a block to move it" else "Tap and hold a block to pin it to the tab bar", style = MossType.footnote, color = c.quiet, textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(top = 9.dp, start = 10.dp, end = 10.dp))
            }
        }
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp)) {
            PanelButton(openPanel, rail = true)
            Spacer(Modifier.weight(1f))
            if (ordering) RoundButton(MossIcon.Check.vector, "Done") { ordering = false }
            else RoundButton(MossIcon.Gear.vector, "Settings", onClick = onSettings)
        }
        // Where the message box stands on the chat's page: it opens the search over all bots.
        if (!ordering) Row(Modifier.align(Alignment.BottomCenter).padding(bottom = LocalTabSpace.current + 10.dp).padding(horizontal = 22.dp).fillMaxWidth().heightIn(min = 48.dp)
            .shadowed().clip(CircleShape).background(c.messageBox).clickable(role = Role.Button, onClick = onSearch).testTag("places-search").padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(MossIcon.Search.vector, null, Modifier.size(22.dp), tint = c.text)
            Text("Search", style = MossType.chat, color = c.quiet, textAlign = TextAlign.Center, modifier = Modifier.weight(1f).padding(end = 22.dp))
        }
    }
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
    }, bottomBar = { foot?.let { Box(Modifier.imePadding().padding(bottom = LocalTabSpace.current)) { it() } } }) { pad -> body(pad) }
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
    PlacePage("Computer", nav) { pad ->
        val all = model.environments
        if (all.isEmpty()) { if (model.loadedSettings) EmptyPage("Your environments show up here.") else Loading { model.load() }; return@PlacePage }
        LazyColumn(Modifier.fillMaxSize().testTag("computers"), contentPadding = PaddingValues(start = 19.dp, end = 19.dp, top = pad.calculateTopPadding() + 10.dp, bottom = LocalTabSpace.current + 20.dp)) {
            item {
                RowsCard {
                    all.forEachIndexed { i, one ->
                        if (i > 0) RowLine(60.dp)
                        Row(Modifier.fillMaxWidth().clickable(enabled = one.online && open != null, role = Role.Button, onClickLabel = "Open its screen") { open?.invoke(one.computer) }.heightIn(min = 54.dp).padding(horizontal = 18.dp, vertical = 8.dp).testTag("computer-" + one.computer),
                            verticalAlignment = Alignment.CenterVertically) {
                            Icon(MossIcon.Laptop.vector, null, Modifier.size(24.dp), tint = if (one.online) c.text else c.quiet)
                            Spacer(Modifier.width(18.dp))
                            FadingText(one.computer, MossType.chat, if (one.online) c.text else c.quiet, Modifier.weight(1f))
                            Text(if (one.online) "Online" else "Offline", style = MossType.line, color = c.quiet)
                            Spacer(Modifier.width(8.dp))
                            Icon(MossIcon.ChevronRight.vector, null, Modifier.size(16.dp), tint = c.quiet)
                        }
                    }
                }
                Text("See and use an environment\u2019s screen from here.", style = MossType.footnote, color = c.quiet, modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp))
            }
        }
    }
}

/** What the bot is looking at now: the tab it works in, live, or the line that says when something will be here. */
@Composable
internal fun BotScreenPage(bot: Bot, model: ConversationModel, nav: @Composable () -> Unit) {
    // Looked at again while the page is open: the bot may begin or end with a tab.
    if (inFront()) LaunchedEffect(model) { while (true) { model.refreshBrowser(); delay(4_000) } }
    PlacePage("Screen", nav) { pad ->
        val tab = model.browserTab
        if (tab == null) EmptyPage("When ${bot.name} uses a tool that shows its work, like the browser, you can watch it here.")
        else {
            val watched = remember(tab.id, model) { model.watchModel() } ?: return@PlacePage
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = pad.calculateTopPadding() + 10.dp, bottom = LocalTabSpace.current + 20.dp).padding(horizontal = 19.dp)) { TabWatchInPlace(watched) }
        }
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
internal fun shownAgents(all: List<SessionRow>, whole: Boolean): List<SessionRow> =
    if (whole || all.size <= AGENTS_FIRST + 1) all else all.filterIndexed { i, row -> i < AGENTS_FIRST || row.stillGoing }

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
            delay(5_000)
        }
    }
    PlacePage("Agents", nav) { pad ->
        val all = groups
        when {
            failed -> EmptyPage("Your environment can\u2019t be reached right now.")
            all == null -> Loading { }
            all.isEmpty() -> EmptyPage("When a bot hands work to a coding agent, you can follow it here.")
            else -> {
                val places = all.flatMap { it.agents }.map { it.computer }.distinct().size > 1
                val list = rememberLazyListState()
                LazyColumn(Modifier.fillMaxSize().softFoot(LocalTabSpace.current) { list.canScrollForward }.testTag("agents"), list, contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = pad.calculateTopPadding() + 8.dp, bottom = LocalTabSpace.current + 24.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    items(all, key = { it.bot.id }) { group ->
                        val shown = shownAgents(group.agents, group.bot.id in whole)
                        RowsCard(Modifier.testTag("agents-" + group.bot.id)) {
                            Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, top = 14.dp, bottom = 6.dp).semantics(mergeDescendants = true) { heading() }, verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.width(32.dp), contentAlignment = Alignment.Center) { BotFace(group.bot.name, group.bot.face, (group.bot.state ?: BotState.idle).faceMood, 28.dp) }
                                Spacer(Modifier.width(12.dp))
                                NameText(group.bot.name, MossType.chat.copy(fontWeight = FontWeight.SemiBold), c.text)
                            }
                            shown.forEachIndexed { i, row ->
                                if (i > 0) RowLine(58.dp)
                                AgentLine(row, places) { opened = ConversationModel(ConversationModel.Source.OfSession(row), client, hostID = hostID, draftStore = draftStore) }
                            }
                            val more = group.agents.size - shown.size
                            if (more > 0) {
                                RowLine(58.dp)
                                Text("Show $more more", style = MossType.line, color = c.quiet, modifier = Modifier.fillMaxWidth().clickable(role = Role.Button) { whole = whole + group.bot.id }.heightIn(min = 48.dp).padding(start = 58.dp, top = 14.dp).testTag("agents-more"))
                            } else Spacer(Modifier.height(6.dp))
                        }
                    }
                }
            }
        }
    }
    opened?.let { model ->
        androidx.compose.ui.window.Dialog({ opened = null }, androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false)) {
            LaunchedEffect(model) { model.run() }
            ConversationScreen(model, cards, onBack = { opened = null })
        }
    }
}

@Composable
private fun AgentLine(row: SessionRow, places: Boolean, open: () -> Unit) {
    val c = MossTheme.colors
    val look = AgentLook.of(row.backend)
    Row(Modifier.fillMaxWidth().clickable(enabled = !row.isTask, role = Role.Button, onClick = open).heightIn(min = 60.dp).padding(horizontal = 14.dp, vertical = 10.dp).testTag("agent-" + row.id), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(32.dp), contentAlignment = Alignment.Center) { if (row.isTask) Icon(MossIcon.Agent.vector, null, Modifier.size(20.dp), tint = c.quiet) else AgentMark(row.backend, 24.dp) }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            FadingText(row.title ?: look.name, MossType.chat, c.text, maxLines = 2)
            FadingText(listOfNotNull(if (row.isTask) "A copy of it" else look.name, row.computer.takeIf { places }).joinToString(" · "), MossType.footnote, c.quiet)
        }
        row.word?.let { word ->
            Spacer(Modifier.width(10.dp))
            val dot = when (row.badge) { SessionBadge.running, SessionBadge.waiting -> LIVE; SessionBadge.needsYou -> c.waiting; SessionBadge.failed -> c.destructive; else -> null }
            if (dot != null) { BreathingDot(dot, row.badge == SessionBadge.running); Spacer(Modifier.width(6.dp)) }
            Text(word, style = MossType.footnote, color = if (dot == null) c.quiet else c.text)
        }
    }
}

@Composable
private fun BreathingDot(colour: Color, breathes: Boolean) {
    val still = LocalStill.current || animationsOff()
    val a = remember { Animatable(1f) }
    if (breathes && !still) LaunchedEffect(Unit) { a.animateTo(0.35f, infiniteRepeatable(tween(900), RepeatMode.Reverse)) }
    Box(Modifier.size(8.dp).graphicsLayer { alpha = a.value }.background(colour, CircleShape))
}
