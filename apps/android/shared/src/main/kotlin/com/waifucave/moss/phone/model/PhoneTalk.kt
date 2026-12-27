package com.waifucave.moss.phone.model

/** The environment owns the conversation. The phone transfers only raw mono PCM in each direction. */
data class TalkReady(val on: Boolean, val available: Boolean)
class OpenTalk(val id: String, val rate: Int, val until: Long)
class TalkAudio(val pcm: ByteArray? = null, val cut: Boolean = false, val ended: Boolean = false)

interface PhoneTalk {
    suspend fun ready(): TalkReady
    suspend fun open(session: String): OpenTalk
    suspend fun read(id: String): TalkAudio
    suspend fun write(id: String, pcm: ByteArray)
    suspend fun end(id: String)

    companion object {
        const val RATE = 24_000
        const val FRAME_BYTES = RATE / 10 * 2
        const val MAX_BYTES = 24_000
    }
}
