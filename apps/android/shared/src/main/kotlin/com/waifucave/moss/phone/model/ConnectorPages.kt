package com.waifucave.moss.phone.model

import org.json.JSONObject
import org.json.JSONTokener

/** A connector's page (MCP Apps) in a conversation: the call it was drawn for, and whose it is ("" where only the engine knows, [ConnectorPage.from]). */
data class SentPage(val call: String, val from: String)

/** The page's document and the policy it is served with, built by the engine from what its server declared. */
class ConnectorPage(val html: String, val csp: String, val maxHeight: Int, val from: String = "", val modes: List<String>? = null)

/** What the engine answers one message of a page: what goes back into it (JSON, in order), its height, an address to open. */
class ConnectorPageReply(val messages: List<String>, val height: Int? = null, val openLink: String? = null)

/** The rules a page's web view is held to, apart from the view so that they are tested. */
internal object PageRules {
    /** A name that is nobody's (RFC 2606): each open page has a host of its own under it, answered by the app and never by a network. */
    fun host(id: String) = "$id.page.invalid"

    /** The https origins a policy names: all the network a page has. */
    fun origins(csp: String): List<String> = csp.split(' ', ';').filter { it.startsWith("https://") }.distinct()

    /** Whether something in the page may be fetched from the network: one of those origins, over https. */
    fun mayLoad(scheme: String?, host: String?, port: Int, csp: String): Boolean = scheme == "https" && host != null && origins(csp).any { origin ->
        val named = origin.removePrefix("https://").trimEnd('/').lowercase()
        val name = named.substringBefore(':')
        val at = named.substringAfter(':', "443")
        (at == "*" || at == (if (port < 0) 443 else port).toString()) &&
            (if (name.startsWith("*.")) host.lowercase().endsWith(name.drop(1)) else host.lowercase() == name)
    }

    /** Our own document around the page: it holds the page in a frame with no origin and passes messages on, nothing else. Its port to the app comes in a
     *  message no frame can send it; what the page says before is kept until then. */
    fun outer(id: String) = """
        <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{border:0;display:block;width:100%;height:100%;color-scheme:light dark}</style>
        <script>let port;const early=[];addEventListener("message",(e)=>{const f=document.getElementById("v");
        if(f&&e.source===f.contentWindow){const d=e.data;if(d===null||typeof d!=="object"||d.jsonrpc!=="2.0")return;let s;try{s=JSON.stringify(d)}catch{return}
        if(s.length>1000000)return;if(port)port.postMessage(s);else if(early.length<50)early.push(s);return}
        if(e.source!==null||port||!e.ports[0])return;port=e.ports[0];
        port.onmessage=(m)=>{const w=document.getElementById("v").contentWindow;if(w)w.postMessage(JSON.parse(m.data),"*")};for(const s of early.splice(0))port.postMessage(s)});</script>
        <iframe id="v" sandbox="allow-scripts" referrerpolicy="no-referrer" src="https://${host(id)}/view"></iframe>
    """.trimIndent()

    fun outerPolicy(id: String) = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src https://${host(id)}; form-action 'none'; base-uri 'none'; object-src 'none'"
    val headers = mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff", "Referrer-Policy" to "no-referrer",
        "Permissions-Policy" to "camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()")

    /** The engine's answer to the page's start, with what this phone knows of its place; any other message as it is. */
    fun placed(message: String, startedBy: Any?, context: JSONObject): String {
        val m = json(message) ?: return message
        if (startedBy == null || m.opt("id")?.toString() != startedBy.toString()) return message
        val result = m.optJSONObject("result") ?: return message
        val capabilities = result.optJSONObject("hostCapabilities") ?: JSONObject()
        result.put("hostCapabilities", capabilities.put("downloadFile", JSONObject()))
        val place = result.optJSONObject("hostContext") ?: JSONObject()
        for (k in context.keys()) place.put(k, context.get(k))
        return m.put("result", result.put("hostContext", place)).toString()
    }

    fun json(text: String): JSONObject? = try { JSONTokener(text).nextValue() as? JSONObject } catch (_: org.json.JSONException) { null }
}
