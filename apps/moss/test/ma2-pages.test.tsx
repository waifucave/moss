// Lane MA2's three pages under happy-dom, against MA's fake engine through MOSS's own engine seam (MossEngine): the
// side panel shows the live picture's frames as inert pixels with the publisher's name, says so plainly when no tool
// publishes, lists the routines, and has no input path at all; the Plugins page's two settings call tool.setAvailability
// and tool.setPermission, show the declared default and are worded apart; a key typed in Settings reaches the engine
// once and is never drawn back; a bot's page edits its record; and a bot's plugin settings are drawn from schemas this
// file makes up (two plugins nobody ships), so nothing in the page knows a plugin.
import { PAIRING_NEW_KEY, PAIRING_OTHER_REMOVED, PAIRING_REMOVED_THERE } from "@waifucave/moss-protocol";
import { PAIRING_REMOVALS } from "../../../plugins/moss/plugins/settings/client/strings";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEndpoint, dial } from "../src/main/client";
import { MossEngine } from "../src/main/engine";
import { settingsParams } from "../src/main/settings-calls";
import { startAccountSignIn, startSignIn } from "../src/main/account-sign-in";
import { SealedFrames } from "../src/main/sealed";
import { CLIPBOARD_WRITE, COPY_PRESS_MS, copyAllowed, PressRecord } from "../src/main/press";
import { mossHello } from "../src/main/connection";
import { startFakeEngine, type FakeEngine } from "./fake-engine/engine";
import type { BotSetting, MossBridge } from "../src/shared/view";
import type { ToolsAnswer } from "../../../plugins/moss/plugins/settings/client/door";
import { connectorAnswer } from "../../../packages/plugin-sdk/src/ui/tool-groups/sample";
import { onePress, takeRefused } from "./one-press";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: (_, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, cleanup, render, fireEvent } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { SidePanel, inertFrame } = await import("../src/window/panel/SidePanel");
const { scheduleSent, scheduleShown, scheduleWords, specOf, tomorrow, whenOf } = await import("../src/window/panel/when");
const { PluginsPage, WHAT_MOSS_SHOWS } = await import("../src/window/plugins/PluginsPage");
const { SettingsPage } = await import("../src/window/settings/SettingsPage");
const { BotPanel } = await import("../src/window/bots/BotPanel");
const { BotLook } = await import("../src/window/bots/BotLook");
const { SetupGuide } = await import("../src/window/setup/SetupGuide");

/** A 1x1 PNG, the fixture picture's frame. */
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));

const homes: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => {
  // Each change of the page's came from a press of its own, as main asks it.
  const refused = takeRefused();
  // A row that fails before its own unmount leaves no page behind for the next file's rows.
  cleanup();
  for (const c of closers.splice(0).reverse()) await c();
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
  expect(refused).toEqual([]);
});

const settle = async (ms = 60): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
async function until(what: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out");
    await settle(20);
  }
}
/** Opens a tab of a bot's panel, as a press on it: `face`, `model`, `visual-answers`, `instructions`, `memory`, `archive` or `plugin:<id>`. */
async function botTab(r: { container: HTMLElement }, tab: string): Promise<void> {
  const sel = `[data-bot-panel] [role=tab][data-section="${tab}"]`;
  await until(() => r.container.querySelector(sel) !== null && r.container.querySelector("[data-bot-page]") !== null);
  await act(async () => { fireEvent.click(r.container.querySelector(sel)!); });
  await until(() => r.container.querySelector(`[data-bot-page][data-bot-tab="${tab}"]`) !== null);
}

/** What went to the clipboard. */
const clip: string[] = [];
/** MOSS's window bridge over the real engine seam, as main wires it (no press gate: there is no main here). Every call
 *  the page makes is recorded by name. */
async function setup(opts: { connector?: ToolsAnswer; place?: "attached" | "home"; longTalk?: { bot: string; messages: number; calls?: number }; models?: unknown[]; routinesAway?: string[]; routineOn?: string; savedKey?: string; routineTriggers?: Parameters<typeof startFakeEngine>[0]["routineTriggers"]; routineHooks?: Record<string, { url?: string }> } = {}): Promise<{ e: FakeEngine; engine: MossEngine; bridge: MossBridge; used: string[]; opened: string[] }> {
  const home = mkdtempSync(join(tmpdir(), "ma2-"));
  homes.push(home);
  const e = await startFakeEngine({ home, picturePng: PNG, frameMs: 100, ...(opts.place === undefined ? {} : { place: opts.place }), ...(opts.connector !== undefined ? { connector: opts.connector } : {}), ...(opts.longTalk !== undefined ? { longTalk: opts.longTalk } : {}), ...(opts.routinesAway !== undefined ? { routinesAway: opts.routinesAway } : {}), ...(opts.routineOn !== undefined ? { routineOn: opts.routineOn } : {}), ...(opts.savedKey !== undefined ? { savedKey: opts.savedKey } : {}), ...(opts.routineTriggers !== undefined ? { routineTriggers: opts.routineTriggers } : {}), ...(opts.routineHooks !== undefined ? { routineHooks: opts.routineHooks } : {}), ...(opts.models !== undefined ? { models: opts.models as never } : {}) });
  closers.push(() => e.close());
  const client = (await dial(daemonEndpoint(home)))!;
  closers.push(() => client.close());
  await client.request("protocol.prove", { nonce: "n" });
  await client.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
  const engine = new MossEngine(new SealedFrames("moss"));
  client.onNotification((m, p) => engine.notification(m, p));
  engine.setConnection("connected");
  await engine.attach(client);
  const none = () => () => {};
  // The person's browser is a spy here: the addresses main would have opened.
  const opened: string[] = [];
  const real: MossBridge = {
    view: async () => engine.view(), onView: (fn) => engine.onView(fn), showing: () => {}, pendingShow: async () => undefined, onShow: () => () => {},
    conversation: (b, before) => engine.conversation(b, before), onMessage: none,
    send: async () => ({ ok: true }), pickAttachments: async () => [], dropAttachments: async () => [], releaseAttachments: () => {}, createBot: (n, m, material, effort, instructions) => engine.createBot(n, m, material, effort, instructions), markRead: () => {}, placeBot: (bot, to) => engine.placeBot(bot, to), pinBot: (bot, pinned) => engine.pinBot(bot, pinned),
    routines: (b) => engine.routines(b), routineStarts: (b) => engine.routineStarts(b), connectPart: (p) => engine.connectPart(p), routineInstructions: (b, id) => engine.routineInstructions(b, id), runRoutine: (id) => engine.runRoutine(id),
    createRoutine: (b, r) => engine.createRoutine(b, r), editRoutine: (b, id, p) => engine.editRoutine(b, id, p), copyRoutineAddress: (_b, id, again) => engine.copyRoutineAddress(id, again, (text) => { clip.push(text); }), removeRoutine: (b, id) => engine.removeRoutine(b, id), memory: (b) => engine.memory(b), memoryFile: (b, p) => engine.memoryFile(b, p), pictures: (b) => engine.pictures(b), openPicture: (id) => engine.openPicture(id),
    closePicture: (id) => engine.closePicture(id), onPictureFrame: (fn) => engine.onPictureFrame(fn),
    cardFrame: async () => undefined, onCardHeight: none, onCardSaid: none, talk: () => {},
    plugins: () => engine.plugins(), setAvailability: (s, t, a) => engine.setAvailability(s, t, a),
    addPlugin: (from) => engine.addPlugin("link" in from ? from : "file" in from ? { file: "/nowhere.md" } : { folder: "/nowhere" }),
    settings: () => engine.settings(), settingsCall: (m, p) => engine.settingsCall(m, settingsParams(m, p)), botSettings: (b) => engine.botSettings(b), setBotSetting: (b, p, k, v) => engine.setBotSetting(b, p, k, v),
    botInstructions: (id) => engine.botInstructions(id),
    setLevel: (c, l) => engine.setLevel(c, l), setAttachMode: (m) => engine.setAttachMode(m),
    retryEngine: async () => {}, installUpdate: async () => true, appearance: () => engine.appearance(), setAppearance: (t) => engine.setAppearance(t), appIcon: async () => "auto", setAppIcon: async () => true,
    setBotLan: (bot, on) => engine.setBotLan(bot, on),
    setBotToolType: (bot, value) => engine.setBotToolType(bot, value),
    notifications: () => engine.notifications(), setNotification: (k, on) => engine.setNotification(k, on),
    relay: () => engine.relay(), setRelay: (c) => engine.setRelay(c),
    submitSecret: (id, value) => engine.submitSecret(id, value), pairBegin: () => engine.pairBegin(), pairJoin: (c) => engine.pairJoin(c), pairCancel: () => engine.pairCancel(), removeDevice: (id) => engine.removeDevice(id),
    setPermission: (s, t, p) => engine.setPermission(s, t, p),
    signIn: (p, i, k, then) => startSignIn(engine, p, i, k, then, (url) => { opened.push(url); }), signOut: (p, i) => engine.signOut(p, i), renewHere: (id) => engine.renewHere(id),
    accountSignIn: (p) => startAccountSignIn(engine, p, (url) => { opened.push(url); }), accountSignOut: () => engine.accountSignOut(),
    botRecord: (id) => engine.botRecord(id), editBot: (id, patch) => engine.editBot(id, patch), models: () => engine.models(),
    setup: () => engine.setup(), setupProviders: () => engine.setupProviders(), openTerms: async () => false, setDefaultModel: (m) => engine.setDefaultModel(m), skipSetup: () => engine.skipSetup(), sandbox: () => engine.sandbox(), setUpSandbox: () => engine.setUpSandbox(), screenGrants: () => engine.screenGrants(), askScreenGrants: () => engine.askScreenGrants(), cliPath: () => engine.cliPath(), setCliPath: (on) => engine.setCliPath(on), version: () => engine.version(),
    archiveBot: (id) => engine.archiveBot(id), deleteBot: (id) => engine.deleteBot(id), deleteConversation: (b) => engine.deleteConversation(b), deleteAccount: () => engine.deleteAccount(), eraseEverything: () => engine.eraseEverything(), archivedBots: () => engine.archivedBots(), restoreBot: (id) => engine.restoreBot(id), retry: (b) => engine.retry(b), answer: (b, c, a, n) => engine.answerQuestion(b, c, a, n), skipQuestion: (b, c) => engine.answerQuestion(b, c, {}, undefined, true), stop: (b) => engine.stop(b), openLink: async () => false, pictureInput: () => {}, noticesSeen: (id) => engine.noticesSeen(id), noticesDismiss: (id) => engine.noticesDismiss(id),
    reviewFolder: (id) => engine.reviewFolder(id),
  };
  const used: string[] = [];
  const bridge = new Proxy(real, { get: (t, k: string) => { const f = t[k as keyof MossBridge] as unknown; return typeof f === "function" ? (...a: unknown[]) => { used.push(k); return (f as (...x: unknown[]) => unknown)(...a); } : f; } });
  (window as unknown as { moss: MossBridge }).moss = onePress(bridge);
  return { e, engine, bridge, used, opened };
}

const callsOf = (e: FakeEngine, method: string) => e.calls().filter((c) => c.method === method).map((c) => c.params as Record<string, unknown>);

/** A bot's look and name over the fake engine. */
const lookAt = (engine: Awaited<ReturnType<typeof setup>>["engine"], id = "juniper", onClose = () => {}) => render(h(BotLook, { bot: engine.view().bots.find((b) => b.id === id)!, rev: 0, onClose }));

test("MOSS Code's settings know what the engine says of a pairing with a removed environment by its own sentences", () => {
  expect(PAIRING_REMOVALS).toEqual({ newKey: PAIRING_NEW_KEY, removedThere: PAIRING_REMOVED_THERE, otherRemoved: PAIRING_OTHER_REMOVED });
});

describe("the side panel", () => {
  test("the bot's own folder has no place in it: its kinds are the screen, the routines, the memory and the environment's screen", async () => {
    const { engine, e } = await setup();
    const bot = engine.view().bots.find(b => b.id === "juniper")!;
    const r = render(h(SidePanel, { bot, onClose: () => {} }));
    await click(r.container.querySelector(".cl-panel-tabs__new"));
    await until(() => r.container.querySelector("[data-panel-option=memory]") !== null);
    expect([r.container.querySelector("[data-panel-option=bot-files]"), callsOf(e, "bot.home")]).toEqual([null, []]);
    const before = callsOf(e, "routine.list").length;
    await click(r.container.querySelector("[data-panel-tab=routines] [role=tab]"));
    await until(() => callsOf(e, "routine.list").length > before);
    r.unmount();
  });

  test("the bot's screen: live frames as inert pixels, what the bot does under them, the routines on their own tab", async () => {
    const { engine } = await setup();
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    const r = render(h(SidePanel, { bot, onClose: () => {}, onSettings: () => {} }));
    await until(() => r.container.querySelector(".screen__view img") !== null);
    const img = r.container.querySelector(".screen__view img") as HTMLImageElement;
    expect(img.getAttribute("src")?.startsWith("data:image/png;base64,")).toBe(true);
    expect(img.getAttribute("draggable")).toBe("false");
    // Whose picture it is, by the plugin's name; under it one line, and no "Live" over it.
    const view = r.container.querySelector(".screen__view");
    expect(view?.getAttribute("aria-label")).toBe("Juniper's screen, from MOSS Browser");
    expect(view?.textContent).toBe("");
    expect(r.container.querySelector("[data-screen-doing]")?.textContent).not.toContain("moss/browser");
    expect(r.container.querySelector(".screen")?.getAttribute("aria-label")).toContain("Juniper's screen");
    expect(r.container.querySelector("[data-view=routines]")?.hasAttribute("hidden")).toBe(true);
    await click(r.container.querySelector("[data-panel-tab=routines] [role=tab]"));
    expect(r.container.querySelector("[data-view=routines]")?.hasAttribute("hidden")).toBe(false);
    // The routines: three, one of them paused, each with its schedule in words.
    await until(() => r.container.querySelectorAll("[data-routine]").length === 5);
    expect(r.container.querySelectorAll("[data-routine][data-paused=true]").length).toBe(1);
    expect(r.container.querySelector("[data-routine=juniper-visa] .agents__open")?.getAttribute("aria-description")).toContain("Paused");
    expect(r.container.querySelector("[data-routine=juniper-prices] .agents__open")?.getAttribute("aria-description")).toContain("Every day at 7:00");
    // No share button (item 126); settings and close are there.
    const labels = [...r.container.querySelectorAll(".panel__head > button")].map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual(["Juniper's settings", "Close the side panel"]);
    expect(r.container.textContent?.toLowerCase()).not.toContain("share");
    r.unmount();
  });

  test("the screen has no input path: nothing to focus, and pointer and keys reach nothing", async () => {
    const { e, engine, used } = await setup();
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    const r = render(h(SidePanel, { bot, onClose: () => {} }));
    await until(() => r.container.querySelector(".screen__view img") !== null);
    const screen = r.container.querySelector(".screen")!;
    expect(screen.querySelectorAll("button, input, textarea, select, a, iframe, webview, [tabindex], [contenteditable]").length).toBe(0);
    expect(screen.querySelectorAll(".screen__view img").length).toBe(1);
    const before = { used: used.length, calls: e.calls().length };
    const img = screen.querySelector("img")!;
    for (const target of [screen, img, screen.querySelector(".screen__view")!]) {
      fireEvent.pointerDown(target); fireEvent.mouseDown(target); fireEvent.click(target); fireEvent.dblClick(target);
      fireEvent.pointerUp(target); fireEvent.contextMenu(target); fireEvent.wheel(target);
      fireEvent.keyDown(target, { key: "a" }); fireEvent.keyDown(target, { key: "Enter" });
    }
    await settle(150);
    // Only the picture's own frames kept arriving, and main was told of the tries (it says "watch only" and sends nothing
    // on): no other bridge call, and no engine call came from any of it.
    const said = used.slice(before.used).filter((n) => n !== "onPictureFrame");
    expect(said.length).toBeGreaterThan(0);
    expect(said.every((n) => n === "pictureInput")).toBe(true);
    expect(e.calls().slice(before.calls).map((c) => c.method)).toEqual([]);
    r.unmount();
  });

  test("a bot with no tool publishing gets a plain state, and the panel never draws a frame that isn't an image", async () => {
    const { engine } = await setup();
    const bot = engine.view().bots.find((b) => b.id === "kite")!;
    const r = render(h(SidePanel, { bot, onClose: () => {} }));
    await until(() => r.container.querySelector("[data-screen-state=none]") !== null);
    expect(r.container.querySelector(".screen")?.textContent).toContain("When Kite uses a tool that shows its work");
    expect(r.container.querySelectorAll(".screen img").length).toBe(0);
    r.unmount();
    expect(inertFrame("data:image/webp;base64,AAAA")).toBe("data:image/webp;base64,AAAA");
    for (const bad of ["data:text/html;base64,PGI+", "javascript:alert(1)", "https://example.test/x.png", "data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,AA\"onerror=x"]) {
      expect(inertFrame(bad)).toBeUndefined();
    }
  });
});

