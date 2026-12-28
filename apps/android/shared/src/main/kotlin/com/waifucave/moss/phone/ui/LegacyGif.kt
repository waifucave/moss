package com.waifucave.moss.phone.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.Rect
import java.io.ByteArrayOutputStream
import java.io.DataInputStream

/**
 * Android 8 has no AnimatedImageDrawable. Read one GIF image block at a time,
 * letting BitmapFactory decode the palette, transparency, interlacing and LZW.
 * Keep just the canvas and the current frame, even for a long file.
 */
internal class LegacyGif(private val stream: DataInputStream, pixels: Int) {
    private fun read(n: Int) = ByteArray(n).also { stream.readFully(it) }
    private fun byte() = stream.readUnsignedByte()
    private fun ByteArray.at(n: Int) = this[n].toInt() and 255
    private fun ByteArray.word(n: Int) = at(n) + (at(n + 1) shl 8)
    private fun table(flags: Int) = if (flags and 128 == 0) 0 else 6 shl (flags and 7)
    private val header = read(13).also { require(gifBytes(it)) }
    private val palette = read(table(header.at(10)))
    private val width = header.word(6)
    private val height = header.word(8)
    private val sample = generateSequence(1) { it * 2 }.first { maxOf(width, height) <= it * pixels }
    private val canvas = Bitmap.createBitmap((width + sample - 1) / sample, (height + sample - 1) / sample, Bitmap.Config.ARGB_8888)
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    var repeats = 0
        private set

    private fun blocks(output: ByteArrayOutputStream? = null) {
        while (true) {
            val n = byte()
            output?.write(n)
            if (n == 0) return
            val part = read(n)
            if (output != null) {
                require(output.size() < 32 * 1024 * 1024)
                output.write(part)
            }
        }
    }

    /** The returned bitmap stays immutable while Compose draws it. */
    fun next(): Pair<Bitmap, Long>? {
        var control: ByteArray? = null
        while (true) when (byte()) {
            0x3b -> return null
            0x21 -> when (byte()) {
                0xf9 -> {
                    require(byte() == 4)
                    control = read(4)
                    require(byte() == 0)
                }
                0xff -> {
                    val app = String(read(byte()), Charsets.US_ASCII)
                    if (app == "NETSCAPE2.0" || app == "ANIMEXTS1.0") {
                        val loop = read(byte())
                        if (loop.size == 3 && loop.at(0) == 1) repeats = loop.word(1).let { if (it == 0) -1 else it }
                    }
                    blocks()
                }
                else -> blocks()
            }
            0x2c -> break
            else -> error("Invalid GIF block")
        }
        val descriptor = read(9)
        val x = descriptor.word(0)
        val y = descriptor.word(2)
        val w = descriptor.word(4)
        val h = descriptor.word(6)
        require(w > 0 && h > 0 && x + w <= width && y + h <= height)
        val to = Rect(x / sample, y / sample, (x + w + sample - 1) / sample, (y + h + sample - 1) / sample)
        val data = ByteArrayOutputStream()
        val local = header.copyOf()
        descriptor.copyInto(local, 6, 4, 8)
        descriptor.fill(0, 0, 4)
        data.write(local)
        data.write(palette)
        control?.let {
            data.write(byteArrayOf(0x21, 0xf9.toByte(), 4))
            data.write(it)
            data.write(0)
        }
        data.write(0x2c)
        data.write(descriptor)
        data.write(read(table(descriptor.at(8))))
        data.write(byte())
        blocks(data)
        data.write(0x3b)
        val raw = data.toByteArray()
        val frame = requireNotNull(BitmapFactory.decodeByteArray(raw, 0, raw.size, BitmapFactory.Options().apply { inSampleSize = sample }))
        val disposal = ((control?.at(0) ?: 0) shr 2) and 7
        // Restore previous leaves the persistent canvas untouched.
        val target = if (disposal == 3) requireNotNull(canvas.copy(Bitmap.Config.ARGB_8888, true)) else canvas
        Canvas(target).drawBitmap(frame, null, to, paint)
        val result = if (disposal == 3) target else requireNotNull(canvas.copy(Bitmap.Config.ARGB_8888, false))
        if (disposal == 2) Canvas(canvas).apply { clipRect(to); drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR) }
        val delay = (control?.word(1) ?: 0) * 10L
        return result to if (delay < 20) 100L else delay
    }
}
