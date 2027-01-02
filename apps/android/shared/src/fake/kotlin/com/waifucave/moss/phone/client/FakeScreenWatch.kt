package com.waifucave.moss.phone.client

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import java.io.ByteArrayOutputStream

/** What the fake's computer shares: two displays, still pictures of the main one, and its pointer. */
object FakeScreenSamples {
    val displays: List<ComputerDisplay> = listOf(
        ComputerDisplay(1, 0.0, 0.0, 1440.0, 900.0, 2880, 1800, 2.0, true),
        ComputerDisplay(2, 1440.0, 0.0, 1920.0, 1080.0, 1920, 1080, 1.0, false),
    )

    /** An arrow-like pointer picture, 12 by 18 (display points), its hotspot at the tip. Needs the platform's graphics. */
    fun arrowPNG(): ByteArray {
        val bitmap = Bitmap.createBitmap(12, 18, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val path = Path().apply { moveTo(0f, 0f); lineTo(0f, 16f); lineTo(11f, 11f); close() }
        canvas.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK; style = Paint.Style.FILL })
        canvas.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; style = Paint.Style.STROKE; strokeWidth = 1f })
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        return out.toByteArray()
    }

    /** A config and two stills, each a keyframe. */
    fun pieces(width: Int = 1440, height: Int = 900): List<TabPiece> = FakeDesktop.jpeg(width, height).let { still ->
        listOf(TabPiece.Config(TabVideoCodec.jpeg, width, height, "jpeg"), TabPiece.Frame(true, 1_000, still), TabPiece.Frame(true, 2_000, still))
    }

    /** The pointer in the middle of the main display, as an arrow. */
    fun cursorEvents(relayed: Boolean = false): List<ScreenCursorEvent> = listOf(
        ScreenCursorEvent.Shape("arrow", arrowPNG(), Pt.zero),
        ScreenCursorEvent.Cursor(720.0, 450.0, "arrow"),
        ScreenCursorEvent.Session(ScreenSession(sound = true, clip = true, path = if (relayed) ScreenPath.relay else ScreenPath.direct, soundFrom = ScreenSoundOffer(playing))),
    )

    /** What plays something there. */
    val playing = listOf(SoundingApp("com.example.browser", "Browser"), SoundingApp("com.example.music", "Music"), SoundingApp("com.example.calls", "Video calls with a long name"))

    val away: List<String> = listOf(
        "After a restart someone has to sign in there first.", "It sleeps when its lid is closed, and can't be reached then.",
        "About once a month macOS asks there whether to keep allowing this. Viewing stops until someone clicks Allow.",
    )
}

/** What the fake client serves for the screen: what its watches bring, and every watch started (tests read what each was sent). */
class FakeScreens {
    /** The displays the computer lists. */
    var displays: List<ComputerDisplay> = FakeScreenSamples.displays
    /** The pieces and pointer events the next watches bring (default: [FakeScreenSamples]). */
    var script: List<TabPiece>? = null
    var cursor: List<ScreenCursorEvent>? = null
    /** The next watches are over a slow relay (stills only). */
    var relayed = false
    /** The next watches can be controlled; false: watch only (no control stream). */
    var control = true
    /** A computer whose engine doesn't offer its screen: the client's two calls throw [ScreenNotOffered]. */
    var offered = true
    /** The computer refuses the next watches in these words. */
    var refusal: String? = null
    /** What the phone named with each watch. */
    val named = mutableListOf<List<String>>()
    /** The displays asked for, in order. */
    val asked = mutableListOf<Long>()
    /** The watches started, in order. */
    val watches = mutableListOf<FakeScreenWatch>()
    private var gate: CompletableDeferred<Unit>? = null

    /** The next `watchScreen` waits until [releaseWatch] (the computer is slow to answer). */
    fun gateWatch() { gate = CompletableDeferred() }
    fun releaseWatch() { gate?.complete(Unit) }

    suspend fun start(): FakeScreenWatch {
        // The gate stays set while the call waits on it, so [releaseWatch] finds it; a call after the release does not wait.
        gate?.await()
        val w = FakeScreenWatch(script ?: FakeScreenSamples.pieces(), cursor ?: FakeScreenSamples.cursorEvents(relayed), relayed, control)
        watches.add(w)
        return w
    }
}

