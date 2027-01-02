package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.H264SurfaceDecoder
import com.waifucave.moss.phone.ui.ScreenFrameCounts
import com.waifucave.moss.phone.ui.ScreenSoundChange
import com.waifucave.moss.phone.ui.ScreenSounding
import com.waifucave.moss.phone.ui.decodeCursorPng
import com.waifucave.moss.phone.ui.decodeTabJpeg
import com.waifucave.moss.phone.ui.phoneText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal enum class ScreenFanAct { search, windows, copy, keyboard, paste, undo, screenshot }

/** The displays of the person's computer this phone may watch and drive (`screen.displays`). */
class ScreenDisplaysModel(private val client: EngineClient, /** Another environment than the one this phone is connected to, by its name. */ internal val on: String? = null, /** Whom the screen is taken over from, a bot or a coding session; null: it is a computer's own. */ private val from: ScreenWorker? = null) {
    sealed class State {
        data object Loading : State()
        data class Loaded(val displays: List<ComputerDisplay>) : State()
        /** No display to watch: the words to show. */
        data class Empty(val words: String) : State()
        data class Failed(val words: String) : State()
    }

    var state by mutableStateOf<State>(State.Loading)
        private set

    /** What can't be done from elsewhere while no one is there, once the displays are known. */
    var away by mutableStateOf<List<String>>(emptyList())
        private set

