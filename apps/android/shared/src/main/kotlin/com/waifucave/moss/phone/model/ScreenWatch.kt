package com.waifucave.moss.phone.model

import android.view.KeyEvent
import androidx.compose.ui.graphics.ImageBitmap
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

// Watching and driving a display of the person's computer (`screen.displays`, `screen.watch`, `screen.control`; protocol
// `packages/protocol/src/screen.ts`), as the iPhone does (`ScreenWatchModels.swift`). Everything here is in the watched
// display's own POINTS from its top-left corner: the computer adds the display's origin, so the phone never needs the
// desktop's layout. The picture's own pixels never matter (a still is half size, a Retina display has two pixels a point).

/** A point, in the display's points or the touch surface's pixels (it says which where it is used). */
data class Pt(val x: Double, val y: Double) {
    companion object { val zero = Pt(0.0, 0.0) }
}

/** A size, in the same units as [Pt]. */
data class Dim(val width: Double, val height: Double)

/** A rectangle: its top-left corner and its size. */
data class Place(val left: Double, val top: Double, val width: Double, val height: Double)

/** One display of the computer (`ScreenDisplay`). */
data class ComputerDisplay(
    /** The computer's id for it (an unsigned 32-bit number), handed back unchanged to watch it. */
    val id: Long,
    /** Its top-left corner in the computer's layout, and its size, in points. */
    val x: Double = 0.0,
    val y: Double = 0.0,
    val width: Double,
    val height: Double,
    val pixelWidth: Int = 0,
    val pixelHeight: Int = 0,
    val scale: Double = 1.0,
    val main: Boolean = false,
    /** The kind of computer it is on ("macos", "windows" or "linux"); null when the computer didn't say (a Mac). */
    val os: String? = null,
) {
    /** A Windows or Linux computer: its keys are not a Mac's. */
    val isPc: Boolean get() = os == "windows" || os == "linux"

    /** The size input and the cursor are measured in. */
    val size: Dim get() = Dim(width, height)
}

/** `screen.displays`' answer: the displays, and the computer's words when the list is empty for a reason. */
data class ComputerDisplays(
    val displays: List<ComputerDisplay>,
    val reason: String? = null,
    /** What can't be done from elsewhere while no one is at that computer, one sentence each: its own words. */
    val away: List<String> = emptyList(),
)

/** The computer refused a screen call in its own plain sentence (a missing grant, for one), already cleaned by the core. */
class ScreenRefused(val words: String) : Exception(words)

/** The computer's engine doesn't offer its screen to this phone (an older engine). */
class ScreenNotOffered : Exception("the environment doesn't offer its screen to this phone")

enum class ScreenButton { left, right, middle }
enum class ScreenModifier { shift, control, option, command }

/**
 * The person's input to the display (`ScreenInput`), in the display's points. Keys are the computer's virtual key codes
 * (macOS: Carbon's `kVK_*`), with the held modifiers in `flags`.
 */
sealed class ScreenInput {
    data class Move(val x: Double, val y: Double) : ScreenInput()
    data class Down(val button: ScreenButton, val x: Double, val y: Double, val clicks: Int) : ScreenInput()
    data class Up(val button: ScreenButton, val x: Double, val y: Double, val clicks: Int) : ScreenInput()
    /** Pixels; a POSITIVE `dy` scrolls the computer's view up (fingers dragged down the glass), as its wheel does. */
    data class Wheel(val dx: Double, val dy: Double) : ScreenInput()
    data class KeyDown(val code: Int, val flags: List<ScreenModifier> = emptyList()) : ScreenInput()
    data class KeyUp(val code: Int, val flags: List<ScreenModifier> = emptyList()) : ScreenInput()
    /** Typed characters (the system keyboard's committed text), 1 to 1024 UTF-16 units. */
    data class Text(val text: String) : ScreenInput()

    /** A press after which the picture should change. */
    val asksForAPicture: Boolean get() = this is Down || this is KeyDown || this is Wheel || this is Text

    /** The input as the protocol's JSON object, one line of the control stream without its newline; keys in alphabetical order. */
    val json: String
        get() = when (this) {
            is Move -> "{\"kind\":\"move\",\"x\":${num(x)},\"y\":${num(y)}}"
            is Down -> "{\"button\":\"${button.name}\",\"clicks\":$clicks,\"kind\":\"down\",\"x\":${num(x)},\"y\":${num(y)}}"
            is Up -> "{\"button\":\"${button.name}\",\"clicks\":$clicks,\"kind\":\"up\",\"x\":${num(x)},\"y\":${num(y)}}"
            is Wheel -> "{\"dx\":${num(dx)},\"dy\":${num(dy)},\"kind\":\"wheel\"}"
            is KeyDown -> "{\"code\":$code${flagsJson(flags)},\"kind\":\"keyDown\"}"
            is KeyUp -> "{\"code\":$code${flagsJson(flags)},\"kind\":\"keyUp\"}"
            is Text -> "{\"kind\":\"text\",\"text\":${quoted(text)}}"
        }

