package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.HostCalls
import com.waifucave.moss.phone.model.HostSettingsNotOffered
import com.waifucave.moss.phone.model.SettingsRefused
import kotlinx.coroutines.CancellationException

/**
 * What a bot should do, on the Instructions tab of its settings: read from the environment, changed here and saved whole.
 * Nothing is written before the text there now has been read, so no words are replaced unseen.
 */
class BotInstructionsModel(val bot: String, private val client: EngineClient, /** The environment the bot is on. */ val computer: String? = null) {
    var draft by mutableStateOf("")
    /** The text the environment holds; null until it is read. */
    var saved by mutableStateOf<String?>(null)
        private set
    var saving by mutableStateOf(false)
        private set
    var note by mutableStateOf<String?>(null)
        private set

    val changed: Boolean get() = saved?.let { it != draft } == true

    suspend fun load() {
        if (saved != null) return
        note = null
        try { client.host(HostCalls.instructions(bot)).let { saved = it; draft = it } }
        catch (e: CancellationException) { throw e }
        catch (e: HostSettingsNotOffered) { note = e.message }
        catch (e: SettingsRefused) { note = e.words }
        catch (_: Exception) { note = "Couldn't read them. Try again." }
    }

    /** Whether what is written here is what the environment holds now. A refusal keeps the words. */
    suspend fun save(): Boolean {
        if (!changed || saving) return !changed
        saving = true; note = null
        val text = draft
        try {
            kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) { client.host(HostCalls.setInstructions(bot, text)) }
            saved = text
            return !changed
        }
        catch (e: CancellationException) { throw e }
        catch (e: HostSettingsNotOffered) { note = e.message }
        catch (e: SettingsRefused) { note = e.words }
        catch (_: Exception) { note = "They weren't saved. Try again." }
        finally { saving = false }
        return false
    }
}
