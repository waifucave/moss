package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.*
import org.json.JSONArray
import org.json.JSONObject

/** A connector of our own with a page (MCP Apps), for the emulator's test and pictures: what the engine answers it, in a few lines. The same page as the
 *  desktop's stand-in (`apps/moss/test/fake-engine/connector-page.ts`). */
internal object ConnectorPageSample {
    private const val CALL = "call_walks"
    private const val CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"
    private fun ago(minutes: Int) = SampleData.now - minutes * 60_000L
    val chat = listOf(
        ChatMessage("walks-asked", MessageRole.user, "How far did I walk this week?", ago(9)),
        ChatMessage("walks-page", MessageRole.bot, "35 km in all. Saturday was the longest, with 8 km.", ago(8), page = SentPage(CALL, "walks")),
        ChatMessage("walks-thanks", MessageRole.user, "Nice, more than last week", ago(7)),
    )
    /** The same, its connector gone since. */
    val gone = chat.map { m -> m.copy(page = m.page?.copy(call = "call_gone")) }
    /** A coding session: the page stands under its call's row. */
    val session = listOf(
        ChatMessage("walks-asked", MessageRole.user, "Draw this week’s walks.", ago(9)),
        ChatMessage("walks-call", MessageRole.note, "", ago(8), action = ToolAction(CALL, null, "mcp__walks__week", null)),
        ChatMessage("walks-result", MessageRole.note, "", ago(8), action = ToolAction(CALL, null, null, false, page = true)),
        ChatMessage("walks-said", MessageRole.agent, "Saturday was the longest, with 8 km.", ago(7)),
    )
    fun open(call: String): ConnectorPage = if (call == CALL || call == "walks_overview") ConnectorPage(HTML, CSP, 1_200, "walks") else throw FakeEngineClient.Failure("that page can't be shown any more")

    private fun week(n: Int) = JSONObject().put("content", JSONArray().put(JSONObject().put("type", "text").put("text", "Week $n")))
        .put("structuredContent", JSONObject().put("title", "Walks, week $n").put("km", JSONArray(if (n == 1) listOf(3, 5, 2, 6, 4, 8, 7) else listOf(4, 4, 6, 3, 7, 9, 5))))
    fun reply(message: String, pressed: Boolean): ConnectorPageReply {
        val m = JSONObject(message)
        fun answer(result: JSONObject) = ConnectorPageReply(listOf(JSONObject().put("jsonrpc", "2.0").put("id", m.get("id")).put("result", result).toString()))
        return when (m.optString("method")) {
            "ui/initialize" -> answer(JSONObject().put("protocolVersion", "2026-01-26").put("hostInfo", JSONObject().put("name", "MOSS").put("version", "0")).put("hostCapabilities", JSONObject().put("sampling", JSONObject())).put("hostContext", JSONObject()))
            "ui/notifications/initialized" -> ConnectorPageReply(listOf(JSONObject().put("jsonrpc", "2.0").put("method", "ui/notifications/tool-result").put("params", week(1)).toString()))
            "ui/notifications/size-changed" -> ConnectorPageReply(emptyList(), height = m.getJSONObject("params").getInt("height"))
            "sampling/createMessage" -> if (pressed) answer(JSONObject().put("content", JSONObject().put("type", "text").put("text", "Saturday"))) else ConnectorPageReply(emptyList())
            "tools/call" -> answer(week(2))
            "ui/message" -> answer(if (pressed) JSONObject() else JSONObject().put("isError", true))
            else -> ConnectorPageReply(emptyList())
        }
    }
    private const val HTML = """<!doctype html><meta charset="utf-8"><title>Walks</title><style>
:root{color-scheme:light;--bg:#fff;--ink:#111;--bar:#444}:root[data-theme=dark]{color-scheme:dark;--bg:#1c1c1e;--ink:#f2f2f2;--bar:#c8c8c8}body{margin:0;padding:16px;font:15px system-ui;background:var(--bg);color:var(--ink)}
h1{font-size:17px;margin:0 0 12px}.b{display:flex;gap:8px;height:120px;align-items:end}.b i{flex:1;border-radius:6px 6px 0 0;background:var(--bar)}
button{margin:14px 6px 0 0;min-height:44px;padding:0 16px;border:0;border-radius:12px;font:inherit;background:var(--ink);color:var(--bg)}
</style><h1 id="h">Walks</h1><div class="b" id="b"></div><button id="n">Next week</button><button id="t">Tell the bot</button><button id="q">Ask model</button><button id="s">Save week</button><script>
const at=(i)=>document.getElementById(i),send=(m)=>parent.postMessage(m,"*"),wait={};let n=0;
const ask=(method,params)=>new Promise((r)=>{const id=++n;wait[id]=r;send({jsonrpc:"2.0",id,method,params})});
const theme=(c)=>{const root=document.documentElement;root.dataset.theme=c.theme;root.style.setProperty("--bg",c.styles.variables["--color-background-primary"]);root.style.setProperty("--ink",c.styles.variables["--color-text-primary"]);at("b").style.height=c.displayMode==="fullscreen"?"38vh":"120px"};
const draw=(d)=>{at("h").textContent=d.title;at("b").replaceChildren(...d.km.map((k)=>{const i=document.createElement("i");i.style.height=k*10+"%";return i}));send({jsonrpc:"2.0",method:"ui/notifications/size-changed",params:{width:document.body.offsetWidth,height:Math.ceil(document.body.getBoundingClientRect().height)}})};
addEventListener("message",(e)=>{const m=e.data;if(m.id!==undefined&&wait[m.id]){wait[m.id](m);delete wait[m.id]}if(m.method==="ui/notifications/tool-result")draw(m.params.structuredContent);if(m.method==="ui/notifications/host-context-changed")theme(m.params)});
at("q").onclick=async()=>{const r=await ask("sampling/createMessage",{maxTokens:100,messages:[{role:"user",content:{type:"text",text:"Which day was longest?"}}]});at("q").textContent=r.result?r.result.content.text:"Not sent"};
at("s").onclick=async()=>{const r=await ask("ui/download-file",{contents:[{type:"resource",resource:{uri:"ui://walks/week.txt",text:at("h").textContent}}]});at("s").textContent=r.result&&!r.result.isError?"Saved":"Not saved"};
at("n").onclick=async()=>{const r=await ask("tools/call",{name:"week",arguments:{at:1}});if(r.result)draw(r.result.structuredContent)};
at("t").onclick=async()=>{const r=await ask("ui/message",{role:"user",content:[{type:"text",text:"Plan the next week like this one."}]});at("t").textContent=r.result&&!r.result.isError?"Told":"Not told"};
ask("ui/initialize",{protocolVersion:"2026-01-26",appInfo:{name:"walks",version:"1"},appCapabilities:{availableDisplayModes:["inline","fullscreen"]}}).then((r)=>{theme(r.result.hostContext);send({jsonrpc:"2.0",method:"ui/notifications/initialized"})});
</script>"""
}
