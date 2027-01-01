// What MOSS changed when asked in a chat shows in the page that is open: the app icon and the menu bar's bot in Settings, and a bot's
// routines in the side panel, each read again when the engine's event moves the window's view.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import type { BotRow } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { SettingsPage } = await import("../src/window/settings/SettingsPage");
const { workPort } = await import("../src/window/bridge");
const { SidePanel } = await import("../src/window/panel/SidePanel");
const { MossEngine } = await import("../src/main/engine");
const { SealedFrames } = await import("../src/main/sealed");

const settle = async (ms = 40): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const SETTINGS = { settings: async () => ({ account: { signedIn: false }, signIns: [], computers: [], devices: [] }) };
/** The page's bridge: these members, and "waiting" for every other read. */
const bridge = (own: Record<string, (...a: never[]) => unknown>): void => {
  (window as unknown as { moss: unknown }).moss = new Proxy(own, { get: (t, k: string) => t[k] ?? (/^on[A-Z]/.test(k) ? () => () => {} : () => Promise.resolve({ waiting: true })) });
};

test("the engine's events move the window's view: a setting's its settings count, a routine's its routines count", () => {
  const engine = new MossEngine(new SealedFrames("moss"));
  engine.notification("core.event", { type: "settings_changed", ts: 1, computer: "Studio", ids: ["neighbours"] });
  expect([engine.view().settingsRev, engine.view().routinesRev]).toEqual([1, undefined]);
  engine.notification("core.event", { type: "routines_changed", ts: 1, bot: "juniper" });
  expect([engine.view().settingsRev, engine.view().routinesRev]).toEqual([1, 1]);
});

test("the menu bar tab cannot appear above a press on Voice", async () => {
  const menu = Promise.withResolvers<{ enabled: boolean; shortcut: string; tip: boolean }>();
  bridge({ ...SETTINGS, menuPreferences: () => menu.promise });
  const r = render(h(SettingsPage, { bots: [], section: "appearance" }));
  await settle();
  const tabs = () => [...r.container.querySelectorAll("[role=tab]")].map(x => x.textContent);
  const first = tabs();
  menu.resolve({ enabled: true, shortcut: "Command+Option+Shift+M", tip: true });
  await settle();
  expect(tabs()).toContain("Voice");
  expect(first).toContain("Notifications");
  expect(tabs().slice(0, first.length)).toEqual(first);
  r.unmount();
});

test("the menu bar's bot switched off from a chat shows off in the open Settings", async () => {
  let enabled = true;
  bridge({ ...SETTINGS, menuPreferences: async () => ({ enabled, shortcut: "Command+Option+Shift+M", tip: true }), appIcon: async () => "auto" });
  const page = (settingsRev: number) => h(SettingsPage, { bots: [], section: "menu-bar", settingsRev });
  const r = render(page(1));
  await settle();
  const on = () => r.container.querySelector('[role=switch][aria-label="Show bot in menu bar"]')?.getAttribute("aria-checked");
  expect(on()).toBe("true");
  enabled = false;
  r.rerender(page(2));
  await settle();
  expect(on()).toBe("false");
  r.unmount();
});

test("the app icon picked from a chat is the one marked in the open Settings", async () => {
  let icon = "auto";
  bridge({ ...SETTINGS, appIcon: async () => icon, appearance: async () => ({ theme: "system" }) });
  const page = (settingsRev: number) => h(SettingsPage, { bots: [], section: "appearance", settingsRev });
  const r = render(page(1));
  await settle();
  const marked = () => r.container.querySelector('[role=radiogroup][aria-label="App icon"] [aria-checked=true]')?.textContent;
  const before = marked();
  expect(before).toBeTruthy();
  icon = "3";
  r.rerender(page(2));
  await settle();
  expect(marked()).toBe("Sideways");
  expect(marked()).not.toBe(before);
  r.unmount();
});

test("one refused notification change leaves the other saved switches alone", async () => {
  const first = Promise.withResolvers<{ ok: false; why: string }>();
  const writes: string[] = [];
  bridge({ ...SETTINGS, notifications: async () => ({ needsYou: true, agentDone: true, sounds: true }),
    setNotification: async (key: string) => { writes.push(key); return key === "needsYou" ? first.promise : { ok: true }; } });
  const r = render(h(SettingsPage, { bots: [], section: "notifications" }));
  await settle();
  const needs = r.getByRole("switch", { name: /needs you/i });
  const sounds = r.getByRole("switch", { name: "Sounds" });
  fireEvent.click(needs);
  fireEvent.click(sounds);
  await settle();
  first.resolve({ ok: false, why: "Could not save." });
  await settle();
  expect(writes).toEqual(["needsYou", "sounds"]);
  expect([needs, sounds].map(x => x.getAttribute("aria-checked"))).toEqual(["true", "false"]);
  expect(r.getByRole("alert").textContent).toContain("Could not save.");
  r.unmount();
});

test("a bridge's fallback for unknown calls is not a screen subscription", () => {
  bridge({});
  expect(workPort()).toBeUndefined();
});

test("a routine paused from a chat shows paused in the open side panel", async () => {
  let paused = false;
  bridge({ pictures: async () => [], routines: async () => ({ rows: [{ id: "r_morning", name: "Morning", schedule: "0 9 * * *", state: paused ? "paused" : "active", ...(paused ? { paused: true } : {}) }], away: [] }) });
  const bot = { id: "juniper", name: "Juniper" } as BotRow;
  const kept = new Map([["juniper", (await import("../../../plugins/moss/plugins/shell/client/panel-tabs")).fromKinds(["routines"])]]);
  const panel = (readAgain: number) => h(SidePanel, { bot, kept, readAgain, onClose: () => {} });
  const r = render(panel(0));
  await settle();
  expect(r.container.textContent).toContain("Morning");
  const before = r.container.querySelector("[data-routine=r_morning]")!.outerHTML;
  paused = true;
  r.rerender(panel(1));
  await settle();
  expect(r.container.querySelector("[data-routine=r_morning]")!.outerHTML).not.toBe(before);
  r.unmount();
});

test("the menu bar's shortcut is kept with Save, however long its list stood open; one that isn't kept says so", async () => {
  const sent: unknown[] = [];
  let now = { enabled: true, shortcut: "Command+Option+Shift+M", tip: true }, takes = true;
  bridge({ ...SETTINGS, menuPreferences: async (change?: { enabled: boolean; shortcut: string }) => { if (change) { sent.push(change); if (takes) now = { ...now, ...change }; } return now; } });
  const r = render(h(SettingsPage, { bots: [], section: "menu-bar", settingsRev: 1 }));
  await settle();
  const list = r.container.querySelector<HTMLSelectElement>("select[aria-label=Shortcut]")!;
  const save = () => [...r.container.querySelectorAll("button")].find((b) => b.textContent === "Save");
  fireEvent.change(list, { target: { value: "Command+Option+Shift+K" } });
  expect(sent).toEqual([]);
  fireEvent.click(save()!);
  await settle();
  expect(sent).toEqual([{ enabled: true, shortcut: "Command+Option+Shift+K" }]);
  expect([list.value, save(), r.container.querySelector("[role=alert]")]).toEqual(["Command+Option+Shift+K", undefined, null]);
  takes = false;
  fireEvent.click(r.container.querySelector('[role=switch][aria-label="Show bot in menu bar"]')!);
  await settle();
  expect(r.container.querySelector("[role=alert]")?.textContent).toBe("The setting wasn't saved.");
  r.unmount();
});
