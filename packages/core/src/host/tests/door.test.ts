// The engine's host door (lane HS): only the host's program calls the host's methods, its close is the supervisor's
// exit, "quit everything" warns first, and the browser's views and frames keep to their owners (the coordinator's points
// 4 and 5, the ruling on `host.tab.frame`).
import { describe, expect, test } from "bun:test";
import type { AppInstallRecord, TabView } from "@waifucave/moss-protocol";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeHostWorld } from "../../contracts/fakes/host-supervisor";
import type { MossConn } from "../../ipc/moss";
import { hostDoor, viewMayShow, viewTakesInput } from "../door";
import { openAtSession } from "../engine";
import { EngineHostSupervisor } from "../supervisor";
import { EngineTabFrames, pagesOwner, FixtureTabFrames } from "../tab-frames";
import { APP_BROWSER_FEATURE } from "../../browser/app-port";
import { EngineCardRouter } from "../../surfaces/card-router";
import { cardPressGate } from "../../surfaces/routing";
import { sendCoreEvent } from "../../ipc/core-events";
import { MOSS_EVENTS } from "@waifucave/moss-protocol";

const app: AppInstallRecord = { record: 1, program: "code", bundlePath: "/Applications/MOSS Code.app", release: "1.111.1", carries: { engine: true, host: true }, seenAt: 1 };

let nextId = 1;
function conn(surface: "host" | "code" | "moss", opts: { features?: string[]; role?: MossConn["role"] } = {}) {
  const notes: { method: string; params: unknown }[] = [];
  const c: MossConn = {
    connId: nextId++, role: opts.role ?? "app", caller: { kind: "user", client: "app" } as MossConn["caller"], features: opts.features ?? [], clientName: surface,
    surface, program: surface, areas: new Set(), follows: new Map(),
    send: () => "1", notify: (method, params) => { notes.push({ method, params }); },
  };
  return { c, notes };
}

/** A JPEG header the engine's reader takes: SOI, then a SOF0 naming the size. */
function jpeg(width: number, height: number): string {
  const b = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  return Buffer.from(b).toString("base64");
}

function tab(id: string, owner: TabView["owner"]): TabView {
  return { id, computer: "c", owner, partition: "p", url: "about:blank", title: "", place: "headless", viewport: { width: 1280, height: 800 }, loading: false, heldByUser: false };
}

function setup(extra: Partial<Parameters<typeof hostDoor>[0]> = {}) {
  const clock = new FakeClock();
  const world = new FakeHostWorld();
  world.app = app;
  const supervisor = new EngineHostSupervisor({ clock, world });
  const conns: MossConn[] = [];
  const asked: { conn: number; method: string; params: unknown }[] = [];
  const ask = async (c: MossConn, method: string, params: unknown) => { asked.push({ conn: c.connId, method, params }); return { ok: true }; };
  const tabs = new Map<string, TabView>([
    ["bot-tab", tab("bot-tab", { kind: "bot", bot: "b_1" } as TabView["owner"])],
    ["code-tab", tab("code-tab", { kind: "session", session: "s_1" } as TabView["owner"])],
    ["own-tab", tab("own-tab", { kind: "user" })],
  ]);
  let now = 1_000;
  const frames = new EngineTabFrames({ connections: () => conns, ask, viewport: (id) => tabs.get(id)?.viewport, now: () => now });
  const events: { state: string }[] = [];
  let midWork = { turns: 0, agents: 0, routines: 0 };
  let quits = 0;
  const opened: string[] = [];
  const door = hostDoor({
    supervisor, frames, ask, now: () => now, lockPid: () => 4321,
    emit: (e) => events.push(e), midWork: () => midWork, openApp: async (p) => { opened.push(p); }, quitEverything: () => { quits++; }, tab: (id) => tabs.get(id),
    ...extra,
  });
  const call = (c: MossConn, method: string, params: unknown) => Promise.resolve().then(() => door.handlers[method]!(c, params));
  return {
    clock, world, supervisor, conns, asked, frames, events, door, call, opened,
    setMidWork: (m: typeof midWork) => { midWork = m; }, quits: () => quits, advance: (ms: number) => { now += ms; },
  };
}

const ready = { release: "1.111.1", bundlePath: app.bundlePath, safeMode: false, parts: { surfaces: 2, background: 1, tabs: [] } };

