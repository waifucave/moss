// The built-in browser attach broker: OpenSky's `builtin` browser over the daemon browser's own
// service. Every row drives the real service over a real socket with the fake app behind it.
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserService } from "../../src/browser/service";
import { startBrowserAttach, type BrowserAttachGate, type BrowserAttachQuery } from "../../src/browser/attach";
import type { TabView } from "../../src/browser/contract";
import { FakeApp } from "./fakes";

const bots: Record<string, string> = { "s-alpha": "alpha", "s-luna": "luna" };

interface World {
  app: FakeApp;
  page: Page;
  service: BrowserService;
  sock: string;
  server: Server;
  conn: Socket;
  send: (req: Record<string, unknown>) => Promise<{ ok: boolean; result?: any; error?: { code: string; message: string } }>;
  /** Drops the broker's connection and waits for its next one (a plugin process that starts again). */
  reconnect(): Promise<void>;
  close(): Promise<void>;
}

let current: World | undefined;

afterEach(async () => { await current?.close(); current = undefined; });

/** The document the tab shows, as the browser's DevTools say it. */
interface Page { url: string; loader: string; state: "loading" | "complete"; unreachable?: string }

async function world(gate?: BrowserAttachGate, opts: { actCacheMs?: number; pageWaitMs?: number } = {}): Promise<World> {
  const app = new FakeApp();
  const page: Page = { url: "https://example.com/", loader: "l1", state: "complete" };
  app.cdpAnswer = (method, params) =>
    method === "Page.getFrameTree" ? { frameTree: { frame: { id: "f1", loaderId: page.loader, url: page.url, ...(page.unreachable !== undefined ? { unreachableUrl: page.unreachable } : {}) } } }
    : method === "Page.createIsolatedWorld" ? { executionContextId: 7 }
    : method === "Runtime.evaluate" ? { result: { value: params?.expression === "document.readyState" && page.state !== "complete" ? page.state : params?.expression === "document.readyState" ? "complete" : "ready" } }
    : {};
  app.answers.screenshot = { format: "png", data: "AA==", width: 1280, height: 800, takenAt: 1_700_000_000_000 };
  const service = new BrowserService({ computer: "Studio", app: () => app });
  const dir = mkdtempSync(join(tmpdir(), "moss-attach-"));
  const sock = join(dir, "builtin.sock");
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(sock, () => resolve()));
  const accepted = new Promise<Socket>((resolve) => server.once("connection", (s) => resolve(s)));
  const broker = startBrowserAttach({
    service: () => service,
    botOf: (session) => bots[session],
    ...(gate !== undefined ? { gate } : {}),
    ...(opts.actCacheMs !== undefined ? { actCacheMs: opts.actCacheMs } : {}),
    ...(opts.pageWaitMs !== undefined ? { pageWaitMs: opts.pageWaitMs } : {}),
    socketPaths: [sock],
    retryMs: 50,
  });
  // The plugin side: the broker connects into this listener, as the real plugin's listener takes it;
  // lines go out and back on that one connection, by id.
  let plugin = await accepted;
  let seq = 0;
  let buffer = "";
  const waiters = new Map<string, (v: { ok: boolean; result?: any; error?: { code: string; message: string } }) => void>();
  const wire = (conn: Socket) => {
    conn.setEncoding("utf8");
    conn.on("data", (chunk: string) => {
      buffer += chunk;
      let at: number;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as { id: string; ok: boolean; result?: unknown; error?: { code: string; message: string } };
        waiters.get(msg.id)?.(msg);
        waiters.delete(msg.id);
      }
    });
  };
  wire(plugin);
  const send = (req: Record<string, unknown>) => {
    const id = `t${++seq}`;
    return new Promise<{ ok: boolean; result?: any; error?: { code: string; message: string } }>((resolve) => {
      waiters.set(id, resolve);
      plugin.write(`${JSON.stringify({ id, ...req })}\n`);
    });
  };
  const w: World = {
    app, page, service, sock, server, conn: plugin, send,
    async reconnect() {
      const next = new Promise<Socket>((resolve) => server.once("connection", (s) => resolve(s)));
      plugin.destroy();
      plugin = await next;
      buffer = "";
      wire(plugin);
      w.conn = plugin;
    },
    async close() {
      await broker.close();
      plugin.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
  current = w;
  return w;
}

describe("the built-in browser attach", () => {
  test("a bot's session opens its bot's tab there and sees only its own; a coding session its own", async () => {
    const w = await world();
    const made = await w.send({ method: "create", session: "s-alpha", url: "https://example.com/" });
    expect(made.ok).toBe(true);
    const tab = made.result.tab as string;
    expect(w.service.ownTabs({ kind: "agent", bot: "alpha", session: "s-alpha" }, { kind: "bot", bot: "alpha" }).map((t) => t.id)).toEqual([tab]);
    expect((await w.send({ method: "list", session: "s-alpha" })).result.tabs.map((t: { id: string }) => t.id)).toEqual([tab]);
    expect((await w.send({ method: "list", session: "s-luna" })).result.tabs).toEqual([]);
    const stolen = await w.send({ method: "facts", session: "s-luna", tab });
    expect(stolen.ok).toBe(false);
    const coding = await w.send({ method: "create", session: "s-code", url: "https://example.org/" });
    expect(w.service.ownTabs({ kind: "agent", session: "s-code" }, { kind: "session", session: "s-code" }).map((t) => t.id)).toEqual([coding.result.tab]);
  });

  test("a dangerous site is refused before it opens, in the shared floor's words", async () => {
    const w = await world();
    const refused = await w.send({ method: "create", session: "s-alpha", url: "https://pastebin.com/raw/x" });
    expect(refused.ok).toBe(false);
    expect(refused.error?.message).toContain("pastebin.com");
    expect(w.app.tabs.size).toBe(0);
  });

  test("the Browser tool turned off refuses the attach; ask cards acting input only", async () => {
    const asked: BrowserAttachQuery[] = [];
    const w = await world(async (q) => {
      asked.push(q);
      if (q.session === "s-luna") return "The user turned the tool Browser off in Settings, so it isn't available.";
      if (q.action === "act") return "Refused: click and type on example.com was refused (the person declined it).";
      return undefined;
    });
    expect((await w.send({ method: "create", session: "s-luna", url: "https://example.com/" })).ok).toBe(false);
    const made = await w.send({ method: "create", session: "s-alpha", url: "https://example.com/" });
    expect(made.ok).toBe(true);
    const tab = made.result.tab as string;
    const read = await w.send({ method: "eval", session: "s-alpha", tab, expression: "document.title" });
    expect(read).toMatchObject({ ok: true, result: { value: "ready" } });
    const acted = await w.send({ method: "cdp", session: "s-alpha", tab, cdpMethod: "Input.insertText", params: { text: "hi" } });
    expect(acted.ok).toBe(false);
    expect(acted.error?.message).toContain("declined");
    expect(asked.some((q) => q.action === "act" && q.host === "example.com")).toBe(true);
  });

  test("only keyboard and pointer input passes as DevTools; a held tab refuses acts but still pictures", async () => {
    const w = await world();
    const made = await w.send({ method: "create", session: "s-alpha", url: "https://example.com/" });
    const tab = made.result.tab as string;
    const bad = await w.send({ method: "cdp", session: "s-alpha", tab, cdpMethod: "Network.getAllCookies", params: {} });
    expect(bad.ok).toBe(false);
    expect(bad.error?.code).toBe("method_refused");
    w.service.hold(tab, true);
    const acted = await w.send({ method: "cdp", session: "s-alpha", tab, cdpMethod: "Input.insertText", params: { text: "hi" } });
    expect(acted.ok).toBe(false);
    expect(acted.error?.message).toContain("person is using this tab");
    const shot = await w.send({ method: "screenshot", session: "s-alpha", tab });
    expect(shot).toMatchObject({ ok: true, result: { width: 1280, height: 800, mimeType: "image/png" } });
  });

  test("one click is one act: one gate decision, made before its press is sent; scrolling only looks", async () => {
    const acted: { action: string; act?: string }[] = [];
    const w = await world(async (q) => {
      if (q.action === "act") acted.push({ action: q.action, act: q.act });
      return q.action === "act" && q.session === "s-luna" ? "Refused: the person declined it." : undefined;
    });
    const made = await w.send({ method: "create", session: "s-alpha", url: "https://example.com/" });
    const tab = made.result.tab as string;
    for (const [type] of [["mouseMoved"], ["mousePressed"], ["mouseReleased"]] as const) {
      const r = await w.send({ method: "cdp", session: "s-alpha", tab, act: 7, cdpMethod: "Input.dispatchMouseEvent", params: { type, x: 1, y: 2 } });
      expect(r.ok).toBe(true);
    }
    expect(acted).toEqual([{ action: "act", act: "click" }]);
    // A wheel is looking: it never reaches the act gate, even where acts are refused.
    const wheel = await w.send({ method: "cdp", session: "s-luna", tab: (await w.send({ method: "create", session: "s-luna", url: "https://example.com/" })).result.tab, cdpMethod: "Input.dispatchMouseEvent", params: { type: "mouseWheel", x: 1, y: 2, deltaY: 120 } });
    expect(wheel.ok).toBe(true);
    // A refused act is refused at its first request: nothing of it reaches the app.
    const lunaTab = (await w.send({ method: "list", session: "s-luna" })).result.tabs[0].id as string;
    const before = w.app.commands.length;
    const refused = await w.send({ method: "cdp", session: "s-luna", tab: lunaTab, act: 3, cdpMethod: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 1, y: 2 } });
    expect(refused.ok).toBe(false);
    expect(w.app.commands.length).toBe(before);
  });

  test("a slow card answer still covers the rest of its click: the kept time starts at the answer", async () => {
    let actGates = 0;
    const w = await world(async (q) => {
      if (q.action === "act") {
        actGates++;
        await Bun.sleep(450);
      }
      return undefined;
    }, { actCacheMs: 300 });
    const tab = (await w.send({ method: "create", session: "s-alpha", url: "https://example.com/" })).result.tab as string;
    const moved = await w.send({ method: "cdp", session: "s-alpha", tab, act: 5, cdpMethod: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 1, y: 2 } });
    expect(moved.ok).toBe(true);
    const pressed = await w.send({ method: "cdp", session: "s-alpha", tab, act: 5, cdpMethod: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 1, y: 2 } });
    expect(pressed.ok).toBe(true);
    expect(actGates).toBe(1);
  });

  test("act numbers starting again on a new connection never inherit the old run's answer", async () => {
    let actGates = 0;
    const w = await world(async (q) => {
      if (q.action === "act") actGates++;
      return q.session === "s-alpha" && actGates > 1 ? "Refused: the person declined it." : undefined;
    });
    const tab = (await w.send({ method: "create", session: "s-alpha", url: "https://example.com/" })).result.tab as string;
    const first = await w.send({ method: "cdp", session: "s-alpha", tab, act: 1, cdpMethod: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 1, y: 2 } });
    expect(first.ok).toBe(true);
    await w.reconnect();
    const again = await w.send({ method: "cdp", session: "s-alpha", tab, act: 1, cdpMethod: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 1, y: 2 } });
    expect(actGates).toBe(2);
    expect(again.ok).toBe(false);
  });

  const settles = async (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
  const report = (w: World, id: string, over: Partial<TabView>) => w.service.report([{ kind: "changed", tab: { ...w.app.tabs.get(id)!, ...over } }]);

  test("an opened page is answered once it is there: not while the tab still has the empty page it was made with, nor while the page loads", async () => {
    const w = await world();
    Object.assign(w.page, { url: "about:blank", loader: "l0" });
    const made = w.send({ method: "create", session: "s-alpha", url: "https://example.com/" });
    expect(await settles(made, 250)).toBe(false);
    Object.assign(w.page, { url: "https://example.com/", loader: "l1", state: "loading" });
    expect(await settles(made, 250)).toBe(false);
    report(w, [...w.app.tabs.keys()][0]!, { title: "Example Domain" });
    w.page.state = "complete";
    expect(await made).toMatchObject({ ok: true, result: { url: "https://example.com/", title: "Example Domain" } });
  });

  test("a page the tab goes to is answered once it is there; one that never finishes at the limit, with what there is", async () => {
    const w = await world(undefined, { pageWaitMs: 600 });
    const tab = (await w.send({ method: "create", session: "s-alpha", url: "https://example.com/" })).result.tab as string;
    const gone = w.send({ method: "navigate", session: "s-alpha", tab, url: "https://example.com/next" });
    expect(await settles(gone, 250)).toBe(false);
    Object.assign(w.page, { url: "https://example.com/next", loader: "l2" });
    expect((await gone).ok).toBe(true);
    // Never done: the limit answers it.
    const at = Date.now();
    expect((await w.send({ method: "navigate", session: "s-alpha", tab, url: "https://example.com/slow" })).ok).toBe(true);
    expect(Date.now() - at).toBeGreaterThanOrEqual(550);
  });

  test("a tab opened with no page and then sent to one, as OpenSky does it: the blank tab, which answers nothing before it goes somewhere, isn't asked", async () => {
    const w = await world();
    const answer = w.app.cdpAnswer!;
    const sent = () => w.app.commands.some((c) => c.command.kind === "navigate");
    const early: string[] = [];
    // As Chromium: a tab that has never shown a page holds every question until its first navigation.
    w.app.cdpAnswer = (method, params) => {
      if (sent()) return answer(method, params);
      early.push(method);
      return new Promise(() => undefined);
    };
    const tab = (await w.send({ method: "create", session: "s-alpha" })).result.tab as string;
    const at = Date.now();
    expect((await w.send({ method: "navigate", session: "s-alpha", tab, url: "https://example.com/" })).ok).toBe(true);
    expect(early).toEqual([]);
    expect(Date.now() - at).toBeLessThan(900);
  });

  test("while the tab loads the page isn't asked; a question it never answers, put to it as the page changes, is asked again", async () => {
    const w = await world();
    let asked = 0;
    const answer = w.app.cdpAnswer!;
    w.app.cdpAnswer = (method, params) => (method === "Page.getFrameTree" && ++asked === 1 ? new Promise(() => undefined) : answer(method, params));
    const made = await w.send({ method: "create", session: "s-alpha", url: "https://example.com/" });
    expect(made.ok).toBe(true);
    expect(asked).toBeGreaterThan(1);
    const tab = made.result.tab as string;
    const gone = w.send({ method: "navigate", session: "s-alpha", tab, url: "https://example.com/next" });
    await new Promise((r) => setTimeout(r, 60));
    report(w, tab, { loading: true });
    await new Promise((r) => setTimeout(r, 150));
    asked = 1;
    expect(await settles(gone, 300)).toBe(false);
    expect(asked).toBe(1);
    Object.assign(w.page, { url: "https://example.com/next", loader: "l2" });
    report(w, tab, { loading: false });
    expect((await gone).ok).toBe(true);
  });

  test("a move within the page brings no new document, and isn't waited for", async () => {
    const w = await world(undefined, { pageWaitMs: 3_000 });
    const tab = (await w.send({ method: "create", session: "s-alpha", url: "https://example.com/" })).result.tab as string;
    const at = Date.now();
    expect((await w.send({ method: "navigate", session: "s-alpha", tab, url: "https://example.com/#part" })).ok).toBe(true);
    expect(Date.now() - at).toBeLessThan(1_500);
  });

  test("a page that didn't load is an error with its reason, never an empty page: opened, gone to, read, pictured; the next page that loads reads again", async () => {
    const w = await world();
    // Opened: the bot is told, and no tab is left behind.
    Object.assign(w.page, { url: "chrome-error://chromewebdata/", loader: "l1", unreachable: "https://down.example/" });
    const opening = w.send({ method: "create", session: "s-alpha", url: "https://down.example/" });
    await new Promise((r) => setTimeout(r, 60));
    report(w, [...w.app.tabs.keys()][0]!, { failed: "ERR_CONNECTION_REFUSED" });
    expect(await opening).toMatchObject({ ok: false, error: { code: "page_failed", message: "The page https://down.example/ didn't load: ERR_CONNECTION_REFUSED. The tab shows nothing of it." } });
    expect(w.app.tabs.size).toBe(0);
    // Gone to: the tab stays, and says the same to whoever reads it or takes its picture.
    Object.assign(w.page, { url: "https://example.com/", loader: "l2", unreachable: undefined });
    const tab = (await w.send({ method: "create", session: "s-alpha", url: "https://example.com/" })).result.tab as string;
    const going = w.send({ method: "navigate", session: "s-alpha", tab, url: "https://down.example/" });
    await new Promise((r) => setTimeout(r, 60));
    Object.assign(w.page, { url: "chrome-error://chromewebdata/", loader: "l3", unreachable: "https://down.example/" });
    report(w, tab, { url: "https://down.example/", failed: "ERR_NAME_NOT_RESOLVED" });
    expect((await going).error?.message).toContain("didn't load: ERR_NAME_NOT_RESOLVED");
    expect(w.app.tabs.has(tab)).toBe(true);
    expect((await w.send({ method: "eval", session: "s-alpha", tab, expression: "document.title" })).error?.code).toBe("page_failed");
    expect((await w.send({ method: "screenshot", session: "s-alpha", tab })).error?.code).toBe("page_failed");
    // The site is back: a reload brings it, and it reads as ever.
    const again = w.send({ method: "reload", session: "s-alpha", tab });
    await new Promise((r) => setTimeout(r, 60));
    Object.assign(w.page, { url: "https://down.example/", loader: "l4", unreachable: undefined });
    report(w, tab, { url: "https://down.example/", failed: undefined });
    expect((await again).ok).toBe(true);
    expect(await w.send({ method: "eval", session: "s-alpha", tab, expression: "document.title" })).toMatchObject({ ok: true, result: { value: "ready" } });
  });

  test("a request with no session is refused", async () => {
    const w = await world();
    const refused = await w.send({ method: "create", url: "https://example.com/" });
    expect(refused.ok).toBe(false);
    expect(refused.error?.message).toContain("calling session");
  });
});
