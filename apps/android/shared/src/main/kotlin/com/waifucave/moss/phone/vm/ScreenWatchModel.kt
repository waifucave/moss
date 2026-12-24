package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.H264SurfaceDecoder
import com.waifucave.moss.phone.ui.decodeCursorPng
import com.waifucave.moss.phone.ui.decodeTabJpeg
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** The displays of the person's computer this phone may watch and drive (`screen.displays`). */
class ScreenDisplaysModel(private val client: EngineClient, /** Another environment than the one this phone is connected to, by its name. */ private val on: String? = null) {
    sealed class State {
        data object Loading : State()
        data class Loaded(val displays: List<ComputerDisplay>) : State()
        /** No display to watch: the words to show. */
        data class Empty(val words: String) : State()
        data class Failed(val words: String) : State()
    }

    var state by mutableStateOf<State>(State.Loading)
        private set

    suspend fun load() {
        state = State.Loading
        try {
            val list = client.computerDisplays(on)
            state = if (list.displays.isEmpty()) {
                State.Empty(list.reason?.let { "Your environment can't share its screen: $it" } ?: noDisplayWords)
            } else {
                // The main display first, then as the computer listed them.
                State.Loaded(list.displays.filter { it.main } + list.displays.filter { !it.main })
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ScreenNotOffered) {
            state = State.Failed(notOfferedWords)
        } catch (e: ScreenRefused) {
            state = State.Failed(e.words.ifEmpty { "Your environment can't be reached right now." })
        } catch (e: Exception) {
            state = State.Failed("Your environment can't be reached right now.")
        }
    }

    /** The display with this id, once the list is loaded. */
    fun display(id: Long): ComputerDisplay? = (state as? State.Loaded)?.displays?.firstOrNull { it.id == id }

    /** The displays once they are known, the main one first. */
    val displays: List<ComputerDisplay> get() = (state as? State.Loaded)?.displays.orEmpty()

    /** The live view of one display. */
    fun watchModel(display: ComputerDisplay): ScreenWatchModel = ScreenWatchModel(display, client, on = on)

    companion object {
        const val noDisplayWords = "Your environment has no screen to share right now."
        const val notOfferedWords = "Your environment doesn't share its screen with this phone yet. Update MOSS on the environment."
    }
}

/**
 * Watching and driving one display of the person's computer: the stream (video it decodes, or still pictures), each frame
 * acknowledged, shown or dropped, in order; the person's touches and keys as the computer's own input; the computer's pointer
 * drawn over the picture. Leaving the screen lets go of every button and key held, and only then stops the watch.
 *
 * `scope` runs the watch; the model owns the default one, so a screen that is left can still stop the watch.
 */
class ScreenWatchModel(
    val display: ComputerDisplay,
    private val client: EngineClient,
    val video: TabVideoDecoder = H264SurfaceDecoder(),
    private val decodeJpeg: suspend (ByteArray) -> TabPicture? = { decodeTabJpeg(it) },
    private val decodeCursor: suspend (ByteArray) -> CursorPicture? = { decodeCursorPng(it) },
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main),
    /** The clock double clicks are measured on, in seconds (tests set it). */
    private val clock: () -> Double = { System.nanoTime() / 1_000_000_000.0 },
    /** Another environment than the one this phone is connected to, by its name. */
    private val on: String? = null,
) {
    sealed class State {
        data object Starting : State()
        data object Live : State()
        /** The watch ended: the words to show. */
        data class Ended(val words: String) : State()
        /** It didn't start (or can't be shown here): the words to show. */
        data class Failed(val words: String) : State()
    }

    /** A cursor shape's picture and hotspot; the picture's pixels are display points. */
    class CursorShape(val image: ImageBitmap?, val hotspot: Pt, val width: Int, val height: Int) {
        val size: Dim get() = Dim(width.toDouble(), height.toDouble())
    }

    var state by mutableStateOf<State>(State.Starting)
        private set
    /** The newest still picture; `null` while the video view shows the stream. */
    var picture by mutableStateOf<TabPicture?>(null)
        private set
    var showsVideo by mutableStateOf(false)
        private set
    /** The link goes through a slow relay: a smaller video ([relayWords] is shown). */
    var relayed by mutableStateOf(false)
        private set
    /** This phone can't decode the video: whole pictures were asked for instead ([TabWatchModel.picturesWords] is shown). */
    var pictures by mutableStateOf(false)
        private set
    var framesShown by mutableIntStateOf(0)
        private set
    /** Touches put the pointer where the finger is, instead of moving it like a trackpad. Change it with [useDirectTouch]. */
    var directTouch by mutableStateOf(false)
        private set
    /** The computer's pointer, in display points, once it said where; and its shape's picture, once it sent it. */
    var cursor by mutableStateOf<Pt?>(null)
        private set
    var cursorShape by mutableStateOf<CursorShape?>(null)
        private set
    /** A plain line when input can't reach the computer (shown under the picture). */
    var controlNote by mutableStateOf<String?>(null)
        private set
    /** The computer's own sentence about the watch (input it can't carry out): the newest one, until the end or a retry. */
    var computerNotice by mutableStateOf<String?>(null)
        private set
    private var controllable by mutableStateOf(false)

    /** The phone's idea of the pointer and the buttons it holds down. */
    val pointer = ScreenPointer(display.size)

    private var job: Job? = null
    private var cursorJob: Job? = null
    private var watch: ScreenWatching? = null
    /** Which start a run belongs to: a run of an earlier start (stopped, then started again) changes nothing. */
    private var generation = 0
    private val shapes = mutableMapOf<String, CursorShape>()
    private var cursorShapeId: String? = null
    /** Hardware keys held down (their codes and the flags they went down with): let go when the keys are cancelled or the screen is left. */
    private val keysHeld = mutableMapOf<Int, List<ScreenModifier>>()

    /** Starts watching (once). Safe to call again after [stop]. */
    fun start() {
        if (job != null) return
        state = State.Starting
        generation += 1
        val g = generation
        job = scope.launch { run(g) }
    }

    /** Stops watching: whatever the phone holds down is let go first, then the computer is told and the stream ends. */
    fun stop() {
        generation += 1
        job?.cancel(); job = null
        cursorJob?.cancel(); cursorJob = null
        val w = watch
        watch = null
        controllable = false
        if (w == null) return
        // Sent here and now, not from a coroutine: nothing may come between the ups and the stop.
        for (input in letGoOfEverything()) try { w.sendInput(input) } catch (e: Exception) {}
        w.stop()
    }

    /** Watches again after an end or a failure. */
    fun retry() {
        stop()
        picture = null; showsVideo = false; framesShown = 0; controlNote = null; computerNotice = null
        start()
    }

    /** The screen's surface came back (or the app did): the decoder's session may be gone, so it is dropped and a keyframe asked for. */
    fun resume() {
        video.reset()
        watch?.requestKeyframe()
    }

    /** The input can reach the computer. */
    val canControl: Boolean get() = state == State.Live && controllable

    fun useDirectTouch(on: Boolean) {
        directTouch = on
        pointer.direct = on
    }

    // Input

    private fun send(inputs: List<ScreenInput>) {
        // A screen that can only be watched takes no input (the line under the picture says so).
        val w = watch ?: return
        if (inputs.isEmpty() || !w.canControl) return
        try {
            for (input in inputs) w.sendInput(input)
        } catch (e: Exception) {
            controlNote = notReachedWords
        }
    }

    /** A touch (or a mouse) on the picture, in the surface's own pixels. */
    fun handle(g: ScreenGesture, surface: Dim) {
        if (watch == null) return
        send(pointer.handle(g, surface, clock()))
    }

    /** The system took the touches away: every button held is let go. */
    fun cancelTouches() {
        send(pointer.releaseAll())
    }

    /** Text from the software keyboard: return and tab are keys, the rest is typed text. */
    fun type(text: String) {
        if (text.isEmpty()) return
        if (heldForNext.isNotEmpty() && text.length == 1) ScreenKeys.key(text[0])?.let { (code, shift) ->
            press(code, if (shift) listOf(ScreenModifier.shift) else emptyList())
            return
        }
        if (text == "\n" || text == "\r") { press(ScreenKeys.RETURN); return }
        if (text == "\t") { press(ScreenKeys.TAB); return }
        // At most 1024 UTF-16 units a line (a paste may be longer), never cut inside a pair.
        val inputs = mutableListOf<ScreenInput>()
        var start = 0
        while (start < text.length) {
            var end = minOf(start + TEXT_LINE_MAX, text.length)
            if (end < text.length && Character.isHighSurrogate(text[end - 1])) end -= 1
            inputs.add(ScreenInput.Text(text.substring(start, end)))
            start = end
        }
        send(inputs)
    }

    /** The software keyboard's delete (Backspace). */
    fun deleteBackward() = press(ScreenKeys.DELETE)

    /** One of the keys the software keyboard lacks (escape, tab, the arrows). */
    fun press(key: ScreenKeys.Soft) = press(key.code)

    /** The modifiers the person pressed over the keyboard: they are held for the next key, and then let go. */
    var heldForNext by mutableStateOf<Set<ScreenModifier>>(emptySet())
        private set

    /** A modifier over the keyboard: held for the next key, or no longer. */
    fun toggle(modifier: ScreenModifier) { heldForNext = if (modifier in heldForNext) heldForNext - modifier else heldForNext + modifier }

    /** A key pressed and let go, with the modifiers held for it: their own keys go down first and up last, as on a keyboard. */
    fun press(code: Int, flags: List<ScreenModifier> = emptyList()) {
        val all = ScreenModifier.entries.filter { it in flags || it in heldForNext }
        val keys = if (heldForNext.isEmpty()) emptyList() else ScreenKeys.modifiers(display.os).filter { it.modifier in all }
        heldForNext = emptySet()
        send(keys.map { ScreenInput.KeyDown(it.code, listOf(it.modifier)) } + ScreenInput.KeyDown(code, all) + ScreenInput.KeyUp(code, all) + keys.reversed().map { ScreenInput.KeyUp(it.code) })
    }

    /**
     * A hardware key going down or up: its Android key code and the meta state it came with. False when the key has no virtual
     * code (the system's own keys: then it isn't sent, and the system handles it) or the screen can't be driven.
     */
    fun hardwareKey(down: Boolean, androidKeyCode: Int, metaState: Int): Boolean {
        if (!canControl) return false
        val code = ScreenKeys.code(androidKeyCode, display.os) ?: return false
        val flags = ScreenKeys.flags(metaState, display.os)
        if (down) {
            keysHeld[code] = flags
            send(listOf(ScreenInput.KeyDown(code, flags)))
        } else {
            // A key that wasn't seen going down (it went down before the screen had the keys) still goes up.
            keysHeld.remove(code)
            send(listOf(ScreenInput.KeyUp(code, flags)))
        }
        return true
    }

    /** The system took the keys away (focus was lost): every key held goes up. */
    fun cancelKeys() {
        val ups = keysUp()
        send(ups)
    }

    private fun keysUp(): List<ScreenInput> {
        val held = keysHeld.entries.sortedBy { it.key }.map { ScreenInput.KeyUp(it.key, it.value) }
        keysHeld.clear()
        return held
    }

    /** Every button and key the phone holds down, let go. */
    fun letGoOfEverything(): List<ScreenInput> = pointer.releaseAll() + keysUp()

    /** The app went to the background, or the keys and touches went elsewhere: everything held is let go, and the watch goes on. */
    fun releaseHeld() { send(letGoOfEverything()) }

    // The cursor

    /** Where the cursor's picture goes on a surface of this size, when the computer said where the pointer is and sent its shape. */
    fun cursorFrame(surface: Dim, least: Double = 0.0): Place? {
        val c = cursor ?: return null
        val s = cursorShape ?: return null
        return ScreenGeometry.cursorFrame(c, s.hotspot, s.size, surface, display.size, least)
    }

    private suspend fun applyCursor(e: ScreenCursorEvent) {
        when (e) {
            is ScreenCursorEvent.Shape -> {
                val pic = decodeCursor(e.png) ?: return
                if (shapes.size >= SHAPES_MAX && e.id !in shapes) shapes.clear()
                val shape = CursorShape(pic.image, e.hotspot, pic.width, pic.height)
                shapes[e.id] = shape
                if (cursorShapeId == e.id) cursorShape = shape
            }
            is ScreenCursorEvent.Notice -> computerNotice = e.text.ifEmpty { null }
            is ScreenCursorEvent.Cursor -> {
                val p = Pt(e.x, e.y)
                if (cursor != p) cursor = p
                if (cursorShapeId != e.shapeId) {
                    cursorShapeId = e.shapeId
                    cursorShape = shapes[e.shapeId]
                }
                pointer.follow(p)
            }
        }
    }

    // The stream

    private suspend fun run(g: Int) {
        val w = try { if (pictures) client.watchScreenPictures(display.id, on) else client.watchScreen(display.id, on) } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (g == generation) {
                state = State.Failed(failureWords(e))
                job = null
            }
            return
        }
        if (g != generation) { w.stop(); return }
        watch = w
        relayed = w.relayed
        controllable = w.canControl
        if (!controllable) controlNote = watchOnlyWords
        cursorJob = scope.launch {
            while (true) {
                val e = w.nextCursorEvent() ?: break
                if (g != generation) return@launch
                applyCursor(e)
            }
        }
        var codec: TabVideoCodec? = null
        while (true) {
            val piece = w.nextPiece() ?: break
            if (g != generation) return
            when (piece) {
                is TabPiece.Config -> {
                    codec = piece.codec
                    relayed = w.relayed
                    if (piece.codec == TabVideoCodec.vp8) {
                        failed(w, noVideoWords)
                        return
                    }
                    // The computer may switch from video to stills while watching (a link fell back to a relay): a new config.
                    showsVideo = piece.codec == TabVideoCodec.h264
                    if (showsVideo) video.configure(piece.width, piece.height)
                }
                is TabPiece.Frame -> {
                    val unsupported = show(codec, piece, w)
                    // Shown or dropped, it is answered: the computer sends no more than a few frames ahead of these.
                    w.ack(piece.timestamp)
                    if (unsupported) {
                        if (pictures) { failed(w, noVideoWords); return }
                        // The same screen once more, as pictures.
                        w.stop(); watch = null
                        controllable = false; cursorJob?.cancel(); cursorJob = null
                        showsVideo = false; pictures = true
                        run(g)
                        return
                    }
                }
                is TabPiece.InputFailed -> {}
                is TabPiece.Ended -> {
                    state = State.Ended(words(piece.reason, piece.message))
                    w.stop()
                    finish()
                    return
                }
            }
        }
        if (g != generation) return
        if (state == State.Live || state == State.Starting) state = State.Ended(words(TabEndReason.linkLost, null))
        finish()
    }

    /** The watch can't be shown here: said plainly, and the stream is let go. */
    private fun failed(w: ScreenWatching, words: String) {
        state = State.Failed(words)
        w.stop()
        finish()
    }

    private fun finish() {
        computerNotice = null
        watch = null
        job = null
        controllable = false
        cursorJob?.cancel(); cursorJob = null
        // The computer lets go of what was held when the watch ends; the phone forgets it too.
        pointer.releaseAll()
        keysHeld.clear()
    }

    /** Shows one frame; true when the phone has no decoder for the stream. */
    private suspend fun show(codec: TabVideoCodec?, f: TabPiece.Frame, w: ScreenWatching): Boolean {
        when (codec) {
            TabVideoCodec.h264 -> when (video.decode(f.data, f.key, f.timestamp)) {
                DecodeResult.shown -> shown()
                // A frame the decoder lost: the computer is asked for another (a delta frame that merely waits for the first
                // keyframe is not a loss).
                DecodeResult.lost -> w.requestKeyframe()
                DecodeResult.waiting -> {}
                DecodeResult.unsupported -> return true
            }
            TabVideoCodec.jpeg -> {
                val image = decodeJpeg(f.data)
                if (image != null) {
                    picture = image
                    shown()
                }
            }
            TabVideoCodec.vp8, null -> {}
        }
        return false
    }

    private fun shown() {
        framesShown += 1
        if (state != State.Live) state = State.Live
    }

    companion object {
        /** The most UTF-16 units of one text input (the protocol takes 1024). */
        const val TEXT_LINE_MAX = 1024
        private const val SHAPES_MAX = 64

        /** Said above the picture while the link is a slow relay (`SCREEN_RELAY_NOTICE`). */
        const val relayWords = "Less detail: the connection goes through a relay"
        const val notWatchableWords = "This screen can't be watched right now."

        /** Why a watch didn't start: the computer's own sentence when it gave one, else a plain one. */
        fun failureWords(e: Exception): String = when {
            e is ScreenNotOffered -> ScreenDisplaysModel.notOfferedWords
            e is ScreenRefused && e.words.isNotEmpty() -> e.words
            else -> notWatchableWords
        }
        const val watchOnlyWords = "You can watch this screen, but not control it from here right now."
        const val notReachedWords = "That didn't reach your environment."
        const val noVideoWords = "This phone can't show the video your environment sends. Try again, or update MOSS on the environment."

        /** Why a watch ended, in plain words; the computer's own sentence follows when it gave one for a failure. */
        fun words(reason: TabEndReason, message: String?): String {
            val base = when (reason) {
                TabEndReason.stopped, TabEndReason.closed -> "Your environment stopped sharing its screen."
                TabEndReason.failed -> "Your environment couldn't keep sharing its screen."
                TabEndReason.linkLost -> "The connection to your environment was lost."
                TabEndReason.broken -> "Your environment sent something this phone couldn't show."
            }
            if (reason != TabEndReason.failed || message.isNullOrEmpty()) return base
            return "$base It said: $message"
        }
    }
}