    companion object {
        /** A number as JSON: a whole one without a fraction. */
        internal fun num(d: Double): String {
            if (d.isNaN() || d.isInfinite()) return "0"
            if (d == floor(d) && abs(d) < 1e15) return d.toLong().toString()
            return d.toString()
        }

        private fun flagsJson(flags: List<ScreenModifier>): String =
            if (flags.isEmpty()) "" else ",\"flags\":[" + flags.joinToString(",") { "\"${it.name}\"" } + "]"

        /** A string as one JSON line: quotes, backslashes and control characters (a newline too) are escaped, the rest stays. */
        internal fun quoted(s: String): String {
            val out = StringBuilder("\"")
            for (ch in s) {
                when {
                    ch == '"' -> out.append("\\\"")
                    ch == '\\' -> out.append("\\\\")
                    ch == '\n' -> out.append("\\n")
                    ch == '\r' -> out.append("\\r")
                    ch == '\t' -> out.append("\\t")
                    ch.code < 0x20 -> out.append("\\u").append(ch.code.toString(16).padStart(4, '0'))
                    else -> out.append(ch)
                }
            }
            return out.append('"').toString()
        }
    }
}

/** What the computer says beside its pictures (`ScreenControlEvent`): its pointer, and the watch itself. */
sealed class ScreenCursorEvent {
    /** Where the pointer is, in the display's points (it may lie outside the display), and its shape's id. */
    data class Cursor(val x: Double, val y: Double, val shapeId: String) : ScreenCursorEvent()
    /** A shape's picture (PNG; [scale] of its pixels are a point of the display) and its hotspot in points, once, before the first [Cursor] naming it. */
    class Shape(val id: String, val png: ByteArray, val hotspot: Pt, val scale: Double = 1.0) : ScreenCursorEvent()
    /** The computer's own sentence about the watch (input it can't carry out): shown until the next one or the end; a brief one for a moment. Empty clears it. */
    data class Notice(val text: String, val brief: Boolean = false) : ScreenCursorEvent()
    /** What it offers and what is on its screen, when that changes. */
    data class Session(val session: ScreenSession) : ScreenCursorEvent()
    /** The stream's time when [ScreenWatching.mark] arrived. */
    data class Mark(val id: Long, val at: Long) : ScreenCursorEvent()
    /** What the person copied there. */
    class Copied(val clip: ScreenClip) : ScreenCursorEvent()
}

/** A decoded cursor picture; its width and height are in the display's points. */
class CursorPicture(val image: ImageBitmap?, val width: Int, val height: Int)

/** A display being watched (`ScreenWatch` in the core). Every frame is acknowledged, shown or dropped, in order. */
interface ScreenWatching {
    /** The next thing the watch brings (a config, a frame, the end), waiting for it; `null` once it has ended or was stopped. */
    suspend fun nextPiece(): TabPiece?
    /** The link goes through a slow relay: the computer sends still pictures, no video. */
    val relayed: Boolean
    fun ack(timestamp: Long)
    /** A frame couldn't be decoded: ask the computer for a keyframe (acknowledge that frame with [ack] as usual). */
    fun requestKeyframe()
    /** The decoder failed on the video that came: the computer is asked again with these, and a new config follows. Throws when it can't be asked. */
    suspend fun nameCodecs(codecs: List<String>)
    /** The control stream is open: [sendInput] reaches the computer. */
    val canControl: Boolean
    /** Throws when the input isn't one or the control stream isn't open. Moves and wheel steps may be dropped when the link is slow; clicks, keys and text never are. */
    fun sendInput(input: ScreenInput)
    /** The next thing the computer says about its pointer or the watch; `null` once the watch has ended or was stopped. */
    suspend fun nextCursorEvent(): ScreenCursorEvent?
    // What follows is only for a computer that said it knows it ([ScreenSession]).
    /** The next Opus packet of what the computer plays, waiting while the sound is off; `null` once the watch has ended or was stopped. */
    suspend fun nextSound(): ByteArray?
    fun setSound(on: Boolean)
    /** Hears one app there, or with `null` whichever is in front, in place of what was heard. Only where it said that it can (`soundFrom`). */
    fun hear(app: String?)
    /** This phone puts what is copied there on the person's clipboard: the computer sends it from now on, after his own press. */
    fun takeCopies()
    /** Something the person pastes: on the computer's clipboard before what is sent after it. Throws [ScreenRefused] with the words that say why not. */
    fun paste(clip: ScreenClip)
    /** Asks for the stream's time, right after an input. */
    fun mark(id: Long)
    /** This phone's figures, for the computers' logs. */
    fun report(numbers: ScreenNumbers)
    /** Takes the screen over from a bot or a coding session, through this watch: it stops there until it is given back. Throws [ScreenRefused] with the words that say why not. */
    suspend fun takeFrom(worker: ScreenWorker)
    /** Stops watching: what was queued is written, then the computer is told; [nextPiece] returns `null`. */
    fun stop()
}

