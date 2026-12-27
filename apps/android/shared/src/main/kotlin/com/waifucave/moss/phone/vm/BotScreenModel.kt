package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.decodeTabJpeg
import com.waifucave.moss.phone.ui.phoneText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * What a bot does on a screen, for its page: the newest picture it took itself, about one a second at most, and where it can be taken over. Nothing is streamed
 * for it.
 */
class BotScreenModel(val bot: Bot, private val client: EngineClient, private val decode: suspend (ByteArray) -> TabPicture? = { decodeTabJpeg(it) }) {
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
    private var number: Long? = null
    private var asking = false

    /** Follows it for as long as the page is looked at: at once when the environment says that something changed, and by asking, as another environment's word doesn't come here. */
    suspend fun follow() = coroutineScope {
        launch { client.events().collect { if (it is EngineEvent.BotScreenChanged && it.bot == bot.id) look() } }
        while (true) {
            look()
            delay(if (now == null) 4_000 else 1_000)
        }
    }

    suspend fun look() {
        if (asking) return
        asking = true
        try {
            val hosts = client.hosts()
            val here = hosts.firstOrNull { it.isActive }?.name
            fun place(name: String?): String? = name?.takeUnless { it.isEmpty() || here == null || it.equals(here, ignoreCase = true) }
            // Where it works now first, then where it runs, then the person's other environments: a bot may be attached to any of them.
            val places = ((if (now == null) emptyList() else listOf(on)) + place(bot.computer) + null + hosts.map { place(it.name) }).distinct()
            var reached = false
            for (p in places) {
                val found = try { client.botScreen(bot.id, if (p == on) number else null, p).also { reached = true } }
                catch (e: CancellationException) { throw e }
                catch (e: ScreenNotOffered) { reached = true; null } catch (e: ScreenRefused) { reached = true; null } catch (e: Exception) { null }
                if (found != null) { show(found, p); return }
            }
            now = null; picture = null; number = null; on = null
            away = !reached; read = true
        } finally { asking = false }
    }

    private suspend fun show(found: BotScreenNow, place: String?) {
        val new = found.picture?.let { decode(it) }
        if (place != on) { picture = null; number = null }
        on = place
        if (new != null) { picture = new; number = found.number }
        now = found
        away = false; read = true
    }

    /** The screen it works on, as the person takes it over. */
    fun takeOver() = ScreenDisplaysModel(client, on, bot.id)

    /** The app and, where it isn't the connected one, the environment. */
    val place: String get() = listOfNotNull(now?.let { it.app ?: phoneText("Whole screen") }, on).joinToString(" · ")
    /** What it does; the app where it doesn't say. */
    val title: String get() = now?.doing ?: now?.app ?: phoneText("Whole screen")
}
