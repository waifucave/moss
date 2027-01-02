// The figure on the screen: whose it is, what it asks of its window, its menu, and when the window is there at all.
import { type TestEntry as UiEntry, bridgeCalls, catalogSpot, fakeApi, fakeApprovals, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { PointEntry } from "@waifucave/moss-plugin-sdk";
import type * as React from "react";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { BotFigure, FigureOnScreen } from "../client";
import { LOAD_MS } from "../client/figure";
import { HOLD_MS } from "../client/mood";
import { PORTRAIT_AGAIN_MS, PORTRAIT_ASK_MS } from "../client/portrait";
import { partsOf, SCREEN_SIZE, SCREEN_WIDEST, whoStands, windowSize } from "../client/screen";
import { shapeOfBox, cleanFigureShape } from "../client/figure-cues";
import type { ActivityView } from "../client/mood";
import { ui } from "../server/index";
import { failureOf, portraitOf, seenPortrait } from "../shared/none";

afterEach(cleanup);

const RENDERER = "moss.character.renderer";
const bot = (id: string, state: ActivityView["state"], since: number): ActivityView => ({ subject: { kind: "bots", id }, state, since, name: id === "juniper" ? "Juniper" : "Kite" });
const FOX = "pack:acme#fox", OWL = "pack:acme#owl";

async function mount(o: { bots?: Record<string, Record<string, unknown>>; settings?: Record<string, unknown>; activity: ActivityView[]; pick?: string | null; part?: React.ReactElement; /** Whether the engine turns a read away now. */ busy?: () => boolean }) {
  const watchers: ((a: ActivityView) => void)[] = [];
  const settingListeners = new Set<(key: string) => void>();
  const own = new Map(Object.entries(o.bots ?? {}).map(([k, v]) => [k, { .../* the person switched it on here */ ("botFigure" in v ? { botOnScreen: true } : {}), ...v } as Record<string, unknown>]));
  const general = new Map(Object.entries(o.settings ?? {}));
  const packs: PointEntry[] = (o.settings?.packs !== undefined ? [] : ["fox", "owl"]).map((id) => ({ pluginId: "acme", entryId: id, value: { id, name: id, file: `/_t/${id}.vrm`, format: "vrm", ...(id === "owl" ? { stands: "anywhere" } : {}) } }));
  const formats: PointEntry[] = o.settings?.formats !== undefined ? [] : [{ pluginId: "moss/vrm", entryId: "vrm", value: { id: "vrm", format: "vrm", name: "vrm", capabilities: ["expressions", "outfits"] } }];
  const hostListeners: ((data: unknown, call?: unknown) => void)[] = [], kinds: string[] = [];
  const api = fakeApi({ pluginId: "moss/character", host: { call: async () => true, on: (_e: string, l: (data: unknown, call?: unknown) => void) => { hostListeners.push(l); return () => undefined; } }, points: { "moss.character.packs": packs, "moss.character.formats": formats }, activity: { list: async (k: string) => { kinds.push(k); return o.activity.filter((a) => a.subject.kind === k); }, watch: (_k: string, l: (a: ActivityView) => void) => { watchers.push(l); return () => undefined; } } } as never);
  const defaults: Record<string, unknown> = { onScreen: false, followBots: true, botFigure: "none", botOnScreen: false, botStays: false, botPortrait: "", botPortraitSeen: "", botFigureHas: "", botFigureFailed: "", botScreenFailed: "", overFullScreen: false, inPictures: false, parts: "", figure: "", ownModels: "" };
  (api as unknown as { settings: unknown }).settings = {
    get: async (key: string | null, at?: { bot?: string }) => {
      if (o.busy?.() === true) throw new Error("moss/character's UI made more than 20 calls this second");
      const all: Record<string, unknown> = { ...defaults, ...Object.fromEntries(general), ...(at?.bot !== undefined ? own.get(at.bot) : {}) };
      return key === null ? all : all[key];
    },
    set: async (key: string, value: unknown, at?: { bot?: string }) => { if (at?.bot !== undefined) own.set(at.bot, { ...own.get(at.bot), [key]: value }); else general.set(key, value); for (const l of [...settingListeners]) l(key); },
    watch: (key: string | null, l: (k: string) => void) => { const f = (k: string) => { if (key === null || key === k) l(k); }; settingListeners.add(f); return () => settingListeners.delete(f); },
  };
  const Draw = ({ props }: { props: unknown }) => <div data-draw={JSON.stringify(props)} />;
  const runtime = runtimeWith({
    api: () => api, core: () => fakeCore({}), approvals: fakeApprovals(), entries: [{ pluginId: "moss/vrm", id: "vrm", spot: RENDERER, key: "vrm", component: "Draw" } as UiEntry],
    spot: ((name: string) => (name === RENDERER ? { name, shape: "keyed", props: {}, declaredBy: "moss/character" } : catalogSpot(name))) as never,
    component: (_p, name) => (name === "Draw" ? Draw as never : undefined), menu: () => o.pick ?? null,
  });
  render(<TestLayer runtime={runtime}>{o.part ?? <FigureOnScreen />}</TestLayer>);
  await act(() => settle(12));
  const drawn = () => { const el = [...document.querySelectorAll("[data-draw]")].find((e) => e.closest(".cl-figure-portrait") === null) ?? null; return el === null ? undefined : JSON.parse(el.getAttribute("data-draw")!) as { mount: string; src: string; bot?: string; shape?: boolean }; };
  const asked = () => bridgeCalls("surface").map((c) => c.args[0] as Record<string, unknown>);
  const last = (key: string) => asked().filter((r) => key in r).at(-1)?.[key];
  const say = (value: Record<string, unknown>) => act(async () => { api.deliver(RENDERER, "moss/vrm", { mount: drawn()!.mount, ...value }); await settle(6); });
  const hear = (a: ActivityView) => act(async () => { for (const l of watchers) l(a); await settle(6); });
  return { api, own, general, kinds, hear, drawn, asked, last, say, tool: (data: unknown, call?: unknown) => { for (const l of hostListeners) l(data, call); }, set: (key: string, value: unknown, bot_?: string) => act(async () => { await (api.settings as unknown as { set(k: string, v: unknown, at?: object): Promise<void> }).set(key, value, bot_ === undefined ? undefined : { bot: bot_ }); await settle(8); }), activity: (a: ActivityView) => act(async () => { for (const w of watchers) w(a); await settle(6); }) };
}

describe("whose character stands on the screen", () => {
  const bots = [{ id: "juniper", figure: FOX, stays: false }, { id: "kite", figure: OWL, stays: false }];
  test("the bot last at work or in talk; one that only falls asleep takes nobody's place", () => {
    expect(whoStands(bots, [bot("juniper", "done", 5), bot("kite", "listening", 9)], undefined)?.id).toBe("kite");
    expect(whoStands(bots, [bot("juniper", "asleep", 20), bot("kite", "done", 9)], "kite")?.id).toBe("kite");
    expect(whoStands(bots, [bot("juniper", "asleep", 20), bot("kite", "idle", 9)], "kite")?.id).toBe("kite");
    expect(whoStands([], [bot("kite", "done", 9)], "kite")).toBeUndefined();
  });
  test("the one that always stays, whoever works", () => {
    expect(whoStands([{ ...bots[0]!, stays: true }, bots[1]!], [bot("juniper", "asleep", 1), bot("kite", "working", 9)], "kite")?.id).toBe("juniper");
  });

  test("a bot with a character: its own figure, moved by that bot alone, and shown", async () => {
    const m = await mount({ bots: { juniper: { botFigure: OWL } }, activity: [bot("juniper", "idle", 1), bot("kite", "working", 9)] });
    expect(m.drawn()).toMatchObject({ src: "/_t/owl.vrm", bot: "juniper", shape: true });
    expect(m.last("visible")).toBe(true);
    await m.say({ names: { expressions: ["thinking", "focused"], motions: [], outfits: [] } });
    await m.activity(bot("juniper", "thinking", 10));
    const cues = m.api.sent.filter((s) => s.point === RENDERER).map((s) => (s.value as { cue?: { name?: string } }).cue?.name).filter((n) => n !== undefined);
    expect(cues).toEqual(["thinking"]);
  });

  test("no bot has one, or its place on the screen is off: nothing is shown", async () => {
    const m = await mount({ bots: { juniper: { botFigure: FOX, botOnScreen: false } }, activity: [bot("juniper", "idle", 1)] });
    expect(m.drawn()).toBeUndefined();
    expect(m.last("visible")).toBe(false);
    await m.set("botOnScreen", true, "juniper");
    expect(m.last("visible")).toBe(true);
    expect(m.last("away")).toBe(false);
  });

  test("a read of the settings that is turned away is asked again, later each time: a switch that is on is never taken for off", async () => {
    const real = globalThis.setTimeout, waits: { fn(): void; ms: number }[] = [];
    let busy = true;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => { if (ms !== undefined && ms >= 1_000 && ms <= 30_000 && ms % 1_000 === 0) { waits.push({ fn, ms }); return 0; } return real(fn, ms, ...(a as [])); }) as never;
    try {
      const m = await mount({ bots: { juniper: { botFigure: OWL } }, activity: [bot("juniper", "idle", 1)], busy: () => busy });
      const first = waits.length;
      expect([m.drawn(), first > 0]).toEqual([undefined, true]);
      await act(async () => { for (const w of waits.slice()) w.fn(); await settle(6); });
      expect(waits.slice(first).every((w) => w.ms === 2_000)).toBe(true);
      busy = false;
      await act(async () => { for (const w of waits.slice(first)) w.fn(); await settle(12); });
      expect([m.drawn()?.src, m.last("visible")]).toEqual(["/_t/owl.vrm", true]);
    } finally { globalThis.setTimeout = real; }
  });

  test("a character whose plugin is gone shows none, not another's", async () => {
    const m = await mount({ bots: { juniper: { botFigure: "pack:gone#x" } }, activity: [bot("juniper", "idle", 1)] });
    expect(m.drawn()).toBeUndefined();
  });

  test("the person's own figure of Settings, with no bot's there", async () => {
    const m = await mount({ settings: { onScreen: true }, activity: [bot("juniper", "idle", 1)] });
    expect(m.drawn()).toMatchObject({ src: "/_t/fox.vrm" });
    expect(m.drawn()!.bot).toBeUndefined();
  });
});