/**
 * What a bot does on an environment's screen now (`screen.bot`). [whole]: the whole screen, or the part of it the bot looked at; else one app's window. [doing]
 * is in its own words. [number] is the newest picture's, [picture] that JPEG where it is a new one, [pointer] the bot's own pointer in it, as parts of its width
 * and height. [taken]: one of the person's devices has the screen, and the bot waits. [work]: the same as the environments tell of it for the card (`screen.work`), where
 * it was asked so: it says which device has it.
 */
class BotScreenNow(val whole: Boolean = false, val app: String? = null, val doing: String? = null, val number: Long? = null, val picture: ByteArray? = null, val pointer: Pt? = null, val taken: Boolean = false, val work: ScreenWork? = null)

/** Whose work on a computer it is. */
sealed interface ScreenWorker {
    val id: String
    data class OfBot(override val id: String) : ScreenWorker
    data class OfSession(override val id: String) : ScreenWorker
}

/**
 * A computer in use (`screen.works`, `screen_work_changed`): what a bot or a coding session does there now. [computer]: the environment, by its name. [doing]: in the
 * words the agent gave its step. [picture]: the newest one's number, none while there is no picture. [pointer]: the agent's own in it, as parts of its width and
 * height. [tab]: the browser's, on that environment. [taken]: one of the person's devices has it, and the agent waits.
 */
data class ScreenWork(val worker: ScreenWorker, val computer: String, val on: On = On.screen, val app: String? = null, val doing: String? = null, val picture: Long? = null,
    val pointer: Pt? = null, val tab: String? = null, val taken: Taken? = null) {
    enum class On { app, screen, browser }
    /** This phone has it, or another device, by its name where that is known. */
    data class Taken(val mine: Boolean = false, val by: String? = null)
}
/** The newest picture of one, a JPEG, with its number. */
class ScreenPicture(val number: Long, val jpeg: ByteArray)
class ScreenWorkNow(val now: ScreenWork, val picture: ScreenPicture?)

// Touches

enum class GesturePhase { began, changed, ended, cancelled }

/** What the touch surface over the picture reports, in the surface's own pixels. */
sealed class ScreenGesture {
    /** A one-finger tap. */
    data class Tap(val at: Pt) : ScreenGesture()
    /** A two-finger tap. */
    data class TwoFingerTap(val at: Pt) : ScreenGesture()
    /** A one-finger drag, by the movement since the last report. */
    data class Pan(val phase: GesturePhase, val at: Pt, val delta: Pt) : ScreenGesture()
    /** A finger held still, then moved: a drag with the button held. */
    data class Press(val phase: GesturePhase, val at: Pt, val delta: Pt) : ScreenGesture()
    /** A two-finger drag, by the movement of its centre since the last report. */
    data class Scroll(val at: Pt, val dx: Double, val dy: Double) : ScreenGesture()
    /** A mouse's or trackpad's wheel, in notches (a notch is [ScreenPointer.WHEEL_NOTCH] pixels); a positive `dy` is the wheel turned down. */
    data class Wheel(val at: Pt, val dx: Double, val dy: Double) : ScreenGesture()
    /** A mouse or trackpad pointer over the picture, and its buttons. */
    data class Hover(val at: Pt) : ScreenGesture()
    data class PointerDown(val at: Pt, val button: ScreenButton) : ScreenGesture()
    data class PointerUp(val at: Pt, val button: ScreenButton) : ScreenGesture()
    /** The system took the touches away (a call, a system gesture): everything held is let go. */
    data object Cancelled : ScreenGesture()
}

