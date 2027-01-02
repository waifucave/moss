// Settings on the runtime: MOSS's own settings from the core and the plugin API, every change through them.
import { bridgeCalls, computerView, deviceView, fakeApi, fakeCore, pluginDetail, pluginSummary, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { EntryComponent } from "../client/local";
import type { PluginDetail, PluginSummary } from "@waifucave/moss-plugin-sdk";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NOT_AVAILABLE_YET as PROTOCOL_REASON } from "@waifucave/moss-plugin-sdk";
import { BOT_CODE_WORDS, NOT_AVAILABLE_YET, okWords, SettingsEntry } from "../client/entry";
import { BOT_CODE_LINE } from "@waifucave/moss-plugin-sdk";
import { PAIRING_REMOVALS, S } from "../client/strings";

/** A running plugin's UI as `plugin.ui` lists it: its themes and string tables, the rest left plain. */
const uiPluginView = (pluginId: string, themes: { id: string; file: string }[] = [], locales: { lang: string; file: string }[] = []) =>
  ({ pluginId, name: pluginId, treeHash: "sha256-test", layer: pluginId.split("/")[0]!, assetBase: `moss-asset://${pluginId}/`, ui: [] as Record<string, unknown>[], themes, locales, bots: "all" as const });


afterEach(cleanup);

const summary = (id: string, name: string, extra: Partial<PluginSummary> = {}): PluginSummary => pluginSummary(id, name, extra);
const PLUGINS = [
  summary("moss", "MOSS"),
  summary("weather-routine", "Weather routine", { state: "found", enabled: false, source: "index" }),
  summary("story-mode", "Story mode", { state: "stopped", reason: "Stopped after three crashes in two minutes", source: "local" }),
  // MOSS's own plugin this build can't run yet: the registry keeps its switch on, and it is off with the reason.
  summary("moss/forwarder", "waifucave forwarder", { state: "off", enabled: true, reason: NOT_AVAILABLE_YET }),
];
const detail = (p: PluginSummary, capabilities: string[], networkHosts: string[] = []): PluginDetail => pluginDetail(p, { capabilities, networkHosts });

let uiSetFails = false;
let setEnabledFails = false;
let setupFails = false;
let uiAppearance: "light" | "dark" | "system" | undefined;
let relayNow: { mode: "n0" | "off" | "custom"; url?: string } = { mode: "n0" };
let relaySetFails = false;
/** The Windows sandbox's state as the engine answers it; undefined: an engine that has no answer. */
let sandboxNow: Record<string, unknown> | undefined;
const sandboxCalls: string[] = [];
let terminalNow: { available: boolean; on: boolean; say: string } | undefined;
const terminalSets: boolean[] = [];
/** MOSS Screen's two macOS grants as the engine answers them (`screen.permissions`); undefined: an engine that has no answer. `screen.ask` gives `afterAsk`. */
let screenNow: { available: boolean; reason?: string; screenRecording: boolean; accessibility: boolean; os?: "windows" | "linux"; session?: "x11" | "wayland"; limited?: true } | undefined;
let screenAfterAsk: typeof screenNow;
const screenCalls: string[] = [];
/** The account as `account.status` answers it, and what `account.signIn` does next (a refusal's sentence, or the page main opens). */
let accountNow: { signedIn: boolean; provider?: string; user?: { id: string; name?: string } } = { signedIn: true, provider: "email", user: { id: "u1", name: "Sam" } };
let signInRefusal: string | undefined;

