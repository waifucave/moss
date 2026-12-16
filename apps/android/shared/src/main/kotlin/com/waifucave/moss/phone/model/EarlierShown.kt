package com.waifucave.moss.phone.model

/**
 * The seqs the computer shows records under that it set aside for the computer running a session, while they wait to be copied
 * there (the engine's `EARLIER_SHOWN_BASE`, 2^50): never a place in the log. A follow resumes from the log's own seq, and one of
 * these heard live that the conversation doesn't hold means its page is read again.
 */
object EarlierShown {
    const val BASE: Long = 1L shl 50
    fun isShown(seq: Long?): Boolean = seq != null && seq >= BASE
    /** The seq in a message's id (`<session>#<seq>`), when it has one. */
    fun seqOfMessage(id: String): Long? = id.substringAfterLast('#', "").toLongOrNull()
}
