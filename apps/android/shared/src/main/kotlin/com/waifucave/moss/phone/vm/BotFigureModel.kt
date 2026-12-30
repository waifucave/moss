package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FigureFiles
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.BotFigure
import com.waifucave.moss.phone.model.VoiceLevels
import java.io.File
import java.net.URLEncoder
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** The page a character is drawn in: a web view on the phone, a test's own elsewhere. */
internal interface FigurePage {
    fun tell(message: String)
    /** Nobody sees it: the page stops as a whole. */
    fun paused(on: Boolean)
    fun close()
}
/** What the page says, and that its program ended. */
internal class FigureSays(val heard: (String) -> Unit, val gone: () -> Unit)

/** Answers the page: our own document, the one module that draws, and her files, each from this phone's copy. Nothing else has an address. */
internal class FigureServer(figure: BotFigure, private val files: FigureFiles, id: String = UUID.randomUUID().toString()) {
    /** A name that is nobody's (RFC 2606), answered by the app and never by a network. */
    val host = "$id.character.invalid"
    val start = "https://$host/"
    private val nonce = UUID.randomUUID().toString()
    private val page = figure.page.sha256
    private val hers = figure.files.associateBy { it.path }
    /** Only the module with this document's nonce runs; her files are data whatever they say they are. No address but this host's is reached. */
    val policy = "default-src 'none'; script-src 'nonce-$nonce' 'wasm-unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; connect-src https://$host blob: data:; " +
        "img-src https://$host blob: data:; base-uri 'none'; form-action 'none'; object-src 'none'"
    val document = """
        <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
        <div id="moss-root"></div><script type="module" nonce="$nonce" src="/page.js"></script>
    """.trimIndent()

    /** Where the page asks for one of her files. */
    fun address(path: String) = "/c/" + path.split('/').joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }

    sealed interface Answer {
        data object Document : Answer
        data class Of(val media: String, val file: File) : Answer
    }
    /** What a (decoded) path of this host answers; null: nothing is there. */
    fun answer(path: String): Answer? = when {
        path == "/" -> Answer.Document
        path == "/page.js" -> files.at(page)?.let { Answer.Of("text/javascript", it) }
        path.startsWith("/c/") -> hers[path.removePrefix("/c/")]?.let { f -> files.at(f.sha256)?.let { Answer.Of(f.media, it) } }
        else -> null
    }
}

/**
 * A bot's character at the top of its chat: read from the environment, kept here by its files' hashes, and drawn by the page the environment brings. The bot's
 * face stands until she does, and wherever she can't. The iPhone's `BotFigureModel`, state by state. Used on the main thread.
 */