describe("the Plugins page", () => {
  test("the bundled Whiteboard and data page tools are offered to bots on demand", async () => {
    const { default: manifest } = await import("../../../plugins/whiteboard/moss.json");
    const { TOOLS } = await import("../../../plugins/whiteboard/host/tools");
    const server = manifest.contributes.mcpServers.whiteboard;
    expect(server.tools["*"]).toBe("on-demand");
    await setup({ connector: { plugins: [{ pluginId: manifest.id, name: manifest.name, server: "whiteboard-whiteboard",
      tools: TOOLS.map(t => ({ name: t.name, readOnly: server.readOnly.includes(t.name), declared: "on-demand", permission: "ask", cardRules: [] })),
    }] } });
    const r = render(h(PluginsPage, {}));
    await until(() => !!r.container.querySelector("[data-plugin=whiteboard]"));
    const plugin = r.container.querySelector("[data-plugin=whiteboard]")!;
    expect(plugin.querySelector("h2")?.textContent).toBe("Whiteboard and data page");
    expect(plugin.querySelector("[data-labels]")?.textContent).toContain("Tools");
    for (const t of ["WhiteboardRead", "WhiteboardEdit", "WhiteboardExport", "DataPageRead", "DataPageEdit"]) {
      expect(plugin.querySelector(`[data-tool="${t}"] [data-setting=availability] [aria-checked=true]`)?.getAttribute("data-value")).toBe("on-demand");
    }
  });

  test("where a plugin's tools run is one choice above its tools, kept as the engine holds it; a plugin with none on a device has no such choice", async () => {
    const { e } = await setup({ place: "attached" });
    const r = render(h(PluginsPage, {})), at = () => r.container.querySelector("[data-plugin=weather-notes] [data-setting=place] [aria-checked=true]")?.textContent;
    await until(() => at() !== undefined);
    expect(at()).toBe("The device in use");
    await click(r.container.querySelector("[data-plugin=weather-notes] [data-setting=place] [data-value=home]")!);
    await until(() => at() === "The bot’s or session’s own device");
    expect(callsOf(e, "plugin.setPlace")).toEqual([{ id: "weather-notes", place: "home" }]);
    expect(r.container.querySelector("[data-plugin='moss/web'] [data-setting=place]")).toBeNull();
  });

  test("a newer plugin is listed without applying it, then updated on a click", async () => {
    const { e } = await setup();
    const r = render(h(PluginsPage, {}));
    await until(() => !!r.container.querySelector("[data-plugin=weather-notes]"));
    await until(() => !!r.container.querySelector("[data-update=weather-notes]"));
    expect(callsOf(e, "plugin.update")).toEqual([{ list: true }]);
    expect(r.container.querySelector("[data-update=weather-notes]")?.textContent).toContain("1.1.0");
    await click(r.container.querySelector("[data-update=weather-notes] .cl-plugin-index__install")!);
    await until(() => callsOf(e, "plugin.update").length === 2);
    expect(callsOf(e, "plugin.update")[1]).toEqual({ id: "weather-notes", card: true });
  });

  test("a connector's tools stand in two groups, a whole group is set with one press, and one that isn't connected says when they show", async () => {
    const { e } = await setup({ connector: connectorAnswer({ set: true }) });
    const r = render(h(PluginsPage, {}));
    await until(() => r.container.querySelector("[data-plugin=mcp-notes] [data-group=can-change]") !== null);
    const notes = r.container.querySelector("[data-plugin=mcp-notes]")!;
    expect([...notes.querySelectorAll("[data-group] h3")].map((x) => x.textContent)).toEqual(["Read only11", "Can change things14"]);
    expect(notes.querySelector("[data-unmarked]")).toBeNull();
    expect(r.container.querySelector("[data-plugin='moss/slack'] [data-unconnected]")?.textContent).toBe("Its tools show here once it's connected.");
    await act(async () => { fireEvent.click(notes.querySelector("[data-group=can-change] [data-value=deny]")!); });
    await until(() => callsOf(e, "tool.setPermission").length === 1);
    const sent = callsOf(e, "tool.setPermission")[0] as { server: string; tools: string[]; permission: string };
    expect([sent.server, sent.tools.length, sent.permission]).toEqual(["notes", 14, "deny"]);
    await until(() => notes.querySelector("[data-tool=create_page] [data-setting=permission] [aria-checked=true]")?.getAttribute("data-value") === "deny");
    expect(notes.querySelector("[data-tool=search] [data-setting=permission] [aria-checked=true]")?.getAttribute("data-value")).toBe("allow");
  });

  test("a connector that marks none of its tools says so in one line, over one group", async () => {
    await setup({ connector: connectorAnswer({ unmarked: true }) });
    const r = render(h(PluginsPage, {}));
    await until(() => r.container.querySelector("[data-plugin=mcp-notes] [data-unmarked]") !== null);
    const notes = r.container.querySelector("[data-plugin=mcp-notes]")!;
    expect(notes.querySelector("[data-unmarked]")?.textContent).toBe("Notes doesn't say which of its tools only read, so all of them start at Ask.");
    expect([...notes.querySelectorAll("[data-group] h3")].map((x) => x.textContent)).toEqual(["Can change things25"]);
  });

  test("each tool's two settings: availability with its declared default, and permission, each calling its own method", async () => {
    const { e } = await setup();
    const r = render(h(PluginsPage, {}));
    await until(() => r.container.querySelector("[data-server=moss_browser][data-tool=Fill]") !== null);
    expect(r.container.querySelector("[data-what-moss-shows]")?.textContent).toBe(WHAT_MOSS_SHOWS);
    const fill = r.container.querySelector("[data-server=moss_browser][data-tool=Fill]")!;
    const fillAvail = fill.querySelector("[data-setting=availability]")!;
    // Off now, though the plugin declares on demand: the default is marked on its own choice.
    expect(fillAvail.querySelector("[aria-checked=true]")?.getAttribute("data-value")).toBe("off");
    expect([...fillAvail.querySelectorAll("[data-declared=true]")].map((b) => b.getAttribute("data-value"))).toEqual(["on-demand"]);
    expect(fillAvail.querySelector("[data-declared=true]")?.textContent).toContain("default");
    // A preloaded tool's default is "always on".
    expect(r.container.querySelector("[data-server=moss_browser][data-tool=Open] [data-setting=availability] [data-declared=true]")?.getAttribute("data-value")).toBe("always");
    // The two are worded apart: "Off" is only availability, "Always block" only permission.
    const words = (el: Element) => [...el.querySelectorAll("button")].map((b) => b.getAttribute("data-value"));
    expect(words(fillAvail)).toEqual(["off", "on-demand", "always"]);
    expect(words(fill.querySelector("[data-setting=permission]")!)).toEqual(["allow", "ask", "deny"]);
    expect(fillAvail.textContent).not.toContain("block");
    expect(fill.querySelector("[data-setting=permission]")?.textContent).not.toContain("Off");
    expect(fillAvail.getAttribute("aria-label")).toBe("Fill: bots get it");
    expect(fill.querySelector("[data-setting=permission]")?.getAttribute("aria-label")).toBe("Fill: when a bot uses it");
    // The same words as MOSS Code's Settings (Tools), word for word.
    const legend = r.container.querySelector(".ma2-legend")?.textContent ?? "";
    for (const words of [
      "Off hides a tool and refuses calls to it, On demand lets bots look it up when they need it, Always on gives it to them from the start.",
      "The plugin's own choice is marked default.",
      "Always allow runs a tool without asking, Ask follows your environment's level, Always block refuses every use, and the bot is told.",
      "This holds for every bot on this environment.",
      "A tool that only reads may run without a card at Ask.",
      "An always-allowed tool also runs in routines, and after its plugin is updated or edited.",
    ]) expect(legend).toContain(words);
    expect(legend).not.toContain("while the tool stays in sight");

    await act(async () => { fireEvent.click(fillAvail.querySelector("[data-value=always]")!); });
    await until(() => callsOf(e, "tool.setAvailability").length === 1);
    expect(callsOf(e, "tool.setAvailability")[0]).toEqual({ server: "moss_browser", tool: "Fill", availability: "always" });
    const typeRow = () => r.container.querySelector("[data-server=opensky][data-tool=Type]")!;
    expect(typeRow().querySelector("[data-setting=permission] [aria-checked=true]")?.getAttribute("data-value")).toBe("deny");
    await act(async () => { fireEvent.click(typeRow().querySelector("[data-setting=permission] [data-value=ask]")!); });
    await until(() => callsOf(e, "tool.setPermission").length === 1);
    expect(callsOf(e, "tool.setPermission")[0]).toEqual({ server: "opensky", tool: "Type", permission: "ask" });
    // The page shows what the engine says now.
    await until(() => typeRow().querySelector("[data-setting=permission] [aria-checked=true]")?.getAttribute("data-value") === "ask");
    // Setting the same value again sends nothing.
    await act(async () => { fireEvent.click(typeRow().querySelector("[data-setting=permission] [data-value=ask]")!); });
    await settle();
    expect(callsOf(e, "tool.setPermission").length).toBe(1);
    expect(callsOf(e, "tool.setAvailability").length).toBe(1);
    r.unmount();
  });

  test("the two pickers: From a folder… asks for a folder, From a file… for a file", async () => {
    const { e } = await setup();
    const r = render(h(PluginsPage, {}));
    await settle();
    const press = async (label: string) => { await act(async () => { fireEvent.click([...r.container.querySelectorAll("button")].find((b) => b.textContent === label)!); }); };
    await press("From a folder…");
    await until(() => callsOf(e, "plugin.install").length === 1);
    // (The buttons are held until the first one's answer is in.)
    await until(() => [...r.container.querySelectorAll("button")].find((b) => b.textContent === "From a file…")!.disabled === false);
    await press("From a file…");
    await until(() => callsOf(e, "plugin.install").length === 2);
    expect(callsOf(e, "plugin.install")).toEqual([{ source: { from: "folder", path: "/nowhere" } }, { source: { from: "wrap", kind: "agent-file", value: "/nowhere.md" } }]);
    r.unmount();
  });

  test("From a file…: a picked folder installs as a folder, a picked file as an agent file, a zip is refused with words", async () => {
    const { e, engine } = await setup();
    expect(await engine.addPlugin({ folder: "/work/my-plugin" })).toEqual({ ok: true });
    expect(await engine.addPlugin({ file: "/work/reviewer.md" })).toEqual({ ok: true });
    expect(callsOf(e, "plugin.install")).toEqual([
      { source: { from: "folder", path: "/work/my-plugin" } },
      { source: { from: "wrap", kind: "agent-file", value: "/work/reviewer.md" } },
    ]);
    for (const zip of ["/work/p.zip", "/work/P.ZIP"]) expect(await engine.addPlugin({ file: zip })).toEqual({ ok: false, why: "Unzip it first, then add the folder." });
    expect(callsOf(e, "plugin.install")).toHaveLength(2);
  });

  test("adding from a link only starts the install (the OK card is the engine's)", async () => {
    const { e } = await setup();
    const r = render(h(PluginsPage, {}));
    await settle();
    const input = r.container.querySelector("input[aria-label=\"A plugin's link\"]") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "npm:moss-weather" } });
    await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
    await until(() => callsOf(e, "plugin.install").length === 1);
    expect(callsOf(e, "plugin.install")[0]).toEqual({ source: { from: "npm", name: "moss-weather" } });
    await until(() => (r.container.textContent ?? "").includes("Look for its card"));
    const labels = [...r.container.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels).toContain("From a file…");
    expect(labels).toContain("From a folder…");
    r.unmount();
  });
});

