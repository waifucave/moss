package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.EnvironmentRefused
import com.waifucave.moss.phone.model.FileSaved
import com.waifucave.moss.phone.model.FileStamp
import com.waifucave.moss.phone.model.SessionFile
import com.waifucave.moss.phone.model.readStampedFile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async

/**
 * A text file of a session's folder that the person changes here: its words, whether they are saved, and what the environment said to the last save.
 * How the file ends its lines and what stands before its first word stay as they are.
 */
class FileEdit private constructor(private val client: EngineClient, val session: String, val path: String, file: SessionFile, words: Words) {
    private class Words(val text: String, val mark: Boolean, val windows: Boolean)

    private var saved by mutableStateOf(words.text)
    private var was: FileStamp? = file.stamp
    private var mark = words.mark
    private var windows = words.windows
    var value by mutableStateOf(TextFieldValue(words.text, TextRange(0)))
    var saving by mutableStateOf(false)
        private set
    /** The file on the environment isn't the one that was opened: nothing was written, and the person chooses. */
    var clash by mutableStateOf<FileSaved.Not?>(null)
    var failed by mutableStateOf(false)
        private set
    /** Why the environment didn't take the last save, in its own words. */
    var refused by mutableStateOf<String?>(null)
        private set
    /** No answer came in all that time: a card may still wait for the person. */
    var unanswered by mutableStateOf(false)
        private set
    /** A save goes on when its page is left: it may wait for a card, which stands in the session behind that page. */
    private val own by lazy { CoroutineScope(SupervisorJob() + Dispatchers.Main) }
    fun saveNow(replace: Boolean = false): Deferred<Boolean> = own.async { save(replace) }
    val dirty: Boolean get() = value.text != saved

    /** Saves the words as they are now; what is typed meanwhile stays unsaved. [replace]: over whatever is there, by the person's own choice. True once it is saved. */
    suspend fun save(replace: Boolean = false): Boolean {
        if (saving) return false
        val words = value.text
        val bytes = bytes(words)
        saving = true; failed = false; refused = null; unanswered = false; clash = null
        try {
            when (val said = client.saveSessionFile(session, path, bytes, if (replace) null else was)) {
                is FileSaved.Yes -> { saved = words; was = said.stamp; return true }
                is FileSaved.Not -> clash = said
                FileSaved.Unanswered -> unanswered = true
            }
        } catch (e: CancellationException) { throw e } catch (e: EnvironmentRefused) { refused = e.words } catch (_: Exception) { failed = true }
        finally { saving = false }
        return false
    }

    /** The environment's own version in place of the person's. */
    suspend fun reload() {
        if (saving) return
        saving = true; failed = false; refused = null; unanswered = false
        try {
            val file = client.readStampedFile(session, path)
            val words = read(file.bytes)
            if (words == null) failed = true
            else {
                saved = words.text; was = file.stamp; mark = words.mark; windows = words.windows
                value = TextFieldValue(words.text, TextRange(0)); clash = null
            }
        } catch (e: CancellationException) { throw e } catch (_: Exception) { failed = true }
        finally { saving = false }
    }

    private fun bytes(text: String) = ((if (mark) MARK else "") + if (windows) text.replace("\n", "\r\n") else text).encodeToByteArray()
    /** What was typed is too much for one save. */
    val tooLarge: Boolean get() = value.text.length > MOST / 3 && bytes(value.text).size > MOST

    companion object {
        /** The largest file the environment takes from a phone (`SESSION_SAVE_FILE_MAX_BYTES`). */
        const val MOST = 512 * 1024
        private const val MARK = "\uFEFF"

        /** Null for a file that is no text, or is too large to be saved from here. */
        fun of(client: EngineClient, session: String, path: String, file: SessionFile): FileEdit? = read(file.bytes)?.let { FileEdit(client, session, path, file, it) }

        private fun read(bytes: ByteArray): Words? {
            if (bytes.size > MOST || bytes.any { it == 0.toByte() }) return null
            val all = try { bytes.decodeToString(throwOnInvalidSequence = true) } catch (_: Exception) { return null }
            val text = all.removePrefix(MARK)
            // Only where every line ends so: one that ends some lines another way is shown and saved as it is.
            val windows = text.contains("\r\n") && !text.replace("\r\n", "").let { it.contains('\n') || it.contains('\r') }
            return Words(if (windows) text.replace("\r\n", "\n") else text, all.length != text.length, windows)
        }
    }
}