/** The picture's place on the phone and the display's points, both ways. */
object ScreenGeometry {
    /** A point of the surface as a point of the display, brought to the display's edge. A surface or display with no size has no point. */
    fun displayPoint(p: Pt, surface: Dim, display: Dim): Pt? {
        if (surface.width <= 0 || surface.height <= 0 || display.width <= 0 || display.height <= 0) return null
        val x = p.x / surface.width * display.width
        val y = p.y / surface.height * display.height
        return Pt(min(max(x, 0.0), display.width), min(max(y, 0.0), display.height))
    }

    /** A point of the display as a point of the surface (not brought to its edge: a pointer on another display is outside). */
    fun surfacePoint(d: Pt, surface: Dim, display: Dim): Pt? {
        if (display.width <= 0 || display.height <= 0) return null
        return Pt(d.x / display.width * surface.width, d.y / display.height * surface.height)
    }

    /** Surface pixels to display points: how far a finger's movement goes on the display. */
    fun ratio(surface: Dim, display: Dim): Double = if (surface.width > 0 && display.width > 0) display.width / surface.width else 1.0

    /**
     * Where the cursor's picture goes on the surface: its pixels are display points, so the picture and its hotspot are scaled
     * by the surface's pixels per display point, and the hotspot lands on the pointer. Never smaller than [least] pixels a point: where a whole desktop
     * fits a phone, the pointer would be a speck.
     */
    fun cursorFrame(at: Pt, hotspot: Pt, picture: Dim, surface: Dim, display: Dim, least: Double = 0.0): Place? {
        val p = surfacePoint(at, surface, display) ?: return null
        val r = max(surface.width / display.width, least)
        return Place(p.x - hotspot.x * r, p.y - hotspot.y * r, picture.width * r, picture.height * r)
    }
}

/**
 * The phone's idea of the pointer, and what each touch becomes. Trackpad mode (the default): a drag moves the pointer by the
 * finger's movement, a tap clicks where it is, a two-finger tap right-clicks, a two-finger drag scrolls, a finger held still
 * and then moved drags with the button down. Direct touch: the pointer goes where the finger is. A mouse or trackpad pointer
 * acts where it points in both. A cancelled touch lets go of every button held.
 */
class ScreenPointer(val display: Dim) {
    /** The pointer, in display points. */
    var position: Pt = Pt(display.width / 2, display.height / 2)
        private set
    var direct = false
    private val heldButtons = LinkedHashSet<ScreenButton>()
    val held: Set<ScreenButton> get() = heldButtons.toSet()
    /** A drag is under way: the computer's cursor reports don't move the phone's pointer meanwhile (they lag behind it). */
    var dragging = false
        private set
    /** Two clicks of a button this close in time (seconds) and place (display points) are a double click (and three a triple). */
    var clickWindow = 0.4
    var clickSlop = 8.0
    private var lastButton: ScreenButton? = null
    private var lastAt = Pt.zero
    private var lastTime = 0.0
    private var lastCount = 0
    private var lastScroll: Double? = null

    /** The computer's cursor moved: the phone's pointer follows it (brought onto the display), unless a drag is under way. */
    fun follow(cursor: Pt) {
        if (dragging || heldButtons.isNotEmpty()) return
        position = clamped(cursor)
    }

    private fun clamped(p: Pt) = Pt(min(max(p.x, 0.0), display.width), min(max(p.y, 0.0), display.height))

    private fun moveBy(dx: Double, dy: Double, k: Double): ScreenInput {
        position = clamped(Pt(position.x + dx * k, position.y + dy * k))
        return ScreenInput.Move(position.x, position.y)
    }

    private fun moveTo(p: Pt, surface: Dim): ScreenInput? {
        val d = ScreenGeometry.displayPoint(p, surface, display) ?: return null
        position = d
        return ScreenInput.Move(d.x, d.y)
    }

    private fun clicks(b: ScreenButton, now: Double): Int {
        var n = 1
        if (lastButton == b && now - lastTime <= clickWindow && abs(lastAt.x - position.x) <= clickSlop && abs(lastAt.y - position.y) <= clickSlop) {
            n = min(lastCount + 1, 3)
        }
        lastButton = b; lastAt = position; lastTime = now; lastCount = n
        return n
    }

    private fun press(b: ScreenButton, now: Double): ScreenInput {
        heldButtons.add(b)
        return ScreenInput.Down(b, position.x, position.y, clicks(b, now))
    }

