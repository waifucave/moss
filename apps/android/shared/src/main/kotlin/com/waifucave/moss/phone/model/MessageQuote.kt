package com.waifucave.moss.phone.model

/** The quote travels as ordinary Markdown, so the computer and older clients can read it too. */
object MessageQuote {
    const val LIMIT = 180
    fun excerpt(text: String): String {
        val content = split(text).second
        return content.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }
            .take(LIMIT).joinToString(" ").take(LIMIT).trimEnd().trimEnd { it.isHighSurrogate() }
    }

    fun compose(quote: String?, body: String): String = if (quote.isNullOrBlank()) body else "> $quote\n\n$body"

    fun split(text: String): Pair<String?, String> {
        if (!text.startsWith("> ")) return null to text
        val end = text.indexOf('\n')
        if (end !in 3..LIMIT + 2 || !text.startsWith("\n\n", end) || end + 2 >= text.length) return null to text
        return text.substring(2, end) to text.substring(end + 2)
    }
}
