package com.waifucave.moss.phone.ui

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.view.KeyEvent
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.KeepCount
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.BoxPanel
import com.waifucave.moss.phone.model.Card
import com.waifucave.moss.phone.model.ConnectionState
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PairingLink
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.ViewableTab
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * What a picture or a test of the apps starts on. The real build makes only `AppLaunch()`: no screen opened, nothing typed,
 * sent, staged or started, and no [Sample]. The fake build's `FakeLaunch` (the `fake` source set) fills it from a picture's
 * list or an Intent's extras; nothing in this source set reads an Intent.
 */
data class AppLaunch(
    val screen: Screen = Screen.home,
    /** Opens the new-session screen, starts with the preselected choices and shows the result. */
    val startNew: Boolean = false,
    val confirmUnpair: Boolean = false,
    /** Opens conversations at their first message. */
    val scrollTop: Boolean = false,
    /** Opens conversations with this message's row at the top of the list. */
    val scrollTo: String? = null,
    /** Pictures and tests: then the content moves up by this many dp (negative: down). */
    val scrollBy: Int = 0,
    /** Which bot or session to open. */
    val openID: String? = null,
    val composer: ComposerPreset = ComposerPreset(),
    /** Pictures: faces hold still and nothing shimmers. */
    val still: Boolean = false,
    /** Pictures: the new-bot sheet opens with this name typed. */
    val newBotName: String? = null,
    /** The fake build's sample computer; `null` on the real build. */
    val sample: Sample? = null,
) {
    enum class Screen { home, conversation, cards, pairScan, pairWords, pairLink, pairLinkOther, session, settings, newSession, newBot, search, browser, screenWatch, notices, barIcons, barEdit }
}

/** The fake build's sample computer, as the screens' pictures show it. On the real build only the demo (`demo/DemoPhone.kt`) has one: with it nothing is kept on
 * the phone or told to the system. */
interface Sample {
    val now: Long
    val computerName: String
    val pinned: List<String>
    val bots: List<Bot>
    val sessions: List<SessionRow>
    /** The code the pairing screen's sample button scans. */
    val pairCode: String?
    /** The app starts unpaired. */
    val unpaired: Boolean
    /** A message sent as a conversation opens (the picture of a failed send). */
    val sendsOnOpen: String?
    /** The tab the opened bot has on the computer, for the Browser screen's picture. */
    val browserTab: ViewableTab? get() = null
    /** MOSS Code's tab bar the person already made (session ids), for the picture of a long bar; `null`: not edited. */
    val barSeed: List<String>? get() = null
    /** The person was in a chat last. */
    val chatLast: Boolean get() = false
    /** Its bots and sessions are kept current while the app is away, as real ones are. */
    val keptAway: Boolean get() = true
}

/**
 * The app's own life, told by its activity: whether it is in front. MOSS Code reads it to dial the computer again and bring its
 * tab bar's sessions current in one pass when it comes back to the front.
 */
class Foreground {
    var inFront by mutableStateOf(true)
}

fun appVersion(context: Context): String = try {
    val info = context.packageManager.getPackageInfo(context.packageName, 0)
    val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
    "${info.versionName ?: "0"} ($code)"
} catch (e: Exception) { "0" }

/** "23 Dec 2026, 00:48 · 83e38dfb": when this app was built and from which commit (stamped by the build, apps/android/build.gradle.kts). */
fun appBuilt(context: Context): String? = try {
    val data = context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA).metaData
    builtLine(data?.getString("moss.built")?.removePrefix("at ")?.toLongOrNull(), data?.getString("moss.commit")?.removePrefix("commit "))
} catch (e: Exception) { null }

internal fun builtLine(at: Long?, commit: String?): String? = listOfNotNull(
    at?.let { java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT).format(java.util.Date(it * 1000)) },
    commit?.takeIf { it.isNotBlank() }).joinToString(" · ").ifEmpty { null }

/** A notification or a shortcut can change the destination while a finger is still on the edge. */
internal fun <T : Any> finishBack(stack: MutableList<T>, start: List<T>) {
    if (start.size > 1 && stack.size == start.size && stack.indices.all { stack[it] === start[it] }) stack.removeAt(stack.lastIndex)
}

/** A screen's own way back, only while that screen is still the one in front: a second press can arrive before it is gone (a busy phone
 *  hands both over at once), and must not take the screen under it too, or the first one, which would leave the app nothing to draw.
 *  Compared by what the page is, not which: a page opened on top of its equal keeps the first one's buttons ([BackStack] tells pages apart
 *  that way), and its cross has to close it all the same. */
internal fun <T : Any> MutableList<T>.leave(screen: T) {
    if (size > 1 && last() == screen) removeAt(lastIndex)
}

/**
 * A plain back stack with the system's predictive back: while the person drags back, the screen in front shrinks and slides
 * with the finger and the one under it shows; letting go goes back, cancelling restores it.
 */
@Composable
fun <T : Any> BackStack(stack: SnapshotStateList<T>, content: @Composable (T) -> Unit) {
    var progress by remember { mutableFloatStateOf(0f) }
    var fromLeft by remember { mutableStateOf(true) }
    PredictiveBackHandler(enabled = stack.size > 1) { events ->
        val start = stack.toList()
        try {
            events.collect { progress = it.progress; fromLeft = it.swipeEdge == androidx.activity.BackEventCompat.EDGE_LEFT }
            finishBack(stack, start)
        } catch (e: CancellationException) {
            throw e
        } finally {
            progress = 0f
        }
    }
    Box(Modifier.fillMaxSize()) {
        if (progress > 0f && stack.size > 1) {
            val under = stack[stack.size - 2]
            key(under) { content(under) }
        }
        val top = stack.last()
        key(top) {
            Box(Modifier.fillMaxSize().graphicsLayer {
                val p = progress
                if (p > 0f) {
                    val s = 1f - 0.1f * p
                    scaleX = s; scaleY = s
                    translationX = (if (fromLeft) 1f else -1f) * p * 0.08f * size.width
                    shape = RoundedCornerShape(32.dp)
                    clip = true
                }
            }) { content(top) }
        }
    }
}

/** Selection is local UI state. Only the active host's own list can resolve the saved id. */
internal class RecentConversation(context: Context, app: String, host: String, real: Boolean) {
    private val prefs = if (real) context.getSharedPreferences("moss.recent.$app", Context.MODE_PRIVATE) else null
    private val key = "host.$host"
    var id: String? = prefs?.getString(key, null)
        set(value) {
            field = value
            prefs?.edit()?.putString(key, value)?.apply()
        }
}

sealed class MossDest {
    data object Home : MossDest()
    data class Conversation(val bot: Bot, val target: String? = null) : MossDest()
    data object Search : MossDest()
    /** A bot's settings; [look]: its look and name alone ("Customize"). */
    data class Preferences(val bot: Bot, val look: Boolean = false) : MossDest()
    data object Settings : MossDest()
    /** A connector's page of Settings, which a yes to "Set up GitHub?" leads to. */
    data class SetUp(val place: com.waifucave.moss.phone.model.SetUpPlace) : MossDest()
    data class Browser(val model: TabWatchModel) : MossDest()
    data object Screen : MossDest()
}

/**
 * The MOSS app: the bots, and what needs the person. The app module holds only this; the rest is shared. `engine` is the
 * app's engine client: the real one on the real build, the fake with its [Sample] in pictures and the fake build.
 */