    private fun release(b: ScreenButton): ScreenInput? {
        if (!heldButtons.remove(b)) return null
        val n = if (lastButton == b) lastCount else 1
        return ScreenInput.Up(b, position.x, position.y, max(n, 1))
    }

    private fun click(b: ScreenButton, now: Double): List<ScreenInput> {
        val down = press(b, now)
        val up = release(b) ?: return listOf(down)
        return listOf(down, up)
    }

    /** Lets go of every button held, in a fixed order. */
    fun releaseAll(): List<ScreenInput> {
        dragging = false
        val out = mutableListOf<ScreenInput>()
        for (b in ScreenButton.entries) release(b)?.let { out.add(it) }
        return out
    }

    /** What a touch becomes, in order. `now` is a time in seconds (for double clicks). */
    fun handle(g: ScreenGesture, surface: Dim, now: Double): List<ScreenInput> {
        val k = ScreenGeometry.ratio(surface, display)
        return when (g) {
            is ScreenGesture.Tap ->
                if (direct) {
                    val m = moveTo(g.at, surface) ?: return emptyList()
                    listOf(m) + click(ScreenButton.left, now)
                } else click(ScreenButton.left, now)
            is ScreenGesture.TwoFingerTap ->
                if (direct) {
                    val m = moveTo(g.at, surface) ?: return emptyList()
                    listOf(m) + click(ScreenButton.right, now)
                } else click(ScreenButton.right, now)
            is ScreenGesture.Pan -> if (direct) directDrag(g.phase, g.at, surface, now) else trackpadMove(g.phase, g.delta, k)
            is ScreenGesture.Press -> if (direct) directDrag(g.phase, g.at, surface, now) else trackpadDrag(g.phase, g.delta, k, now)
            is ScreenGesture.Scroll -> {
                if (g.dx == 0.0 && g.dy == 0.0) return emptyList()
                // What scrolls is what lies under the pointer: with direct touch the fingers bring it there first.
                val begins = direct && (lastScroll?.let { now - it > 0.4 } ?: true)
                lastScroll = now
                listOfNotNull(if (begins) moveTo(g.at, surface) else null) + ScreenInput.Wheel(g.dx * k, g.dy * k)
            }
            // A wheel turned DOWN scrolls the computer's view down, which is a negative step in the computer's own sign.
            is ScreenGesture.Wheel ->
                if (g.dx == 0.0 && g.dy == 0.0) emptyList() else listOf(ScreenInput.Wheel(0.0 - g.dx * WHEEL_NOTCH, 0.0 - g.dy * WHEEL_NOTCH))
            is ScreenGesture.Hover -> listOfNotNull(moveTo(g.at, surface))
            is ScreenGesture.PointerDown -> {
                val m = moveTo(g.at, surface) ?: return emptyList()
                listOf(m, press(g.button, now))
            }
            is ScreenGesture.PointerUp -> {
                val m = moveTo(g.at, surface) ?: return releaseAll()
                listOf(m) + listOfNotNull(release(g.button))
            }
            ScreenGesture.Cancelled -> releaseAll()
        }
    }

    private fun trackpadMove(phase: GesturePhase, d: Pt, k: Double): List<ScreenInput> {
        val still = d.x == 0.0 && d.y == 0.0
        return when (phase) {
            GesturePhase.began, GesturePhase.changed -> { dragging = true; if (still) emptyList() else listOf(moveBy(d.x, d.y, k)) }
            GesturePhase.ended -> { dragging = false; if (still) emptyList() else listOf(moveBy(d.x, d.y, k)) }
            GesturePhase.cancelled -> releaseAll()
        }
    }

    private fun trackpadDrag(phase: GesturePhase, d: Pt, k: Double, now: Double): List<ScreenInput> {
        val still = d.x == 0.0 && d.y == 0.0
        return when (phase) {
            GesturePhase.began -> { dragging = true; listOf(press(ScreenButton.left, now)) }
            GesturePhase.changed -> if (still) emptyList() else listOf(moveBy(d.x, d.y, k))
            GesturePhase.ended -> {
                val out = mutableListOf<ScreenInput>()
                if (!still) out.add(moveBy(d.x, d.y, k))
                release(ScreenButton.left)?.let { out.add(it) }
                dragging = false
                out
            }
            GesturePhase.cancelled -> releaseAll()
        }
    }

