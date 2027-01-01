package com.waifucave.moss.phone.vm

import androidx.compose.runtime.*
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.channels.Channel

/** Per paired environment. Holds request metadata, never input or a retry payload. */
class PrivateRequests(private val client: EngineClient) {
    var pending by mutableStateOf(emptyList<SecretPrompt>())
        private set
    /** The environment was asked over the link there is now, and answered. Until then a card stays, takes what is typed and sends nothing. */
    var reached by mutableStateOf(false)
        private set
    private var revision = 0L
    private val sending = mutableSetOf<SecretPrompt>()
    private var saved = emptyMap<String, String>()
    private var changes: Channel<Unit>? = null

    suspend fun refresh() {
        val mine = ++revision
        val result = try { client.pendingSecrets() }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { null }
        if (mine != revision) return
        reached = result != null
        // Without an answer nobody says that a request is over: its card stays as it was read.
        if (result != null) pending = (result.filter { saved[it.bot] != it.request } + sending).distinctBy { it.request }
    }

    /** Reads them again beside whatever else is heard ([run]). */
    fun ask() { changes?.trySend(Unit) }

    suspend fun run() = coroutineScope {
        val heard = Channel<Unit>(Channel.CONFLATED)
        changes = heard
        // (Kept beside the channel: of several changes it holds the last alone.)
        var otherHost = false
        var down = false
        launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                client.events().collect { event ->
                    when (event) {
                        is EngineEvent.HostChanged -> otherHost = true
                        is EngineEvent.Connection -> down = event.state != ConnectionState.Connected
                        is EngineEvent.SecretPromptsChanged, is EngineEvent.EventsMissed -> {}
                        else -> return@collect
                    }
                    heard.send(Unit)
                }
            } finally { heard.close() }
        }
        try {
            refresh()
            for (change in heard) {
                if (otherHost) { otherHost = false; revision++; reached = false; pending = emptyList() }
                if (down) { revision++; reached = false } else refresh()
                // No answer over a link that stands: nothing else would ask again.
                if (!reached && !down && pending.isNotEmpty()) launch { delay(2_000); heard.trySend(Unit) }
            }
        } finally {
            changes = null
            revision++
            reached = false
            pending = emptyList()
            sending.clear()
        }
    }

    fun begin(prompt: SecretPrompt): Boolean = reached && prompt in pending && sending.add(prompt)

    fun finish(prompt: SecretPrompt, confirmed: Boolean) {
        sending.remove(prompt)
        if (confirmed) {
            revision++
            saved = saved + (prompt.bot to prompt.request)
            pending = pending.filter { it.request != prompt.request }
        }
    }
}
