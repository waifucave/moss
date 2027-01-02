package com.waifucave.moss.phone.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import android.media.MediaCodec
import android.media.MediaCodecInfo.CodecProfileLevel
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.view.Surface
import androidx.compose.ui.graphics.asImageBitmap
import com.waifucave.moss.phone.model.DecodeResult
import com.waifucave.moss.phone.model.TabPicture
import com.waifucave.moss.phone.model.TabVideoDecoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Optional counters for a watched screen. The engine logs its sent total when the watch ends.
 *  Queuing an input, receiving a decoded output, and rendering it on the surface are separate events.
 *  The platform can batch or omit rendering callbacks, so the motion check still compares the pixels. */
class ScreenFrameCounts {
    internal val received = AtomicInteger()
    internal val keys = AtomicInteger()
    internal val queued = AtomicInteger()
    internal val lost = AtomicInteger()
    internal val waiting = AtomicInteger()
    internal val decoded = AtomicInteger()
    internal val rendered = AtomicInteger()
    internal val resets = AtomicInteger()
    internal val noInput = AtomicInteger()
    internal val errors = AtomicInteger()

    override fun toString() = "received=$received keyframes=$keys queued=$queued lost=$lost waiting=$waiting " +
        "decoded=$decoded rendered=$rendered resets=$resets noInput=$noInput errors=$errors"

    companion object {
        /** Set by the instrumentation row before it opens a single watch. No frame content or identity is recorded. */
        @Volatile var observing: ScreenFrameCounts? = null
    }
}

/**
 * H.264 (Annex B, the SPS and PPS in band before each keyframe) through the platform's `MediaCodec` onto a surface, in
 * low-latency mode where the platform has it (Android 11 and newer). The codec runs in its asynchronous mode: its callbacks
 * hand the free input buffers to [decode] and draw each decoded frame the moment it is out, so a still page's last frame is
 * on the screen and not waiting for the next one. A frame it cannot take (no free buffer, a codec error) is `lost`, and every
 * delta frame after it waits for a keyframe.
 */
class H264SurfaceDecoder(private val onSize: ((Int, Int) -> Unit)? = null) : TabVideoDecoder {
    internal var counts: ScreenFrameCounts? = null
    private val lock = Any()
    private var surface: Surface? = null
    private var width = 1280
    private var height = 800
    private var codec: MediaCodec? = null
    private var inputs = LinkedBlockingQueue<Int>()
    private var waitingForKey = true
    @Volatile private var codecError = false
    private var noDecoder = false
    @Volatile private var gave = false
    @Volatile override var gaveNothing = false
        private set

    // (The list takes the system a moment the first time: it is read while the page opens.)
    init { Thread { high }.start() }
    override fun names(): List<String> = if (high) listOf("h264-high") else emptyList()

