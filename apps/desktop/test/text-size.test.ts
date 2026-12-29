// Settings, Appearance, "Text size" (src/main/text-size.ts): one factor on MOSS Code's windows. What Default leaves exactly as it was, what the other two
// change in the window's own plan, how the choice is read and kept, and where a page's own pixels become the window's points.
import { afterAll, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PREFS, readPrefs, writePrefs } from "../src/main/prefs";
import { buttonsRoom, leastSize, pointInWindow, rectInWindow, TEXT_FACTORS, TEXT_SIZES, textSizeIn, trafficLights } from "../src/main/text-size";
import { readUiEntry, readUiPlugins, type UiPlugin } from "../src/main/ui/model";
import { NARROW_BELOW, UiRuntime } from "../src/main/ui/runtime";
import { mainWindowPlan, TITLE_BAR_HEIGHT, windowButtons } from "../src/main/window";
import { alphaView, mossViews } from "./fake-core/registry";
import { wholePixels } from "../../../packages/plugin-sdk/src/ui/whole-pixels";

/** The window's own document: the app asks it where a part's frame stands (at 200, 40), and it answers. */
const page = { detached: false, send: (_channel: string, m: { type: string; id: string }) => { if (m.type === "rect-query") heard.get("moss:rect-reply")!({ senderFrame: top }, { id: m.id, rect: { x: 200, y: 40, width: 800, height: 600 } }); } };
const top = { processId: 1, routingId: 1, detached: false, url: "moss-core://app/", osProcessId: 9, parent: null };
const handlers = new Map<string, (event: unknown, arg: unknown) => unknown>();
const heard = new Map<string, (event: unknown, arg: unknown) => void>();
mock.module("electron", () => ({
  app: {}, protocol: {}, webFrameMain: { fromId: () => page },
  ipcMain: { handle: (c: string, fn: never) => handlers.set(c, fn), on: (c: string, fn: never) => heard.set(c, fn), removeHandler: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { fromWebContents: () => ({ id: 7 }) },
}));

const dir = mkdtempSync(join(tmpdir(), "text-size-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const repo = join(import.meta.dir, "..", "..", "..");

describe("the choice", () => {
  test("the sizes are the ones Settings offers", () => {
    const manifest = JSON.parse(readFileSync(join(repo, "plugins/moss/plugins/settings/moss.json"), "utf8")) as { settings: Record<string, { options: string[] }> };
    expect(manifest.settings["appearance.textSize"]!.options).toEqual([...TEXT_SIZES]);
  });
  test("it is read from the settings as the engine lists them; none, or no size, is Default", () => {
    expect(textSizeIn([{ key: "other", value: "large" }, { key: "appearance.textSize", value: "large" }])).toBe("large");
    expect(textSizeIn([{ key: "appearance.textSize", value: "small" }])).toBe("small");
    expect(textSizeIn([{ key: "appearance.textSize", value: 16 }])).toBe("default");
    expect(textSizeIn([])).toBe("default");
    expect(textSizeIn(undefined)).toBe("default");
  });
  test("it is kept for the next start, where Default leaves nothing in the file", () => {
    const file = join(dir, "prefs.json");
    writePrefs(file, { ...DEFAULT_PREFS, textSize: "large" });
    expect(readPrefs(file)).toEqual({ ...DEFAULT_PREFS, textSize: "large" });
    writePrefs(file, DEFAULT_PREFS);
    expect(readPrefs(file)).toEqual(DEFAULT_PREFS);
    writeFileSync(file, JSON.stringify({ ...DEFAULT_PREFS, textSize: "huge" }));
    expect(readPrefs(file)).toEqual(DEFAULT_PREFS);
  });
});

describe("the window", () => {
  const input = { acrylic: false, title: "MOSS Code", dark: false, solid: "#ECECEC", symbol: "#1F1F1F", webPreferences: {} };
  test("Default is the window as it is without a text size", () => {
    expect(TEXT_FACTORS.default).toBe(1);
    for (const platform of ["darwin", "win32", "linux"] as const) expect(mainWindowPlan({ ...input, platform, textFactor: TEXT_FACTORS.default })).toEqual(mainWindowPlan({ ...input, platform }));
    const mac = mainWindowPlan({ ...input, platform: "darwin", textFactor: 1 }).options;
    expect([mac.trafficLightPosition, mac.minWidth, mac.minHeight]).toEqual([{ x: 17, y: 15 }, 640, 420]);
    expect(windowButtons({ ...input, platform: "win32", textFactor: 1 })?.height).toBe(TITLE_BAR_HEIGHT);
    const at = { x: 10.5, y: 3.25, width: 300, height: 200 };
    expect(rectInWindow(at, 1)).toBe(at);
  });
  test("its buttons stand in the middle of a higher or lower title bar, as far from the edge", () => {
    for (const size of ["small", "large"] as const) {
      const bar = TITLE_BAR_HEIGHT * TEXT_FACTORS[size], at = trafficLights(TITLE_BAR_HEIGHT, TEXT_FACTORS[size]);
      expect(at.x).toBe(17);
      // The buttons are 15 points high at Default's place: as much bar over them as under them, within a point.
      expect(Math.abs((bar - 15) / 2 - at.y)).toBeLessThanOrEqual(1);
      expect(windowButtons({ ...input, platform: "win32", textFactor: TEXT_FACTORS[size] })?.height).toBe(Math.round(bar));
    }
  });
  test("the page leaves the Mac's buttons their 80 points at every size, in whole pixels of its own", () => {
    expect(TEXT_SIZES.map((size) => buttonsRoom(TEXT_FACTORS[size]))).toEqual([89, 80, 71]);
    for (const size of TEXT_SIZES) expect(Math.abs(buttonsRoom(TEXT_FACTORS[size]) * TEXT_FACTORS[size] - 80)).toBeLessThan(0.5);
  });
  test("a window 1024 wide keeps its sidebar beside the conversation at every size", () => {
    for (const size of TEXT_SIZES) expect(1024 / TEXT_FACTORS[size]).toBeGreaterThanOrEqual(NARROW_BELOW);
  });
  test("larger text never leaves its page less room than the least window had; smaller text keeps the least window", () => {
    const large = leastSize({ width: 640, height: 420 }, TEXT_FACTORS.large);
    expect(large.width / TEXT_FACTORS.large).toBeCloseTo(640, 0);
    expect(leastSize({ width: 640, height: 420 }, TEXT_FACTORS.small)).toEqual({ width: 640, height: 420 });
  });
});

describe("what stands over the page", () => {
  const frame = { processId: 1, routingId: 2, detached: false, url: "moss-plugin://p/", osProcessId: 9, parent: null };
  const event = { senderFrame: frame, sender: {} };
  /** The app's own handlers over one part whose frame stands at 200, 40 of its window's page. */
  async function setup(factor: { now: number }, gone = { now: false }) {
    const { installIpc } = await import("../src/main/ui/electron");
    const views: unknown[] = [];
    let again: ((windowId: number) => void) | undefined;
    const runtime = {
      // A web page is no part of the document that places it: only `webOf` answers for it.
      partOf: (_f: unknown, mount: string) => { if (gone.now || mount.startsWith("web")) throw new Error("that part isn't in this document"); return "acme/part"; }, capabilitiesOf: () => new Set(["browser", "sessions.read"]),
      placeOf: () => ({ windowId: 7, steps: [{ parent: { processId: 1, routingId: 1 }, child: "m1" }] }),
      webOf: () => { if (gone.now) throw new Error("that web part isn't in this document"); return { windowId: 7, plugin: { id: "acme/part" }, web: {} }; },
      ownDocument: () => ({ windowId: 7, frame }),
    };
    const hooks = {
      textFactor: () => factor.now, placesAgain: (f: (windowId: number) => void) => { again = f; },
      viewFrame: (_w: number, _m: string, name: string, bounds: unknown) => views.push([name, bounds]),
      webFrame: (_w: number, _m: string, _web: unknown, bounds: unknown) => views.push(["web", bounds]),
      appFrame: (_w: number, _k: string, _c: unknown, bounds: unknown) => { views.push(["app", bounds]); return "shown"; },
    };
    installIpc(runtime as never, hooks as never, () => {});
    return { views, again: (w: number) => again?.(w) };
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const rect = { x: 0, y: 10, width: 400, height: 300 };

  test("a view, a web page and an app's page stand at their part's place in the window's points", async () => {
    const t = await setup({ now: 1.125 });
    heard.get("moss:view-frame")!(event, { mount: "m1", name: "browser", rect });
    heard.get("moss:web-frame")!(event, { mount: "web1", rect });
    await handlers.get("moss:app-view")!(event, { mount: "m1", session: "s_1", callId: "c1", rect });
    await settle();
    const at = { x: 225, y: 56.25, width: 450, height: 337.5 };
    expect(t.views).toEqual(expect.arrayContaining([["browser", at], ["web", at], ["app", at]]));
    expect(t.views).toHaveLength(3);
  });
  test("at Default they stand where the page says, to the pixel", async () => {
    const t = await setup({ now: 1 });
    heard.get("moss:view-frame")!(event, { mount: "m1", name: "browser", rect });
    await settle();
    expect(t.views).toEqual([["browser", { x: 200, y: 50, width: 400, height: 300 }]]);
  });
  test("when the size changes each is put again, though its part has nothing new to say; one that is gone is not", async () => {
    const factor = { now: 1 };
    const t = await setup(factor);
    heard.get("moss:view-frame")!(event, { mount: "m1", name: "browser", rect });
    heard.get("moss:web-frame")!(event, { mount: "web1", rect });
    await settle();
    heard.get("moss:web-frame")!(event, { mount: "web1", rect: null });
    t.views.length = 0;
    factor.now = 0.9;
    t.again(8);
    await settle();
    expect(t.views).toEqual([]);
    t.again(7);
    await settle();
    expect(t.views).toEqual([["browser", { x: 180, y: 45, width: 360, height: 270 }]]);
  });
  test("a part that went with its panel, whose last word came too late to be heard, has nothing put back when the size changes", async () => {
    const factor = { now: 1 }, gone = { now: false };
    const t = await setup(factor, gone);
    heard.get("moss:view-frame")!(event, { mount: "m1", name: "browser", rect });
    heard.get("moss:web-frame")!(event, { mount: "web1", rect });
    await handlers.get("moss:app-view")!(event, { mount: "m1", session: "s_1", callId: "c1", rect });
    await settle();
    t.views.length = 0;
    gone.now = true;
    factor.now = 1.125;
    t.again(7);
    await settle();
    expect(t.views).toEqual([]);
  });
  test("a plugin's web page that stands is put again with the size, by the windows' own runtime; one that went is not", async () => {
    const { installIpc } = await import("../src/main/ui/electron");
    const web = {
      id: "acc-page", topId: "acc-page", layer: "acc-page", treeHash: "0".repeat(64), assetBase: "/plugins/acc-page", css: [], source: "installed", enabledAt: 1000, capabilities: new Set(["sessions.read", "conversation.read"]),
      bots: "all", isBot: false, themes: [], locales: [], dataFiles: [], entries: [readUiEntry("acc-page", { spot: "conversation", web: { entry: "page.html", partition: "main" } })!],
    } as unknown as UiPlugin;
    let n = 0, again: ((windowId: number) => void) | undefined, factor = 1;
    const rt = new UiRuntime({ os: "macos", platform: "darwin", token: () => `t${++n}`, send: (_f, m) => { if (m.type === "rect-query") page.send("", m as never); } });
    rt.setRegistry([...readUiPlugins([...mossViews(), alphaView()] as never), web]);
    rt.openWindow(7, { material: "vibrancy" });
    const rootFrame = { processId: 1, routingId: 1, url: "moss-core://app/", osPid: 9, parent: null };
    const root = rt.describe(rootFrame, 7, undefined);
    const shell = rt.resolve(rootFrame, root.mount, "app.root").items[0] as { layer: string; url: string };
    const token = new URL(shell.url).searchParams.get("mount")!;
    rt.serveDocument(shell.layer, token);
    const shellFrame = { processId: 2, routingId: 2, url: shell.url, osPid: 10, parent: rootFrame };
    const info = rt.describe(shellFrame, 7, token);
    const tab = rt.resolve(shellFrame, info.mount, "main", "agent").items[0]!;
    const part = rt.resolve(shellFrame, tab.mount, "conversation").items.find((i) => i.kind === "web")!;
    expect(() => rt.partOf(shellFrame, part.mount)).toThrow("that part isn't in this document");
    const views: unknown[] = [];
    installIpc(rt, {
      textFactor: () => factor, placesAgain: (f: (windowId: number) => void) => { again = f; },
      webFrame: (_w: number, mount: string, _web: unknown, bounds: unknown) => views.push([mount, bounds]),
    } as never, () => {});
    heard.get("moss:web-frame")!({ senderFrame: { ...shellFrame, osProcessId: 10, detached: false, parent: top }, sender: {} }, { mount: part.mount, rect });
    await settle();
    expect(views).toEqual([[part.mount, { x: 200, y: 50, width: 400, height: 300 }]]);
    views.length = 0;
    factor = 1.125;
    again!(7);
    await settle();
    expect(views).toEqual([[part.mount, { x: 225, y: 56.25, width: 450, height: 337.5 }]]);
    views.length = 0;
    rt.release(shellFrame, [part.mount]);
    factor = 0.9;
    again!(7);
    await settle();
    expect(views).toEqual([]);
  });
  test("a point of the page is the same place in the window", () => {
    expect(pointInWindow({ x: 100, y: 41 }, 1.125)).toEqual({ x: 113, y: 46 });
    expect(pointInWindow({ x: 100, y: 41 }, 1)).toEqual({ x: 100, y: 41 });
  });
});

describe("two things that touch, where a point isn't whole pixels", () => {
  // A sealed button reads that something lies over it when a neighbour is drawn on the pixel they share, and takes no press: they stand a hair apart there.
  const css = readFileSync(join(repo, "packages/plugin-sdk/src/ui/answers/answers.css"), "utf8");
  const at = css.indexOf("@media not ((resolution: 1dppx) or (resolution: 2dppx) or (resolution: 3dppx))");
  test("the split answer's halves and its menu's rows stand apart there, and only there", () => {
    expect(at).toBeGreaterThan(0);
    expect(css.slice(at)).toMatch(/\.cl-answer-split,\s*\.cl-answers__menu \{\s*gap: 2px;/);
    for (const rule of [".cl-answer-split {", ".cl-answers__menu {"]) {
      const own = css.slice(css.indexOf(rule), css.indexOf("}", css.indexOf(rule)));
      expect(css.indexOf(rule)).toBeLessThan(at);
      expect(own).not.toContain("gap");
    }
  });
});

describe("a card's sealed frame, where a point isn't whole pixels", () => {
  test("it has the room its page asked for, wherever it stands", () => {
    for (const ratio of [0.9, 1.125, 1.25, 1.5, 1.8, 2.25, 2.5]) for (let size = 1; size <= 200; size++) {
      // The browser keeps a length in 64ths of a pixel and draws the frame from the nearest whole pixel to the nearest whole pixel.
      const long = Math.floor(wholePixels(size, ratio) * ratio * 64) / 64;
      for (let at = 0; at < 1; at += 1 / 16) expect(Math.round(at + long) - Math.round(at)).toBeGreaterThanOrEqual(size * ratio - 0.01);
      expect(long - size * ratio).toBeLessThan(1.05);
    }
  });
  test("where it is whole nothing changes", () => {
    for (const ratio of [1, 2, 3]) for (const size of [0, 24, 28, 134.24]) expect(wholePixels(size, ratio)).toBe(size);
    expect(wholePixels(0, 1.8)).toBe(0);
  });
});

describe("the app's own code", () => {
  // The window, its preload and its views are Electron's; the row that draws them is scripts/acceptance/text-size-step.ts.
  const main = readFileSync(join(import.meta.dir, "../src/main/index.ts"), "utf8");
  test("every window that shows MOSS Code follows the size, and no surface does", () => {
    expect(main.match(/^\s+followTextSize\(win\);$/gm)).toHaveLength(3);
    for (const [from, to] of [["async function openMainWindow", "const sessionWindows ="], ["async function openSessionWindow", "function bringSessionWindow"], ["async function showFallbackCard", "function fitFallback"]] as const) {
      const at = main.indexOf(from);
      expect(at).toBeGreaterThan(0);
      expect(main.slice(at, main.indexOf(to, at))).toContain("followTextSize(win);");
    }
  });
  test("the choice is read when the engine is there and whenever its plugin's settings change", () => {
    expect(main).toContain("if (id === TEXT_SIZE_PLUGIN && pair.client) void readTextSize(pair.client);");
    expect(main).toContain("  void readTextSize(client);\n  syncSurfaces();");
  });
});
