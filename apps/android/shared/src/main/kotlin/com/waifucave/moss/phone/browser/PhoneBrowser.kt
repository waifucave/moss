package com.waifucave.moss.phone.browser

import android.content.Context
import androidx.compose.runtime.mutableStateListOf
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import org.json.JSONArray
import org.json.JSONObject

/**
 * One host per app, one server per active connection. The app owns the WebViews, so that a recreated
 * activity can show the same page. A new stream gets neither the old one's tabs nor its unfinished calls.
 */
class PhoneBrowser(context: Context) {
    private val app = context.applicationContext
    internal val presented = mutableStateListOf<BrowserTab>()
    private var foreground = false
    private var serving: Server? = null

    fun inFront(front: Boolean) {
        if (foreground == front) return
        foreground = front
        serving?.apply {
            tabs.values.forEach { if (front) it.web.onResume() else it.web.onPause() }
            // Refresh the engine's tab.list check even when the keep-current service kept the link open.
            tell(json("ev" to "ready", "v" to 1))
        }
    }

    internal fun leave(tab: BrowserTab) {
        tab.hold(false)
        presented.remove(tab)
        if (tab.adopted) tab.destroy()
    }

    /** The core supplies the initial ready and the link boundary. A null item ends just this stream. */
    suspend fun serve(items: Flow<String?>, send: (String) -> Unit) = coroutineScope {
        suspend fun start(): Server = Server(this, send).also { server ->
            withContext(Dispatchers.Main.immediate) { serving = server }
        }
        var server = start()
        try {
            items.collect { line ->
                if (line == null) {
                    server.end()
                    server = start()
                } else server.requests.send(line)
            }
        } finally { server.end() }
    }

    private inner class Server(parent: CoroutineScope, send: (String) -> Unit) {
        val tabs = mutableMapOf<String, BrowserTab>()
        val requests = Channel<String>(32)
        private val replies = Channel<JSONObject>(Channel.UNLIMITED)
        private val work = parent.launch(Dispatchers.IO) {
            launch {
                for (reply in replies) {
                    for (piece in BrowserWire.pieces(reply)) {
                        ensureActive()
                        try { send(piece) } catch (_: Exception) { break }
                    }
                }
            }
            val wire = BrowserWire()
            // The last request of each tab: the next one waits for it, those of other tabs don't. A close waits for nothing: it ends what its tab is still at.
            val turns = mutableMapOf<String, Job>()
            for (line in requests) {
                val message = runCatching { wire.receive(line) }.getOrNull() ?: continue
                val id = message.optLong("id", -1)
                if (id < 0) continue
                val params = message.optJSONObject("params")
                val tab = params?.optString("id").orEmpty()
                val closes = message.optString("method") == "tab.command" && params?.optJSONObject("command")?.optString("kind") == "close"
                val before = if (closes) null else turns[tab]
                // (Begun here and now, so that requests reach the UI thread in the order they came.)
                val turn = launch(start = CoroutineStart.UNDISPATCHED) {
                    before?.join()
                    tell(respond(id, message))
                }
                if (closes) turns.remove(tab) else if (tab.isNotEmpty()) turns[tab] = turn
            }
        }

        private suspend fun respond(id: Long, message: JSONObject): JSONObject = try {
            val value = withContext(Dispatchers.Main.immediate) { answer(message) }
            json("id" to id, "ok" to true, "value" to value)
        } catch (e: CancellationException) {
            throw e
        } catch (e: BrowserFailure) {
            BrowserWire.failure(id, e.code, e.message)
        } catch (_: Exception) {
            BrowserWire.failure(id, "app_failed", "The phone couldn't complete that browser request.")
        }

        fun tell(message: JSONObject) { replies.trySend(message) }

        suspend fun end() = withContext(NonCancellable + Dispatchers.Main.immediate) {
            work.cancelAndJoin()
            if (serving === this@Server) serving = null
            for (tab in tabs.values) {
                // A tab under the person's finger stays theirs alone until they leave the sheet.
                if (tab.held) tab.adopted = true else close(tab)
            }
            tabs.clear()
        }

        private fun close(tab: BrowserTab) {
            presented.remove(tab)
            tab.destroy()
        }

        private fun crashed(tab: BrowserTab) {
            if (tabs.remove(tab.id) === tab) tell(json("ev" to "tab.closed", "id" to tab.id, "by" to "crash"))
            close(tab)
        }

        private suspend fun answer(request: JSONObject): Any {
            if (!foreground || serving !== this) throw BrowserFailure("no_app", "Bring the app to the front on the phone to use its browser.")
            if (!BrowserTab.supported()) throw BrowserFailure("no_app", "Update Android System WebView on the phone to use its built-in browser.")
            val params = request.optJSONObject("params") ?: JSONObject()
            val id = params.optString("id")
            when (request.getString("method")) {
                "tab.list" -> return json("tabs" to JSONArray(tabs.values.map { it.view() }))
                "tab.open" -> {
                    if (id.isEmpty() || tabs.containsKey(id)) throw BrowserFailure("app_failed", "Each tab needs its own name.")
                    val page = params.optString("url").takeIf { params.has("url") }
                    if (page != null && !BrowserTab.allowed(page)) throw BrowserFailure("url_refused", "Only http and https pages can be opened.")
                    val tab = BrowserTab(app, id, params.getJSONObject("owner"), ::tell, ::crashed)
                    try {
                        if (page != null) tab.navigate(page)
                        tabs[id] = tab
                        presented.add(tab)
                        return tab.view()
                    } catch (e: Exception) { tab.destroy(); throw e }
                }
                "tab.command" -> {
                    val tab = tabs[id] ?: throw BrowserFailure("no_tab", "There is no such tab on the phone.")
                    if (tab.held) throw BrowserFailure("held", "The person is using this tab. Try again when they give it back.")
                    val command = params.getJSONObject("command")
                    if (command.getString("kind") == "close") {
                        tabs.remove(id)
                        close(tab)
                        return JSONObject.NULL
                    }
                    return tab.command(command)
                }
                else -> throw BrowserFailure("method_refused", "That isn't a phone browser request.")
            }
        }
    }
}