describe("the host door", () => {
  test("host.ready, host.exiting and host.menu are the host program's alone", async () => {
    const t = setup();
    for (const surface of ["code", "moss"] as const) {
      const w = conn(surface);
      await expect(t.call(w.c, "host.ready", ready)).rejects.toThrow("background host's alone");
      await expect(t.call(w.c, "host.exiting", { reason: "update" })).rejects.toThrow("background host's alone");
      await expect(t.call(w.c, "host.menu", { action: "quit-everything", confirmed: true })).rejects.toThrow("background host's alone");
    }
    // The program is the connection's signed one (lane RT's door), never the surface the hello named.
    const forged = conn("host");
    (forged.c as { program?: string }).program = "code";
    await expect(t.call(forged.c, "host.ready", ready)).rejects.toThrow("background host's alone");
    expect(t.quits()).toBe(0);
  });

  test("the host's close is a crash unless it said it was leaving; host_changed follows the state", async () => {
    const t = setup();
    await t.supervisor.boot();
    const h = conn("host");
    await t.call(h.c, "host.ready", ready);
    expect(t.supervisor.status()).toMatchObject({ state: "running", pid: 4321 });
    expect(t.door.hostConn()?.connId).toBe(h.c.connId);
    t.door.closed(h.c);
    expect(t.supervisor.status()).toMatchObject({ state: "restarting", crashes: 1 });
    expect(t.door.hostConn()).toBeUndefined();
    t.clock.advance(500);
    const h2 = conn("host");
    await t.call(h2.c, "host.ready", ready);
    await t.call(h2.c, "host.exiting", { reason: "update" });
    t.door.closed(h2.c);
    expect(t.supervisor.status().state).toBe("stopped");
    expect(t.events.map((e) => e.state)).toContain("restarting");
    expect(t.events.at(-1)!.state).toBe("stopped");
  });

  test("a second host connection is turned away while the first is live", async () => {
    const t = setup();
    await t.supervisor.boot();
    await t.call(conn("host").c, "host.ready", ready);
    await expect(t.call(conn("host").c, "host.ready", ready)).rejects.toThrow("still live");
  });

  test("quit everything warns when something is mid-work, and acts when asked again", async () => {
    const t = setup();
    await t.supervisor.boot();
    const h = conn("host");
    // A host-surface connection the door has not accepted (not ready, or not confirmed) acts on nothing: both forms of the menu are refused.
    const stranger = conn("host");
    await expect(t.call(stranger.c, "host.menu", { action: "open-code" })).rejects.toThrow("ready first");
    await expect(t.call(stranger.c, "host.menu", { action: "quit-everything", confirmed: true })).rejects.toThrow("ready first");
    await new Promise((r) => setTimeout(r, 5));
    expect(t.opened).toEqual([]);
    expect(t.quits()).toBe(0);
    await t.call(h.c, "host.ready", ready);
    // And once a host is accepted, another connection of the host surface is still refused, the accepted one's menu works.
    await expect(t.call(stranger.c, "host.menu", { action: "open-code" })).rejects.toThrow("ready first");
    expect(t.opened).toEqual([]);
    t.setMidWork({ turns: 1, agents: 0, routines: 0 });
    expect(await t.call(h.c, "host.menu", { action: "quit-everything" })).toEqual({ done: false, working: { turns: 1, agents: 0, routines: 0 } });
    await new Promise((r) => setTimeout(r, 5));
    expect(t.quits()).toBe(0);
    expect(await t.call(h.c, "host.menu", { action: "quit-everything", confirmed: true })).toEqual({ done: true });
    await new Promise((r) => setTimeout(r, 5));
    expect(t.quits()).toBe(1);
    expect(await t.call(h.c, "host.menu", { action: "open-code" })).toEqual({ done: true });
    expect(t.opened).toEqual(["code"]);
  });
});

test("an app at a session, for the host: MOSS Code shows it, MOSS its bot; a bot MOSS doesn't have leaves MOSS where it was", async () => {
  const went: unknown[] = [];
  const o = { botOf: (s: string) => (s === "b_gone" ? undefined : s.slice(2)), log: () => {}, openPlace: async (program: string, what: { kind: string; bot?: string }) => { went.push([program, what]); if (what.bot === "nova") throw new Error("MOSS has no bot by that id"); } };
  for (const [program, session] of [["code", "agent_1"], ["moss", "b_luna"], ["moss", "b_gone"], ["moss", "b_nova"]] as const) await openAtSession(o, program, session);
  expect(went).toEqual([["code", { kind: "session", session: "agent_1" }], ["moss", { kind: "bot", bot: "luna" }], ["moss", { kind: "window" }], ["moss", { kind: "bot", bot: "nova" }], ["moss", { kind: "window" }]]);
});

test("the host hears which of the two apps are there, so it names and opens one that is", async () => {
  const t = setup({ apps: () => ["code"] });
  await t.supervisor.boot();
  expect(await t.call(conn("host").c, "host.status", {})).toMatchObject({ apps: ["code"] });
});

test("the host menu carries a selected session or the request for a new one to Code", async () => {
  const calls: unknown[] = [];
  const t = setup({ openApp: async (app, target) => { calls.push([app, target]); } });
  await t.supervisor.boot();
  const h = conn("host");
  await t.call(h.c, "host.ready", ready);
  await t.call(h.c, "host.menu", { action: "open-moss", session: "b_luna" });
  expect(calls.splice(0)).toEqual([["moss", { session: "b_luna" }]]);
  await t.call(h.c, "host.menu", { action: "open-code", session: "s_1" });
  await t.call(h.c, "host.menu", { action: "open-code", newSession: true });
  expect(calls).toEqual([["code", { session: "s_1" }], ["code", { newSession: true }]]);
});