/** The first list the last mount drew, before anything has answered. */
let firstList: string[] = [];
const tabsNow = () => [...document.querySelectorAll("button.cl-settings__section")].map((b) => b.textContent!);
async function mount(params: { section?: string; item?: string } = {}, extra: { component?: EntryComponent; holdList?: Promise<void>; phoneAlerts?: boolean; holdReads?: Promise<void>; holdOwner?: Promise<void>; olderEngine?: boolean; botsRun?: { heldBy: { kind: string; computer?: string }; paused: boolean }; seed?: Record<string, unknown>; timers?: { waitMs?: number; pollMs?: number }; account?: typeof accountNow; refuse?: string; keys?: boolean; holdKeys?: Promise<void>; tools?: unknown; computers?: ReturnType<typeof computerView>[]; devices?: ReturnType<typeof deviceView>[] } = {}) {
  uiAppearance = undefined;
  accountNow = extra.account ?? { signedIn: true, provider: "email", user: { id: "u1", name: "Sam" } };
  signInRefusal = extra.refuse;
  relayNow = { mode: "n0" };
  relaySetFails = false;
  const notices = fakeApi({ settings: { ...extra.seed } });
  const core = fakeCore({
    "settings.list": async () => {
      if (extra.holdList) await extra.holdList;
      return { computers: [{ computer: "Studio", self: true, entries: [
        { id: "plugin:moss/shell.appearance.shard", title: "Shard", change: "yes", value: "session-5" },
        { id: "computer.level", title: "Studio's level", kind: "choice", change: "confirm", value: "ask-risky" },
        { id: "coding.startLevel", section: "levels", title: "New coding sessions start at", apps: ["moss-code"], kind: "choice", change: "confirm", value: "ask", choices: [
          { value: "read-only", title: "Read only" }, { value: "ask", title: "Ask before every action" }, { value: "ask-risky", title: "Ask before risky actions" },
          { value: "accept-edits", title: "Ask before risky actions, edits allowed" }, { value: "automatic", title: "Fully automatic" },
        ] },
        ...(extra.phoneAlerts ? [{ id: "push.enabled", title: "Phone notifications", change: "yes", value: false }] : []),
        ...(extra.holdList ? [{ id: "coding.toolType", title: "Tool type", change: "yes", value: "normal", choices: [{ value: "normal", title: "Normal" }] }] : []),
      ] }], botsRun: extra.botsRun };
    },
    "settings.set": ({ value }) => ({ applied: true, entry: { value } }),
    "plugin.settings.get": async ({ id }) => {
      if (id !== "moss/notifications") throw new Error("unknown plugin");
      const settings = Array.from(notices.stored, ([key, value]) => ({ key, value }));
      await extra.holdReads;
      return { settings };
    },
    "plugin.settings.set": async ({ id, key, value }) => {
      if (id !== "moss/notifications") throw new Error("unknown plugin");
      await notices.settings.set(key, value);
      return { applied: true };
    },
    "plugin.list": () => ({ plugins: [...PLUGINS, summary("moss/notifications", "Desktop", { labels: ["Notifier"] })] }),
    // The engine names the notifier that is active; an older one lists none, and the page finds it by its manifest.
    "point.active.list": async () => {
      await extra.holdOwner;
      return { points: extra.olderEngine ? [] : [{ point: "desktop.notifier", title: { en: "Desktop notifications" }, fillers: [], active: { pluginId: "moss/notifications" } }] };
    },
    "plugin.get": ({ id }) => id === "moss/notifications"
      ? { plugin: { ...detail(summary(id, "Desktop"), []), manifest: { contributes: { notifiers: [{ id: "desktop" }] } } } }
      : ({ plugin: detail(PLUGINS.find((p) => p.id === id)!, id === "weather-routine" ? ["notify", "network:api.weather.example"] : ["conversation.read", "call:moss"], id === "weather-routine" ? ["api.weather.example"] : []) }),
    "plugin.setEnabled": () => { if (setEnabledFails) throw new Error("the plugin couldn't be switched"); return { applied: true }; },
    "plugin.logs": () => ({ lines: ["14:05 started", "14:06 TypeError: scene"] }),
    "plugin.ui": () => ({ plugins: [uiPluginView("moss/base-theme", [{ id: "base", file: "base.css" }], []), uiPluginView("midnight", [{ id: "night", file: "night.css" }], [{ lang: "de", file: "de.json" }])] }),
    "account.status": () => accountNow,
    "account.signIn": () => { if (signInRefusal !== undefined) throw new Error(signInRefusal); return { opened: true }; },
    "account.signOut": () => { accountNow = { signedIn: false }; return { ok: true }; },
    "ui.settings": () => ({ picks: [], lists: [], language: "en-US", globalTheme: "midnight#night", ...(uiAppearance === undefined ? {} : { appearance: uiAppearance }) }),
    "ui.set": (p) => { if (uiSetFails) throw new Error("refused"); const a = (p as { patch?: { appearance?: "light" | "dark" | "system" } }).patch?.appearance; if (a) uiAppearance = a; return { applied: true }; },
    "computer.setLevel": () => ({ applied: false, card: "card-1" }),
    "device.revoke": () => ({ applied: false, card: "card-2" }),
    "main.set": () => ({ applied: false, card: "card-3" }),
    "device.list": () => ({ devices: [], removedHere: [{ id: "d9", name: "Old laptop", kind: "desktop", runsCore: true, online: false, isThis: false, isMain: false, addedAt: 1 }], unconfirmed: [{ id: "d10", name: "Odd laptop", kind: "desktop", runsCore: false, online: false, isThis: false, isMain: false, addedAt: 1 }] }),
    "device.addBack": () => ({ applied: false, card: "card-7" }),
    "device.pair.begin": () => ({ pairingId: "p1", code: "KQ7-M2P", qr: "clover-pair:1:abcdefghij", expiresAt: Date.now() + 9 * 60_000 }),
    // The joining Settings page gets the comparison in its own result, never from an event.
    "device.pair.join": () => ({ pairingId: "p2", peerName: "Studio", words: ["amber", "river", "lantern", "moss"], expiresAt: 0 }),
    "device.pair.confirm": () => ({ applied: false, card: "card-4" }),
    "device.pair.cancel": () => ({ ok: true }),
    "device.relay.get": () => relayNow,
    "device.relay.set": (p) => { if (relaySetFails) throw new Error("refused"); relayNow = p as typeof relayNow; return relayNow; },
    "settings.openFile": () => { if (setupFails) throw new Error("Nothing is set on this environment yet, so there is no file."); return { ok: true }; },
    "app.openSetup": () => { if (setupFails) throw new Error("refused"); return { opened: true }; },
    // The deletion lane: from a page each is the engine's card.
    "screen.permissions": () => { screenCalls.push("permissions"); if (screenNow === undefined) throw new Error("not served"); return screenNow; },
    "screen.ask": () => { screenCalls.push("ask"); if (screenAfterAsk !== undefined) screenNow = screenAfterAsk; return screenNow; },
    "sandbox.state": () => { sandboxCalls.push("state"); if (sandboxNow === undefined) throw new Error("not served"); return sandboxNow; },
    "sandbox.setup": () => { sandboxCalls.push("setup"); return { ...sandboxNow, working: true, say: "Setting up.", button: undefined }; },
    "cli.path.get": () => { if (terminalNow === undefined) throw new Error("not served"); return terminalNow; },
    "cli.path.set": (p) => { const on = (p as { on: boolean }).on; terminalSets.push(on); terminalNow = { available: true, on, say: on ? "On. New terminal windows find moss; windows already open don't." : "New terminal windows see the change; windows already open don't." }; return terminalNow; },
    ...(extra.tools !== undefined ? { "tool.permissions": () => extra.tools } : {}),
    "account.delete": () => ({ applied: false, card: "card-5" }),
    "home.erase": () => ({ applied: false, card: "card-6" }),
    // A core that serves the sign-ins to Settings (`keys`); without it the method is not served, as for a plugin today.
    ...(extra.keys ? {
      "plugin.auth.list": async ({ id }: { id: string }) => { await extra.holdKeys; return { auth: id === "moss" ? [{ index: 0, method: "api-key", secret: "currency-key", state: "signed-in" }, { index: 1, method: "api-key", secret: "weather-key", state: "signed-out" }] : [] }; },
      "plugin.auth.signIn": () => ({ state: "signed-in" }),
      "ui.secret": () => ({ opened: true }),
    } : {}),
  });
  const api = fakeApi({
    computers: { list: async () => extra.computers ?? [computerView("Studio", { device: "d1", level: "ask-risky", link: "self", isMain: true }), computerView("Laptop", { device: "d2", level: "ask", link: "lan" })] },
    devices: { list: async () => extra.devices ?? [deviceView("d1", "Studio", { kind: "desktop", runsCore: true, isThis: true, isMain: true, keys: [{ program: "moss", words: ["cedar", "quill", "basin", "otter"] }] }), deviceView("d2", "Laptop", { kind: "desktop", runsCore: true }), deviceView("d3", "iPhone", { kind: "phone", runsCore: false })], watch: () => () => undefined },
    bots: { list: async () => [{ id: "alpha", name: "Alpha", model: "m", userLayer: [], state: "idle", mainSession: "s" }], get: async () => { throw new Error("x"); }, watch: () => () => undefined },
  });
  const routes: unknown[] = [];
  let closed = 0;
  const runtime = runtimeWith({
    api: () => api,
    core: () => core,
    spot: (name) => (name === "settings.section" ? { shape: "list" } : undefined),
    entries: extra.component ? [{ pluginId: "moss/usage", id: "settings", spot: "settings.section", component: "Section", fields: { title: "Usage" }, source: "bundled", enabledAt: 1 }, { pluginId: "tarot-panel", id: "settings", spot: "settings.section", component: "Section", fields: { title: "Tarot" }, source: "installed", enabledAt: 1 }] : [],
    component: () => extra.component,
  });
  const tree = (at: typeof params) => (
    <TestLayer runtime={runtime}>
      <SettingsEntry props={{ route: "settings", params: at, navigate: (r) => routes.push(r), close: () => closed++, ...(extra.timers ? { accountTimers: extra.timers } : {}) }} />
    </TestLayer>
  );
  const { rerender } = render(tree(params));
  firstList = tabsNow();
  await act(() => settle());
  /** A place opens Settings again while it is open (lane E's `useOpen`). */
  const reopen = async (at: typeof params) => {
    rerender(tree(at));
    await act(() => settle());
  };
  return { core, api, notices, routes, closed: () => closed, reopen };
}

