package com.waifucave.moss.phone.vm

import com.waifucave.moss.phone.model.PhoneTalk
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest

internal interface TalkSound {
    fun begin()
    suspend fun capture(consume: suspend (ByteArray) -> Unit)
    suspend fun play(pcm: ByteArray)
    fun flush()
    fun close()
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
                    try {
                        while (isActive) {
                            val chunk = link.read(talk.id)
                            ensureActive()
                            if (chunk.cut) sound.flush()
                            if (chunk.ended) break
                            chunk.pcm?.takeIf { it.isNotEmpty() }?.let { sound.play(it) }
                        }
                    } finally { microphone.cancel() }
                }
            }
        } finally {
            connected.value = false
            try { sound.close() } finally {
                withContext(NonCancellable) { runCatching { link.end(talk.id) } }
            }
        }
    }
}