describe("the browser's views and frames", () => {
  function withHost() {
    const t = setup();
    const h = conn("host", { features: ["browser"] });
    const code = conn("code", { features: ["browser"] });
    const moss = conn("moss");
    t.conns.push(h.c, code.c, moss.c);
    return { ...t, h, code, moss };
  }

  test("the pages' owner is the host when it runs them, else today's app, never MOSS's window", () => {
    const h = conn("host", { features: ["browser"] }).c;
    const code = conn("code", { features: ["browser"] }).c;
    const moss = conn("moss", { features: ["browser"] }).c;
    expect(pagesOwner([moss, code, h])?.connId).toBe(h.connId);
    expect(pagesOwner([moss, code])?.connId).toBe(code.connId);
    expect(pagesOwner([moss])).toBeUndefined();
    // The feature the owner lists is the app port's own (tab-frames keeps a copy to avoid an import cycle).
    expect(pagesOwner([conn("code", { features: [APP_BROWSER_FEATURE] }).c])).toBeDefined();
  });

  test("MOSS's window sees only bots' tabs; MOSS Code's sees no bot's tab", async () => {
    const t = withHost();
    await t.supervisor.boot();
    await t.call(t.h.c, "host.ready", ready);
    const vp = { viewport: { width: 640, height: 400 } };
    expect(await t.call(t.moss.c, "browser.view.open", { tab: "bot-tab", ...vp })).toMatchObject({ stream: expect.any(String) });
    await expect(t.call(t.moss.c, "browser.view.open", { tab: "code-tab", ...vp })).rejects.toThrow("only bots' tabs");
    await expect(t.call(t.code.c, "browser.view.open", { tab: "bot-tab", ...vp })).rejects.toThrow("no bot's tab");
    expect(await t.call(t.code.c, "browser.view.open", { tab: "own-tab", ...vp })).toMatchObject({ stream: expect.any(String) });
    await expect(t.call(t.h.c, "browser.view.open", { tab: "own-tab", ...vp })).rejects.toThrow("a window's");
  });

  test("input goes only from a MOSS window, on its own view: MOSS Code's to a code session's tab or the person's own, MOSS's to a bot's tab", async () => {
    const t = withHost();
    await t.supervisor.boot();
    await t.call(t.h.c, "host.ready", ready);
    const vp = { viewport: { width: 640, height: 400 } };
    const events = [{ kind: "mouse", type: "down", x: 1, y: 1, button: "left" }];
    const mossView = (await t.call(t.moss.c, "browser.view.open", { tab: "bot-tab", ...vp })) as { stream: string };
    // MOSS takes input on its own view of a bot's tab (the owner's ruling of 2026-12-10: the person takes the bot's browser over).
    await t.call(t.moss.c, "browser.view.input", { stream: mossView.stream, events });
    expect(t.asked.filter((a) => a.method === "host.tab.input")).toEqual([{ conn: t.h.c.connId, method: "host.tab.input", params: { id: "bot-tab", events } }]);
    // MOSS Code can't press into another window's view (a bot's tab, MOSS's view).
    await expect(t.call(t.code.c, "browser.view.input", { stream: mossView.stream, events })).rejects.toThrow("a view this window opened");
    const codeView = (await t.call(t.code.c, "browser.view.open", { tab: "code-tab", ...vp })) as { stream: string };
    await t.call(t.code.c, "browser.view.input", { stream: codeView.stream, events });
    expect(t.asked.filter((a) => a.method === "host.tab.input").at(-1)).toEqual({ conn: t.h.c.connId, method: "host.tab.input", params: { id: "code-tab", events } });
    // MOSS can't press into MOSS Code's view either, and a second MOSS Code connection can't use the first one's stream.
    await expect(t.call(t.moss.c, "browser.view.input", { stream: codeView.stream, events })).rejects.toThrow("a view this window opened");
    const other = conn("code");
    await expect(t.call(other.c, "browser.view.input", { stream: codeView.stream, events })).rejects.toThrow("a view this window opened");
    // The host and any other program send no input.
    await expect(t.call(t.h.c, "browser.view.input", { stream: mossView.stream, events })).rejects.toThrow("only a MOSS window");
  });

  test("a window may give a tab back only while it has a view of that tab open and may take input on it", async () => {
    const t = withHost();
    await t.supervisor.boot();
    await t.call(t.h.c, "host.ready", ready);
    const vp = { viewport: { width: 640, height: 400 } };
    expect(t.door.viewing(t.moss.c, "bot-tab")).toBe(false);
    const view = (await t.call(t.moss.c, "browser.view.open", { tab: "bot-tab", ...vp })) as { stream: string };
    expect(t.door.viewing(t.moss.c, "bot-tab")).toBe(true);
    // Not another tab, not another window's connection, not the host or MOSS Code (which has no view of a bot's tab).
    expect(t.door.viewing(t.moss.c, "code-tab")).toBe(false);
    expect(t.door.viewing(conn("moss").c, "bot-tab")).toBe(false);
    expect(t.door.viewing(t.code.c, "bot-tab")).toBe(false);
    expect(t.door.viewing(t.h.c, "bot-tab")).toBe(false);
    await t.call(t.code.c, "browser.view.open", { tab: "own-tab", ...vp });
    expect(t.door.viewing(t.code.c, "own-tab")).toBe(true);
    // Once the view is closed, or the window is gone, the right goes with it.
    await t.call(t.moss.c, "browser.view.close", { stream: view.stream });
    expect(t.door.viewing(t.moss.c, "bot-tab")).toBe(false);
    const again = (await t.call(t.moss.c, "browser.view.open", { tab: "bot-tab", ...vp })) as { stream: string };
    expect(again.stream).not.toBe(view.stream);
    t.door.closed(t.moss.c);
    expect(t.door.viewing(t.moss.c, "bot-tab")).toBe(false);
  });

  test("a window that leaves a held tab (its view closes, or its connection goes) gives it back; an unheld tab, another window's view and the host going do not", async () => {
    const released: string[] = [];
    const held = new Set<string>(["bot-tab", "code-tab"]);
    const tabsNow = new Map<string, TabView>([["bot-tab", tab("bot-tab", { kind: "bot", bot: "b_1" } as TabView["owner"])], ["code-tab", tab("code-tab", { kind: "session", session: "s_1" } as TabView["owner"])], ["own-tab", tab("own-tab", { kind: "user" })]]);
    const t = setup({ tab: (id) => { const x = tabsNow.get(id); return x === undefined ? undefined : { ...x, heldByUser: held.has(id) }; }, releaseTab: (id) => { released.push(id); held.delete(id); } });
    await t.supervisor.boot();
    const host = conn("host", { features: ["browser"] });
    const moss = conn("moss");
    const code = conn("code");
    t.conns.push(host.c, moss.c, code.c);
    await t.call(host.c, "host.ready", ready);
    const vp = { viewport: { width: 640, height: 400 } };
    // The view closes on purpose: a held tab is given back, an unheld one is not.
    const a = (await t.call(moss.c, "browser.view.open", { tab: "bot-tab", ...vp })) as { stream: string };
    await t.call(moss.c, "browser.view.close", { stream: a.stream });
    expect(released).toEqual(["bot-tab"]);
    const o = (await t.call(code.c, "browser.view.open", { tab: "own-tab", ...vp })) as { stream: string };
    await t.call(code.c, "browser.view.close", { stream: o.stream });
    expect(released).toEqual(["bot-tab"]);
    // A view that only watches (a small window above other apps) is nobody's hold: its end gives nothing back, and it takes no input.
    held.add("own-tab");
    const w = (await t.call(code.c, "browser.view.open", { tab: "own-tab", ...vp, watch: true })) as { stream: string };
    await expect(t.call(code.c, "browser.view.input", { stream: w.stream, events: [] })).rejects.toThrow();
    await t.call(code.c, "browser.view.close", { stream: w.stream });
    expect(released).toEqual(["bot-tab"]);
    held.delete("own-tab");
    // The window goes (closed, or the app quit): a held tab it showed is given back.
    held.add("bot-tab");
    await t.call(moss.c, "browser.view.open", { tab: "bot-tab", ...vp });
    t.door.closed(moss.c);
    expect(released).toEqual(["bot-tab", "bot-tab"]);
    // Another window's view of the same tab keeps it held (nobody has left it yet).
    held.add("code-tab");
    const c1 = (await t.call(code.c, "browser.view.open", { tab: "code-tab", ...vp })) as { stream: string };
    const code2 = conn("code");
    t.conns.push(code2.c);
    await t.call(code2.c, "browser.view.open", { tab: "code-tab", ...vp });
    await t.call(code.c, "browser.view.close", { stream: c1.stream });
    expect(released).toEqual(["bot-tab", "bot-tab"]);
    t.door.closed(code2.c);
    expect(released).toEqual(["bot-tab", "bot-tab", "code-tab"]);
    // The host going is not a window leaving: nothing is given back.
    held.add("bot-tab");
    const moss2 = conn("moss");
    t.conns.push(moss2.c);
    await t.call(moss2.c, "browser.view.open", { tab: "bot-tab", ...vp });
    t.door.closed(host.c);
    expect(released).toEqual(["bot-tab", "bot-tab", "code-tab"]);
  });

  test("tabInput: another device's input goes to the host's host.tab.input; with no host it is not taken (false), and a batch is cut at 256", async () => {
    const t = withHost();
    await t.supervisor.boot();
    expect(await t.door.tabInput("bot-tab", [{ kind: "ime", text: "x" }])).toBe(false);
    await t.call(t.h.c, "host.ready", ready);
    const events = Array.from({ length: 300 }, (_, i) => ({ kind: "mouse" as const, type: "move" as const, x: i, y: i }));
    expect(await t.door.tabInput("bot-tab", events)).toBe(true);
    const sent = t.asked.filter((a) => a.method === "host.tab.input");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ conn: t.h.c.connId, params: { id: "bot-tab" } });
    expect((sent[0]!.params as { events: unknown[] }).events).toHaveLength(256);
  });

  test("viewTakesInput: MOSS takes input on bots' tabs only; MOSS Code on a code session's and the person's own, on a bot's only while it still shows the bots", () => {
    const owners = { bot: { owner: { kind: "bot", bot: "b_1" } }, session: { owner: { kind: "session", session: "s_1" } }, user: { owner: { kind: "user" } }, plugin: { owner: { kind: "plugin", plugin: "p" } } } as unknown as Record<string, Pick<TabView, "owner">>;
    const takes = (program: "moss" | "code" | "host" | undefined, bots?: "code" | "moss") => Object.fromEntries(Object.entries(owners).map(([k, v]) => [k, viewTakesInput(program, v, bots)]));
    expect(takes("moss")).toEqual({ bot: true, session: false, user: false, plugin: false });
    expect(takes("moss", "code")).toEqual({ bot: true, session: false, user: false, plugin: false });
    expect(takes("code", "moss")).toEqual({ bot: false, session: true, user: true, plugin: false });
    expect(takes("code", "code")).toEqual({ bot: true, session: true, user: true, plugin: false });
    expect(takes("host")).toEqual({ bot: false, session: false, user: false, plugin: false });
    expect(takes(undefined)).toEqual({ bot: false, session: false, user: false, plugin: false });
  });

  test("a frame counts only from the pages' owner, as a real jpeg, png or webp within the stream's size, and too many are dropped", async () => {
    const t = withHost();
    await t.supervisor.boot();
    await t.call(t.h.c, "host.ready", ready);
    const view = (await t.call(t.code.c, "browser.view.open", { tab: "own-tab", viewport: { width: 640, height: 400 } })) as { stream: string };
    const start = t.asked.find((a) => a.method === "app.tab.command")!;
    expect(start.conn).toBe(t.h.c.connId);
    const tabStream = (start.params as { command: { stream: string; codecs: string[] } }).command;
    expect(tabStream.codecs).toEqual(["jpeg"]);
    const frame = (w: number, h: number, data = jpeg(w, h)) => ({ stream: tabStream.stream, seq: 1, format: "jpeg", width: w, height: h, data, at: 1 });
    await expect(t.call(t.moss.c, "host.tab.frame", frame(100, 80))).rejects.toThrow("program that runs the pages");
    // Today's app is not the owner while the host runs the pages.
    await expect(t.call(t.code.c, "host.tab.frame", frame(100, 80))).rejects.toThrow("frame refused");
    // Not an image by its header, or a header that says another size, or larger than the tab's viewport.
    await expect(t.call(t.h.c, "host.tab.frame", frame(100, 80, Buffer.from("not an image at all!").toString("base64")))).rejects.toThrow("frame refused");
    await expect(t.call(t.h.c, "host.tab.frame", { ...frame(100, 80), width: 99 })).rejects.toThrow("frame refused");
    // A picture over the picture limits is refused; one over the viewport but within them waits (below) and never reaches a reader at that size.
    await expect(t.call(t.h.c, "host.tab.frame", frame(3841, 800))).rejects.toThrow("frame refused");
    await t.call(t.h.c, "host.tab.frame", frame(1281, 800));
    expect(t.code.notes.filter((n) => n.method === "picture.frame")).toHaveLength(0);
    await t.call(t.h.c, "host.tab.frame", frame(100, 80));
    const pictures = t.code.notes.filter((n) => n.method === "picture.frame");
    expect(pictures).toHaveLength(1);
    expect(pictures[0]!.params).toMatchObject({ stream: view.stream, width: 100, height: 80, format: "jpeg" });
    // A second frame at once is over the rate: answered, dropped, never queued.
    await t.call(t.h.c, "host.tab.frame", frame(100, 80));
    expect(t.code.notes.filter((n) => n.method === "picture.frame")).toHaveLength(1);
    t.advance(100);
    await t.call(t.h.c, "host.tab.frame", frame(100, 80));
    expect(t.code.notes.filter((n) => n.method === "picture.frame")).toHaveLength(2);
    expect(t.frames.latest("own-tab")?.seq).toBe(2);
    // A window that goes takes its views with it; one that is still open closes its own.
    t.door.closed(conn("code").c);
    expect(t.asked.filter((a) => a.method === "app.tab.command").at(-1)!.params).toMatchObject({ command: { kind: "stream", on: true } });
    // The view closes: the last reader is gone, so the tab's stream stops at the host.
    await t.call(t.code.c, "browser.view.close", { stream: view.stream });
    expect(t.asked.filter((a) => a.method === "app.tab.command").at(-1)!.params).toMatchObject({ command: { kind: "stream", on: false } });
  });
});

