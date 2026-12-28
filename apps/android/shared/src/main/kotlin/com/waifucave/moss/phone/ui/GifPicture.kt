package com.waifucave.moss.phone.ui

import android.content.ContentResolver
import android.database.ContentObserver
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.painter.BitmapPainter
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ChatReplyFile
import com.waifucave.moss.phone.vm.Fetches
import com.waifucave.moss.phone.vm.LocalKeptFiles
import java.io.DataInputStream
import java.io.File
import java.nio.ByteBuffer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal val LocalGifFetch = staticCompositionLocalOf<(suspend (ChatReplyFile, ChatMessage) -> File?)?> { null }
internal val LocalGifMessage = staticCompositionLocalOf<ChatMessage?> { null }

internal sealed interface GifInput {
    class Bytes(val data: ByteArray) : GifInput
    class Disk(val file: File) : GifInput
    class Picked(val resolver: ContentResolver, val uri: Uri) : GifInput
}

internal fun isGif(name: String) = name.endsWith(".gif", ignoreCase = true)
internal fun gifBytes(bytes: ByteArray?) = bytes != null && bytes.size >= 6 &&
    (String(bytes, 0, 6, Charsets.US_ASCII) in setOf("GIF89a", "GIF87a"))

/** On Android 8 each pass starts with a fresh stream, never a list of decoded frames. */
internal suspend fun playLegacy(input: GifInput, pixels: Int, display: (ImageBitmap) -> Unit) = withContext(Dispatchers.IO) {
    var pass = 0
    do {
        val stream = when (input) {
            is GifInput.Bytes -> input.data.inputStream()
            is GifInput.Disk -> input.file.inputStream()
            is GifInput.Picked -> input.resolver.openInputStream(input.uri) ?: return@withContext
        }
        val again = DataInputStream(stream.buffered()).use { data ->
            val reader = LegacyGif(data, pixels.coerceAtMost(1600))
            var frames = 0
            while (true) {
                val (image, duration) = reader.next() ?: break
                display(image.asImageBitmap())
                frames++
                delay(duration)
            }
            frames > 1 && (reader.repeats < 0 || pass < reader.repeats)
        }
        pass++
    } while (again)
}

/** The system decodes subsequent frames on demand on its own thread. */
@androidx.annotation.RequiresApi(28)
internal fun gifPainter(input: GifInput, still: ImageBitmap, pixels: Int): GifPainter? {
    val source = when (input) {
        is GifInput.Bytes -> ImageDecoder.createSource(ByteBuffer.wrap(input.data))
        is GifInput.Disk -> ImageDecoder.createSource(input.file)
        is GifInput.Picked -> ImageDecoder.createSource(input.resolver, input.uri)
    }
    val drawable = ImageDecoder.decodeDrawable(source) { decoder, info, _ ->
        val longest = maxOf(info.size.width, info.size.height)
        if (longest > pixels) decoder.setTargetSampleSize((longest + pixels - 1) / pixels)
    }
    return (drawable as? AnimatedImageDrawable)?.let { GifPainter(still, it) }
}

internal class GifPainter(still: ImageBitmap, private val drawable: Drawable) : Painter(), Drawable.Callback {
    override val intrinsicSize = Size(still.width.toFloat(), still.height.toFloat())
    private val handler = Handler(Looper.getMainLooper())
    private var frame by mutableIntStateOf(0)
    fun begin() {
        drawable.callback = this
        (drawable as android.graphics.drawable.Animatable).start()
    }
    fun close() {
        (drawable as android.graphics.drawable.Animatable).stop()
        drawable.callback = null
        handler.removeCallbacksAndMessages(null)
    }
    override fun invalidateDrawable(who: Drawable) { frame++ }
    override fun scheduleDrawable(who: Drawable, what: Runnable, time: Long) { handler.postAtTime(what, time) }
    override fun unscheduleDrawable(who: Drawable, what: Runnable) { handler.removeCallbacks(what) }
    override fun DrawScope.onDraw() {
        @Suppress("UNUSED_VARIABLE") val invalidation = frame
        drawable.setBounds(0, 0, size.width.toInt(), size.height.toInt())
        drawable.draw(drawContext.canvas.nativeCanvas)
    }
}

