package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phonecore.CoreException
import com.waifucave.moss.phonecore.ScreenControlEvent as CCursorEvent
import com.waifucave.moss.phonecore.ScreenDisplay as CDisplay
import com.waifucave.moss.phonecore.ScreenDisplays as CDisplays
import com.waifucave.moss.phonecore.ScreenWatch as CScreen
import com.waifucave.moss.phonecore.TabFrame as CFrame
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The core's typed displays (`screen.displays`) as the screens' own. Their text was cleaned by the core. */
object ScreenTyped {
    fun display(d: CDisplay, os: String? = null): ComputerDisplay =
        ComputerDisplay(d.id.toLong(), d.x, d.y, d.width, d.height, d.pixelWidth.toInt(), d.pixelHeight.toInt(), d.scale, d.main, os)

    fun displays(d: CDisplays): ComputerDisplays = ComputerDisplays(d.displays.map { display(it, d.os) }, d.computersReason)

    /**
     * What an engine's refusal of a screen call means: no such door, or a door not open to a phone (an older engine) is
     * [ScreenNotOffered]; any other refusal stays what it was.
     */
    fun notOffered(e: CoreException.Rpc): Exception {
        val gone = e.code == -32601L || e.code == -32010L || (e.code == -32001L && e.computersWords.contains("may not call"))
        if (gone) return ScreenNotOffered()
        // The computer's own sentence for any other refusal (a missing grant, for one), cleaned by the core. An internal or
        // parse error is no sentence for a person: it keeps the screens' own words.
        return if (e.code != -32603L && e.code != -32700L) ScreenRefused(e.computersWords) else e
    }
}

/**
 * The core's `ScreenWatch` in the screens' terms: its frames (the tab watch's own, config, frames and the end), acknowledged
 * one to one; the person's input as the protocol's JSON lines; the computer's pointer.
 */
class ScreenWatchImpl(private val w: CScreen) : ScreenWatching {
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
    override fun ack(timestamp: Long) { try { w.ack(timestamp) } catch (e: Exception) {} }
    override fun requestKeyframe() { w.requestKeyframe() }
    override val canControl: Boolean get() = w.canControl()
    override fun sendInput(input: ScreenInput) { w.sendInput(input.json) }

    override suspend fun nextCursorEvent(): ScreenCursorEvent? {
        val e = withContext(Dispatchers.IO) { w.nextControlEvent() } ?: return null
        return when (e) {
            is CCursorEvent.Cursor -> ScreenCursorEvent.Cursor(e.x, e.y, e.shapeId)
            is CCursorEvent.Notice -> ScreenCursorEvent.Notice(e.text)
            is CCursorEvent.CursorShape -> ScreenCursorEvent.Shape(e.shapeId, e.png, Pt(e.hotspotX, e.hotspotY))
        }
    }

    override fun stop() { w.stop() }
}
