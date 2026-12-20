package com.waifucave.moss.phone.vm

import androidx.compose.runtime.*
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.channels.Channel

/** Per paired environment. Holds request metadata, never input or a retry payload. */
class PrivateRequests(private val client: EngineClient) {
    var pending by mutableStateOf(emptyList<SecretPrompt>())
        private set
    private var revision = 0L
    private val sending = mutableSetOf<SecretPrompt>()
    private var saved = emptyMap<String, String>()

    suspend fun refresh() {
        val mine = ++revision
        val result = try { client.pendingSecrets() }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { emptyList() }
        if (mine == revision) pending = (result.filter { saved[it.bot] != it.request } + sending).distinct()
    }

    suspend fun run() = coroutineScope {
        val changes = Channel<EngineEvent>(Channel.CONFLATED)
        launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                client.events().collect { event ->
                    if (event is EngineEvent.SecretPromptsChanged || event is EngineEvent.HostChanged ||
                        event is EngineEvent.Connection || event is EngineEvent.EventsMissed) changes.send(event)
                }
            } finally { changes.close() }
        }
        try {
            refresh()
            for (event in changes) {
                if (event is EngineEvent.HostChanged || (event is EngineEvent.Connection && event.state != ConnectionState.Connected)) {
                    revision++
                    pending = emptyList()
                } else refresh()
            }
        } finally {
            revision++
            pending = emptyList()
            sending.clear()
        }
    }

    fun begin(prompt: SecretPrompt): Boolean = prompt in pending && sending.add(prompt)

    fun finish(prompt: SecretPrompt, confirmed: Boolean) {
        sending.remove(prompt)
        if (confirmed) {
            revision++
            saved = saved + (prompt.bot to prompt.request)
            pending = pending - prompt
        }
    }
}