    suspend fun load() {
        state = State.Loading
        try {
            val list = client.computerDisplays(on)
            away = list.away
            state = if (list.displays.isEmpty()) {
                State.Empty(list.reason?.let { phoneText("Your environment can't share its screen: {0}", it) } ?: noDisplayWords)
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

    /** Why there is no display to watch; null while it isn't known, and when there is one. */
    val words: String? get() = when (val s = state) { is State.Empty -> s.words; is State.Failed -> s.words; else -> null }

    /** The displays once they are known, the main one first. */
    val displays: List<ComputerDisplay> get() = (state as? State.Loaded)?.displays.orEmpty()

    /** The live view of one display. */
    fun watchModel(display: ComputerDisplay): ScreenWatchModel = ScreenWatchModel(display, client, on = on, from = from)

    /** It goes on with its screen. */
    suspend fun giveBack() { from?.let { try { client.giveBackScreen(it, on) } catch (e: CancellationException) { throw e } catch (e: Exception) {} } }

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
    /** Whom the screen is taken over from: it stops before the first picture shows. */
    private val from: ScreenWorker? = null,
) {
    sealed class State {
        data object Starting : State()
        data object Live : State()
        /** The watch ended: the words to show. */
        data class Ended(val words: String) : State()
        /** It didn't start (or can't be shown here): the words to show. */
        data class Failed(val words: String) : State()
    }

    /** A cursor shape's picture and hotspot; [scale] of the picture's pixels are a display point. */
    class CursorShape(val image: ImageBitmap?, val hotspot: Pt, val width: Int, val height: Int, val scale: Double = 1.0) {
        val size: Dim get() = Dim(width / scale, height / scale)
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
    var directTouch by mutableStateOf(true)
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
    /** What the computer offers and what is on its screen; `null` until it says so (an older one never does). */
    var session by mutableStateOf<ScreenSession?>(null)
        private set
    /** The person hears the computer. Off at every opening. */
    var hears by mutableStateOf(false)
        private set
    /** A line about what the person just did, over the picture for a moment. */
    var said by mutableStateOf<String?>(null)
        private set
    /** How the watch runs, taken once a second. */
    var numbers by mutableStateOf<ScreenNumbers?>(null)
        private set

    /** What plays the sound, and where a copy goes (true: the phone shows by itself that something was copied): the view's, or a test's. */
    var makeSpeaker: (((ScreenSoundChange) -> Unit) -> ScreenSounding)? = null
    var putOnClipboard: (suspend (ScreenClip) -> Boolean)? = null
    /** The sound is wanted again as soon as it can be: the app was away, or another display of the same computer is shown. */
    var wantsSound = false
    /** Whose sound it is while it is heard: everything at every opening. It holds for this watch, and goes along to another display of the same computer. */
    var soundSource: ScreenSoundSource by mutableStateOf(ScreenSoundSource.All)
    private var speaker: ScreenSounding? = null
    /** Which turning on of the sound a word about it belongs to. */
    private var soundTurn = 0
    private var soundJob: Job? = null
    private var countJob: Job? = null
    private var saidJob: Job? = null
    private var copyJob: Job? = null
    private var takesCopies = false
    private var meter = ScreenMeter(0.0)
    private var streamWidth = 0
    private var streamHeight = 0

    /** The phone's idea of the pointer and the buttons it holds down. */
    val pointer = ScreenPointer(display.size).also { it.direct = directTouch }

    /** What this phone names beyond H.264 Baseline. One that failed here isn't named again, however often this screen is opened anew. */
    private var codecs: List<String>? = null

    private var job: Job? = null
    private var cursorJob: Job? = null
    private var watch: ScreenWatching? = null
    private var pendingKey: Job? = null
    private var nextKeyAt = Double.NEGATIVE_INFINITY
    private var surfaceVersion = 0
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
        // Its last figures go to the logs with it.
        numbers?.let { if (session != null && state == State.Live) watch?.report(it) }
        endBeside()
        saidJob?.cancel(); saidJob = null
        said = null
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
        surfaceVersion++
        video.reset()
        watch?.let { requestKey(it) }
    }

    /** ScreenHost.keyRequest accepts one request per half second. A loss just after the surface asked
     *  is a new need: keep it until the host can take it, even if the screen stops changing.
     *  A keyframe that arrives in the meantime already satisfies it. */
    private fun requestKey(w: ScreenWatching) {
        if (watch !== w || pendingKey != null) return
        fun send() {
            nextKeyAt = clock() + KEY_INTERVAL
            w.requestKeyframe()
        }
        val remaining = nextKeyAt - clock()
        if (remaining <= 0) { send(); return }
        pendingKey = scope.launch {
            delay(kotlin.math.ceil(remaining * 1000).toLong())
            pendingKey = null
            if (watch === w) send()
        }
    }

    private fun cancelKey() {
        pendingKey?.cancel()
        pendingKey = null
    }

    /** The app left the front: the sound goes with it, and [back] brings it again. */
    fun rest() {
        if (!hears) return
        turnSound(false)
        wantsSound = true
    }

    /** The app is in front again. */
    fun back() { if (wantsSound && canHear) turnSound(true) }

    /** The input can reach the computer. */
    val canControl: Boolean get() = state == State.Live && controllable

    fun useDirectTouch(on: Boolean) {
        directTouch = on
        pointer.direct = on
    }

    // The sound

    /** There is something to hear: the computer can send what it plays. */
    val canHear: Boolean get() = state == State.Live && session?.sound == true && makeSpeaker != null

    /** Hears the computer, or no longer. The phone's own sound is touched only here, on the person's press. */
    fun turnSound(on: Boolean) {
        wantsSound = false
        if (on == hears) return
        if (!on) {
            watch?.setSound(false)
            quiet()
            return
        }
        val w = watch ?: return
        val make = makeSpeaker ?: return
        if (!canHear) return
        // The computer doesn't offer that (yet): then nothing is heard, and not everything in its place.
        if (soundSource != ScreenSoundSource.All && !canChooseSound) { wantsSound = true; return }
        soundTurn += 1
        val turn = soundTurn
        speaker = make { change -> scope.launch { soundChanged(change, turn) } }
        hears = true
        ask(w)
    }

    /** The computer can send one app's sound alone. */
    val canChooseSound: Boolean get() = canHear && session?.soundFrom != null

    /** The app that was chosen isn't open there: it is silent until it is opened again. */
    val soundGone: Boolean get() = hears && soundSource is ScreenSoundSource.App && session?.soundFrom?.gone == true

    /** The apps to choose from: those that play something there now, and the chosen one, whatever it does. */
    val soundApps: List<SoundingApp> get() {
        val playing = session?.soundFrom?.apps.orEmpty()
        val chosen = (soundSource as? ScreenSoundSource.App)?.app ?: return playing
        return if (playing.any { it.id == chosen.id }) playing else playing + chosen
    }

    /** Hears that from now on; `null`: nothing. */
    fun chooseSound(source: ScreenSoundSource?) {
        if (source == null) return turnSound(false)
        if (!canChooseSound) return
        if (source != soundSource) { soundSource = source; session = session?.let { s -> s.copy(soundFrom = s.soundFrom?.copy(gone = false)) } } else if (hears) return
        if (hears) watch?.let { ask(it) } else turnSound(true)
    }

    private fun ask(w: ScreenWatching) = when (val s = soundSource) {
        ScreenSoundSource.All -> w.setSound(true)
        ScreenSoundSource.Front -> w.hear(null)
        is ScreenSoundSource.App -> w.hear(s.app.id)
    }

    /** What the sound switch says: whose sound it is, or none. */
    val soundWords: String get() = if (!hears) phoneText("Off") else when (val s = soundSource) {
        ScreenSoundSource.All -> phoneText("On")
        ScreenSoundSource.Front -> phoneText("App in front")
        is ScreenSoundSource.App -> if (soundGone) phoneText("{0} isn't open", s.app.name) else s.app.name
    }

    private fun soundChanged(change: ScreenSoundChange, turn: Int) {
        if (!hears || turn != soundTurn) return
        when (change) {
            // Nothing is sent for nobody while a call has the phone.
            ScreenSoundChange.held -> watch?.setSound(false)
            ScreenSoundChange.back -> watch?.let { ask(it) }
            ScreenSoundChange.gone -> turnSound(false)
            ScreenSoundChange.refused -> { turnSound(false); say(noSoundWords) }
        }
    }

    /** The phone's sound is given back. */
    private fun quiet() {
        speaker?.close(); speaker = null
        hears = false
    }

    // Copy and paste

    /** The computer takes a paste and sends what is copied there, and the person is working on it. */
    val canShareClipboard: Boolean get() = canControl && session?.clip == true

    /**
     * Copies what is marked there: the computer's own copy keys, and what it then sends goes on the clipboard here. A Windows or Linux computer gets Ctrl+Insert,
     * which copies as Ctrl+C does and never stops a program in a terminal.
     */
    fun copy() {
        if (!canShareClipboard) return
        pressPlain(if (display.isPc) ScreenKeys.INSERT else ScreenKeys.C)
        copyJob?.cancel()
        copyJob = scope.launch {
            delay(COPY_WAIT_MS)
            copyJob = null
            say(nothingCopiedWords)
        }
    }

    /** Pastes something there: on its clipboard first, then its paste keys. `null`: there was nothing the phone could read. */
    fun paste(clip: ScreenClip?) {
        if (!canShareClipboard) return
        val w = watch ?: return
        if (clip == null) return say(nothingToPasteWords)
        try { w.paste(clip) } catch (e: Exception) { return say((e as? ScreenRefused)?.words?.ifEmpty { null } ?: notReachedWords) }
        pressPlain(ScreenKeys.V)
    }

    internal val fanActions: List<ScreenFanAct> get() {
        if (!canControl || session?.otherUser == true) return emptyList()
        if (session?.locked == true) return listOf(ScreenFanAct.keyboard)
        return ScreenFanAct.entries.filter { action ->
            when (action) {
                ScreenFanAct.copy, ScreenFanAct.paste -> canShareClipboard
                ScreenFanAct.screenshot -> framesShown > 0 && (if (showsVideo) video is H264SurfaceDecoder else picture?.image != null)
                ScreenFanAct.search, ScreenFanAct.windows, ScreenFanAct.undo -> display.os in listOf(null, "macos", "windows", "linux")
                ScreenFanAct.keyboard -> true
            }
        }
    }

    /** The OS is known, the desktop isn't. GNOME's Super opens Activities for both windows and typing to search. */
    internal fun shortcut(action: ScreenFanAct) {
        if (action !in fanActions) return
        when (action) {
            ScreenFanAct.search, ScreenFanAct.windows -> {
                val search = action == ScreenFanAct.search
                when (display.os) {
                    "linux" -> pressPlain(55, emptyList())
                    "windows" -> pressPlain(if (search) 1 else ScreenKeys.TAB, listOf(ScreenModifier.command))
                    else -> if (search) pressPlain(ScreenKeys.SPACE) else pressPlain(ScreenKeys.UP, listOf(ScreenModifier.control))
                }
            }
            ScreenFanAct.undo -> pressPlain(6) // Z
            else -> Unit
        }
    }

    /** A key with the computer's own shortcut modifier, whatever is held for the next one. */
    private fun pressPlain(code: Int, flags: List<ScreenModifier> = listOf(if (display.isPc) ScreenModifier.control else ScreenModifier.command)) {
        send(listOf(ScreenInput.KeyDown(code, flags), ScreenInput.KeyUp(code, flags)))
    }

    private fun say(words: String, forMs: Long = SAID_MS) {
        said = words
        saidJob?.cancel()
        saidJob = scope.launch { delay(forMs); said = null }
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
            return
        }
        // What an answer in the picture can be measured by; only for a computer that knows the mark.
        if (session != null && inputs.any { it.asksForAPicture }) meter.pressed(clock())?.let { w.mark(it) }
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
                val shape = CursorShape(pic.image, e.hotspot, pic.width, pic.height, if (e.scale > 0) e.scale else 1.0)
                shapes[e.id] = shape
                if (cursorShapeId == e.id) cursorShape = shape
            }
            is ScreenCursorEvent.Notice -> if (e.brief) {
                // About the copy he just asked for: it is the answer.
                copyJob?.cancel(); copyJob = null
                if (e.text.isNotEmpty()) say(e.text)
            } else computerNotice = e.text.ifEmpty { null }
            is ScreenCursorEvent.Session -> {
                session = e.session
                e.session.path?.let { relayed = it == ScreenPath.relay }
                if (e.session.clip && !takesCopies && putOnClipboard != null) { takesCopies = true; watch?.takeCopies() }
                if (hears && (!e.session.sound || (soundSource != ScreenSoundSource.All && e.session.soundFrom == null))) { turnSound(false); wantsSound = true }
                back()
            }
            is ScreenCursorEvent.Mark -> meter.answered(e.id, e.at)
            is ScreenCursorEvent.Copied -> {
                copyJob?.cancel(); copyJob = null
                val shown = try { putOnClipboard?.invoke(e.clip) ?: return } catch (x: CancellationException) { throw x } catch (x: Exception) { return say(notKeptWords) }
                if (!shown) say(copiedWords, COPIED_MS)
            }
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
        val counts = ScreenFrameCounts.observing
        (video as? H264SurfaceDecoder)?.counts = counts
        val named = codecs ?: video.names().also { codecs = it }
        if (g != generation) return
        val w = try { if (pictures) client.watchScreenPictures(display.id, on) else client.watchScreen(display.id, on, named) } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (g == generation) {
                state = State.Failed(failureWords(e))
                job = null
            }
            return
        }
        if (g != generation) { w.stop(); return }
        if (from != null) {
            try { w.takeFrom(from) } catch (e: CancellationException) { w.stop(); throw e } catch (e: Exception) {
                w.stop()
                if (g == generation) { state = State.Failed(failureWords(e)); job = null }
                return
            }
            if (g != generation) { w.stop(); return }
        }
        cancelKey()
        nextKeyAt = Double.NEGATIVE_INFINITY
        watch = w
        relayed = w.relayed
        controllable = w.canControl
        if (!controllable) controlNote = watchOnlyWords
        // (The same screen once more, as pictures, comes through here a second time.)
        soundJob?.cancel(); countJob?.cancel()
        session = null; takesCopies = false
        meter = ScreenMeter(clock())
        soundJob = scope.launch {
            while (true) {
                val packet = w.nextSound() ?: break
                if (g != generation) return@launch
                speaker?.packet(packet)
            }
        }
        countJob = scope.launch {
            while (true) {
                delay(1_000)
                if (g != generation) return@launch
                count()
            }
        }
        cursorJob = scope.launch {
            while (true) {
                val e = w.nextCursorEvent() ?: break
                if (g != generation) return@launch
                applyCursor(e)
            }
        }
        var codec: TabVideoCodec? = null
        var better: String? = null
        // The computer was asked for another video: what still comes of this one is answered, and nothing more.
        var another = false
        while (true) {
            val piece = w.nextPiece() ?: break
            if (g != generation) return
            when (piece) {
                is TabPiece.Config -> {
                    codec = piece.codec
                    better = HIGH.takeIf { piece.codec == TabVideoCodec.h264 && piece.codecString.startsWith("avc1.64", ignoreCase = true) }
                    another = false
                    relayed = w.relayed
                    streamWidth = piece.width; streamHeight = piece.height
                    meter.newStream()
                    if (piece.codec == TabVideoCodec.vp8) {
                        failed(w, noVideoWords)
                        return
                    }
                    // The computer may switch from video to stills while watching (a link fell back to a relay): a new config.
                    showsVideo = piece.codec == TabVideoCodec.h264
                    if (showsVideo) video.configure(piece.width, piece.height)
                }
                is TabPiece.Frame -> {
                    counts?.received?.incrementAndGet()
                    if (piece.key) counts?.keys?.incrementAndGet()
                    val unsupported = !another && show(codec, piece, w, counts)
                    // Shown or dropped, it is answered: the computer sends no more than a few frames ahead of these.
                    w.ack(piece.timestamp)
                    if (!another && better != null && video.gaveNothing) {
                        another = true
                        codecs = codecs.orEmpty() - better
                        try { w.nameCodecs(codecs.orEmpty()) } catch (e: CancellationException) { throw e } catch (e: Exception) {
                            if (g == generation) { state = State.Failed(failureWords(e)); w.stop(); finish() }
                            return
                        }
                        if (g != generation) return
                    }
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

    /** What runs beside the pictures ends with them: the sound, the figures, a copy still waited for. */
    private fun endBeside() {
        cancelKey()
        soundJob?.cancel(); soundJob = null
        countJob?.cancel(); countJob = null
        copyJob?.cancel(); copyJob = null
        session = null; numbers = null; takesCopies = false; wantsSound = false; soundSource = ScreenSoundSource.All
        quiet()
    }

    /** The figures of the last second (the watch's own clock calls it; a test may). */
    fun count() {
        if (state != State.Live) return
        val (n, report) = meter.count(clock(), streamWidth, streamHeight, session, relayed)
        numbers = n
        if (report && session != null) watch?.report(n)
    }

    private fun finish() {
        computerNotice = null
        endBeside()
        watch = null
        job = null
        controllable = false
        cursorJob?.cancel(); cursorJob = null
        // The computer lets go of what was held when the watch ends; the phone forgets it too.
        pointer.releaseAll()
        keysHeld.clear()
    }

    /** Shows one frame; true when the phone has no decoder for the stream. */
    private suspend fun show(codec: TabVideoCodec?, f: TabPiece.Frame, w: ScreenWatching, counts: ScreenFrameCounts?): Boolean {
        val began = clock()
        val surface = surfaceVersion
        // Count from the returning keyframe when possible. A faster trip for the following request
        // must not put it inside the host's half second.
        if (f.key && began < nextKeyAt && codec == TabVideoCodec.h264) nextKeyAt = began + KEY_INTERVAL
        when (codec) {
            TabVideoCodec.h264 -> when (video.decode(f.data, f.key, f.timestamp)) {
                DecodeResult.shown -> {
                    counts?.queued?.incrementAndGet()
                    if (f.key && surface == surfaceVersion && watch === w) cancelKey()
                    shown(f.timestamp, began)
                }
                // A frame the decoder lost: the computer is asked for another (a delta frame that merely waits for the first
                // keyframe is not a loss).
                DecodeResult.lost -> { counts?.lost?.incrementAndGet(); requestKey(w) }
                DecodeResult.waiting -> { counts?.waiting?.incrementAndGet() }
                DecodeResult.unsupported -> return true
            }
            TabVideoCodec.jpeg -> {
                val image = decodeJpeg(f.data)
                if (image != null) {
                    picture = image
                    shown(f.timestamp, began)
                }
            }
            TabVideoCodec.vp8, null -> {}
        }
        return false
    }

    private fun shown(timestamp: Long, began: Double) {
        val now = clock()
        meter.drew(timestamp, now - began, now)
        framesShown += 1
        if (state != State.Live) { state = State.Live; back() }
    }

    companion object {
        private const val HIGH = "h264-high"
        /** The most UTF-16 units of one text input (the protocol takes 1024). */
        const val TEXT_LINE_MAX = 1024
        private const val SHAPES_MAX = 64
        private const val KEY_INTERVAL = 0.5 // seconds, packages/core/src/screen/host.ts keyRequestMinMs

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
        /** Under the picture while touches and keys go to the computer, as beside the desktop's. */
        const val inControlWords = "You're in control"
        const val copiedWords = "Copied"
        const val nothingCopiedWords = "Nothing came from there. Is something marked?"
        const val notKeptWords = "What you copied there couldn't be put on this phone's clipboard."
        const val nothingToPasteWords = "Only text and pictures can be pasted there."
        const val noSoundWords = "This phone can't play it right now. A call may have its sound."
        /** How long a copy may take to arrive before it is said that none did, and how long a line stays. */
        const val COPY_WAIT_MS = 5_000L
        private const val SAID_MS = 6_000L
        private const val COPIED_MS = 2_000L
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
