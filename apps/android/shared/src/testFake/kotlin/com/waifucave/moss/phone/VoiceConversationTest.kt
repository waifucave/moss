package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.TalkSound
import com.waifucave.moss.phone.vm.VoiceConversation
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class VoiceConversationTest {
    private class Sound : TalkSound {
        val microphone = Channel<ByteArray>(Channel.UNLIMITED)
        val heard = mutableListOf<String>()
        var capturing = false
        override fun begin() { heard.add("begin") }
        override suspend fun capture(consume: suspend (ByteArray) -> Unit) {
            capturing = true
            try { while (true) consume(microphone.receive()) }
            finally { capturing = false }
        }
        var stallFirst = false
        override suspend fun play(pcm: ByteArray) {
            heard.add("play " + pcm.size)
            if (stallFirst) {
                stallFirst = false
                try { awaitCancellation() } finally { heard.add("cancel") }
            }
        }
        override fun flush() { heard.add("flush") }
        override fun close() { heard.add("close") }
    }

    private class Link : PhoneTalk {
        val input = Channel<TalkAudio>(Channel.UNLIMITED)
        val written = mutableListOf<Int>()
        var starts = 0
        var ends = 0
        var sending = false
        var refuse = false
        override suspend fun ready() = TalkReady(true, true)
        override suspend fun open(session: String): OpenTalk {
            starts++
            return OpenTalk("one", PhoneTalk.RATE, 10000)
        }
        override suspend fun read(id: String) = input.receive()
        override suspend fun write(id: String, pcm: ByteArray) {
            check(!sending)
            sending = true
            try {
                yield()
                check(!refuse)
                written.add(pcm.size)
            } finally { sending = false }
        }
        override suspend fun end(id: String) { assertEquals("one", id); ends++ }
    }

    @Test fun onlyEnginesAdvertisingTheTalkFeatureOfferReadiness() {
        assertTrue(PhoneControls(setOf("talk")).offersTalk)
        assertTrue(PhoneControls(setOf("voice")).offersTalk)
        assertFalse(PhoneControls(setOf("terminals", "private")).offersTalk)
        assertFalse(PhoneControls().offersTalk)
    }

    @Test fun muteReleasesInputAndPlaybackCutsBeforeTheNextFrame() = runTest {
        val link = Link()
        val sound = Sound()
        val talk = VoiceConversation(link, sound) { 0 }
        val job = launch { talk.run("c1") }
        runCurrent()
        assertTrue(sound.capturing)
        assertEquals(4800, PhoneTalk.FRAME_BYTES)
        repeat(2) { sound.microphone.send(ByteArray(PhoneTalk.FRAME_BYTES)) }
        runCurrent()
        assertEquals(listOf(4800, 4800), link.written)
        talk.muted.value = true
        runCurrent()
        assertFalse(sound.capturing)
        link.input.send(TalkAudio())
        link.input.send(TalkAudio(ByteArray(200), cut = true))
        runCurrent()
        assertEquals(listOf("begin", "flush", "play 200"), sound.heard)
        talk.muted.value = false
        runCurrent()
        assertTrue(sound.capturing)
        link.input.send(TalkAudio(ended = true))
        job.join()
        assertFalse(sound.capturing)
        assertFalse(talk.connected.value)
        assertEquals("close", sound.heard.last())
        assertEquals(1, link.ends)
    }

    @Test fun speakingOverABotCancelsTheCurrentWriteAndDropsItsQueuedAnswer() = runTest {
        val link = Link()
        val sound = Sound().apply { stallFirst = true }
        val call = VoiceConversation(link, sound) { 0 }
        val job = launch { call.run("s_alpha") }
        link.input.send(TalkAudio(ByteArray(400)))
        link.input.send(TalkAudio(ByteArray(600)))
        runCurrent()
        sound.microphone.send(ByteArray(PhoneTalk.FRAME_BYTES))
        runCurrent()
        assertEquals(listOf(PhoneTalk.FRAME_BYTES), link.written)
        link.input.send(TalkAudio(ByteArray(200), cut = true))
        runCurrent()
        assertEquals(listOf("begin", "play 400", "cancel", "flush", "play 200"), sound.heard)
        link.input.send(TalkAudio(ended = true))
        job.join()
        assertEquals(1, link.ends)
    }

    @Test fun leavingOrLosingEitherDirectionEndsBothWithoutReopening() = runTest {
        for (why in listOf("dismiss", "read", "write")) {
            val link = Link()
            val sound = Sound()
            val talk = VoiceConversation(link, sound) { 0 }
            var failed = false
            val job = launch {
                try { talk.run("c1") }
                catch (e: CancellationException) { throw e }
                catch (_: IllegalStateException) { failed = true }
            }
            runCurrent()
            when (why) {
                "dismiss" -> job.cancel()
                "read" -> link.input.close(IllegalStateException())
                "write" -> { link.refuse = true; sound.microphone.send(ByteArray(4800)) }
            }
            job.join()
            assertEquals(why != "dismiss", failed)
            assertFalse(sound.capturing)
            assertEquals("close", sound.heard.last())
            assertEquals(1, link.starts)
            assertEquals(1, link.ends)
        }
    }
}
