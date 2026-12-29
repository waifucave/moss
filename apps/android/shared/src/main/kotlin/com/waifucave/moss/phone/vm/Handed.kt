package com.waifucave.moss.phone.vm

import android.app.ActivityManager
import android.content.ContentResolver
import android.content.Context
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
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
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

/** Keep pictures that fit intact (including transparency and GIF frames). Only convert where needed. */
class BoxPicture(val full: ByteArray, val small: ByteArray) {
    companion object {
        // STAGE_IMAGE_MAX_BYTES and IMAGE_ATTACH_MAX_LONG_EDGE in the protocol.
        const val MAX_BYTES = 6_094_848
        const val LONG_EDGE = 1568
        const val THUMB = 168

        private fun Bitmap.fit(side: Int): Bitmap {
            val longest = maxOf(width, height)
            if (longest <= side) return this
            fun scaled(n: Int) = (n.toLong() * side / longest).toInt().coerceAtLeast(1)
            return Bitmap.createScaledBitmap(this, scaled(width), scaled(height), true)
        }

        /** Every pixel of [bmp], as good as the message's size allows. */
        fun whole(bmp: Bitmap): BoxPicture {
            for (quality in listOf(92, 85, 75, 60, 40)) {
                val full = ByteArrayOutputStream().also { check(bmp.compress(Bitmap.CompressFormat.JPEG, quality, it)) }
                if (full.size() <= MAX_BYTES) return of(bmp, full.toByteArray())
            }
            return of(bmp)
        }

        fun of(bmp: Bitmap, original: ByteArray? = null): BoxPicture {
            val full = original?.takeIf { it.size <= MAX_BYTES } ?: ByteArrayOutputStream().also {
                check(bmp.fit(LONG_EDGE).compress(Bitmap.CompressFormat.JPEG, 85, it) && it.size() <= MAX_BYTES)
            }.toByteArray()
            val small = ByteArrayOutputStream().also { check(bmp.fit(THUMB).compress(Bitmap.CompressFormat.PNG, 100, it)) }
            return BoxPicture(full, small.toByteArray())
        }
    }
}

/** Reads what was handed over from the app that has it, away from the screen's thread. What can't be read is `null`. */
class HandedReader(private val resolver: ContentResolver, /** The memory this phone has to spare, in bytes. */ private val spare: () -> Long = { Long.MAX_VALUE }) {
    constructor(context: Context) : this(context.contentResolver, { spareMemory(context) })
    /** `size` below 0: that app doesn't say. */
    class About(val name: String, val size: Long, val picture: Boolean)

