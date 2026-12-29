package com.waifucave.moss.phone.ui

/** Translate the engine's sentence by code without rewriting a provider's words or technical detail. */
internal fun PhoneWords.failure(code: String?, message: String): String {
    if (language != "ja") return message
    if (code == null) return if (message == "Something went wrong.") phoneText(message) else message
    // Refused because it has ended: the engine's sentence names it, and where to pick another.
    if (code == "model_not_found") notice("model_ended", message).let { if (it != message) return it }
    val patterns = FailureCatalog.patterns[code] ?: return message
    val again = "This happened again. "
    val prefix = if (message.startsWith(again)) phoneText(again) else ""
    val line = message.removePrefix(again)
    val generic = phoneText("The provider")
    for (pattern in patterns + FailureCatalog.common) {
        val parts = pattern.split("{0}", limit = 2)
        if (parts.size == 1) {
            if (line == pattern) return prefix + phoneText(pattern)
            continue
        }
        if (!line.startsWith(parts[0])) continue
        val at = line.indexOf(parts[1], parts[0].length)
        if (at <= parts[0].length) continue
        val name = line.substring(parts[0].length, at)
        val provider = when {
            name.equals("the provider", ignoreCase = true) -> generic
            name == "This model" -> phoneText(name)
            else -> name
        }
        val words = prefix + phoneText(pattern, provider)
        val tail = line.substring(at + parts[1].length)
        if (tail.isEmpty()) return words
        val said = " " + (if (provider == generic) "It" else name) + " said: "
        if (tail.startsWith(said)) return words + " " + phoneText("{0} said: {1}", provider, tail.removePrefix(said))
        return words + tail
    }
    // Older engines may report only a short reason under the same code.
    return prefix + phoneText(patterns.first(), generic) + if (line.isEmpty()) "" else " $line"
}