describe("a reader of a tab's pictures", () => {
  test("a picture that comes within its gap reaches it once the gap has passed, the newest only; a reader that left gets none", async () => {
    const frames = new FixtureTabFrames();
    const pic = (seq: number) => ({ tab: "t", seq, format: "jpeg" as const, width: 8, height: 8, data: "", at: 1 });
    frames.push(pic(1));
    const got: number[] = [];
    const gone: number[] = [];
    // Each is given the newest picture as it subscribes; the page paints twice more at once and then rests.
    frames.subscribe("t", (f) => { got.push(f.seq); }, { maxFps: 10 });
    const off = frames.subscribe("t", (f) => { gone.push(f.seq); }, { maxFps: 10 });
    frames.push(pic(2));
    frames.push(pic(3));
    expect(got).toEqual([1]);
    off();
    for (let i = 0; i < 500 && got.length < 2; i++) await Bun.sleep(10);
    expect(got).toEqual([1, 3]);
    expect(gone).toEqual([1]);
  });
});

describe("a tab's pictures follow the panel's size", () => {
  /** A stream on a tab whose viewport the test moves; the clock is the test's. */
  function stream(start = { width: 800, height: 600 }) {
    let vp: { width: number; height: number } | undefined = start;
    let now = 1000;
    const asked: { method: string; params: { command: { on: boolean; stream: string } } }[] = [];
    const logs: string[] = [];
    const host = conn("host", { features: ["browser"] }).c;
    const frames = new EngineTabFrames({
      connections: () => [host], ask: async (_c, method, p) => { asked.push({ method, params: p as never }); return { ok: true }; },
      viewport: () => vp, now: () => now, log: (l) => logs.push(l),
    });
    const got: { seq: number; width: number; height: number }[] = [];
    const off = frames.subscribe("t1", (f) => got.push({ seq: f.seq, width: f.width, height: f.height }));
    const id = () => asked.filter((a) => a.params.command.on).at(-1)!.params.command.stream;
    const send = (w: number, h: number) => frames.accept(host, { stream: id(), seq: 1, format: "jpeg", width: w, height: h, data: jpeg(w, h), at: 1 });
    return { frames, host, got, logs, asked, off, send, id, setViewport: (v: typeof vp) => { vp = v; }, advance: (ms: number) => { now += ms; } };
  }

  test("a picture at the panel's larger size is accepted after its resize", () => {
    const s = stream();
    s.setViewport({ width: 618, height: 730 });
    expect(s.send(618, 730)).toBe("taken");
    expect(s.got).toEqual([{ seq: 1, width: 618, height: 730 }]);
  });

  test("a picture that arrives before the tab's record has its new size is held, then delivered once the record has it (the change told)", () => {
    const s = stream();
    expect(s.send(618, 730)).toBe("held");
    expect(s.got).toEqual([]);
    expect(s.logs.filter((l) => l.includes("held: 618x730 over its viewport's 800x600"))).toHaveLength(1);
    s.setViewport({ width: 618, height: 730 });
    s.frames.viewportChanged("t1");
    expect(s.got).toEqual([{ seq: 1, width: 618, height: 730 }]);
    expect(s.frames.latest("t1")?.width).toBe(618);
    s.advance(500);
    expect(s.got).toHaveLength(1);
    expect(s.logs.some((l) => l.includes("a tab's held picture delivered (618x730)"))).toBe(true);
  });

  test("a held picture is delivered to a reader that subscribes after the size is reached", () => {
    const s = stream();
    expect(s.send(618, 730)).toBe("held");
    s.setViewport({ width: 618, height: 730 });
    const late: number[] = [];
    s.frames.subscribe("t1", (f) => late.push(f.width));
    expect(late).toEqual([618]);
  });

  test("a held picture is replaced by a newer one and never queued", () => {
    const s = stream();
    expect(s.send(618, 730)).toBe("held");
    expect(s.send(620, 700)).toBe("held");
    s.setViewport({ width: 620, height: 700 });
    s.frames.viewportChanged("t1");
    expect(s.got).toEqual([{ seq: 1, width: 620, height: 700 }]);
    s.setViewport({ width: 618, height: 730 });
    s.frames.viewportChanged("t1");
    s.advance(500);
    expect(s.got).toHaveLength(1);
    // A picture that fits replaces what waits.
    expect(s.send(900, 900)).toBe("held");
    s.advance(100);
    expect(s.send(100, 80)).toBe("taken");
    s.setViewport({ width: 900, height: 900 });
    s.frames.viewportChanged("t1");
    expect(s.got.map((g) => g.width)).toEqual([620, 100]);
  });

  test("a fitting picture dropped by the rate limit does not discard the held one", () => {
    const s = stream();
    expect(s.send(100, 80)).toBe("taken");
    expect(s.send(900, 900)).toBe("held");
    expect(s.send(100, 80)).toBe("dropped");
    s.advance(100);
    s.setViewport({ width: 900, height: 900 });
    s.frames.viewportChanged("t1");
    expect(s.got.map((g) => g.width)).toEqual([100, 900]);
  });

  test("a held picture whose size the viewport never reaches is not delivered", () => {
    const s = stream();
    expect(s.send(618, 730)).toBe("held");
    s.advance(60_000);
    s.frames.viewportChanged("t1");
    expect(s.got).toEqual([]);
    expect(s.frames.latest("t1")).toBeUndefined();
  });

  test("a held picture waits as long as it takes: nothing times it out", () => {
    const s = stream();
    expect(s.send(618, 730)).toBe("held");
    s.advance(10 * 60_000);
    expect(s.got).toEqual([]);
    s.setViewport({ width: 618, height: 730 });
    s.frames.viewportChanged("t1");
    expect(s.got).toEqual([{ seq: 1, width: 618, height: 730 }]);
  });

  test("after the panel shrinks, a picture at the old larger size is not delivered", () => {
    const s = stream();
    s.setViewport({ width: 618, height: 730 });
    expect(s.send(800, 600)).toBe("held");
    s.advance(5_000);
    expect(s.got).toEqual([]);
    // And what fits the smaller size is taken.
    expect(s.send(600, 700)).toBe("taken");
    expect(s.got).toEqual([{ seq: 1, width: 600, height: 700 }]);
  });

  test("a picture over the picture limits is refused, and so is one that is not the stream owner's", () => {
    const s = stream({ width: 3840, height: 2400 });
    expect(s.send(3841, 600)).toBe("refused");
    expect(s.send(600, 2401)).toBe("refused");
    const other = conn("host", { features: ["browser"] }).c;
    expect(s.frames.accept(other, { stream: s.id(), seq: 1, format: "jpeg", width: 10, height: 10, data: jpeg(10, 10), at: 1 })).toBe("refused");
    expect(s.got).toEqual([]);
  });

  test("with no viewport known the bound is the picture limits", () => {
    const s = stream();
    s.setViewport(undefined);
    expect(s.send(2000, 1500)).toBe("taken");
  });

  test("stopping the stream drops a held picture", () => {
    const s = stream();
    expect(s.send(618, 730)).toBe("held");
    s.off();
    s.setViewport({ width: 618, height: 730 });
    s.frames.viewportChanged("t1");
    expect(s.got).toEqual([]);
  });

  test("the pages' owner going drops a held picture; a new owner's stream starts at the viewport now", () => {
    const s = stream();
    expect(s.send(618, 730)).toBe("held");
    s.frames.ownerGone(s.host.connId);
    s.setViewport({ width: 618, height: 730 });
    s.frames.reown();
    expect(s.logs.at(-1)).toContain("(618x730)");
    s.frames.viewportChanged("t1");
    expect(s.got).toEqual([]);
    expect(s.frames.latest("t1")).toBeUndefined();
  });
});