/** A scripted screen watch: it brings its pieces and pointer events in order, then waits (the screen goes on being shown) until stopped. It records what it was sent and acknowledged. */
class FakeScreenWatch(
    pieces: List<TabPiece>,
    cursorEvents: List<ScreenCursorEvent> = emptyList(),
    override val relayed: Boolean = false,
    override val canControl: Boolean = true,
) : ScreenWatching {
    private val channel = Channel<TabPiece>(Channel.UNLIMITED)
    private val cursorChannel = Channel<ScreenCursorEvent>(Channel.UNLIMITED)
    /** What was acknowledged, and sent, in order. */
    val acked = mutableListOf<Long>()
    val inputs = mutableListOf<ScreenInput>()
    var stopped = false
        private set
    var keyframeRequests = 0
        private set

    private val soundChannel = Channel<ByteArray>(Channel.UNLIMITED)
    /** The sound turned on and off, how often copies were asked for, and what was pasted, marked and reported, in order. */
    val sound = mutableListOf<Boolean>()
    /** Each app that was asked for, and "front". */
    val heard = mutableListOf<String>()
    var takesCopies = 0
        private set
    val pasted = mutableListOf<ScreenClip>()
    val marks = mutableListOf<Long>()
    val reports = mutableListOf<ScreenNumbers>()
    /** The next pastes are refused in these words. */
    var pasteRefusal: String? = null

    /** Whom the screen was taken over from; the environment refuses the take in [takeRefusal]. */
    val takenFrom = mutableListOf<ScreenWorker>()
    var takeRefusal: String? = null
    /** What the phone named when its decoder failed, and what the computer then sends. */
    val named = mutableListOf<List<String>>()
    var another: List<TabPiece> = emptyList()
    override suspend fun nameCodecs(codecs: List<String>) { named.add(codecs); for (p in another) channel.trySend(p) }
    override suspend fun takeFrom(worker: ScreenWorker) { takeRefusal?.let { throw ScreenRefused(it) }; takenFrom.add(worker) }

    /** The computer plays something. */
    fun play(packet: ByteArray) { soundChannel.trySend(packet) }
    override suspend fun nextSound(): ByteArray? = soundChannel.receiveCatching().getOrNull()
    override fun setSound(on: Boolean) { sound.add(on) }
    override fun hear(app: String?) { heard.add(app ?: "front") }
    override fun takeCopies() { takesCopies += 1 }
    override fun paste(clip: ScreenClip) { pasteRefusal?.let { throw ScreenRefused(it) }; pasted.add(clip) }
    override fun mark(id: Long) { marks.add(id) }
    override fun report(numbers: ScreenNumbers) { reports.add(numbers) }

    class NotControllable : Exception("not controllable")

    init {
        for (p in pieces) channel.trySend(p)
        for (e in cursorEvents) cursorChannel.trySend(e)
    }

    override suspend fun nextPiece(): TabPiece? = channel.receiveCatching().getOrNull()
    override suspend fun nextCursorEvent(): ScreenCursorEvent? = cursorChannel.receiveCatching().getOrNull()
    override fun ack(timestamp: Long) { acked.add(timestamp) }
    override fun requestKeyframe() { keyframeRequests += 1 }
    override fun sendInput(input: ScreenInput) {
        if (!canControl || stopped) throw NotControllable()
        inputs.add(input)
    }

    /** The computer sends one more. */
    fun bring(piece: TabPiece) { channel.trySend(piece) }
    /** The computer moves its pointer or sends a shape. */
    fun say(e: ScreenCursorEvent) { cursorChannel.trySend(e) }
    /** The computer ends the watch: the next piece is the end. */
    fun end(reason: TabEndReason, message: String? = null) { channel.trySend(TabPiece.Ended(reason, message)) }
    /** The link drops: the watch ends with nothing said. */
    fun linkDrops() { channel.close() }
    override fun stop() {
        stopped = true
        channel.close()
        cursorChannel.close()
        soundChannel.close()
    }
}
