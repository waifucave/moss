package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.client.EngineClient
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

sealed interface SessionEdit {
    data class Title(val value: String) : SessionEdit {
        init { require(value.isNotBlank() && value.length <= 200) }
    }
    data class Label(val value: String?) : SessionEdit
    data class Transcript(val value: String) : SessionEdit
    data object Unread : SessionEdit
    data class Pinned(val value: Boolean) : SessionEdit
    data class Archived(val value: Boolean) : SessionEdit
    /** Under another session in the list, or (none) at the top level. */
    data class Under(val session: String?) : SessionEdit
}

fun SessionRow.edited(edit: SessionEdit) = when (edit) {
    is SessionEdit.Title -> copy(title = edit.value.trim())
    is SessionEdit.Label, is SessionEdit.Transcript, SessionEdit.Unread -> this
    is SessionEdit.Pinned -> copy(pinned = edit.value)
    is SessionEdit.Archived -> copy(archived = edit.value)
    is SessionEdit.Under -> copy(placed = true, under = edit.session, pinned = pinned && edit.session == null)
}

/** One session's own switches: its environment stays awake for it, and which connectors it may use. */
data class SessionPage(val id: String, val name: String)
data class SessionConnector(val id: String, val name: String, val on: Boolean, val signIn: Boolean = false, val pages: List<SessionPage> = emptyList())
data class SessionOptions(val awake: Boolean, val connectors: List<SessionConnector>)
sealed interface SessionOption {
    data class Awake(val on: Boolean) : SessionOption
    data class Connector(val id: String, val on: Boolean) : SessionOption
}

data class PatchLine(val kind: String, val text: String, val old: Long? = null, val new: Long? = null)
data class FileChange(val path: String, val status: String, val added: Int, val removed: Int,
    val lines: List<PatchLine>, val from: String? = null, val binary: Boolean = false, val tooLarge: Boolean = false,
    val mark: String? = null, val seen: Boolean = false, val sourcePath: String = path)
data class SessionChanges(val files: List<FileChange>, val notice: String? = null,
    val base: String? = null, val bases: List<String> = emptyList(), val target: String? = null, val targets: List<String> = emptyList())
data class FolderItem(val name: String, val folder: Boolean)
class SessionFilePage(val entries: List<FolderItem>? = null, val data: ByteArray? = null, val next: Long? = null,
                      val size: Long? = null, val modified: Long? = null)

fun childPath(path: String, name: String): String {
    require(name.isNotEmpty() && name != "." && name != ".." && name.none { it == '/' || it == '\\' || it == '\u0000' })
    return (if (path.isEmpty()) name else "$path/$name").also { require(it.length <= 4096) }
}

class PreviewTooLarge : Exception()

/** How a file stood when it was read or saved: a later one of another size or time isn't the same. */
data class FileStamp(val size: Long, val modified: Long)
class SessionFile(val bytes: ByteArray, val stamp: FileStamp)
/** What the environment said to a save. */
sealed interface FileSaved {
    data class Yes(val stamp: FileStamp) : FileSaved
    /** Nothing was written: the file changed since it was opened, or ([gone]) isn't there any more. */
    data class Not(val gone: Boolean) : FileSaved
    /** The time for an answer ran out: it may still wait for the person's answer to a card, and be saved after it. */
    data object Unanswered : FileSaved
}

suspend fun EngineClient.readSessionFile(id: String, path: String): ByteArray = readStampedFile(id, path).bytes

/** Keep only one file in memory. Refuse mixed revisions and non-advancing reads. */
suspend fun EngineClient.readStampedFile(id: String, path: String): SessionFile {
    var bytes: ByteArray? = null
    var stamp: Long? = null
    var offset = 0
    while (true) {
        currentCoroutineContext().ensureActive()
        val page = sessionFiles(id, path, offset.toLong())
        val size = requireNotNull(page.size)
        if (size > 32L * 1024 * 1024) throw PreviewTooLarge()
        val chunk = requireNotNull(page.data)
        val modified = requireNotNull(page.modified)
        require(size >= offset && chunk.size <= size - offset && (stamp == null || stamp == modified))
        stamp = modified
        val target = bytes ?: ByteArray(size.toInt()).also { bytes = it }
        require(target.size.toLong() == size)
        chunk.copyInto(target, offset)
        offset += chunk.size
        if (page.next == null) {
            require(offset == target.size)
            return SessionFile(target, FileStamp(size, modified))
        }
        require(chunk.isNotEmpty() && page.next == offset.toLong() && offset < target.size)
    }
}
