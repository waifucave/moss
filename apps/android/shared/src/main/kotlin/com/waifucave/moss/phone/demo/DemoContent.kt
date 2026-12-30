package com.waifucave.moss.phone.demo

import android.content.Context
import com.waifucave.moss.phone.model.BotFaceSpec
import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.ui.phoneText
import org.json.JSONArray
import org.json.JSONObject

/** The demo's made-up content (demo.json, which the iPhone reads too), in the phone's language. */
class DemoContent(root: JSONObject) {
    class Said(val me: Boolean, val ago: Long, val text: String)
    class DemoBot(val id: String, val name: String, val face: BotFaceSpec, val unread: Boolean, val messages: List<Said>)
    class DemoSession(val id: String, val title: String, val root: String, val ago: Long, val messages: List<Said>, val chat: Boolean = false)
    class Asks(val ask: String, val fields: List<Pair<String, String>>, val allow: String, val deny: String, val yes: String, val no: String)
    /** A key a bot asks for with a card. What is typed there is never read. */
    class Key(val name: String, val purpose: String, val yes: String, val no: String)
    class Reply(val words: List<String>, val doing: String, val say: String?, val card: Asks?, val key: Key? = null)

    val environment: String = root.getString("environment")
    val picture: String = root.getString("picture")
    private val otherwise = root.getString("otherwise")
    private val otherwiseCode = root.getString("otherwiseCode")
    val bots = root.getJSONArray("bots").each { b ->
        val face = b.getJSONObject("face")
        DemoBot(b.getString("id"), b.getString("name"), BotFaceSpec(face.getString("shape"), face.getString("color"), face.getString("eyes")), b.optBoolean("unread"), said(b))
    }
    val sessions = root.getJSONArray("sessions").each { DemoSession(it.getString("id"), it.getString("title"), it.getString("root"), it.getLong("ago"), said(it), it.optBoolean("chat")) }
    private val replies = root.getJSONArray("replies").each(::reply)
    private val repliesCode = root.getJSONArray("repliesCode").each(::reply)

    /** The answer to [text]: the first whose words it holds. */
    fun reply(text: String, code: Boolean): Reply {
        val said = text.lowercase()
        return (if (code) repliesCode else replies).firstOrNull { r -> r.words.any { it in said } }
            ?: Reply(emptyList(), phoneText("Thinking"), if (code) otherwiseCode else otherwise, null)
    }

    private fun said(of: JSONObject) = of.getJSONArray("messages").each { Said(it.optBoolean("me"), it.getLong("ago"), it.getString("text")) }
    private fun reply(r: JSONObject) = Reply(r.getJSONArray("when").strings(), r.getString("doing"), r.optString("say").ifEmpty { null }, r.optJSONObject("card")?.let { c ->
        Asks(c.getString("ask"), c.getJSONArray("fields").let { f -> (0 until f.length()).map { f.getJSONArray(it).strings().let { (label, value) -> label to value } } },
            c.getString("allow"), c.getString("deny"), c.getString("yes"), c.getString("no"))
    }, r.optJSONObject("key")?.let { Key(it.getString("name"), it.getString("purpose"), it.getString("yes"), it.getString("no")) })

    companion object {
        fun read(context: Context, language: String = PhoneWords.language) =
            DemoContent(JSONObject(context.assets.open("demo.json").bufferedReader().use { it.readText() }).getJSONObject(if (language == "ja") "ja" else "en"))
    }
}

private fun <T> JSONArray.each(read: (JSONObject) -> T): List<T> = (0 until length()).map { read(getJSONObject(it)) }
private fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
