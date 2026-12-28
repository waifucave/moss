import Foundation

#if DEBUG
/// A connector of our own with a page (MCP Apps), for the pictures and the UI tests: what the engine answers it, in a few lines. The same page as the
/// desktop's stand-in (`apps/moss/test/fake-engine/connector-page.ts`).
enum ConnectorPageSample {
    static let from = "walks"
    private static func page(_ id: String, _ role: MessageRole, _ text: String, call: String = "call_walks", named: String = from) -> ChatMessage {
        var m = ChatMessage(id: id, role: role, text: text, at: SampleData.ago(60)); m.page = SentPage(call: call, from: named); return m
    }
    /// The same, its connector gone since.
    static var gone: [ChatMessage] { chat.map { var m = $0; if m.page != nil { m.page?.call = "call_gone" }; return m } }
    static var chat: [ChatMessage] {
        [ChatMessage(id: "walks-asked", role: .user, text: "How far did I walk this week?", at: SampleData.ago(90)),
         page("walks-page", .bot, "35 km in all. Saturday was the longest, with 8 km."),
         ChatMessage(id: "walks-thanks", role: .user, text: "Nice, more than last week", at: SampleData.ago(30))]
    }
    /// A coding session: the page stands where its call was, whose it is comes from the engine.
    static var session: [ChatMessage] {
        [ChatMessage(id: "walks-asked", role: .user, text: "Draw this week’s walks.", at: SampleData.ago(90)),
         page("walks-page", .agent, "", named: ""),
         ChatMessage(id: "walks-said", role: .agent, text: "Saturday was the longest, with 8 km.", at: SampleData.ago(40))]
    }
    private static func week(_ n: Int) -> [String: Any] {
        ["content": [["type": "text", "text": "Week \(n)"]], "structuredContent": ["title": "Walks, week \(n)", "km": n == 1 ? [3, 5, 2, 6, 4, 8, 7] : [4, 4, 6, 3, 7, 9, 5]]]
    }
    static func reply(_ message: String, pressed: Bool) -> ConnectorPageReply {
        let m = PageRules.json(message) ?? [:], id = m["id"] ?? 0
        func answer(_ result: [String: Any]) -> ConnectorPageReply { ConnectorPageReply(messages: [PageRules.text(["jsonrpc": "2.0", "id": id, "result": result])]) }
        switch m["method"] as? String {
        case "ui/initialize": return answer(["protocolVersion": "2026-01-26", "hostInfo": ["name": "MOSS", "version": "0"], "hostCapabilities": ["sampling": [String: Any]()], "hostContext": [String: Any]()])
        case "ui/notifications/initialized": return ConnectorPageReply(messages: [PageRules.text(["jsonrpc": "2.0", "method": "ui/notifications/tool-result", "params": week(1)])])
        case "ui/notifications/size-changed": return ConnectorPageReply(messages: [], height: ((m["params"] as? [String: Any])?["height"] as? NSNumber).map { CGFloat(truncating: $0) })
        case "sampling/createMessage" where pressed: return answer(["content": ["type": "text", "text": "Saturday"]])
        case "tools/call": return answer(week(2))
        case "ui/message": return answer(pressed ? [:] : ["isError": true])
        default: return ConnectorPageReply(messages: [])
        }
    }
    static let csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"
    static let html = #"""
    <!doctype html><meta charset="utf-8"><title>Walks</title><style>
    :root{color-scheme:light;--bg:#fff;--ink:#111;--bar:#444}:root[data-theme=dark]{color-scheme:dark;--bg:#1c1c1e;--ink:#f2f2f2;--bar:#c8c8c8}body{margin:0;padding:16px;font:15px system-ui;background:var(--bg);color:var(--ink)}
    h1{font-size:17px;margin:0 0 12px}.b{display:flex;gap:8px;height:120px;align-items:end}.b i{flex:1;border-radius:6px 6px 0 0;background:var(--bar)}
    button{margin:14px 6px 0 0;min-height:44px;padding:0 16px;border:0;border-radius:12px;font:inherit;background:var(--ink);color:var(--bg)}
    </style><h1 id="h">Walks</h1><div class="b" id="b"></div><button id="n">Next week</button><button id="t">Tell the bot</button><button id="q">Ask</button><button id="s">Save</button><script>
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
    </script>
    """#
}

extension FakeEngineClient {
    public func openPage(session: String, call: String) async throws -> ConnectorPage {
        guard call == "call_walks" || call == "walks_overview" else { throw Failure("that page can't be shown any more") }
        return ConnectorPage(html: ConnectorPageSample.html, csp: ConnectorPageSample.csp, maxHeight: 1_200, from: ConnectorPageSample.from)
    }
    public func pageMessage(session: String, call: String, message: String, pressed: Bool) async throws -> ConnectorPageReply { ConnectorPageSample.reply(message, pressed: pressed) }
}
#endif
