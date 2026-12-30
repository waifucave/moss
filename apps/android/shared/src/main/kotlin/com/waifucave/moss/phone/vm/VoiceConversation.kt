package com.waifucave.moss.phone.vm

import com.waifucave.moss.phone.model.PhoneTalk
import com.waifucave.moss.phone.model.VoiceLevels
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest

internal interface TalkSound {
    fun begin()
    suspend fun capture(consume: suspend (ByteArray) -> Unit)
    suspend fun play(pcm: ByteArray)
    fun flush()
    fun close()
    /** How many seconds of sound wait before what is played next. */
    fun ahead(): Double = 0.0
}

/** One press, one session, one connection. The pending read and the microphone have the same lifetime. */
internal class VoiceConversation(private val link: PhoneTalk, private val sound: TalkSound, private val now: () -> Long = System::currentTimeMillis) {
    val muted = MutableStateFlow(false)
    val connected = MutableStateFlow(false)

    suspend fun run(session: String) {
        currentCoroutineContext().ensureActive()
        // If a sheet is dismissed during open, still collect the ID to end that very talk.
        val talk = withContext(NonCancellable) { link.open(session) }
        try {
            currentCoroutineContext().ensureActive()
            check(talk.rate == PhoneTalk.RATE)
            val remaining = talk.until - now()
            if (remaining <= 0) return
            withTimeoutOrNull(remaining) {
                sound.begin()
                connected.value = true
                coroutineScope {
                    val microphone = launch {
                        muted.collectLatest { quiet ->
                            if (!quiet) sound.capture { bytes ->
                                ensureActive()
                                if (!muted.value) link.write(talk.id, bytes)
                            }
                        }
                    }
                    // A non-blocking AudioTrack write may still take half a second to drain.
                    // Keep reading cuts during that time. The reader and player share the UI
                    // dispatcher; cancel the old writer before flushing the device.
                    val queue = Channel<ByteArray>(64)
                    var queued = 0
                    fun playQueue() = launch {
                        for (pcm in queue) {
                            // (For who moves a mouth to it.)
                            if (VoiceLevels.heard) VoiceLevels.say(session, VoiceLevels.measure(pcm, PhoneTalk.RATE, sound.ahead()))
                            sound.play(pcm)
                            queued -= pcm.size
                        }
                    }
                    var player = playQueue()
                    try {
                        while (isActive) {
                            val chunk = link.read(talk.id)
                            ensureActive()
                            if (chunk.ended) break
                            val pcm = chunk.pcm?.takeIf { it.isNotEmpty() }
                            if (chunk.cut || queued + (pcm?.size ?: 0) > PhoneTalk.MAX_BYTES * 4) {
                                player.cancelAndJoin()
                                while (queue.tryReceive().isSuccess) { /* discard the old answer */ }
                                queued = 0
                                sound.flush()
                                VoiceLevels.say(session, emptyList(), cut = true)
                                player = playQueue()
                            }
                            if (pcm != null) {
                                queued += pcm.size
                                queue.send(pcm)
                            }
                        }
                    } finally {
                        microphone.cancel()
                        player.cancel()
                        queue.cancel()
                    }
                }
            }
        } finally {
            connected.value = false
            VoiceLevels.say(session, emptyList(), cut = true)
            try { sound.close() } finally {
                withContext(NonCancellable) { runCatching { link.end(talk.id) } }
            }
        }
    }
}