describe("Settings", () => {
  test("a key saved for another provider is one more button on the key's row, and one press takes it over", async () => {
    const { e } = await setup({ savedKey: "fish-audio" });
    const r = render(h(SettingsPage, { bots: [], section: "keys" }));
    await until(() => r.container.querySelector("[data-keys-add-open]") !== null);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-keys-add-open]")!); });
    const row = r.container.querySelector("[data-key-row=\"fish-audio#0\"]")!;
    expect(row.getAttribute("aria-label")).toBe("Fish Audio");
    expect(r.container.querySelector("[data-key-row=\"fish-audio#1\"]")).toBeNull();
    const use = row.querySelector("[data-key-use=saved]")!;
    expect(use.textContent).toBe("Use the key saved for Google Vertex AI");
    await act(async () => { fireEvent.click(use); });
    await until(() => r.container.querySelector("[data-key-row=\"fish-audio#0\"][data-connected]") !== null);
    expect(callsOf(e, "plugin.auth.signIn")).toEqual([{ id: "fish-audio", index: 1 }]);
    expect(r.container.querySelector("[data-key-use=saved]")).toBeNull();
    r.unmount();
  });

  test("a key typed into MOSS's field reaches the engine once and is never drawn back", async () => {
    const { e } = await setup();
    const KEY = "PROBE_SECRET_dummy123";
    const r = render(h(SettingsPage, { bots: [], section: "keys" }));
    // Keys and sign-ins: the connected one listed; Fish Audio (no key yet) behind Add a provider, its field opened by its own press.
    await until(() => r.container.querySelector("[data-keys-add-open]") !== null);
    expect(r.container.querySelector("[data-key-row=\"fish-audio#0\"]")).toBeNull();
    await act(async () => { fireEvent.click(r.container.querySelector("[data-keys-add-open]")!); });
    await act(async () => { fireEvent.click(r.container.querySelector("[data-key-row=\"fish-audio#0\"] [data-key-edit]")!); });
    const field = r.container.querySelector("[data-key-row=\"fish-audio#0\"] [data-key-field]") as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field.getAttribute("autocomplete")).toBe("off");
    fireEvent.change(field, { target: { value: KEY } });
    await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
    await until(() => callsOf(e, "plugin.auth.signIn").length === 1);
    await settle(100);
    expect(callsOf(e, "plugin.auth.signIn")).toEqual([{ id: "fish-audio", index: 0, key: KEY }]);
    const visible = (): boolean => r.container.innerHTML.includes(KEY) || [...r.container.querySelectorAll("input, textarea")].some((i) => (i as HTMLInputElement).value.includes(KEY));
    expect(visible()).toBe(false);
    // Nor when the person opens the field again to replace it.
    const replace = [...r.container.querySelectorAll("[data-key-row=\"fish-audio#0\"] button")].find((b) => b.textContent === "Replace key");
    if (replace !== undefined) { await act(async () => { fireEvent.click(replace); }); }
    expect(visible()).toBe(false);
    // The signed-in model provider offers sign-out, which the engine asks about on a card.
    const out = [...r.container.querySelectorAll("[data-key-row=\"moss/model-anthropic#0\"] button")].find((b) => b.textContent === "Remove key")!;
    await act(async () => { fireEvent.click(out); });
    await until(() => callsOf(e, "plugin.auth.signOut").length === 1);
    expect(callsOf(e, "plugin.auth.signOut")[0]).toEqual({ id: "moss/model-anthropic", index: 0, card: true });
    r.unmount();
  });

  test("a key row offers Remove key and never Sign out; a sign-in row offers Sign out and never Remove key; each says its own words after", async () => {
    const { bridge } = await setup();
    const rows = [
      { pluginId: "p/key", name: "Key", index: 0, method: "api-key" as const, state: "signed-in" },
      { pluginId: "p/oauth", name: "Oauth", index: 0, method: "oauth-pkce" as const, state: "signed-in", account: "sam" },
      { pluginId: "p/custom", name: "Custom", index: 0, method: "custom" as const, state: "signed-in" },
    ];
    const out: string[] = [];
    (window as unknown as { moss: MossBridge }).moss = { ...bridge, settings: async () => ({ ...(await bridge.settings()), signIns: rows }), signOut: async (p: string) => { out.push(p); return true; } };
    const r = render(h(SettingsPage, { bots: [], section: "keys" }));
    await until(() => r.container.querySelector("[data-key-row=\"p/key#0\"]") !== null);
    const words = (id: string) => [...r.container.querySelectorAll(`[data-key-row="${id}#0"] button`)].map((b) => b.textContent);
    expect(words("p/key")).toContain("Remove key");
    expect(words("p/key")).not.toContain("Sign out");
    for (const id of ["p/oauth", "p/custom"]) {
      expect(words(id)).toContain("Sign out");
      expect(words(id)).not.toContain("Remove key");
    }
    const press = async (id: string, label: string) => { await act(async () => { fireEvent.click([...r.container.querySelectorAll(`[data-key-row="${id}#0"] button`)].find((b) => b.textContent === label)!); }); await settle(); };
    await press("p/key", "Remove key");
    expect(r.container.querySelector("[data-key-row=\"p/key#0\"] [role=status]")?.textContent).toBe("Look for the card to confirm removing the key.");
    await press("p/oauth", "Sign out");
    expect(r.container.querySelector("[data-key-row=\"p/oauth#0\"] [role=status]")?.textContent).toBe("Look for the card to confirm signing out.");
    expect(out).toEqual(["p/key", "p/oauth"]);
    r.unmount();
  });

  test("the account, each environment's approval level as a choice, and the devices, each on its own tab", async () => {
    const { e } = await setup();
    const r = render(h(SettingsPage, { bots: [] }));
    await until(() => r.container.querySelector("[data-account-sign-out]") !== null);
    expect(r.container.textContent).toContain("Signed in · Sam");
    expect([...r.container.querySelectorAll(".cl-settings__group")].map(el => el.textContent))
      .toEqual(["Account", "App", "Data & privacy", "Integrations"]);
    const tabs = [...r.container.querySelectorAll(".cl-settings__section")].map((b) => b.textContent);
    // (Library, with the space the kept files take: the controller's ruling of 2026-12-25.)
    expect(tabs).toEqual(["Account", "Keys and sign-ins", "Models", "Appearance", "Notifications", "Voice", "Private files", "Telemetry", "Approval level", "Library", "Archived bots", "Devices", "Plugins", "Tools", "OpenSky"]);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-section=devices]")!); });
    await until(() => r.container.querySelector("[data-item=devphone000000000001]")?.textContent?.includes("Phone") === true);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-section=levels]")!); });
    await until(() => r.container.querySelector("[role=radiogroup][aria-label=\"Laptop's level\"]") !== null);
    const laptop = r.container.querySelector("[role=radiogroup][aria-label=\"Laptop's level\"]")!;
    expect(laptop.querySelector("[aria-checked=true]")?.textContent).toBe("Ask if risky");
    expect([...laptop.querySelectorAll("[role=radio]")].map((r) => r.textContent)).toEqual(["Ask if risky", "Fully automatic"]);
    expect(r.container.textContent).toContain("The previous level");
    expect(callsOf(e, "computer.setLevel")).toHaveLength(0);
    // A pick is a press: it asks the engine at once, and the engine's card decides.
    await act(async () => { fireEvent.click([...laptop.querySelectorAll("button")].find((b) => b.textContent === "Fully automatic")!); });
    await until(() => callsOf(e, "computer.setLevel").length === 1);
    expect(callsOf(e, "computer.setLevel")[0]).toEqual({ name: "Laptop", level: "automatic" });
    r.unmount();
  });

  test("idle Settings asks once across redraws and link samples, then reads a changed mode", async () => {
    const { e, engine, used } = await setup();
    const draw = () => h(SettingsPage, { bots: [], section: "devices", devicesRev: engine.view().devicesRev ?? 0 });
    const r = render(draw());
    // Read whole: a sample of a device the window has not heard of yet is a change (a new device), not a link sample.
    await until(() => callsOf(e, "settings.list").length === 1 && r.container.querySelector("[data-item=devphone000000000001]") !== null);
    for (let rttMs = 1; rttMs <= 5; rttMs++) {
      engine.notification("core.event", { type: "device_changed", device: {
        id: "devphone000000000001", name: "Phone", kind: "phone", apps: ["moss", "code"], lastSeenAt: 1_780_000_000_000, link: { rttMs },
      } });
      await act(async () => { r.rerender(draw()); });
    }
    expect(used.filter((call) => call === "settings")).toHaveLength(1);
    engine.notification("core.event", { type: "settings_changed", ids: ["computers.mode"] });
    await act(async () => { r.rerender(draw()); });
    await until(() => callsOf(e, "settings.list").length === 2);
    r.unmount();
  });

  test("a bot's model tab reads and writes its Tool type through the settings list", async () => {
    const { e, engine } = await setup();
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    const r = render(h(BotPanel, { bot, onClose: () => {} }));
    await botTab(r, "model");
    const group = () => r.container.querySelector('[role=radiogroup][aria-label="Tool type"]');
    expect(group()?.querySelector("[aria-checked=true]")?.textContent).toBe("Normal tools");
    await act(async () => { fireEvent.click([...group()!.querySelectorAll("button")].find((b) => b.textContent === "Script tool")!); });
    await until(() => group()?.querySelector("[aria-checked=true]")?.textContent === "Script tool");
    expect(callsOf(e, "settings.set")).toEqual([{ computer: "Studio", id: "bot:juniper.toolType", value: "script" }]);
    r.unmount();
  });

  test("Voice: a press on a provider that waits for its key takes the key right there, once, and the provider is picked", async () => {
    const { e } = await setup();
    const bridge = (window as unknown as { moss: MossBridge }).moss;
    const row = { pluginId: "moss/model-xai", name: "xAI models", index: 0, method: "api-key" as const, state: "signed-out" };
    (window as unknown as { moss: MossBridge }).moss = { ...bridge, settings: async () => ({ ...(await bridge.settings()), signIns: [row] }) as never };
    const r = render(h(SettingsPage, { bots: [], section: "voice" }));
    const xai = () => [...r.container.querySelectorAll<HTMLButtonElement>(".cl-voice-choice__pick")].find((b) => b.textContent!.startsWith("xAI"));
    const field = () => r.container.querySelector<HTMLInputElement>("[data-key-field]");
    await until(() => xai() !== undefined);
    expect(field()).toBeNull();
    await click(xai()!);
    fireEvent.keyDown(field()!, { key: "Escape" });
    await until(() => field() === null);
    expect(callsOf(e, "plugin.auth.signIn")).toEqual([]);
    await click(xai()!);
    fireEvent.change(field()!, { target: { value: "dummy-key-123" } });
    fireEvent.keyDown(field()!, { key: "Enter" });
    await until(() => xai()?.getAttribute("aria-checked") === "true");
    expect(field()).toBeNull();
    expect(callsOf(e, "plugin.auth.signIn")).toEqual([{ id: "moss/model-xai", index: 0, key: "dummy-key-123" }]);
    expect(callsOf(e, "settings.set")).toEqual([{ computer: "Studio", id: "plugin:moss/voice.listener", value: "moss/model-xai#xai" }]);
    expect(r.container.innerHTML).not.toContain("dummy-key-123");
    // The language he speaks, on the same page.
    const language = () => r.container.querySelector("[data-item='plugin:moss/voice.language']");
    await until(() => language()?.textContent?.includes("This environment's") === true);
    await click(language()!.querySelector("[data-pick-open]")!);
    await click(r.container.querySelector("[data-pick='plugin:moss/voice.language'] [data-value=de]")!);
    await until(() => callsOf(e, "settings.set").length === 2);
    expect(callsOf(e, "settings.set")[1]).toEqual({ computer: "Studio", id: "plugin:moss/voice.language", value: "de" });
    r.unmount();
  });

  test("Keys: one press on Sign in with Google turns MOSS Cloud on and opens the account's sign-in; a refusal is said under its name", async () => {
    const { e, opened } = await setup();
    e.setCardSet("cloud-out");
    const r = render(h(SettingsPage, { bots: [], section: "keys" }));
    await until(() => r.container.querySelector("[data-keys-add-open]") !== null);
    await click(r.container.querySelector("[data-keys-add-open]")!);
    const row = () => r.container.querySelector("[data-key-row^='moss/model-moss-cloud']")!;
    await until(() => row()?.querySelector("[data-key-use=google]:not([disabled])") != null);
    await click(row().querySelector("[data-key-use=google]")!);
    await until(() => opened.length === 1);
    expect(callsOf(e, "plugin.auth.signIn")).toEqual([{ id: "moss/model-moss-cloud", index: 0 }]);
    expect(callsOf(e, "account.signIn")).toEqual([{ provider: "google" }]);
    expect(opened).toEqual(["https://accounts.example.test/start"]);
    e.setSignIn({ refuse: "MOSS Cloud isn't open to this account yet." });
    await until(() => row().querySelector("[data-key-use=discord]:not([disabled])") !== null);
    await click(row().querySelector("[data-key-use=discord]")!);
    await until(() => row().textContent!.includes("MOSS Cloud isn't open to this account yet."));
    expect(opened).toHaveLength(1);
    r.unmount();
  });

  test("Devices holds how agents reach other environments, from the one settings list, and a pick is kept there", async () => {
    const { e } = await setup();
    const r = render(h(SettingsPage, { bots: [], section: "devices" }));
    await until(() => r.container.querySelector('[role=radiogroup][aria-label="How agents reach your other environments"]') !== null);
    const group = r.container.querySelector('[role=radiogroup][aria-label="How agents reach your other environments"]')!;
    expect([...group.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Attached", "By folder (Beta 1)"]);
    expect(group.querySelector("[aria-checked=true]")?.textContent).toBe("Attached");
    await act(async () => { fireEvent.click([...group.querySelectorAll("button")].find((b) => b.textContent === "By folder (Beta 1)")!); });
    await until(() => callsOf(e, "settings.set").length === 1);
    expect(callsOf(e, "settings.set")[0]).toEqual({ computer: "Studio", id: "computers.mode", value: "by-folder" });
    r.unmount();
  });

  test("what MOSS changes by itself is changed by hand too: each kind of row goes to the engine as its own call, and nothing goes that isn't one of Settings' calls", async () => {
    const { e, engine } = await setup();
    const page = (section: string) => h(SettingsPage, { bots: engine.view().bots, section });
    const r = render(page("models"));
    const find = <T extends Element = HTMLButtonElement>(selector: string) => r.container.querySelector<T>(selector);
    await until(() => find("[data-item='model.default'] [data-pick-open]")?.disabled === false);
    expect(find("[data-item='model.default']")!.textContent).toContain("Claude Sonnet · Anthropic");
    await click(find("[data-item='model.default'] [data-pick-open]"));
    // Only what can run is offered: no model of a provider with no key.
    expect([...r.container.querySelectorAll("[data-pick] [role=radio]")].map((b) => b.textContent)).toEqual(["Claude Sonnet · Anthropic", "Claude Haiku · Anthropic"]);
    await click(find("[data-pick] [data-value='anthropic/claude-haiku']"));
    await until(() => find("[data-item='model.default']")!.textContent!.includes("Claude Haiku"));

    r.rerender(page("voice"));
    await until(() => find("[aria-label='Speak replies']") !== null);
    await click(find("[aria-label='Speak replies']"));
    await until(() => find("[aria-label='Speak replies']")!.getAttribute("aria-checked") === "false");
    // Who writes down what the person says to his bots and coding sessions: MOSS Voice's own list; one that can't now is no choice yet, and a press on it says why.
    const listens = () => [...r.container.querySelectorAll<HTMLButtonElement>("[role=radiogroup][aria-label='Writes down what you say'] .cl-voice-choice__pick")];
    await until(() => listens().length === 6);
    expect(listens().map((b) => [b.textContent, b.getAttribute("aria-checked")])).toEqual([
      ["This Mac", "false"], ["OpenAI", null], ["OpenRouter", "false"], ["Google", "false"], ["xAIadd your key", null], ["Fish Audio", "true"],
    ]);
    expect(r.container.textContent).toContain("For your bots and your coding sessions. What you say goes to the one you pick.");
    await click(listens()[1]!);
    expect(find("[role=note]")!.textContent).toBe("OpenAI is set to an address of your own, which MOSS doesn't use for speech.");
    await click(listens()[1]!);
    expect(find("[role=note]")).toBeNull();
    await click(listens()[3]!);
    await until(() => listens()[3]?.getAttribute("aria-checked") === "true");
    expect(callsOf(e, "settings.set")).toEqual([
      { computer: "Studio", id: "model.default", value: "anthropic/claude-haiku" },
      { computer: "Studio", id: "plugin:moss/voice.speakReplies", value: false },
      { computer: "Studio", id: "plugin:moss/voice.listener", value: "moss/model-google#google" },
    ]);

    r.rerender(page("tools"));
    await until(() => find("section[data-item=opensky]") !== null);
    await click(find("section[data-item=opensky] [aria-expanded=false]"));
    await click(find("[aria-label='What Type may do'] [data-value=allow]"));
    await until(() => find("[aria-label='What Type may do'] [data-value=allow]")!.getAttribute("aria-checked") === "true");
    expect(callsOf(e, "tool.setPermission")).toEqual([{ server: "opensky", tool: "Type", permission: "allow" }]);

    r.rerender(page("plugins"));
    await until(() => find("[data-plugin-settings=weather-notes]") !== null);
    await click(find("[role=switch][aria-label='Fish Audio']"));
    await until(() => find("[role=switch][aria-label='Fish Audio']")!.getAttribute("aria-checked") === "false");
    expect(callsOf(e, "plugin.setEnabled")).toEqual([{ id: "fish-audio", enabled: false }]);
    await click(find("[data-plugin-settings=weather-notes]"));
    await until(() => r.container.textContent!.includes("Remove plugin"));
    await click([...r.container.querySelectorAll("button")].find((b) => b.textContent === "Remove")!);
    // Always behind the engine's card.
    await until(() => callsOf(e, "plugin.remove").length === 1);
    expect(callsOf(e, "plugin.remove")).toEqual([{ id: "weather-notes", card: true }]);
    await until(() => r.container.textContent!.includes("Look for the card to confirm."));

    r.rerender(page("devices"));
    await until(() => find("[aria-label='Rename Phone']") !== null);
    await click(find("[aria-label='Rename Phone']"));
    await act(async () => { fireEvent.change(find<HTMLInputElement>("input[aria-label='Rename Phone']")!, { target: { value: "Pocket" } }); });
    await act(async () => { fireEvent.submit(find<HTMLInputElement>("input[aria-label='Rename Phone']")!.closest("form")!); });
    await until(() => callsOf(e, "device.rename").length === 1);
    expect(callsOf(e, "device.rename")).toEqual([{ id: "devphone000000000001", name: "Pocket" }]);
    expect(await engine.settingsCall("bot.delete", { id: "juniper" })).toEqual({ ok: false });
    expect(callsOf(e, "bot.delete")).toEqual([]);
    r.unmount();
  });

  test("a change made from the conversation or another device shows in an open Settings", async () => {
    const { e, engine } = await setup();
    const draw = () => h(SettingsPage, { bots: [], section: "notifications", settingsRev: engine.view().settingsRev ?? 0, devicesRev: engine.view().devicesRev ?? 0 });
    const r = render(draw());
    const sw = () => r.container.querySelector("[role=switch][aria-label='Messages from bots and agents on your phone']");
    await until(() => sw()?.getAttribute("aria-checked") === "true");
    // As MOSS's own tool changes it: the engine's call, with no press in this window.
    await engine.settingsCall("settings.set", { computer: "Studio", id: "push.message", value: false });
    await until(() => (engine.view().settingsRev ?? 0) > 0);
    await act(async () => { r.rerender(draw()); });
    await until(() => sw()?.getAttribute("aria-checked") === "false");
    expect(callsOf(e, "settings.set")).toHaveLength(1);
    r.unmount();
  });

  test("Appearance: the look is a choice of light, dark or the system's, read from the engine and kept there on a press, and the app icon is automatic or one face, kept by main on a press; no theme plugin or text size row", async () => {
    const { e } = await setup();
    const r = render(h(SettingsPage, { bots: [], section: "appearance" }));
    await until(() => r.container.querySelector('[role=radiogroup][aria-label="Light or dark"]') !== null);
    const theme = r.container.querySelector('[role=radiogroup][aria-label="Light or dark"]')!;
    await until(() => callsOf(e, "ui.settings").length >= 1);
    expect(theme.querySelector("[aria-checked=true]")?.textContent).toBe("System");
    // Two choices on this page: the look, and the app icon (automatic, or one face kept by main).
    expect(r.container.querySelectorAll("[role=radiogroup]")).toHaveLength(2);
    const icon = r.container.querySelector('[role=radiogroup][aria-label="App icon"]')!;
    expect(icon.querySelector("[aria-checked=true]")?.textContent).toBe("Changes on its own");
    await act(async () => { fireEvent.click([...theme.querySelectorAll("button")].find((b) => b.textContent === "Dark")!); });
    await until(() => callsOf(e, "ui.set").length === 1);
    expect(callsOf(e, "ui.set")[0]).toEqual({ patch: { appearance: "dark" } });
    expect(theme.querySelector("[aria-checked=true]")?.textContent).toBe("Dark");
    await act(async () => { fireEvent.click([...icon.querySelectorAll("button")].find((b) => b.textContent === "Wink")!); });
    await until(() => icon.querySelector("[aria-checked=true]")?.textContent === "Wink");
    r.unmount();
  });

  test("Account holds \"Use moss in the terminal\" once, through MOSS's own call: the engine's state, and a press sends the other one", async () => {
    const { e } = await setup();
    const r = render(h(SettingsPage, { bots: [], section: "account" }));
    await until(() => r.container.querySelector("[data-terminal-switch]") !== null);
    expect(r.container.querySelectorAll("[data-terminal]")).toHaveLength(1);
    // Which MOSS this is, as the engine says it.
    await until(() => r.container.querySelector("[data-version]") !== null);
    expect(r.container.querySelector("[data-version]")?.textContent).toBe("0.124.0");
    expect(r.container.querySelector("[data-version-built]")?.textContent).toContain("lane/x · abc1234");
    expect(callsOf(e, "cli.path.get").length).toBeGreaterThanOrEqual(1);
    expect(callsOf(e, "cli.path.set")).toHaveLength(0);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-terminal-switch]")!); });
    await until(() => callsOf(e, "cli.path.set").length === 1);
    expect(callsOf(e, "cli.path.set")[0]).toEqual({ on: true });
    await until(() => r.container.querySelector("[data-terminal-switch]")?.getAttribute("aria-checked") === "true");
    r.unmount();
  });

  test("Notifications waits for saved values and a late refresh keeps a newer press", async () => {
    const { bridge } = await setup();
    const saved = { needsYou: false, agentDone: false, sounds: true };
    const first = Promise.withResolvers<typeof saved>(), refresh = Promise.withResolvers<typeof saved>();
    let reads = 0;
    bridge.notifications = () => (++reads === 1 ? first : refresh).promise;
    const writes: unknown[] = [];
    bridge.setNotification = async (key, value) => { writes.push([key, value]); return { ok: true }; };
    const props = { bots: [], section: "notifications", settingsRev: 1 };
    const r = render(h(SettingsPage, props));
    const sw = () => r.container.querySelector('[role=switch][aria-label="When a bot needs you"]');
    expect(sw()).toBeNull();
    await act(async () => { first.resolve(saved); await first.promise; });
    await until(() => !!sw());
    expect(sw()!.getAttribute("aria-checked")).toBe("false");
    r.rerender(h(SettingsPage, { ...props, settingsRev: 2 }));
    await until(() => reads === 2);
    await click(sw()!);
    expect(writes).toEqual([["needsYou", true]]);
    await act(async () => { refresh.resolve(saved); await refresh.promise; });
    expect(sw()!.getAttribute("aria-checked")).toBe("true");
    r.unmount();
  });

  test("Notifications: the notifier's own three switches (moss/notifications), read from the engine; a flip keeps it in that field", async () => {
    const { e, engine } = await setup();
    const r = render(h(SettingsPage, { bots: [], section: "notifications" }));
    // The tab is listed from the first paint; its switches come once the engine has answered for the notifier.
    expect(r.container.querySelector("[data-section=notifications]")).not.toBeNull();
    const three = () => ["When a bot needs you", "When a background agent finishes", "Sounds"].filter((name) => r.container.querySelector(`[role=switch][aria-label="${name}"]`) !== null);
    await until(() => three().length === 3);
    expect(callsOf(e, "plugin.settings.get").some((p) => p.id === "moss/notifications")).toBe(true);
    const needsYou = r.container.querySelector('[role=switch][aria-label="When a bot needs you"]')!;
    expect(needsYou.getAttribute("aria-checked")).toBe("true");
    await act(async () => { fireEvent.click(needsYou); });
    await until(() => callsOf(e, "plugin.settings.set").length === 1);
    expect(callsOf(e, "plugin.settings.set")[0]).toEqual({ id: "moss/notifications", key: "needsYou", value: false });
    expect(needsYou.getAttribute("aria-checked")).toBe("false");
    // Read again, the engine says it is off: MOSS's main reads the same field before its "needs you" notification.
    expect(await engine.notifications()).toMatchObject({ needsYou: false });
    r.unmount();
  });

  test("signed out, the account card offers Sign in with Discord and with Google (no email), and a press starts the sign-in once", async () => {
    const { e, opened } = await setup();
    e.setAccount({ signedIn: false });
    const r = render(h(SettingsPage, { bots: [] }));
    await until(() => r.container.querySelector("[data-account-sign-in]") !== null);
    const card = r.container;
    expect([...card.querySelectorAll("[data-account-sign-in]")].map((b) => b.textContent)).toEqual(["Sign in with Discord", "Sign in with Google"]);
    expect(card.textContent?.toLowerCase()).not.toContain("email");
    expect(card.textContent).toContain("Not signed in");
    expect(card.querySelector("[data-account-waiting]")).toBeNull();
    await act(async () => { fireEvent.click(card.querySelector("[data-account-sign-in=discord]")!); });
    await until(() => card.querySelector("[data-account-waiting]") !== null);
    expect(callsOf(e, "account.signIn")).toEqual([{ provider: "discord" }]);
    expect(opened).toEqual(["https://accounts.example.test/start"]);
    expect(card.querySelector("[data-account-waiting]")?.textContent).toBe("Finish signing in in your browser.");
    r.unmount();
  });

  test("the engine's refusal is shown in its own words and the buttons still work; an address that isn't https is not opened", async () => {
    const { e, opened } = await setup();
    e.setAccount({ signedIn: false });
    e.setSignIn({ refuse: "accounts aren't set up on this environment" });
    const r = render(h(SettingsPage, { bots: [] }));
    await until(() => r.container.querySelector("[data-account-sign-in]") !== null);
    const card = r.container;
    await act(async () => { fireEvent.click(card.querySelector("[data-account-sign-in=google]")!); });
    await until(() => card.querySelector("[data-account-note]") !== null);
    expect(card.querySelector("[data-account-note]")?.textContent).toBe("accounts aren't set up on this environment");
    expect(card.querySelector("[data-account-waiting]")).toBeNull();
    expect(opened).toEqual([]);
    for (const b of card.querySelectorAll("[data-account-sign-in]")) expect((b as HTMLButtonElement).disabled).toBe(false);
    // A page that is not https is refused in a plain sentence and nothing is opened.
    e.setSignIn({ url: "http://accounts.example.test/start" });
    await act(async () => { fireEvent.click(card.querySelector("[data-account-sign-in=google]")!); });
    await until(() => (card.querySelector("[data-account-note]")?.textContent ?? "").includes("secure"));
    expect(card.querySelector("[data-account-note]")?.textContent).toContain("isn't a secure web address");
    expect(card.querySelector("[data-account-waiting]")).toBeNull();
    expect(opened).toEqual([]);
    // And an https one works at once, on the same buttons.
    e.setSignIn({ url: "https://accounts.example.test/next" });
    await act(async () => { fireEvent.click(card.querySelector("[data-account-sign-in=discord]")!); });
    await until(() => card.querySelector("[data-account-waiting]") !== null);
    expect(card.querySelector("[data-account-note]")).toBeNull();
    expect(opened).toEqual(["https://accounts.example.test/next"]);
    r.unmount();
  });

  test("a second press starts again, and the line goes after the engine's time limit", async () => {
    const { e, opened } = await setup();
    e.setAccount({ signedIn: false });
    const r = render(h(SettingsPage, { bots: [], accountWaitMs: 400 }));
    await until(() => r.container.querySelector("[data-account-sign-in]") !== null);
    const card = r.container;
    await act(async () => { fireEvent.click(card.querySelector("[data-account-sign-in=discord]")!); });
    await until(() => card.querySelector("[data-account-waiting]") !== null);
    await act(async () => { fireEvent.click(card.querySelector("[data-account-sign-in=google]")!); });
    await until(() => callsOf(e, "account.signIn").length === 2);
    await until(() => card.querySelector("[data-account-waiting]") !== null);
    expect(callsOf(e, "account.signIn")).toEqual([{ provider: "discord" }, { provider: "google" }]);
    expect(opened.length).toBe(2);
    // Nobody finishes it: the line goes by itself, and the buttons are still there.
    await until(() => card.querySelector("[data-account-waiting]") === null, 3_000);
    expect(card.querySelectorAll("[data-account-sign-in]").length).toBe(2);
    r.unmount();
  });

  test("the engine's account_changed turns the card to signed in, and the line goes with it", async () => {
    const { e, engine } = await setup();
    e.setAccount({ signedIn: false });
    const draw = () => h(SettingsPage, { bots: [], devicesRev: engine.view().devicesRev ?? 0 });
    const r = render(draw());
    await until(() => r.container.querySelector("[data-account-sign-in]") !== null);
    const card = r.container;
    await act(async () => { fireEvent.click(card.querySelector("[data-account-sign-in=discord]")!); });
    await until(() => card.querySelector("[data-account-waiting]") !== null);
    // The browser came back to the engine: it signed in and said so.
    e.setAccount({ signedIn: true, provider: "discord", user: { id: "u_2", name: "Ren" } }, true);
    await until(() => (engine.view().devicesRev ?? 0) > 0);
    await act(async () => { r.rerender(draw()); });
    await until(() => card.textContent?.includes("Ren") === true);
    expect(card.querySelector("[data-account-waiting]")).toBeNull();
    expect(card.querySelector("[data-account-sign-in]")).toBeNull();
    expect(card.textContent).toContain("Signed in");
    r.unmount();
  });

  test("a key written on another environment: the engine's plugin_auth_changed makes the open Settings row say Added on <Environment>, with no reopen (key sync)", async () => {
    const { e, engine } = await setup();
    const draw = () => h(SettingsPage, { bots: [], section: "keys", devicesRev: engine.view().devicesRev ?? 0 });
    const r = render(draw());
    const row = () => r.container.querySelector('[data-key-row="moss/model-anthropic#0"]');
    await until(() => row() !== null);
    expect(row()!.querySelector("[data-key-from]")).toBeNull();
    // The keys stream took a key from the Studio and the engine, after its quiet moment, announced the sign-in (one event, however many records came).
    const before = engine.view().devicesRev ?? 0;
    e.setAuthOrigin({ from: { computer: "Studio", at: Date.now() - 5 * 60_000 }, renewsOn: { computer: "Studio", self: false, waiting: "off", id: "named:anthropic-oauth:default" } }, true);
    await until(() => (engine.view().devicesRev ?? 0) > before);
    await act(async () => { r.rerender(draw()); });
    await until(() => row()?.querySelector("[data-key-from]") !== null && row()?.querySelector("[data-key-from]") !== undefined);
    expect(row()!.querySelector("[data-key-from]")!.textContent).toBe("Added on Studio · 5 minutes ago");
    expect(row()!.querySelector("[data-key-renews]")!.textContent).toContain("Renews on Studio, which is off");
    // "Renew here instead" asks the engine for that sign-in by its record id.
    await act(async () => { row()!.querySelector<HTMLButtonElement>("[data-key-renew-here]")!.click(); });
    await until(() => callsOf(e, "signins.renewHere").length === 1);
    expect(callsOf(e, "signins.renewHere")[0]).toEqual({ id: "named:anthropic-oauth:default" });
    // A burst of announcements is one re-read.
    const rev = engine.view().devicesRev ?? 0;
    for (let i = 0; i < 20; i++) e.setAuthOrigin({ from: { computer: "Studio", at: Date.now() } }, true);
    await until(() => (engine.view().devicesRev ?? 0) > rev);
    await new Promise((res) => setTimeout(res, 400));
    expect((engine.view().devicesRev ?? 0) - rev).toBe(1);
    r.unmount();
  });

  test("signed in, Sign out calls account.signOut and the card is the signed-out view", async () => {
    const { e } = await setup();
    const r = render(h(SettingsPage, { bots: [] }));
    await until(() => r.container.querySelector("[data-account-sign-out]") !== null);
    const card = r.container;
    expect(card.textContent).toContain("Sam");
    expect(card.querySelector("[data-delete-account]")).not.toBeNull();
    await act(async () => { fireEvent.click(card.querySelector("[data-account-sign-out]")!); });
    await until(() => callsOf(e, "account.signOut").length === 1);
    await until(() => card.querySelector("[data-account-sign-in=discord]") !== null);
    expect(card.querySelector("[data-account-sign-out]")).toBeNull();
    expect(card.querySelector("[data-delete-account]")).toBeNull();
    expect(card.textContent).toContain("Not signed in");
    r.unmount();
  });

  test("pairing from a bot stays in its transcript through cancellation, expiry and the host check", async () => {
    const { App } = await import("../src/window/App");
    const { e, engine, bridge } = await setup();
    bridge.pendingShow = async () => ({ bot: "fern" });
    const r = render(h(App));
    const find = (selector: string) => r.container.querySelector(selector);
    try {
      await until(() => !!find(".messages [data-bubble=bot]"));
      const header = find(".conversation__head");
      await act(async () => { await engine.pairBegin("fern"); });
      await until(() => !!find(".messages [data-chat-pair] [data-pair-qr]"));
      expect(find(".banner [data-pairing]")).toBeNull();
      expect(find(".conversation__head") === header).toBe(true);
      expect(find("[data-chat-pair]")?.previousElementSibling?.lastElementChild?.classList.contains("bubble-row--bot")).toBe(true);
      expect(find("[data-chat-pair] [data-pair-text]")?.textContent).toBe(engine.view().pairing!.qr!);
      expect(find("[data-chat-pair] [data-pair-copy]")?.textContent).toBe("Copy pairing text");
      await act(async () => { fireEvent.click(find("[data-pair-cancel]")!); });
      await until(() => !!find("[data-pair-ended]"));
      expect(find("[data-pair-ended]")?.textContent).toBe("Pairing cancelled.");
      expect(find("[data-pair-qr]")).toBeNull();
      await until(() => callsOf(e, "device.pair.cancel").length === 1);
      await act(async () => { await engine.pairBegin("fern"); });
      await until(() => !!find("[data-pair-qr]"));
      e.devicesEvent({ type: "pairing_changed", pairingId: "pair_host", step: "expired" });
      await until(() => !!find("[data-pair-ended]"));
      expect(find("[data-pair-ended]")?.textContent).toBe("Pairing expired.");
      await act(async () => { await engine.pairBegin("fern"); });
      await until(() => !!find("[data-pair-qr]"));
      e.devicesEvent({ type: "pairing_changed", pairingId: "pair_host", step: "words", peerName: "Pixel" });
      await until(() => !!find(".messages [data-pair-checking]"));
      expect(find("[data-pair-qr]")).toBeNull();
      expect(callsOf(e, "device.pair.confirm").length).toBe(0);
      e.devicesEvent({ type: "pairing_changed", pairingId: "pair_host", step: "done" });
      await until(() => !!find("[data-pair-ended]"));
      expect(find("[data-pair-ended]")?.textContent).toBe("Paired with Pixel");
      expect(find(".conversation__head") === header).toBe(true);
    } finally { r.unmount(); }
  });

  test("one chat pairing slot replaces the QR with its sealed card and then the outcome", async () => {
    const { App } = await import("../src/window/App");
    const { e, engine, bridge } = await setup();
    bridge.pendingShow = async () => ({ bot: "fern" });
    e.router.report({ connId: 1, program: "moss" }, { windows: [{ window: "main", visible: true, focused: true, showing: { kind: "bot", id: "fern" } }] });
    const r = render(h(App));
    const find = (selector: string) => r.container.querySelector(selector);
    try {
      await until(() => !!find("[data-bot-row=fern][aria-current=true]"));
      await act(async () => { await engine.pairBegin("fern"); });
      await until(() => !!find("[data-chat-pair] [data-pair-qr]"));
      const slot = find("[data-chat-pair]");
      e.previewPair("words");
      await until(() => !!find("[data-chat-pair] [data-device-confirmation]"));
      expect(find("[data-chat-pair]") === slot).toBe(true);
      expect(r.container.querySelectorAll("[data-device-confirmation]").length).toBe(1);
      expect(find("[data-pairing]")).toBeNull();
      expect(find("[data-pair-qr]")).toBeNull();
      expect(find("[data-pair-cancel]")).toBeNull();
      expect(callsOf(e, "card.answer").length).toBe(0);
      e.previewPair("done");
      await until(() => !!find("[data-pair-ended]"));
      expect(find("[data-chat-pair]") === slot).toBe(true);
      expect(find("[data-device-confirmation]")).toBeNull();
      expect(find("[data-pair-ended]")?.textContent).toBe("Paired with Pixel");
    } finally { r.unmount(); }
  });

  test("pairing a device in Settings: a code shown here with its picture and expiry, the engine's step (never its four words), the end; removing a device is the engine's card too", async () => {
    const { e, engine } = await setup();
    // The page as App draws it: the view's pairing and devices revision follow the engine's steps.
    const draw = () => h(SettingsPage, { bots: [], section: "devices", pairing: engine.view().pairing, devicesRev: engine.view().devicesRev ?? 0 });
    const r = render(draw());
    const redraw = async (): Promise<void> => { await act(async () => { r.rerender(draw()); }); };
    const device = (name: string) => [...r.container.querySelectorAll<HTMLElement>(".cl-settings__row[data-item]")].find((el) => el.querySelector(".cl-settings__label")?.textContent === name)!;
    await until(() => device("Phone") !== undefined);
    // This computer, the main one, hands that role on and has no Remove button; the phone does. A row says what the device is and when it was seen.
    const buttons = (name: string) => [...device(name).querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons("Phone")).toEqual(["Rename", "Remove"]);
    expect(buttons("Studio")).toEqual(["Rename", "Transfer main"]);
    expect(device("Phone").querySelector(".cl-settings__detail")?.textContent).toMatch(/^Phone · MOSS · MOSS Code · Last seen /);
    expect(device("Studio").querySelector(".cl-settings__detail")?.textContent).toBe("Environment · This device · Main · Online now");
    expect(callsOf(e, "device.pair.begin").length).toBe(0);
    // "Pair a device" says what it does behind its question mark, never in a line under its title.
    expect(r.container.querySelector("[data-pairing]")?.textContent).not.toContain("No account needed");
    expect(r.container.querySelector("[data-pairing] h3 [data-help-mark]")).not.toBeNull();
    await act(async () => { fireEvent.click(r.container.querySelector("[data-pair-begin]")!); });
    await until(() => engine.view().pairing?.code !== undefined);
    expect(callsOf(e, "device.pair.begin").length).toBe(1);
    await redraw();
    expect(r.container.querySelector("[data-pair-shown]")?.textContent).toBe("KQ7-M2P");
    expect(r.container.querySelector("[data-pair-qr]")).not.toBeNull();
    // No outline on it: the window's own style strokes every svg (its icons), and a stroke fills the gaps a camera reads.
    for (const el of r.container.querySelectorAll("[data-pair-qr] > *")) expect(el.getAttribute("stroke")).toBe("none");
    // The picture holds a link a phone's own Camera opens, the engine's code as its fragment, in the app the person picks.
    const shownCode = engine.view().pairing!.qr!;
    expect(r.container.querySelector("[data-pair-qr]")?.getAttribute("data-qr-text")).toBe(`https://moss.waifucave.com/pair/moss#${shownCode}`);
    expect(r.container.querySelector("[data-pair-text]")?.textContent).toBe(shownCode);
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writes: string[] = [];
    const presses = new PressRecord();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => {
      if (!copyAllowed({ permission: CLIPBOARD_WRITE, isMainFrame: true, requestingUrl: "moss-app://app/index.html", pressed: presses.pressedWithin(1, COPY_PRESS_MS) }, "moss-app")) throw new Error("no press");
      writes.push(value);
    } } });
    try {
      const click = () => act(async () => { fireEvent.click(r.container.querySelector("[data-pair-copy]")!); });
      await click();
      expect(writes).toEqual([]);
      presses.mouseDown(1);
      await click();
      expect(writes).toEqual([shownCode]);
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
    await act(async () => { fireEvent.click(r.container.querySelector("[data-pair-app-choice=code]")!); });
    expect(r.container.querySelector("[data-pair-qr]")?.getAttribute("data-qr-text")).toBe(`https://moss.waifucave.com/pair/code#${shownCode}`);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-pair-app-choice=moss]")!); });
    expect(r.container.querySelector("[data-pair-qr]")?.getAttribute("data-qr-text")).toBe(`https://moss.waifucave.com/pair/moss#${shownCode}`);
    expect(r.container.querySelector("[data-pair-expiry]")?.textContent).toMatch(/^Works until \d/);
    // A device turned away at this code's door: the engine says so in its own words, and the code is still shown; another pairing's note is not ours.
    e.devicesEvent({ type: "pairing_changed", pairingId: "someone_else", step: "waiting", reason: "A device tried to join and was turned away: elsewhere." });
    e.devicesEvent({ type: "pairing_changed", pairingId: "pair_host", step: "waiting", reason: "A device tried to join and was turned away: its name isn't one MOSS takes. This code still works." });
    await until(() => engine.view().pairing?.note !== undefined);
    await redraw();
    expect(r.container.querySelector("[data-pair-note]")?.textContent).toBe("A device tried to join and was turned away: its name isn't one MOSS takes. This code still works.");
    expect(r.container.querySelector("[data-pair-shown]")?.textContent).toBe("KQ7-M2P");
    // Another pairing's step is not ours; ours brings the other device's name and a card that has the words.
    e.devicesEvent({ type: "pairing_changed", pairingId: "someone_else", step: "words", peerName: "Stranger" });
    await settle();
    await redraw();
    expect(r.container.querySelector("[data-pair-checking]")).toBeNull();
    // Even if the words came (the engine sends them to a terminal only), the window keeps none and draws none.
    e.devicesEvent({ type: "pairing_changed", pairingId: "pair_host", step: "words", peerName: "Pixel", words: ["amber", "river", "lantern", "moss"] });
    await until(() => engine.view().pairing?.checking === true);
    await redraw();
    expect(r.container.querySelector("[data-pair-checking]")?.textContent).toContain("Compare the four words on the card with Pixel.");
    expect(r.container.textContent).not.toMatch(/amber|lantern/);
    expect(JSON.stringify(engine.view())).not.toMatch(/amber|lantern/);
    expect(r.container.querySelector("[data-pair-confirm]")).toBeNull();
    // Nothing in this window confirms: the card is the engine's, pressed by the person.
    expect(callsOf(e, "device.pair.confirm").length).toBe(0);
    // Done: the engine says so, the page says so, and the devices are read again.
    const listed = e.calls().filter((c) => c.method === "device.list").length;
    e.devicesEvent({ type: "pairing_changed", pairingId: "pair_host", step: "done" });
    await until(() => engine.view().pairing?.ended !== undefined);
    await redraw();
    expect(r.container.querySelector("[data-pairing]")?.textContent).toContain("The device was added.");
    await until(() => e.calls().filter((c) => c.method === "device.list").length > listed);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-pair-cancel]")!); });
    await redraw();
    expect(engine.view().pairing).toBeUndefined();
    expect(callsOf(e, "device.pair.cancel").length).toBe(0);
    // Joining with the other device's code: the waiting line has the words; a refused pairing says why.
    await act(async () => { fireEvent.change(r.container.querySelector("[data-pair-code]")!, { target: { value: " KQ7-M2P " } }); });
    await act(async () => { fireEvent.click(r.container.querySelector("[data-pair-join]")!); });
    await until(() => engine.view().pairing?.checking === true);
    expect(callsOf(e, "device.pair.join").length).toBe(1);
    expect(callsOf(e, "device.pair.join")[0]).toEqual({ code: "KQ7-M2P" });
    await redraw();
    expect(r.container.querySelector("[data-pair-checking]")?.textContent).toContain("Waiting for approval on Studio.");
    expect(r.container.textContent).toContain("amber river lantern moss");
    expect(callsOf(e, "device.pair.confirm").length).toBe(0);
    e.devicesEvent({ type: "pairing_changed", pairingId: "pair_join", step: "failed", reason: "the words didn't match" });
    await until(() => engine.view().pairing?.ended !== undefined);
    await redraw();
    expect(r.container.querySelector("[data-pairing]")?.textContent).toContain("The pairing didn't finish: the words didn't match");
    // An environment that was removed is told what happens next, whether the engine ends the pairing or refuses it.
    expect(await engine.pairJoin("KQ7-M2P")).toEqual({ ok: true });
    e.devicesEvent({ type: "pairing_changed", pairingId: "pair_join", step: "failed", reason: PAIRING_NEW_KEY });
    await until(() => engine.view().pairing?.ended === PAIRING_NEW_KEY);
    // Removing a device asks the engine to revoke, which is a sealed card: nothing is applied here.
    await act(async () => { fireEvent.click(r.container.querySelector("[aria-label='Remove Phone']")!); });
    await until(() => callsOf(e, "device.revoke").length === 1);
    expect(callsOf(e, "device.revoke")[0]).toEqual({ id: "devphone000000000001" });
    r.unmount();
  });

  test("Settings: the relay is read, chosen and saved at once; a relay plugin the links don't take is not listed", async () => {
    const { e } = await setup();
    const r = render(h(SettingsPage, { bots: [], section: "devices", devicesRev: 0 }));
    const relay = (value: string) => r.container.querySelector<HTMLButtonElement>(`[role=radiogroup][aria-label=Relay] [data-value=${value}]`);
    await until(() => relay("n0")?.disabled === false);
    expect(relay("n0")!.getAttribute("aria-checked")).toBe("true");
    expect(r.container.textContent).not.toContain("Coming in a later version");
    // A server of one's own is kept once it has an https address; the other two at the press.
    await act(async () => { fireEvent.click(relay("custom")!); });
    const form = () => r.container.querySelector("[data-relay-custom]")!;
    await act(async () => { fireEvent.change(form().querySelector("input")!, { target: { value: "http://not-https.example.test" } }); });
    expect(form().querySelector("button")!.disabled).toBe(true);
    await act(async () => { fireEvent.change(form().querySelector("input")!, { target: { value: "https://relay.example.test" } }); });
    await act(async () => { fireEvent.submit(form()); });
    await until(() => form().querySelector("button") === null);
    expect(callsOf(e, "device.relay.set")).toEqual([{ mode: "custom", url: "https://relay.example.test" }]);
    await act(async () => { fireEvent.click(relay("off")!); });
    await until(() => callsOf(e, "device.relay.set").length === 2);
    expect(callsOf(e, "device.relay.set")[1]).toEqual({ mode: "off" });
    r.unmount();
  });

  test("the guide leaves relay selection to Devices and never changes it", async () => {
    const { e } = await setup();
    const r = render(h(SetupGuide, { setup: undefined, botName: "MOSS", initialStep: "face", onClose() {}, onDone() {} }));
    await settle();
    expect(r.container.querySelector("[data-setup=relay]")).toBeNull();
    expect(callsOf(e, "device.relay.set")).toEqual([]);
    r.unmount();
  });

  // The design of 2026-12-24: a bot's look and its name are a page of their own (BotLook), opened from its name over the conversation; its settings
  // start at the model.
  test("a bot's look saves capsule eyes and shows them selected", async () => {
    const { e, engine } = await setup();
    const r = lookAt(engine);
    await until(() => r.container.querySelector("[data-eyes=capsule]") !== null);
    await click(r.container.querySelector("[data-eyes=capsule]"));
    await until(() => callsOf(e, "bot.edit").length === 1);
    expect(callsOf(e, "bot.edit")[0]).toMatchObject({ id: "juniper", patch: { face: { eyes: "capsule" } } });
    // Selected at once, and still when the engine's own record is read.
    await settle();
    expect(r.container.querySelector("[data-eyes=capsule][aria-checked=true]")).not.toBeNull();
    r.unmount();
  });

  test("a bot's look changes material on the same bot", async () => {
    const { e, engine } = await setup();
    const r = lookAt(engine);
    await until(() => r.container.querySelector("[data-material=glow]") !== null);
    await click(r.container.querySelector("[data-material=glow]"));
    await until(() => callsOf(e, "bot.edit").length === 1);
    expect(callsOf(e, "bot.edit")[0]).toMatchObject({ id: "juniper", patch: { face: { material: "glow" } } });
    r.unmount();
  });

  test("one bot's look and settings: its name and face pins, then model, instructions and voice, each change a bot.edit", async () => {
    const { e, engine } = await setup();
    const bots = engine.view().bots;
    const looks = lookAt(engine);
    // The look: the name, then the four traits.
    await until(() => looks.container.querySelector("[data-bot-look=juniper] [data-shape]") !== null);
    const page = looks.container.querySelector("[data-bot-look=juniper]")!;
    expect((page.querySelector("input[aria-label=\"The bot's name\"]") as HTMLInputElement).value).toBe("Juniper");
    expect(page.querySelectorAll("[data-shape]").length).toBe(10);
    expect(page.querySelectorAll("[data-color]").length).toBe(11);
    // The last is the neutral one, black in light mode and white in dark.
    expect([...page.querySelectorAll("[data-color]")].at(-1)?.getAttribute("aria-label")).toBe("ink");
    expect(page.querySelectorAll("[data-eyes]").length).toBe(5);
    expect(page.querySelector("[data-eyes=capsule]")?.getAttribute("aria-label")).toBe("Capsule");
    expect(page.querySelectorAll("[data-temper]").length).toBe(4);
    // Each row its real options, one of them selected: no "From the name", no line restating the traits.
    for (const group of ["Shape", "Colour", "Eyes", "Temper"]) expect([group, page.querySelectorAll(`[role=radiogroup][aria-label=${group}] [aria-checked=true]`).length]).toEqual([group, 1]);
    expect(page.textContent).not.toContain("From the name");
    expect(page.textContent).not.toContain("Now:");

    // Pressing the shape already chosen does nothing; another is saved.
    const shownShape = page.querySelector("[role=radiogroup][aria-label=Shape] [aria-checked=true]")!.getAttribute("data-shape")!;
    const shape = shownShape === "gem" ? "ball" : "gem";
    await act(async () => { fireEvent.click(page.querySelector(`[data-shape=${shownShape}]`)!); });
    await settle();
    expect(callsOf(e, "bot.edit")).toEqual([]);
    await act(async () => { fireEvent.click(page.querySelector(`[data-shape=${shape}]`)!); });
    await until(() => callsOf(e, "bot.edit").length === 1);
    // The bot's whole look goes with the change (the engine keeps all of it), the one trait changed.
    expect(callsOf(e, "bot.edit")[0]).toMatchObject({ id: "juniper", patch: { face: { shape } } });
    expect(Object.keys((callsOf(e, "bot.edit")[0]!.patch as { face: object }).face).sort()).toEqual(["color", "eyes", "seed", "shape", "temper"]);
    await settle();
    const shownTemper = page.querySelector("[role=radiogroup][aria-label=Temper] [aria-checked=true]")!.getAttribute("data-temper")!;
    const temper = shownTemper === "bright" ? "slow" : "bright";
    await act(async () => { fireEvent.click(page.querySelector(`[data-temper=${temper}]`)!); });
    await until(() => callsOf(e, "bot.edit").length === 2);
    expect(callsOf(e, "bot.edit")[1]).toMatchObject({ id: "juniper", patch: { face: { shape, temper } } });
    expect((callsOf(e, "bot.edit")[1]!.patch as { face: { seed?: number } }).face.seed).toBe((callsOf(e, "bot.edit")[0]!.patch as { face: { seed?: number } }).face.seed);
    // Two picks before the engine has answered the first: the second keeps what the first changed.
    const [eyes, back] = [[...page.querySelectorAll("[data-eyes][aria-checked=false]")][0]!.getAttribute("data-eyes")!, shownShape];
    act(() => { fireEvent.click(page.querySelector(`[data-shape=${back}]`)!); });
    act(() => { fireEvent.click(page.querySelector(`[data-eyes=${eyes}]`)!); });
    await until(() => callsOf(e, "bot.edit").length === 4);
    expect(callsOf(e, "bot.edit")[3]).toMatchObject({ patch: { face: { shape: back, temper, eyes } } });
    looks.unmount();
    // Its settings open at the model.
    const r = render(h(SettingsPage, { bots, bot: "juniper" }));
    await until(() => r.container.querySelector("[data-bot-page=juniper] [data-model-picker]") !== null);
    const model = r.container.querySelector("[data-model-picker]") as HTMLSelectElement;
    expect(model.value).toBe("anthropic/claude-sonnet");
    expect([...model.options].map((o) => o.textContent)).toContainEqual(expect.stringMatching(/^GPT-5\.4 mini · OpenAI \(not signed in\) · ends (18 \S+|\S+ 18)$/));
    await act(async () => { fireEvent.change(r.container.querySelector("[data-model-picker]")!, { target: { value: "" } }); });
    await settle();
    expect(callsOf(e, "bot.edit").length).toBe(4);
    await act(async () => { fireEvent.click([...r.container.querySelectorAll("[data-settings=model] button")].find((b) => b.textContent === "Save")!); });
    await until(() => callsOf(e, "bot.edit").length === 5);
    expect(callsOf(e, "bot.edit")[4]).toEqual({ id: "juniper", patch: { model: null } });
    // The instructions as they are now (`bot.instructions.get`), edited in place on their tab.
    await botTab(r, "instructions");
    await until(() => r.container.querySelector("[data-instructions-text]") !== null);
    expect((r.container.querySelector("[data-instructions-text]") as HTMLTextAreaElement).value).toBe("You plan trips. Book nothing without asking, keep receipts in the Travel folder, prefer window seats.");
    // Unchanged instructions are never sent; a change is saved whole.
    const save = () => [...r.container.querySelectorAll("[data-settings=instructions] button")].find((b) => b.textContent === "Save instructions") as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    await act(async () => { fireEvent.change(r.container.querySelector("[data-instructions-text]")!, { target: { value: "You plan trips. Ask first." } }); });
    await act(async () => { fireEvent.click(save()); });
    await until(() => callsOf(e, "bot.edit").length === 6);
    expect(callsOf(e, "bot.edit")[5]).toEqual({ id: "juniper", patch: { instructions: "You plan trips. Ask first." } });
    // The bot's settings from plugins: the fake's voice plugin, drawn from its schema on its own tab.
    await botTab(r, "plugin:moss/voice");
    await until(() => r.container.querySelector("[data-plugin-settings=\"moss/voice\"] [data-bot-setting=voice] select") !== null);
    // A choice says what it costs beside its name, and its sentence once it is the one picked.
    const voiceModel = r.container.querySelector("[data-bot-setting=model]")!;
    expect([...voiceModel.querySelectorAll("option")].map((o) => o.textContent)).toContain("S3 Pro Free · free");
    expect(voiceModel.textContent).not.toContain("not Swahili");
    await act(async () => { fireEvent.change(voiceModel.querySelector("select")!, { target: { value: "s3-pro-free" } }); });
    expect(voiceModel.textContent).toContain("68 languages, not Swahili.");
    r.unmount();
  });

  test("a bot's effort: beside its model, only when that model lists levels; each change a bot.edit; a model switch keeps or clears it", async () => {
    const { e, engine, bridge } = await setup();
    const bots = engine.view().bots;
    const models = await engine.models();
    if ("waiting" in models) throw new Error("waiting");
    let rec: { id: string; name: string; model?: string; effort?: string; instructionsBytes: number } = { id: "juniper", name: "Juniper", model: "anthropic/claude-sonnet", effort: "high", instructionsBytes: 10 };
    let dflt = "anthropic/claude-haiku";
    let dfltEffort: string | undefined;
    const over: Partial<MossBridge> = {
      botRecord: async () => rec,
      setup: async () => ({ ready: true, missing: [], providers: [], default: { model: dflt, source: "chosen", ...(dfltEffort !== undefined ? { effort: dfltEffort } : {}) }, dismissed: true }),
    };
    (window as unknown as { moss: MossBridge }).moss = new Proxy(bridge, { get: (t, k: string) => (k in over ? over[k as keyof MossBridge] : t[k as keyof MossBridge]) });
    const open = async () => {
      const r = render(h(SettingsPage, { bots, bot: "juniper" }));
      await botTab(r, "model");
      await until(() => r.container.querySelector("[data-bot-page=juniper] [data-model-picker]") !== null);
      return r;
    };
    // The models the engine lists carry their levels and the model's own default.
    expect(models.find((m) => m.id === "anthropic/claude-sonnet")).toMatchObject({ efforts: ["low", "medium", "high"], defaultEffort: "medium" });
    expect(models.find((m) => m.id === "anthropic/claude-haiku")?.efforts).toBeUndefined();

    // A model with levels: the select shows the saved one as picked, with "Default (medium)" first.
    let r = await open();
    await until(() => r.container.querySelector("[data-effort-picker]") !== null);
    let pick = r.container.querySelector("[data-effort-picker]") as HTMLSelectElement;
    expect(pick.value).toBe("high");
    expect([...pick.options].map((o) => o.textContent)).toEqual(["Default (medium)", "low", "medium", "high"]);
    await act(async () => { fireEvent.change(pick, { target: { value: "low" } }); });
    await act(async () => { fireEvent.click([...r.container.querySelectorAll("[data-settings=effort] button")].find((b) => b.textContent === "Save")!); });
    await until(() => callsOf(e, "bot.edit").length === 1);
    expect(callsOf(e, "bot.edit")[0]).toEqual({ id: "juniper", patch: { effort: "low" } });
    await act(async () => { fireEvent.change(r.container.querySelector("[data-effort-picker]")!, { target: { value: "" } }); });
    await act(async () => { fireEvent.click([...r.container.querySelectorAll("[data-settings=effort] button")].find((b) => b.textContent === "Save")!); });
    await until(() => callsOf(e, "bot.edit").length === 2);
    expect(callsOf(e, "bot.edit")[1]).toEqual({ id: "juniper", patch: { effort: null } });

    // A switch to a model without the saved effort clears it in the same edit (GPT-5.4 mini lists low and high, not medium);
    // one that lists it keeps it.
    r.unmount();
    rec = { ...rec, effort: "medium" };
    r = await open();
    await act(async () => { fireEvent.change(r.container.querySelector("[data-model-picker]")!, { target: { value: "openai/gpt-5.4-mini" } }); });
    await act(async () => { fireEvent.click([...r.container.querySelectorAll("[data-settings=model] button")].find((b) => b.textContent === "Save")!); });
    await until(() => callsOf(e, "bot.edit").length === 3);
    expect(callsOf(e, "bot.edit")[2]).toEqual({ id: "juniper", patch: { model: "openai/gpt-5.4-mini", effort: null } });
    r.unmount();
    rec = { ...rec, model: "anthropic/claude-sonnet", effort: "low" };
    r = await open();
    await act(async () => { fireEvent.change(r.container.querySelector("[data-model-picker]")!, { target: { value: "openai/gpt-5.4-mini" } }); });
    await act(async () => { fireEvent.click([...r.container.querySelectorAll("[data-settings=model] button")].find((b) => b.textContent === "Save")!); });
    await until(() => callsOf(e, "bot.edit").length === 4);
    expect(callsOf(e, "bot.edit")[3]).toEqual({ id: "juniper", patch: { model: "openai/gpt-5.4-mini" } });
    r.unmount();

    // A model without levels: no effort select.
    rec = { ...rec, model: "anthropic/claude-haiku", effort: undefined };
    r = await open();
    await settle();
    expect(r.container.querySelector("[data-effort-picker]")).toBeNull();
    r.unmount();

    // On "Your default model": the default model's levels (here Sonnet's; with Haiku as the default there are none).
    const { effort: _drop, model: _m, ...bare } = rec;
    rec = bare;
    r = await open();
    await settle();
    expect(r.container.querySelector("[data-effort-picker]")).toBeNull();
    r.unmount();
    dflt = "anthropic/claude-sonnet";
    r = await open();
    await until(() => r.container.querySelector("[data-effort-picker]") !== null);
    pick = r.container.querySelector("[data-effort-picker]") as HTMLSelectElement;
    expect(pick.value).toBe("");
    expect([...pick.options].map((o) => o.textContent)).toEqual(["Default (medium)", "low", "medium", "high"]);
    r.unmount();
    // The person's own default effort is what a bot on the default model runs at: it leads the label; a bot with a model of
    // its own runs at that model's default.
    dfltEffort = "high";
    r = await open();
    await until(() => r.container.querySelector("[data-effort-picker]") !== null);
    expect([...(r.container.querySelector("[data-effort-picker]") as HTMLSelectElement).options].map((o) => o.textContent)[0]).toBe("Default (high)");
    r.unmount();
    rec = { ...rec, model: "anthropic/claude-sonnet" };
    r = await open();
    await until(() => r.container.querySelector("[data-effort-picker]") !== null);
    expect([...(r.container.querySelector("[data-effort-picker]") as HTMLSelectElement).options].map((o) => o.textContent)[0]).toBe("Default (medium)");
    r.unmount();
  });

  test("a bot's speed: a model's faster modes are its own models, listed once under the model and offered as Speed", async () => {
    const sonnet = { id: "anthropic/claude-sonnet", name: "Claude Sonnet", provider: "anthropic", providerName: "Anthropic", plugin: "moss/model-anthropic", efforts: ["low", "high"], images: true, signedIn: true };
    const models = [
      sonnet,
      { ...sonnet, id: "anthropic/claude-sonnet-fast", name: "Claude Sonnet (fast)", efforts: ["low"], variantOf: { model: "anthropic/claude-sonnet", label: "fast" } },
      // An ordinary model whose name ends in "-fast": listed as a model, never as a mode.
      { id: "xai/grok-code-fast-1", name: "Grok Code Fast 1", provider: "xai", providerName: "xAI", plugin: "moss/model-xai", efforts: [], images: false, signedIn: true },
    ];
    const { e, engine, bridge } = await setup({ models });
    const bots = engine.view().bots;
    let rec: { id: string; name: string; model?: string; effort?: string; instructionsBytes: number } = { id: "juniper", name: "Juniper", model: "anthropic/claude-sonnet", effort: "high", instructionsBytes: 10 };
    const over: Partial<MossBridge> = {
      botRecord: async () => rec,
      setup: async () => ({ ready: true, missing: [], providers: [], default: { model: "xai/grok-code-fast-1", source: "chosen" }, dismissed: true }),
    };
    (window as unknown as { moss: MossBridge }).moss = new Proxy(bridge, { get: (t, k: string) => (k in over ? over[k as keyof MossBridge] : t[k as keyof MossBridge]) });
    const open = async () => {
      const r = render(h(SettingsPage, { bots, bot: "juniper" }));
      await botTab(r, "model");
      await until(() => r.container.querySelector("[data-bot-page=juniper] [data-model-picker]") !== null);
      return r;
    };
    let r = await open();
    const modelPick = r.container.querySelector("[data-model-picker]") as HTMLSelectElement;
    // The model list has each base model once; the mode is not a model of its own there.
    expect([...modelPick.options].map((o) => o.value)).toEqual(["", "anthropic/claude-sonnet", "xai/grok-code-fast-1"]);
    await until(() => r.container.querySelector("[data-speed-picker]") !== null);
    const speed = r.container.querySelector("[data-speed-picker]") as HTMLSelectElement;
    expect([...speed.options].map((o) => o.textContent)).toEqual(["Standard", "fast"]);
    expect(speed.value).toBe("anthropic/claude-sonnet");
    // Picking the mode sets the bot's model to the mode's own id; an effort the mode doesn't list goes in the same edit.
    await act(async () => { fireEvent.change(speed, { target: { value: "anthropic/claude-sonnet-fast" } }); });
    await act(async () => { fireEvent.click([...r.container.querySelectorAll("[data-settings=speed] button")].find((b) => b.textContent === "Save")!); });
    await until(() => callsOf(e, "bot.edit").length === 1);
    expect(callsOf(e, "bot.edit")[0]).toEqual({ id: "juniper", patch: { model: "anthropic/claude-sonnet-fast", effort: null } });
    r.unmount();
    // On the mode: the model choice still shows its base, and Speed shows the mode.
    rec = { ...rec, model: "anthropic/claude-sonnet-fast", effort: undefined };
    r = await open();
    expect((r.container.querySelector("[data-model-picker]") as HTMLSelectElement).value).toBe("anthropic/claude-sonnet");
    await until(() => r.container.querySelector("[data-speed-picker]") !== null);
    expect((r.container.querySelector("[data-speed-picker]") as HTMLSelectElement).value).toBe("anthropic/claude-sonnet-fast");
    r.unmount();
    // A model with no modes (the -fast-named ordinary one): no Speed choice.
    rec = { ...rec, model: "xai/grok-code-fast-1" };
    r = await open();
    await settle();
    expect(r.container.querySelector("[data-speed-picker]")).toBeNull();
    r.unmount();
  });

  test("no bot but MOSS changes settings: a bot's page has no switch that would let it", async () => {
    const { engine } = await setup();
    const r = render(h(SettingsPage, { bots: engine.view().bots, bot: "juniper" }));
    await botTab(r, "instructions");
    expect(r.queryByRole("switch", { name: /settings|secret/i })).toBeNull();
    r.unmount();
  });

  test("whether a bot sets routines by itself: a switch on its Routines tab, on unless the record says false; a press is a bot.edit with the field", async () => {
    const { e, engine } = await setup();
    const r = render(h(SettingsPage, { bots: engine.view().bots, bot: "juniper" }));
    await botTab(r, "routines");
    const sw = () => r.container.querySelector("[data-bot-page=juniper] [data-own-routines]") as HTMLInputElement;
    await until(() => sw() !== null);
    expect([sw().checked, sw().getAttribute("aria-label")]).toEqual([true, "Juniper sets routines by itself"]);
    await act(async () => { fireEvent.click(sw()); });
    await until(() => callsOf(e, "bot.edit").length === 1);
    expect(callsOf(e, "bot.edit")[0]).toEqual({ id: "juniper", patch: { ownWork: false } });
    await until(() => sw().checked === false);
    expect(r.container.querySelector("[data-bot-page=juniper] [role=status]")!.textContent).toBe("Juniper sets a routine only when you ask. Those it made on its own time wait.");
    r.unmount();
  });

  test("a bot's local network: a switch on its own page, off until the list says so; a press sets the list's entry and says what it means", async () => {
    const { e, engine } = await setup();
    const r = render(h(SettingsPage, { bots: engine.view().bots, bot: "juniper" }));
    await botTab(r, "local-network");
    const sw = () => r.container.querySelector("[data-bot-page=juniper] [data-bot-lan]") as HTMLInputElement | null;
    await until(() => sw() !== null);
    expect([sw()!.checked, sw()!.getAttribute("aria-label")]).toEqual([false, "Juniper on your local network"]);
    await act(async () => { fireEvent.click(sw()!); });
    await until(() => sw()?.checked === true);
    expect(callsOf(e, "settings.set")).toEqual([{ computer: "Studio", id: "bot:juniper.lan", value: true }]);
    expect(r.container.querySelector("[data-bot-page=juniper] [role=status]")!.textContent).toBe("Juniper's pages may open your local network.");
    r.unmount();
  });

  test("a bot's visual answers: its own card with the short line, on unless the record says false; each press is a bot.edit with the field", async () => {
    const { e, engine, bridge } = await setup();
    const bots = engine.view().bots;
    let rec: { id: string; name: string; model?: string; visualAnswers?: boolean; instructionsBytes: number } = { id: "juniper", name: "Juniper", instructionsBytes: 10 };
    const over: Partial<MossBridge> = { botRecord: async () => rec };
    (window as unknown as { moss: MossBridge }).moss = new Proxy(bridge, { get: (t, k: string) => (k in over ? over[k as keyof MossBridge] : t[k as keyof MossBridge]) });
    const open = async () => {
      const r = render(h(SettingsPage, { bots, bot: "juniper" }));
      await botTab(r, "visual-answers");
      await until(() => r.container.querySelector("[data-bot-page=juniper] [data-visual-answers]") !== null);
      return r;
    };
    // No field in the record: on, on a tab of its own (not the Model tab), its short line behind the question mark on the tab's title.
    let r = await open();
    const title = r.container.querySelector("[data-bot-panel] .cl-settings__page-title")!;
    expect(title.textContent).toContain("Visual answers");
    fireEvent.focus(title.querySelector("[data-help-mark] button")!);
    expect(title.textContent).toContain("Replies can include links, photos, maps and sessions.");
    expect(r.container.querySelector("[data-settings=model]")).toBeNull();
    let sw = r.container.querySelector("[data-visual-answers]") as HTMLInputElement;
    expect(sw.checked).toBe(true);
    await act(async () => { fireEvent.click(sw); });
    await until(() => callsOf(e, "bot.edit").length === 1);
    expect(callsOf(e, "bot.edit")[0]).toEqual({ id: "juniper", patch: { visualAnswers: false } });
    r.unmount();
    // Saved off: the switch is off, and a press turns it on.
    rec = { ...rec, visualAnswers: false };
    r = await open();
    sw = r.container.querySelector("[data-visual-answers]") as HTMLInputElement;
    expect(sw.checked).toBe(false);
    await act(async () => { fireEvent.click(sw); });
    await until(() => callsOf(e, "bot.edit").length === 2);
    expect(callsOf(e, "bot.edit")[1]).toEqual({ id: "juniper", patch: { visualAnswers: true } });
    r.unmount();
  });

  test("deleting (the deletion lane): a bot, its conversation, and everything here are each one press that asks the engine, whose card decides", async () => {
    const { e, engine } = await setup();
    const bots = engine.view().bots;
    const r = render(h(SettingsPage, { bots, bot: "juniper" }));
    await botTab(r, "archive");
    await until(() => r.container.querySelector("[data-delete-bot=juniper]") !== null);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-delete-conversation=juniper]")!); });
    await until(() => callsOf(e, "session.delete").length === 1);
    // The bot's main conversation, by the id its record names.
    expect(String(callsOf(e, "session.delete")[0]!.id)).toMatch(/juniper/);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-delete-bot=juniper]")!); });
    await until(() => callsOf(e, "bot.delete").length === 1);
    expect(callsOf(e, "bot.delete")[0]).toEqual({ id: "juniper" });
    // Never with a confirmation of the page's own: the engine's card is the confirmation.
    expect(callsOf(e, "bot.delete")[0]!.confirm).toBeUndefined();
    r.unmount();
    const all = render(h(SettingsPage, { bots }));
    await until(() => all.container.querySelector("[data-erase-everything]") !== null);
    await act(async () => { fireEvent.click(all.container.querySelector("[data-erase-everything]")!); });
    await until(() => callsOf(e, "home.erase").length === 1);
    all.unmount();
  });

  test("what a plugin adds to how a bot looks stands on its look page, and not among its settings", async () => {
    const rows: BotSetting[] = [
      { pluginId: "acme/pets", pluginName: "Acme Pets", key: "pet", type: "enum", title: "Pet", options: [{ value: "none", title: "None" }, { value: "fox", title: "Fox" }], value: "none", set: false, about: "look" },
      { pluginId: "acme/pets", pluginName: "Acme Pets", key: "out", type: "boolean", title: "Outside", value: true, set: false, about: "look" },
      { pluginId: "acme/tides", pluginName: "Acme Tides", key: "night", type: "boolean", title: "Night tides", value: false, set: false },
    ];
    const set: unknown[] = [];
    const { engine, bridge } = await setup();
    const over: Partial<MossBridge> = { botSettings: async () => rows, setBotSetting: async (...a) => { set.push(a); return true; } };
    (window as unknown as { moss: MossBridge }).moss = new Proxy(bridge, { get: (t, k: string) => (k in over ? over[k as keyof MossBridge] : t[k as keyof MossBridge]) });
    const look = lookAt(engine);
    await until(() => look.container.querySelector("[data-bot-setting=pet] select") !== null);
    expect([...look.container.querySelectorAll("[data-bot-setting]")].map((r) => r.getAttribute("data-bot-setting"))).toEqual(["pet", "out"]);
    const pick = look.container.querySelector("[data-bot-setting=pet] select") as HTMLSelectElement;
    fireEvent.change(pick, { target: { value: "fox" } });
    await act(async () => { fireEvent.click(pick.parentElement!.querySelector("button")!); });
    expect(set).toEqual([["juniper", "acme/pets", "pet", "fox"]]);
    look.unmount();
    const r = render(h(BotPanel, { bot: engine.view().bots.find((b) => b.id === "juniper")!, onClose: () => {} }));
    await until(() => r.container.querySelector("[data-section='plugin:acme/tides']") !== null);
    expect(r.container.querySelector("[data-section='plugin:acme/pets']")).toBeNull();
  });

  test("a plugin's list that isn't complete: what the bot has stands there though it isn't on it, and another can be typed", async () => {
    const row: BotSetting = { pluginId: "moss/voice", pluginName: "MOSS Voice", key: "voice", type: "enum", title: "Voice", options: [{ value: "clara", title: "Clara" }], more: true, reset: true, value: "7f-own-voice", set: true };
    const set: unknown[] = [];
    const { engine, bridge } = await setup();
    const over: Partial<MossBridge> = { botSettings: async () => [row, { ...row, key: "model", title: "Voice model", more: undefined } as BotSetting], setBotSetting: async (_b, _p, key, value) => { set.push([key, value]); return true; } };
    (window as unknown as { moss: MossBridge }).moss = new Proxy(bridge, { get: (t, k: string) => (k in over ? over[k as keyof MossBridge] : t[k as keyof MossBridge]) });
    const r = render(h(BotPanel, { bot: engine.view().bots.find((b) => b.id === "kite")!, onClose: () => {} }));
    await until(() => r.container.querySelector("[data-section='plugin:moss/voice']") !== null);
    await botTab(r, "plugin:moss/voice");
    const at = (key: string) => r.container.querySelector(`[data-bot-setting=${key}]`)!;
    const press = async (key: string, name: string) => act(async () => { fireEvent.click([...at(key).querySelectorAll("button")].find((b) => b.textContent === name)!); });
    const list = at("voice").querySelector("select")!;
    expect([list.value, [...list.options].map((o) => o.textContent)]).toEqual(["7f-own-voice", ["7f-own-voice", "Clara"]]);
    expect([...at("model").querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Type another");
    await press("voice", "Type another");
    fireEvent.change(at("voice").querySelector("input")!, { target: { value: " 声-9 " } });
    await press("voice", "Set");
    expect(set).toEqual([["voice", "声-9"]]);
    await press("voice", "Use default");
    expect(set).toEqual([["voice", "声-9"], ["voice", null]]);
    r.unmount();
  });

  test("a bot's plugin settings are drawn from any plugin's declared schema", async () => {
    const SECRET = "PROBE_SECRET_dummy456";
    const rows: BotSetting[] = [
      { pluginId: "acme/tides", pluginName: "Acme Tides", key: "current", type: "enum", title: "Current", description: "Which way it flows.", options: [{ value: "in", title: "Inward" }, { value: "out", title: "Outward" }, { value: "still", title: "Still" }], value: "out", set: true },
      { pluginId: "acme/tides", pluginName: "Acme Tides", key: "depth", type: "number", title: "Depth", min: 1, max: 9, value: 4, set: false },
      { pluginId: "acme/tides", pluginName: "Acme Tides", key: "night", type: "boolean", title: "Night tides", value: false, set: false },
      { pluginId: "zeta/lamp", pluginName: "Zeta Lamp", key: "motto", type: "string", title: "Motto", value: "glow on", set: true },
      { pluginId: "zeta/lamp", pluginName: "Zeta Lamp", key: "hue", type: "color", title: "Hue", value: "#3366ff", set: true },
      { pluginId: "zeta/lamp", pluginName: "Zeta Lamp", key: "token", type: "secret", title: "Lamp token", set: true },
    ];
    const set: { bot: string; pluginId: string; key: string; value: unknown }[] = [];
    const { engine, bridge } = await setup();
    const over: Partial<MossBridge> = {
      botSettings: async () => rows,
      setBotSetting: async (bot, pluginId, key, value) => { set.push({ bot, pluginId, key, value }); return true; },
    };
    (window as unknown as { moss: MossBridge }).moss = new Proxy(bridge, { get: (t, k: string) => (k in over ? over[k as keyof MossBridge] : t[k as keyof MossBridge]) });
    const r = render(h(BotPanel, { bot: engine.view().bots.find((b) => b.id === "kite")!, onClose: () => {} }));
    // Each plugin has its own tab, under the line, named by the plugin; a tab draws only its own plugin's rows.
    await until(() => r.container.querySelectorAll("[data-bot-panel] [role=tab]").length === 9);
    const tabs = [...r.container.querySelectorAll("[data-bot-panel] [role=tab]")];
    expect(tabs.slice(7).map((t) => [t.textContent, t.getAttribute("data-section")])).toEqual([["Acme Tides", "plugin:acme/tides"], ["Zeta Lamp", "plugin:zeta/lamp"]]);
    await botTab(r, "plugin:zeta/lamp");
    expect([...r.container.querySelectorAll("[data-plugin-settings]")].map((g) => g.getAttribute("data-plugin-settings"))).toEqual(["zeta/lamp"]);
    expect(r.container.querySelector("[data-bot-panel] .cl-settings__page-title")?.textContent).toBe("Zeta Lamp");
    expect((r.container.querySelector("[data-plugin-settings=\"zeta/lamp\"] [data-bot-setting=motto] input") as HTMLInputElement).value).toBe("glow on");
    expect((r.container.querySelector("[data-plugin-settings=\"zeta/lamp\"] [data-bot-setting=hue] input") as HTMLInputElement).type).toBe("color");
    const token = r.container.querySelector("[data-plugin-settings=\"zeta/lamp\"] [data-bot-setting=token] input") as HTMLInputElement;
    expect([token.type, token.value]).toEqual(["password", ""]);
    fireEvent.change(token, { target: { value: SECRET } });
    await act(async () => { fireEvent.keyDown(token, { key: "Enter" }); });
    await botTab(r, "plugin:acme/tides");
    expect([...r.container.querySelectorAll("[data-plugin-settings]")].map((g) => g.getAttribute("data-plugin-settings"))).toEqual(["acme/tides"]);
    const group = (id: string) => r.container.querySelector(`[data-plugin-settings="${id}"]`)!;
    const current = group("acme/tides").querySelector("[data-bot-setting=current] select") as HTMLSelectElement;
    expect([...current.options].map((o) => o.textContent)).toEqual(["Inward", "Outward", "Still"]);
    expect(current.value).toBe("out");
    expect(group("acme/tides").querySelector("[data-bot-setting=current]")?.textContent).toContain("Which way it flows.");
    const depth = group("acme/tides").querySelector("[data-bot-setting=depth] input") as HTMLInputElement;
    expect([depth.type, depth.getAttribute("min"), depth.getAttribute("max")]).toEqual(["number", "1", "9"]);
    expect(group("acme/tides").querySelector("[data-bot-setting=depth]")?.textContent).toContain("default");
    expect((group("acme/tides").querySelector("[data-bot-setting=night] input") as HTMLInputElement).type).toBe("checkbox");

    await act(async () => { fireEvent.change(current, { target: { value: "still" } }); });
    // Only the token so far: a menu's change alone sends nothing.
    expect(set.length).toBe(1);
    await act(async () => { fireEvent.click([...group("acme/tides").querySelectorAll("[data-bot-setting=current] button")].find((b) => b.textContent === "Save")!); });
    // Out of range: not sent; in range, with Enter: sent as a number.
    fireEvent.change(depth, { target: { value: "12" } });
    await act(async () => { fireEvent.keyDown(depth, { key: "Enter" }); });
    fireEvent.change(depth, { target: { value: "7" } });
    await act(async () => { fireEvent.keyDown(depth, { key: "Enter" }); });
    await act(async () => { fireEvent.click(group("acme/tides").querySelector("[data-bot-setting=night] input")!); });
    await settle();
    expect(set).toEqual([
      { bot: "kite", pluginId: "zeta/lamp", key: "token", value: SECRET },
      { bot: "kite", pluginId: "acme/tides", key: "current", value: "still" },
      { bot: "kite", pluginId: "acme/tides", key: "depth", value: 7 },
      { bot: "kite", pluginId: "acme/tides", key: "night", value: true },
    ]);
    // The secret's field was emptied as it was sent, and its value is drawn nowhere.
    expect(r.container.innerHTML.includes(SECRET)).toBe(false);
    expect([...r.container.querySelectorAll("input")].some((i) => i.value.includes(SECRET))).toBe(false);
    r.unmount();
  });
});

