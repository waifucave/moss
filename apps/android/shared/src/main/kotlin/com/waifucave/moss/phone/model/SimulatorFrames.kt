package com.waifucave.moss.phone.model

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer

/** The preview stream is a sequence of length-prefixed packets, independent of the phone link's chunk boundaries. */
internal class SimulatorFrames {
    data class Picture(val bytes: ByteArray, val key: Boolean, val jpeg: Boolean = false)
    private var packet = ByteArray(4096)
    private var used = 0
    private var sets = byteArrayOf()
    private var width = 4
    private var keyed = false

    fun add(data: ByteArray): List<Picture> {
        require(data.size <= 350_000 && used <= 16 * 1024 * 1024 + 4)
        if (used + data.size > packet.size) packet = packet.copyOf(maxOf(used + data.size, packet.size * 2))
        data.copyInto(packet, used)
        used += data.size
        val frames = mutableListOf<Picture>()
        val input = ByteBuffer.wrap(packet, 0, used)
        while (input.remaining() >= 4) {
            val length = input.getInt(input.position())
            require(length in 1..16 * 1024 * 1024)
            if (input.remaining() - 4 < length) break
            input.int
            val tag = input.get().toInt()
            val block = input.slice().apply { limit(length - 1) }
            input.position(input.position() + length - 1)
            val out = ByteArrayOutputStream()
            fun byte() = block.get().toInt() and 255
            fun unit(bytes: Int) {
                var size = 0
                repeat(bytes) { size = (size shl 8) or byte() }
                require(size in 1..block.remaining())
                out.write(byteArrayOf(0, 0, 0, 1))
                out.write(block.array(), block.arrayOffset() + block.position(), size)
                block.position(block.position() + size)
            }
            when (tag) {
                1 -> {
                    require(byte() == 1)
                    block.position(4)
                    width = 1 + (byte() and 3)
                    val sps = byte() and 31
                    require(sps > 0)
                    repeat(sps) { unit(2) }
                    val pps = byte()
                    require(pps > 0)
                    repeat(pps) { unit(2) }
                    sets = out.toByteArray()
                    keyed = false
                }
                2, 3 -> {
                    if (sets.isEmpty() || tag == 3 && !keyed) continue
                    if (tag == 2) out.write(sets)
                    while (block.hasRemaining()) unit(width)
                    frames += Picture(out.toByteArray(), tag == 2)
                    keyed = true
                }
                4 -> if (!keyed) {
                    val seed = ByteArray(block.remaining())
                    block.get(seed)
                    frames += Picture(seed, false, jpeg = true)
                }
                else -> error("Unknown preview frame")
            }
        }
        used = input.remaining()
        packet.copyInto(packet, 0, input.position(), input.limit())
        return frames
    }
}
