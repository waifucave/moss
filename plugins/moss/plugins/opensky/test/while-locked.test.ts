// What a bot can do with a Mac's apps while its screen is locked: the REAL OpenSky at this plugin's pin beside MOSS's own answers, display, lock and unlock
// card. The Mac is a stand-in (OpenSky's in-memory apps with a lock), so nothing on this machine is looked at or locked. It needs the runtime, as
// app-access.test.ts does.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { RUNTIME_DIR } from "../scripts/fetch-runtime";
import { ACCESS_META, ACCESS_VERSION, AccessQuestion, AppAccess, type AccessAsker } from "../../../../../packages/core/src/approvals/app-access";
import { MossApprovalBroker } from "../../../../../packages/core/src/approvals/broker";
import { ScreenLock, askedLine, unlockedLine } from "../../../../../packages/core/src/approvals/screen-lock";
import { ASIDE_TAKES, AsideQuestion, ScreenUseList, asideAnswer } from "../../../../../packages/core/src/approvals/screen-use";
import { UnlockCards } from "../../../../../packages/core/src/approvals/unlock-card";
import { Listeners } from "../../../../../packages/core/src/contracts/common";
import { FakeClock } from "../../../../../packages/core/src/contracts/fakes/clock";
import type { McpChannel } from "../../../../../packages/core/src/contracts/plugin-host";
import { PluginMcp } from "../../../../../packages/core/src/runtime-sdk/turn-loop/plugin-mcp";

setDefaultTimeout(60_000);
const at = (file: string): string => join(RUNTIME_DIR, "src", file);
const present = existsSync(at("cli.mjs"));
const row = present ? test : test.skip;

/** OpenSky's in-memory apps on a Mac with a lock. */
async function lockedMac() {
  const { createMemoryBackend } = await import(at("backends/memory.mjs"));
  const mac = createMemoryBackend();
  mac.platform = "macos";
  mac.login = { locked: true, stamp: "locked" };
  mac.lockState = async () => ({ ...mac.login });
  mac.lockedState = async (query: string, _app: unknown, stamp: string, file: string | null, pictureOnly: boolean) => {
    const app = await mac.identifyApp(query);
    mac.configure(app.id, { isRunning: true });
    mac.events.push({ type: "locked_read", pictureOnly });
    if (file) writeFileSync(file, new Uint8Array([255, 216, 255, 217]));
    return { stamp, app, menus: [{ names: ["File", "New"], path: [2, 0, 0], enabled: true }], title: "Test", fileWritten: Boolean(file), width: 40, height: 20 };
  };
  mac.pressLockedMenu = async (id: string) => { mac.events.push({ type: "menu", id }); };
  return mac;
}

