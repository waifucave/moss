package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import java.util.UUID

/** The message to every session of a project. Leaving the page doesn't end its sending, and another try of the same words is the same message. */
class ProjectMessage {
    /** What came of it: how many have it, and who didn't answer for it (their names). */
    data class Delivery(val told: Long, val missed: List<String>)

    private var messageID = UUID.randomUUID().toString()
    private var written by mutableStateOf("")
    var words: String
        get() = written
        set(value) {
            if (value == written) return
            written = value
            messageID = UUID.randomUUID().toString()
            unconfirmed = false
            refusal = null
            report = null
        }
    var sending by mutableStateOf(false)
        private set
    var refusal by mutableStateOf<String?>(null)
        private set
    var unconfirmed by mutableStateOf(false)
        private set
    var report by mutableStateOf<Delivery?>(null)
        private set
    val canSend: Boolean get() = !sending && words.isNotBlank()

    suspend fun send(tell: suspend (String, String) -> Delivery) {
        if (!canSend) return
        sending = true
        refusal = null
        val sent = messageID
        try {
            val delivery = tell(words, sent)
            if (sent != messageID) return
            // One of them can stay silent though the project itself answered: the words stay for it, under the same id.
            if (delivery.missed.isEmpty()) words = ""
            unconfirmed = delivery.missed.isNotEmpty()
            report = delivery
        } catch (e: com.waifucave.moss.phone.model.EnvironmentRefused) {
            if (sent == messageID) { refusal = e.words; unconfirmed = false }
        } catch (e: CancellationException) {
            if (sent == messageID) unconfirmed = true
            throw e
        } catch (_: Exception) { if (sent == messageID) unconfirmed = true }
        finally { sending = false }
    }
}
