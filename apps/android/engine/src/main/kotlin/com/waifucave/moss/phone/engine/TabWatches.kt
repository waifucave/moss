package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phonecore.KeyAction as CKeyAction
import com.waifucave.moss.phonecore.MouseAction as CMouseAction
import com.waifucave.moss.phonecore.MouseButton as CMouseButton
import com.waifucave.moss.phonecore.TabCodec as CCodec
import com.waifucave.moss.phonecore.TabEnd as CEnd
import com.waifucave.moss.phonecore.TabFrame as CFrame
import com.waifucave.moss.phonecore.TabInput as CInput
import com.waifucave.moss.phonecore.TabWatch as CWatch
import com.waifucave.moss.phonecore.WatchOwner as COwner
import com.waifucave.moss.phonecore.WatchableTab as CTab
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The core's typed `WatchableTab` (`browser.watchable`) as the screens' tab. Its text was cleaned by the core. */
object TabTyped {
    fun tab(t: CTab): ViewableTab {
        val owner = when (val o = t.owner) {
            is COwner.Bot -> ViewableTab.Owner.Bot(o.id)
            is COwner.Session -> ViewableTab.Owner.Session(o.id)
            else -> ViewableTab.Owner.Other
        }
        return ViewableTab(t.id, t.computer, owner, t.title, t.url, t.width.toInt(), t.height.toInt(), t.heldByUser)
    }

    fun codec(c: CCodec): TabVideoCodec = when (c) {
        CCodec.H264 -> TabVideoCodec.h264
        CCodec.JPEG -> TabVideoCodec.jpeg
        else -> TabVideoCodec.vp8
    }

    fun end(r: CEnd): TabEndReason = when (r) {
        CEnd.STOPPED -> TabEndReason.stopped
        CEnd.CLOSED -> TabEndReason.closed
        CEnd.FAILED -> TabEndReason.failed
        CEnd.BROKEN -> TabEndReason.broken
        else -> TabEndReason.linkLost
    }

    /** The person's input as the core takes it. A press or release of a mouse button is the left one; a key's `code` is its own name. */
    fun input(e: TabInput): CInput = when (e) {
        is TabInput.Mouse -> {
            val action = when (e.action) {
                TabInput.MouseAction.down -> CMouseAction.DOWN
                TabInput.MouseAction.up -> CMouseAction.UP
                TabInput.MouseAction.move -> CMouseAction.MOVE
                TabInput.MouseAction.enter -> CMouseAction.ENTER
                TabInput.MouseAction.leave -> CMouseAction.LEAVE
            }
            val pressOrRelease = e.action == TabInput.MouseAction.down || e.action == TabInput.MouseAction.up
            CInput.Mouse(action, e.x, e.y, if (pressOrRelease) CMouseButton.LEFT else null, e.clicks?.coerceIn(0, 3)?.toUByte(), emptyList())
        }
        is TabInput.Wheel -> CInput.Wheel(e.x, e.y, e.dx, e.dy)
        is TabInput.Key -> {
            val action = when (e.action) {
                TabInput.KeyAction.down -> CKeyAction.DOWN
                TabInput.KeyAction.up -> CKeyAction.UP
                TabInput.KeyAction.char -> CKeyAction.CHAR
            }
            CInput.Key(action, e.key, e.key, emptyList())
        }
        is TabInput.Ime -> CInput.Ime(e.text)
    }
}

/** The core's `TabWatch` in the screens' terms: its frames, acknowledged by the screen, one to one. */
class TabWatchImpl(private val w: CWatch) : TabWatching {
    override suspend fun nextPiece(): TabPiece? {
        // On the IO dispatcher like every call into the core: it completes an async call from a thread of its own.
        val f = withContext(Dispatchers.IO) { w.nextFrame() } ?: return null
        return when (f) {
            is CFrame.Config -> TabPiece.Config(TabTyped.codec(f.codec), f.width.toInt(), f.height.toInt(), f.codecString)
            is CFrame.Frame -> TabPiece.Frame(f.key, f.timestampUs, f.data)
            is CFrame.InputFailed -> TabPiece.InputFailed(f.computersMessage, f.code)
            is CFrame.Ended -> TabPiece.Ended(TabTyped.end(f.reason), f.computersMessage)
        }
    }

    override val relayed: Boolean get() = w.relayed()
    override val stream: String get() = w.stream()
    override fun ack(timestamp: Long) { try { w.ack(timestamp) } catch (e: Exception) {} }
    override fun requestKeyframe() { w.requestKeyframe() }
    override fun stop() { w.stop() }
    override suspend fun take() { withContext(Dispatchers.IO) { w.take() } }
    override suspend fun giveBack() { withContext(Dispatchers.IO) { w.giveBack() } }
    override fun sendInput(event: TabInput) { w.sendInput(TabTyped.input(event)) }
}