    private fun directDrag(phase: GesturePhase, p: Pt, surface: Dim, now: Double): List<ScreenInput> =
        when (phase) {
            GesturePhase.began -> {
                val m = moveTo(p, surface) ?: return emptyList()
                dragging = true
                listOf(m, press(ScreenButton.left, now))
            }
            GesturePhase.changed -> listOfNotNull(moveTo(p, surface))
            GesturePhase.ended -> {
                val out = mutableListOf<ScreenInput>()
                moveTo(p, surface)?.let { out.add(it) }
                release(ScreenButton.left)?.let { out.add(it) }
                dragging = false
                out
            }
            GesturePhase.cancelled -> releaseAll()
        }

    companion object {
        /** One notch of a mouse wheel, in the computer's wheel pixels. */
        const val WHEEL_NOTCH = 40.0
    }
}

// Keys

/**
 * Keys as the computer's virtual key codes (macOS: Carbon's `kVK_*`). A hardware key comes as its Android key code, which
 * names the physical key: the computer's own layout turns the position into a character, as the desktop's viewer does with
 * `KeyboardEvent.code`. A key this table doesn't have (the system's own: Back, Home, volume) is not sent.
 */
object ScreenKeys {
    const val C = 8
    const val V = 9
    /** Insert, on a Mac's keyboard Help. */
    const val INSERT = 114
    const val RETURN = 36
    const val TAB = 48
    const val SPACE = 49
    const val DELETE = 51
    const val ESCAPE = 53
    const val FORWARD_DELETE = 117
    const val LEFT = 123
    const val RIGHT = 124
    const val DOWN = 125
    const val UP = 126

    /** The keys the software keyboard has no key for, offered as buttons over it. */
    enum class Soft(val code: Int, val label: String, val accessibilityName: String) {
        escape(ScreenKeys.ESCAPE, "esc", "Escape"),
        tab(ScreenKeys.TAB, "tab", "Tab"),
        left(ScreenKeys.LEFT, "←", "Left arrow"),
        up(ScreenKeys.UP, "↑", "Up arrow"),
        down(ScreenKeys.DOWN, "↓", "Down arrow"),
        right(ScreenKeys.RIGHT, "→", "Right arrow"),
        forwardDelete(ScreenKeys.FORWARD_DELETE, "del", "Delete forward"),
        home(115, "home", "Home"),
        end(119, "end", "End"),
        pageUp(116, "pg up", "Page up"),
        pageDown(121, "pg dn", "Page down"),
        f1(122, "F1", "F1"), f2(120, "F2", "F2"), f3(99, "F3", "F3"), f4(118, "F4", "F4"), f5(96, "F5", "F5"), f6(97, "F6", "F6"),
        f7(98, "F7", "F7"), f8(100, "F8", "F8"), f9(101, "F9", "F9"), f10(109, "F10", "F10"), f11(103, "F11", "F11"), f12(111, "F12", "F12"),
    }

    /**
     * The key a character is on, and whether with Shift, on the layout the codes are named after: a character typed while a modifier is held goes as its key,
     * so ⌘C is one. `null` for a character no key has.
     */
    fun key(c: Char): Pair<Int, Boolean>? {
        plain[c]?.let { return it to false }
        shifted[c]?.let { return it to true }
        val lower = c.lowercaseChar()
        return if (lower == c) null else plain[lower]?.let { it to true }
    }
    private val plain: Map<Char, Int> = "abcdefghijklmnopqrstuvwxyz".toList().zip(listOf(0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6)).toMap() +
        "1234567890".toList().zip(listOf(18, 19, 20, 21, 23, 22, 26, 28, 25, 29)) + "-=[]\\;'`,./ ".toList().zip(listOf(27, 24, 33, 30, 42, 41, 39, 50, 43, 47, 44, 49))
    private val shifted: Map<Char, Int> = "!@#$%^&*()".toList().zip(listOf(18, 19, 20, 21, 23, 22, 26, 28, 25, 29)).toMap() + "_+{}|:\"~<>?".toList().zip(listOf(27, 24, 33, 30, 42, 41, 39, 50, 43, 47, 44))

    /** A modifier's own key, and its name on a computer of kind `os`. */
    data class Modifier(val modifier: ScreenModifier, val code: Int, val label: String, val name: String)

    /** The modifiers in the order they are offered. */
    fun modifiers(os: String?): List<Modifier> = if (os == "windows" || os == "linux") listOf(
        Modifier(ScreenModifier.control, 59, "ctrl", "Control"), Modifier(ScreenModifier.option, 58, "alt", "Alt"), Modifier(ScreenModifier.shift, 56, "shift", "Shift"),
        Modifier(ScreenModifier.command, 55, "super", if (os == "windows") "Windows key" else "Super"),
    ) else listOf(
        Modifier(ScreenModifier.command, 55, "⌘", "Command"), Modifier(ScreenModifier.option, 58, "⌥", "Option"),
        Modifier(ScreenModifier.control, 59, "⌃", "Control"), Modifier(ScreenModifier.shift, 56, "⇧", "Shift"),
    )

