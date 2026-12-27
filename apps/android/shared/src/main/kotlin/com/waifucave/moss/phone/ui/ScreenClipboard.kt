package com.waifucave.moss.phone.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import androidx.core.content.FileProvider
import androidx.core.text.HtmlCompat
import com.waifucave.moss.phone.model.ScreenClip
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** The phone's clipboard, for a watched screen. It is read only in the answer to the person's own Paste, and nothing here asks what is on it otherwise. */
object ScreenClipboard {
    /** The longest side of a picture that isn't PNG already: a photo made PNG at its own size is over what is carried. */
    private const val SIDE_MAX = 2048
    private val PNG_HEAD = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    /** The most of a file that is read. */
    private const val READ_MAX = 64 * 1024 * 1024

    /** What is on it now, taken at the press; [clip] then reads it. */
    fun now(context: Context): ClipData? = context.getSystemService(ClipboardManager::class.java)?.primaryClip

    /** What a paste brought. Text wins over a picture: a program that copies both means the text. */
    suspend fun clip(context: Context, data: ClipData?): ScreenClip? {
        val items = (0 until (data?.itemCount ?: 0)).map { data!!.getItemAt(it) }
        for (i in items) {
            val text = i.text?.toString() ?: i.htmlText?.let { HtmlCompat.fromHtml(it, HtmlCompat.FROM_HTML_MODE_LEGACY).toString() }
            if (!text.isNullOrEmpty()) return ScreenClip.Text(text)
        }
        return withContext(Dispatchers.IO) {
            items.firstNotNullOfOrNull { i ->
                val uri = i.uri ?: return@firstNotNullOfOrNull null
                if (uri.scheme == "http" || uri.scheme == "https") return@firstNotNullOfOrNull ScreenClip.Text(uri.toString())
                try { picture(context, uri) } catch (e: Exception) { null }
            }
        }
    }

    private fun picture(context: Context, uri: Uri): ScreenClip? {
        // A file of a kind the phone doesn't know may still be a picture: what is in it decides.
        val type = context.contentResolver.getType(uri)
        if (type != null && type != "application/octet-stream" && !type.startsWith("image/")) return null
        val raw = context.contentResolver.openInputStream(uri)?.use { s ->
            val out = ByteArrayOutputStream()
            val part = ByteArray(64 * 1024)
            while (true) {
                val n = s.read(part)
                if (n < 0) break
                out.write(part, 0, n)
                if (out.size() > READ_MAX) return null
            }
            out.toByteArray()
        } ?: return null
        return (if (isPng(raw)) raw else png(raw))?.let { ScreenClip.Picture(it) }
    }

    private fun isPng(raw: ByteArray): Boolean = PNG_HEAD.indices.all { it < raw.size && raw[it] == PNG_HEAD[it] }

    /** A photo as PNG, no side longer than [SIDE_MAX]; upright from Android 9 on. */
    fun png(raw: ByteArray): ByteArray? {
        fun scaled(w: Int, h: Int): Pair<Int, Int> { val k = min(1.0, SIDE_MAX.toDouble() / max(w, h)); return max(1, (w * k).roundToInt()) to max(1, (h * k).roundToInt()) }
        val bitmap = if (Build.VERSION.SDK_INT >= 28) {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(raw))) { d, about, _ ->
                val (w, h) = scaled(about.size.width, about.size.height)
                d.setTargetSize(w, h)
                d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }
        } else {
            val whole = BitmapFactory.decodeByteArray(raw, 0, raw.size) ?: return null
            val (w, h) = scaled(whole.width, whole.height)
            if (w == whole.width) whole else Bitmap.createScaledBitmap(whole, w, h, true)
        }
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    /** What the person copied there, on his clipboard here. True when the phone shows by itself that something was copied. */
    suspend fun put(context: Context, clip: ScreenClip): Boolean {
        val data = when (clip) {
            is ScreenClip.Text -> ClipData.newPlainText(phoneText("Copied"), clip.text)
            is ScreenClip.Picture -> withContext(Dispatchers.IO) {
                // Read by the app it is pasted in, with a grant for that alone; one is kept, the last.
                val file = File(File(context.cacheDir, "reply-files/copied").apply { mkdirs() }, "Picture.png")
                file.writeBytes(clip.png)
                ClipData.newUri(context.contentResolver, phoneText("Picture"), FileProvider.getUriForFile(context, context.packageName + ".replyfiles", file))
            }
        }
        context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(data)
        return Build.VERSION.SDK_INT >= 33
    }
}
