package com.waifucave.moss.phone.vm

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.decodeTabJpeg
import com.waifucave.moss.phone.ui.phoneText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * What a bot or a coding session does on a screen, for its page and for the card in its conversation (`ComputerCard`): the newest picture it took itself, about one a second at most, and where it can be taken over. Nothing is streamed
 * for it.
 */
class BotScreenModel(/** Whose it is: the bot, or a coding session in its place, under its agent's name. */ val bot: Bot, private val client: EngineClient,
    private val decode: suspend (ByteArray) -> TabPicture? = { decodeTabJpeg(it) }, private val session: Boolean = false) {
    constructor(source: ConversationModel.Source, client: EngineClient) : this(
        when (source) {
            is ConversationModel.Source.OfBot -> source.bot
            is ConversationModel.Source.OfSession -> source.session.let { Bot(id = it.id, name = AgentLook.of(it.backend).name, computer = it.computer, mainSession = it.id) }
        }, client, session = source is ConversationModel.Source.OfSession)

    /** What it does now; null: it uses no app and no screen. */
    var now by mutableStateOf<BotScreenNow?>(null)
        private set
    /** The newest picture, kept while no newer one came. */
    var picture by mutableStateOf<TabPicture?>(null)
        private set
    /** The environment can't be reached now. */
    var away by mutableStateOf(false)
        private set
    /** It was asked at least once. */
    var read by mutableStateOf(false)
        private set
    /** The environment whose screen it is, by its name, where that isn't the one the phone is connected to. */
    var on by mutableStateOf<String?>(null)
        private set
    /** The name of the one the phone is connected to. */
    private var here by mutableStateOf<String?>(null)
    /** The environment it works on, by its name. */
    val place: String? get() = on ?: here
    /** Whether it uses anything, and its picture's width by its height: what a conversation goes by, which isn't drawn anew for each picture. */
    val uses by derivedStateOf { now != null }
    val shape by derivedStateOf { picture?.image?.let { it.width / it.height.coerceAtLeast(1).toFloat() } }
    /** There is a screen to take over there. One that is refused counts as well: the page it opens says why. */
    var canTakeOver by mutableStateOf(false)
        private set
    private var learned = false
    private var number: Long? = null
    private var asking = false

    /** Follows it for as long as the page is looked at: at once when the environment says that something changed, and by asking, as another environment's word doesn't come here. */
    suspend fun follow() = coroutineScope {
        launch { while (true) { if (now != null && !learned) learn(); delay(500) } }
        launch { client.events().collect { if (it is EngineEvent.BotScreenChanged && it.bot == bot.id) heard() } }
        while (true) {
            look()
            delay(if (now == null) 4_000 else 1_000)
        }
    }

    /** Every environment is asked at once and the first that has it is shown: a call to one that is off takes seconds to fail, and holds up nobody's answer. */
    suspend fun look() {
        if (asking) return
        asking = true
        try {
            val before = shows
            if (now != null) {
                // Where it works now, alone.
                val place = on
                (ask(place) as? Told.Here)?.let { show(it.found, place); return }
            }
            val hosts = client.hosts()
            val here = hosts.firstOrNull { it.isActive }?.name
            this.here = here
            fun place(name: String?): String? = name?.takeUnless { it.isEmpty() || here == null || it.equals(here, ignoreCase = true) }
            // The one the phone is connected to, where the bot runs, and the person's other environments: a bot may be attached to any of them.
            val places = (listOf(null, place(bot.computer)) + hosts.map { place(it.name) }).distinct().filterNot(::letBe)
            coroutineScope {
                val answers = Channel<Pair<String?, Told>?>(Channel.UNLIMITED)
                for (p in places) launch { answers.send(p to ask(p)) }
                var late: Job? = null
                var left = places.size
                var reached = false
                while (left > 0) {
                    val answer = answers.receive()
                    if (answer == null) { rest(false, before); continue }
                    when (val told = answer.second) {
                        is Told.Here -> { coroutineContext.cancelChildren(); show(told.found, answer.first); return@coroutineScope }
                        Told.Nothing -> { reached = true; if (late == null) late = launch { delay(PATIENCE); answers.send(null) } }
                        Told.Away -> {}
                    }
                    left--
                }
                late?.cancel()
                rest(!reached, before)
            }
        } finally { asking = false }
    }

    /** The environment the phone is connected to said that something changed there. It is heard while the others are still asked. */
    private suspend fun heard() {
        if (!asking) return look()
        if (now == null || on == null) (ask(null) as? Told.Here)?.let { show(it.found, null) }
    }

    private sealed interface Told {
        class Here(val found: BotScreenNow) : Told
        data object Nothing : Told
        data object Away : Told
    }

    private suspend fun ask(place: String?): Told =
        try {
            val after = if (place == on) number else null
            (if (session) client.sessionScreen(bot.id, after, place) else client.botScreen(bot.id, after, place))?.let { Told.Here(it) } ?: Told.Nothing
        }
        catch (e: CancellationException) { throw e }
        catch (e: ScreenNotOffered) { Told.Nothing } catch (e: ScreenRefused) { Told.Nothing }
        catch (e: Exception) { if (place != null) missed[place] = System.nanoTime(); Told.Away }

    private val missed = mutableMapOf<String, Long>()
    private fun letBe(place: String?): Boolean = place != null && missed[place]?.let { System.nanoTime() - it < QUIET } == true

    /** It uses nothing anywhere, as far as was heard; not when something was shown meanwhile. */
    private fun rest(gone: Boolean, before: Int) {
        if (shows != before) return
        now = null; picture = null; number = null; on = null; canTakeOver = false; learned = false
        away = gone; read = true
    }
    private var shows = 0

    private companion object {
        /** How long the others are waited for once one said that the bot uses nothing there. What they say later still counts. */
        const val PATIENCE = 1_000L
        /** Another environment that couldn't be reached isn't asked again for this long: each try there takes seconds. */
        const val QUIET = 30_000_000_000L
    }

    private suspend fun show(found: BotScreenNow, place: String?) {
        val new = found.picture?.let { decode(it) }
        shows++
        if (place != on) { picture = null; number = null; canTakeOver = false; learned = false }
        on = place
        if (new != null) { picture = new; number = found.number }
        now = found
        away = false; read = true
    }

    /** The turn is over: nothing is shown any more. (What was still asked ended with [follow].) */
    fun ends() {
        now = null; picture = null; number = null; on = null; canTakeOver = false; learned = false
    }

    /** Who uses what, or who has it, for the card's bar. */
    fun line(name: String): String {
        val now = now ?: return ""
        val place = place ?: phoneText("your environment")
        return when {
            now.taken -> now.holder?.let { phoneText("{0} has control of {1}", it, place) } ?: phoneText("You have control of {0}", place)
            now.browser -> phoneText("{0} is using a browser", name)
            else -> phoneText("{0} is using {1}", name, place)
        }
    }

    /** Asked once for as long as the bot is at work there; again when it couldn't be asked. */
    suspend fun learn() {
        val place = on
        val can = try { client.computerDisplays(place).displays.isNotEmpty() } catch (e: CancellationException) { throw e } catch (e: ScreenNotOffered) { false } catch (e: ScreenRefused) { true } catch (e: Exception) { return }
        if (now != null && on == place) { canTakeOver = can; learned = true }
    }

    /** The screen it works on, as the person takes it over. */
    fun takeOver() = ScreenDisplaysModel(client, on, bot.id)

    /** What it does, in one line; where the bot said none, what it uses. */
    val title: String get() = now?.doing ?: now?.app?.let { phoneText("Using {0}", it) } ?: phoneText("Using this environment")
}