async function world(temp: string, agent = false) {
  const { Sky } = await import(at("sky.mjs"));
  const { attachMcp } = await import(at("repl/server.mjs"));
  const mac = await lockedMac(), signs: string[] = [], windows: boolean[] = [], told: string[] = [];
  mac.pill = async (state: { owner?: unknown }) => { signs.push(JSON.stringify(state?.owner ?? null)); return { applied: true }; };
  const open = async (): Promise<McpChannel> => {
    const input = new PassThrough(), output = new PassThrough(), out = new Listeners<Record<string, unknown>>();
    let buf = "", closed = false;
    output.setEncoding("utf8");
    output.on("data", (d: string) => {
      buf += d;
      for (let i: number; (i = buf.indexOf("\n")) >= 0;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim() !== "") out.emit(JSON.parse(line) as Record<string, unknown>); }
    });
    const attached = await attachMcp({ input, output, sky: new Sky(mac, { captureRoot: temp }), host: "moss" });
    return {
      send(m: Record<string, unknown>) { input.write(`${JSON.stringify(m)}\n`); }, onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn),
      close() { closed = true; attached.close(); }, get closed() { return closed; },
    } as unknown as McpChannel;
  };
  const entry = { point: "mcpServers", pluginId: "moss/opensky", ref: "mcpServers/opensky", entryId: "opensky", value: { type: "stdio", name: "opensky", command: "x", tools: { "*": "preload" } }, state: "active" };
  const registry = {
    entries: (point: string) => (point === "mcpServers" ? [entry] : []), get: (id: string) => ({ id, source: "bundled", folder: temp, enabled: true, state: "running" }),
    list: () => [], points: () => [], watch: () => () => {},
  };
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic" });
  broker.setBotNames(() => "Alpha");
  const cards = new UnlockCards(() => broker);
  const lock: ScreenLock = new ScreenLock({
    display: { need: async () => (mac.login.locked ? "locked" : "on"), waitFor: () => {}, forget: () => {}, ended: () => {} }, computer: () => "Delta", tell: (_s, t) => told.push(t), waits: () => {},
    opener: { kept: async () => true, enter: async () => true, unlock: async () => { mac.login = { locked: false, stamp: "open" }; return "unlocked"; }, lock: async () => {}, forget: async () => {} } as never,
    cards, key: async () => ({ key: "k", open: () => undefined }), behind: () => mcp.worksWhileLocked(), agentWaitMs: 5_000,
  });
  const use = new ScreenUseList({ now: () => 1, small: () => true, changed: (now) => { windows.push(now.list.length > 0); }, roomMs: 0 });
  const everything = ["com.opensky.Notes", "foreground"].map((id) => ({ id, kind: id === "foreground" ? "foreground" as const : "app" as const, name: id, answer: "always" as const, at: 1 }));
  const access = new AppAccess({
    store: { load: () => everything, save: () => {} }, broker: () => broker, computer: () => "Delta", now: () => 1, agentWaitMs: 5_000,
    ready: (q, who, waitMs) => lock.ready(q.id, who, waitMs, q.kind === "app" && q.locked === true, mcp.worksWhileLocked()),
    acted: (q, who) => (q.kind === "foreground" ? use.used(who.session, { session: who.session, kind: "bots", name: "Alpha" }) : undefined),
  });
  const who = (session: string): AccessAsker => ({ session, bot: "alpha", waits: agent });
  const mcp: PluginMcp = new PluginMcp({
    registry: registry as never, host: {} as never, stdio: { openMcp: open } as never, self: () => "Delta", computers: () => ["Delta"],
    appAccess: {
      meta: ACCESS_META, version: ACCESS_VERSION, takes: ASIDE_TAKES,
      answer: async (q, c) => {
        const aside = AsideQuestion.safeParse(q);
        if (aside.success) return asideAnswer(aside.data, [async () => { windows.push(true); return { small: true }; }], () => lock.open(c.session));
        return access.ask(AccessQuestion.parse(q), who(c.session));
      },
    },
  });
  await mcp.refresh();
  const server = mcp.servers("bot")[0]!.server;
  const js = async (code: string) => {
    const r = await mcp.call({ server, tool: "js", input: { code }, as: { kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" } as never, session: "b_alpha" });
    return { error: r.isError === true, text: (r.content as { text?: string }[]).map((c) => c.text ?? "").join("\n") };
  };
  const press = async (option: string) => {
    const c = broker.cards()[0]!;
    expect(await broker.answer(c.id, { optionId: option, hash: c.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(c.id)!, input: "click", at: 1 } }, { role: "app" })).toBe("accepted");
  };
  /** What the person types into the card's own field, before they answer. */
  const type = async (password: string) => cards.methods(() => true)["unlock.enter"]!({ card: broker.cards()[0]!.id, password, keep: false } as never, { caller: { kind: "user", client: "app" }, role: "app" } as never);
  return { mac, mcp, broker, js, press, type, signs, windows, done: () => mac.events.map((e: { type: string }) => e.type) as string[], cards: () => broker.cards().map((c) => (c.fields.title as { text: string }).text) };
}
async function using(run: (temp: string) => Promise<void>): Promise<void> {
  const temp = mkdtempSync(join(tmpdir(), "opensky-locked-"));
  try { await run(temp); } finally { rmSync(temp, { recursive: true, force: true }); }
}

row("behind the lock a look, a menu press and opening an app go through with no card, no sign and no window; the keyboard, the mouse and the screen bring the unlock card", () => using(async (temp) => {
  const w = await world(temp);
  expect(w.mcp.worksWhileLocked()).toBe(true);
  await w.js("1"); // (The first call prints the guide.)
  // An app that isn't running is opened, looked at, and an item of its menus pressed.
  const seen = await w.js("const a = await cua.getApp('Notes');\nawait a.getAXStateAndScreenshot()");
  expect([seen.error, seen.text]).toEqual([false, expect.stringContaining("The Mac is locked. Here are the window picture and the app's menus.")]);
  const item = [...seen.text.matchAll(/^(\d+) menu item "File > New"$/gm)].at(-1)![1];
  expect(await w.js(`await a.click(${item})`)).toMatchObject({ error: false });
  expect([w.done(), w.cards(), w.signs, w.windows]).toEqual([["locked_read", "locked_read", "menu"], [], [], []]);
  // Whatever goes into the window or takes the screen: refused in MOSS's words, with one card.
  for (const code of ["await a.typeText('hello')", "await a.click([10, 10])", "await a.pressKey('a')", "await cua.screen.pressKey('b')", "await cua.screen.getScreenshot()"]) {
    const refused = await w.js(code);
    expect([code, refused.error, refused.text]).toEqual([code, true, expect.stringContaining(askedLine("Delta", true))]);
    expect(refused.text).not.toContain("The host did not allow");
    expect(w.cards()).toEqual(["Unlock Delta?"]);
  }
  expect([w.done(), w.signs, w.windows]).toEqual([["locked_read", "locked_read", "menu"], [], []]);
}));

row("an agent's act that waited while the person unlocked is told to look anew, and the next one goes through", () => using(async (temp) => {
  const w = await world(temp, true);
  await w.js("1");
  const act = w.js("const a = await cua.getApp('Notes');\nawait a.typeText('hello')");
  for (let i = 0; i < 400 && w.cards().length === 0; i++) await Bun.sleep(5);
  expect(w.cards()).toEqual(["Unlock Delta?"]);
  expect(await w.type("a password")).toEqual({ ok: true });
  await w.press("unlock");
  const said = await act;
  // (Before it stands what the look at the start of the call said.)
  expect([said.error, said.text.split("\n").at(-1)]).toEqual([true, unlockedLine("Delta")]);
  expect(await w.js("const b = await cua.getApp('Notes'); nodeRepl.write('looked')")).toMatchObject({ error: false });
}));
