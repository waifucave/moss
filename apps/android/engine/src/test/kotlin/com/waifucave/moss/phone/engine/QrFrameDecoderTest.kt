package com.waifucave.moss.phone.engine

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.waifucave.moss.phone.ui.QrFrameDecoder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The pairing screen's QR decoder, on frames shaped like the camera's: a brightness (Y) plane whose rows are wider than the
 * picture. The codes are made here by ZXing's writer from dummy text shaped like a pairing code (`<name>:<version>:<base64url>`).
 */
class QrFrameDecoderTest {
    private val dummyCode = "moss-pair:1:" + (0 until 160).map { "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[(it * 7 + 3) % 64] }.joinToString("")

    /** A frame: [rows] rows of [stride] bytes, the picture in the first [width] bytes of each, and a junk byte after them. */
    private class Frame(val luma: ByteArray, val width: Int, val height: Int, val stride: Int)

    private fun frame(text: String, module: Int = 4, pad: Int = 24, margin: Int = 60, light: Boolean = false): Frame {
        val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 0))
        val side = m.width * module
        val width = side + 2 * margin
        val height = side + 2 * margin
        val stride = width + pad
        val bg = if (light) 0x10 else 0xF0
        val fg = if (light) 0xF0 else 0x10
        val luma = ByteArray(stride * height) { 0x7F.toByte() }
        for (y in 0 until height) for (x in 0 until width) {
            val mx = (x - margin).floorDiv(module)
            val my = (y - margin).floorDiv(module)
            val dark = mx in 0 until m.width && my in 0 until m.height && m.get(mx, my)
            luma[y * stride + x] = (if (dark) fg else bg).toByte()
        }
        return Frame(luma, width, height, stride)
    }

    /** The frame turned a quarter turn clockwise, its rows padded again. */
    private fun rotated(f: Frame, pad: Int = 40): Frame {
        val width = f.height
        val height = f.width
        val stride = width + pad
        val luma = ByteArray(stride * height) { 0x7F.toByte() }
        for (y in 0 until f.height) for (x in 0 until f.width) luma[x * stride + (f.height - 1 - y)] = f.luma[y * f.stride + x]
        return Frame(luma, width, height, stride)
    }

    private fun decode(f: Frame) = QrFrameDecoder.decode(f.luma, f.width, f.height, f.stride)

    @Test
    fun aCodeInAFrameWithPaddedRowsDecodesToTheSameText() {
        val f = frame(dummyCode)
        assertEquals("a frame wider in memory than in the picture", true, f.stride > f.width)
        assertEquals(dummyCode, decode(f))
    }

    @Test
    fun theSameCodeTurnedAQuarterTurnDecodesToTheSameText() {
        assertEquals(dummyCode, decode(rotated(frame(dummyCode))))
    }

    @Test
    fun theSameCodeTurnedHalfAndThreeQuartersDecodesToo() {
        val half = rotated(rotated(frame(dummyCode)))
        assertEquals(dummyCode, decode(half))
        assertEquals(dummyCode, decode(rotated(half)))
    }

    @Test
    fun aLightCodeOnADarkGroundDecodes() {
        assertEquals(dummyCode, decode(frame(dummyCode, light = true)))
    }

    @Test
    fun aFrameWithNoCodeGivesNull() {
        val width = 320
        val height = 240
        val stride = 352
        val plain = ByteArray(stride * height) { 0x90.toByte() }
        assertNull(QrFrameDecoder.decode(plain, width, height, stride))
        // Some texture, but no code.
        val noisy = ByteArray(stride * height) { ((it * 31) % 251).toByte() }
        assertNull(QrFrameDecoder.decode(noisy, width, height, stride))
    }

    @Test
    fun aFrameShorterThanItsSizeGivesNullRatherThanFailing() {
        assertNull(QrFrameDecoder.decode(ByteArray(10), 320, 240, 352))
    }
}
