// The built-in browser attach broker: OpenSky's `builtin` browser over the daemon browser's own
// service. Every row drives the real service over a real socket with the fake app behind it.
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserService } from "../../src/browser/service";
import { startBrowserAttach, type BrowserAttachGate, type BrowserAttachQuery } from "../../src/browser/attach";
import { FakeApp } from "./fakes";

const bots: Record<string, string> = { "s-alpha": "alpha", "s-luna": "luna" };

interface World {
  app: FakeApp;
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

async function world(gate?: BrowserAttachGate, opts: { actCacheMs?: number } = {}): Promise<World> {
  const app = new FakeApp();
  app.cdpAnswer = (method) =>
    method === "Page.getFrameTree" ? { frameTree: { frame: { id: "f1", loaderId: "l1" } } }
    : method === "Page.createIsolatedWorld" ? { executionContextId: 7 }
    : method === "Runtime.evaluate" ? { result: { value: "ready" } }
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
    app, service, sock, server, conn: plugin, send,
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
    const read = await w.send({ method: "eval", session: "s-alpha", tab, expression: "document.readyState" });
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

  test("a request with no session is refused", async () => {
    const w = await world();
    const refused = await w.send({ method: "create", url: "https://example.com/" });
    expect(refused.ok).toBe(false);
    expect(refused.error?.message).toContain("calling session");
  });
});