describe("its window", () => {
  test("takes no click until the figure's shape is known, then only in that shape", async () => {
    const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)] });
    expect(m.last("mask")).toEqual({ columns: 1, rows: 1, cells: "0" });
    await m.say({ shape: { columns: 2, rows: 2, cells: "0110" } });
    expect(m.last("mask")).toEqual({ columns: 2, rows: 2, cells: "0110" });
    await m.say({ shape: { columns: 2, rows: 2, cells: "01" } });
    expect(m.last("mask")).toEqual({ columns: 2, rows: 2, cells: "0110" });
  });
  test("a renderer that says no shape: the rect its figure stands in", () => {
    const s = shapeOfBox({ canvas: { width: 100, height: 100 }, figure: { x: 50, y: 0, width: 50, height: 100 } })!;
    expect(cleanFigureShape(s)).toEqual(s);
    expect([s.cells[0], s.cells[31]]).toEqual(["0", "1"]);
  });
  test("is as large as the figure's own proportions ask, within its widest", () => {
    expect(windowSize(undefined)).toEqual({ ...SCREEN_SIZE });
    const slim = windowSize({ canvas: { width: 260, height: 340 }, figure: { x: 0, y: 0, width: 100, height: 300 } });
    expect(slim.height).toBe(SCREEN_SIZE.height);
    expect(slim.width).toBeLessThan(140);
    const wide = windowSize({ canvas: { width: 260, height: 340 }, figure: { x: 0, y: 0, width: 260, height: 130 } });
    expect(wide.width).toBe(SCREEN_WIDEST);
    expect(wide.width / wide.height).toBeCloseTo(1.96, 1);
  });
  test("a press of the main button on the figure moves it; the other opens its menu", async () => {
    const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)] });
    const hold = document.querySelector(".cl-figure-screen__hold")!;
    fireEvent.pointerDown(hold, { button: 2, isPrimary: true });
    expect(m.last("move")).toBeUndefined();
    fireEvent.pointerDown(hold, { button: 0, isPrimary: true });
    expect(m.last("move")).toBe(true);
  });
  test("stands on the screen's lower edge; one whose pack says its drawing is whole may stand anywhere", async () => {
    const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)] });
    expect([m.last("stands"), document.querySelector(".cl-figure[data-stands]") !== null]).toEqual([true, true]);
    await m.set("botFigure", OWL, "juniper");
    expect([m.last("stands"), document.querySelector(".cl-figure[data-stands]")]).toEqual([false, null]);
  });
  test("full screens and pictures of the screen: off until the person turns them on", async () => {
    const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)] });
    expect([m.last("overFullScreen"), m.last("inPictures")]).toEqual([false, false]);
    await m.set("overFullScreen", true);
    expect(m.last("overFullScreen")).toBe(true);
  });
});