describe("the reviewer's part one (S2, S4, S6)", () => {
  test("host.status answers the state now, as host_changed says it, to a window that just connected", async () => {
    const t = setup();
    await t.supervisor.boot();
    const w = conn("code");
    expect(await t.call(w.c, "host.status", {})).toMatchObject({ state: "starting", crashes: 0 });
    // S8: MOSS's window asks it too (the give-up notice is the engine's word to both programs).
    expect(await t.call(conn("moss").c, "host.status", {})).toMatchObject({ state: "starting", crashes: 0 });
  });

  test("while a host owns the screen and isn't connected, the window is no pages' owner; with no host at all it is", () => {
    const host = conn("host", { features: ["browser"] }).c;
    const win = conn("code", { features: ["browser"] }).c;
    expect(pagesOwner([win], { hostOwnsScreen: true })).toBeUndefined();
    expect(pagesOwner([win], { hostOwnsScreen: false })?.connId).toBe(win.connId);
    expect(pagesOwner([win, host], { hostOwnsScreen: true })?.connId).toBe(host.connId);
  });

  test("an open view's stream moves to the new pages' owner when the host says ready (its pictures never freeze)", async () => {
    const t = setup();
    let owns = false;
    const asked: { conn: number; params: { command: { on: boolean; stream: string } } }[] = [];
    const frames = new EngineTabFrames({ connections: () => t.conns, ask: async (c, _m, p) => { asked.push({ conn: c.connId, params: p as never }); return { ok: true }; }, viewport: () => ({ width: 1280, height: 800 }), hostOwnsScreen: () => owns });
    const win = conn("code", { features: ["browser"] }).c;
    t.conns.push(win);
    const got: number[] = [];
    frames.subscribe("own-tab", (f) => got.push(f.seq));
    expect(asked.at(-1)).toMatchObject({ conn: win.connId, params: { command: { on: true } } });
    const first = asked.at(-1)!.params.command.stream;
    const host = conn("host", { features: ["browser"] }).c;
    t.conns.push(host);
    owns = true;
    frames.reown();
    expect(asked.slice(-2)).toMatchObject([{ conn: win.connId, params: { command: { on: false, stream: first } } }, { conn: host.connId, params: { command: { on: true } } }]);
    const second = asked.at(-1)!.params.command.stream;
    // The window's late frame is refused; the host's is taken.
    expect(frames.accept(win, { stream: first, seq: 1, format: "jpeg", width: 64, height: 32, data: jpeg(64, 32), at: 1 })).toBe("refused");
    expect(frames.accept(host, { stream: second, seq: 1, format: "jpeg", width: 64, height: 32, data: jpeg(64, 32), at: 1 })).toBe("taken");
    expect(got).toEqual([1]);
  });
});

