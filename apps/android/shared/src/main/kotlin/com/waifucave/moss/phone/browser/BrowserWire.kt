package com.waifucave.moss.phone.browser

import org.json.JSONObject

/** browser.phone, as in packages/protocol/src/browser.ts. One writer, including events, so pieces never mix. */
internal fun json(vararg entries: Pair<String, Any?>) = JSONObject().apply {
    entries.forEach { (key, value) -> put(key, value ?: JSONObject.NULL) }
}

internal class BrowserFailure(val code: String, override val message: String) : Exception(message)

internal class BrowserWire {
    private val parts = StringBuilder()
    private var next = 0
    private var count = 0
    private var bytes = 0

    fun receive(text: String): JSONObject? {
        val message = JSONObject(text)
        if (!message.has("part")) {
            reset()
            return message
        }
        val index = message.getInt("part")
        val of = message.getInt("of")
        val data = message.getString("data")
        if (index == 0) { reset(); count = of }
        bytes += data.toByteArray().size
        if (index != next || count !in 1..64 || of != count || bytes > MESSAGE) {
            reset()
            return null
        }
        parts.append(data)
        if (++next < count) return null
        val whole = parts.toString()
        reset()
        return JSONObject(whole)
    }

    private fun reset() { parts.clear(); next = 0; count = 0; bytes = 0 }

    companion object {
        const val FRAME = 512 * 1024
        const val MESSAGE = 8 * 1024 * 1024

        fun failure(id: Long, code: String, reason: String) =
            json("id" to id, "ok" to false, "error" to json("code" to code, "message" to reason))

        /** Account for the escapes Android's JSON writer adds (including escaped slashes), and never split a scalar. */
        fun pieces(message: JSONObject): List<String> {
            val text = message.toString()
            val size = text.toByteArray().size
            if (size <= FRAME) return listOf(text)
            if (size > MESSAGE) return if (message.has("id")) {
                listOf(failure(message.getLong("id"), "app_failed", "The page's answer is too large to send.").toString())
            } else emptyList()
            val chunks = mutableListOf<String>()
            var start = 0
            var i = 0
            var cost = 0
            while (i < text.length) {
                val c = text.codePointAt(i)
                val width = when {
                    c < 32 || c == 0x2028 || c == 0x2029 -> 6
                    c == 34 || c == 92 || c == 47 -> 2
                    c < 128 -> 1
                    c < 2048 -> 2
                    c < 65536 -> 3
                    else -> 4
                }
                if (cost + width > FRAME - 128) {
                    chunks.add(text.substring(start, i))
                    start = i
                    cost = 0
                }
                i += Character.charCount(c)
                cost += width
            }
            chunks.add(text.substring(start))
            return chunks.mapIndexed { part, data -> json("part" to part, "of" to chunks.size, "data" to data).toString() }
        }
    }
}