@Composable
fun MossApp(
    engine: EngineClient, launch: AppLaunch = AppLaunch(), dark: Boolean = isSystemInDarkTheme(), links: PairingLinkInbox = remember { PairingLinkInbox() },
    foreground: Foreground = remember { Foreground() }, askNotifications: () -> Unit = {},
) {
    FormulaFonts()
    val context = LocalContext.current
    val sample = launch.sample
    val client = engine
    val feedback = androidx.compose.ui.platform.LocalHapticFeedback.current
    val active by rememberUpdatedState(inFront())
    val draftStore = rememberSaveable(saver = HostDraftStore.Saver) { HostDraftStore() }
    val openScreens = rememberSaveable(saver = remember { OpenScreens.saver() }) { OpenScreens() }
    val environmentScreen = remember { mutableStateOf<com.waifucave.moss.phone.vm.EnvironmentScreenModel?>(null) }
    val pairing = remember { PairingModel(client, PhoneApp.moss) }
    var activeHost by remember { mutableStateOf(sample?.let { if (it.unpaired) null else PairedComputer(it.computerName, "Phone") }) }
    // Paired or not is the client's answer (nothing is drawn until it says); a sample says it at once.
    val restoreOnLaunch = sample == null || (sample.unpaired && launch.screen == AppLaunch.Screen.home)
    var paired by remember { mutableStateOf(if (restoreOnLaunch) null else sample?.let { !it.unpaired }) }
    var hostEpoch by remember { mutableIntStateOf(0) }
    var reopenSettings by remember { mutableStateOf(false) }

    fun applyHostChange(next: PairedComputer?, removedID: String?, keepSettings: Boolean) {
        if (removedID != null) {
            draftStore.clear(removedID)
            if (sample == null) {
                PrefsPinStore.clear(context, removedID)
                RecentConversation(context, "bots", removedID, true).id = null
            }
        }
        // (None in use is not none paired: what is held for the others stays; [HostDraftStore.follow] drops what is gone.)
        if (next == null) {
            activeHost = null
            paired = false
            reopenSettings = false
            pairing.retry()
            hostEpoch += 1
        } else if (next.id != activeHost?.id || next.name != activeHost?.name || next.shown != activeHost?.shown) {
            activeHost = next
            paired = true
            reopenSettings = keepSettings
            hostEpoch += 1
        }
    }

    // Words held for a session, a bot or an environment that goes, go with it (heard beside the rest, which waits on none of it).
    LaunchedEffect(client) { client.events().collect { draftStore.follow(it, client, activeHost?.id) } }
    // A start that finds the link up is told nothing of it: what was deleted while the app was ended is asked after here.
    LaunchedEffect(client, activeHost?.id) { activeHost?.id?.let { draftStore.follow(EngineEvent.Connection(ConnectionState.Connected), client, it) } }

    val alert = AlertDestination.route
    LaunchedEffect(alert, paired) {
        if (sample == null && paired == true && alert != null && alert.host != activeHost?.id) {
            AlertDestination.host(alert, client, PhoneApp.moss)?.let { applyHostChange(it, null, false) }
        }
    }
    LaunchedEffect(client) {
        if (restoreOnLaunch) {
            val current = runCatching { pairing.restore() }.getOrNull()
            activeHost = current
            paired = current != null
        }
        client.events().collect { event ->
            if (event == EngineEvent.AnswerFinished && foreground.inFront && active) {
                feedback.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.LongPress)
            }
            if (event is EngineEvent.HostChanged) {
                applyHostChange(event.active, null, keepSettings = reopenSettings)
            }
        }
    }

    LaunchedEffect(launch.screen) {
        when (launch.screen) {
            AppLaunch.Screen.pairWords -> sample?.pairCode?.let { pairing.scanned(it) }
            // For pictures: the app opened by a link (the same call: the words, as after a scan), for this app's link and for the other's.
            AppLaunch.Screen.pairLink -> sample?.pairCode?.let { pairing.opened(PairingLink.link(PhoneApp.moss, it)) }
            AppLaunch.Screen.pairLinkOther -> sample?.pairCode?.let { pairing.opened(PairingLink.link(PhoneApp.code, it)) }
            else -> {}
        }
    }
    LaunchedEffect(foreground.inFront) {
        if (sample == null && foreground.inFront && paired != null) {
            val restored = runCatching { pairing.restore() }.getOrNull()
            if (restored != null && paired == false) applyHostChange(restored, null, keepSettings = false)
        }
    }
    PairingLinkEffect(links, paired, pairing, "MOSS")
    LaunchedEffect(paired) { if (sample == null && paired == false) AppShortcuts.clear(context) }
    /** The page before the first message ([WhereMessagesGo]). */
    var asksFirst by remember { mutableStateOf(sample == null && !WhereMessagesGo.agreed(context)) }

    DaybreakHost(dark, Destination(PhoneApp.moss, client, activeHost, sample) {
        applyHostChange(it, null, keepSettings = false)
    }) {
        AlertNote()
        if (paired == null || (paired == false && pairing.restoring)) {
            CompositionLocalProvider(LocalNow provides sample?.now, LocalStill provides launch.still) {
                Connecting(loading = phoneText("Connecting to your environments"), retry = {
                    if (!pairing.restoring) pairing.restore()?.let { applyHostChange(it, null, false) }
                })
            }
        } else if (paired == false) {
            CompositionLocalProvider(LocalNow provides sample?.now, LocalStill provides launch.still) {
                PairingScreen(pairing, "MOSS", sampleCode = sample?.pairCode, welcome = launch.screen == AppLaunch.Screen.home) { computer ->
                    applyHostChange(computer, null, keepSettings = false)
                }
            }
        } else if (asksFirst) {
            WhereMessagesGoPage(PhoneApp.moss) { WhereMessagesGo.agree(context); asksFirst = false }
        } else ReportsAnswers(PhoneApp.moss) {
            val hostID = activeHost?.id ?: "default"
            EnvironmentScreenHost(environmentScreen, client, PhoneApp.moss, "MOSS", sample?.pairCode, { applyHostChange(it, null, keepSettings = false) }, openScreens) { key(hostEpoch, hostID) { CompositionLocalProvider(LocalKeptForms provides KeptForms(draftStore, hostID)) {
                val pinStore = remember(hostID) { if (sample == null) PrefsPinStore(context, hostID) else MemoryPinStore(sample.pinned) }
                val bots = remember { BotsListModel(client, pinStore) }
                val privateRequests = remember { PrivateRequests(client) }
                LaunchedEffect(privateRequests, foreground.inFront) { if (foreground.inFront) privateRequests.run() }
                val cards = remember { CardsModel(client, PhoneApp.moss, now = { sample?.now ?: System.currentTimeMillis() }) }
                val settings = remember { SettingsModel(client, appVersion(context), PhoneApp.moss, built = appBuilt(context)).also { it.confirmingUnpair = launch.confirmUnpair } }
                val newBot = remember { NewBotModel(client).also { it.name = launch.newBotName ?: "" } }
                val notices = remember { NoticesModel(client) }
                val scope = rememberCoroutineScope()
                // The link as the person sees it on coming back: dialled at once, the last state kept with a quiet line meanwhile.
                val link = remember { LinkKeeper(client, scope) }
                val computerName = activeHost?.name?.takeIf { it.isNotEmpty() } ?: rememberComputerName(client, sample, true)
                val owners = rememberOwners(client, true)
                var showNewBot by remember { mutableStateOf(hostEpoch == 0 && launch.screen == AppLaunch.Screen.newBot || draftStore.form(hostID, "new-bot/open") != null) }
                val stack = remember {
                    mutableStateListOf<MossDest>(MossDest.Home).also { s ->
                        if (openScreens.own == hostID) {
                            s.add(MossDest.Settings)
                            s.add(MossDest.Screen)
                        } else if (reopenSettings) {
                            s.add(MossDest.Settings)
                        } else if (hostEpoch == 0) {
                            when (launch.screen) {
                                AppLaunch.Screen.conversation -> sample?.bots?.firstOrNull { it.id == (launch.openID ?: "alpha") }?.let { s.add(MossDest.Conversation(it)) }
                                AppLaunch.Screen.settings -> s.add(MossDest.Settings)
                                AppLaunch.Screen.screenWatch -> { s.add(MossDest.Settings); s.add(MossDest.Screen) }
                                AppLaunch.Screen.browser -> {
                                    sample?.bots?.firstOrNull { it.id == (launch.openID ?: "alpha") }?.let { s.add(MossDest.Conversation(it)) }
                                    sample?.browserTab?.let { s.add(MossDest.Browser(TabWatchModel(it, client))) }
                                }
                                else -> {}
                            }
                        }
                    }
                }
                val places = remember { BotPlacesBar(context, sample == null) }
                /** The list behind the bell lies over the page. */
                val startsAtBell = !reopenSettings && hostEpoch == 0 && (launch.screen == AppLaunch.Screen.cards || launch.screen == AppLaunch.Screen.notices)
                var bell by remember { mutableStateOf(startsAtBell) }
                /** The card of no conversation that the list opens at. */
                var looseCard by remember { mutableStateOf<String?>(null) }
                val recent = remember { RecentConversation(context, "bots", hostID, sample == null) }
                LaunchedEffect(bots) { bots.run() }
                var opened by remember { mutableStateOf(hostEpoch == 0 && launch.screen != AppLaunch.Screen.home && !bell) }
                fun openBot(bot: Bot) {
                    opened = true
                    showNewBot = false
                    bell = false
                    // The one on the screen stays as it is, with what is in its box.
                    if ((stack.last() as? MossDest.Conversation)?.bot?.id == bot.id) return
                    stack.clear()
                    stack.add(MossDest.Home)
                    stack.add(MossDest.Conversation(bot))
                }
                LaunchedEffect(alert, hostID, bots.rows, bots.loaded, bots.connection) {
                    if (sample == null && alert != null && alert.host == hostID) {
                        if (alert.card != null) { looseCard = alert.card; bell = true; AlertDestination.route = null; return@LaunchedEffect }
                        val row = bots.rows.firstOrNull { it.id == alert.bot }
                        if (row == null) {
                            if (bots.loaded) AlertDestination.missing(alert, "That bot isn't there any more.") { client.bots().any { it.id == alert.bot } }
                            return@LaunchedEffect
                        }
                        openBot(row.bot)
                        AlertDestination.route = null
                    }
                }
                // Something shared from another app goes to the bot picked for it, else the one chosen last; a shortcut opens its bot.
                val landing = remember { Landing() }
                /** "New message": the bots to write to are listed; the one chosen opens ready to type. */
                var writing by remember { mutableStateOf(false) }
                var typing by remember { mutableStateOf<String?>(null) }
                val shownBot = (stack.last() as? MossDest.Conversation)?.bot?.id
                LaunchedEffect(shownBot) { if (shownBot != null && shownBot != typing) typing = null }
                val handed = Doors.handed
                val asked = Doors.asked
                LaunchedEffect(handed, asked, bots.rows) {
                    if (bots.rows.isEmpty()) return@LaunchedEffect
                    fun bot(id: String?) = bots.rows.firstOrNull { it.id == id }?.bot
                    if (handed != null) {
                        val to = bot(handed.to?.let { AppShortcuts.idIn(it, hostID) }) ?: bot(recent.id)
                        writing = false
                        landing.begin(handed, to?.id)
                        to?.let(::openBot)
                        Doors.handed = null
                    }
                    if (asked != null) {
                        when (asked) {
                            is Doors.Asked.Open -> bot(AppShortcuts.idIn(asked.key, hostID))?.let(::openBot)
                            Doors.Asked.New -> writing = true
                        }
                        Doors.asked = null
                    }
                }
                if (sample == null && bots.loaded && !bots.loadFailed) {
                    val newest = remember(bots.rows) { bots.rows.sortedByDescending { it.lastAt }.take(AppShortcuts.PLACES).map { ShortcutPlace(it.id, it.bot.name, bot = true, face = it.bot.face, portrait = it.bot.portrait) } }
                    LaunchedEffect(newest) { AppShortcuts.put(context, hostID, "New message", newest) }
                }
                val top = stack.last()
                LaunchedEffect(bots.rows, top) {
                    if (top is MossDest.Conversation && recent.id != top.bot.id) recent.id = top.bot.id
                    if (!opened && top == MossDest.Home && bots.rows.isNotEmpty()) {
                        val first = bots.rows.firstOrNull { it.id == recent.id } ?: (bots.pinned + bots.others).first()
                        opened = true
                        stack.add(MossDest.Conversation(first.bot))
                    }
                }
                LaunchedEffect(cards) { cards.run() }
                LaunchedEffect(notices) { notices.run() }
                LaunchedEffect(link) { link.run() }
                // What the keep-current service keeps while the app is put away: the bots (asked for its line's permission once, with the first).
                val botCount = bots.rows.size
                LaunchedEffect(botCount) { KeepCount.set(if (sample?.keptAway == false) 0 else botCount) }
                LaunchedEffect(botCount > 0) { if (botCount > 0 && sample == null) askNotifications() }
                // Back in front: dial the computer now, without waiting out the core's backoff.
                var wasInFront by remember { mutableStateOf(true) }
                LaunchedEffect(foreground.inFront) {
                    if (foreground.inFront && !wasInFront) link.returnedToFront()
                    if (!foreground.inFront && wasInFront) link.wentAway()
                    wasInFront = foreground.inFront
                }

                // An attached keyboard's shortcuts, the iPad's and the desktop's: only while a bot or the list is on the screen.
                var placeAsked by remember { mutableStateOf<PhoneTab?>(null) }
                if (top == MossDest.Home || top is MossDest.Conversation) {
                    val order = (bots.pinned + bots.others).map { it.bot }
                    val shownBotAt = order.indexOfFirst { it.id == shownBot }
                    fun step(by: Int): (() -> Unit)? = if (order.size < 2 || shownBotAt < 0) null else ({ openBot(order[(shownBotAt + by + order.size) % order.size]) })
                    fun place(tab: PhoneTab): (() -> Unit)? = if (shownBot == null) null else ({ placeAsked = tab })
                    Shortcuts(phoneText("Bots"), listOf(
                        PhoneKey(phoneText("New bot"), KeyEvent.KEYCODE_N) { showNewBot = true },
                        PhoneKey(phoneText("Settings"), KeyEvent.KEYCODE_COMMA) { reopenSettings = true; stack.add(MossDest.Settings) },
                        PhoneKey(phoneText("Search"), KeyEvent.KEYCODE_K) { stack.add(MossDest.Search) }, PhoneKey(phoneText("Find"), KeyEvent.KEYCODE_F) { stack.add(MossDest.Search) },
                        PhoneKey(phoneText("Routines"), KeyEvent.KEYCODE_R, PhoneKeys.CTRL_SHIFT, place(PhoneTab.Routines)), PhoneKey(phoneText("Library"), KeyEvent.KEYCODE_L, PhoneKeys.CTRL_SHIFT, place(PhoneTab.Library)),
                        PhoneKey(phoneText("Previous bot"), KeyEvent.KEYCODE_DPAD_UP, KeyEvent.META_ALT_ON, step(-1)), PhoneKey(phoneText("Next bot"), KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.META_ALT_ON, step(1))) +
                        order.take(9).mapIndexed { i, bot -> PhoneKey(bot.name, KeyEvent.KEYCODE_1 + i) { openBot(bot) } })
                }

                CompositionLocalProvider(LocalLanding provides landing, LocalPrivateRequests provides privateRequests, LocalNow provides sample?.now, LocalStill provides launch.still, LocalReconnecting provides link.reconnecting) {
                    LooseCardLine(cards, covered = bell || (stack.last() == MossDest.Settings && settings.host.raisedCard != null), open = { looseCard = it.id; bell = true }) { BackStack(stack) { dest ->
                        when (dest) {
                            MossDest.Home, MossDest.Search -> {
                                fun pick(bot: Bot, target: String?) {
                                    if (stack.last() == MossDest.Search) stack.removeAt(stack.lastIndex)
                                    if (stack.last() is MossDest.Conversation) stack.removeAt(stack.lastIndex)
                                    stack.add(MossDest.Conversation(bot, target))
                                }
                                if (dest == MossDest.Search) BotSearch(bots, { pick(it, null) }, ::pick) { stack.leave(dest) }
                                else if (!opened && (!bots.loaded || bots.rows.isNotEmpty())) {
                                    Box(Modifier.fillMaxSize(), contentAlignment = androidx.compose.ui.Alignment.Center) { Loading { bots.load() } }
                                } else BotsScreen(bots, cards, computerName,
                                botLook = { stack.add(MossDest.Preferences(it, look = true)) },
                                botSettings = { stack.add(MossDest.Preferences(it)) },
                                onSettings = { reopenSettings = true; stack.add(MossDest.Settings) }, onBell = { bell = true },
                                onNew = { showNewBot = true }, onOpen = { pick(it, null) }, onMatch = ::pick,
                                notices = notices, onNotices = { bell = true })
                            }
                            is MossDest.Conversation -> {
                                val model = remember(dest) {
                                    ConversationModel(ConversationModel.Source.OfBot(dest.bot), client, autoSend = sample?.sendsOnOpen, hostID = hostID, draftStore = draftStore)
                                        .also { it.link = link }
                                }
                                val currentBot = bots.rows.firstOrNull { it.id == dest.bot.id }?.bot ?: dest.bot
                                var tab by rememberSaveable(dest.bot.id) { mutableStateOf(PhoneTab.Chat) }
                                /** Of the blocks, the one that is open in their tab. */
                                var place by rememberSaveable(dest.bot.id) { mutableStateOf<PhoneTab?>(null) }
                                val holder = rememberSaveableStateHolder()
                                LaunchedEffect(model) { model.run() }
                                DisposableEffect(model) { onDispose { model.blocks.close() } }
                                LandHere(landing, dest.bot.id, model, scope)
                                LaunchedEffect(landing.aim, typing) { if (landing.waitsFor(dest.bot.id) || landing.standsIn(model) || typing == dest.bot.id) tab = PhoneTab.Chat }
                                BackHandler(tab != PhoneTab.Chat) { if (tab == PhoneTab.More && place != null) place = null else tab = PhoneTab.Chat }
                                LaunchedEffect(places.tabs) { if (tab !in places.tabs) tab = PhoneTab.More }
                                LaunchedEffect(placeAsked) { placeAsked?.let { to -> if (to in places.tabs) tab = to else { tab = PhoneTab.More; place = to }; placeAsked = null } }
                                val threadOpen = tab == PhoneTab.Chat && model.openThread != null
                                PhoneTabs(places.tabs, tab, { if (it == tab) place = null; tab = it }, enabled = !threadOpen) {
                                    BotDrawer(bots, cards, dest.bot.id, enabled = !threadOpen, botLook = { stack.add(MossDest.Preferences(it, look = true)) }, botSettings = { stack.add(MossDest.Preferences(it)) },
                                        onSettings = { reopenSettings = true; stack.add(MossDest.Settings) },
                                        onNew = { showNewBot = true },
                                        pick = { if (it.id != dest.bot.id) stack[stack.lastIndex] = MossDest.Conversation(it) }) { open ->
                                        val shown = if (tab == PhoneTab.More) place ?: PhoneTab.More else tab
                                        val nav: @Composable () -> Unit = { if (tab == PhoneTab.More) RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back")) { place = null } else PanelButton(open, rail = true) }
                                        holder.SaveableStateProvider(shown.name) {
                                            when (shown) {
                                                PhoneTab.More -> BotPlacesPage(currentBot, places, open, onSettings = { reopenSettings = true; stack.add(MossDest.Settings) }, onSearch = { stack.add(MossDest.Search) }) { place = it }
                                                PhoneTab.Routines -> BotRoutines(currentBot, (bots.pinned + bots.others).map { it.bot }, client, settings, cards, nav) { tab = PhoneTab.Chat }
                                                PhoneTab.Library -> {
                                                    var opened by remember { mutableStateOf<ConversationModel?>(null) }
                                                    LibraryPage(client, (bots.pinned + bots.others).map { it.bot }, LibraryWays({ id -> opened = model.linkedConversation(id); opened != null }) { id ->
                                                        tab = PhoneTab.Chat
                                                        if (id != dest.bot.id) bots.rows.firstOrNull { it.id == id }?.let { stack[stack.lastIndex] = MossDest.Conversation(it.bot) }
                                                    }, nav)
                                                    LinkedSession(opened, cards) { opened = null }
                                                }
                                                PhoneTab.Agents -> AgentsPage(client, cards, hostID, draftStore, nav)
                                                PhoneTab.Computer -> ComputersPage(settings, nav)
                                                PhoneTab.Screen -> BotScreenPage(currentBot, model, client, nav = nav)
                                                PhoneTab.Plugins -> SettingsScreen(settings, "MOSS", onUnpaired = {}, onBack = { if (tab == PhoneTab.More) place = null else tab = PhoneTab.Chat }, cards = cards, only = "plugins", nav = nav)
                                                else -> ConversationScreen(model, cards, onBack = open, preset = if (typing == dest.bot.id) launch.composer.copy(focus = true) else launch.composer, hosted = true,
                                                    startsAtTop = launch.scrollTop, scrollTo = dest.target ?: launch.scrollTo, scrollBy = launch.scrollBy,
                                                    privateClient = client,
                                                    botRow = bots.rows.firstOrNull { it.id == dest.bot.id },
                                                    onBotSettings = { stack.add(MossDest.Preferences(it)) },
                                                    onBotLook = { stack.add(MossDest.Preferences(it, look = true)) },
                                                    onBell = { bell = true },
                                                    onBrowser = { stack.add(MossDest.Browser(it)) })
                                            }
                                        }
                                    }
                                }
                            }
                            is MossDest.Browser -> TabWatchScreen(dest.model) { stack.leave(dest) }
                            is MossDest.Preferences -> SettingsScreen(
                                model = remember(dest.bot.id) { SettingsModel(client, appVersion(context), PhoneApp.moss, dest.bot, bots::savedLook) },
                                appName = "MOSS", only = if (dest.look) "look" else null, bot = bots.rows.firstOrNull { it.id == dest.bot.id }?.bot ?: dest.bot,
                                onUnpaired = {}, onBack = { stack.leave(dest) })
                            MossDest.Settings -> SettingsScreen(
                                model = settings,
                                appName = "MOSS",
                                cards = cards,
                                onUnpaired = { applyHostChange(null, hostID, keepSettings = false) },
                                onBack = { reopenSettings = false; stack.leave(dest) },
                                onScreen = { stack.add(MossDest.Screen) },
                                onHostChanged = { next, removedID -> applyHostChange(next, removedID, keepSettings = true) },
                                sampleCode = sample?.pairCode,
                            )
                            is MossDest.SetUp -> SettingsScreen(setUpModel(dest.place, client, settings), "MOSS", onUnpaired = {}, onBack = { stack.leave(dest) }, cards = cards, plugin = dest.place.plugin)
                            MossDest.Screen -> {
                                Stands(openScreens, hostID, put = { own = hostID }, gone = { own = null })
                                ScreenFlow(client, computerName) { stack.leave(dest) }
                            }
                        }
                    } }
                    LaunchedEffect(cards.setUpWanted) { cards.setUpPage()?.let { bell = false; stack.add(MossDest.SetUp(it)) } }
                    if (bell) NotificationsSheet(cards, notices, { card -> card.bot?.let { id -> bots.rows.firstOrNull { it.id == id }?.bot } }, owners::of, owners::accent,
                        opens = launch.screen == AppLaunch.Screen.cards, at = looseCard, session = { sessionConversation(it, client, hostID, draftStore) }) { bell = false; looseCard = null }
                    if (showNewBot) NewBotSheet(newBot, computerName, onCreated = { bot ->
                        showNewBot = false
                        newBot.name = ""
                        scope.launch {
                            bots.load()
                            opened = true
                            if (stack.last() is MossDest.Conversation) stack.removeAt(stack.lastIndex)
                            stack.add(MossDest.Conversation(bot))
                        }
                    }, onCancel = { showNewBot = false })
                    if (landing.choosing || writing) {
                        val sharing = landing.choosing
                        PlaceSheet(if (sharing) phoneText("Share with") else phoneText("New message"), (bots.pinned + bots.others).map { row ->
                            DoorPlace(row.id, row.bot.name) { BotPicture(row.bot, FaceMood.idle, 36.dp) }
                        }, none = phoneText("No bots yet."), here = if (sharing) landing.aim else null,
                            close = { if (sharing) landing.closeChoice() else writing = false }) { id ->
                            val bot = bots.rows.firstOrNull { it.id == id }?.bot
                            writing = false
                            if (bot != null) scope.launch {
                                if (sharing) landing.move(id) else typing = id
                                openBot(bot)
                            }
                        }
                    }
                }
            } } }
        }
    }
}