test("browser.report and browser.hold are the pages' owner's alone; with the host owning the screen and gone, the tool hears it", async () => {
  const { browserAppHandlers, appTabPort } = await import("../../browser/app-port");
  const held: string[] = [];
  const service = { report: () => undefined, hold: (id: string) => { held.push(id); } } as never;
  const host = conn("host", { features: ["browser"] }).c;
  const win = conn("code", { features: ["browser"] }).c;
  const h = browserAppHandlers(() => service, (c) => c.connId === host.connId);
  await expect(Promise.resolve().then(() => h["browser.hold"](win, { id: "t1", held: true }))).rejects.toThrow(/runs the browser's pages/);
  await h["browser.hold"](host, { id: "t1", held: true });
  expect(held).toEqual(["t1"]);
  const port = appTabPort({ connections: () => [win], ask: async () => ({}), hostOwnsScreen: () => true })();
  await expect(port!.list()).rejects.toThrow(/background host that runs the browser's pages isn't running; it starts again by itself/);
});

test("a window may give a tab back (browser.hold held:false) only while it has a view of it; it never takes one with that call", async () => {
  const { browserAppHandlers } = await import("../../browser/app-port");
  const t = setup();
  await t.supervisor.boot();
  const host = conn("host", { features: ["browser"] });
  const moss = conn("moss");
  const code = conn("code");
  t.conns.push(host.c, moss.c, code.c);
  await t.call(host.c, "host.ready", ready);
  const holds: [string, boolean][] = [];
  const service = { report: () => undefined, hold: (id: string, held: boolean) => { holds.push([id, held]); } } as never;
  const h = browserAppHandlers(() => service, (c) => c.connId === host.c.connId, (c, tab) => t.door.viewing(c, tab));
  const hold = (c: MossConn, p: { id: string; held: boolean }) => Promise.resolve().then(() => h["browser.hold"](c, p));
  // No view yet: refused, either way.
  await expect(hold(moss.c, { id: "bot-tab", held: false })).rejects.toThrow(/or a window that shows the tab/);
  await t.call(moss.c, "browser.view.open", { tab: "bot-tab", viewport: { width: 640, height: 400 } });
  // With its view of the bot's tab open, MOSS's window gives it back; taking is not its call, and another tab is not its to give.
  await hold(moss.c, { id: "bot-tab", held: false });
  await expect(hold(moss.c, { id: "bot-tab", held: true })).rejects.toThrow(/runs the browser's pages/);
  await expect(hold(moss.c, { id: "own-tab", held: false })).rejects.toThrow(/or a window that shows the tab/);
  // MOSS Code has no view of a bot's tab (the bots are MOSS's), and the host, which runs the pages, holds and releases as ever.
  await expect(hold(code.c, { id: "bot-tab", held: false })).rejects.toThrow(/or a window that shows the tab/);
  await hold(host.c, { id: "bot-tab", held: true });
  await hold(host.c, { id: "own-tab", held: false });
  expect(holds).toEqual([["bot-tab", false], ["bot-tab", true], ["own-tab", false]]);
});

test("R12: host.surfaces is the ready host's alone, kept as this environment's MOSS windows, and cleared when it goes", async () => {
  const kept: unknown[][] = [], lines: string[] = [];
  const t = setup({ surfacesAt: (w) => { kept.push([...w]); }, log: (l) => { lines.push(l); } });
  const island = { id: "moss#island", x: 600, y: 0, width: 400, height: 340 };
  const w = conn("code");
  await expect(t.call(w.c, "host.surfaces", { windows: [island] })).rejects.toThrow(/background host's alone/);
  const h = conn("host");
  await expect(t.call(h.c, "host.surfaces", { windows: [island] })).rejects.toThrow(/ready first/);
  await t.supervisor.boot();
  await t.call(h.c, "host.ready", ready);
  await t.call(h.c, "host.surfaces", { windows: [island] });
  expect(kept).toEqual([[island]]);
  // One that stands in no picture of the screen is none of what an agent avoids; the log has it.
  await t.call(h.c, "host.surfaces", { windows: [island], outOfPictures: ["moss/character#on-screen"] });
  expect(kept.at(-1)).toEqual([island]);
  expect(lines.at(-1)).toContain("1 on the screen (moss#island); and out of every picture of the screen: moss/character#on-screen");
  t.door.closed(h.c);
  expect(kept.at(-1)).toEqual([]);
});

describe("the views follow lane BT's bot switch (the controller's ruling)", () => {
  const owners = { bot: { kind: "bot", bot: "b_1" }, session: { kind: "session", session: "s_1" }, user: { kind: "user" } } as const;
  test("while MOSS Code shows the bots (the switch at its default), its panel shows and drives a bot's tab as today", () => {
    for (const o of Object.values(owners)) {
      expect(viewMayShow("code", { owner: o as TabView["owner"] }, "code")).toBe(true);
      expect(viewTakesInput("code", { owner: o as TabView["owner"] }, "code")).toBe(true);
    }
    // MOSS's window takes input on a bot's tab whichever window shows the bots (the ruling of 2026-12-10: the person takes it over).
    expect(viewTakesInput("moss", { owner: owners.bot as TabView["owner"] }, "code")).toBe(true);
  });
  test("once the bots are records (MOSS_BOT_SOURCE=records), a bot's tab is refused in MOSS Code's panel and MOSS's panel shows it and takes the person's input", async () => {
    expect(viewMayShow("code", { owner: owners.bot as TabView["owner"] }, "moss")).toBe(false);
    expect(viewTakesInput("code", { owner: owners.bot as TabView["owner"] }, "moss")).toBe(false);
    expect([viewMayShow("moss", { owner: owners.bot as TabView["owner"] }, "moss"), viewTakesInput("moss", { owner: owners.bot as TabView["owner"] }, "moss")]).toEqual([true, true]);
    // Through the door: the switch's word refuses MOSS Code's view of a bot's tab; at the default it opens.
    for (const [bots, opens] of [["moss", false], ["code", true]] as const) {
      const t = setup({ botsShownIn: () => bots });
      await t.supervisor.boot();
      const h = conn("host", { features: ["browser"] });
      t.conns.push(h.c);
      await t.call(h.c, "host.ready", ready);
      const w = conn("code");
      const opened = t.call(w.c, "browser.view.open", { tab: "bot-tab", viewport: { width: 640, height: 480 } });
      if (opens) await expect(opened).resolves.toMatchObject({ stream: expect.any(String) }); else await expect(opened).rejects.toThrow("shows no bot's tab");
    }
  });
});

describe("the host's island hears whether a window is in front (the strip line's rule with a host running)", () => {
  test("the router's front() follows the focused and visible window, its drop and its report's expiry", () => {
    const clock = new FakeClock();
    const router = new EngineCardRouter({ clock, ttlMs: 1_000, hostLive: true });
    const heard: boolean[] = [];
    router.watchFront((f) => heard.push(f));
    const win = (focused: boolean, visible = true) => ({ windows: [{ window: "w1", focused, visible, showing: null }] }) as Parameters<EngineCardRouter["report"]>[1];
    router.report({ connId: 7, program: "code" }, win(false));
    expect(router.front()).toBe(false);
    router.report({ connId: 7, program: "code" }, win(true, false));
    expect(router.front()).toBe(false);
    router.report({ connId: 7, program: "code" }, win(true));
    expect(router.front()).toBe(true);
    router.dropped(7);
    expect(router.front()).toBe(false);
    router.report({ connId: 8, program: "moss" }, win(true));
    clock.advance(1_001);
    expect(router.front()).toBe(false);
    expect(heard).toEqual([true, false, true, false]);
  });

  test("the host hears whether MOSS or MOSS Code runs: on ready, and once when that changes", async () => {
    let apps = true;
    const t = setup({ windowFront: () => false, appsRun: () => apps });
    const heard = () => t.asked.filter((a) => a.method === "host.front").map((a) => (a.params as { apps?: boolean }).apps);
    t.door.appsChanged();
    expect(heard()).toEqual([]);
    const h = conn("host");
    await t.supervisor.boot();
    await t.call(h.c, "host.ready", ready);
    await Promise.resolve();
    expect(heard()).toEqual([true]);
    t.door.appsChanged();
    expect(heard()).toEqual([true]);
    apps = false;
    t.door.appsChanged();
    expect(heard()).toEqual([true, false]);
  });

  test("the ready host hears it on ready (true or false) and on each change; no host, nothing is sent", async () => {
    let front = true;
    const t = setup({ windowFront: () => front });
    const fronts = () => t.asked.filter((a) => a.method === "host.front").map((a) => (a.params as { front: boolean }).front);
    t.door.frontChanged(false);
    expect(fronts()).toEqual([]);
    const h = conn("host");
    await t.supervisor.boot();
    await t.call(h.c, "host.ready", ready);
    await Promise.resolve();
    expect(fronts()).toEqual([true]);
    front = false;
    t.door.frontChanged(false);
    expect(fronts()).toEqual([true, false]);
    t.door.closed(h.c);
    t.door.frontChanged(true);
    expect(fronts()).toEqual([true, false]);
  });
});

test("R12 across programs: every card reaches the host's connection, wherever the router places it (the host stands its parts down on it)", () => {
  const spec = MOSS_EVENTS.get("card_requested")!;
  const resolvedSpec = MOSS_EVENTS.get("card_resolved")!;
  const host = conn("host");
  const code = conn("code");
  const moss = conn("moss");
  for (const c of [host, code, moss]) c.c.areas.add("approvals");
  const routing = { connections: () => [host.c, code.c, moss.c] };
  // The card's placement is the router's (`card_placed`) and is not in the card: nothing in the sending reads it.
  expect(sendCoreEvent(routing, spec.fixture as Parameters<typeof sendCoreEvent>[1])).toBe(3);
  expect(sendCoreEvent(routing, resolvedSpec.fixture as Parameters<typeof sendCoreEvent>[1])).toBe(3);
  expect(host.notes.map((n) => (n.params as { type: string }).type)).toEqual(["card_requested", "card_resolved"]);
});

test("B2, never nowhere: a card placed elsewhere (nothing draws the island) takes a press from MOSS Code's window, its fallback's place; never MOSS's", () => {
  const clock = new FakeClock();
  const router = new EngineCardRouter({ clock, hostLive: false });
  router.report({ connId: 1, program: "code" }, { windows: [{ window: "main", focused: false, visible: true, showing: null }] } as Parameters<EngineCardRouter["report"]>[1]);
  expect(router.pending({ id: "card_1" })).toEqual({ kind: "elsewhere", tells: "code" });
  expect(router.mayPress("card_1", { kind: "window", program: "code", window: "main" })).toBe(true);
  expect(router.mayPress("card_1", { kind: "window", program: "moss", window: "main" })).toBe(false);
  expect(router.mayPress("card_1", { kind: "island" })).toBe(false);
  // With the island drawn again, the island alone takes it (the window's press is refused, as before).
  router.hostLive(true);
  expect(router.mayPress("card_1", { kind: "window", program: "code", window: "main" })).toBe(false);
  expect(router.mayPress("card_1", { kind: "island" })).toBe(true);
});

test("B2: the press gate takes a press on an elsewhere card from MOSS Code's reporting window only", () => {
  const router = new EngineCardRouter({ clock: new FakeClock(), hostLive: false });
  const programs = new Map<number, "code" | "moss">([[1, "code"], [2, "moss"], [3, "code"]]);
  const door = { programOf: (id: number) => programs.get(id), islandDrawer: () => false };
  const win = { windows: [{ window: "main", focused: false, visible: true, showing: null }] } as Parameters<EngineCardRouter["report"]>[1];
  router.report({ connId: 1, program: "code" }, win);
  router.report({ connId: 2, program: "moss" }, win);
  expect(router.pending({ id: "card_1" })).toEqual({ kind: "elsewhere", tells: "code" });
  expect(cardPressGate({ door, router }, 1, "card_1")).toBeUndefined();
  expect(cardPressGate({ door, router }, 2, "card_1")).toBe("this card isn't drawn on this environment now");
  // A code connection that reports no window (it draws no fallback card) is refused.
  expect(cardPressGate({ door, router }, 3, "card_1")).toBe("this card isn't drawn on this environment now");
});
