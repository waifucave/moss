package com.waifucave.moss.phone.model

import java.util.Base64
import org.json.JSONObject

/** A bot's character (`bot.figure`): the one page that draws it and its files, each by its size and hash. The phone asks for a file by its hash alone. The
 *  same calls and bounds as the iPhone's `BotFigures.swift`. [about]: what the plugin tells its own page. */
data class BotFigure(val name: String, val page: File, val files: List<File>, val main: String, val about: String) {
    data class File(val path: String, val sha256: String, val size: Long, val media: String)
    /** All that is fetched, once each. */
    val parts: List<File> get() = (listOf(page) + files).distinctBy { it.sha256 }

    companion object {
        const val FILES_MAX = 512
        const val SIZE_MAX = 256L * 1024 * 1024
        const val PAGE_MAX = 16L * 1024 * 1024
        const val PIECE_MAX = 512 * 1024
        /** Data alone: nothing her files are served as can be a document, a script or a style. */
        val MEDIA = setOf("application/json", "application/octet-stream", "text/plain", "audio/mpeg", "audio/ogg", "audio/wav",
            "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif")
        private val HASH = Regex("[0-9a-f]{64}")
        fun isHash(s: String) = HASH.matches(s)
        private fun no(): Nothing = throw FigureUnreadable()

        /** The character a bot has now, or null. An engine from before this has no such call. */
        fun of(bot: String) = HostRequest("bot.figure", JSONObject().put("bot", bot)) { o, visible ->
            val f = o.optJSONObject("figure") ?: return@HostRequest null
            fun file(v: JSONObject, path: String, media: String) = File(path, (v.opt("sha256") as? String)?.takeIf(::isHash) ?: no(), (v.opt("size") as? Number)?.toLong() ?: no(), media)
            val page = file(f.optJSONObject("page") ?: no(), "page.js", "text/javascript")
            val list = f.optJSONArray("files") ?: no()
            if (page.size !in 1..PAGE_MAX || list.length() !in 1..FILES_MAX) no()
            val files = (0 until list.length()).map { i ->
                val v = list.optJSONObject(i) ?: no()
                file(v, (v.opt("path") as? String)?.ifEmpty { null } ?: no(), (v.opt("media") as? String)?.takeIf { it in MEDIA } ?: no())
            }
            val main = f.opt("main") as? String
            if (files.any { it.size !in 0..SIZE_MAX } || files.sumOf { it.size } > SIZE_MAX || files.none { it.path == main }) no()
            BotFigure(visible((f.opt("name") as? String).orEmpty()), page, files, main!!, (f.optJSONObject("about") ?: JSONObject()).toString())
        }

        /** One piece of a file on the list [of] gave last, by its hash. */
        fun piece(bot: String, sha256: String, from: Long) = HostRequest("bot.figureRead", JSONObject().put("bot", bot).put("sha256", sha256).put("offset", from)) { o, _ ->
            val data = (o.opt("dataBase64") as? String)?.takeIf { it.length <= PIECE_MAX * 4 / 3 + 8 } ?: no()
            val bytes = try { Base64.getDecoder().decode(data) } catch (_: IllegalArgumentException) { no() }
            val next = (o.opt("next") as? Number)?.toLong()
            if (next != null && (bytes.isEmpty() || next != from + bytes.size)) no()
            FigurePiece(bytes, next)
        }
    }
}
/** One piece of a character's file. [next]: where the next one begins, while there is one. */
class FigurePiece(val bytes: ByteArray, val next: Long?)
class FigureUnreadable : Exception("that isn't a character")

/** How loud a bot's voice is as this phone plays it: her mouth follows it. Nothing of the sound itself. [t]: when, in epoch milliseconds. */
data class VoiceLevel(val t: Long, val rms: Double, val centroid: Double)

object VoiceLevels {
    private val hearers = java.util.concurrent.CopyOnWriteArrayList<(String, List<VoiceLevel>, Boolean) -> Unit>()
    /** What it answers takes the hearer away. */
    fun hear(f: (session: String, levels: List<VoiceLevel>, cut: Boolean) -> Unit): () -> Unit { hearers.add(f); return { hearers.remove(f) } }
    fun say(session: String, levels: List<VoiceLevel>, cut: Boolean = false) { for (f in hearers) f(session, levels, cut) }
    val heard get() = hearers.isNotEmpty()

    /** The loudness and brightness of a stretch of 16-bit sound that begins [ahead] seconds from now, one level each 512 samples (about 21 ms at 24 kHz):
     *  what MOSS Voice's own player measures on a computer. */
    fun measure(pcm: ByteArray, rate: Int, ahead: Double, now: Long = System.currentTimeMillis()): List<VoiceLevel> = (0 until pcm.size / 2 / STEP).map { n ->
        var sum = 0.0; var crossings = 0; var last = 0.0
        for (i in n * STEP until (n + 1) * STEP) {
            val v = ((pcm[i * 2].toInt() and 255) or (pcm[i * 2 + 1].toInt() shl 8)) / 32768.0
            sum += v * v
            if (i > n * STEP && (v >= 0) != (last >= 0)) crossings++
            last = v
        }
        VoiceLevel(Math.round(now + ahead * 1000 + n * STEP * 1000.0 / rate), kotlin.math.sqrt(sum / STEP).coerceAtMost(1.0), crossings.toDouble() * rate / (2 * STEP))
    }
    private const val STEP = 512
}