// ---- Round 4: what the owner's real bot needs (paging back, usable routines, its memory, a model at making) ----

const { Conversation, merge } = await import("../src/window/conversation/Conversation");
const { BotList } = await import("../src/window/list/BotList");
const click = async (el: Element | null | undefined): Promise<void> => { await act(async () => { fireEvent.click(el!); }); };

describe("a long conversation", () => {
  test("a turn that has called 1,500 tools since the last message leaves the messages before it in sight, and reading further back works", async () => {
    const { engine } = await setup({ longTalk: { bot: "juniper", messages: 150, calls: 1_500 } });
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    const log = () => r.container.querySelector(".messages") as HTMLElement;
    const texts = () => [...r.container.querySelectorAll("[data-bubble]")].map((b) => b.textContent);
    await until(() => texts().length > 0);
    // Nothing stands there without a message first: the page is drawn once it has one.
    expect(texts().at(-1)).toBe("Long message 150");
    expect(texts()[0]).toBe("Long message 51");
    expect(log().dataset.older).not.toBe("start");
    await act(async () => { fireEvent.scroll(log()); });
    await until(() => texts().length === 150);
    expect(texts()[0]).toBe("Long message 1");
    r.unmount();
  });

  test("scrolling up reads the pages before from the engine, oldest last, each message once, to the start", async () => {
    const { e, engine } = await setup({ longTalk: { bot: "juniper", messages: 2_000 } });
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    const log = () => r.container.querySelector(".messages") as HTMLElement;
    await until(() => Number(log().dataset.count) === 100);
    // The latest page only: the newest message last.
    expect([...r.container.querySelectorAll("[data-bubble]")].at(-1)?.textContent).toBe("Long message 2000");
    expect(callsOf(e, "bot.conversation")).toEqual([{ id: "juniper", limit: 100 }]);
    for (let i = 0; i < 40 && log().dataset.older !== "start"; i++) {
      await act(async () => { fireEvent.scroll(log()); });
      await until(() => log().dataset.older !== "loading");
    }
    expect(log().dataset.older).toBe("start");
    expect(r.container.querySelector("[data-conversation-start]")?.textContent).toBe("The start of your conversation with Juniper.");
    const texts = [...r.container.querySelectorAll("[data-bubble]")].map((b) => b.textContent);
    expect(texts.length).toBe(2_000);
    expect(texts[0]).toBe("Long message 1");
    expect(texts.every((t, i) => t === `Long message ${i + 1}`)).toBe(true);
    // Each page from where the last one began, never the same one twice.
    const befores = callsOf(e, "bot.conversation").slice(1).map((p) => p.before as number);
    expect(befores.length).toBe(19);
    expect(befores.every((b, i) => i === 0 || b < befores[i - 1]!)).toBe(true);
    // At the start, a scroll reads nothing more.
    const n = callsOf(e, "bot.conversation").length;
    await act(async () => { fireEvent.scroll(log()); });
    await settle();
    expect(callsOf(e, "bot.conversation").length).toBe(n);
    r.unmount();
  });

  test("an older page never doubles a message that came live meanwhile", () => {
    const m = (id: string) => ({ id, from: "bot" as const, text: id, at: 1 });
    expect(merge([m("a"), m("b")], [m("b"), m("c")]).map((x) => x.id)).toEqual(["a", "b", "c"]);
    const now = [m("c")];
    expect(merge([], now)).toBe(now);
  });
});

