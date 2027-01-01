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
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The computer a bot or a coding session uses now, which its thinking bubble closes round (`AroundScreen`): what the environments tell of it (`screen.works`,
 * `screen_work_changed`), and the newest picture it took there, asked for only while the bubble is looked at.
 */
class ComputerInUse(val worker: ScreenWorker, private val client: EngineClient, /** Said as the screen comes or goes, or somebody takes it: the bubbles make room for it. */ private val changes: () -> Unit = {}, private val decode: suspend (ByteArray) -> TabPicture? = { decodeTabJpeg(it) }) {
    /** What it does there; null: it uses none. */
    var now: ScreenWork?
        get() = work
        private set(value) { if ((value == null) != (work == null) || (value?.taken == null) != (work?.taken == null)) changes(); work = value }
    private var work by mutableStateOf<ScreenWork?>(null)
    /** The newest picture, kept while no newer one came. */
    var picture: TabPicture?
        get() = newest
        private set(value) { if (ratio(value) != ratio(newest)) changes(); newest = value }
    private var newest by mutableStateOf<TabPicture?>(null)
    private fun ratio(of: TabPicture?) = of?.image?.let { it.width / it.height.coerceAtLeast(1).toFloat() }
    /** Whether it uses one, and its picture's width by its height: what the conversation goes by, which isn't drawn anew for each picture. */
    val uses by derivedStateOf { now != null }
    val shape by derivedStateOf { ratio(picture) }
    /** Somebody has control of it: the bot waits. */
    val held by derivedStateOf { now?.taken != null }
    /** The bubble stands on while there is a screen in it, or somebody has control: what is said meanwhile comes in over it, and it doesn't become that. */
    val stays by derivedStateOf { uses && (shape != null || held) }

    /** It may be at work on two environments at once: the one this phone has in hand, else the one that is shown until it ends there, then the next. */
    private var works = emptyList<ScreenWork>()
    private var number: Long? = null
    private var heard = 0
    /** Between two looks: the first picture ends it at once. */
    private val first = Channel<Unit>(Channel.CONFLATED)

    /** Asked when the conversation opens and after every gap in the events. What is heard while it is asked is newer: then it is asked again. */
    suspend fun list() {
        repeat(3) {
            val before = heard
            // An older environment doesn't know the call: no card. One that can't be reached now says so after it is there again.
            val all = try { client.screenWorks() } catch (e: CancellationException) { throw e } catch (_: Exception) { return }
            if (before == heard) { show(all.filter { it.worker == worker }); return }
        }
    }

    fun changed(whose: ScreenWorker, computer: String, work: ScreenWork?) {
        if (whose != worker) return
        heard++
        show(when {
            work == null -> works.filter { it.computer != computer }
            works.any { it.computer == computer } -> works.map { if (it.computer == computer) work else it }
            else -> works + work
        })
    }

    private fun show(all: List<ScreenWork>) {
        works = all
        val next = all.firstOrNull { it.taken?.mine == true } ?: all.firstOrNull { it.computer == now?.computer } ?: all.firstOrNull()
        // Another environment's pictures have numbers of their own. One that isn't there any more has none.
        val none = next?.computer != now?.computer || now?.picture == null
        if (next?.computer != now?.computer || next?.picture == null) { picture = null; number = null }
        now = next
        if (none && next?.picture != null) first.trySend(Unit)
    }

    /** One picture a second at most, and only a new one; the first as soon as there is one. */
    suspend fun look() {
        while (true) {
            val work = now
            var wait = 1_000L
            if (work?.picture != null && work.picture != number) {
                try { pictureOf(work) } catch (e: CancellationException) { throw e } catch (_: Exception) {
                    // A card without any picture asks again sooner than one that has one.
                    if (picture != null) wait = 4_000L
                }
            }
            withTimeoutOrNull(wait) { first.receive() }
        }
    }
    private suspend fun pictureOf(work: ScreenWork) {
        val got = client.screenWork(worker, number, work.computer)?.picture ?: return
        val new = decode(got.jpeg)
        if (now?.computer != work.computer || now?.picture == null) return
        if (new != null) picture = new
        number = got.number
    }

    /** Who uses what, or who has it: read out with the bubble, and on its line while somebody has control. */
    fun line(name: String): String = now?.let { words(name, it) }.orEmpty()

    companion object {
        fun words(name: String, work: ScreenWork): String {
            val browser = work.on == ScreenWork.On.browser
            val taken = work.taken ?: return if (browser) phoneText("{0} is using a browser", name) else phoneText("{0} is using {1}", name, work.computer)
            if (taken.mine) return if (browser) phoneText("You have control of the browser") else phoneText("You have control of {0}", work.computer)
            // (The one kind of device that isn't a name; "iPad" and the like, and a device's own name, stay as they are.)
            val by = (if (taken.by == "Android phone") phoneText("Android phone") else taken.by)
                ?: return if (browser) phoneText("Another of your devices has control of the browser") else phoneText("Another of your devices has control of {0}", work.computer)
            return if (browser) phoneText("Your {0} has control of the browser", by) else phoneText("Your {0} has control of {1}", by, work.computer)
        }
    }
}
