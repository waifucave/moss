package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phonecore.CoreException
import com.waifucave.moss.phonecore.ScreenControlEvent as CCursorEvent
import com.waifucave.moss.phonecore.ScreenDisplay as CDisplay
import com.waifucave.moss.phonecore.ScreenDisplays as CDisplays
import com.waifucave.moss.phonecore.ScreenWatch as CScreen
import com.waifucave.moss.phonecore.ScreenWork as CWork
import com.waifucave.moss.phonecore.ScreenWorkOn as CWorkOn
import com.waifucave.moss.phonecore.ScreenWorker as CWorker
import com.waifucave.moss.phonecore.TabFrame as CFrame
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The core's typed displays (`screen.displays`) as the screens' own. Their text was cleaned by the core. */
object ScreenTyped {
    fun display(d: CDisplay, os: String? = null): ComputerDisplay =
        ComputerDisplay(d.id.toLong(), d.x, d.y, d.width, d.height, d.pixelWidth.toInt(), d.pixelHeight.toInt(), d.scale, d.main, os)

    fun displays(d: CDisplays): ComputerDisplays = ComputerDisplays(d.displays.map { display(it, d.os) }, d.computersReason, d.away)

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

/** Whose work on a computer it is, for the core and from it; and the work. */
internal val ScreenWorker.core: CWorker get() = when (this) { is ScreenWorker.OfBot -> CWorker.Bot(id); is ScreenWorker.OfSession -> CWorker.Session(id) }
internal val CWorker.phone: ScreenWorker get() = when (this) { is CWorker.Bot -> ScreenWorker.OfBot(id); is CWorker.Session -> ScreenWorker.OfSession(id) }
internal val CWork.phone: ScreenWork
    get() {
        val x = pointerX
        val y = pointerY
        return ScreenWork(worker.phone, computer, when (on) { CWorkOn.APP -> ScreenWork.On.app; CWorkOn.SCREEN -> ScreenWork.On.screen; CWorkOn.BROWSER -> ScreenWork.On.browser },
            app, doing, picture?.toLong(), if (x != null && y != null) Pt(x, y) else null, tab, taken?.let { ScreenWork.Taken(it.mine, it.by) })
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
    override suspend fun nameCodecs(codecs: List<String>) = withContext(Dispatchers.IO) {
        try { w.nameCodecs(codecs) } catch (e: CoreException.Rpc) { throw ScreenTyped.notOffered(e) } catch (e: CoreException.Refused) { throw ScreenRefused(e.reason) }
    }
    override suspend fun takeFrom(worker: ScreenWorker) = withContext(Dispatchers.IO) {
        try { w.takeFrom(worker.core) } catch (e: CoreException.Rpc) { throw ScreenTyped.notOffered(e) } catch (e: CoreException.Refused) { throw ScreenRefused(e.reason) }
    }
    override val canControl: Boolean get() = w.canControl()
    override fun sendInput(input: ScreenInput) { w.sendInput(input.json) }

    override suspend fun nextCursorEvent(): ScreenCursorEvent? {
        val e = withContext(Dispatchers.IO) { w.nextControlEvent() } ?: return null
        return when (e) {
            is CCursorEvent.Cursor -> ScreenCursorEvent.Cursor(e.x, e.y, e.shapeId)
            is CCursorEvent.Notice -> ScreenCursorEvent.Notice(e.text)
            is CCursorEvent.BriefNotice -> ScreenCursorEvent.Notice(e.text, brief = true)
            is CCursorEvent.CursorShape -> ScreenCursorEvent.Shape(e.shapeId, e.png, Pt(e.hotspotX, e.hotspotY))
            is CCursorEvent.SharpCursorShape -> ScreenCursorEvent.Shape(e.shapeId, e.png, Pt(e.hotspotX, e.hotspotY), e.scale)
            is CCursorEvent.Session -> ScreenCursorEvent.Session(
                ScreenSession(e.sound, e.clip, ScreenPath.entries.firstOrNull { it.name == e.path }, ScreenLimit.entries.firstOrNull { it.name == e.limit }, e.locked, e.otherUser,
                    e.soundFrom?.let { o -> ScreenSoundOffer(o.apps.map { SoundingApp(it.app, it.name) }, o.gone) }),
            )
            is CCursorEvent.Mark -> ScreenCursorEvent.Mark(e.id.toLong(), e.atUs)
            is CCursorEvent.CopiedText -> ScreenCursorEvent.Copied(ScreenClip.Text(e.text))
            is CCursorEvent.CopiedPicture -> ScreenCursorEvent.Copied(ScreenClip.Picture(e.png))
        }
    }

    override suspend fun nextSound(): ByteArray? = withContext(Dispatchers.IO) { w.nextSound() }?.opus
    override fun setSound(on: Boolean) { said { w.setSound(on) } }
    override fun hear(app: String?) { said { w.hear(app) } }
    override fun takeCopies() { said { w.takeCopies() } }
    override fun paste(clip: ScreenClip) {
        try {
            when (clip) {
                is ScreenClip.Text -> w.pasteText(clip.text)
                is ScreenClip.Picture -> w.pastePicture(clip.png)
            }
        } catch (e: CoreException.Refused) { throw ScreenRefused(e.reason) }
    }
    override fun mark(id: Long) { said { w.mark(id.toUInt()) } }
    override fun report(numbers: ScreenNumbers) {
        said { w.report(numbers.fps, numbers.width.toUInt(), numbers.height.toUInt(), numbers.delayMs, numbers.decodeMs) }
    }

    /** A line about the watch itself: with the control stream gone there is nobody to say it to. */
    private inline fun said(line: () -> Unit) { try { line() } catch (e: CoreException) {} }

    override fun stop() { w.stop() }
}