@Composable
private fun motionAllowed(): Boolean {
    val resolver = LocalContext.current.contentResolver
    fun enabled() = Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) != 0f
    var on by remember(resolver) { mutableStateOf(enabled()) }
    DisposableEffect(resolver) {
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) { on = enabled() }
        }
        resolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
        on = enabled()
        onDispose { resolver.unregisterContentObserver(observer) }
    }
    return on && !LocalStill.current
}

@Composable
internal fun GifPicture(
    still: ImageBitmap?, label: String?, modifier: Modifier, scale: ContentScale, id: Any,
    full: Boolean = false, enabled: Boolean = true, pixels: Int = 1024, load: suspend () -> GifInput?,
) {
    var visible by remember(id) { mutableStateOf(false) }
    val shown = visible && enabled && (full || LocalFileZoom.current?.shown == null) && inFront()
    val active = shown && motionAllowed()
    val tracked = modifier.trackVisibility { visible = it }
    var poster by remember(id) { mutableStateOf<ImageBitmap?>(null) }
    val painter by produceState<Painter?>(null, id, shown, active) {
        value = null
        if (!shown || (!active && (still != null || poster != null))) return@produceState
        val input = load() ?: return@produceState
        val first = still ?: poster ?: withContext(Dispatchers.IO) {
            when (input) {
                is GifInput.Disk -> wholePicture(input.file, pixels)?.asImageBitmap()
                is GifInput.Bytes -> BitmapFactory.decodeByteArray(input.data, 0, input.data.size)?.asImageBitmap()
                is GifInput.Picked -> null
            }
        } ?: return@produceState
        if (still == null) poster = first
        if (active) {
            try {
                if (Build.VERSION.SDK_INT >= 28) value = withContext(Dispatchers.IO) { gifPainter(input, first, pixels) }
                else playLegacy(input, pixels) { value = BitmapPainter(it) }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { value = null }
        }
    }
    val playing = painter?.takeIf { active }
    val first = still ?: poster
    if (playing == null) {
        if (first != null) Image(first, label, tracked, contentScale = scale)
        else Box(tracked.aspectRatio(1.6f), contentAlignment = androidx.compose.ui.Alignment.Center) {
            androidx.compose.material3.Icon(MossIcon.Image.vector, label)
        }
    } else {
        if (playing is GifPainter) DisposableEffect(playing) { playing.begin(); onDispose { playing.close() } }
        Image(playing, label, tracked, contentScale = scale)
    }
}

@Composable
internal fun ReplyPicture(
    still: ImageBitmap?, label: String?, modifier: Modifier, file: ChatReplyFile, message: ChatMessage?,
    scale: ContentScale = ContentScale.Fit, small: ByteArray? = null,
) {
    val preview = file.preview
    if (!isGif(file.name) && preview?.startsWith("R0lGOD") != true && !gifBytes(small)) {
        if (still != null) Image(still, label, modifier, contentScale = scale)
        return
    }
    val kept = LocalKeptFiles.current
    val fetch = LocalGifFetch.current
    GifPicture(still, label, modifier, scale, file to message?.id, enabled = kept?.shut(file) != true) {
        when {
            small != null && gifBytes(small) -> GifInput.Bytes(small)
            preview != null && preview.startsWith("R0lGOD") -> runCatching { GifInput.Bytes(Base64.decode(preview, Base64.DEFAULT)) }.getOrNull()
            message == null || fetch == null -> null
            kept != null && (kept.size(file) ?: Long.MAX_VALUE) > Fetches.LARGE && file.file !in kept.here && kept.metered() -> null
            else -> fetch(file, message)?.let(GifInput::Disk)
        }
    }
}
