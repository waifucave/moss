package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.HostCalls
import kotlinx.coroutines.CancellationException

/** The apps' icons, asked for once from the environment that has the app. A failed or empty answer is asked again with the next card. */
class AppIcons(private val client: EngineClient) {
    private var held by mutableStateOf<Map<Pair<String, String>, ByteArray>>(emptyMap())
    private val asking = mutableSetOf<Pair<String, String>>()

    fun icon(computer: String?, row: String?): ByteArray? = if (computer == null || row == null) null else held[computer to row]

    suspend fun want(computer: String?, row: String?) {
        if (computer == null || row == null) return
        val key = computer to row
        if (key in held || !asking.add(key)) return
        try {
            client.host(HostCalls.appIcon(computer, row))?.let { held = held + (key to it) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) { // the card shows the app's letter
        } finally {
            asking.remove(key)
        }
    }
}
