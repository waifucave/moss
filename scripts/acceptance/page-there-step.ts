// A connector's page (MCP Apps) of a session kept on another environment, on the two real engines of the `computers` unit joined by the real link: asked
// for from MOSS Code on Alpha, the connector on Beta offers its form; Alpha opens the page and answers it through Beta, its own state is kept there, what
// its button asks for waits for a yes and runs on Beta, and the page itself is read from Beta by its address.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ISSUE_FORM, mcpAppFixture } from "./mcp-app-fixture";
import type { MoveSessionDeps } from "./move-session-step";

export const PAGE_THERE_STEP = "MCP Apps · a session on Beta used from MOSS Code on Alpha: its connector offers the form, Alpha shows the page and answers it through Beta, its button waits for a yes and runs there once, and it opens again with its own state after Beta starts again";

type Ev = { type?: string; callId?: string; app?: { resourceUri?: string } };
type Page = { html: string; csp: string; modes?: string[] };
type Reply = { messages: { id?: number; result?: Record<string, unknown>; error?: { message: string } }[] };

export async function pageThereStep(d: MoveSessionDeps): Promise<string> {
  await d.prepareBeta();
  const app = mcpAppFixture({ name: "acc-there", tools: "app" });
  let plugin: string | undefined;
  try {
    const added = await d.until("Beta to take the connector", 120_000, () => d.request<{ id: string; card?: string }>("Beta", "plugin.install", { source: { from: "wrap", kind: "mcp-url", value: app.url } }, 60_000).catch(() => undefined), 2_000);
    plugin = added.id;
    await d.until("the connector's card answered on Beta", 60_000, () => d.approve("Beta", (c) => c.kind === "plugin-ok" && (c.id === added.card || c.pluginId === added.id)));
    await d.until("its tools listed on Beta", 90_000, () => (app.seen.includes("tools/list") ? true : undefined));

    mkdirSync(join(d.home("Beta"), "page-row"), { recursive: true });
    const id = (await d.request<{ session: string }>("Alpha", "agent.start", { backend: "moss-code", computer: "Beta", root: "home/Beta/page-row", prompt: "ACCEPTANCE-TAG-PAGE-ROW" }, 120_000)).session;
    const idle = async () => ((await d.request<{ session: { status: string } }>("Beta", "session.get", { id }).catch(() => undefined))?.session.status === "idle" ? true : undefined);
    await d.until("the first turn's end on Beta", 120_000, async () => (d.sent().some((r) => r.said.includes("ACCEPTANCE-TAG-PAGE-ROW")) ? idle() : undefined));
    await d.request("Alpha", "session.send", { id, message: { text: "ACCEPTANCE-CALL Issue {}", clientMessageId: crypto.randomUUID() } }, 60_000);
    const shown = await d.until("the page on the result, on Beta", 120_000, async () => {
      await d.approve("Beta", (c) => c.session === id);
      return (await d.request<{ events: Ev[] }>("Beta", "session.history", { id, limit: 200 })).events.find((e) => e.type === "tool_result" && e.app?.resourceUri === "ui://acc/issue");
    });
    await d.until("that turn's end on Beta", 120_000, idle);
    if (app.issues() !== 0 || !d.sent().some((r) => r.whole.includes(ISSUE_FORM))) d.fail(`asked for in MOSS Code on Alpha, the issue was written ${app.issues()} time(s) and no form came`);

    const page = { session: id, callId: shown.callId! };
    let n = 0;
    const ask = async (method: string, params: unknown) => {
      const at = ++n, r = await d.request<Reply>("Alpha", "mcpApp.request", { ...page, message: { jsonrpc: "2.0", id: at, method, params } }, 120_000);
      return r.messages.find((m) => m.id === at) ?? d.fail(`${method} got no answer on Alpha (${JSON.stringify(r).slice(0, 160)})`);
    };
    const start = async () => {
      const open = await d.request<Page>("Alpha", "mcpApp.open", page, 60_000);
      if (!open.html.includes('id="title"') || open.modes?.includes("fullscreen") !== true) d.fail(`Alpha was given another page (${open.html.slice(0, 80)}, modes ${String(open.modes)})`);
      return (await ask("ui/initialize", { appCapabilities: {} })).result?.["hostContext"] as { viewState?: unknown } | undefined;
    };
    await start();
    if ((await ask("ui/set-view-state", { state: { title: "Kept on Beta" } })).error !== undefined) d.fail("the page's own state wasn't kept on Beta");
    // Its button: nothing runs until the yes, which is given where the session is.
    const button = async (times: number) => {
      let ran = false;
      const call = ask("tools/call", { name: "Refresh", arguments: {} }).finally(() => { ran = true; });
      call.catch(() => undefined);
      await d.until("the page's call answered with a yes on Beta", 60_000, async () => {
        if (ran || app.refreshes() !== times - 1) d.fail("the page's call ran before its card was answered");
        return d.approve("Beta", (c) => c.session === id);
      });
      if (!JSON.stringify(await call).includes("acc-refresh-done") || app.refreshes() !== times) d.fail(`after the yes the page's calls ran ${app.refreshes()} time(s), not ${times}`);
    };
    await button(1);
    // By its address, as a session on Alpha reads the page of a connector that runs on Beta.
    const server = (await d.request<{ servers: { server: string; plugin?: string; tools: { name: string }[] }[] }>("Beta", "tool.permissions", {})).servers.find((s) => s.tools.some((t) => t.name === "Issue"))?.server;
    if (server === undefined) d.fail("Beta doesn't list the connector's tools");
    const read = await d.request<{ contents: { text?: string }[] }>("Alpha", "mcpApp.read", { environment: "Beta", server, tool: "Issue", uri: "ui://acc/issue" }, 60_000);
    if (read.contents[0]?.text?.includes('id="title"') !== true) d.fail("the page read from Beta by its address is another one");

    // Beta starts again: the page is made again from what was kept of it.
    const calls = app.seen.filter((m) => m === "tools/call:Issue").length;
    await d.prepareBeta();
    const again = await d.until("the page again after Beta's start", 120_000, () => start().catch(() => undefined), 2_000);
    if (JSON.stringify(again.viewState) !== JSON.stringify({ title: "Kept on Beta" })) d.fail(`after Beta's start the page was given back ${JSON.stringify(again.viewState)}`);
    if (app.seen.filter((m) => m === "tools/call:Issue").length !== calls) d.fail("its tool was called again after Beta's start");
    await button(2);
    return "asked for on Alpha, the form came on Beta and nothing was written; Alpha opened the page and it answered through Beta, its button ran once after the yes there; read by its address too; after Beta's start it opened again with its own state and no new call, and its button ran again after a yes";
  } finally {
    if (plugin !== undefined) {
      const rm = await d.request<{ card?: string }>("Beta", "plugin.remove", { id: plugin }).catch(() => undefined);
      if (rm?.card !== undefined) await d.until("the connector gone from Beta", 30_000, () => d.approve("Beta", (c) => c.id === rm.card)).catch(() => undefined);
    }
    app.stop();
  }
}
