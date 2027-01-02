// A plugin's own server in its panel (`host.outside.servers`, `api.outside.serve`, the frame rule): a folder plugin that
// declares one server, a tiny page server of the run's own making (the run's own Bun on a script in the run's folder),
// gets its OK; its host half starts the server through `outside.serve` (the engine picks the port, writes the token file,
// waits for its ready line and checks it answers on 127.0.0.1 and on no other address of the computer), and its sidebar
// app's component, mounted in a frame of its own layer, frames the server's page. The run reads that frame through the
// app's DevTools: its page's body is the server's. The page requires the token on every request, so a frame that loaded
// it was handed the token by the host half. Kept apart from run.ts (which starts a run when loaded) so the verdict is
// unit-tested.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clickTree, fail, leave, SIDEBAR_ITEMS, until, type ExampleCtx } from "./example-steps";

export const OUTSIDE_SERVERS_STEP = "a plugin's own server in its panel: its OK card says it runs a program as you outside MOSS's sandbox, kept running as a server on this computer, and that its panel shows pages its own servers serve; pressed, its host half's outside.serve answers a 127.0.0.1 address and a 64-character token (the engine picked the port, wrote the token file, waited for the ready line and found the port closed on every other address), and the page its sidebar app frames from that address is the server's own, which needs the token on every request";

export const SERVERS_ID = "acc-servers";
/** The server's name in the manifest. */
export const SERVERS_NAME = "page";
/** What the server prints once it listens, and what its page says. */
export const SERVERS_READY = "acc-servers listening";
export const SERVERS_BODY = "ACCEPTANCE-SERVERS-PAGE";
/** What the page it nests from its own origin (`/nested`) says. */
export const NESTED_BODY = "ACCEPTANCE-SERVERS-NESTED";

/** The server: answers its page to a request that carries its token (`?token=`), 401 to any other. It sends no headers about being
 *  framed: the app adds them (the app's documents are cross-origin isolatable, and a page framed in one must opt in). Its page
 *  nests a frame to another path on its own origin, as an editor's webviews do, and that one draws its own body. */
const SERVER = [
  "// The acceptance run's server fixture (written by the run).",
  "import { readFileSync } from \"node:fs\";",
  "const [port, tokenFile] = process.argv.slice(2);",
  "const token = readFileSync(tokenFile, \"utf8\").trim();",
  "Bun.serve({ hostname: \"127.0.0.1\", port: Number(port), fetch(req) {",
  "  const u = new URL(req.url);",
  `  if (u.searchParams.get("token") !== token) return new Response("no", { status: 401 });`,
  `  const html = (body) => new Response("<!doctype html><title>acc</title><body>" + body + "</body>", { headers: { "content-type": "text/html; charset=utf-8" } });`,
  `  if (u.pathname === "/nested") return html("${NESTED_BODY}");`,
  `  return html("${SERVERS_BODY}<iframe title=\\"nested\\" src=\\"/nested?token=" + token + "\\" style=\\"width:100%;height:80px;border:0\\"></iframe>");`,
  "} });",
  `console.log("${SERVERS_READY} on " + port);`,
  "",
].join("\n");

/** The host half: `start` serves its page; its components ask `page` for the address with the token; `report` says what
 *  `serve` gave (or why it was refused). */
const HOST = [
  "// The acceptance run's servers fixture (written by the run).",
  "let api;",
  "let served;",
  "export async function start(a) { api = a; }",
  "export async function stop() {}",
  "async function serve(program, script) {",
  "  if (served !== undefined) return served;",
  `  try { const r = await api.outside.serve(program, [script, "\${port}", "\${tokenFile}"], { readyLine: "${SERVERS_READY}", name: "${SERVERS_NAME}" }); served = { url: r.url, token: r.token }; }`,
  "  catch (e) { served = { error: String((e && e.message) || e).slice(0, 300) }; }",
  "  return served;",
  "}",
  "export async function report(args) {",
  "  const s = await serve(args.program, args.script);",
  "  return s.error !== undefined ? { error: s.error } : { url: s.url, token: s.token.length };",
  "}",
  "export const ui = {",
  "  page: async () => (served === undefined || served.error !== undefined ? null : `${served.url}?token=${served.token}`),",
  "};",
  "",
].join("\n");

/** The component: asks its host half for the page's address (each second until the run has started the server) and
 *  frames it. */
const CLIENT = [
  "// The acceptance run's servers fixture page (written by the run).",
  "import { useEffect, useState } from \"react\";",
  "import { usePluginApi } from \"@waifucave/moss-plugin-sdk/ui\";",
  "export function AccServersPanel() {",
  "  const api = usePluginApi();",
  "  const [src, setSrc] = useState(null);",
  "  useEffect(() => {",
  "    let live = true;",
  "    void (async () => {",
  "      for (let i = 0; i < 180 && live; i++) {",
  "        const s = await api.host.call(\"page\").catch(() => null);",
  "        if (typeof s === \"string\") { setSrc(s); return; }",
  "        await new Promise((r) => setTimeout(r, 1000));",
  "      }",
  "    })();",
  "    return () => { live = false; };",
  "  }, []);",
  "  return src === null ? <div data-acc-servers=\"waiting\">waiting</div> : <iframe data-acc-servers=\"frame\" title=\"acc-servers\" src={src} style={{ width: \"100%\", height: 200, border: 0 }} />;",
  "}",
  "",
].join("\n");