describe("settings on the runtime", () => {
  test("the bot holder follows the lease independently of the chosen main", async () => {
    const botsRun = { heldBy: { kind: "computer", computer: "Laptop" }, paused: false };
    const { core } = await mount({ section: "devices" }, { botsRun });
    expect(screen.getByText("Bots running on Laptop")).toBeTruthy();
    botsRun.paused = true;
    await act(async () => { core.emit("moss.settings.invalidate", {}); await settle(); });
    expect(screen.getByText("Bots paused. Can't reach Laptop")).toBeTruthy();
    expect(screen.queryByText("Bots running on Laptop")).toBeNull();
  });

  test("the list is read once across idle redraws, then again on the app's change or reconnect signal", async () => {
    const { core, reopen } = await mount({ section: "devices" });
    const reads = () => core.calls.filter((c) => c.method === "settings.list").length;
    await reopen({ section: "devices" });
    await act(async () => { core.emit("device_changed", {}); await settle(); });
    expect(reads()).toBe(1);
    await act(async () => { core.emit("moss.settings.invalidate", {}); await settle(); });
    expect(reads()).toBe(2);
  });

  test("the Windows sandbox's row: the engine's sentence and its button; a press asks the engine once; nothing where it has no answer or it isn't Windows", async () => {
    sandboxNow = { supported: true, kind: "missing", say: "Bots can't run commands on this environment yet.", button: "Set up", working: false, last: { result: "declined", say: "You said no, so bots can't run commands on this computer." } };
    const { core } = await mount({ section: "account" });
    await act(() => settle());
    const row = document.querySelector("[data-sandbox]") as HTMLElement;
    expect(row.textContent).toContain("Bash for bots");
    expect(row.textContent).toContain("Bots can't run commands on this environment yet.");
    expect(row.querySelector("[data-sandbox-last=declined]")?.textContent).toContain("You said no");
    fireEvent.click(row.querySelector("[data-sandbox-button]") as HTMLElement);
    await act(() => settle());
    expect(sandboxCalls.filter((c) => c === "setup")).toHaveLength(1);
    expect((document.querySelector("[data-sandbox]") as HTMLElement).dataset.sandbox).toBe("working");
    expect(core.calls.some((c) => c.method === "sandbox.state")).toBe(true);
    cleanup();
    sandboxNow = { supported: false, kind: "unsupported", say: "", working: false };
    await mount({ section: "account" });
    expect(document.querySelector("[data-sandbox]")).toBeNull();
    cleanup();
    sandboxNow = undefined;
    await mount({ section: "account" });
    expect(document.querySelector("[data-sandbox]")).toBeNull();
    sandboxCalls.length = 0;
  });

  test("the terminal row: the engine's state and line, a press sends the other state once; a row it can't set has no switch; nothing from an engine without it", async () => {
    terminalNow = { available: true, on: false, say: "New terminal windows see the change; windows already open don't." };
    const { core } = await mount({ section: "account" });
    await act(() => settle());
    const row = document.querySelector("[data-terminal]") as HTMLElement;
    expect(row.querySelector(".cl-settings__label")?.textContent).toBe("Use moss in the terminal");
    expect(row.querySelector("[data-terminal-say]")).toBeNull();
    fireEvent.mouseEnter(row.querySelector(".cl-settings__label [data-help-mark]")!);
    expect(row.querySelector("[data-help-text]")?.textContent).toBe("New terminal windows see the change; windows already open don't.");
    fireEvent.mouseLeave(row.querySelector(".cl-settings__label [data-help-mark]")!);
    const sw = row.querySelector("[data-terminal-switch]") as HTMLElement;
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    await act(() => settle());
    expect(terminalSets).toEqual([true]);
    expect((document.querySelector("[data-terminal-switch]") as HTMLElement).getAttribute("aria-checked")).toBe("true");
    expect(core.calls.filter((c) => c.method === "cli.path.set").map((c) => c.params)).toEqual([{ on: true }]);
    cleanup();
    terminalNow = { available: false, on: false, say: "Your shell (tcsh) isn't one MOSS adds a line for. Add /home/p/.moss/bin to its PATH yourself." };
    await mount({ section: "account" });
    await act(() => settle());
    expect(document.querySelector("[data-terminal-say]")?.textContent).toContain("tcsh");
    expect(document.querySelector("[data-terminal-switch]")).toBeNull();
    cleanup();
    terminalNow = undefined;
    await mount({ section: "account" });
    await act(() => settle());
    expect(document.querySelector("[data-terminal]")).toBeNull();
    terminalSets.length = 0;
  });

  test("the Screen row per OS: Windows, Linux X11 and Linux Wayland once allowed say one plain line each and have no grant button", async () => {
    const cases: [typeof screenNow, string][] = [
      [{ available: true, screenRecording: true, accessibility: true, os: "windows" }, "Nothing to allow on Windows. Administrator windows and Windows' own security screens can be watched but not controlled."],
      [{ available: true, screenRecording: true, accessibility: true, os: "linux", session: "x11" }, "Nothing to allow: this desktop needs no permission."],
      [{ available: true, screenRecording: true, accessibility: true, os: "linux", session: "wayland" }, "Allowed: this desktop kept your choice."],
      [{ available: true, screenRecording: true, accessibility: false, os: "linux", session: "wayland" }, "Watching is allowed. Control isn't offered on this desktop."],
    ];
    for (const [now, line] of cases) {
      screenNow = now;
      await mount({ section: "devices" });
      await act(() => settle());
      const row = document.querySelector("[data-screen]") as HTMLElement;
      expect(row.querySelector(".cl-settings__label")?.textContent).toBe("Screen viewing");
      expect(row.querySelector("[data-screen-state]")?.textContent).toBe(line);
      expect(row.textContent).not.toContain("macOS");
      expect(row.querySelector("[data-screen-button]")).toBeNull();
      cleanup();
    }
    screenCalls.length = 0;
  });

  test("the Screen row on Linux Wayland before the desktop kept a choice: a plain line and Allow…; opening the page only reads", async () => {
    screenNow = { available: true, screenRecording: false, accessibility: false, os: "linux", session: "wayland" };
    await mount({ section: "devices" });
    await act(() => settle());
    const row = document.querySelector("[data-screen]") as HTMLElement;
    expect(row.querySelector("[data-screen-state]")?.textContent).toBe("This desktop asks someone at this environment before it can be watched. Allow… asks now, so a later watch from your phone needs no one here.");
    expect(row.textContent).not.toContain("macOS");
    expect(row.querySelector("[data-screen-button]")).not.toBeNull();
    expect(screenCalls).toEqual(["permissions"]);
    cleanup();
    screenCalls.length = 0;
    screenNow = undefined;
  });

  test("the Screen row: what is allowed in a line; Allow… asks once, only on a press; nothing is drawn where the engine has no answer", async () => {
    screenNow = { available: true, screenRecording: false, accessibility: false };
    screenAfterAsk = { available: true, screenRecording: true, accessibility: false };
    await mount({ section: "devices" });
    await act(() => settle());
    const row = document.querySelector("[data-screen]") as HTMLElement;
    expect(row.querySelector(".cl-settings__label")?.textContent).toBe("Screen viewing");
    expect(row.querySelector("[data-screen-state]")?.textContent).toBe("Not allowed yet");
    // Opening the page only read: nothing asked macOS.
    expect(screenCalls).toEqual(["permissions"]);
    fireEvent.click(row.querySelector("[data-screen-button]") as HTMLElement);
    await act(() => settle());
    expect(screenCalls.filter((c) => c === "ask")).toHaveLength(1);
    const after = document.querySelector("[data-screen]") as HTMLElement;
    expect(after.querySelector("[data-screen-state]")?.textContent).toBe("Follow the small MOSS Screen window.");
    expect(after.querySelector("[data-screen-button]")?.textContent).toBe("Allow…");
    screenNow = { available: true, screenRecording: true, accessibility: true };
    await act(async () => { window.dispatchEvent(new Event("focus")); await settle(); });
    expect(after.querySelector("[data-screen-state]")?.textContent).toBe("Allowed");
    expect(screenCalls.filter(c => c === "ask")).toHaveLength(1);
    cleanup();
    screenCalls.length = 0;
    screenNow = { available: true, screenRecording: true, accessibility: true };
    await mount({ section: "devices" });
    await act(() => settle());
    expect(document.querySelector("[data-screen-state]")?.textContent).toBe("Allowed");
    expect(document.querySelector("[data-screen-button]")).toBeNull();
    cleanup();
    screenNow = { available: false, reason: "screen control isn't on Windows yet", screenRecording: false, accessibility: false };
    await mount({ section: "devices" });
    await act(() => settle());
    expect(document.querySelector("[data-screen-state]")?.textContent).toBe("Not available on this environment yet: screen control isn't on Windows yet");
    expect(document.querySelector("[data-screen-button]")).toBeNull();
    expect(screenCalls.filter((c) => c === "ask")).toEqual([]);
    cleanup();
    // macOS 27.3: control for some apps is not said as "Allowed", and Allow… stays.
    screenNow = { available: true, screenRecording: true, accessibility: true, limited: true };
    await mount({ section: "devices" });
    await act(() => settle());
    expect(document.querySelector("[data-screen-state]")?.textContent).toBe("Watching is allowed. Control may be limited to some apps.");
    expect(document.querySelector("[data-screen-button]")).not.toBeNull();
    cleanup();
    screenNow = undefined;
    await mount({ section: "devices" });
    expect(document.querySelector("[data-screen]")).toBeNull();
    screenCalls.length = 0;
  });

  test("a plugin's OKs read in plain words", () => {
    expect(okWords({ capabilities: ["conversation.read", "call:tarot", "network:x.example", "something.new"], networkHosts: ["x.example"] })).toEqual([
      "Reads your bots' conversations", "Runs tarot's commands", "something.new", "Reaches x.example",
    ]);
    // A plugin whose manifest names botCode folders runs code the bot writes.
    expect(okWords({ capabilities: [], networkHosts: [], manifest: { botCode: ["runtime"] } })).toEqual(["Runs code the bot writes"]);
    expect(okWords({ capabilities: [], networkHosts: [], manifest: {} })).toEqual([]);
    // Word for word the OK card's line.
    expect(BOT_CODE_WORDS).toBe(BOT_CODE_LINE);
  });

  test("the plugins page: each plugin's state and reason from one plugin.list; the switch, details, the logs and the plugin index", async () => {
    const { core, routes } = await mount({ section: "plugins" });
    // Never a call per plugin: what each may do is the Plugins page's, for the one opened.
    expect(core.calls.filter((c) => c.method === "plugin.get")).toEqual([]);
    const weather = screen.getByText("Weather routine").closest(".cl-settings__row") as HTMLElement;
    expect(weather.textContent).toContain("Waits for your OK");
    fireEvent.click(within(weather).getByRole("button", { name: "Weather routine's details" }));
    expect(routes).toEqual([{ route: "plugins", params: { id: "weather-routine" } }]);
    routes.length = 0;
    expect(screen.getByText("Story mode").closest(".cl-settings__row")!.textContent).toContain("Stopped after three crashes in two minutes");
    fireEvent.click(within(weather).getByRole("switch"));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.setEnabled").map((c) => c.params)).toEqual([{ id: "weather-routine", enabled: true }]);
    // A plugin not available in this build yet: its reason, word for word the registry's, and nothing to switch, open
    // or read.
    expect(NOT_AVAILABLE_YET).toBe(PROTOCOL_REASON);
    const parked = screen.getByText("waifucave forwarder").closest(".cl-settings__row") as HTMLElement;
    expect(parked.textContent).toContain(NOT_AVAILABLE_YET);
    expect(within(parked).queryByRole("switch")).toBeNull();
    expect(within(parked).queryAllByRole("button")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Story mode's logs" }));
    await act(() => settle());
    expect(screen.getByText(/TypeError: scene/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Weather routine")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open the plugin manager" }));
    expect(routes).toEqual([{ route: "plugins", params: {} }]);
  });

  test("Account and Devices name the same main computer: the chosen one, even while another holds the bots", async () => {
    // The lease's main is Studio, its holder Laptop: the computers list marks the holder, the devices list marks the choice.
    const computers = [computerView("Studio", { device: "d1", link: "lan" }), computerView("Laptop", { device: "d2", link: "self", isMain: true })];
    const devices = [deviceView("d1", "Studio", { runsCore: true, isMain: true }), deviceView("d2", "Laptop", { runsCore: true, isThis: true })];
    await mount({ section: "account" }, { computers, devices });
    const row = screen.getByText("Main environment").closest(".cl-settings__row") ?? screen.getByText("Main environment").parentElement!.parentElement!;
    expect(row.querySelector(".cl-settings__value")?.textContent).toBe("Studio");
    cleanup();
    await mount({ section: "devices" }, { computers, devices });
    fireEvent.click(screen.getByRole("button", { name: "Transfer main" }));
    expect(screen.queryByRole("button", { name: "Make Studio the main environment" })).toBeNull();
    expect(screen.getByRole("button", { name: "Make Laptop the main environment" })).toBeTruthy();
  });

  test("an environment's level is changed through the settings list, and one the list doesn't offer is only said; opening the page calls nothing", async () => {
    const lv = await mount({ section: "levels" });
    // Laptop's list isn't here (it is off): its level is said, not drawn as a choice that can't be pressed.
    expect(screen.queryByRole("button", { name: /^Laptop's level/ })).toBeNull();
    expect(document.querySelector("span[data-level]")?.textContent).toBe("Ask before every action");
    expect(screen.queryByText(/previous level/)).toBeNull();
    expect(screen.getByText("New coding sessions start at")).toBeTruthy();
    expect(lv.core.calls.some((c) => c.method === "settings.set")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /^Studio's level/ }));
    await act(async () => { fireEvent.click(within(screen.getByRole("radiogroup", { name: "Studio's level" })).getByRole("radio", { name: "Fully automatic" })); await settle(); });
    expect(lv.core.calls.filter((c) => c.method === "settings.set").map((c) => c.params)).toEqual([{ computer: "Studio", id: "computer.level", value: "automatic" }]);
    cleanup();
    const dv = await mount({ section: "devices" });
    fireEvent.click(screen.getByRole("button", { name: "Transfer main" }));
    expect(screen.getByRole("button", { name: "Make Laptop the main environment" })).toBeTruthy();
    // The main one has no such button.
    expect(screen.queryByRole("button", { name: "Make Studio the main environment" })).toBeNull();
    for (const { core } of [lv, dv]) expect(core.calls.some((c) => /^(computer\.setLevel|main\.set)/.test(c.method))).toBe(false);
    // Opening the page starts nothing: no pairing, no removal, until the user presses a control.
    expect(dv.core.calls.some((c) => /^device\.(pair|revoke)/.test(c.method))).toBe(false);
  });

  test("Devices: Leave and Add back ask the engine, which comes back its own card", async () => {
    const { core } = await mount({ section: "devices" });
    expect(screen.getByRole("button", { name: "Pair Odd laptop again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Odd laptop" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add Old laptop back" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "device.addBack").map((c) => c.params)).toEqual([{ id: "d9" }]);
    // Studio is the main one here: it hands that role on, and has no Leave.
    expect(screen.queryByRole("button", { name: "Leave your devices" })).toBeNull();
  });

  test("Devices: Transfer main asks the engine (main.set for that environment), which comes back its sealed card; the page applies nothing", async () => {
    const { core } = await mount({ section: "devices" });
    fireEvent.click(screen.getByRole("button", { name: "Transfer main" }));
    fireEvent.click(screen.getByRole("button", { name: "Make Laptop the main environment" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "main.set").map((c) => c.params)).toEqual([{ device: "d2" }]);
    // Until the card is answered, Studio is still the main one.
    expect(screen.queryByRole("button", { name: "Make Studio the main environment" })).toBeNull();
  });

  test("the creator previews both themes with real marks, cancels locally and saves one design", async () => {
    const { core } = await mount({ section: "appearance" });
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    click("Edit shard");
    click("Thinking");
    expect(screen.getByRole("img", { name: "Shard, thinking" })).toBeTruthy();
    for (const tone of ["light", "dark"]) {
      const column = document.querySelector(`[data-tone="${tone}"]`)!;
      expect([...column.querySelectorAll("[data-placement] [data-shard] svg")].map((svg) => svg.getAttribute("width"))).toEqual(["32", "20", "20", "18", "26", "22", "40"]);
      expect(column.querySelectorAll("[data-session-identity=list]")).toHaveLength(3);
      expect(column.querySelectorAll("[data-session-identity=block]")).toHaveLength(1);
      expect(column.querySelectorAll("[data-agent-mark]")).toHaveLength(4);
      expect(column.querySelector("[data-shard]:not([data-still])")).toBeNull();
    }
    click("Shuffle");
    click("Restore design 1");
    click("Disc");
    click("Cancel");
    expect(core.calls.filter((c) => c.method === "settings.set")).toHaveLength(0);
    click("Edit shard");
    expect(screen.getByRole("button", { name: "Tile" }).getAttribute("aria-pressed")).toBe("true");
    click("Egg");
    click("3");
    click("Gold");
    click("Save");
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "settings.set").map((c) => c.params)).toEqual([{
      computer: "Studio", id: "plugin:moss/shell.appearance.shard",
      value: JSON.stringify({ seed: "session-5", shape: "egg", pieces: 3, seam: "#E5A72E" }),
    }]);
  });

  test("appearance: the theme plugin through `ui.set`; light or dark only as the core's `appearance` (the one main applies), the text size as this plugin's setting; the language", async () => {
    const { core, api } = await mount({ section: "appearance" });
    const theme = screen.getByRole("radiogroup", { name: "Theme" });
    expect(within(theme).getAllByRole("radio").map((o) => o.textContent)).toEqual(["Plain", "midnight"]);
    expect(within(theme).getByRole("radio", { checked: true }).textContent).toBe("midnight");
    fireEvent.click(within(theme).getByRole("radio", { name: "Plain" }));
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "ui.set").map((c) => c.params)).toEqual([{ patch: { globalTheme: "moss/base-theme#base" } }, { patch: { appearance: "dark" } }]);
    // One source: the core's `appearance`. The plugin keeps no copy of it.
    expect(api.stored.has("appearance.theme")).toBe(false);
    expect((screen.getByRole("radio", { name: "Dark" }) as HTMLElement).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("English (United States)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const chooser = screen.getByRole("dialog", { name: "Choose your language" });
    fireEvent.click(within(chooser).getByRole("radio", { name: /Deutsch/ }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "ui.set").map((c) => c.params)).toContainEqual({ patch: { language: "de" } });
  });

  test("the list is drawn once every section is known: none that comes later moves the ones under it", async () => {
    await mount({}, { component: () => <p>A section</p> });
    const settled = tabsNow();
    expect(settled.indexOf("Usage")).toBeLessThan(settled.indexOf("Plugins"));
    expect([[], settled]).toContainEqual(firstList);
    // The page itself is there meanwhile.
    expect(document.querySelector(".cl-settings__page")).not.toBeNull();
  });

  test("the window loads anew with Settings open: it is on the same page", async () => {
    await mount({ section: "appearance" });
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Plugins" })); await settle(); });
    // The page goes and another takes its place: nothing unmounts, and what was kept is there for the new one.
    const kept = Object.entries({ ...sessionStorage });
    cleanup();
    for (const [k, v] of kept) sessionStorage.setItem(k, v as string);
    await mount({ section: "appearance" });
    expect(document.querySelector("button.cl-settings__section[aria-current=page]")?.textContent).toBe("Plugins");
    // Opened again after it was closed, it is on the page it was asked for.
    cleanup();
    await mount({ section: "appearance" });
    expect(document.querySelector("button.cl-settings__section[aria-current=page]")?.textContent).toBe("Appearance");
  });

  test("while Settings is open the window isn't loaded anew, but for the page of a plugin that brings its own; nothing is asked before a quit for it", async () => {
    await mount({ section: "appearance" }, { component: () => <p>A section</p> });
    const holds = () => bridgeCalls("holdAwake").map((c) => c.args);
    expect(holds()).toEqual([[true, { survivesQuit: true }]]);
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Usage" })); await settle(); });
    expect(holds()).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Tarot" })); await settle(); });
    expect(holds().slice(1)).toEqual([[false]]);
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Plugins" })); await settle(); });
    expect(holds().slice(2)).toEqual([[true, { survivesQuit: true }]]);
  });

  test("the first settings list leaves the extension tab under the pointer", async () => {
    let answer!: () => void;
    const holdList = new Promise<void>(resolve => { answer = resolve; });
    await mount({}, { component: () => <p>Tarot settings</p>, holdList });
    const target = screen.getByRole("tab", { name: "Tarot" });
    const before = screen.getAllByRole("tab").indexOf(target);
    fireEvent.click(screen.getByRole("tab", { name: "Tool type" }));
    expect(screen.getByText("Reading the tool type…")).toBeTruthy();
    await act(async () => { answer(); await settle(); });
    expect(screen.getByRole("radiogroup", { name: "Tool type" })).toBeTruthy();
    expect(screen.getAllByRole("tab")[before]).toBe(target);
    fireEvent.click(target);
    await act(() => settle());
    expect(screen.getByText("Tarot settings")).toBeTruthy();
  });

  test("the rows the first settings list brings have their places before it: no control moves under a press", async () => {
    let answer!: () => void;
    const holdList = new Promise<void>(resolve => { answer = resolve; });
    const rows = () => [...document.querySelectorAll(".cl-settings__page > .cl-settings__row")];
    const placeOf = (name: string) => rows().indexOf(screen.getByRole("radiogroup", { name }).closest(".cl-settings__row")!);
    await mount({ section: "appearance" }, { holdList });
    const before = [placeOf("Light or dark"), placeOf("Text size")];
    expect((screen.getByRole("button", { name: "Edit shard" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { answer(); await settle(); });
    expect([placeOf("Light or dark"), placeOf("Text size")]).toEqual(before);
    expect((screen.getByRole("button", { name: "Edit shard" }) as HTMLButtonElement).disabled).toBe(false);
    expect(document.querySelector("[data-row-to-come]")).toBeNull();
  });

  test("phone rows arriving from the environment follow the desktop notification switches", async () => {
    const extra = { phoneAlerts: false };
    const { core } = await mount({ section: "notifications" }, extra);
    const first = screen.getByRole("switch", { name: /needs you/i });
    extra.phoneAlerts = true;
    await act(async () => { core.emit("moss.settings.invalidate", {}); await settle(); });
    const switches = screen.getAllByRole("switch");
    expect(switches[0]).toBe(first);
    expect(switches.at(-1)).toBe(screen.getByRole("switch", { name: "Phone notifications" }));
  });

  test("a change that isn't saved (refused: the shared budget spent) goes back to the stored value and says so beside it", async () => {
    const { notices: api } = await mount({ section: "notifications" });
    const sw = () => screen.getByRole("switch", { name: /needs you/i });
    expect(sw().getAttribute("aria-checked")).toBe("true");
    const set = api.settings.set;
    api.settings.set = async () => { throw new Error("moss's pages changed its settings 30 times this minute; try again in a moment"); };
    fireEvent.click(sw());
    await act(() => settle());
    expect(sw().getAttribute("aria-checked")).toBe("true");
    const said = sw().parentElement!.querySelector("[role=alert]")!;
    expect(said.textContent).toContain("wasn't changed. Try again.");
    // Tried again and saved: the line goes, the switch shows the change.
    api.settings.set = set;
    fireEvent.click(sw());
    await act(() => settle());
    expect(sw().getAttribute("aria-checked")).toBe("false");
    expect(sw().parentElement!.querySelector("[role=alert]")).toBeNull();
    expect(api.stored.get("needsYou")).toBe(false);
  });

  test("a plugin's switch whose change fails stays as it was and says so beside it", async () => {
    await mount({ section: "plugins" });
    const sw = screen.getByRole("switch", { name: "Story mode" });
    const was = sw.getAttribute("aria-checked");
    setEnabledFails = true;
    try {
      fireEvent.click(sw);
      await act(() => settle());
      expect(screen.getByRole("switch", { name: "Story mode" }).getAttribute("aria-checked")).toBe(was);
      expect(screen.getByRole("switch", { name: "Story mode" }).parentElement!.querySelector("[role=alert]")!.textContent).toContain("Story mode wasn't changed");
    } finally {
      setEnabledFails = false;
    }
  });

  test("a press made while the page's first read of its settings is still on its way is kept when that read is answered (window row 13: the switch went back to true though the daemon held false)", async () => {
    let answer!: () => void;
    const { notices: api } = await mount({ section: "notifications" }, { holdReads: new Promise<void>((r) => { answer = r; }), seed: { "needsYou": true } });
    const sw = () => screen.getByRole("switch", { name: /needs you/i });
    expect(sw().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw());
    await act(() => settle());
    expect(sw().getAttribute("aria-checked")).toBe("false");
    // The read, asked before the press, is answered now with the value it saw.
    await act(async () => { answer(); await settle(); });
    expect(api.stored.get("needsYou")).toBe(false);
    expect(sw().getAttribute("aria-checked")).toBe("false");
  });

  test.each([false, true])("a press made before the page knows which plugin holds the switches waits for that answer and is saved (an older engine: %p)", async (olderEngine) => {
    let answer!: () => void;
    const { notices: api } = await mount({ section: "notifications" }, { olderEngine, holdOwner: new Promise<void>((r) => { answer = r; }), seed: { "needsYou": true } });
    const sw = () => screen.getByRole("switch", { name: /needs you/i });
    fireEvent.click(sw());
    await act(() => settle());
    expect(sw().getAttribute("aria-checked")).toBe("false");
    expect(sw().parentElement!.querySelector("[role=alert]")).toBeNull();
    await act(async () => { answer(); await settle(); });
    expect(api.stored.get("needsYou")).toBe(false);
    expect(sw().getAttribute("aria-checked")).toBe("false");
    expect(sw().parentElement!.querySelector("[role=alert]")).toBeNull();
  });

  test("the notice switches' saved values are read as Settings opens, on any page: Notifications shows them from its first draw", async () => {
    const { core } = await mount({ section: "appearance" }, { seed: { "needsYou": false } });
    expect(core.calls.filter((c) => c.method === "plugin.settings.get")).toHaveLength(1);
    fireEvent.click([...document.querySelectorAll<HTMLElement>("button.cl-settings__section")].find((b) => b.textContent === "Notifications")!);
    expect(screen.getByRole("switch", { name: /needs you/i }).getAttribute("aria-checked")).toBe("false");
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.settings.get")).toHaveLength(1);
  });

  test("while a change is being saved its control takes no second press", async () => {
    const { notices: api } = await mount({ section: "notifications" });
    let release!: () => void;
    let writes = 0;
    api.settings.set = () => { writes++; return new Promise<void>((r) => { release = r; }); };
    const sw = () => screen.getByRole("switch", { name: /needs you/i });
    fireEvent.click(sw());
    await act(() => settle());
    expect(sw().getAttribute("aria-busy")).toBe("true");
    fireEvent.click(sw());
    await act(() => settle());
    expect(writes).toBe(1);
    expect(sw().getAttribute("aria-checked")).toBe("false");
    await act(async () => { release(); await settle(); });
    expect(sw().hasAttribute("aria-busy")).toBe(false);
  });

  test("appearance: with no `appearance` in the core the theme shows System, whatever an old plugin-only copy says", async () => {
    await mount({ section: "appearance" });
    expect((screen.getByRole("radio", { name: "System" }) as HTMLElement).getAttribute("aria-checked")).toBe("true");
  });

  test("appearance: a ui.set that fails puts the theme control back and says so; a change made elsewhere shows after a pick", async () => {
    await mount({ section: "appearance" });
    const dark = screen.getByRole("radio", { name: "Dark" });
    uiSetFails = true;
    fireEvent.click(dark);
    await act(() => settle());
    expect(screen.getByRole("alert").textContent).toContain("wasn't changed");
    expect((screen.getByRole("radio", { name: "System" }) as HTMLElement).getAttribute("aria-checked")).toBe("true");
    uiSetFails = false;
  });

  test("Devices: Remove asks the engine to revoke, which comes back a sealed card (the page applies nothing); a device the engine drops leaves the list", async () => {
    const { core, api } = await mount({ section: "devices" });
    fireEvent.click(screen.getByRole("button", { name: "Remove iPhone" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "device.revoke").map((c) => c.params)).toEqual([{ id: "d3" }]);
    // The card is the engine's: until it is answered the device is still there.
    expect(screen.getByText("iPhone")).toBeTruthy();
    void api;
  });

  test("Devices: pairing by a code shown here: the code, its picture and when it stops, the step the engine's card is at (never the four words), the end", async () => {
    const { core } = await mount({ section: "devices" });
    fireEvent.click(screen.getByRole("button", { name: "Show a code" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "device.pair.begin").length).toBe(1);
    expect(screen.getByText("KQ7-M2P")).toBeTruthy();
    // What a phone scans, and the time the code stops working.
    expect(screen.getByRole("img", { name: /scan this/i })).toBeTruthy();
    for (const el of document.querySelectorAll("svg.cl-settings__qr > *")) expect(el.getAttribute("stroke")).toBe("none");
    // The picture holds a link the phone's own Camera opens (the engine's code as its fragment), in the app the person picks; the text under it is the bare code.
    const qrText = () => document.querySelector("svg.cl-settings__qr")?.getAttribute("data-qr-text");
    expect(qrText()).toBe("https://moss.waifucave.com/pair/moss#clover-pair:1:abcdefghij");
    expect(document.querySelector(".cl-settings__pair-qrtext")?.textContent).toBe("clover-pair:1:abcdefghij");
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writes: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { writes.push(value); } } });
    try {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy pairing text" })); });
      expect(writes).toEqual(["clover-pair:1:abcdefghij"]);
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
    fireEvent.click(screen.getByRole("radio", { name: "MOSS Code" }));
    expect(qrText()).toBe("https://moss.waifucave.com/pair/code#clover-pair:1:abcdefghij");
    expect(document.querySelector("[data-pairing-app]")?.getAttribute("data-pairing-app")).toBe("code");
    fireEvent.click(screen.getByRole("radio", { name: "MOSS" }));
    expect(qrText()).toBe("https://moss.waifucave.com/pair/moss#clover-pair:1:abcdefghij");
    expect(document.querySelector("[data-pairing-expiry]")?.textContent).toMatch(/^Works until \d/);
    // A device turned away at this code's door: the engine's own words, with the code still shown; another pairing's note is not this one's.
    await act(async () => { core.emit("pairing_changed", { pairingId: "other", step: "waiting", reason: "A device tried to join and was turned away: elsewhere." }); await settle(); });
    expect(document.querySelector("[data-pairing-note]")).toBeNull();
    await act(async () => { core.emit("pairing_changed", { pairingId: "p1", step: "waiting", reason: "A device tried to join and was turned away: its name isn't one MOSS takes. This code still works." }); await settle(); });
    expect(document.querySelector("[data-pairing-note]")?.textContent).toBe("A device tried to join and was turned away: its name isn't one MOSS takes. This code still works.");
    expect(screen.getByText("KQ7-M2P")).toBeTruthy();
    // Another pairing's step is not this one's.
    await act(async () => { core.emit("pairing_changed", { pairingId: "other", step: "words", peerName: "Stranger" }); await settle(); });
    expect(screen.queryByText(/Stranger/)).toBeNull();
    // The engine's step brings the other device's name; if the words came with it anyway the page would still not draw them.
    await act(async () => { core.emit("pairing_changed", { pairingId: "p1", step: "words", peerName: "Pixel", words: ["amber", "river", "lantern", "moss"] }); await settle(); });
    expect(screen.getByText(/Compare the four words on the card with Pixel\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/amber|lantern/);
    expect(screen.queryByRole("button", { name: "They match" })).toBeNull();
    await act(async () => { core.emit("pairing_changed", { pairingId: "p1", step: "card", peerName: "Pixel" }); await settle(); });
    // Nothing on this page confirms: the card is the engine's, pressed by the person.
    expect(core.calls.some((c) => c.method === "device.pair.confirm")).toBe(false);
    await act(async () => { core.emit("pairing_changed", { pairingId: "p1", step: "done" }); await settle(); });
    expect(screen.getByText("The device was added.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(screen.getByRole("button", { name: "Show a code" })).toBeTruthy();
  });

  test("Devices: two presses on the way to one code ask for one pairing", async () => {
    const { core } = await mount({ section: "devices" });
    const show = document.querySelector<HTMLElement>("[data-pair-begin]") ?? screen.getByRole("button", { name: /show a code|code/i });
    await act(async () => { fireEvent.click(show); fireEvent.click(show); await settle(); });
    expect(core.calls.filter((c) => c.method === "device.pair.begin")).toHaveLength(1);
  });

  test("a level left as it is at the app's own question isn't called a failure, and a refusal is said and goes with the page", async () => {
    const { core } = await mount({ section: "levels" });
    let why = "Fully automatic wasn't confirmed: nothing changed";
    const call = core.call.bind(core);
    core.call = (async (m: string, p: unknown) => { if (m === "settings.set") throw new Error(why); return call(m as never, p as never); }) as never;
    const raise = async () => {
      if (screen.queryByRole("radiogroup", { name: "Studio's level" }) === null) fireEvent.click(screen.getByRole("button", { name: /^Studio's level/ }));
      await act(async () => { fireEvent.click(within(screen.getByRole("radiogroup", { name: "Studio's level" })).getByRole("radio", { name: "Fully automatic" })); await settle(); });
    };
    await raise();
    expect(document.querySelector("[role=alert]")).toBeNull();
    why = "settings.set: This environment can't be reached now.";
    await raise();
    expect(document.querySelector("[role=alert]")?.textContent).toBe("This environment can't be reached now.");
    await act(async () => { fireEvent.click([...document.querySelectorAll("button.cl-settings__section")].find((b) => b.textContent === "Appearance")!); await settle(); });
    expect(document.querySelector("[role=alert]")).toBeNull();
  });

  test("a raise whose question is open keeps the old level; its yes shows the new one, and leaving the page meanwhile neither loses nor repeats it", async () => {
    const { core } = await mount({ section: "levels" });
    const answer = Promise.withResolvers<unknown>(), sent: unknown[] = [];
    let level = "ask-risky";
    const call = core.call.bind(core);
    core.call = (async (m: string, p: unknown) => {
      if (m === "settings.set") { sent.push(p); return answer.promise; }
      const got = await call(m as never, p as never) as { computers?: { entries: { id: string; value: unknown }[] }[] };
      if (m === "settings.list") for (const c of got.computers ?? []) for (const e of c.entries) if (e.id === "computer.level") e.value = level;
      return got;
    }) as never;
    const shown = () => screen.getByRole("button", { name: /^Studio's level/ }).textContent;
    const go = (title: string) => act(async () => { fireEvent.click([...document.querySelectorAll("button.cl-settings__section")].find((b) => b.textContent === title)!); await settle(); });
    const was = shown();
    fireEvent.click(screen.getByRole("button", { name: /^Studio's level/ }));
    await act(async () => { fireEvent.click(within(screen.getByRole("radiogroup", { name: "Studio's level" })).getByRole("radio", { name: "Fully automatic" })); await settle(); });
    await go("Appearance");
    await go("Approval level");
    expect(shown()).toBe(was);
    await act(async () => { level = "automatic"; answer.resolve({ applied: true }); core.emit("moss.settings.invalidate", { type: "moss.settings.invalidate" }); await settle(); });
    expect(shown()).toContain("Fully automatic");
    expect([sent, document.querySelector("[role=alert]")]).toEqual([[{ computer: "Studio", id: "computer.level", value: "automatic" }], null]);
  });

  test("Devices: a pairing with an environment that was removed says what happens next, whether the engine refuses it or it ends", async () => {
    // (That they are the engine's own sentences: apps/moss/test/ma2-pages.test.tsx.)
    const { core } = await mount({ section: "devices" });
    for (const said of Object.values(PAIRING_REMOVALS)) {
      fireEvent.click(screen.getByRole("button", { name: "Show a code" }));
      await act(() => settle());
      await act(async () => { core.emit("pairing_changed", { pairingId: "p1", step: "failed", reason: said }); await settle(); });
      expect(screen.getByText(said)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "OK" }));
    }
  });

  test("Devices: joining shows the words and waits for the host without a second press; a pairing that fails or expires says so; Cancel tells the engine", async () => {
    const { core } = await mount({ section: "devices" });
    const codeField = screen.getByLabelText("Code from another device");
    expect(codeField.getAttribute("type")).toBe("password");
    fireEvent.change(codeField, { target: { value: " KQ7-M2P " } });
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "device.pair.join").map((c) => c.params)).toEqual([{ code: "KQ7-M2P" }]);
    expect(screen.getByText(/Waiting for approval on Studio/)).toBeTruthy();
    expect(screen.getByText("amber river lantern moss")).toBeTruthy();
    expect(core.calls.some((c) => c.method === "device.pair.confirm")).toBe(false);
    await act(async () => { core.emit("pairing_changed", { pairingId: "p2", step: "failed", reason: "the words didn't match" }); await settle(); });
    expect(screen.getByText("The pairing didn't finish: the words didn't match")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    fireEvent.click(screen.getByRole("button", { name: "Show a code" }));
    await act(() => settle());
    await act(async () => { core.emit("pairing_changed", { pairingId: "p1", step: "expired" }); await settle(); });
    expect(screen.getByText("The code expired. Show a new one to try again.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    fireEvent.click(screen.getByRole("button", { name: "Show a code" }));
    await act(() => settle());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "device.pair.cancel").map((c) => c.params)).toEqual([{ pairingId: "p1" }]);
    expect(core.calls.some((c) => c.method === "device.pair.confirm")).toBe(false);
  });

  test("Devices: each row says what the device is and when it was last seen; the relay is read, and a choice is kept at the press", async () => {
    const { core } = await mount({ section: "devices" });
    const row = (name: string) => screen.getByText(name).closest("[data-item]") as HTMLElement;
    expect(row("Studio").textContent).toContain("Environment");
    expect(row("Studio").textContent).toContain("Online now");
    expect(row("iPhone").textContent).toContain("Phone");
    // A computer's answer keys as four words, read-only (lane XC, xc-6): what a "new key" card on another computer shows.
    expect(row("Studio").textContent).toContain("MOSS key: cedar quill basin otter");
    expect(row("Laptop").textContent).not.toContain("key:");
    await act(() => settle());
    // The engine's choice, read when the page opens.
    expect(core.calls.some((c) => c.method === "device.relay.get")).toBe(true);
    const relay = (name: string) => within(screen.getByRole("radiogroup", { name: "Relay" })).getByRole("radio", { name });
    expect(relay("Public (n0)").getAttribute("aria-checked")).toBe("true");
    // A server of one's own takes an https address only, and is kept once it has one.
    fireEvent.click(relay("Your own"));
    fireEvent.change(screen.getByRole("textbox", { name: "Relay server's address" }), { target: { value: "http://relay.example.test" } });
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    expect(core.calls.some((c) => c.method === "device.relay.set")).toBe(false);
    fireEvent.change(screen.getByRole("textbox", { name: "Relay server's address" }), { target: { value: "https://relay.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "device.relay.set").map((c) => c.params)).toEqual([{ mode: "custom", url: "https://relay.example.test" }]);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.click(relay("None"));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "device.relay.set").map((c) => c.params)).toEqual([{ mode: "custom", url: "https://relay.example.test" }, { mode: "off" }]);
  });

  test("Devices: a relay choice the engine refuses puts the control back on what the engine holds, and says so", async () => {
    const { core } = await mount({ section: "devices" });
    await act(() => settle());
    relaySetFails = true;
    const relay = (name: string) => within(screen.getByRole("radiogroup", { name: "Relay" })).getByRole("radio", { name });
    fireEvent.click(relay("None"));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "device.relay.set").length).toBe(1);
    expect(screen.getByText("Relay wasn't changed. Try again.")).toBeTruthy();
    expect(relay("Public (n0)").getAttribute("aria-checked")).toBe("true");
  });

  test("opened at an item (lane E's useOpen): the row is brought into view and marked, until the user moves on", async () => {
    const shown: string[] = [];
    const scroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      shown.push(this.dataset.item ?? "");
    };
    try {
      const { reopen } = await mount({ section: "devices", item: "d2" });
      const marked = () => [...document.querySelectorAll<HTMLElement>("[data-marked]")].map((el) => [el.dataset.item, el.getAttribute("aria-current")]);
      // The devices arrive after the page: the row is shown once it is there, and only once.
      expect(marked()).toEqual([["d2", "true"]]);
      expect(shown).toEqual(["d2"]);
      await reopen({ section: "devices", item: "d3" });
      expect(marked()).toEqual([["d3", "true"]]);
      await reopen({ section: "levels", item: "Laptop" });
      expect(screen.getByRole("tabpanel", { name: "Approval level" })).toBeTruthy();
      expect(marked()).toEqual([["Laptop", "true"]]);
      expect(shown).toEqual(["d2", "d3", "Laptop"]);
      fireEvent.click(within(screen.getByRole("navigation", { name: "Sections" })).getByRole("tab", { name: "Plugins" }));
      expect(marked()).toEqual([]);
    } finally {
      HTMLElement.prototype.scrollIntoView = scroll;
    }
  });

  test("no Bots page: bots are MOSS's to show; a kept card rule names its bot by its id", async () => {
    await mount({ section: "tools" });
    expect(screen.queryByRole("tab", { name: "Bots" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Alpha" })).toBeNull();
  });

  test("a section a plugin adds shows after MOSS's own and draws its page", async () => {
    const Section: EntryComponent = () => <p>Tarot settings</p>;
    await mount({}, { component: Section });
    fireEvent.click(screen.getByRole("tab", { name: "Tarot" }));
    await act(() => settle()); // the section's spot resolves through the layer, as in the app
    expect(screen.getByText("Tarot settings")).toBeTruthy();
  });

  test("Account: Delete account and Erase everything each ask the engine once on the person's press (its card decides), and Settings steps aside", async () => {
    const { core, closed } = await mount({ section: "account" });
    expect(core.calls.some((c) => c.method === "account.delete" || c.method === "home.erase")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Delete account…" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "account.delete")).toHaveLength(1);
    expect(closed()).toBe(1);
    cleanup();
    const again = await mount({ section: "account" });
    fireEvent.click(screen.getByRole("button", { name: "Erase everything…" }));
    await act(() => settle());
    expect(again.core.calls.filter((c) => c.method === "home.erase")).toHaveLength(1);
  });

  test("Account, signed out: the sentence, Sign in with Discord and with Google (no email); a press asks the engine once and the line says to finish in the browser", async () => {
    const { core } = await mount({ section: "account" }, { account: { signedIn: false } });
    expect([...document.querySelectorAll("[data-account-sign-in]")].map((b) => b.textContent)).toEqual(["Sign in with Discord", "Sign in with Google"]);
    expect(document.body.textContent).toContain("Not signed in");
    expect(document.querySelector("[data-account-sign-in=email]")).toBeNull();
    expect(document.querySelector("[data-account-sign-out]")).toBeNull();
    expect(document.querySelector("[data-delete-account]")).toBeNull();
    expect(document.querySelector("[data-account-waiting]")).toBeNull();
    fireEvent.click(document.querySelector("[data-account-sign-in=discord]") as HTMLElement);
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "account.signIn").map((c) => c.params)).toEqual([{ provider: "discord" }]);
    expect(document.querySelector("[data-account-waiting]")?.textContent).toBe("Finish signing in in your browser.");
  });

  test("Account: the engine's refusal is shown in its own words and the buttons still work; a second press starts again", async () => {
    const { core } = await mount({ section: "account" }, { account: { signedIn: false }, refuse: "accounts aren't set up on this environment" });
    fireEvent.click(document.querySelector("[data-account-sign-in=google]") as HTMLElement);
    await act(() => settle());
    expect(document.querySelector("[data-account-note]")?.textContent).toBe("accounts aren't set up on this environment");
    expect(document.querySelector("[data-account-waiting]")).toBeNull();
    for (const b of document.querySelectorAll<HTMLButtonElement>("[data-account-sign-in]")) expect(b.disabled).toBe(false);
    signInRefusal = undefined;
    fireEvent.click(document.querySelector("[data-account-sign-in=google]") as HTMLElement);
    await act(() => settle());
    expect(document.querySelector("[data-account-note]")).toBeNull();
    expect(document.querySelector("[data-account-waiting]")).not.toBeNull();
    fireEvent.click(document.querySelector("[data-account-sign-in=discord]") as HTMLElement);
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "account.signIn").map((c) => c.params)).toEqual([{ provider: "google" }, { provider: "google" }, { provider: "discord" }]);
    expect(document.querySelector("[data-account-waiting]")).not.toBeNull();
  });

  test("Account: while a sign-in is pending the account is read again, and when it reads signed in the card turns and the line goes", async () => {
    const { core } = await mount({ section: "account" }, { account: { signedIn: false }, timers: { pollMs: 40 } });
    fireEvent.click(document.querySelector("[data-account-sign-in=discord]") as HTMLElement);
    await act(() => settle());
    const reads = () => core.calls.filter((c) => c.method === "account.status").length;
    const before = reads();
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(reads()).toBeGreaterThan(before);
    expect(document.querySelector("[data-account-waiting]")).not.toBeNull();
    // The browser came back to the engine, which signed in.
    accountNow = { signedIn: true, provider: "discord", user: { id: "u2", name: "Ren" } };
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    await act(() => settle());
    expect(document.querySelector("[data-account-sign-in]")).toBeNull();
    expect(document.querySelector("[data-account-waiting]")).toBeNull();
    expect(document.querySelector("[data-account-sign-out]")).not.toBeNull();
    // Signed in, it reads no more.
    const after = reads();
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(reads()).toBe(after);
  });

  test("Account: nobody finishes the sign-in, and after the time limit the line is gone, the buttons are there, and the account is not read any more", async () => {
    const { core } = await mount({ section: "account" }, { account: { signedIn: false }, timers: { waitMs: 200, pollMs: 40 } });
    fireEvent.click(document.querySelector("[data-account-sign-in=discord]") as HTMLElement);
    await act(() => settle());
    expect(document.querySelector("[data-account-waiting]")).not.toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(document.querySelector("[data-account-waiting]")).toBeNull();
    expect(document.querySelectorAll("[data-account-sign-in]")).toHaveLength(2);
    const after = core.calls.filter((c) => c.method === "account.status").length;
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(core.calls.filter((c) => c.method === "account.status").length).toBe(after);
  });

  test("Account, signed in: Sign out asks the engine once and the card is the signed-out view; Delete account is beside it", async () => {
    const { core } = await mount({ section: "account" });
    expect(document.querySelector("[data-account-sign-in]")).toBeNull();
    expect(document.querySelector("[data-delete-account]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "account.signOut")).toHaveLength(1);
    expect(document.querySelectorAll("[data-account-sign-in]")).toHaveLength(2);
    expect(document.querySelector("[data-account-sign-out]")).toBeNull();
    expect(document.querySelector("[data-delete-account]")).toBeNull();
    expect(document.body.textContent).toContain("Not signed in");
  });

  test("Account opens the settings file in the person's editor, and says why when it can't", async () => {
    setupFails = false;
    const { core } = await mount({ section: "account" });
    const press = async () => { fireEvent.click(screen.getByRole("button", { name: "Open the file" })); await act(() => settle()); };
    await press();
    expect(core.calls.filter((c) => c.method === "settings.openFile")).toHaveLength(1);
    setupFails = true;
    await press();
    setupFails = false;
    expect(document.body.textContent).toContain("there is no file.");
  });

  test("Account has a way back to the setup guide (the app menu's item is macOS only): one press asks the app to open it, Settings steps aside; a refusal says so and stays", async () => {
    setupFails = false;
    const { core, closed } = await mount({ section: "account" });
    expect(core.calls.some((c) => c.method === "app.openSetup")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Open the setup guide" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "app.openSetup")).toHaveLength(1);
    expect(closed()).toBe(1);
    cleanup();
    setupFails = true;
    const again = await mount({ section: "account" });
    fireEvent.click(screen.getByRole("button", { name: "Open the setup guide" }));
    await act(() => settle());
    expect(again.closed()).toBe(0);
    expect(screen.getByText("The setup guide didn't open. Try again.")).toBeTruthy();
    setupFails = false;
  });

  test("Close closes", async () => {
    const { closed } = await mount();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(closed()).toBe(1);
  });
});

describe("the Wayland lines", () => {
  test("each is at most 200 UTF-16 units", () => {
    for (const line of [S.screenWaylandAsk, S.screenWaylandAllowed, S.screenWaylandWatchOnly]) {
      expect(line.length).toBeGreaterThan(0);
      expect(line.length).toBeLessThanOrEqual(200);
    }
  });
});

describe("Keys and sign-ins on the runtime", () => {
  test("listed from the first paint; where the core doesn't serve the sign-ins the page has no rows and no buttons; a key's press opens MOSS's own key dialog, and no field takes a key here", async () => {
    const off = await mount({ section: "keys" });
    expect(screen.getByRole("tab", { name: "Keys and sign-ins" })).toBeTruthy();
    expect(document.querySelectorAll("[data-key-row]").length).toBe(0);
    expect(document.querySelector("[data-key-edit]")).toBeNull();
    expect(off.core.calls.filter((c) => c.method === "ui.secret")).toEqual([]);
    cleanup();
    const on = await mount({ section: "keys" }, { keys: true });
    await act(() => settle());
    expect(screen.getByRole("tab", { name: "Keys and sign-ins" })).toBeTruthy();
    const listed = document.querySelectorAll("[data-key-row]");
    expect([...listed].map((r) => r.getAttribute("data-key-row"))).toEqual(["moss#0"]);
    // A plugin with several sign-ins names each row by its secret, or the rows would read alike.
    expect(screen.getByRole("group", { name: "MOSS · Currency key" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a provider" }));
    const row = document.querySelector('[data-key-row="moss#1"]') as HTMLElement;
    expect(row.textContent).toContain("MOSS · Weather key");
    await act(async () => { fireEvent.click(row.querySelector("[data-key-edit]")!); await settle(); });
    expect(row.querySelector("[data-key-field]")).toBeNull();
    expect(on.core.calls.filter((c) => c.method === "ui.secret").map((c) => c.params)).toEqual([{ id: "moss", index: 1 }]);
    expect(on.core.calls.filter((c) => c.method === "plugin.auth.signIn")).toEqual([]);
    // The sign-ins are read once per opening (and again on a change), never in a loop.
    const reads = on.core.calls.length;
    await act(async () => { await settle(); await new Promise((r) => setTimeout(r, 200)); await settle(); });
    expect(on.core.calls.slice(reads).map((c) => c.method)).toEqual([]);
  });
  test("a place that asks for one plugin's key is its row on the keys' page: nothing opens by itself, and a press there opens MOSS's own key dialog", async () => {
    const at = await mount({ section: "key", item: `moss ${Date.now()}` }, { keys: true });
    await act(() => settle());
    const dialogs = () => at.core.calls.filter((c) => c.method === "ui.secret").map((c) => c.params);
    expect(document.querySelector("button.cl-settings__section[aria-current=page]")?.textContent).toBe("Keys and sign-ins");
    const row = document.querySelector('[data-marked]')!;
    expect(row.getAttribute("data-item")).toBe("moss#0");
    expect(dialogs()).toEqual([]);
    await act(async () => { fireEvent.click(row.querySelector("[data-key-edit]")!); await settle(); });
    expect(dialogs()).toEqual([{ id: "moss", index: 0 }]);
  });
  test("Keys answering after Tools is chosen leaves Tools open with its controls; the section list never moves; a Mac's own tools draw", async () => {
    let answer!: () => void;
    const held = new Promise<void>((r) => { answer = r; });
    // Tools only a Mac has (computer use): preloaded, a kept card rule, one new and always allowed.
    const tools = { plugins: [{ pluginId: "moss/computer-use", name: "Computer use", server: "computer-use", tools: [
      { name: "computer", title: "Computer", permission: "ask", declared: "preload", availability: "always", cardRules: [{ bot: "alpha", computers: ["Studio"] }] },
      { name: "screenshot", permission: "allow", declared: "on-demand", availability: "on-demand", isNew: true, cardRules: [] },
    ] }] };
    await mount({ section: "appearance" }, { keys: true, holdKeys: held, tools });
    const listed = () => [...document.querySelectorAll("button.cl-settings__section")].map((b) => b.textContent);
    const first = listed();
    expect(first).toContain("Keys and sign-ins");
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Tools" })); await settle(); });
    await act(async () => { answer(); await settle(); await settle(); });
    expect(listed()).toEqual(first);
    expect(document.querySelector("button.cl-settings__section[aria-current=page]")?.textContent).toBe("Tools");
    expect(document.querySelector("[data-page-failed]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Computer use's tools, one by one" }));
    const group = document.querySelector('section[data-item="moss/computer-use"] [data-tool=computer] [data-setting=permission]');
    expect(group?.querySelector("button[data-value=allow]")).toBeTruthy();
    expect(screen.getByText("screenshot")).toBeTruthy();
  });
});

test("the setup join closes only after the matching host confirms and never confirms here", async () => {
  const { core, closed } = await mount({ section: "devices", item: "setup-join" });
  fireEvent.change(screen.getByLabelText("Code from another device"), { target: { value: "fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  await act(() => settle());
  expect(closed()).toBe(0);
  await act(async () => { core.emit("pairing_changed", { pairingId: "other", step: "done" }); await settle(); });
  expect(closed()).toBe(0);
  await act(async () => { core.emit("pairing_changed", { pairingId: "p2", step: "done" }); await settle(); });
  expect(closed()).toBe(1);
  expect(core.calls.some(c => c.method === "device.pair.confirm" || c.method === "app.openSetup")).toBe(false);
});
