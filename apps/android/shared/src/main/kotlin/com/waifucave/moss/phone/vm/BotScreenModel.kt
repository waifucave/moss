package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.AgentLook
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
 * What a bot or a coding session does on a screen, for its page: the newest picture it took itself, about one a second at most, and where it can be taken over. Nothing is streamed
 * for it.
 */
class BotScreenModel(/** Whose it is: the bot, or a coding session in its place, under its agent's name. */ val bot: Bot, private val client: EngineClient,
    private val decode: suspend (ByteArray) -> TabPicture? = { decodeTabJpeg(it) }, private val session: Boolean = false,
    /** The environment the card that opened the page is about: it alone is asked, so that the page never shows another one than the card did. */ private val at: String? = null) {
    constructor(source: ConversationModel.Source, client: EngineClient, at: String? = null) : this(
        when (source) {
            is ConversationModel.Source.OfBot -> source.bot
            is ConversationModel.Source.OfSession -> source.session.let { Bot(id = it.id, name = AgentLook.of(it.backend).name, computer = it.computer, mainSession = it.id) }
        }, client, session = source is ConversationModel.Source.OfSession, at = at)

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
    /** There is a screen to take over there, and no other device of the person has it. One that is refused counts as well: the page it opens says why. */
    val canTakeOver: Boolean get() = offered && now?.work?.taken?.mine != false
    private var offered by mutableStateOf(false)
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
            if (at != null) {
                val place = at.takeUnless { a -> client.hosts().firstOrNull { it.isActive }?.name.equals(a, ignoreCase = true) }
                when (val told = ask(place)) { is Told.Here -> show(told.found, place); Told.Nothing -> rest(false, before); Told.Away -> rest(true, before) }
                return
            }
            if (now != null) {
                // Where it works now, alone.
                val place = on
                (ask(place) as? Told.Here)?.let { show(it.found, place); return }
            }
            val hosts = client.hosts()
            val here = hosts.firstOrNull { it.isActive }?.name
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
        if (at == null && (now == null || on == null)) (ask(null) as? Told.Here)?.let { show(it.found, null) }
    }

    private sealed interface Told {
        class Here(val found: BotScreenNow) : Told
        data object Nothing : Told
        data object Away : Told
    }

    private suspend fun ask(place: String?): Told =
        try {
            val after = if (place == on) number else null
            (if (session || at != null) atWork(after, place) else client.botScreen(bot.id, after, place))?.let { Told.Here(it) } ?: Told.Nothing
        }
        catch (e: CancellationException) { throw e }
        catch (e: ScreenNotOffered) { Told.Nothing } catch (e: ScreenRefused) { if (at == null) Told.Nothing else Told.Away }
        catch (e: Exception) { if (place != null) missed[place] = System.nanoTime(); Told.Away }

    private val missed = mutableMapOf<String, Long>()
    private fun letBe(place: String?): Boolean = place != null && missed[place]?.let { System.nanoTime() - it < QUIET } == true

    /** It uses nothing anywhere, as far as was heard; not when something was shown meanwhile. */
    private fun rest(gone: Boolean, before: Int) {
        if (shows != before) return
        now = null; picture = null; number = null; on = null; offered = false; learned = false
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
        if (place != on) { picture = null; number = null; offered = false; learned = false }
        on = place
        if (new != null) { picture = new; number = found.number }
        now = found
        away = false; read = true
    }

    /** Whose work it is, as the environments name it. */
    private val worker get() = if (session) ScreenWorker.OfSession(bot.id) else ScreenWorker.OfBot(bot.id)

    /** What a coding session, or the bot of a card, does there. In MOSS's own browser it is shown as that tab, and not here. */
    private suspend fun atWork(after: Long?, place: String?): BotScreenNow? {
        val got = client.screenWork(worker, after, place) ?: return null
        val work = got.now
        return if (work.on == ScreenWork.On.browser) null
        else BotScreenNow(work.on == ScreenWork.On.screen, work.app, work.doing, got.picture?.number ?: work.picture, got.picture?.jpeg, work.pointer, work.taken != null, work)
    }

    /** Asked once for as long as the bot is at work there; again when it couldn't be asked. */
    suspend fun learn() {
        val place = on
        val can = try { client.computerDisplays(place).displays.isNotEmpty() } catch (e: CancellationException) { throw e } catch (e: ScreenNotOffered) { false } catch (e: ScreenRefused) { true } catch (e: Exception) { return }
        if (now != null && on == place) { offered = can; learned = true }
    }

    /** The screen it works on, as the person takes it over. */
    fun takeOver(on: String? = this.on) = ScreenDisplaysModel(client, on, worker)

    /** What it does, in one line; where the bot said none, what it uses; and while a device of the person has it, that. */
    val title: String get() {
        val work = now?.work
        val taken = work?.taken
        if (work != null && taken != null) return if (taken.mine) phoneText("{0} waits until you give it back", bot.name) else ComputerInUse.words(bot.name, work)
        return now?.doing ?: now?.app?.let { phoneText("Using {0}", it) } ?: phoneText("Using this environment")
    }
}
