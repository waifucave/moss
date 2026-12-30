package com.waifucave.moss.phone.model

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

/**
 * "Report this answer", in what a held answer offers. Where a report goes stands in phone-release.json; while that is empty, nothing of this is shown.
 * What is sent: the answer, the person's own words, and which app and version it came from. No name, no address, nothing of the phone or the conversation.
 */
data class AnswerReport(val app: String, val version: String, val answer: String, val words: String) {
    fun json(): String = JSONObject().put("app", app).put("version", version).put("answer", answer).put("words", words).toString()

    /** Off the main thread. False: it wasn't taken. */
    fun post(to: String): Boolean = runCatching {
        val connection = URL(to).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 20_000; connection.readTimeout = 20_000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(json().encodeToByteArray()) }
            connection.responseCode in 200..299
        } finally { connection.disconnect() }
    }.getOrDefault(false)

    companion object {
        const val TITLE = "Report this answer"
        /** The address when it is one that a report can go to. */
        fun address(written: String): String? = written.takeIf { it.startsWith("https://") || it.startsWith("mailto:") }
        /** How the address is said: the site's name, or the mail address. */
        fun said(to: String): String = if (to.startsWith("mailto:")) to.removePrefix("mailto:").substringBefore('?') else runCatching { URI(to).host }.getOrNull().orEmpty()
    }
}