export interface ServersFixture { dir: string; program: string; script: string }

/** The plugin (`src/acc-servers`) and the server's script (`bin/acc-servers.js`); `bun` is the program the server runs
 *  as, the run's own Bun, an absolute path outside every folder of MOSS's and the plugin's. */
export function writeServers(src: string, bin: string, bun: string): ServersFixture {
  mkdirSync(bin, { recursive: true });
  const script = join(bin, "acc-servers.js");
  writeFileSync(script, SERVER);
  const dir = join(src, SERVERS_ID);
  mkdirSync(join(dir, "host"), { recursive: true });
  mkdirSync(join(dir, "client"), { recursive: true });
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "assets", "icon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"><rect width=\"16\" height=\"16\" rx=\"3\"/></svg>\n");
  writeFileSync(join(dir, "moss.json"), `${JSON.stringify({
    manifest: 1, id: SERVERS_ID, name: "Servers page", version: "1.0.0", engines: { moss: "^1.0.0" },
    client: { entry: "client/index.tsx" },
    host: { entry: "host/index.js", runtime: "bun", process: "own", outside: { servers: [{ name: SERVERS_NAME, program: bun }] } },
    contributes: {
      commands: [{ name: "report", description: "Starts its server and says what serve gave", handler: "report", args: { type: "object", properties: { program: { type: "string", maxLength: 1024 }, script: { type: "string", maxLength: 1024 } }, additionalProperties: false } }],
      ui: [{ spot: "sidebar.app", id: "acc-servers-app", component: "AccServersPanel", title: "Servers page", icon: "assets/icon.svg", opens: "acc-servers", order: 961 }],
    },
  }, null, 2)}\n`);
  writeFileSync(join(dir, "package.json"), "{\"type\":\"module\"}\n");
  writeFileSync(join(dir, "host", "index.js"), HOST);
  writeFileSync(join(dir, "client", "index.tsx"), CLIENT);
  return { dir, program: bun, script };
}

/** What `report` answered: the server's address and its token's length, or why `serve` was refused. */
export interface ServeReport { url?: string; token?: number; error?: string }
/** What the run read of the panel's frame through DevTools: its address and its body's text (undefined: no such frame). */
export interface FrameRead { url: string; body: string; /** The nested frame the page holds from its own origin: its address (no query) and body. */ nested?: { url: string; body: string } }

/** What is wrong with the row; empty when the OK card said the server runs as you outside the sandbox and that its
 *  panel shows its servers' pages, `serve` answered a loopback address and a token, and a frame on that address showed
 *  the server's page. */
export function serversWrong(o: { card: string; report: ServeReport | undefined; frame: FrameRead | undefined }): string[] {
  const wrong: string[] = [];
  if (!o.card.includes("Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running as a server on this environment")) wrong.push("its OK card doesn't say it runs a program as you outside the sandbox, as a server");
  if (!o.card.includes("Its panel shows pages its own servers serve on this environment.")) wrong.push("its OK card doesn't say its panel shows its own servers' pages");
  const r = o.report;
  if (r === undefined) wrong.push("its report gave nothing");
  else if (r.error !== undefined) wrong.push(`outside.serve was refused: ${r.error}`);
  else {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(r.url ?? "")) wrong.push(`outside.serve answered ${JSON.stringify(r.url)}, not a 127.0.0.1 address`);
    if (r.token !== 64) wrong.push(`its token is ${String(r.token)} characters, not 64`);
  }
  if (o.frame === undefined) wrong.push("no frame of the app showed the server's page");
  else {
    if (r?.url !== undefined && !o.frame.url.startsWith(r.url)) wrong.push(`the frame shows ${o.frame.url.slice(0, 120)}, not the server's address`);
    if (!o.frame.body.includes(SERVERS_BODY)) wrong.push(`the frame's page says ${JSON.stringify(o.frame.body.slice(0, 120))}, not the server's page`);
    if (o.frame.nested === undefined) wrong.push("the page's own nested frame (another path of its origin) was not drawn");
    else if (!o.frame.nested.body.includes(NESTED_BODY)) wrong.push(`the nested frame says ${JSON.stringify(o.frame.nested.body.slice(0, 120))}, not its own page`);
  }
  return wrong;
}

const stateOf = async (ctx: ExampleCtx, id: string) => (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id }).catch(() => undefined))?.plugin.state;

/** The row: installs the fixture from its folder over the core's door (the run's own Bun is the server's program), reads what `outside.serve`
 *  answered through the plugin's own command, opens the plugin's sidebar page and reads the frame it draws from the
 *  server's address (a document of DevTools: its body is the server's). The token is never printed: the frame's address is
 *  read without its query. */
