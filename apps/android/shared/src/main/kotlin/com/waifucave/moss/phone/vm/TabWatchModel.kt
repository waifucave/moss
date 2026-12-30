package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.H264SurfaceDecoder
import com.waifucave.moss.phone.ui.decodeTabJpeg
import com.waifucave.moss.phone.ui.phoneText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * One tab a bot or a coding session works in, on the person's computer. Watched, it is its newest picture and each new one, about one a second at most, as a
 * bot's screen is ([BotScreenModel]): nothing is streamed. Taken over, it is the computer's stream (video it hands to the decoder, or whole pictures), each
 * frame acknowledged, shown or dropped, in order, or the computer stops sending ahead; and the person's touches and typing go to the tab while the bot waits.
 * Given back (or the screen left, which gives it back), it is pictures again.
 *
 * `scope` runs the watch; the model owns the default one, so a screen that is left can still give the tab back.
 */
class TabWatchModel(
    val tab: ViewableTab,
    private val client: EngineClient,
    val video: TabVideoDecoder = H264SurfaceDecoder(),
    private val decodeJpeg: suspend (ByteArray) -> TabPicture? = { decodeTabJpeg(it) },
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main),
    /** Another environment than the one this phone is connected to, by its name. */
    private val on: String? = null,
    /** Puts what the person pointed at into their message; none where there is no message box. False: the box has no room for it. */
    private val into: (suspend (PointedPart) -> Boolean)? = null,
    private val cut: suspend (PageReading, PageArea) -> BoxPicture = { page, at -> com.waifucave.moss.phone.ui.cutOut(page, at) },
) {
    sealed class State {
        data object Starting : State()
        /** The tab in pictures. */
        data object Pictures : State()
        /** The tab live: the person has it, or its environment is an older one, which gives no single pictures. */
        data object Live : State()
        /** The watch ended: the words to show. */
        data class Ended(val words: String) : State()
        /** It didn't start: the words to show. */
        data class Failed(val words: String) : State()
    }

    var state by mutableStateOf<State>(State.Starting)
        private set
    /** The newest picture of the tab, or of a stream of pictures (JPEG). It stays over the video until that has its first. */
    var picture by mutableStateOf<TabPicture?>(null)
        private set
    /** The stream is video: the screen's surface shows it. */
    var showsVideo by mutableStateOf(false)
        private set
    var videoSeen by mutableStateOf(false)
        private set
    /** The page the tab is on has no picture yet. */
    var loading by mutableStateOf(false)
        private set
    /** The shown picture's size in the computer's viewport pixels, once known. */
    var size by mutableStateOf<Size?>(if (tab.width > 0 && tab.height > 0) Size(tab.width.toFloat(), tab.height.toFloat()) else null)
        private set
    /** The link goes through a slow relay: the computer sends pictures at a low rate, no video. */
    var relayed by mutableStateOf(false)
        private set
    /** This phone can't decode the video: whole pictures were asked for instead ([picturesWords] is shown). */
    var pictures by mutableStateOf(false)
        private set
    /** The person holds the tab: the bot waits, and touches and typing go to the tab. */
    var held by mutableStateOf(false)
        private set
    /** A plain line about taking over that didn't work (shown under the picture). */
    var controlNote by mutableStateOf<String?>(null)
        private set
    /**
     * The computer's sentence when the page isn't taking the person's input: shown briefly, gone at the next input or after a few
     * seconds. The tab stays held; the person can try again or give it back.
     */
    var inputNote by mutableStateOf<String?>(null)
        private set
    /** There is something of the tab to see. */
    val seen: Boolean get() = picture != null || videoSeen
    /** Frames of the stream shown so far. */
    var framesShown by mutableIntStateOf(0)
        private set

    private var job: Job? = null
    private var inputNoteJob: Job? = null
    /** The stream, while there is one. */
    private var watch by mutableStateOf<TabWatching?>(null)
    /** The number of the picture shown last. */
    private var number: Long? = null
    /** The tab is being taken over or given back. */
    private var changing by mutableStateOf(false)
    /** Its environment gives no single pictures: the tab is streamed for as long as it is watched. */
    private var older = false
    private var answered = false
    /** The app is not in front: nobody looks, so no picture is asked for. */
    private var resting = false
    /** The video can't be decoded here, seen while the tab was being taken: once more, as pictures. */
    private var again = false
    /** The tab's own size, which the person's touches are in: the stream's config. */
    private var page: Size? = null
    /** Which start a run belongs to: a run of an earlier start (stopped, then started again) changes nothing. */
    private var generation = 0

    /** Starts watching (once). Safe to call again after [stop]. */
    fun start() {
        if (job != null) return
        state = State.Starting
        generation += 1
        val g = generation
        job = scope.launch { look(g) }
    }

    /** Stops watching: a tab held from here is given back first, the computer is told, the stream ends. */
    fun stop() {
        generation += 1
        job?.cancel()
        job = null
        changing = false
        clearInputNote()
        val w = watch
        watch = null
        val wasHeld = held
        held = false
        stopPointing()
        if (w == null) return
        if (wasHeld) {
            // Leaving the screen gives the tab back: what was typed is written first, then the bot goes on.
            scope.launch {
                try { w.giveBack() } catch (e: CancellationException) { throw e } catch (e: Exception) {}
                w.stop()
            }
        } else {
            w.stop()
        }
    }

    /** The app came to the front, or left it. */
    fun inFront(on: Boolean) { resting = !on }

    // Pictures

    /** The newest picture, and each new one, for as long as the page is looked at and the tab isn't streamed. */
    private suspend fun look(g: Int) {
        while (g == generation) {
            var wait = PACE_MS
            if (watch == null && !changing && !resting) {
                try {
                    val new = client.tabPicture(tab.id, number, on)
                    if (g != generation) return
                    answered = true
                    val image = new?.let { decodeJpeg(it.jpeg) }
                    if (g != generation) return
                    if (watch == null && !changing) {
                        if (new != null && image != null) {
                            number = new.number
                            picture = image; loading = false
                            image.image?.let { size = Size(it.width.toFloat(), it.height.toFloat()) }
                            showsVideo = false; videoSeen = false
                        }
                        state = State.Pictures
                    }
                } catch (e: CancellationException) { throw e } catch (e: TabPageLoading) {
                    if (g != generation) return
                    answered = true
                    if (watch == null && !changing) {
                        // The page before isn't shown as the one it is on.
                        number = null; picture = null; showsVideo = false; videoSeen = false; loading = true
                        state = State.Pictures
                    }
                } catch (e: TabGone) {
                    if (g != generation) return
                    state = State.Ended(words(TabEndReason.closed)); finish()
                    return
                } catch (e: Exception) {
                    if (g != generation) return
                    if (e is TabPicturesNotOffered && !answered) { older = true; watchOlder(g); return }
                    // Out of reach: it is asked again, and goes on by itself.
                    if (watch == null && !changing) state = if (seen) State.Ended(words(TabEndReason.linkLost)) else State.Failed(notNow)
                    wait = PACE_MS * 4
                }
            }
            delay(wait)
        }
    }

    private suspend fun stream(): TabWatching = if (pictures) client.watchTabPictures(tab.id, on) else client.watchTab(tab.id, on)

    /** An older environment's tab, as before there were pictures: its stream, at once. */
    private suspend fun watchOlder(g: Int) {
        val w = try { stream() } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (g == generation) { state = State.Failed(notNow); job = null }
            return
        }
        if (g != generation) { w.stop(); return }
        run(w, g)
    }

    // Taking over

    /** The tab can be taken over: it is being shown, and not already held. */
    val canTakeOver: Boolean get() = !held && !changing && (state == State.Pictures || state == State.Live && watch != null)

    /** Taking over: the tab's stream starts, and the bot pauses until the person gives the tab back. */
    suspend fun takeOver() {
        if (!canTakeOver) return
        controlNote = null
        val g = generation
        changing = true
        try { take(g) } finally { if (g == generation) changing = false }
    }

    private suspend fun take(g: Int) {
        while (true) {
            again = false
            var w = watch
            try {
                if (w == null) {
                    w = stream()
                    if (g != generation) { w.stop(); return }
                    watch = w
                    val opened = w
                    scope.launch { run(opened, g) }
                }
                w.take()
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                if (g != generation) return
                if (again) { w?.stop(); continue }
                if (controlNote == null) controlNote = "This tab can't be taken over right now."
                // Nobody has it: nothing is streamed.
                if (!older) endStream()
                return
            }
            // The watch ended or the screen was left while the computer was answering: the tab is not ours to hold any more, so it
            // is given back at once (nothing else would).
            if (g != generation || watch !== w) {
                try { w.giveBack() } catch (e: CancellationException) { throw e } catch (e: Exception) {}
                w.stop()
                if (g == generation && again) continue
                return
            }
            held = true
            state = State.Live
            return
        }
    }

    /** Giving back: the bot goes on, the stream ends, and the tab is seen in pictures. */
    suspend fun giveBack() {
        val w = watch ?: return
        if (!held) return
        val g = generation
        held = false
        changing = true
        try { w.giveBack() } catch (e: CancellationException) { throw e } catch (e: Exception) {
            controlNote = "Your environment didn't hear that the tab was given back."
        } finally { if (g == generation) changing = false }
        if (g == generation && watch === w && !older) endStream()
    }

    /** What the stream showed last stays until the next picture is here. */
    private fun endStream() {
        val w = watch
        watch = null
        held = false
        number = null
        clearInputNote()
        w?.stop()
        if (state == State.Live) state = State.Pictures
    }

    /** The same two, for a button: they run in the model's own scope, so leaving the screen cannot cut a take or a give-back short. */
    fun takeOverNow() { scope.launch { takeOver() } }
    fun giveBackNow() { scope.launch { giveBack() } }

    // Pointing at a part of the page, and the page's size

    /** What this phone's environment offers; the screen follows it. */
    val offers get() = client.code.controls
    val canPoint: Boolean get() = into != null && (state == State.Pictures || state == State.Live) && "browserPoint" in client.code.controls.value.features
    /** The picture of the page the person points in, while they do. */
    var pointing by mutableStateOf<PageReading?>(null)
        private set
    var chosen by mutableStateOf<PageChoice?>(null)
        private set
    var pointBusy by mutableStateOf(false)
        private set
    var pointNote by mutableStateOf<String?>(null)
        private set

    fun startPointing() {
        if (!canPoint || pointBusy) return
        pointBusy = true; pointNote = null; chosen = null
        val g = generation
        scope.launch {
            try { client.code.pointAt(tab.id, on).let { if (g == generation) pointing = it } }
            catch (e: CancellationException) { throw e } catch (_: Exception) { pointNote = "The page couldn't be read. Try again." }
            finally { pointBusy = false }
        }
    }
    fun choose(what: PageChoice) { if (!pointBusy) { chosen = what; pointNote = null } }
    fun stopPointing() { pointing = null; chosen = null; pointNote = null }

    /** The chosen part goes into the message, as a picture and the page's words about it. [then]: it is there. */
    fun addPointed(then: () -> Unit) {
        val page = pointing ?: return
        val what = chosen ?: return
        val put = into ?: return
        if (pointBusy) return
        pointBusy = true; pointNote = null
        scope.launch {
            try {
                val part = (what as? PageChoice.Part)?.let { page.parts[it.index] }
                val at = when (what) { is PageChoice.Part -> page.parts[what.index].at; is PageChoice.Marked -> what.at }
                val said = client.code.pointed(tab.id, what, on)
                val picture = cut(page, if (part != null) PagePoints.around(at, page) else at)
                val chose = PointedPart(PagePoints.nameOf(part), picture.full, picture.small, phoneText("What the page says.txt"), PagePoints.wordsFile(page, part, at, said))
                val there = try { put(chose) } catch (e: CancellationException) { throw e } catch (_: Exception) {
                    pointNote = "This part couldn't be added to your message. Try again."
                    return@launch
                }
                if (there) { stopPointing(); pointNote = "Added to your message."; then() } else pointNote = "Your message has no room for this. Send it first."
            } catch (e: CancellationException) { throw e } catch (_: PageChanged) { stopPointing(); pointNote = "The page has changed. Point at it again." }
            // (What they pointed at isn't there any more: the page is read anew when they point again.)
            catch (_: Exception) { pointNote = "This part couldn't be read. Choose it again." }
            finally { pointBusy = false }
        }
    }

    /** (The page is shown at that size for as long as it is streamed here.) */
    val canResize: Boolean get() = watch != null && state == State.Live && "browserDevice" in client.code.controls.value.features
    /** What the page is shown as; null: as its environment has it. */
    var device by mutableStateOf<PageDevice?>(null)
        private set
    var deviceNote by mutableStateOf<String?>(null)
        private set
    fun show(wanted: PageDevice?) {
        val w = watch ?: return
        if (wanted == device) return
        val had = device
        device = wanted; deviceNote = null
        // The picture the person points in is of the page as it was.
        stopPointing()
        scope.launch {
            try { client.code.showAs(tab.id, w.stream, wanted, on) }
            catch (e: CancellationException) { throw e } catch (_: Exception) { if (device == wanted) device = had; deviceNote = "Couldn't change the page's size." }
        }
    }

    private fun showInputNote(text: String) {
        inputNote = text
        inputNoteJob?.cancel()
        inputNoteJob = scope.launch {
            delay(INPUT_NOTE_SECONDS * 1000L)
            inputNote = null
        }
    }

    /** The person's next input is taken: the sentence goes. */
    private fun clearInputNote() {
        if (inputNote == null) return
        inputNote = null
        inputNoteJob?.cancel()
        inputNoteJob = null
    }

    /**
     * The point on the picture (in the touch surface's pixels) as the tab's own point: scaled to the stream config's width and
     * height (the tab's CSS pixels), and kept inside the tab. `null` before the tab's size is known.
     */
    fun tabPoint(p: Offset, surface: Size): Pair<Double, Double>? {
        val s = page ?: return null
        if (surface.width <= 0f || surface.height <= 0f) return null
        val x = (p.x.toDouble() / surface.width * s.width).coerceIn(0.0, s.width.toDouble())
        val y = (p.y.toDouble() / surface.height * s.height).coerceIn(0.0, s.height.toDouble())
        return x to y
    }

    private fun send(e: TabInput) {
        val w = watch ?: return
        try { w.sendInput(e) } catch (x: Exception) { controlNote = "That didn't reach the tab." }
    }

    /**
     * A touch on the picture while the tab is held: a tap is a press and a release, a drag a stream of moves between them, a
     * two-finger pan the wheel. Nothing is sent unless the tab is held.
     */
    fun handle(g: TabGesture, surface: Size) {
        if (!held || watch == null) return
        clearInputNote()
        when (g) {
            is TabGesture.Tap -> {
                val t = tabPoint(g.at, surface) ?: return
                send(TabInput.Mouse(TabInput.MouseAction.down, t.first, t.second, 1))
                send(TabInput.Mouse(TabInput.MouseAction.up, t.first, t.second, 1))
            }
            is TabGesture.DragBegan -> {
                val t = tabPoint(g.at, surface) ?: return
                send(TabInput.Mouse(TabInput.MouseAction.move, t.first, t.second, null))
                send(TabInput.Mouse(TabInput.MouseAction.down, t.first, t.second, 1))
            }
            is TabGesture.DragMoved -> {
                val t = tabPoint(g.at, surface) ?: return
                send(TabInput.Mouse(TabInput.MouseAction.move, t.first, t.second, null))
            }
            is TabGesture.DragEnded -> {
                val t = tabPoint(g.at, surface) ?: return
                send(TabInput.Mouse(TabInput.MouseAction.move, t.first, t.second, null))
                send(TabInput.Mouse(TabInput.MouseAction.up, t.first, t.second, 1))
            }
            is TabGesture.Scroll -> {
                val t = tabPoint(g.at, surface) ?: return
                val s = page ?: return
                // The engine's sign is the fingers' own: dragged up (negative) the page scrolls down. In the tab's own pixels.
                val k = if (surface.width > 0f) s.width.toDouble() / surface.width else 1.0
                send(TabInput.Wheel(t.first, t.second, g.dx * k, g.dy * k))
            }
        }
    }

    /** Text from the system keyboard while the tab is held. A new line is the Return key; long text goes in pieces the engine takes. */
    fun type(text: String) {
        if (!held || watch == null || text.isEmpty()) return
        clearInputNote()
        text.split("\n").forEachIndexed { i, part ->
            if (i > 0) pressReturn()
            for (piece in part.chunked(IME_PIECE)) send(TabInput.Ime(piece))
        }
    }
    fun pressReturn() = press("Enter")
    fun pressBackspace() = press("Backspace")
    private fun press(key: String) {
        if (!held || watch == null) return
        clearInputNote()
        send(TabInput.Key(TabInput.KeyAction.down, key))
        send(TabInput.Key(TabInput.KeyAction.up, key))
    }

    /** Watches again after an end or a failure. */
    fun retry() {
        stop()
        picture = null; showsVideo = false; videoSeen = false; framesShown = 0; number = null; older = false; answered = false; controlNote = null
        start()
    }

    /** The screen's surface came back (or the app did): the decoder's session may be gone, so it is dropped and a keyframe asked for. */
    fun resume() {
        video.reset()
        watch?.requestKeyframe()
    }

    /** The stream, to its end. */
    private suspend fun run(w: TabWatching, g: Int) {
        watch = w
        relayed = w.relayed
        page = null
        videoSeen = false
        // Another watch of the same page shows it as the person chose before.
        device?.let { d -> scope.launch {
            try { client.code.showAs(tab.id, w.stream, d, on) } catch (e: CancellationException) { throw e } catch (_: Exception) { if (watch === w && device == d) device = null }
        } }
        var codec: TabVideoCodec? = null
        while (true) {
            val piece = w.nextPiece() ?: break
            if (g != generation || watch !== w) return
            when (piece) {
                is TabPiece.Config -> {
                    codec = piece.codec
                    if (piece.codec == TabVideoCodec.vp8) {
                        // No decoder for it here, and none is added: only an older MOSS sends it.
                        w.stop()
                        over(updateWords(tab.computer), failed = true)
                        return
                    }
                    if (piece.width > 0 && piece.height > 0) { size = Size(piece.width.toFloat(), piece.height.toFloat()); page = size }
                    showsVideo = piece.codec == TabVideoCodec.h264
                    if (showsVideo) video.configure(piece.width, piece.height)
                }
                is TabPiece.Frame -> {
                    val unsupported = show(codec, piece, w)
                    // Shown or dropped, it is answered: the computer sends no more than a few frames ahead of these.
                    w.ack(piece.timestamp)
                    if (unsupported) {
                        if (pictures) { w.stop(); over(updateWords(tab.computer), failed = true); return }
                        // The same tab once more, as pictures.
                        showsVideo = false; pictures = true
                        when {
                            older -> { w.stop(); watch = null; watchOlder(g) }
                            // (It is being taken: that goes on with the pictures.)
                            changing -> { again = true; watch = null }
                            else -> {
                                changing = true
                                held = false; watch = null
                                try { w.giveBack() } catch (e: CancellationException) { throw e } catch (e: Exception) {}
                                w.stop()
                                try { if (g == generation) take(g) } finally { if (g == generation) changing = false }
                            }
                        }
                        return
                    }
                }
                // The computer's own sentence, whatever its code: shown while the tab is held.
                is TabPiece.InputFailed -> if (held) showInputNote(piece.message)
                is TabPiece.Ended -> {
                    over(words(piece.reason), closed = piece.reason == TabEndReason.closed)
                    return
                }
            }
        }
        if (g != generation || watch !== w) return
        over(words(TabEndReason.linkLost))
    }

    /** The stream ended by itself. The tab goes on in pictures, where it is still there. */
    private fun over(words: String, closed: Boolean = false, failed: Boolean = false) {
        if (older || closed) {
            state = if (failed) State.Failed(words) else State.Ended(words)
            finish()
        } else {
            controlNote = words
            endStream()
        }
    }

    private fun finish() {
        watch = null
        stopPointing()
        val looking = job
        job = null
        held = false
        clearInputNote()
        looking?.cancel()
    }

    /** Shows one frame; true when the phone has no decoder for the stream. */
    private suspend fun show(codec: TabVideoCodec?, f: TabPiece.Frame, w: TabWatching): Boolean {
        when (codec) {
            TabVideoCodec.h264 -> when (video.decode(f.data, f.key, f.timestamp)) {
                DecodeResult.shown -> { videoSeen = true; shown() }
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
        if (older && state != State.Live) state = State.Live
    }

    companion object {
        /** How often a new picture is asked for. */
        const val PACE_MS = 1_000L
        const val notNow = "This tab can't be watched right now."
        /** Said above the picture while the phone gets pictures because it can't decode the video. */
        const val picturesWords = "Pictures only: this phone can't play the video"
        fun updateWords(environment: String) = phoneText("Update MOSS on {0} to watch this here.", environment)
        /** How long the computer's sentence about refused input stays. */
        const val INPUT_NOTE_SECONDS = 5
        /** The most characters of one text event (the engine takes 1024). */
        private const val IME_PIECE = 1000

        /** Said while the person holds the tab. */
        const val holdingWords = "You're using this tab. The agent waits until you give it back."
        /** Said above the picture while the link is a slow relay. */
        const val relayWords = "Connected through a slow relay: video is not available"

        fun words(reason: TabEndReason): String = when (reason) {
            TabEndReason.stopped -> "The tab stopped being shared."
            TabEndReason.closed -> "The tab was closed."
            TabEndReason.failed -> "Your environment couldn't keep showing this tab."
            TabEndReason.linkLost -> "The connection to your environment was lost."
            TabEndReason.broken -> "Your environment sent something this phone couldn't show."
        }
    }
}