internal class BotFigureModel(
    val bot: Bot, private val client: EngineClient, private val files: FigureFiles, private val scope: CoroutineScope,
    private val metered: () -> Boolean, private val words: Words, private val fits: Boolean = true,
    private val io: CoroutineDispatcher = Dispatchers.IO, /** How long the page has to show her: a little over the minute it gives a model to load. */ private val patienceMs: Long = 65_000,
    private val make: (FigureServer, FigureSays) -> FigurePage,
) {
    sealed interface State {
        /** None is known: the bot has none, the environment is older, or it can't be asked now. */
        data object None : State
        /** A large download on mobile data waits for the person's word. */
        data class Asks(val name: String, val size: Long) : State
        data class Coming(val part: Float) : State
        /** Her files are here and the page begins. */
        data object Begins : State
        data object Stands : State
        /** She can't be drawn here: her picture or the face stays. */
        data object Failed : State
        /** Here, but nothing moves now: her picture stands. */
        data object Rests : State
    }
    /** What holds her still or away now. [calm]: less motion is asked for, so she stands still, and her expression, a slow blink and her mouth stay. [still]:
     *  nothing at all moves (a test's screen). */
    data class Rest(val hidden: Boolean = false, val saves: Boolean = false, val still: Boolean = false, val calm: Boolean = false)
    /** What the person said of a character on mobile data, kept: asked once. */
    interface Words { fun of(key: String): Boolean?; fun keep(key: String, yes: Boolean) }

    var state by mutableStateOf<State>(State.None); private set
    var page by mutableStateOf<FigurePage?>(null); private set
    /** Whether her page draws nothing now. */
    var paused = false; private set
    /** What stands in her circle now, for the bot's row in the side panel: a copy of the one drawing, ten a second while a row asks for them. */
    var small by mutableStateOf<String?>(null); private set
    private var rows = 0
    private val copied = mutableListOf<Pair<Double, Int>>()
    /** What a copy costs, told once for each character shown: its time in ms and its characters. */
    var costs: ((Double, Int) -> Unit)? = null
    private var figure: BotFigure? = null
    private var server: FigureServer? = null
    private var rest = Rest()
    private var holds = false
    /** She stands in this picture of the pose she was in, in place of her page, while the chat is scrolled where the frames don't keep up. */
    var held by mutableStateOf<String?>(null); private set
    private var mood = "idle"
    private var dark = false
    private var ready = false
    private var job: Job? = null
    private var late: Job? = null
    private var voice: (() -> Unit)? = null
    /** Her name, for who can't see her. */
    val standing: String? get() = if (state == State.Stands) figure?.name else null

    /** Asks for her and brings what is missing. Again at each opening of the chat, and when her record changed. */
    fun open() { job?.cancel(); job = scope.launch { bring() } }

    private suspend fun bring() {
        // Power is saved, or this phone is small: nothing is fetched and nothing moves. Her picture stands.
        if (rest.saves || !fits) { if (state != State.Stands) state = State.Rests; return }
        val found = try { client.host(BotFigure.of(bot.id)) } catch (e: CancellationException) { throw e } catch (_: Exception) {
            if (figure == null) state = State.None
            return
        }
        if (found == null) { drop(); figure = null; state = State.None; return }
        if (found == figure && (state == State.Begins || state == State.Stands)) return
        if (found != figure) { drop(); figure = found }
        val missing = withContext(io) { found.parts.sortedBy { it.size }.filter { files.at(it.sha256) == null } }
        val left = missing.sumOf { it.size }
        if (left > ASKS_FROM && metered()) when (words.of(key(found))) {
            true -> {}
            false -> { state = State.Rests; return }
            null -> { state = State.Asks(found.name, left); return }
        }
        if (missing.isNotEmpty()) {
            state = State.Coming(0f)
            var got = 0L
            try {
                for (file in missing) {
                    withContext(io) { files.fetch(file, { got += it }) { from -> client.host(BotFigure.piece(bot.id, file.sha256, from)) } }
                    state = State.Coming((got.toDouble() / left).toFloat().coerceAtMost(1f))
                }
            } catch (e: CancellationException) { throw e } catch (_: Exception) {
                // What came whole stays: the next opening goes on from there.
                figure = null; state = State.Failed
                return
            }
        }
        withContext(io) { files.keep(found.parts.mapTo(HashSet()) { it.sha256 }) }
        show(found)
    }

    private fun key(f: BotFigure) = f.files.map { it.sha256 }.sorted().joinToString("").hashCode().toString(16)
    fun decide(yes: Boolean) {
        val f = figure ?: return
        if (state !is State.Asks) return
        words.keep(key(f), yes)
        if (yes) open() else state = State.Rests
    }

    private fun show(f: BotFigure) {
        if (page != null) return
        val server = FigureServer(f, files)
        this.server = server
        ready = false
        state = State.Begins
        // (Nothing of a page that was closed is heard.)
        val made = try { make(server, FigureSays({ if (this.server === server) heard(it) }, { if (this.server === server) end(State.Failed) })) } catch (_: Exception) { return end(State.Failed) }
        if (this.server !== server) return made.close()
        page = made
        // (While nobody sees her the page gets no frames: that time doesn't count against her.)
        late = scope.launch { do delay(patienceMs) while (state == State.Begins && rest.hidden); if (state == State.Begins) end(State.Failed) }
    }
    private fun end(state: State) { drop(); this.state = state }
    /** Her page goes; her files stay. */
    private fun drop() {
        late?.cancel(); late = null
        voice?.invoke(); voice = null
        server = null; ready = false; small = null; held = null
        page?.close(); page = null
    }
    /** The chat was left. */
    fun close() { job?.cancel(); job = null; drop(); figure = null; if (state != State.Failed) state = State.None }
    /** The system runs out of memory: her picture stands until the chat is opened again. */
    fun shed() { if (page != null) end(State.Rests) }

    fun moves(mood: String) { if (this.mood != mood) { this.mood = mood; say(JSONObject().put("type", "mood").put("mood", mood)) } }
    fun themed(dark: Boolean) { if (this.dark != dark) { this.dark = dark; say(JSONObject().put("type", "dark").put("dark", dark)) } }
    /** Nobody sees her, or nothing at all is to move: the page stops at the picture she stands in. While power is saved she goes, and her picture stands. */
    fun rests(rest: Rest) {
        val was = this.rest
        if (was == rest) return
        this.rest = rest
        val now = rest.hidden || rest.saves || rest.still
        if (paused != now) { paused = now; say(JSONObject().put("type", "paused").put("paused", now)) }
        if (was.calm != rest.calm) say(JSONObject().put("type", "calm").put("calm", rest.calm))
        // Where nothing is to move, or little, the still picture stands in the panel.
        if (rest.still || rest.calm) small = null
        // The page as a whole stops only where nobody sees it, and not before she stands: one that is stopped shows nothing new, not even her first picture.
        if (was.hidden != rest.hidden && state == State.Stands) page?.paused(rest.hidden)
        if (rest.saves && !was.saves) { job?.cancel(); if (page != null || state != State.None) end(State.Rests) }
        if (!rest.saves && was.saves) open()
    }
    /** The chat is being scrolled and this phone's frames don't keep up with both: she holds her pose until it has come to rest. (Not her drawing costs the frames:
     *  a web view is put on the screen again with every one of them. So her page gives a picture of her pose, and that stands in its place.) */
    fun holds(on: Boolean) {
        if (holds == on) return
        holds = on
        if (!on) held = null
        if (state == State.Stands) say(JSONObject().put("type", "hold").put("on", on))
    }
    /** A row shows her too, or doesn't any more. */
    fun row(shows: Boolean) {
        val was = rows > 0
        rows = (rows + if (shows) 1 else -1).coerceAtLeast(0)
        if (was != rows > 0) say(JSONObject().put("type", "small").put("on", rows > 0))
    }
    private fun say(m: JSONObject) { if (ready) page?.tell(m.toString()) }

    private fun heard(text: String) {
        val f = figure ?: return; val s = server ?: return
        val m = if (text.length < 2 * SMALL_MOST) try { JSONObject(text) } catch (_: org.json.JSONException) { return } else return
        when (m.opt("type")) {
            "ready" -> if (!ready) {
                ready = true
                say(JSONObject().put("type", "start").put("bot", bot.id).put("name", f.name).put("src", s.address(f.main)).put("about", JSONObject(f.about))
                    .put("language", Locale.getDefault().language).put("dark", dark).put("mood", mood).put("paused", paused).put("calm", rest.calm))
                if (rows > 0) say(JSONObject().put("type", "small").put("on", true))
                voice = VoiceLevels.hear { session, levels, cut ->
                    if (session == bot.mainSession && state == State.Stands) say(JSONObject().put("type", "speech").put("cut", cut)
                        .put("frames", JSONArray(levels.map { JSONObject().put("t", it.t).put("rms", it.rms).put("centroid", it.centroid) })))
                }
            }
            "stands" -> if (ready) { late?.cancel(); if (m.opt("stands") == true) { state = State.Stands; page?.paused(rest.hidden) } else end(State.Failed) }
            "held" -> if (state == State.Stands && holds) (m.opt("picture") as? String)?.takeIf { it.length <= SMALL_MOST && it.startsWith("data:image/") }?.let { held = it }
            "small" -> if (state == State.Stands && rows > 0 && !rest.still && !rest.calm) (m.opt("picture") as? String)?.takeIf { it.length <= SMALL_MOST && it.startsWith("data:image/") }?.let {
                small = it
                if (copied.size < 30) {
                    copied += m.optDouble("took", 0.0) to it.length
                    if (copied.size == 30) costs?.invoke(copied.sumOf { c -> c.first } / 30, copied.sumOf { c -> c.second } / 30)
                }
            }
        }
    }

    companion object {
        /** Past so much on mobile data the person is asked first; under it she comes by herself. */
        const val ASKS_FROM = 3L * 1024 * 1024
        /** Under so much memory her textures and the page don't fit beside the app: the picture stands. (Her textures are held to 64 MB, see the page.) */
        const val LEAST_MEMORY = 3_000_000_000L
        /** The most of a copy for the panel. */
        const val SMALL_MOST = 64 * 1024
    }
}