export async function outsideServersStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  const fixture = writeServers(join(ctx.root, "servers-src"), join(ctx.root, "servers-bin"), process.execPath);
  try {
    // Installed from its folder over the core's door. The row before it (Mochi Maker) closes its panel, which held unsaved work; while
    // a panel holds such work the shell asks "Leave this tab?" before any tab change and nothing here answers it, so the Plugins page
    // is not driven through the sidebar by this row (run 48901736611, row 182).
    const installed = await rpc.request<{ id: string }>("plugin.install", { source: { from: "folder", path: fixture.dir } }, 60_000);
    if (installed.id !== SERVERS_ID) fail(`the fixture installed as ${installed.id}`);
    const ok = await until(`${SERVERS_ID}'s OK card`, 60_000, async () => (await rpc.request<{ cards: { id: string; kind: string; pluginId?: string }[] }>("card.list", {})).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === SERVERS_ID));
    const text = JSON.stringify((await rpc.request<{ card: unknown }>("card.get", { id: ok.id })).card);
    await ctx.pressCard(`${SERVERS_ID}'s OK card`, (c) => c.id === ok.id);
    await until(`${SERVERS_ID} running after its OK`, 60_000, async () => ((await stateOf(ctx, SERVERS_ID)) === "running" ? true : undefined));
    done.push(`installed from its folder behind one OK card ${ok.id}`);
    const ran = await rpc.request<{ result?: ServeReport }>("command.run", { name: `${SERVERS_ID}.report`, args: { program: fixture.program, script: fixture.script } }, 90_000);
    const report = ran.result;
    let lastPress = 0;
    let dump = "";
    // What was seen so far, so that a failure names the part that was missing (the top page, or the frame it nests).
    let seenPage: { url: string; body: string } | undefined;
    let seenNested: { url: string; body: string } | undefined;
    const frame = await until("a frame on the server's address with its page, and the frame it nests", 90_000, async () => {
      const docs = await cdp.documents();
      const page = report?.url === undefined ? undefined : docs.find((d) => d.url.startsWith(report.url!) && d.text.includes(SERVERS_BODY));
      if (page !== undefined) {
        seenPage = { url: page.url.split("?")[0]!, body: page.text };
        // The nested frame is a same-site child of the page, so it shares the page's process and is usually no target of its own: it is read
        // from the page's own session (same origin, so its document is reachable), and from a target of its own if it ever shows up as one.
        const own = docs.find((d) => d.url.startsWith(`${report!.url}nested`) && d.text.includes(NESTED_BODY));
        const inPage = own !== undefined ? undefined : await cdp.evaluate(page.session, `(() => { const f = document.querySelector('iframe[title="nested"]'); const d = f && f.contentDocument; return d ? JSON.stringify({ u: d.location.href, t: (d.body && d.body.innerText || '').slice(0, 400) }) : ''; })()`).catch(() => "");
        const read = own !== undefined ? { url: own.url, text: own.text } : typeof inPage === "string" && inPage !== "" ? (() => { const o = JSON.parse(inPage) as { u: string; t: string }; return { url: o.u, text: o.t }; })() : undefined;
        if (read !== undefined) {
          seenNested = { url: read.url.split("?")[0]!, body: read.text };
          if (read.url.startsWith(`${report!.url}nested`) && read.text.includes(NESTED_BODY)) return { ...seenPage, nested: seenNested } satisfies FrameRead;
        }
      }
      // The window reloads to frame a layer installed after it was served: the app button is pressed again until the page is drawn.
      if (Date.now() - lastPress > 6_000) {
        lastPress = Date.now();
        await clickTree(cdp, "its app button in the sidebar", SIDEBAR_ITEMS, "Servers page", 10_000).catch(() => undefined);
      }
      return undefined;
    }, async () => {
      // What the window showed instead (an error page's own words) and what the app logged about a refused request: no query, so no token.
      const docs = await cdp.documents();
      const errors = docs.filter((d) => d.url.startsWith("chrome-error:")).map((d) => d.text.replace(/\s+/g, " ").slice(0, 160));
      const logged = ctx.appLog().split("\n").filter((l) => /layers: (refused|cancelled|a frame tried)|127\.0\.0\.1|localhost/.test(l)).slice(-6).map((l) => l.replace(/^\S+\s+/, "").replace(/([?&](token|tkn)=)[^&\s]*/g, "$1…").slice(0, 200));
      return `serve said ${JSON.stringify(report === undefined ? null : { url: report.url, error: report.error })}; documents: ${docs.map((d) => d.url.split("?")[0]!.slice(0, 60)).join(" | ")}; error pages say: ${errors.join(" | ") || "none"}; the app log: ${logged.join(" || ") || "nothing"}`;
    }).catch((err: unknown) => { dump = ` (${(err as Error).message.slice(0, 600)})`; return undefined; });
    const wrong = serversWrong({ card: text, report, frame: frame ?? (seenPage === undefined ? undefined : { ...seenPage, nested: seenNested }) });
    if (wrong.length > 0) fail(`${wrong.join("; ")}${dump}`);
    done.push(`outside.serve answered ${report!.url} and a ${report!.token}-character token; a frame on it drew the server's page and the frame that page nests from its own origin drew its own`);
    return done.join("; ");
  } finally {
    await leave(ctx, SERVERS_ID);
  }
}
