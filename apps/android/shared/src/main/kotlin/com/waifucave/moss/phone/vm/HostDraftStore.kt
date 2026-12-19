package com.waifucave.moss.phone.vm

/**
 * Unsent conversation drafts kept in memory per `(hostID, sessionID)` so switching hosts keeps each host's drafts
 * separate without writing message text to disk.
 */
class HostDraftStore {
    private val drafts = HashMap<String, String>()

    private fun key(hostID: String, sessionID: String) = "$hostID\u0000$sessionID"

    fun draft(hostID: String, sessionID: String): String = drafts[key(hostID, sessionID)] ?: ""

    fun setDraft(text: String, hostID: String, sessionID: String) {
        val k = key(hostID, sessionID)
        if (text.isEmpty()) drafts.remove(k) else drafts[k] = text
    }

    fun clear(hostID: String) {
        val prefix = "$hostID\u0000"
        drafts.keys.removeAll { it.startsWith(prefix) }
    }

    fun clearAll() {
        drafts.clear()
    }
}