sealed class CodeDest {
    data object Home : CodeDest()
    data class Session(val session: SessionRow) : CodeDest()
    data object NeedsYou : CodeDest()
    data object Settings : CodeDest()
    data class SetUp(val place: com.waifucave.moss.phone.model.SetUpPlace) : CodeDest()
    data object NewProject : CodeDest()
    data class Browser(val model: TabWatchModel) : CodeDest()
    data object Screen : CodeDest()
    data object Notices : CodeDest()
}

/**
 * A tap on the tab bar: the session replaces the session on top of the stack (never stacking), or opens over the list. The
 * session already shown stays as it is.
 */
fun selectOnBar(stack: MutableList<CodeDest>, row: SessionRow) {
    when (val top = stack.lastOrNull()) {
        is CodeDest.Session -> if (top.session.id != row.id) stack[stack.lastIndex] = CodeDest.Session(row)
        else -> stack.add(CodeDest.Session(row))
    }
}

/**
 * The MOSS Code app: the sessions with coding agents, and what needs the person. `engine` as for [MossApp]. `foreground` is
 * told by the activity; `askNotifications` is called once when the bar first has something on it (the activity asks for the
 * notification permission the keep-current service's line needs, once; a refusal changes nothing else).
 */
@Composable
fun MossCodeApp(
    engine: EngineClient, launch: AppLaunch = AppLaunch(), dark: Boolean = isSystemInDarkTheme(),
    foreground: Foreground = remember { Foreground() }, askNotifications: () -> Unit = {},
    links: PairingLinkInbox = remember { PairingLinkInbox() },
) {
    FormulaFonts()
    val context = LocalContext.current
    val sample = launch.sample
    val client = engine
    val feedback = androidx.compose.ui.platform.LocalHapticFeedback.current
    val active by rememberUpdatedState(inFront())
    val draftStore = rememberSaveable(saver = HostDraftStore.Saver) { HostDraftStore() }
    val openScreens = rememberSaveable(saver = remember { OpenScreens.saver() }) { OpenScreens() }
    // Where the person is (environment, tab, session, page), for when Android ends the app behind their back. Only in the
    // state it hands back: a fresh start begins at the list.
    var leftAt by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    val environmentScreen = remember { mutableStateOf<com.waifucave.moss.phone.vm.EnvironmentScreenModel?>(null) }
    val pairing = remember { PairingModel(client, PhoneApp.code) }
    var activeHost by remember { mutableStateOf(sample?.let { if (it.unpaired) null else PairedComputer(it.computerName, "Phone") }) }
    val restoreOnLaunch = sample == null || (sample.unpaired && launch.screen == AppLaunch.Screen.home)
    var paired by remember { mutableStateOf(if (restoreOnLaunch) null else sample?.let { !it.unpaired }) }
    var hostEpoch by remember { mutableIntStateOf(0) }
    var reopenSettings by remember { mutableStateOf(false) }

    fun applyHostChange(next: PairedComputer?, removedID: String?, keepSettings: Boolean) {
        if (removedID != null) {
            draftStore.clear(removedID)
            if (sample == null) {
                PrefsBarStore.clear(context, removedID)
                RecentConversation(context, "code", removedID, true).id = null
            }
        }
        // (None in use is not none paired: what is held for the others stays; [HostDraftStore.follow] drops what is gone.)
        if (next == null) {
            activeHost = null
            paired = false
            reopenSettings = false
            pairing.retry()
            hostEpoch += 1
        } else if (next.id != activeHost?.id || next.name != activeHost?.name || next.shown != activeHost?.shown) {
            activeHost = next
            paired = true
            reopenSettings = keepSettings
            hostEpoch += 1
        }
    }

    // Words held for a session, a bot or an environment that goes, go with it (heard beside the rest, which waits on none of it).
    LaunchedEffect(client) { client.events().collect { draftStore.follow(it, client, activeHost?.id) } }
    // A start that finds the link up is told nothing of it: what was deleted while the app was ended is asked after here.
    LaunchedEffect(client, activeHost?.id) { activeHost?.id?.let { draftStore.follow(EngineEvent.Connection(ConnectionState.Connected), client, it) } }

    val alert = AlertDestination.route
    LaunchedEffect(alert, paired) {
        if (sample == null && paired == true && alert != null && alert.host != activeHost?.id) {
            AlertDestination.host(alert, client, PhoneApp.code)?.let { applyHostChange(it, null, false) }
        }
    }
    LaunchedEffect(client) {
        if (restoreOnLaunch) {
            val current = runCatching { pairing.restore() }.getOrNull()
            activeHost = current
            paired = current != null
        }
        client.events().collect { event ->
            if (event == EngineEvent.AnswerFinished && foreground.inFront && active) {
                feedback.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.LongPress)
            }
            if (event is EngineEvent.HostChanged) {
                applyHostChange(event.active, null, keepSettings = reopenSettings)
            }
        }
    }

    LaunchedEffect(foreground.inFront) {
        if (sample == null && foreground.inFront && paired != null) {
            val restored = runCatching { pairing.restore() }.getOrNull()
            if (restored != null && paired == false) applyHostChange(restored, null, keepSettings = false)
        }
    }
    PairingLinkEffect(links, paired, pairing, "MOSS Code")
    LaunchedEffect(paired) { if (sample == null && paired == false) AppShortcuts.clear(context) }
    /** The page before the first message ([WhereMessagesGo]). */
    var asksFirst by remember { mutableStateOf(sample == null && !WhereMessagesGo.agreed(context)) }
    LaunchedEffect(launch.screen) {
        when (launch.screen) {
            AppLaunch.Screen.pairWords -> sample?.pairCode?.let { pairing.scanned(it) }
            AppLaunch.Screen.pairLink -> sample?.pairCode?.let { pairing.opened(PairingLink.link(PhoneApp.code, it)) }
            AppLaunch.Screen.pairLinkOther -> sample?.pairCode?.let { pairing.opened(PairingLink.link(PhoneApp.moss, it)) }
            else -> {}
        }
    }

    DaybreakHost(dark, Destination(PhoneApp.code, client, activeHost, sample) {
        applyHostChange(it, null, keepSettings = false)
    }) {
        AlertNote()
        if (paired == null || (paired == false && pairing.restoring)) {
            CompositionLocalProvider(LocalNow provides sample?.now, LocalStill provides launch.still) {
                Connecting(loading = phoneText("Connecting to your environments"), retry = {
                    if (!pairing.restoring) pairing.restore()?.let { applyHostChange(it, null, false) }
                })
            }
        } else if (paired == false) {
            CompositionLocalProvider(LocalNow provides sample?.now, LocalStill provides launch.still) {
                PairingScreen(pairing, "MOSS Code", sampleCode = sample?.pairCode, welcome = launch.screen == AppLaunch.Screen.home) { computer ->
                    applyHostChange(computer, null, keepSettings = false)
                }
            }
        } else if (asksFirst) {
            WhereMessagesGoPage(PhoneApp.code) { WhereMessagesGo.agree(context); asksFirst = false }
        } else ReportsAnswers(PhoneApp.code) {
            val hostID = activeHost?.id ?: "default"
            EnvironmentScreenHost(environmentScreen, client, PhoneApp.code, "MOSS Code", sample?.pairCode, { applyHostChange(it, null, keepSettings = false) }, openScreens) { key(hostEpoch, hostID) { CompositionLocalProvider(LocalKeptForms provides KeptForms(draftStore, hostID)) {
                val sessions = remember { SessionsListModel(client) }
                // The sample's date is for expiry. The short delay after a card moves always uses elapsed time.
                val cards = remember { CardsModel(client, PhoneApp.code, now = { sample?.now ?: System.currentTimeMillis() }) }
                val settings = remember { SettingsModel(client, appVersion(context), PhoneApp.code, built = appBuilt(context)).also { it.confirmingUnpair = launch.confirmUnpair } }
                val scope = rememberCoroutineScope()
                val computerName = activeHost?.name?.takeIf { it.isNotEmpty() } ?: rememberComputerName(client, sample, true)
                val owners = rememberOwners(client, true)
                var projectStart by remember { mutableStateOf<NewSessionModel?>(null) }
                val notices = remember { NoticesModel(client) }
                // The tab bar: kept at the root so the sessions on it stay followed (and their conversations kept) as the person moves between them.
                val barStore = remember(hostID) {
                    if (sample == null) PrefsBarStore(context, hostID)
                    else MemoryBarStore(sample.barSeed?.let { mutableMapOf(sample.computerName to it) } ?: mutableMapOf(), sample.chatLast)
                }
                val newSession = remember(computerName, barStore) { NewSessionModel(client, computerName, places = barStore) }
                // (Held here, not at its box: the box is not on the screen when what was sent is cleared from it.)
                // (A private chat's first words are written down nowhere, like the rest of it.)
                KeptField("new-session/prompt", if (newSession.privateChat) "" else newSession.prompt, { newSession.prompt = it }, closes = false, of = newSession)
                val bar = remember { TabBarModel(client, sessions, barStore, computerName, scope, hostID = hostID, draftStore = draftStore) }
                DisposableEffect(bar) { onDispose { bar.stop() } }
                // The link as the person sees it on coming back: the bar dials (and follows its sessions again) at once, and the last state
                // stays with a quiet line meanwhile.
                val link = remember { LinkKeeper(client, scope, dial = { bar.returnedToFront() }).also { bar.link = it } }
                LaunchedEffect(link) { link.run() }
                var showEditor by remember { mutableStateOf(hostEpoch == 0 && launch.screen == AppLaunch.Screen.barEdit) }
                val stack = remember {
                    mutableStateListOf<CodeDest>(CodeDest.Home).also { s ->
                        if (openScreens.own == hostID) {
                            s.add(CodeDest.Settings)
                            s.add(CodeDest.Screen)
                        } else if (reopenSettings) {
                            s.add(CodeDest.Settings)
                        } else if (hostEpoch == 0) {
                            when (launch.screen) {
                                AppLaunch.Screen.session, AppLaunch.Screen.barEdit ->
                                    sample?.sessions?.firstOrNull { it.id == (launch.openID ?: "c2") }?.let { row ->
                                        s.add(CodeDest.Session(row))
                                    }
                                AppLaunch.Screen.cards -> s.add(CodeDest.NeedsYou)
                                AppLaunch.Screen.notices -> s.add(CodeDest.Notices)
                                AppLaunch.Screen.settings -> s.add(CodeDest.Settings)
                                AppLaunch.Screen.screenWatch -> { s.add(CodeDest.Settings); s.add(CodeDest.Screen) }
                                else -> {}
                            }
                        }
                    }
                }
                LaunchedEffect(cards) { cards.run() }
                LaunchedEffect(notices) { notices.run() }
                LaunchedEffect(computerName) { bar.computer = computerName; bar.start() }
                val top = stack.lastOrNull()
                val shownSession = (top as? CodeDest.Session)?.session?.id
                var page by rememberSaveable { mutableStateOf(PhoneTab.Home) }
                val places = rememberSaveableStateHolder()
                val browserState = remember { CodeBrowserState() }
                val openedSessions = remember { mutableMapOf<PhoneTab, SessionRow>() }
                LaunchedEffect(sessions.removedIDs) {
                    val removed = sessions.removedIDs
                    if (removed.isNotEmpty()) {
                        openedSessions.entries.removeAll { it.value.id in removed }
                        stack.removeAll { it is CodeDest.Session && it.session.id in removed }
                        if (stack.isEmpty()) stack.add(CodeDest.Home)
                    }
                }
                /** The page a new one begins on. */
                /** Settings was opened for the setup guide. */
                var guide by remember { mutableStateOf(false) }
                fun goHome() {
                    openedSessions.remove(PhoneTab.Home)
                    page = PhoneTab.Home
                    while (stack.size > 1) stack.removeAt(stack.lastIndex)
                }
                fun startBeside(row: SessionRow) {
                    scope.launch { newSession.beside(row) }
                    goHome()
                }
                fun createProject() {
                    projectStart = NewSessionModel(client, computerName, creatingProject = true)
                    stack.add(CodeDest.NewProject)
                }
                fun changeTab(next: PhoneTab) {
                    val current = stack.last() as? CodeDest.Session
                    if (current != null) {
                        if (next != page) openedSessions[page] = current.session
                        stack.removeAt(stack.lastIndex)
                    } else openedSessions.remove(page)
                    if (page == next) openedSessions.remove(next)
                    page = next
                    val saved = openedSessions[next]
                    if (saved != null) sessions.known(saved.id)?.takeIf { it.archived != true }?.let { selectOnBar(stack, it) }
                }
                /** Another version of the chat on the screen, at the message that has versions. */
                fun openVersion(to: BoxPanel.Version) {
                    scope.launch {
                        if (sessions.sessions.none { it.id == to.id }) sessions.load()
                        val row = sessions.sessions.firstOrNull { it.id == to.id } ?: return@launch
                        val conversation = bar.conversation(row)
                        conversation.startsAt = to.at
                        to.unsent?.let(conversation::putBack)
                        selectOnBar(stack, row)
                    }
                }
                var awaitingRow by remember { mutableStateOf<String?>(null) }
                var starting by remember { mutableStateOf(false) }
                fun startHomeSession(unsent: Boolean = false) {
                    if (starting) return
                    starting = true
                    scope.launch {
                        try {
                            val asked = awaitingRow != null
                            val id = awaitingRow ?: newSession.start() ?: run { awaitingRow = newSession.made; return@launch }
                            awaitingRow = id
                            sessions.load()
                            sessions.hold(client.code.controls.value, computerName)
                            val row = sessions.known(id) ?: run {
                                val read = if (newSession.privateChat) client.code.controls.value.features.isNotEmpty() else !sessions.loadFailed
                                if (newSession.missing(listRead = read, asked = asked)) awaitingRow = null
                                return@launch
                            }
                            if (unsent) newSession.letGo() else if (!newSession.applyLevel(id)) return@launch
                            awaitingRow = null
                            newSession.noted()
                            val text = if (unsent) "" else newSession.prompt.trim()
                            newSession.prompt = ""
                            if (stack.last() == CodeDest.Home || stack.last() is CodeDest.Session) {
                                page = PhoneTab.Home
                                selectOnBar(stack, row)
                            }
                            if (text.isNotEmpty()) {
                                val conversation = bar.conversation(row)
                                conversation.draft = text
                                conversation.send()
                            }
                        } finally { starting = false }
                    }
                }
                LaunchedEffect(alert, hostID, sessions.sessions, sessions.loaded, sessions.connection) {
                    if (sample == null && alert != null && alert.host == hostID) {
                        if (alert.card != null) {
                            if (stack.last() != CodeDest.NeedsYou) stack.add(CodeDest.NeedsYou)
                            AlertDestination.route = null
                            return@LaunchedEffect
                        }
                        // A side chat opens over the session it stands beside.
                        val of = alert.session?.let(sessions.beside::sessionOf)
                        val row = sessions.sessions.firstOrNull { it.id == (of ?: alert.session) }
                        if (row == null) {
                            if (sessions.loaded) AlertDestination.missing(alert, "That session isn't there any more.") { client.sessions().any { it.id == alert.session } }
                            return@LaunchedEffect
                        }
                        page = PhoneTab.Home
                        showEditor = false
                        stack.clear()
                        stack.add(CodeDest.Home)
                        selectOnBar(stack, row)
                        if (of != null) sessions.openingSideChat = alert.session
                        AlertDestination.route = null
                    }
                }
                // The session chosen last, for what another app shares.
                val recent = remember { RecentConversation(context, "code", hostID, sample == null) }
                LaunchedEffect(shownSession) { bar.show(shownSession); (top as? CodeDest.Session)?.takeUnless { it.session.isPrivate }?.let { recent.id = it.session.id; newSession.opened(it.session) } }
                LaunchedEffect(page, top) {
                    val session = stack.filterIsInstance<CodeDest.Session>().lastOrNull()?.session?.id
                    val panel = when (top) {
                        CodeDest.Home, is CodeDest.Session -> null
                        CodeDest.Settings -> "settings"
                        CodeDest.NeedsYou -> "requests"
                        CodeDest.Notices -> "notices"
                        else -> return@LaunchedEffect
                    }
                    sessions.visited(com.waifucave.moss.phone.model.CodeVisit(page.name, session, panel))
                }
                // Read once, before the effect below writes over it.
                val wasAt = remember { leftAt.takeIf { it.size == 4 && it[0] == hostID } }
                var returned by remember { mutableStateOf(wasAt == null) }
                LaunchedEffect(page, top, returned) {
                    if (!returned) return@LaunchedEffect
                    val session = stack.filterIsInstance<CodeDest.Session>().lastOrNull()?.session?.takeUnless { it.isPrivate }?.id
                    val panel = when (top) {
                        CodeDest.Home, is CodeDest.Session -> ""
                        CodeDest.Settings -> "settings"
                        CodeDest.NeedsYou -> "requests"
                        CodeDest.Notices -> "notices"
                        else -> return@LaunchedEffect
                    }
                    leftAt = arrayListOf(hostID, page.name, session.orEmpty(), panel)
                }
                fun returnTo(place: com.waifucave.moss.phone.model.CodeVisit) {
                    val tab = codeTabs.firstOrNull { it.name == place.tab } ?: return
                    val target = place.session?.let { id -> sessions.rows.firstOrNull { it.id == id && it.archived != true } ?: return }
                    if (page != tab) (stack.lastOrNull() as? CodeDest.Session)?.let { openedSessions[page] = it.session }
                    page = tab
                    while (stack.size > 1) stack.removeAt(stack.lastIndex)
                    if (target != null) selectOnBar(stack, target) else openedSessions.remove(tab)
                    when (place.panel) {
                        "settings" -> stack.add(CodeDest.Settings)
                        "requests" -> stack.add(CodeDest.NeedsYou)
                        "notices" -> stack.add(CodeDest.Notices)
                    }
                }
                // Declared before what takes in a share or a shortcut: one that asked for a place of its own has it.
                LaunchedEffect(sessions.loaded, sessions.loadFailed) {
                    if (returned || !sessions.loaded || sessions.loadFailed) return@LaunchedEffect
                    returned = true
                    val (_, tab, session, panel) = wasAt ?: return@LaunchedEffect
                    if (stack.size > 1 || Doors.handed != null || Doors.asked != null || AlertDestination.route != null) return@LaunchedEffect
                    returnTo(com.waifucave.moss.phone.model.CodeVisit(tab, session.ifEmpty { null }, panel.ifEmpty { null }))
                }
                val listed = remember(sessions.rows) { sessions.rows.filter { it.archived != true && it.isListed }.sortedByDescending { it.updatedAt } }
                fun openRow(row: SessionRow) {
                    page = PhoneTab.Home
                    showEditor = false
                    while (stack.size > 1 && stack.last() !is CodeDest.Session) stack.removeAt(stack.lastIndex)
                    selectOnBar(stack, row)
                }
                // Something shared from another app goes to the session chosen last; a shortcut opens its session, or the page a new one begins on.
                val landing = remember { Landing() }
                val handed = Doors.handed
                val asked = Doors.asked
                LaunchedEffect(handed, asked, sessions.loaded, sessions.loadFailed, listed) {
                    if (!sessions.loaded || sessions.loadFailed) return@LaunchedEffect
                    if (handed != null) {
                        val to = listed.firstOrNull { it.id == recent.id }
                        landing.begin(handed, to?.id)
                        to?.let(::openRow)
                        Doors.handed = null
                    }
                    if (asked != null) {
                        when (asked) {
                            is Doors.Asked.Open -> listed.firstOrNull { it.id == AppShortcuts.idIn(asked.key, hostID) }?.let(::openRow)
                            Doors.Asked.New -> { showEditor = false; goHome() }
                        }
                        Doors.asked = null
                    }
                }
                if (sample == null && sessions.loaded && !sessions.loadFailed) {
                    val places = listed.take(AppShortcuts.PLACES).map { ShortcutPlace(it.id, it.title ?: phoneText(it.untitled), bot = false) }
                    // Two that work at once trade places all the while: the order is told anew when the person opens another, not with each step.
                    LaunchedEffect(places.toSet(), shownSession) { AppShortcuts.put(context, hostID, "New session", places) }
                }
                val barItems = bar.items
                LaunchedEffect(barItems.size) { KeepCount.set(if (sample?.keptAway == false) 0 else barItems.size) }
                LaunchedEffect(barItems.isNotEmpty()) { if (barItems.isNotEmpty() && sample == null) askNotifications() }
                // Back in front: dial the computer now; every bar session is followed again from its last event, in one pass.
                var wasInFront by remember { mutableStateOf(true) }
                LaunchedEffect(foreground.inFront) {
                    if (foreground.inFront && !wasInFront) link.returnedToFront()
                    if (!foreground.inFront && wasInFront) link.wentAway()
                    wasInFront = foreground.inFront
                }
                LaunchedEffect(launch.startNew) {
                    if (hostEpoch == 0 && launch.startNew) {
                        newSession.load()
                        newSession.start()?.let { id ->
                            sessions.load()
                            sessions.sessions.firstOrNull { it.id == id }?.let { selectOnBar(stack, it) }
                        }
                    }
                }

                // An attached keyboard's shortcuts, the iPad's: only while the sessions are on the screen, not under a page that covers them.
                var searchAsked by remember { mutableIntStateOf(0) }
                var closeList by remember { mutableIntStateOf(0) }
                var libraryAsked by remember { mutableIntStateOf(0) }
                if (top == CodeDest.Home || top is CodeDest.Session) {
                    fun key(label: String, code: Int, with: Int = PhoneKeys.CTRL, act: (() -> Unit)?) = PhoneKey(phoneText(label), code, with, act?.let { { closeList++; it() } })
                    fun travel(by: Int) = sessions.neighbour(by)?.let { { sessions.travel(by)?.let(::returnTo); Unit } }
                    val on = shownSession?.takeIf(bar::isOnBar)
                    Shortcuts(phoneText("Sessions"), listOf(
                        key("New session", KeyEvent.KEYCODE_N) { goHome() }, key("Session tabs", KeyEvent.KEYCODE_T) { showEditor = true },
                        key("Settings", KeyEvent.KEYCODE_COMMA) { reopenSettings = true; stack.add(CodeDest.Settings) },
                        PhoneKey(phoneText("Search"), KeyEvent.KEYCODE_F) { searchAsked++ }, PhoneKey(phoneText("Search"), KeyEvent.KEYCODE_K) { searchAsked++ },
                        key("Library", KeyEvent.KEYCODE_L, PhoneKeys.CTRL_SHIFT) { libraryAsked++ },
                        key("Back", KeyEvent.KEYCODE_LEFT_BRACKET, act = travel(-1)), key("Forward", KeyEvent.KEYCODE_RIGHT_BRACKET, act = travel(1)),
                        key("Previous tab", KeyEvent.KEYCODE_TAB, PhoneKeys.CTRL_SHIFT, bar.besideShown(-1)?.let { row -> { openRow(row) } }),
                        key("Next tab", KeyEvent.KEYCODE_TAB, act = bar.besideShown(1)?.let { row -> { openRow(row) } }),
                        key("Close tab", KeyEvent.KEYCODE_W, act = on?.let { id -> {
                            val next = bar.besideShown(1)
                            bar.remove(id)
                            if (next != null && next.id != id) openRow(next) else goHome()
                        } })) + bar.items.mapIndexed { i, item -> PhoneKey(item.row.title ?: phoneText(item.row.untitled), KeyEvent.KEYCODE_1 + i) { closeList++; openRow(item.row) } })
                }

                LaunchedEffect(settings) { settings.run() }
                val shardText = settings.shardText
                val design = remember(shardText) { readShard(shardText) }
                val codeLook = remember(settings.environments) { codeAppearance(settings.environments.firstOrNull { it.isSelf }) }
                CompositionLocalProvider(LocalCodeAppearance provides codeLook, LocalLanding provides landing, LocalShard provides design, LocalLinkedEnvironment provides activeHost?.name.orEmpty().ifEmpty { computerName }.ifEmpty { null }, LocalNow provides sample?.now, LocalStill provides launch.still, LocalReconnecting provides link.reconnecting) {
                    LooseCardLine(cards, covered = top == CodeDest.NeedsYou || (top == CodeDest.Settings && settings.host.raisedCard != null), open = { stack.add(CodeDest.NeedsYou) }) { WithPanelColumn { PhoneTabs(codeTabs, page, ::changeTab, enabled = top == CodeDest.Home || top is CodeDest.Session) {
                            BackStack(stack) { dest ->
                                when (dest) {
                                    CodeDest.Home, is CodeDest.Session -> {
                                        val active = dest as? CodeDest.Session
                                        SessionsScreen(sessions, cards, computerName,
                                            onSettings = { reopenSettings = true; stack.add(CodeDest.Settings) },
                                            onSetup = { guide = true; reopenSettings = true; stack.add(CodeDest.Settings) },
                                            onBell = { stack.add(CodeDest.NeedsYou) },
                                            onNew = ::goHome,
                                            onProject = ::startBeside, onNewProject = ::createProject, client = client,
                                            onOpen = { selectOnBar(stack, it) }, notices = notices,
                                            onNotices = { stack.add(CodeDest.Notices) }, bar = bar,
                                            searchAsked = searchAsked, closeAsked = closeList, libraryAsked = libraryAsked,
                                            selectedSession = shownSession, returnTo = ::returnTo,
                                            startOpen = dest == CodeDest.Home && launch.screen in listOf(AppLaunch.Screen.search, AppLaunch.Screen.barIcons),
                                            shortcuts = { close ->
                                                TabBar(bar, shownSession,
                                                    onSelect = { close(); selectOnBar(stack, it) },
                                                    onEdit = { showEditor = true })
                                            }) { open ->
                                            places.SaveableStateProvider(page.name + "/" + (active?.session?.id ?: "")) {
                                                if (active != null) {
                                                    val model = remember(active) { bar.conversation(active.session, sample?.sendsOnOpen) }
                                                    LandHere(landing, active.session.id, model, scope)
                                                    ConversationScreen(model, cards, onBack = open, preset = launch.composer,
                                                        sessions = sessions, onOpenSession = { selectOnBar(stack, it) }, onOpenVersion = ::openVersion, onArchived = {
                                                            openedSessions.entries.removeAll { it.value.id == active.session.id }
                                                            if (stack.lastOrNull() == active) stack.removeAt(stack.lastIndex)
                                                        },
                                                        onNewSession = ::goHome,
                                                        startsAtTop = launch.scrollTop, scrollTo = launch.scrollTo, scrollBy = launch.scrollBy,
                                                        onBrowser = { stack.add(CodeDest.Browser(it)) })
                                                } else if (page == PhoneTab.Home) {
                                                    CodeHome(newSession, sessions, client, open, { startHomeSession() }, { startHomeSession(unsent = true) },
                                                        pending = awaitingRow != null, starting = starting, newProject = ::createProject, noted = { newSession.noted(); awaitingRow = null }) { selectOnBar(stack, it) }
                                                } else CodeBrowser(page, browserState, sessions, client, open, ::startBeside) { selectOnBar(stack, it) }
                                            }
                                        }
                                    }
                                    CodeDest.Notices -> NoticesScreen(notices) { stack.leave(dest) }
                                    is CodeDest.Browser -> TabWatchScreen(dest.model) { stack.leave(dest) }
                                    CodeDest.NeedsYou -> CompositionLocalProvider(LocalOpenCardSession provides { id ->
                                        val row = sessions.sessions.firstOrNull { it.id == id }
                                        if (row != null) { stack.leave(dest); selectOnBar(stack, row) }
                                        row != null
                                    }) {
                                        NeedsYouScreen(cards, owners::of) { stack.leave(dest) }
                                    }
                                    CodeDest.Settings -> SettingsScreen(
                                        model = settings,
                                        appName = "MOSS Code", settingsFollowed = true,
                                        cards = cards,
                                        onUnpaired = {
                                            bar.forgetAll()
                                            applyHostChange(null, hostID, keepSettings = false)
                                        },
                                        onBack = { guide = false; reopenSettings = false; stack.leave(dest) },
                                        guide = guide, onStart = ::goHome, usage = { UsagePanel(sessions) },
                                        onScreen = { stack.add(CodeDest.Screen) },
                                        onHostChanged = { next, removedID -> applyHostChange(next, removedID, keepSettings = true) },
                                        sampleCode = sample?.pairCode,
                                    )
                                    is CodeDest.SetUp -> SettingsScreen(setUpModel(dest.place, client, settings), "MOSS Code", onUnpaired = {}, onBack = { stack.leave(dest) }, settingsFollowed = dest.place.there == null, cards = cards, plugin = dest.place.plugin)
                                    CodeDest.Screen -> {
                                        Stands(openScreens, hostID, put = { own = hostID }, gone = { own = null })
                                        ScreenFlow(client, computerName) { stack.leave(dest) }
                                    }
                                    CodeDest.NewProject -> projectStart?.let { start ->
                                        ProjectStartScreen(start, sessions) { row ->
                                            if (stack.lastOrNull() == CodeDest.NewProject) {
                                                stack.removeAt(stack.lastIndex)
                                                projectStart = null
                                                if (row != null) selectOnBar(stack, row)
                                            }
                                        }
                                    }
                                }
                            }
                    } } }
                    LaunchedEffect(cards.setUpWanted) { cards.setUpPage()?.let { stack.add(CodeDest.SetUp(it)) } }
                    if (landing.choosing) PlaceSheet(phoneText("Share with"), listed.take(40).map { DoorPlace(it.id, it.title ?: phoneText(it.untitled), "${it.place} · ${it.computer}") },
                        none = phoneText("No sessions yet. Start one, then share again."), here = landing.aim, close = landing::closeChoice) { id ->
                        listed.firstOrNull { it.id == id }?.let { row -> scope.launch { landing.move(id); openRow(row) } }
                    }
                    if (showEditor) BarEditorSheet(bar, initialQuery = if (hostEpoch == 0 && launch.screen == AppLaunch.Screen.barEdit) "test" else "", onDone = { showEditor = false })
                }
            } } }
        }
    }
}