describe("its menu", () => {
  const open = async () => {
    await act(async () => { fireEvent.contextMenu(document.querySelector(".cl-figure-screen__hold")!); await settle(6); });
    return bridgeCalls("menu").at(-1)!.args[0] as { id?: string; label?: string; opens?: unknown; submenu?: { id: string; checked: boolean }[] }[];
  };
  const one = { bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)] };
  test("the bot's chat, its size, away until called back, and off the screen", async () => {
    await mount(one);
    const items = await open();
    expect(items.map((i) => i.label).filter((l) => l !== undefined)).toEqual(["Open Juniper's chat", "Size", "Hide until I call it back", "Take it off the screen", "Call it back from MOSS's menu bar or tray icon"]);
    expect(items[0]!.opens).toEqual({ kind: "bot", bot: "juniper" });
    expect(items.find((i) => i.label === "Size")!.submenu!.filter((s) => s.checked).map((s) => s.id)).toEqual(["size:1"]);
  });
  test("a size, and hiding it, go to its window", async () => {
    let m = await mount({ ...one, pick: "size:1.5" });
    await open();
    expect(m.last("zoom")).toBe(1.5);
    cleanup();
    m = await mount({ ...one, pick: "hide" });
    await open();
    expect(m.last("away")).toBe(true);
  });
  for (const pick of ["off", "part:hat"]) test("a refused menu choice says why for " + pick, async () => {
    const m = await mount({ ...one, pick });
    if (pick !== "off") await m.say({ names: { expressions: [], motions: [], outfits: [{ name: "hat", on: true }] } });
    m.api.settings.set = async () => { throw new Error("The engine is away."); };
    await open();
    expect(document.querySelector(".cl-figure-failure")?.textContent).toBe("The engine is away.");
  });
  test("off the screen is the bot's own setting; its character stays its own", async () => {
    const m = await mount({ ...one, pick: "off" });
    await open();
    await act(() => settle(8));
    expect(m.own.get("juniper")).toEqual({ botFigure: FOX, botOnScreen: false });
    expect(m.last("visible")).toBe(false);
  });
  test("a part switched there is kept for that figure, and put back when its model loads again", async () => {
    const m = await mount({ ...one, pick: "part:hat" });
    await m.say({ names: { expressions: [], motions: [], outfits: [{ name: "hat", on: true }] } });
    await open();
    expect(partsOf(m.general.get("parts"), FOX)).toEqual({ hat: false });
    cleanup();
    const again = await mount({ ...one, settings: { parts: JSON.stringify({ [FOX]: { hat: false } }) } });
    await again.say({ names: { expressions: [], motions: [], outfits: [{ name: "hat", on: true }] } });
    expect(again.api.sent.map((s) => (s.value as { cue?: unknown }).cue)).toContainEqual({ type: "outfit", part: "hat", on: false });
    expect(partsOf("no", FOX)).toEqual({});
  });
});

