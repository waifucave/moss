package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.BotFigure
import com.waifucave.moss.phone.model.FigureUnreadable
import java.security.MessageDigest
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/** A bot's character in the sample environment: a page and its files, answered as an environment does (`bot.figure`, `bot.figureRead`). */
class SampleCharacter(val name: String = "Fox", val main: String = "fox.json", val page: ByteArray = "the page".toByteArray(),
                      val files: List<Triple<String, String, ByteArray>> = listOf(Triple("fox.json", "application/json", """{"color":"#d98a5b"}""".toByteArray()))) {
    fun answer(method: String, p: JSONObject): String {
        if (method == "bot.figure") return JSONObject().put("figure", JSONObject().put("name", name).put("main", main).put("about", JSONObject().put("format", "sample"))
            .put("page", JSONObject().put("sha256", hash(page)).put("size", page.size))
            .put("files", JSONArray(files.map { (path, media, bytes) -> JSONObject().put("path", path).put("media", media).put("sha256", hash(bytes)).put("size", bytes.size) }))).toString()
        val bytes = (listOf(page) + files.map { it.third }).firstOrNull { hash(it) == p.getString("sha256") } ?: throw FigureUnreadable()
        val from = p.getInt("offset"); val end = minOf(bytes.size, from + BotFigure.PIECE_MAX)
        return JSONObject().put("dataBase64", Base64.getEncoder().encodeToString(bytes.copyOfRange(from, end))).apply { if (end < bytes.size) put("next", end) }.toString()
    }
    companion object {
        fun hash(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }
    }
}