/** The paired computer's name: the sample's in pictures; the engine's own once paired on the real client. */
@Composable
private fun rememberComputerName(client: EngineClient, sample: Sample?, paired: Boolean): String {
    var name by remember { mutableStateOf(sample?.computerName ?: "") }
    if (sample == null) LaunchedEffect(client, paired) {
        if (paired) name = try { client.pairedComputer()?.name ?: "" } catch (e: CancellationException) { throw e } catch (e: Exception) { "" }
    }
    return name
}

/**
 * Whose a card is, for the heading of its group in Needs You: the bot's name or the session's title, looked up on the
 * engine (each app shows the other app's cards too when that app isn't paired). A card neither raised is the computer's.
 */
class CardOwners(private val bots: Map<String, String>, private val sessions: Map<String, String?>, private val accents: Map<String, String?> = emptyMap()) {
    /** The colour of the bot whose card it is, as its replies wear it; null for a session's or the environment's. */
    fun accent(card: Card): String? = card.bot?.let { accents[it] }
    fun of(card: Card): String {
        card.bot?.let { id -> return bots[id] ?: phoneText("A bot") }
        card.session?.let { id -> return sessions[id]?.takeIf { it.isNotBlank() } ?: if (id in sessions) phoneText("A coding session") else phoneText("A session") }
        return phoneText("Your environment")
    }
}

@Composable
private fun rememberOwners(client: EngineClient, paired: Boolean): CardOwners {
    var owners by remember { mutableStateOf(CardOwners(emptyMap(), emptyMap())) }
    LaunchedEffect(client, paired) {
        if (!paired) return@LaunchedEffect
        val bots = try { client.bots() } catch (e: CancellationException) { throw e } catch (e: Exception) { emptyList() }
        val sessions = try { client.sessions().let { rows -> rows.associate { row -> row.id to (rows.firstOrNull { it.id == row.sideOf } ?: row).title } } } catch (e: CancellationException) { throw e } catch (e: Exception) { emptyMap() }
        owners = CardOwners(bots.associate { it.id to it.name }, sessions, bots.associate { it.id to CardPalette.replyAccent(it.name, it.face) })
    }
    return owners
}

/** What a connector's page is drawn from: Settings' own model, or one of its own for another environment. */
@Composable
internal fun setUpModel(place: com.waifucave.moss.phone.model.SetUpPlace, client: com.waifucave.moss.phone.client.EngineClient, settings: SettingsModel): SettingsModel =
    if (place.there == null) settings else remember(place) { SettingsModel(client, settings.version, settings.app, there = place.there) }
