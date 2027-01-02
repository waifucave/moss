package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.ui.phoneText

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap

/** A tab on the person's computer that this phone may watch (`browser.watchable`): a bot's, a coding session's, or their own. */
data class ViewableTab(
    /** The computer's id for it, handed back unchanged to watch it. */
    val id: String,
    val computer: String,
    val owner: Owner,
    val title: String,
    val url: String,
    val width: Int = 1280,
    val height: Int = 800,
    /** The person holds the tab in the computer's browser view: the bot's commands are refused meanwhile. */
    val heldByUser: Boolean = false,
) {
    sealed class Owner {
        data class Bot(val id: String) : Owner()
        data class Session(val id: String) : Owner()
        /** A plugin's tab or the person's own: watchable, but not under a conversation. */
        data object Other : Owner()
    }

    /** The address's host, when it has one. */
    val host: String? get() = runCatching { java.net.URI(url).host }.getOrNull()?.takeIf { it.isNotEmpty() }

    /** What the screen names it by: its title, else its address's host. */
    val name: String get() = title.ifEmpty { host ?: phoneText("Browser tab") }
}

/** One picture of a tab, a JPEG; [number] only grows. */
class TabStill(val number: Long, val jpeg: ByteArray)
/** The page the tab is on has no picture yet: one had before is of another page. */
class TabPageLoading : Exception("the page has no picture yet")
/** The page isn't the one that was read any more. */
class PageChanged : Exception("the page has changed")
/** The tab isn't there any more. */
class TabGone : Exception("the tab is gone")
/** An older engine, which gives a phone no single pictures of a tab. */
class TabPicturesNotOffered : Exception("the environment gives no pictures of a tab")

/** How the computer encoded a watched tab (`TabCodec`). */
enum class TabVideoCodec {
    /** Annex B, the SPS and PPS in band before each keyframe. */
    h264,
    /** Not decoded here: said plainly, and the stream is let go. */
    vp8,
    /** Every frame is a whole picture. */
    jpeg,
}

/** Why a watch ended (`TabEnd`). */
enum class TabEndReason { stopped, closed, failed, linkLost, broken }

/** What a watch brings, in order: a config, then frames (a keyframe first), then the end (`TabFrame`). */
sealed class TabPiece {
    data class Config(val codec: TabVideoCodec, val width: Int, val height: Int, val codecString: String) : TabPiece()
    /** Acknowledge it with `ack(timestamp)` once it is decoded or dropped. */
    class Frame(val key: Boolean, val timestamp: Long, val data: ByteArray) : TabPiece()
    data class Ended(val reason: TabEndReason, val message: String?) : TabPiece()
    /**
     * The computer says the page isn't taking the person's input right now (once for a run of failures): its sentence is shown
     * briefly; the tab stays held.
     */
    data class InputFailed(val message: String, val code: String) : TabPiece()
}

/**
 * A tab being watched (`TabWatch` in the core). Every frame is acknowledged, shown or dropped, in order: the computer sends no
 * more than a few frames ahead of the acks.
 */
interface TabWatching {
    /** The next thing the watch brings, waiting for it; `null` once it has ended or was stopped. */
    suspend fun nextPiece(): TabPiece?
    /** The link to the computer goes through a slow relay: the computer sends no video, only pictures at a low rate. */
    val relayed: Boolean
    /** The stream's own id: the page's size is chosen for this watch. */
    val stream: String
    fun ack(timestamp: Long)
    /** A frame couldn't be decoded: ask the computer for a keyframe (acknowledge that frame with [ack] as usual). */
    fun requestKeyframe()
    /** Stops watching: the computer is told, and [nextPiece] returns `null`. */
    fun stop()

    // Taking the tab over (the bot pauses while the person holds it).
    /** Takes the tab over; throws when the computer won't let this phone. */
    suspend fun take()
    /** Gives the tab back: what was queued is written first, then the bot goes on. */
    suspend fun giveBack()
    /** The person's input, in the tab's own coordinates. Throws unless the tab is held from here. */
    fun sendInput(event: TabInput)
}

/** The person's input to a tab they hold (`TabInputEvent`), in the tab's own coordinates (the stream config's size). */
sealed class TabInput {
    enum class MouseAction { down, up, move, enter, leave }
    enum class KeyAction { down, up, char }
    /** A mouse event; `clicks` is 1 for a press (2 for a double click). */
    data class Mouse(val action: MouseAction, val x: Double, val y: Double, val clicks: Int?) : TabInput()
    /**
     * A wheel step in the engine's sign: NEGATIVE `dy` scrolls the page down (fingers dragged up the screen), as MOSS Code's
     * browser view sends it.
     */
    data class Wheel(val x: Double, val y: Double, val dx: Double, val dy: Double) : TabInput()
    data class Key(val action: KeyAction, val key: String) : TabInput()
    /** Text from the system keyboard. */
    data class Ime(val text: String) : TabInput()
}

/** What the touch surface over the picture reports, in the surface's own pixels. */
sealed class TabGesture {
    data class Tap(val at: Offset) : TabGesture()
    data class DragBegan(val at: Offset) : TabGesture()
    data class DragMoved(val at: Offset) : TabGesture()
    data class DragEnded(val at: Offset) : TabGesture()
    /** A two-finger pan at a point, by a translation since the last report. */
    data class Scroll(val at: Offset, val dx: Float, val dy: Float) : TabGesture()
}

/** One picture of a stream of pictures; the screen draws [image]. */
class TabPicture(val image: ImageBitmap?)

/** What a frame fed to the video decoder came to. */
enum class DecodeResult {
    /** Handed to the decoder. */
    shown,
    /** A frame the decoder lost: the computer is asked for a keyframe. */
    lost,
    /** A delta frame that merely waits for the first keyframe (or for the surface): nothing is asked. */
    waiting,
    /** This phone has no H.264 decoder. */
    unsupported,
}

/** What decodes H.264 onto the screen's surface; the model only feeds it. */
interface TabVideoDecoder {
    fun configure(width: Int, height: Int)
    /** What the phone's own decoder says it takes beyond H.264 Baseline, as `screen.watch` names it. */
    suspend fun names(): List<String> = emptyList()
    /** Since [configure] the decoder failed before it gave a single picture: this isn't a video it can show, whatever the phone said. */
    val gaveNothing: Boolean get() = false
    /** The surface to draw on, or `null` when the screen has none (it was left, or the app went to the background). */
    fun attach(surface: android.view.Surface?)
    suspend fun decode(annexB: ByteArray, key: Boolean, timestampUs: Long): DecodeResult
    /** Drops the decoder's session: the next frame it takes is a keyframe. */
    fun reset()
    fun release()
}