    suspend fun about(uri: Uri): About = off {
        var name: String? = null; var size = -1L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { name = c.getString(it) }
                c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !c.isNull(it) }?.let { size = c.getLong(it) }
            }
        }
        About(clean(name) ?: clean(uri.lastPathSegment) ?: "File", size, resolver.getType(uri)?.startsWith("image/") == true)
    } ?: About("File", -1, false)

    /** Drawn no larger than a message needs, the right way up; [whole]: one that is too heavy as it is keeps its pixels, or as
     *  many as this phone has the memory for. `null` too when it is over [limit]. */
    suspend fun picture(uri: Uri, limit: Long, whole: Boolean = false): BoxPicture? {
        val data = bytes(uri, limit)?.takeIf { it.size <= limit } ?: return null
        return off {
            val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(data, 0, data.size, size)
            val original = data.takeIf { goesAsItIs(size.outMimeType, it.size) }
            if (original == null && whole) try {
                val by = roomy(size.outWidth, size.outHeight, spare())
                if (maxOf(size.outWidth, size.outHeight) / by > BoxPicture.LONG_EDGE) return@off decoded(data, size, 0, by)?.let(BoxPicture::whole)
            } catch (_: OutOfMemoryError) { /* More pixels than this phone can hold at once after all: as any other picture. */ }
            // When the original goes as it is, only decode enough pixels for the chip.
            val side = if (original != null) BoxPicture.THUMB else BoxPicture.LONG_EDGE
            decoded(data, size, side)?.let { BoxPicture.of(it, original) }
        }
    }

    /** At most one byte more than [limit]: then it is too big, whatever that app said of its size. */
    suspend fun bytes(uri: Uri, limit: Long, known: Long = -1): ByteArray? = off {
        val context = currentCoroutineContext()
        resolver.openInputStream(uri)?.use { from ->
            // A film with a known size normally fits in one allocation. Check the end even then.
            val pieces = ArrayList<ByteArray>()
            var total = 0
            while (total <= limit) {
                val want = if (total == 0 && known in 1..limit) known else minOf(64 * 1024L, limit + 1 - total)
                val piece = ByteArray(want.toInt())
                var used = 0
                while (used < piece.size) {
                    context.ensureActive()
                    val n = from.read(piece, used, minOf(64 * 1024, piece.size - used))
                    if (n < 0) break
                    if (n == 0) throw java.io.IOException()
                    used += n
                }
                total += used
                if (used != 0) pieces.add(if (used == piece.size) piece else piece.copyOf(used))
                if (used < piece.size) break
            }
            pieces.singleOrNull() ?: ByteArray(total).also { result ->
                var offset = 0
                for (piece in pieces) { piece.copyInto(result, offset); offset += piece.size }
            }
        }
    }

    private fun decoded(data: ByteArray, size: BitmapFactory.Options, side: Int, by: Int? = null): Bitmap? {
        if (Build.VERSION.SDK_INT >= 28) return ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(data))) { d, info, _ ->
            d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            d.setTargetSampleSize(by ?: sample(info.size.width, info.size.height, side * 2))
        }
        if (size.outWidth <= 0) return null
        val options = BitmapFactory.Options().apply { inSampleSize = by ?: sample(size.outWidth, size.outHeight, side * 2) }
        val bitmap = BitmapFactory.decodeByteArray(data, 0, data.size, options) ?: return null
        if (size.outMimeType != "image/jpeg") return bitmap
        val orientation = runCatching { data.inputStream().use {
            android.media.ExifInterface(it).getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, 1)
        } }.getOrDefault(1)
        val transform = android.graphics.Matrix()
        when (orientation) {
            2 -> transform.setScale(-1f, 1f)
            3 -> transform.setRotate(180f)
            4 -> transform.setScale(1f, -1f)
            5 -> { transform.setRotate(90f); transform.postScale(-1f, 1f) }
            6 -> transform.setRotate(90f)
            7 -> { transform.setRotate(270f); transform.postScale(-1f, 1f) }
            8 -> transform.setRotate(270f)
            else -> return bitmap
        }
        return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, transform, true)
    }

    private suspend fun <T> off(read: suspend () -> T): T? = withContext(Dispatchers.IO) {
        try { read() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
    }

    companion object {
        /** The kinds every environment can show a model. A Mac alone can turn a HEIC or a BMP into one: those are written again as JPEG. */
        private val originalTypes = setOf("image/jpeg", "image/png", "image/gif", "image/webp")
        internal fun goesAsItIs(type: String?, size: Int): Boolean = size <= BoxPicture.MAX_BYTES && type in originalTypes
        /** By how much a picture's sides are cut so that it takes no more than half of [spare]: a phone with less ends an app that asks for more. */
        internal fun roomy(width: Int, height: Int, spare: Long): Int {
            // Four bytes a pixel, and as much again where one is turned after it is read.
            val each = if (Build.VERSION.SDK_INT >= 28) 4L else 8L
            var by = 1
            while ((width / by).toLong() * (height / by) * each > spare / 2 && by < 64) by *= 2
            return by
        }
        private fun spareMemory(context: Context): Long = ActivityManager.MemoryInfo().also { context.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }.let { it.availMem - it.threshold }
        internal fun sample(width: Int, height: Int, longestSide: Int = 4096): Int {
            var by = 1
            while (maxOf(width, height) / by > longestSide) by *= 2
            return by
        }
        private fun clean(name: String?): String? = name?.substringAfterLast('/')?.filterNot { it.isISOControl() }?.trim()?.take(200)?.takeIf { it.isNotEmpty() }
    }
}

/** Where the camera app writes a photo for the message box: the app's cache, one file for each, gone once it is in the box. */
internal object TakenPhoto {
    private const val FOLDER = "taken"
    fun name() = "photo-" + java.util.UUID.randomUUID() + ".jpg"
    fun file(context: android.content.Context, name: String) = java.io.File(java.io.File(context.cacheDir, FOLDER), name)
    fun uri(context: android.content.Context, name: String): Uri {
        val file = file(context, name)
        file.parentFile?.mkdirs()
        // What a photo that never came back left behind.
        file.parentFile?.listFiles()?.forEach { if (it.lastModified() < System.currentTimeMillis() - 86_400_000L) it.delete() }
        return androidx.core.content.FileProvider.getUriForFile(context, context.packageName + ".replyfiles", file)
    }
}