    private companion object {
        /** High where the decoder that is taken for H.264 (the list's first) has it among its profiles: no Android has to. HEVC isn't named: no run has shown it here. */
        val high by lazy {
            try {
                val first = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.firstOrNull { !it.isEncoder && MediaFormat.MIMETYPE_VIDEO_AVC in it.supportedTypes }
                first?.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC)?.profileLevels?.any { it.profile == CodecProfileLevel.AVCProfileHigh } == true
            } catch (e: Exception) { false }
        }
    }

    override fun configure(width: Int, height: Int) {
        synchronized(lock) {
            gave = false
            gaveNothing = false
            this.width = width
            this.height = height
            releaseLocked()
        }
    }

    override fun attach(surface: Surface?) {
        synchronized(lock) {
            releaseLocked()
            this.surface = surface?.takeIf { it.isValid }
        }
    }

    /** Copy the decoder surface itself, at the stream's size, only on a press of Screenshot. */
    internal suspend fun snapshot(): Bitmap? {
        val (source, w, h) = synchronized(lock) { Triple(surface ?: return null, width, height) }
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        return suspendCancellableCoroutine { result ->
            PixelCopy.request(source, bitmap, { status ->
                result.resume(if (status == PixelCopy.SUCCESS) bitmap else null)
            }, Handler(Looper.getMainLooper()))
        }
    }

    override fun reset() {
        synchronized(lock) { releaseLocked() }
    }

    override fun release() {
        synchronized(lock) {
            releaseLocked()
            surface = null
        }
    }

    override suspend fun decode(annexB: ByteArray, key: Boolean, timestampUs: Long): DecodeResult =
        withContext(Dispatchers.Default) { synchronized(lock) { decodeLocked(annexB, key, timestampUs) } }

    private fun releaseLocked() {
        val c = codec
        codec = null
        inputs = LinkedBlockingQueue()
        waitingForKey = true
        codecError = false
        if (c != null) {
            counts?.resets?.incrementAndGet()
            try { c.stop() } catch (e: Exception) {}
            try { c.release() } catch (e: Exception) {}
        }
    }

    private fun startLocked(s: Surface): MediaCodec? {
        val free = LinkedBlockingQueue<Int>()
        var made: MediaCodec? = null
        try {
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height)
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, (width * height * 3 / 2).coerceAtLeast(512 * 1024))
            format.setInteger(MediaFormat.KEY_PRIORITY, 0)
            if (Build.VERSION.SDK_INT >= 30) format.setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
            val c = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
            made = c
            val frames = counts
            c.setCallback(object : MediaCodec.Callback() {
                override fun onInputBufferAvailable(codec: MediaCodec, index: Int) { free.offer(index) }
                override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
                    if (info.size > 0) { gave = true; frames?.decoded?.incrementAndGet() }
                    try { codec.releaseOutputBuffer(index, info.size > 0) } catch (e: IllegalStateException) { frames?.errors?.incrementAndGet() }
                }
                override fun onError(codec: MediaCodec, e: MediaCodec.CodecException) { if (!gave) gaveNothing = true; codecError = true; frames?.errors?.incrementAndGet() }
                override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) {
                    if (onSize == null) return
                    fun dimension(key: String, start: String, end: String): Int =
                        if (format.containsKey(start) && format.containsKey(end)) format.getInteger(end) - format.getInteger(start) + 1
                        else format.getInteger(key)
                    val w = dimension(MediaFormat.KEY_WIDTH, "crop-left", "crop-right")
                    val h = dimension(MediaFormat.KEY_HEIGHT, "crop-top", "crop-bottom")
                    if (w > 0 && h > 0) onSize.invoke(w, h)
                }
            })
            c.configure(format, s, null, 0)
            if (frames != null) c.setOnFrameRenderedListener({ _, _, _ -> frames.rendered.incrementAndGet() }, null)
            c.start()
            inputs = free
            return c
        } catch (e: IOException) {
            noDecoder = true
        } catch (e: Exception) {
            // A surface the platform would not take, or a codec that would not start: this frame is lost, the next keyframe tries again.
        }
        made?.let { m ->
            try { m.release() } catch (e: Exception) {}
        }
        return null
    }

    private fun decodeLocked(annexB: ByteArray, key: Boolean, timestampUs: Long): DecodeResult {
        val s = surface ?: return DecodeResult.waiting
        if (codecError) {
            // The codec failed on its own thread: it is dropped, and a keyframe starts the next one.
            releaseLocked()
            if (!key) return DecodeResult.lost
        }
        val existing = codec
        val c: MediaCodec
        if (existing != null) {
            c = existing
        } else {
            if (!key) return DecodeResult.waiting
            c = startLocked(s) ?: return if (noDecoder) DecodeResult.unsupported else DecodeResult.lost
            codec = c
        }
        if (waitingForKey && !key) return DecodeResult.waiting
        return try {
            val index = inputs.poll(30, TimeUnit.MILLISECONDS)
            val buffer = index?.let { c.getInputBuffer(it) }
            if (index == null || buffer == null || buffer.capacity() < annexB.size) {
                if (index == null) counts?.noInput?.incrementAndGet()
                if (index != null) c.queueInputBuffer(index, 0, 0, timestampUs, 0)
                waitingForKey = true
                DecodeResult.lost
            } else {
                buffer.clear()
                buffer.put(annexB)
                c.queueInputBuffer(index, 0, annexB.size, timestampUs, if (key) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
                if (key) waitingForKey = false
                DecodeResult.shown
            }
        } catch (e: Exception) {
            releaseLocked()
            DecodeResult.lost
        }
    }
}

/** The longest side a decoded picture keeps: a larger one is read at a fraction of its size, so a huge viewport cannot fill the memory. */
private const val PICTURE_SIDE_MAX = 2048

/** One JPEG frame as a picture, decoded off the main thread; `null` when it isn't a picture. */
suspend fun decodeTabJpeg(data: ByteArray): TabPicture? = withContext(Dispatchers.Default) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > PICTURE_SIDE_MAX) sample *= 2
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    BitmapFactory.decodeByteArray(data, 0, data.size, options)?.let { TabPicture(it.asImageBitmap()) }
}
