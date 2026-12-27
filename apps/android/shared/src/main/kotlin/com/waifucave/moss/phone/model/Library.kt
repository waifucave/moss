package com.waifucave.moss.phone.model

/** One piece of a file that is fetched. [next]: where the next one begins, null after the last. */
class FilePiece(val size: Long, val bytes: ByteArray, val next: Long?)

/** What names a file to the environment that hands it out: a reply's entry, one the person attached to their message, or one of the library's list. */
sealed interface FileAt {
    data class Reply(val session: String, val seq: Long, val n: Int) : FileAt
    data class Attached(val session: String, val seq: Long, val file: String) : FileAt
    data class Library(val id: String) : FileAt
}

/** One file of the library's list (`library.list`): what the person's bots, sessions and agents made and what was sent, over all their environments. */
data class LibraryItem(
    val id: String,
    val name: String,
    /** `page`, `document`, `sheet`, `slides`, `picture`, `video`, `sound` or `file`. */
    val kind: String = "file",
    val at: Long,
    val size: Long? = null,
    /** Where it lies; [off]: that environment can't be reached now, and the file is nowhere else. */
    val on: String,
    val off: Boolean = false,
    /** What it is of: a session's title or a bot's name. */
    val of: String? = null,
    /** The session it leads to, a chat or not; and the bot whose conversation or agent it is of. */
    val session: String? = null,
    val chat: Boolean = false,
    val bot: String? = null,
    val attached: Boolean = false,
    val own: Boolean = false,
    /** Its ids among the files the library keeps: only such a one is deleted here. */
    val kept: List<String> = emptyList(),
)
/** What of the library is asked for: words of a name, the engine's kinds (none: all), whose, one bot's by its id, and the order. */
data class LibraryAsk(val words: String = "", val kinds: List<String> = emptyList(), val by: By? = null, val bot: String? = null, val sort: Sort = Sort.newest,
    val session: String? = null, val computer: String? = null, val origin: String? = null) {
    /** From the bots' conversations and routines, from sessions and agents, or what the person sent and made. */
    enum class By(val title: String) { bots("From your bots"), sessions("From sessions"), person("Yours") }
    /** [asked]: as the engine names it; the newest first is its own. */
    enum class Sort(val title: String, val asked: String?) { newest("Newest first", null), oldest("Oldest first", "oldest"), byName("By name", "name") }
}
/** [asking]: the list is brought up to date meanwhile: asked again in a moment, it may have more. */
data class LibraryPage(val items: List<LibraryItem>, val next: String?, val asking: Boolean = false)

/** What the kept files take on [on]. [waiting]: so many lie only on another environment and are still being copied. */
data class LibrarySpace(val on: String, val bytes: Long, val waiting: Int)