    /** Android key code (`KeyEvent.KEYCODE_*`) to virtual key code. */
    private val byAndroid: Map<Int, Int> = mapOf(
        // Letters
        KeyEvent.KEYCODE_A to 0, KeyEvent.KEYCODE_B to 11, KeyEvent.KEYCODE_C to 8, KeyEvent.KEYCODE_D to 2, KeyEvent.KEYCODE_E to 14,
        KeyEvent.KEYCODE_F to 3, KeyEvent.KEYCODE_G to 5, KeyEvent.KEYCODE_H to 4, KeyEvent.KEYCODE_I to 34, KeyEvent.KEYCODE_J to 38,
        KeyEvent.KEYCODE_K to 40, KeyEvent.KEYCODE_L to 37, KeyEvent.KEYCODE_M to 46, KeyEvent.KEYCODE_N to 45, KeyEvent.KEYCODE_O to 31,
        KeyEvent.KEYCODE_P to 35, KeyEvent.KEYCODE_Q to 12, KeyEvent.KEYCODE_R to 15, KeyEvent.KEYCODE_S to 1, KeyEvent.KEYCODE_T to 17,
        KeyEvent.KEYCODE_U to 32, KeyEvent.KEYCODE_V to 9, KeyEvent.KEYCODE_W to 13, KeyEvent.KEYCODE_X to 7, KeyEvent.KEYCODE_Y to 16,
        KeyEvent.KEYCODE_Z to 6,
        // Digits
        KeyEvent.KEYCODE_1 to 18, KeyEvent.KEYCODE_2 to 19, KeyEvent.KEYCODE_3 to 20, KeyEvent.KEYCODE_4 to 21, KeyEvent.KEYCODE_5 to 23,
        KeyEvent.KEYCODE_6 to 22, KeyEvent.KEYCODE_7 to 26, KeyEvent.KEYCODE_8 to 28, KeyEvent.KEYCODE_9 to 25, KeyEvent.KEYCODE_0 to 29,
        // Return, escape, backspace (DEL), tab, space, punctuation
        KeyEvent.KEYCODE_ENTER to 36, KeyEvent.KEYCODE_ESCAPE to 53, KeyEvent.KEYCODE_DEL to 51, KeyEvent.KEYCODE_TAB to 48,
        KeyEvent.KEYCODE_SPACE to 49, KeyEvent.KEYCODE_MINUS to 27, KeyEvent.KEYCODE_EQUALS to 24, KeyEvent.KEYCODE_LEFT_BRACKET to 33,
        KeyEvent.KEYCODE_RIGHT_BRACKET to 30, KeyEvent.KEYCODE_BACKSLASH to 42, KeyEvent.KEYCODE_SEMICOLON to 41,
        KeyEvent.KEYCODE_APOSTROPHE to 39, KeyEvent.KEYCODE_GRAVE to 50, KeyEvent.KEYCODE_COMMA to 43, KeyEvent.KEYCODE_PERIOD to 47,
        KeyEvent.KEYCODE_SLASH to 44, KeyEvent.KEYCODE_CAPS_LOCK to 57,
        // F1 to F12
        KeyEvent.KEYCODE_F1 to 122, KeyEvent.KEYCODE_F2 to 120, KeyEvent.KEYCODE_F3 to 99, KeyEvent.KEYCODE_F4 to 118,
        KeyEvent.KEYCODE_F5 to 96, KeyEvent.KEYCODE_F6 to 97, KeyEvent.KEYCODE_F7 to 98, KeyEvent.KEYCODE_F8 to 100,
        KeyEvent.KEYCODE_F9 to 101, KeyEvent.KEYCODE_F10 to 109, KeyEvent.KEYCODE_F11 to 103, KeyEvent.KEYCODE_F12 to 111,
        // Insert (Help), home, page up, forward delete (FORWARD_DEL), end, page down, arrows
        KeyEvent.KEYCODE_INSERT to 114, KeyEvent.KEYCODE_MOVE_HOME to 115, KeyEvent.KEYCODE_PAGE_UP to 116,
        KeyEvent.KEYCODE_FORWARD_DEL to 117, KeyEvent.KEYCODE_MOVE_END to 119, KeyEvent.KEYCODE_PAGE_DOWN to 121,
        KeyEvent.KEYCODE_DPAD_RIGHT to 124, KeyEvent.KEYCODE_DPAD_LEFT to 123, KeyEvent.KEYCODE_DPAD_DOWN to 125, KeyEvent.KEYCODE_DPAD_UP to 126,
        // Keypad
        KeyEvent.KEYCODE_NUM_LOCK to 71, KeyEvent.KEYCODE_NUMPAD_DIVIDE to 75, KeyEvent.KEYCODE_NUMPAD_MULTIPLY to 67,
        KeyEvent.KEYCODE_NUMPAD_SUBTRACT to 78, KeyEvent.KEYCODE_NUMPAD_ADD to 69, KeyEvent.KEYCODE_NUMPAD_ENTER to 76,
        KeyEvent.KEYCODE_NUMPAD_1 to 83, KeyEvent.KEYCODE_NUMPAD_2 to 84, KeyEvent.KEYCODE_NUMPAD_3 to 85, KeyEvent.KEYCODE_NUMPAD_4 to 86,
        KeyEvent.KEYCODE_NUMPAD_5 to 87, KeyEvent.KEYCODE_NUMPAD_6 to 88, KeyEvent.KEYCODE_NUMPAD_7 to 89, KeyEvent.KEYCODE_NUMPAD_8 to 91,
        KeyEvent.KEYCODE_NUMPAD_9 to 92, KeyEvent.KEYCODE_NUMPAD_0 to 82, KeyEvent.KEYCODE_NUMPAD_DOT to 65, KeyEvent.KEYCODE_NUMPAD_EQUALS to 81,
        // Japanese keyboards: ro, yen, eisu, kana
        KeyEvent.KEYCODE_RO to 94, KeyEvent.KEYCODE_YEN to 93, KeyEvent.KEYCODE_EISU to 102, KeyEvent.KEYCODE_KATAKANA_HIRAGANA to 104,
        // Modifiers: control, shift, option (alt), command (meta), left then right
        KeyEvent.KEYCODE_CTRL_LEFT to 59, KeyEvent.KEYCODE_SHIFT_LEFT to 56, KeyEvent.KEYCODE_ALT_LEFT to 58, KeyEvent.KEYCODE_META_LEFT to 55,
        KeyEvent.KEYCODE_CTRL_RIGHT to 62, KeyEvent.KEYCODE_SHIFT_RIGHT to 60, KeyEvent.KEYCODE_ALT_RIGHT to 61, KeyEvent.KEYCODE_META_RIGHT to 54,
    )

