// `Panel`: what a session's agent asks to have shown beside its conversation, which files it may show, and who is offered it.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { panelCall, type PanelShow } from "../bridge/panel";
import { World } from "./world";

setDefaultTimeout(60_000);
let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

const ROOT = process.platform === "win32" ? "C:\\work\\shop" : "/work/shop";
async function call(input: unknown, o: { allowed?: boolean; there?: "file" | "folder" | "gone" } = {}) {
  const shown: PanelShow[] = [], read: string[] = [], asked: string[] = [];
  const r = await panelCall(input, {
    root: ROOT, show: (w) => shown.push(w), treePath: (real) => `home/Studio/${real.slice(ROOT.length - 4).split("\\").join("/")}`, look: async () => o.there ?? "file",
    mayOpen: async (url) => { asked.push(url); return o.allowed === false ? { allowed: false, message: "WebFetch was refused." } : { allowed: true }; },
    mayRead: async (p) => { read.push(p); return o.allowed === false ? { allowed: false, message: "Read was refused: a read rule covers it." } : { allowed: true }; },
  });
  return { ...r, shown, read, asked };
}

test("a file, the changes, one changed file, the background tasks, and taken back", async () => {
  expect((await call({ do: "show", what: "file", path: "src/a.ts" })).shown).toEqual([{ what: "file", path: "home/Studio/shop/src/a.ts" }]);
  expect((await call({ do: "show", what: "changes" })).shown).toEqual([{ what: "changes" }]);
  expect((await call({ do: "show", what: "changes", path: join(ROOT, "src", "b.ts") })).shown).toEqual([{ what: "changes", path: "src/b.ts" }]);
  expect((await call({ do: "show", what: "tasks" })).shown).toEqual([{ what: "tasks" }]);
  expect((await call({ do: "close" })).shown).toEqual([{ what: "nothing" }]);
});

test("a file outside the folder, one that isn't there, a folder and one the read rules keep are not shown, and the agent is told why", async () => {
  for (const [input, o, said] of [
    [{ do: "show", what: "file", path: "../other/a.ts" }, {}, "isn't in this session's folder"],
    [{ do: "show", what: "file", path: "a.ts" }, { there: "gone" }, "isn't there"],
    [{ do: "show", what: "file", path: "src" }, { there: "folder" }, "That is a folder"],
    [{ do: "show", what: "file", path: ".env" }, { allowed: false }, "a read rule covers it"],
    [{ do: "show", what: "drawing" }, {}, "Panel shows what"],
    [{ do: "raise" }, {}, "Panel takes do"],
  ] as const) {
    const r = await call(input, o);
    expect([r.isError, r.shown]).toEqual([true, []]);
    expect(r.text).toContain(said);
  }
});

test("a web page: asked about as the session's own page reading, shown once allowed; no address, another kind of address and one with a sign-in are not", async () => {
  const ok = await call({ do: "show", what: "page", url: "http://localhost:5173/shop" });
  expect([ok.isError, ok.asked, ok.shown]).toEqual([false, ["http://localhost:5173/shop"], [{ what: "page", url: "http://localhost:5173/shop" }]]);
  const no = await call({ do: "show", what: "page", url: "https://example.com" }, { allowed: false });
  expect([no.isError, no.text, no.shown]).toEqual([true, "WebFetch was refused.", []]);
  for (const url of [undefined, "", "example.com", "file:///etc/hosts", "javascript:alert(1)", "https://name:word@example.com/"]) {
    const r = await call({ do: "show", what: "page", url });
    expect([url, r.isError, r.asked, r.shown]).toEqual([url, true, [], []]);
  }
});

test("a page goes by the rule of the session's own WebFetch: the same judge, none without that tool, and no site MOSS keeps closed", async () => {
  const shown: PanelShow[] = [], judged: { served: string; input: unknown }[] = [];
  let offered = true, yes = true;
  const w = world = new World({
    panel: { show: (_id, what) => void shown.push(what), treePath: () => undefined, closedSite: (url) => (url.includes("closed.example") ? "closed.example" : undefined) },
    pluginTools: {
      tools: async () => (offered ? [{ name: "moss__WebFetch", description: "Reads a page.", inputSchema: { type: "object" } }] : []),
      call: async () => ({ content: [], isError: false }),
      judge: async (_s, _ctx, c) => { judged.push({ served: c.served, input: c.input }); return yes ? { allowed: true } : { allowed: false, message: "The person said no." }; },
    },
  });
  const start = async (n: string) => (await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: n, sentAt: w.clock.now() }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" })).sessionId;
  const open = async (id: string, url: string) => { const r = await w.manager.bridgeHandlers().call(id, { callId: "c1", tool: "Panel", input: { do: "show", what: "page", url } }); return [r.isError, (r.content[0] as { text: string }).text] as const; };
  const id = await start("m1");
  expect(await open(id, "https://example.com/a")).toEqual([false, expect.stringContaining("beside the conversation")]);
  expect(judged).toEqual([{ served: "mcp__moss__WebFetch", input: { url: "https://example.com/a" } }]);
  expect(shown).toEqual([{ what: "page", url: "https://example.com/a" }]);
  yes = false;
  expect(await open(id, "https://example.com/b")).toEqual([true, "The person said no."]);
  yes = true;
  expect((await open(id, "https://closed.example/x"))[1]).toContain("closed.example is on the list");
  offered = false;
  expect((await open(await start("m2"), "https://example.com/c"))[1]).toContain("no access to web pages");
  expect([judged.length, shown.length]).toEqual([2, 1]);
});

test("a coding session of the person's has it and its ask reaches the window; a bot's agent isn't offered it", async () => {
  const shown: [string, PanelShow][] = [];
  const w = world = new World({ panel: { show: (id, what) => void shown.push([id, what]), treePath: () => "home/Studio/project1/notes.md" } });
  const mine = (await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" })).sessionId;
  const bots = (await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake", prompt: "Go.", root: "home/Studio/project1" })).sessionId;
  mkdirSync(join(w.userHome, "project1"), { recursive: true });
  writeFileSync(join(w.userHome, "project1", "notes.md"), "notes");
  const h = w.manager.bridgeHandlers();
  const ask = (id: string) => h.call(id, { callId: "c1", tool: "Panel", input: { do: "show", what: "file", path: "notes.md" } });
  expect((await ask(mine)).isError).toBe(false);
  expect(shown).toEqual([[mine, { what: "file", path: "home/Studio/project1/notes.md" }]]);
  expect((await ask(bots)).isError).toBe(true);
  expect((await h.tools(bots)).tools.map((t) => t.name)).not.toContain("Panel");
});
