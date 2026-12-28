package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.SimulatorFrames
import org.junit.Assert.*
import org.junit.Test

class SimulatorFramesTest {
    @Test fun fragmentedAvccProducesTheSameKeyframeAsTheAppleClient() {
        val frames = SimulatorFrames()
        val config = byteArrayOf(1, 100, 0, 30, -1, -31, 0, 2, 103, 1, 1, 0, 2, 104, 2)
        assertTrue(frames.add(byteArrayOf(0, 0, 0)).isEmpty())
        assertTrue(frames.add(byteArrayOf(16, 1) + config + byteArrayOf(0, 0, 0, 7, 2, 0)).isEmpty())
        val result = frames.add(byteArrayOf(0, 0, 2, 101, 3)).single()
        assertTrue(result.key)
        assertArrayEquals(byteArrayOf(0, 0, 0, 1, 103, 1, 0, 0, 0, 1, 104, 2, 0, 0, 0, 1, 101, 3), result.bytes)
        assertTrue(runCatching { frames.add(byteArrayOf(-1, -1, -1, -1)) }.isFailure)
    }
}
