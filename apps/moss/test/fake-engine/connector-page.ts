// A connector of our own with a page (MCP Apps), for the pictures and the window's tests: the engine's own service and bridge over a server that is a
// few functions. The page draws a small week of walks by touch and keyboard, asks its server for the next week, tells the bot something, and says its height as it changes.
import { McpAppsService } from "../../../../packages/core/src/mcp-apps/service";

export const PAGE_CALL = "call_walks";
export const PAGE_FROM = "walks";
const URI = "ui://walks/week";
const WEEKS = [[3, 5, 2, 6, 4, 8, 7], [4, 4, 6, 3, 7, 9, 5]];

const HTML = `<!doctype html><meta charset="utf-8"><title>Walks</title><style>
:root{color-scheme:light;--bg:#fff;--ink:#111;--bar:#444}:root[data-theme=dark]{color-scheme:dark;--bg:#1c1c1e;--ink:#f2f2f2;--bar:#c8c8c8}body{margin:0;padding:16px;font:15px system-ui;background:var(--bg);color:var(--ink)}
h1{font-size:17px;margin:0 0 12px}.b{display:flex;gap:8px;height:120px;align-items:end}.b i{flex:1;border-radius:6px 6px 0 0;background:var(--bar)}
button{margin-top:14px;min-height:44px;padding:0 16px;border:0;border-radius:12px;font:inherit;background:var(--ink);color:var(--bg)}
</style><h1 id="h">Walks</h1><div class="b" id="b"></div><button id="n">Next week</button> <button id="t">Tell the bot</button><script>
const send=(m)=>parent.postMessage(m,"*");let n=0;const wait={};
const ask=(method,params)=>new Promise((r)=>{const id=++n;wait[id]=r;send({jsonrpc:"2.0",id,method,params})});
const theme=(c)=>{if(c&&c.theme)document.documentElement.dataset.theme=c.theme};
const draw=(d)=>{h.textContent=d.title;b.replaceChildren(...d.km.map((k)=>{const i=document.createElement("i");i.style.height=k*10+"%";return i}));send({jsonrpc:"2.0",method:"ui/notifications/size-changed",params:{width:document.body.offsetWidth,height:Math.ceil(document.body.getBoundingClientRect().height)}})};
addEventListener("message",(e)=>{const m=e.data;if(m.id!==undefined&&wait[m.id]){wait[m.id](m);delete wait[m.id]}if(m.method==="ui/notifications/tool-result")draw(m.params.structuredContent);if(m.method==="ui/notifications/host-context-changed")theme(m.params)});
document.getElementById("t").onclick=async(e)=>{const r=await ask("ui/message",{role:"user",content:[{type:"text",text:"Plan the next week like this one."}]});e.target.textContent=r.result&&!r.result.isError?"Told":"Not told"};
b.onclick=document.getElementById("n").onclick=async()=>{const r=await ask("tools/call",{name:"week",arguments:{at:1}});if(r.result)draw(r.result.structuredContent)};
ask("ui/initialize",{protocolVersion:"2026-01-26",appInfo:{name:"walks",version:"1"},appCapabilities:{}}).then((r)=>{theme(r.result.hostContext);send({jsonrpc:"2.0",method:"ui/notifications/initialized"})});
</script>`;

const week = (at: number) => ({ content: [{ type: "text", text: `Week ${at + 1}: ${WEEKS[at]!.join(", ")} km` }], structuredContent: { title: `Walks, week ${at + 1}`, km: WEEKS[at]! } });

export class ConnectorPage {
  /** What the page said to the bot, after the person's press in it. */
  readonly told: string[] = [];
  readonly service = new McpAppsService({ version: "0", deliver: async (_session, m) => { this.told.push(m.text); } });
  /** Times the page's own call ran. */
  calls = 0;

  /** The page of `session`'s one call; a call that isn't bound can't be shown. */
  bind(session: string): void {
    const tool = { name: "week", inputSchema: { type: "object" }, _meta: { ui: { resourceUri: URI, visibility: ["model", "app"] } } };
    this.service.bind(session, PAGE_CALL, {
      pluginId: "walks", server: PAGE_FROM, tool: "week", resourceUri: URI, input: { at: 0 }, result: week(0),
      listTools: async () => [tool], readResource: async () => [{ uri: URI, mimeType: "text/html;profile=mcp-app", text: HTML }],
      approve: async (_name, input) => ({ allowed: true, input }), callTool: async () => { this.calls++; return week(1); },
    });
  }
}
