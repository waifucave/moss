package com.waifucave.moss.phone.vm

import android.content.ContentResolver
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import com.waifucave.moss.phone.model.SlashCommands
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer

/**
 * What another app handed over with "Share": words, a link, pictures, files. It is data for the message box and nothing else: it
 * waits there unsent, chooses no setting and is no command. [to]: the shortcut the person picked in the share sheet, only ever looked up.
 */
class Handed(val text: String, val files: List<Uri> = emptyList(), val to: String? = null) {
    /** Its words as they stand in the box. At the box's start a line that would read as a command stands as a quote. */
    fun words(first: Boolean): String = if (first && SlashCommands.line(text) != null) "> $text" else text

    companion object {
        private const val MOST_TEXT = 100_000
        private const val MOST_FILES = 20

        /** Reads a SEND or SEND_MULTIPLE; `null`: nothing in it for the box. [own]: this app's package, whose files no other app hands it. */
        fun from(intent: Intent?, own: String): Handed? {
            if (intent == null || (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE)) return null
            // Another app's extras can hold what this one can't unpack: then nothing was handed over.
            return try {
                val said = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
                    ?: intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT)?.joinToString("\n")
                val text = (said?.takeIf { it.isNotBlank() } ?: intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty()).trim().take(MOST_TEXT)
                val uris = if (intent.action == Intent.ACTION_SEND) listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
                    else IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
                val files = uris.filter { it.scheme == ContentResolver.SCHEME_CONTENT && it.authority?.substringAfterLast('@')?.startsWith(own) == false }.distinct().take(MOST_FILES)
                if (text.isEmpty() && files.isEmpty()) null else Handed(text, files, intent.getStringExtra(Intent.EXTRA_SHORTCUT_ID))
            } catch (_: RuntimeException) { null }
        }
    }
}

/** A picture as the message box stages it: a JPEG, and a small one to show. */
class BoxPicture(val full: ByteArray, val small: ByteArray) {
    companion object {
        fun of(bmp: Bitmap): BoxPicture {
            val full = ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.JPEG, 85, it) }.toByteArray()
            val side = 168
            val thumb = Bitmap.createScaledBitmap(bmp, side, (side * bmp.height / bmp.width.coerceAtLeast(1)).coerceAtLeast(1), true)
            return BoxPicture(full, ByteArrayOutputStream().also { thumb.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray())
        }
    }
}

/** Reads what was handed over from the app that has it, away from the screen's thread. What can't be read is `null`. */
class HandedReader(private val resolver: ContentResolver) {
    /** `size` below 0: that app doesn't say. */
    class About(val name: String, val size: Long, val picture: Boolean)

    suspend fun about(uri: Uri): About = off {
        var name: String? = null; var size = -1L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                name = c.getString(0)
                if (!c.isNull(1)) size = c.getLong(1)
            }
        }
        About(clean(name) ?: clean(uri.lastPathSegment) ?: "File", size, resolver.getType(uri)?.startsWith("image/") == true)
    } ?: About("File", -1, false)

    /** Drawn no larger than a message needs, the right way up. `null` too when it is over [limit]. */
    suspend fun picture(uri: Uri, limit: Long): BoxPicture? {
        val data = bytes(uri, limit)?.takeIf { it.size <= limit } ?: return null
        return off { decoded(data)?.let(BoxPicture::of) }
    }

    /** At most one byte more than [limit]: then it is too big, whatever that app said of its size. */
    suspend fun bytes(uri: Uri, limit: Long): ByteArray? = off {
        resolver.openInputStream(uri)?.use { from ->
            val out = ByteArrayOutputStream()
            val piece = ByteArray(64 * 1024)
            while (out.size() <= limit) {
                val n = from.read(piece, 0, minOf(piece.size.toLong(), limit + 1 - out.size()).toInt())
                if (n < 0) break
                out.write(piece, 0, n)
            }
            out.toByteArray()
        }
    }

    private fun decoded(data: ByteArray): Bitmap? {
        if (Build.VERSION.SDK_INT >= 28) return ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(data))) { d, info, _ ->
            d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            d.setTargetSampleSize(sample(info.size.width, info.size.height))
        }
        val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(data, 0, data.size, size)
        if (size.outWidth <= 0) return null
        return BitmapFactory.decodeByteArray(data, 0, data.size, BitmapFactory.Options().apply { inSampleSize = sample(size.outWidth, size.outHeight) })
    }

    private suspend fun <T> off(read: () -> T): T? = withContext(Dispatchers.IO) {
        try { read() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
    }

    companion object {
        private const val LONGEST_SIDE = 4096
        internal fun sample(width: Int, height: Int): Int {
            var by = 1
            while (maxOf(width, height) / by > LONGEST_SIDE) by *= 2
            return by
        }
        private fun clean(name: String?): String? = name?.substringAfterLast('/')?.filterNot { it.isISOControl() }?.trim()?.take(200)?.takeIf { it.isNotEmpty() }
    }
}