describe("the side panel's routines", () => {
  /** A routine whose schedule is edited as a line is set to one first. */
  const line = async (at: Element, words: string): Promise<void> => {
    await act(async () => { fireEvent.change(at.querySelector("[data-routine-often]")!, { target: { value: "written" } }); });
    await act(async () => { fireEvent.change(at.querySelector("[data-routine-schedule]")!, { target: { value: words } }); });
  };

  test("the plus makes one by hand: Create waits for a name and what it does, every day at 9:00 stands there, and the days are picked", async () => {
    const { e, engine } = await setup();
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    const r = render(h(SidePanel, { bot, onClose: () => {} }));
    await until(() => r.container.querySelectorAll("[data-routine]").length === 5);
    await click(r.container.querySelector("[data-routine-new]"));
    const form = (): Element => r.container.querySelector("[data-routine-form]")!, save = () => form().querySelector<HTMLButtonElement>("[data-routine-save]")!;
    expect([save().textContent, save().disabled, form().querySelector<HTMLInputElement>("[data-routine-time]")!.value, form().querySelectorAll(".routine__days [aria-pressed=true]").length]).toEqual(["Create", true, "09:00", 7]);
    expect(form().querySelector("[data-routine-run], [data-routine-pause], [data-routine-remove]")).toBeNull();
    await act(async () => { fireEvent.change(form().querySelector("[data-routine-name]")!, { target: { value: "Water the plants" } }); });
    await act(async () => { fireEvent.change(form().querySelector("[data-routine-instructions]")!, { target: { value: "Remind me." } }); });
    for (const day of ["Saturday", "Sunday"]) await click(form().querySelector(`.routine__days [aria-label=${day}]`));
    await click(save());
    await until(() => r.container.querySelector("[data-routine-form]") === null);
    expect(callsOf(e, "routine.create")).toEqual([{ bot: "juniper", name: "Water the plants", schedule: "0 9 * * 1-5", instructions: "Remind me.", thread: "fork" }]);
    await until(() => r.container.querySelectorAll("[data-routine]").length === 6);
    r.unmount();
  });

  test("one made by hand can run once: tomorrow at 9:00 stands there, and without a day there is nothing to create", async () => {
    const { e, engine } = await setup();
    const r = render(h(SidePanel, { bot: engine.view().bots.find((b) => b.id === "juniper")!, onClose: () => {} }));
    await until(() => r.container.querySelectorAll("[data-routine]").length === 5);
    await click(r.container.querySelector("[data-routine-new]"));
    const at = (what: string): HTMLInputElement => r.container.querySelector(`[data-routine-form] [data-routine-${what}]`)!;
    await act(async () => { fireEvent.change(at("name"), { target: { value: "Call Kim" } }); });
    await act(async () => { fireEvent.change(at("instructions"), { target: { value: "Remind me." } }); });
    expect([...(at("often") as unknown as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(["At a time", "Every", "Once", "Written"]);
    await act(async () => { fireEvent.change(at("often"), { target: { value: "once" } }); });
    expect(scheduleSent("at 2027-01-03 18:30", "America/New_York")).toBe("at 2027-01-03T23:30:00.000Z");
    expect(scheduleSent("at 2027-07-03 18:30", "America/New_York")).toBe("at 2027-07-03T22:30:00.000Z");
    expect(scheduleShown("at 2026-12-29T23:30:00Z", "Asia/Tokyo")).toBe("at 2026-12-30 08:30");
    const day = tomorrow();
    expect([at("day").value, at("time").value, r.container.querySelector("[data-routine-form] .routine__days")]).toEqual([day, "09:00", null as never]);
    await act(async () => { fireEvent.change(at("day"), { target: { value: "" } }); });
    expect(at("save").disabled).toBe(true);
    await act(async () => { fireEvent.change(at("day"), { target: { value: day } }); });
    await click(at("save"));
    await until(() => callsOf(e, "routine.create").length === 1);
    await until(() => r.container.querySelector("[data-routine-form]") === null);
    expect(callsOf(e, "routine.create")[0]).toMatchObject({ name: "Call Kim", schedule: `at ${day} 09:00` });
    r.unmount();
  });

  test("one that runs on another environment says where in its form, and the list has the names alone", async () => {
    const { engine } = await setup({ routineOn: "Laptop", routinesAway: ["Attic"] });
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    const r = render(h(SidePanel, { bot, onClose: () => {} }));
    await until(() => r.container.querySelectorAll("[data-routine]").length === 5);
    expect([...r.container.querySelectorAll("[data-routine] .agents__open")].map((x) => / · on (\w+)/.exec(x.getAttribute("aria-description") ?? "")?.[1])).toEqual(["Laptop", undefined, undefined, undefined, undefined]);
    expect([...r.container.querySelectorAll("[data-routine] .side__words")].map((x) => x.children.length)).toEqual([1, 1, 1, 1, 1]);
    expect(r.container.querySelector(".agents__note")).toBeNull();
    await click(r.container.querySelector("[data-routine] [data-routine-edit]"));
    expect(r.container.querySelector("[data-routine-on]")?.textContent).toBe("on Laptop");
  });

  test("a time in another zone than the person's says which, until another is chosen; a skipped one runs again at a new time", async () => {
    const { e, engine } = await setup();
    const r = render(h(SidePanel, { bot: engine.view().bots.find((b) => b.id === "fern")!, onClose: () => {} }));
    const row = (id: string) => r.container.querySelector(`[data-routine="${id}"]`)!;
    await until(() => row("fern-notes") !== null);
    const said = (id: string): string => row(id).querySelector(".agents__open")!.getAttribute("aria-description")!;
    expect(said("fern-notes")).toMatch(/^Weekdays at .+ · New York time$/);
    expect(said("fern-birthday")).toBe("Once");
    // Nobody paused it: it has the clock, as one that is on.
    const mark = (id: string): string => row(id).querySelector(".agents__mark")!.innerHTML;
    expect(mark("fern-birthday")).toBe(mark("fern-notes"));
    // Its only time has passed: another time starts it, and nothing is there to resume.
    await click(row("fern-birthday").querySelector("[data-routine-edit]"));
    expect(row("fern-birthday").querySelector("[data-routine-form]")).not.toBeNull();
    expect(row("fern-birthday").textContent).not.toContain("didn't run");
    expect(row("fern-birthday").querySelector("[data-routine-resume], [data-routine-pause], [data-routine-run]")).toBeNull();
    // It opens in "Once", with its day and its time; moved to a new one it is on again.
    const birthday = (what: string): HTMLInputElement => row("fern-birthday").querySelector(`[data-routine-${what}]`)!;
    expect([(birthday("often") as unknown as HTMLSelectElement).value, birthday("day").type, birthday("time").value, birthday("schedule")]).toEqual(["once", "date", "09:00", null as never]);
    await until(() => birthday("instructions") !== null);
    await act(async () => { fireEvent.change(birthday("day"), { target: { value: "2027-01-03" } }); });
    await act(async () => { fireEvent.change(birthday("time"), { target: { value: "18:30" } }); });
    await click(birthday("save"));
    await until(() => birthday("form") === null);
    expect(callsOf(e, "routine.edit").at(-1)).toEqual({ bot: "fern", id: "fern-birthday", patch: { schedule: "at 2027-01-03 18:30" } });
    await until(() => row("fern-birthday").getAttribute("data-state") === "active");
    await click(row("fern-notes").querySelector("[data-routine-edit]"));
    expect(row("fern-notes").querySelector("[data-routine-zone]")?.textContent).toBe("New York time");
    await act(async () => { fireEvent.change(row("fern-notes").querySelector("[data-routine-time]")!, { target: { value: "10:00" } }); });
    expect(row("fern-notes").querySelector("[data-routine-zone]")).toBeNull();
    r.unmount();
  });

  test("a schedule is read into the choice that says it and written back the same; only what none says stays a line", () => {
    for (const [line, form] of [["at 2026-12-29 09:00", "once"], ["every 6h", "every"], ["30 16 * * 1-5", "at"], ["0 9 1 * *", "written"], ["in 20m", "written"]] as const) expect([line, whenOf(line).form, specOf(whenOf(line))]).toEqual([line, form, line]);
  });

  test("a schedule stands in words, as on the phones; any other line stays as it is written", () => {
    for (const [line, words] of [["every 12h", "Every 12 hours"], ["every 1h", "Every hour"], ["every 15m", "Every 15 minutes"], ["0 9 * * *", /^Every day at 0?9:00/], ["30 16 * * 1-5", /^Weekdays at /],
      ["0 8 * * 0,6", /^Weekends at /], ["5 7 * * 1,3", /^Mon, Wed at /], ["0 9 1 * *", "0 9 1 * *"], ["61 9 * * *", "61 9 * * *"], ["Monday mornings", "Monday mornings"]] as const) {
      if (typeof words === "string") expect(scheduleWords(line)).toBe(words); else expect(scheduleWords(line)).toMatch(words);
    }
  });

  test("one a bot made by itself says why and how it did, one that runs once says when; removing asks first", async () => {
    const { e, engine } = await setup();
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    const r = render(h(SidePanel, { bot, onClose: () => {} }));
    await until(() => r.container.querySelectorAll("[data-routine]").length === 5);
    await click(r.container.querySelector("[data-panel-tab=routines] [role=tab]"));
    const row = (id: string) => r.container.querySelector(`[data-routine=${id}]`);
    const said = (id: string): string => row(id)!.querySelector(".agents__open")!.getAttribute("aria-description")!;
    expect([said("juniper-ferry"), said("juniper-prices")].map((x) => x.includes("2 of 9 runs brought something"))).toEqual([true, false]);
    // Who made each, and when, as far as that is known.
    expect(["ferry", "prices", "visa"].map((n) => /Made (?:on its own|while you talked)/.exec(said(`juniper-${n}`))?.[0])).toEqual(["Made on its own", "Made while you talked", undefined]);
    expect(said("juniper-passport")).toMatch(/^Once, .*\d/);
    // Its moment is edited as a person writes it, and goes back as the moment itself.
    await click(row("juniper-passport")!.querySelector("[data-routine-edit]"));
    const when = (what: string): HTMLInputElement => row("juniper-passport")!.querySelector(`[data-routine-${what}]`)!;
    await until(() => row("juniper-passport")!.querySelector("[data-routine-instructions]") !== null);
    expect([when("often").value, /^\d{4}-\d\d-\d\d$/.test(when("day").value), when("time").value, when("schedule")]).toEqual(["once", true, "16:00", null as never]);
    await act(async () => { fireEvent.change(when("day"), { target: { value: "2031-01-31" } }); });
    await act(async () => { fireEvent.change(when("time"), { target: { value: "09:30" } }); });
    await click(row("juniper-passport")!.querySelector("[data-routine-save]"));
    await until(() => callsOf(e, "routine.edit").length === 1);
    expect(callsOf(e, "routine.edit")[0]).toMatchObject({ patch: { schedule: "at 2031-01-31 09:30" } });
    await click(row("juniper-ferry")!.querySelector("[data-routine-edit]"));
    await click(row("juniper-ferry")!.querySelector("[data-routine-remove]"));
    await click(row("juniper-ferry")!.querySelector("[data-routine-keep]"));
    expect(callsOf(e, "routine.remove")).toEqual([]);
    await click(row("juniper-ferry")!.querySelector("[data-routine-remove]"));
    await click(row("juniper-ferry")!.querySelector("[data-routine-remove-yes]"));
    await until(() => row("juniper-ferry") === null);
    expect(callsOf(e, "routine.remove")).toEqual([{ bot: "juniper", id: "juniper-ferry" }]);
  });

  test("pause and resume, run now, and edit (name, schedule, what it does) each reach the engine's routine methods", async () => {
    const { e, engine } = await setup();
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    const r = render(h(SidePanel, { bot, onClose: () => {} }));
    await until(() => r.container.querySelectorAll("[data-routine]").length === 5);
    await click(r.container.querySelector("[data-panel-tab=routines] [role=tab]"));
    const row = (id: string) => r.container.querySelector(`[data-routine=${id}]`)!;
    const open = (id: string) => click(row(id).querySelector("[data-routine-edit]"));
    // A paused one can't run now; it can be resumed.
    await open("juniper-visa");
    expect([row("juniper-visa").querySelector("[data-routine-run]"), row("juniper-visa").querySelector("[data-routine-resume]")?.textContent]).toEqual([null, "Resume"]);
    await open("juniper-prices");
    await click(row("juniper-prices").querySelector("[data-routine-pause]"));
    await until(() => row("juniper-prices").getAttribute("data-state") === "paused");
    expect(callsOf(e, "routine.edit")[0]).toEqual({ bot: "juniper", id: "juniper-prices", patch: { paused: true } });
    expect(row("juniper-prices").querySelector(".agents__open")?.getAttribute("aria-description")).toContain("Paused");
    await open("juniper-prices");
    await click(row("juniper-prices").querySelector("[data-routine-resume]"));
    await until(() => row("juniper-prices").getAttribute("data-state") === "active");
    expect(callsOf(e, "routine.edit")[1]).toEqual({ bot: "juniper", id: "juniper-prices", patch: { paused: false } });
    await open("juniper-prices");
    await click(row("juniper-prices").querySelector("[data-routine-run]"));
    await until(() => row("juniper-prices").querySelector("[data-routine-said]") !== null);
    expect(callsOf(e, "routine.runNow")).toEqual([{ id: "juniper-prices" }]);
    expect(row("juniper-prices").querySelector("[data-routine-said]")?.textContent).toContain("Started");
    // Edit: what it does as its file has it now; only what changed is sent.
    await click(row("juniper-inbox").querySelector("[data-routine-edit]"));
    await until(() => row("juniper-inbox").querySelector("[data-routine-instructions]") !== null);
    expect(callsOf(e, "routine.get").at(-1)).toEqual({ bot: "juniper", id: "juniper-inbox" });
    expect((row("juniper-inbox").querySelector("[data-routine-instructions]") as HTMLTextAreaElement).value).toBe("What Sort the travel inbox does.");
    await line(row("juniper-inbox"), "every fortnight");
    // Run now would lose what isn't saved: it waits.
    expect(row("juniper-inbox").querySelector<HTMLButtonElement>("[data-routine-run]")!.disabled).toBe(true);
    await click(row("juniper-inbox").querySelector("[data-routine-save]"));
    await until(() => row("juniper-inbox").querySelector("[data-routine-said]") !== null);
    // The engine's why, beside the routine; the form stays.
    expect(row("juniper-inbox").querySelector("[data-routine-said]")?.textContent).toContain("the schedule doesn't read");
    await act(async () => { fireEvent.change(row("juniper-inbox").querySelector("[data-routine-name]")!, { target: { value: "Sort the inbox" } }); });
    await line(row("juniper-inbox"), "every 2h");
    await act(async () => { fireEvent.change(row("juniper-inbox").querySelector("[data-routine-instructions]")!, { target: { value: "Sort it, then file it." } }); });
    await click(row("juniper-inbox").querySelector("[data-routine-save]"));
    await until(() => row("juniper-inbox").querySelector("[data-routine-form]") === null);
    expect(callsOf(e, "routine.edit").at(-1)).toEqual({ bot: "juniper", id: "juniper-inbox", patch: { name: "Sort the inbox", schedule: "every 2h", instructions: "Sort it, then file it." } });
    await until(() => row("juniper-inbox").querySelector(".routine__name")?.textContent === "Sort the inbox");
    expect(row("juniper-inbox").querySelector(".agents__open")?.getAttribute("aria-description")).toContain("Every 2 hours");
    // No model to choose: a run goes on its bot's own.
    await click(row("juniper-inbox").querySelector("[data-routine-edit]"));
    await until(() => row("juniper-inbox").querySelector("[data-routine-instructions]") !== null);
    expect([...row("juniper-inbox").querySelectorAll("[data-routine-form] select")].map((x) => x.getAttributeNames().find((n) => n.startsWith("data-")))).toEqual(["data-routine-often", "data-routine-unit"]);
    // Where it runs: three choices, each with what it means; only the one that was changed is sent.
    const picks = [...row("juniper-inbox").querySelectorAll<HTMLInputElement>("[data-routine-thread] input")];
    expect(picks.map((x) => [x.value, x.checked])).toEqual([["main", false], ["fork", false], ["new", true]]);
    expect(row("juniper-inbox").querySelector("[data-routine-thread]")!.textContent).toContain("In the chatWakes Juniper in your conversation, as a message would.");
    await click(picks[0]!);
    await click(row("juniper-inbox").querySelector("[data-routine-save]"));
    await until(() => row("juniper-inbox").querySelector("[data-routine-form]") === null);
    expect(callsOf(e, "routine.edit").at(-1)).toEqual({ bot: "juniper", id: "juniper-inbox", patch: { thread: "main" } });
    r.unmount();
  });
});

describe("a routine a plugin's trigger starts", () => {
  test("shows what it waits for in the plugin's own fields, and sends only what was changed", async () => {
    const { e, engine } = await setup({ routineTriggers: { "juniper-inbox": {
      type: "gmail", title: "When a mail comes in Gmail", fields: { from: "anna@example.com", every: "15m" },
      form: [{ key: "from", title: "From", required: true, example: "anna@example.com" }, { key: "subject", title: "Words in the subject" }, { key: "every", title: "Looks every", max: 20 }],
    } } });
    const r = render(h(SidePanel, { bot: engine.view().bots.find((b) => b.id === "juniper")!, onClose: () => {} }));
    await until(() => r.container.querySelectorAll("[data-routine]").length === 5);
    await click(r.container.querySelector("[data-panel-tab=routines] [role=tab]"));
    const row = () => r.container.querySelector("[data-routine=juniper-inbox]")!, field = (key: string) => row().querySelector<HTMLInputElement>(`[data-routine-field=${key}]`)!;
    const type = (key: string, value: string) => act(async () => { fireEvent.change(field(key), { target: { value } }); });
    await click(row().querySelector("[data-routine-edit]"));
    await until(() => row().querySelector("[data-routine-trigger=gmail]") !== null);
    expect(row().querySelector("[data-routine-trigger] legend")!.textContent).toBe("When a mail comes in Gmail");
    expect([...row().querySelectorAll<HTMLInputElement>("[data-routine-field]")].map((x) => [x.closest("label")!.textContent, x.value])).toEqual([["From", "anna@example.com"], ["Words in the subject", ""], ["Looks every", "15m"]]);
    // What it can't be without can't be emptied; an example says that it is one.
    await type("from", "");
    expect(field("from").placeholder).toBe("For example, anna@example.com");
    expect(row().querySelector<HTMLButtonElement>("[data-routine-save]")!.disabled).toBe(true);
    await type("from", "anna@example.com");
    // The plugin's why stands beside it, and the form stays.
    await type("every", "1m");
    await click(row().querySelector("[data-routine-save]"));
    await until(() => row().querySelector("[data-routine-said]") !== null);
    expect(row().querySelector("[data-routine-said]")!.textContent).toContain("at the closest");
    await type("every", "");
    await type("subject", "parcel");
    await click(row().querySelector("[data-routine-save]"));
    await until(() => row().querySelector("[data-routine-form]") === null);
    expect(callsOf(e, "routine.edit").at(-1)).toEqual({ bot: "juniper", id: "juniper-inbox", patch: { trigger: { type: "gmail", fields: { subject: "parcel", every: "" } } } });
    r.unmount();
  });
});

describe("a routine that waits for somebody by an id", () => {
  test("shows the name; another field changed leaves whom it waits for alone, and a name that is written goes as it is", async () => {
    const { e, engine } = await setup({ routineTriggers: { "juniper-inbox": {
      type: "slack", title: "When a Slack message comes", fields: { in: "U0ANNA00001" }, names: { in: "Anna Example" }, note: "Slack tells MOSS at once when a message comes.",
      form: [{ key: "in", title: "Channel or person", required: true }, { key: "words", title: "With the words" }],
    } } });
    const r = render(h(SidePanel, { bot: engine.view().bots.find((b) => b.id === "juniper")!, onClose: () => {} }));
    await until(() => r.container.querySelectorAll("[data-routine]").length === 5);
    await click(r.container.querySelector("[data-panel-tab=routines] [role=tab]"));
    const row = () => r.container.querySelector("[data-routine=juniper-inbox]")!, field = (key: string) => row().querySelector<HTMLInputElement>(`[data-routine-field=${key}]`)!;
    const type = (key: string, value: string) => act(async () => { fireEvent.change(field(key), { target: { value } }); });
    const saves = async (key: string, value: string) => {
      await click(row().querySelector("[data-routine-edit]"));
      await until(() => row().querySelector("[data-routine-trigger=slack]") !== null);
      expect(field("in").value).toBe("Anna Example");
      expect(row().querySelector("[data-routine-note]")!.textContent).toBe("Slack tells MOSS at once when a message comes.");
      await type(key, value);
      await click(row().querySelector("[data-routine-save]"));
      await until(() => row().querySelector("[data-routine-form]") === null);
      return (callsOf(e, "routine.edit").at(-1) as { patch: unknown }).patch;
    };
    expect(await saves("words", "parcel")).toEqual({ trigger: { type: "slack", fields: { words: "parcel" } } });
    expect(await saves("in", "Ben Sample")).toEqual({ trigger: { type: "slack", fields: { in: "Ben Sample" } } });
    r.unmount();
  });
});

describe("a routine a call of its web address starts", () => {
  test("shows the address; with its key it goes to the clipboard alone, and a key that was given is replaced only after a question", async () => {
    clip.length = 0;
    const url = "https://hooks.example.com/t0sample/juniper-inbox";
    const { e, engine } = await setup({ routineHooks: { "juniper-inbox": { url } } });
    const r = render(h(SidePanel, { bot: engine.view().bots.find((b) => b.id === "juniper")!, onClose: () => {} }));
    await until(() => r.container.querySelectorAll("[data-routine]").length === 5);
    await click(r.container.querySelector("[data-panel-tab=routines] [role=tab]"));
    const row = () => r.container.querySelector("[data-routine=juniper-inbox]")!, find = (key: string) => row().querySelector<HTMLElement>(`[data-routine-${key}]`);
    await click(find("edit"));
    await until(() => find("address") !== null);
    expect([find("address")!.textContent, find("webhook")!.querySelector("input"), find("webhook")!.textContent!.includes("Whoever has this address")]).toEqual([url, null, true]);
    // The first key: no question.
    await click(find("key-copy"));
    await until(() => clip.length === 1);
    expect(clip).toEqual([`${url}?key=made-up-1`]);
    // It was given: another one ends it, so that is asked, and Cancel keeps it.
    await click(find("key-copy"));
    expect(find("webhook")!.textContent).toContain("An address you copied earlier stops working.");
    await click(find("key-no"));
    expect([clip.length, callsOf(e, "routine.webhookKey")]).toEqual([1, [{ id: "juniper-inbox" }]]);
    await click(find("key-copy"));
    await click(find("key-yes"));
    await until(() => clip.length === 2);
    expect([clip[1], callsOf(e, "routine.webhookKey").at(-1)]).toEqual([`${url}?key=made-up-2`, { id: "juniper-inbox", rotate: true }]);
    // The page never had a key, and opened again it knows that one was given.
    expect(r.container.innerHTML).not.toContain("made-up");
    await click(find("cancel"));
    await click(find("edit"));
    await until(() => find("key-copy") !== null);
    await click(find("key-copy"));
    expect(find("key-yes")).not.toBeNull();
    r.unmount();
  });
  test("without an address there is the sentence why, and nothing to press", async () => {
    const { engine } = await setup({ routineHooks: { "juniper-inbox": {} } });
    const r = render(h(SidePanel, { bot: engine.view().bots.find((b) => b.id === "juniper")!, onClose: () => {} }));
    await until(() => r.container.querySelectorAll("[data-routine]").length === 5);
    await click(r.container.querySelector("[data-panel-tab=routines] [role=tab]"));
    await click(r.container.querySelector("[data-routine=juniper-inbox] [data-routine-edit]"));
    await until(() => r.container.querySelector("[data-routine-webhook]") !== null);
    const field = r.container.querySelector("[data-routine-webhook]")!;
    expect([field.textContent!.includes("It has no address yet."), field.querySelectorAll("button, code").length]).toEqual([true, 0]);
    r.unmount();
  });
});

describe("a bot's memory", () => {
  test("Settings shows the bot's memory files as the engine serves them, and a file's text as text, read only", async () => {
    const { e, engine } = await setup();
    const r = render(h(SettingsPage, { bots: engine.view().bots, bot: "juniper" }));
    await botTab(r, "memory");
    await until(() => r.container.querySelectorAll("[data-memory-file]").length === 2);
    expect([...r.container.querySelectorAll("[data-memory-file]")].map((x) => x.getAttribute("data-memory-file"))).toEqual(["MEMORY.md", "trips.md"]);
    await click(r.container.querySelector("[data-memory-file=\"MEMORY.md\"] button"));
    await until(() => r.container.querySelector("[data-memory-text]") !== null);
    expect(callsOf(e, "memory.read")).toEqual([{ bot: "juniper", path: "MEMORY.md" }]);
    const text = r.container.querySelector("[data-memory-text]")!;
    expect(text.textContent).toContain("<b>not markup</b>");
    expect(text.querySelector("b")).toBeNull();
    // Read only: nothing in the memory card edits.
    const card = r.container.querySelector("#memory, [data-card=memory]") ?? text.closest("section, div")!;
    expect(card.querySelectorAll("textarea, input, [contenteditable]").length).toBe(0);
    r.unmount();
    // A bot with none says so.
    const k = render(h(SettingsPage, { bots: engine.view().bots, bot: "kite" }));
    await botTab(k, "memory");
    await until(() => k.container.querySelector("[data-memory-empty]") !== null);
    k.unmount();
  });
});

describe("making a bot", () => {
  test("the model chosen at setup is selected even when it isn't first in the provider's list", async () => {
    const { engine } = await setup();
    const view = { ...engine.view(), setup: { ready: true, dismissed: true, providers: ["anthropic"], missing: [], default: { model: "anthropic/claude-haiku", source: "chosen" as const } } };
    const r = render(h(BotList, { view, page: { page: "plugins" }, onPage: () => {} }));
    await click(r.container.querySelector('[aria-label="New bot"]'));
    await until(() => r.container.querySelector("[data-new-bot-model]") !== null);
    expect(r.container.querySelector<HTMLSelectElement>("[data-new-bot-model]")!.value).toBe("anthropic/claude-haiku");
    r.unmount();
  });

  test("the new bot previews all materials and saves Glass", async () => {
    const { e, engine } = await setup();
    const r = render(h(BotList, { view: engine.view(), page: { page: "plugins" }, onPage: () => {} }));
    await click(r.container.querySelector('[aria-label="New bot"]'));
    await until(() => r.container.querySelector("[data-new-bot-model]") !== null);
    await act(async () => { fireEvent.change(r.container.querySelector(".new-bot input")!, { target: { value: "Wren" } }); });
    expect(r.container.querySelectorAll('.bot-materials canvas[data-face="Wren"]').length).toBe(5);
    expect(r.container.querySelector("[data-material=flat]")!.getAttribute("aria-pressed")).toBe("true");
    await click(r.container.querySelector("[data-material=glass]"));
    expect(r.container.querySelector(".new-bot > canvas")!.getAttribute("data-material-fill")).toBe("glass");
    await click(r.container.querySelector("[data-make-bot]"));
    await until(() => callsOf(e, "bot.create").length === 1);
    expect(callsOf(e, "bot.create")[0]).toMatchObject({ name: "Wren", face: { material: "glass" } });
    r.unmount();
  });

  test("the + flow offers only the models the person has set up, and the bot is made with the one chosen", async () => {
    const { e, engine } = await setup();
    const r = render(h(BotList, { view: engine.view(), page: { page: "plugins" }, onPage: () => {} }));
    await click(r.container.querySelector("button[aria-label=\"New bot\"]"));
    await until(() => r.container.querySelector("[data-new-bot-model]") !== null);
    const pick = r.container.querySelector("[data-new-bot-model]") as HTMLSelectElement;
    expect([...pick.options].map((o) => o.value)).toEqual(["anthropic/claude-sonnet", "anthropic/claude-haiku"]);
    expect(pick.value).toBe("anthropic/claude-sonnet");
    await act(async () => { fireEvent.change(pick, { target: { value: "anthropic/claude-haiku" } }); });
    await act(async () => { fireEvent.change(r.container.querySelector("input[aria-label=\"The new bot's name\"]")!, { target: { value: "Wren" } }); });
    await click(r.container.querySelector("[data-make-bot]"));
    await until(() => callsOf(e, "bot.create").length === 1);
    expect(callsOf(e, "bot.create")[0]).toEqual({ name: "Wren", model: "anthropic/claude-haiku" });
    r.unmount();
  });

  test("what the new bot should do is said while making it: it is optional, Enter starts a new line in it, and the words are the bot's instructions", async () => {
    const { e, engine } = await setup();
    const r = render(h(BotList, { view: engine.view(), page: { page: "plugins" }, onPage: () => {} }));
    const open = async () => {
      await click(r.container.querySelector("button[aria-label=\"New bot\"]"));
      await until(() => r.container.querySelector("[data-new-bot-model]") !== null);
      return r.container.querySelector("textarea[aria-label=\"What should it do?\"]") as HTMLTextAreaElement;
    };
    const task = await open();
    expect(r.container.querySelector(".new-bot")!.textContent).toContain("Optional.");
    await act(async () => { fireEvent.change(r.container.querySelector("input[aria-label=\"The new bot's name\"]")!, { target: { value: "Cook" } }); });
    await act(async () => { fireEvent.change(task, { target: { value: "  Plan our meals.\nWe don't eat fish.\n" } }); });
    await act(async () => { fireEvent.keyDown(task, { key: "Enter" }); });
    expect(callsOf(e, "bot.create")).toEqual([]);
    await click(r.container.querySelector("[data-make-bot]"));
    await until(() => callsOf(e, "bot.create").length === 1);
    expect(callsOf(e, "bot.create")[0]).toMatchObject({ name: "Cook", instructions: "Plan our meals.\nWe don't eat fish." });
    // The next one starts empty.
    await until(() => r.container.querySelector(".new-bot") === null);
    expect((await open()).value).toBe("");
    r.unmount();
  });
});

describe("who runs the bots, in the person's menu", () => {
  test("here and elsewhere one quiet line; unreachable paused, said on the person's button too, with the question mark saying the bots carry on when it is back", async () => {
    const { engine } = await setup();
    const base = engine.view();
    const open = async (botsRun: typeof base.botsRun) => {
      const r = render(h(BotList, { view: { ...base, ...(botsRun !== undefined ? { botsRun } : {}) }, page: { page: "plugins" }, onPage: () => {} }));
      expect(r.container.querySelector("[data-bots-run]")).toBeNull();
      await click(r.container.querySelector("[data-person]"));
      return r;
    };
    const here = await open(undefined);
    expect(here.container.querySelector("[data-bots-run]")?.textContent).toContain("Running on Studio");
    here.unmount();
    const running = await open({ state: "running", name: "Laptop" });
    expect(running.container.querySelector("[data-bots-run='running']")?.textContent).toContain("Running on Laptop");
    expect(running.container.querySelector("[data-bots-run] [data-help-mark]")).toBeNull();
    expect(running.container.querySelector("[data-paused-mark]")).toBeNull();
    running.unmount();
    const paused = await open({ state: "paused", name: "Laptop" });
    expect(paused.container.querySelector("[data-paused-mark]")).not.toBeNull();
    expect(paused.container.querySelector("[data-person]")?.getAttribute("aria-label")).toContain("Paused: can't reach Laptop");
    const line = paused.container.querySelector("[data-bots-run='paused']")!;
    expect(line.textContent).toContain("Paused: can't reach Laptop");
    const mark = line.querySelector("[data-help-mark] button") as HTMLElement;
    expect(mark).toBeTruthy();
    await act(async () => { fireEvent.click(mark); });
    const tip = paused.container.querySelector("[data-help-text]")?.textContent ?? "";
    expect(tip).toContain("carry on here as soon as Laptop is back");
    expect(tip).toContain("moss device main set");
    paused.unmount();
  });
});

// ---- A bot's settings are its own panel, not a Settings section (the owner, 2026-12-16) ----

const { settingsPlace } = await import("../src/window/settings/SettingsPage");
describe("a bot's own settings panel", () => {
  test("every old link into Settings still lands on its tab, with its row", () => {
    const rows: [string | undefined, ReturnType<typeof settingsPlace>][] = [
      [undefined, { section: "account" }],
      ["general", { section: "account" }],
      ["setup", { section: "account" }],
      ["sandbox", { section: "account" }],
      ["erase", { section: "account" }],
      ["keys", { section: "keys" }],
      ["sign-ins", { section: "keys" }],
      ["keys/moss/model-anthropic#0", { section: "keys", item: "moss/model-anthropic#0" }],
      ["levels/Laptop", { section: "levels", item: "Laptop" }],
      ["level", { section: "levels" }],
      ["relay", { section: "devices" }],
      ["opensky/opensky:foreground", { section: "opensky", item: "opensky:foreground" }],
      ["screen", { section: "devices" }],
      ["pairing", { section: "devices" }],
      ["archived", { section: "archived" }],
      ["library", { section: "library" }],
      ["bot:juniper", { bot: "juniper" }],
      ["nothing-like-this", { section: "account" }],
    ];
    for (const [where, place] of rows) expect([where, settingsPlace(where)]).toEqual([where, place]);
  });

  test("a secondary click on a bot's row opens its menu: its look first, then its settings; Escape closes it and gives the row back its focus", async () => {
    const { engine } = await setup();
    const asked: string[] = [], looks: string[] = [];
    const r = render(h(BotList, { view: engine.view(), page: { page: "plugins" }, onPage: () => {}, onBotSettings: (b: string) => asked.push(b), onCustomize: (b: string) => looks.push(b) }));
    const row = r.container.querySelector("[data-bot-row=juniper]") as HTMLElement;
    expect(row.getAttribute("aria-haspopup")).toBe("menu");
    await act(async () => { fireEvent.contextMenu(row, { clientX: 40, clientY: 60 }); });
    const menu = r.container.querySelector("[data-bot-menu=juniper]")!;
    expect(menu.getAttribute("role")).toBe("menu");
    expect([...menu.querySelectorAll("[role=menuitem]")].map((b) => b.textContent)).toEqual(["Customize", "Juniper's settings", "Open conversation", "Pin"]);
    await act(async () => { fireEvent.keyDown(menu, { key: "Escape" }); });
    expect(r.container.querySelector("[data-bot-menu]")).toBeNull();
    expect(document.activeElement).toBe(row);
    // By the keyboard: Shift+F10 on the row, then its first item.
    await act(async () => { fireEvent.keyDown(row, { key: "F10", shiftKey: true }); });
    expect(document.activeElement?.textContent).toBe("Customize");
    await click(document.activeElement as HTMLElement);
    expect([looks, asked]).toEqual([["juniper"], []]);
    expect(r.container.querySelector("[data-bot-menu]")).toBeNull();
    await act(async () => { fireEvent.keyDown(row, { key: "F10", shiftKey: true }); });
    await click(r.container.querySelector("[data-bot-menu=juniper] [data-bot-menu-settings]"));
    expect(asked).toEqual(["juniper"]);
    expect(r.container.querySelector("[data-bot-menu]")).toBeNull();
    r.unmount();
  });

  test("the top of a conversation leads to the bot's look, and the settings panel draws the bot's page and closes on Escape", async () => {
    const { engine } = await setup();
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    let opened = 0;
    const c = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {}, onSettings: () => {}, onCustomize: () => { opened++; } }));
    const name = c.container.querySelector<HTMLButtonElement>(".conversation__capsule")!;
    expect(name.getAttribute("aria-label")).toBe("Customize Juniper");
    await click(name);
    expect(opened).toBe(1);
    c.unmount();
    let closed = 0;
    const p = render(h(BotPanel, { bot, onClose: () => { closed++; } }));
    const panel = p.container.querySelector("[data-bot-panel=juniper]")!;
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.getAttribute("aria-label") ?? panel.textContent).toContain("Juniper's settings");
    await until(() => p.container.querySelector("[data-bot-page=juniper] [data-model-picker]") !== null);
    await act(async () => { fireEvent.keyDown(panel, { key: "Escape" }); });
    expect(closed).toBe(1);
    p.unmount();
  });

  /** The panel over the fake engine, its plugins' rows as given (none: the engine's own, MOSS Voice). */
  const panelWith = async (rows?: BotSetting[], tab?: string) => {
    const { engine, bridge } = await setup();
    if (rows !== undefined) {
      const over: Partial<MossBridge> = { botSettings: async () => rows };
      (window as unknown as { moss: MossBridge }).moss = new Proxy(bridge, { get: (t, k: string) => (k in over ? over[k as keyof MossBridge] : t[k as keyof MossBridge]) });
    }
    const bot = engine.view().bots.find((b) => b.id === "juniper")!;
    const r = render(h(BotPanel, { bot, onClose: () => {}, ...(tab !== undefined ? { tab } : {}) }));
    await until(() => r.container.querySelector("[data-bot-page=juniper]") !== null);
    return { r, bot };
  };
  const tabsOf = (r: { container: HTMLElement }) => [...r.container.querySelectorAll<HTMLElement>("[data-bot-panel] [role=tab]")];

  test("the tabs as Settings draws them: MOSS's own tabs, then a thin line and one tab per plugin with the plugin's mark", async () => {
    const { r } = await panelWith();
    await until(() => tabsOf(r).length === 8);
    const tabs = tabsOf(r);
    expect(tabs.map((t) => t.getAttribute("data-section"))).toEqual(["model", "visual-answers", "routines", "local-network", "instructions", "memory", "archive", "plugin:moss/voice"]);
    expect(tabs.slice(0, 7).map((t) => t.textContent)).toEqual(["Model", "Visual answers", "Routines", "Local network", "Instructions", "Memory", "Archive and delete"]);
    // Settings' own list: the same classes, a list of tabs for assistive tech, the line under MOSS's last tab only.
    const list = r.container.querySelector("[data-bot-panel] [role=tablist]")!;
    expect(list.classList.contains("cl-settings__sections")).toBe(true);
    expect(list.getAttribute("aria-orientation")).toBe("vertical");
    expect(tabs.every((t) => t.classList.contains("cl-settings__section") && t.querySelector("svg.cl-settings-icon") !== null)).toBe(true);
    expect([...list.querySelectorAll("li[data-group-end]")].map((li) => li.querySelector("[role=tab]")!.getAttribute("data-section"))).toEqual(["archive"]);
    expect(r.container.querySelector("[data-bot-panel]")!.classList.contains("cl-settings")).toBe(true);
    // The model is open; "Changes apply" is behind the title's question mark, not a line.
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    const page = r.container.querySelector("[data-bot-panel] [role=tabpanel]")!;
    expect(page.getAttribute("aria-label")).toBe("Model");
    expect(page.textContent).not.toContain("next turn");
    fireEvent.focus(page.querySelector(".cl-settings__page-title [data-help-mark] button")!);
    expect(page.querySelector(".cl-settings__page-title")!.textContent).toContain("Changes apply from Juniper's next turn.");
    r.unmount();
  });

  test("with no plugin that has a setting for the bot, there is no line and no second group", async () => {
    const { r } = await panelWith([]);
    await settle(100);
    expect(tabsOf(r).map((t) => t.getAttribute("data-section"))).toEqual(["model", "visual-answers", "routines", "local-network", "instructions", "memory", "archive"]);
    expect(r.container.querySelectorAll("[data-bot-panel] li[data-group-end]").length).toBe(0);
    expect(r.container.textContent).not.toContain("No plugin has a setting");
    r.unmount();
  });

  test("every open starts on the model, never on the tab last used; an open that names a tab starts there", async () => {
    const { r } = await panelWith();
    await botTab(r, "memory");
    r.unmount();
    const again = await panelWith();
    expect(again.r.container.querySelector("[data-bot-page]")!.getAttribute("data-bot-tab")).toBe("model");
    expect(tabsOf(again.r).find((t) => t.getAttribute("aria-selected") === "true")?.getAttribute("data-section")).toBe("model");
    again.r.unmount();
    const words = await panelWith(undefined, "instructions");
    await until(() => words.r.container.querySelector("[data-instructions-text]") !== null);
    expect(words.r.container.querySelector("[data-bot-page]")!.getAttribute("data-bot-tab")).toBe("instructions");
    words.r.unmount();
    // A plugin's tab, asked for before the plugins' rows are read, opens once they are.
    const voice = await panelWith(undefined, "plugin:moss/voice");
    await until(() => voice.r.container.querySelector("[data-plugin-settings=\"moss/voice\"]") !== null);
    voice.r.unmount();
  });

  test("the keyboard: only the open tab is in the Tab order; the arrow keys, Home and End move to a tab and open it", async () => {
    const { r } = await panelWith();
    await until(() => tabsOf(r).length === 8);
    expect(tabsOf(r).map((t) => t.tabIndex)).toEqual([0, -1, -1, -1, -1, -1, -1, -1]);
    tabsOf(r)[0]!.focus();
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" }); });
    await until(() => r.container.querySelector("[data-bot-page][data-bot-tab=visual-answers]") !== null);
    expect(document.activeElement?.getAttribute("data-section")).toBe("visual-answers");
    expect(tabsOf(r).map((t) => t.tabIndex)).toEqual([-1, 0, -1, -1, -1, -1, -1, -1]);
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: "End" }); });
    await until(() => r.container.querySelector("[data-bot-page][data-bot-tab=\"plugin:moss/voice\"]") !== null);
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" }); });
    await until(() => r.container.querySelector("[data-bot-page][data-bot-tab=model]") !== null);
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" }); });
    await until(() => r.container.querySelector("[data-bot-page][data-bot-tab=\"plugin:moss/voice\"]") !== null);
    r.unmount();
  });

  test("a face nobody pinned shows the traits the name gives it as selected, the same as pinned ones; a press pins that one trait", async () => {
    const { makeBot } = await import("@waifucave/moss-plugin-sdk/ui/faces");
    const { e, engine, bridge } = await setup();
    let rec: { id: string; name: string; face?: Record<string, string>; instructionsBytes: number } = { id: "juniper", name: "Juniper", instructionsBytes: 0 };
    const over: Partial<MossBridge> = { botRecord: async () => rec as never };
    (window as unknown as { moss: MossBridge }).moss = new Proxy(bridge, { get: (t, k: string) => (k in over ? over[k as keyof MossBridge] : t[k as keyof MossBridge]) });
    const r = lookAt(engine);
    await until(() => r.container.querySelector("[data-bot-look=juniper] [data-shape]") !== null);
    const made = makeBot("Juniper");
    const checked = (group: string, attr: string) => [...r.container.querySelectorAll(`[role=radiogroup][aria-label=${group}] [aria-checked=true]`)].map((b) => b.getAttribute(attr));
    expect(checked("Shape", "data-shape")).toEqual([made.shape]);
    expect(checked("Colour", "data-color")).toEqual([made.colorName]);
    expect(checked("Eyes", "data-eyes")).toEqual([made.eye.kind]);
    expect(checked("Temper", "data-temper")).toEqual([made.temper]);
    expect(r.container.querySelector(`[data-shape=${made.shape}]`)!.className).toContain("is-on");
    const other = (["ball", "gem"] as const).find((x) => x !== made.shape)!;
    // The one already selected: nothing is saved.
    await act(async () => { fireEvent.click(r.container.querySelector(`[data-shape=${made.shape}]`)!); });
    await act(async () => { fireEvent.click(r.container.querySelector(`[data-temper=${made.temper}]`)!); });
    expect(callsOf(e, "bot.edit")).toEqual([]);
    await act(async () => { fireEvent.click(r.container.querySelector(`[data-shape=${other}]`)!); });
    await until(() => callsOf(e, "bot.edit").length === 1);
    // The bot's whole look goes with the change (the engine keeps all of it), the one trait changed.
    expect(callsOf(e, "bot.edit")[0]).toEqual({ id: "juniper", patch: { face: { shape: other, color: made.colorName, eyes: made.eye.kind, temper: made.temper, seed: made.hash } } });
    // Pinned: shown the same way.
    rec = { ...rec, face: { shape: other } };
    r.unmount();
    const again = lookAt(engine);
    await until(() => again.container.querySelector(`[data-shape=${other}][aria-checked=true]`) !== null);
    again.unmount();
  });

  test("a face is drawn from the seed its record keeps, the same before and after a rename; a face without one draws from its name", async () => {
    const { Face } = await import("../src/window/faces/Face");
    const { makeBot } = await import("@waifucave/moss-plugin-sdk/ui/faces");
    const seed = makeBot("Nova").hash;
    const look = { shape: "ball", color: "sky", eyes: "round", temper: "steady", seed } as const;
    const seedOf = (r: ReturnType<typeof render>) => r.container.querySelector("canvas[data-face]")!.getAttribute("data-face-seed");
    const before = render(h(Face, { name: "Nova", face: look, mood: "idle", size: 34 }));
    const after = render(h(Face, { name: "Orbit", face: look, mood: "idle", size: 34 }));
    expect(seedOf(before)).toBe(String(seed));
    expect(seedOf(after)).toBe(String(seed));
    const plain = render(h(Face, { name: "Nova", face: { shape: "ball" }, mood: "idle", size: 34 }));
    expect(plain.container.querySelector("canvas[data-face]")!.hasAttribute("data-face-seed")).toBe(false);
    for (const r of [before, after, plain]) r.unmount();
  });

  test("a draft of the instructions is kept across a visit to another tab", async () => {
    const { r } = await panelWith();
    await botTab(r, "instructions");
    await until(() => r.container.querySelector("[data-instructions-text]") !== null);
    await act(async () => { fireEvent.change(r.container.querySelector("[data-instructions-text]")!, { target: { value: "A draft not saved yet." } }); });
    await botTab(r, "model");
    await botTab(r, "instructions");
    expect((r.container.querySelector("[data-instructions-text]") as HTMLTextAreaElement).value).toBe("A draft not saved yet.");
    r.unmount();
  });
});
