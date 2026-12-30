package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.AccountCalls
import com.waifucave.moss.phone.model.FileStamp
import com.waifucave.moss.phone.model.SettingsFileSaved
import com.waifucave.moss.phone.model.SettingsRefused
import kotlinx.coroutines.CancellationException

/**
 * An environment's settings file as the person changes it here: its words, whether they are saved, and what the environment said to the last save.
 * The same rules as a session's file ([FileEdit]): nothing is written over unseen, and unsaved words are never dropped without a question.
 */
class SettingsFileEdit(private val client: EngineClient, val environment: String) {
    sealed class Problem {
        data object Unread : Problem()
        data object Unsaved : Problem()
        data object TooLong : Problem()
        data class Refused(val words: String) : Problem()
        data class Invalid(val why: String?) : Problem()
    }

    private var words by mutableStateOf(TextFieldValue(""))
    var value: TextFieldValue
        get() = words
        set(next) { if (next.text != words.text && problem != Problem.Unread) problem = null; words = next }
    var loaded by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    var problem by mutableStateOf<Problem?>(null)
        private set
    /** The file on the environment isn't the one that was opened: the person chooses. */
    var clash by mutableStateOf(false)
    /** How many keys the file holds back. */
    var hidden by mutableStateOf(0)
        private set
    private var saved by mutableStateOf("")
    private var was: FileStamp? = null

    val dirty: Boolean get() = loaded && value.text != saved
    val maySave: Boolean get() = dirty && !busy

    /** The file as it is now. What was typed and not saved is given up: asked before. */
    suspend fun load() {
        if (busy) return
        busy = true
        try {
            val file = client.host(AccountCalls.settingsFile(environment))
            saved = file.text; words = TextFieldValue(file.text, TextRange(0)); was = file.stamp; hidden = file.hidden
            loaded = true; problem = null; clash = false
        } catch (e: CancellationException) { throw e } catch (e: SettingsRefused) { problem = Problem.Refused(e.words) }
        catch (_: Exception) { problem = if (loaded) Problem.Unsaved else Problem.Unread }
        finally { busy = false }
    }

    /** [replace]: over whatever is there, by the person's own choice. */
    suspend fun save(replace: Boolean = false): Boolean {
        if (!loaded || busy) return false
        val going = value.text
        if (going.encodeToByteArray().size > MOST) { problem = Problem.TooLong; return false }
        busy = true; clash = false
        try {
            when (val said = client.host(AccountCalls.saveSettingsFile(environment, going, if (replace) null else was))) {
                is SettingsFileSaved.Yes -> { was = said.stamp; saved = going; problem = null; return true }
                SettingsFileSaved.Changed -> clash = true
                is SettingsFileSaved.Invalid -> problem = Problem.Invalid(said.why)
            }
        } catch (e: CancellationException) { throw e } catch (e: SettingsRefused) { problem = Problem.Refused(e.words) }
        catch (_: Exception) { problem = Problem.Unsaved }
        finally { busy = false }
        return false
    }

    /** The largest file the environment takes (`SETTINGS_FILE_MAX`), in its UTF-8 bytes. */
    companion object { const val MOST = 262_144 }
}
