package com.waifucave.moss.phone.model

import java.net.URLDecoder
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

internal class PageFile(val name: String, val bytes: ByteArray)

internal fun PageRules.file(params: JSONObject): PageFile? {
    val items = params.optJSONArray("contents")?.takeIf { it.length() == 1 } ?: return null
    val r = items.optJSONObject(0)?.takeIf { it.opt("type") == "resource" }?.optJSONObject("resource") ?: return null
    val uri = r.opt("uri") as? String ?: return null
    if (uri.length > 2048) return null
    val leaf = uri.substringBefore('?').substringBefore('#').substringAfterLast('/').replace("+", "%2B")
    val name = try { URLDecoder.decode(leaf, "UTF-8") } catch (_: IllegalArgumentException) { return null }
    val clean = name.replace(Regex("""[\\/:*?"<>|\p{C}\s\p{Z}]+"""), " ").trim('.', ' ')
    if (clean.isEmpty() || clean.toByteArray().size > 240 || Regex("""(?i)^(con|prn|aux|nul|com\d|lpt\d)(\.|$)""").containsMatchIn(clean)) return null
    val bytes = when {
        r.opt("text") is String && !r.has("blob") -> r.getString("text").toByteArray()
        r.opt("blob") is String && !r.has("text") -> {
            val blob = r.getString("blob")
            val data = try { Base64.getDecoder().decode(blob) } catch (_: IllegalArgumentException) { return null }
            if (Base64.getEncoder().encodeToString(data) != blob) return null
            data
        }
        else -> return null
    }
    return PageFile(clean, bytes)
}

/** The exact text reviewed by the person, as in packages/protocol/src/page-question.ts. */
internal fun PageRules.question(params: JSONObject): String? {
    val messages = params.optJSONArray("messages") ?: return null
    if (messages.length() !in 1..16 || params.has("tools") || params.has("toolChoice") ||
        (params.has("includeContext") && params.opt("includeContext") != "none")) return null
    val max = (params.opt("maxTokens") as? Number)?.toDouble() ?: return null
    if (max !in 1.0..9007199254740991.0 || max % 1.0 != 0.0) return null
    val lines = mutableListOf<String>()
    if (params.has("systemPrompt")) lines += params.opt("systemPrompt") as? String ?: return null
    for (i in 0 until messages.length()) {
        val message = messages.optJSONObject(i) ?: return null
        if (message.opt("role") != "user" && message.opt("role") != "assistant") return null
        val blocks = message.optJSONArray("content") ?: JSONArray().put(message.opt("content"))
        if (blocks.length() !in 1..16) return null
        for (j in 0 until blocks.length()) {
            val block = blocks.optJSONObject(j) ?: return null
            if (block.opt("type") != "text") return null
            lines += block.opt("text") as? String ?: return null
        }
    }
    val text = lines.joinToString("\n\n").trim { it in '\t'..'\r' || it == '\uFEFF' || Character.isSpaceChar(it) }
    return text.takeIf { it.length in 1..2000 && it.none { c -> c < ' ' && c !in "\t\n\r" } }
}