    /** The virtual key code of a hardware key's Android key code, or `null` for a key with none. */
    fun code(androidKeyCode: Int): Int? = byAndroid[androidKeyCode]

    /** The code to send to a computer of kind [os]: the codes stay a Mac's, but the Command (meta) keys are the Control keys on a Windows or Linux computer, so ⌘C copies there. */
    fun code(androidKeyCode: Int, os: String?): Int? {
        val code = byAndroid[androidKeyCode] ?: return null
        if (os != "windows" && os != "linux") return code
        return when (code) { 55 -> 59; 54 -> 62; else -> code }
    }

    /** As [flags], for a computer of kind [os]: on a Windows or Linux one a held meta (⌘) is sent as control, once. */
    fun flags(metaState: Int, os: String?): List<ScreenModifier> {
        if (os != "windows" && os != "linux") return flags(metaState)
        val out = mutableListOf<ScreenModifier>()
        if (metaState and KeyEvent.META_SHIFT_ON != 0) out.add(ScreenModifier.shift)
        if (metaState and (KeyEvent.META_CTRL_ON or KeyEvent.META_META_ON) != 0) out.add(ScreenModifier.control)
        if (metaState and KeyEvent.META_ALT_ON != 0) out.add(ScreenModifier.option)
        return out
    }

    /** The modifiers held (an Android `KeyEvent.getMetaState()`), as the input's `flags`: shift, control, option, command, in that order. Caps lock is not one. */
    fun flags(metaState: Int): List<ScreenModifier> {
        val out = mutableListOf<ScreenModifier>()
        if (metaState and KeyEvent.META_SHIFT_ON != 0) out.add(ScreenModifier.shift)
        if (metaState and KeyEvent.META_CTRL_ON != 0) out.add(ScreenModifier.control)
        if (metaState and KeyEvent.META_ALT_ON != 0) out.add(ScreenModifier.option)
        if (metaState and KeyEvent.META_META_ON != 0) out.add(ScreenModifier.command)
        return out
    }
}