describe("at the top of its bot's chat", () => {
  test("the bot's own, moved by that bot, small in pictures a second; it says when it stands and when it is taken away", async () => {
    const said: boolean[] = [];
    const m = await mount({ bots: { juniper: { botFigure: OWL } }, activity: [bot("juniper", "idle", 1), bot("kite", "working", 9)], part: <BotFigure bot="juniper" stands={(now) => said.push(now)} /> });
    expect(m.drawn()).toMatchObject({ src: "/_t/owl.vrm", bot: "juniper", maxFps: { calm: 15 } });
    // Only what moves it is asked for: the coding sessions' activity is no matter of a bot's own.
    expect([said, m.kinds]).toEqual([[], ["bots"]]);
    await m.say({ names: { expressions: ["thinking", "focused"], motions: [], outfits: [] } });
    // (Its model is read: nothing of it is drawn yet. When it stands: head.test.tsx.)
    expect(said).toEqual([]);
    await m.say({ shape: { columns: 1, rows: 1, cells: "1" } });
    for (let i = 0; i < 100 && said.length === 0; i++) await act(() => Bun.sleep(20));
    expect(said).toEqual([true]);
    await m.activity(bot("juniper", "thinking", 10));
    expect(m.api.sent.filter((s) => s.point === RENDERER).map((s) => (s.value as { cue?: { name?: string } }).cue?.name).filter((n) => n !== undefined)).toEqual(["thinking"]);
    await m.set("botFigure", "none", "juniper");
    // (Read with the changes that came just before it: what the character can do was kept.)
    await act(() => Bun.sleep(350));
    expect([said, m.drawn()]).toEqual([[true, false], undefined]);
  });
  test("its portrait: drawn once out of sight, kept as the bot's picture, and drawn again only for another character", async () => {
    const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)], part: <BotFigure bot="juniper" stands={() => {}} /> });
    const draws = () => [...document.querySelectorAll("[data-draw]")].map((e) => JSON.parse(e.getAttribute("data-draw")!) as { mount: string; picture?: number; framing?: unknown; bot?: string });
    const names = { expressions: [], motions: [], outfits: [] };
    expect(draws()).toHaveLength(1);
    await m.say({ names });
    const own = draws().find((d) => d.picture !== undefined)!;
    expect([own.picture, own.framing, own.bot]).toEqual([256, { mode: "face" }, undefined]);
    await act(async () => { m.api.deliver(RENDERER, "moss/vrm", { mount: own.mount, picture: "https://example.com/a.webp" }); await settle(4); });
    expect(m.own.get("juniper")!.botPortrait).toBeUndefined();
    cleanup();
    const again = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)], part: <BotFigure bot="juniper" stands={() => {}} /> });
    await again.say({ names });
    await act(async () => { again.api.deliver(RENDERER, "moss/vrm", { mount: draws().find((d) => d.picture !== undefined)!.mount, picture: "data:image/webp;base64,UklGRg==" }); await settle(8); });
    const PICTURE = "data:image/webp;base64,UklGRg==";
    expect([again.own.get("juniper")!.botPortrait, draws().length]).toEqual([portraitOf(FOX, PICTURE), 1]);
    const again_ = again.own.get("juniper")!.botPortraitSeen as string;
    expect(again_.startsWith(seenPortrait(FOX, ""))).toBe(true);
    // One that came with the pick from another environment is taken as it is; files of the character that changed here since draw it again.
    for (const [seen, drawn] of [["", 1], [again_, 1], [seenPortrait(FOX, "older files"), 2]] as const) {
      cleanup();
      const m = await mount({ bots: { juniper: { botFigure: FOX, botPortrait: portraitOf(FOX, PICTURE), botPortraitSeen: seen } }, activity: [bot("juniper", "idle", 1)], part: <BotFigure bot="juniper" stands={() => {}} /> });
      await m.say({ names });
      expect([seen, draws().length]).toEqual([seen, drawn]);
      if (drawn === 1) expect(m.own.get("juniper")!.botPortraitSeen).toBe(again_);
    }
    // For a bot whose chat isn't open only the portrait is drawn.
    cleanup();
    await mount({ bots: { juniper: { botFigure: OWL } }, activity: [], part: <BotFigure bot="juniper" stands={() => {}} still /> });
    expect(draws().map((d) => d.picture)).toEqual([256]);
  });
  test("its portrait's renderer is asked to say the picture again, for one that wasn't heard; one that can't be drawn is tried again later, and the log has why", async () => {
    const real = { t: globalThis.setTimeout, i: globalThis.setInterval, e: console.error }, words: string[] = [];
    let ask: (() => void) | undefined, again: (() => void) | undefined;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => { if (ms === PORTRAIT_AGAIN_MS) { again = fn; return 0; } return real.t(fn, ms, ...(a as [])); }) as never;
    globalThis.setInterval = ((fn: () => void, ms?: number, ...a: unknown[]) => { if (ms === PORTRAIT_ASK_MS) { ask = fn; return 0; } return real.i(fn, ms, ...(a as [])); }) as never;
    console.error = (...a: unknown[]) => { words.push(a.join(" ")); };
    try {
      const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [], part: <BotFigure bot="juniper" stands={() => {}} still /> });
      const mountNow = () => (JSON.parse(document.querySelector("[data-draw]")!.getAttribute("data-draw")!) as { mount: string }).mount;
      const first = mountNow();
      ask!();
      expect(m.api.sent.at(-1)!.value).toEqual({ mount: first, ask: "report" });
      await act(async () => { m.api.deliver(RENDERER, "moss/vrm", { mount: first, failed: "no graphics" }); await settle(6); });
      expect([document.querySelector("[data-draw]"), words.join()]).toEqual([null, "the portrait isn't drawn: no graphics"]);
      await act(async () => { again!(); await settle(6); });
      expect(mountNow()).not.toBe(first);
      await act(async () => { m.api.deliver(RENDERER, "moss/vrm", { mount: mountNow(), picture: "data:image/webp;base64,UklGRg==" }); await settle(8); });
      expect(m.own.get("juniper")!.botPortrait).toBe(portraitOf(FOX, "data:image/webp;base64,UklGRg=="));
    } finally { globalThis.setTimeout = real.t; globalThis.setInterval = real.i; console.error = real.e; }
  });
  test("an expression its bot chose stands for a while whatever the bot does next, then the state's own is back, or its own face; what it can do is kept for the bot", async () => {
    const real = globalThis.setTimeout, holds: (() => void)[] = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => { if (ms === HOLD_MS) { holds.push(fn); return 1e9 + holds.length; } return real(fn, ms, ...(a as [])); }) as never;
    try {
      const m = await mount({ bots: { juniper: { botFigure: FOX } }, settings: { followBots: false }, activity: [bot("juniper", "thinking", 1)], part: <BotFigure bot="juniper" stands={() => {}} /> });
      const id = m.drawn()!.mount as string;
      const cues = () => m.api.sent.filter((s) => s.point === RENDERER && (s.value as { mount?: string }).mount === id).flatMap((s) => { const c = (s.value as { cue?: { type: string; name?: string } }).cue; return c === undefined || c.type === "pace" ? [] : [c.name ?? c.type]; });
      await act(async () => { m.api.deliver(RENDERER, "moss/vrm", { mount: id, names: { expressions: ["curious", "shy", "warm-smile"], motions: [], outfits: [] } }); await settle(6); });
      expect(cues()).toEqual(["curious"]);
      expect(JSON.parse(m.own.get("juniper")!.botFigureHas as string)).toEqual({ of: FOX, expressions: ["curious", "shy", "warm-smile"], motions: [], parts: [] });
      // The bot's call reaches its own character though the person lets the avatar follow no bots.
      await act(async () => { m.tool({ id: "1", cue: { type: "expression", name: "shy" } }, { session: "b1", kind: "bot", bot: "juniper" }); await settle(4); });
      await act(async () => { m.activity(bot("juniper", "done", 2)); await settle(4); });
      expect(cues()).toEqual(["curious", "shy"]);
      await act(async () => { holds.at(-1)!(); await settle(4); });
      expect(cues()).toEqual(["curious", "shy", "warm-smile"]);
      await act(async () => { m.activity(bot("juniper", "idle", 3)); await settle(4); });
      expect(cues()).toEqual(["curious", "shy", "warm-smile", "rest"]);
    } finally { globalThis.setTimeout = real; }
  });
  test("with less motion asked for it stands still: the renderer is told, no state moves it, its expression stays; a change of it counts at once", async () => {
    const real = globalThis.matchMedia, heard = new Set<() => void>();
    let less = true;
    globalThis.matchMedia = ((q: string) => ({ media: q, get matches() { return less && q.includes("reduced-motion"); }, addEventListener: (_t: string, l: () => void) => heard.add(l), removeEventListener: (_t: string, l: () => void) => heard.delete(l) })) as never;
    try {
      const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "thinking", 1)], part: <BotFigure bot="juniper" stands={() => {}} /> });
      const id = m.drawn()!.mount, told = () => (m.drawn() as { reducedMotion?: boolean }).reducedMotion;
      const cues = () => m.api.sent.filter((s) => s.point === RENDERER).flatMap((s) => { const c = (s.value as { mount?: string; cue?: { type: string; name?: string } }); return c.mount !== id || c.cue === undefined || c.cue.type === "pace" ? [] : [c.cue.name ?? c.cue.type]; });
      expect(told()).toBe(true);
      await m.say({ names: { expressions: ["curious", "happy"], motions: ["thinking", "done"], outfits: [] } });
      expect(cues()).toEqual(["curious"]);
      less = false;
      await act(async () => { for (const l of [...heard]) l(); await settle(4); });
      expect([told(), cues()]).toEqual([undefined, ["curious"]]);
      await act(async () => { m.activity(bot("juniper", "done", 2)); await settle(4); });
      expect(cues()).toEqual(["curious", "done", "happy"]);
    } finally { globalThis.matchMedia = real; }
  });
  test("a character that is gone, with another of its kind there: no figure, no shape, no clicks taken", async () => {
    const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)] });
    await m.say({ names: { expressions: [], motions: [], outfits: [] }, box: { canvas: { width: 200, height: 300 }, figure: { x: 10, y: 10, width: 100, height: 200 } }, shape: { columns: 2, rows: 2, cells: "1111" } });
    expect((m.last("mask") as { cells: string }).cells).toContain("1");
    expect(m.last("visible")).toBe(true);
    // (What the bot had picked is no figure any more; the owl, of the same format, is.)
    await m.set("botFigure", "pack:acme#gone", "juniper");
    await act(() => Bun.sleep(350));
    expect(m.drawn()).toBeUndefined();
    expect((m.last("mask") as { cells: string }).cells).not.toContain("1");
    expect(m.last("visible")).toBe(false);
  });
  test("a bot that is removed takes its character along; one only switched off here stands nowhere here", async () => {
    const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)] });
    expect(m.last("visible")).toBe(true);
    await m.hear({ ...bot("juniper", "asleep", 2), gone: true } as ActivityView);
    expect(m.last("visible")).toBe(false);
    cleanup();
    const off = await mount({ bots: { juniper: { botFigure: FOX, botOnScreen: false } }, activity: [bot("juniper", "idle", 1)] });
    expect(off.last("visible")).toBe(false);
  });
  test("a model that can't be drawn isn't shown on the screen, and why is kept for the look page", async () => {
    const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)] });
    await m.say({ failed: "The file is damaged." });
    expect([m.last("visible"), m.own.get("juniper")!.botScreenFailed]).toEqual([false, failureOf(FOX, "The file is damaged.")]);
    await m.say({ names: { expressions: [], motions: [], outfits: [] } });
    expect([m.last("visible"), m.own.get("juniper")!.botScreenFailed]).toEqual([true, ""]);
  });
  test("the chat's drawing and the screen's each keep their own word, once: neither takes the other's", async () => {
    const writes: string[] = [];
    const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [bot("juniper", "idle", 1)], part: <><FigureOnScreen /><BotFigure bot="juniper" stands={() => {}} /></> });
    const own = m.own.set.bind(m.own);
    m.own.set = (k, v) => { writes.push(Object.keys(v).filter((x) => /Failed$/.test(x) && v[x] !== m.own.get(k)?.[x]).join()); return own(k, v); };
    const mounts = [...document.querySelectorAll("[data-draw]")].map((e) => (JSON.parse(e.getAttribute("data-draw")!) as { mount: string }).mount);
    expect(mounts.map((x) => x.split("-")[0])).toEqual(["screen", "head"]);
    await act(async () => { m.api.deliver(RENDERER, "moss/vrm", { mount: mounts[0]!, failed: "No room for it." }); m.api.deliver(RENDERER, "moss/vrm", { mount: mounts[1]!, failed: "The file is damaged." }); await settle(20); });
    expect(writes.toSorted()).toEqual(["botFigureFailed", "botScreenFailed"]);
    expect(m.own.get("juniper")).toMatchObject({ botFigureFailed: failureOf(FOX, "The file is damaged."), botScreenFailed: failureOf(FOX, "No room for it.") });
  });
  test("with no figure to draw, or nothing that draws it, nothing stands on the screen: no word floats there", async () => {
    for (const settings of [{ onScreen: true, packs: [] }, { onScreen: true, formats: [] }]) {
      const m = await mount({ settings, activity: [] });
      expect([m.last("visible"), document.querySelector(".cl-figure-screen")!.textContent]).toEqual([false, ""]);
      cleanup();
    }
  });
  test("a model that isn't there after a minute is given up: the face stays, and the look page says why", async () => {
    const real = globalThis.setTimeout, said: boolean[] = [];
    let end: (() => void) | undefined;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => { if (ms === LOAD_MS) { end = fn; return 0; } return real(fn, ms, ...(a as [])); }) as never;
    try {
      const m = await mount({ bots: { juniper: { botFigure: FOX } }, activity: [], part: <BotFigure bot="juniper" stands={(now) => said.push(now)} /> });
      expect(m.drawn()).toBeDefined();
      await act(async () => { end!(); await settle(12); });
      expect([m.drawn(), said, m.own.get("juniper")!.botFigureFailed]).toEqual([undefined, [], failureOf(FOX, "It took too long to load.")]);
    } finally { globalThis.setTimeout = real; }
  });
  test("a setting that comes back as nothing stops no part", async () => {
    const m = await mount({ bots: { juniper: { botFigure: FOX, botPortrait: null, botPortraitSeen: null } }, settings: { followBots: null }, activity: [bot("juniper", "idle", 1)], part: <BotFigure bot="juniper" stands={() => {}} /> });
    await m.say({ names: { expressions: [], motions: [], outfits: [] } });
    expect(m.drawn()).toBeDefined();
  });
  test("a character whose plugin is gone never stands", async () => {
    const said: boolean[] = [];
    await mount({ bots: { juniper: { botFigure: "pack:gone#x" } }, activity: [], part: <BotFigure bot="juniper" stands={(now) => said.push(now)} /> });
    expect(said).toEqual([]);
  });
});

describe("a bot's look page", () => {
  test("a bot's choices: none, each pack's figure, the person's own models", async () => {
    const kept: Record<string, string> = {};
    const ctx = { api: { points: { entries: async () => [{ pluginId: "acme", entryId: "fox", value: { name: { en: "Fox" }, file: "fox.vrm", license: "By Ada, CC BY" } }] }, settings: { get: async (k: string) => (k === "ownModels" ? JSON.stringify([{ name: "Hero", format: "live2d", file: "own/h.model3.json" }]) : kept[k]) } } };
    expect(await ui.figureChoices({ bot: "juniper" }, ctx as never)).toEqual([{ value: "none", title: "None" }, { value: FOX, title: "Fox", help: "By Ada, CC BY" }, { value: "own:live2d:own/h.model3.json", title: "Hero" }]);
    // One that can't be shown says why beside the pick; nothing floats on the screen.
    Object.assign(kept, { botFigure: FOX, botFigureFailed: failureOf(FOX, "The file is damaged.") });
    expect((await ui.figureChoices({ bot: "juniper" }, ctx as never))[1]!.help).toBe("The file is damaged. By Ada, CC BY");
  });
});
