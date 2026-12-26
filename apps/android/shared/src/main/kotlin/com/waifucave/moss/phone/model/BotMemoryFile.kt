package com.waifucave.moss.phone.model

/** One file of what a bot remembers (`memory.list`): its place in the bot's memory, and when it last changed. */
data class BotMemoryFile(val path: String, val at: Long) {
    /** As the person reads it: its name without folder and ending. */
    val name: String get() = path.substringAfterLast('/').removeSuffix(".md").replace('-', ' ').replace('_', ' ').trim().ifEmpty { path }
        .let { if (it == "MEMORY") "Memory" else it.replaceFirstChar(Char::uppercase) }
}
