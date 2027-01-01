// MOSS's pages say when a change wasn't taken, and show what was changed elsewhere while they are open.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";
import type { BotRow, PluginRow } from "../src/shared/view";

GlobalRegistrator.register({ settings: { disableIframePageLoading: true } });
const noop = new Proxy({}, { get: (_, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
(globalThis as unknown as Record<string, unknown>)["ResizeObserver"] ??= class { observe() {} unobserve() {} disconnect() {} };
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { PluginsPage } = await import("../src/window/plugins/PluginsPage");
const { BotPanel } = await import("../src/window/bots/BotPanel");
const { SettingsPage } = await import("../src/window/settings/SettingsPage");
const { SideStrip } = await import("../src/window/SideStrip");
const { SetupGuide } = await import("../src/window/setup/SetupGuide");
const { McpPage } = await import("../src/window/conversation/McpPage");
const { MossEngine } = await import("../src/main/engine");
const { SealedFrames } = await import("../src/main/sealed");
afterEach(cleanup);

const settle = async (ms = 30): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const click = async (el: Element | null | undefined): Promise<void> => { await act(async () => { fireEvent.click(el!); }); await settle(); };
/** The page's bridge: these members, and "waiting" for every other read. */
const bridge = (own: Record<string, (...a: never[]) => unknown>): void => {
  (window as unknown as { moss: unknown }).moss = new Proxy(own, { get: (t, k: string) => t[k] ?? (/^on[A-Z]/.test(k) ? () => () => {} : () => Promise.resolve({ waiting: true })) });
};
const BOT = { id: "juniper", name: "Juniper", mood: "idle", unread: false } as unknown as BotRow;

test("Plugins: a permission, a tool's place with bots and where a plugin runs that the engine didn't take say so under that plugin, and the next one taken puts it away", async () => {
  let takes = false;
  const tool = (permission: "ask" | "allow") => ({ server: "notes", tool: "read", permission, availability: "always" }) as never;
  const plugins = (): PluginRow[] => [{ id: "notes", name: "Notes", enabled: true, place: "attached", tools: [tool(takes ? "allow" : "ask")] } as PluginRow, { id: "maps", name: "Maps", enabled: true, tools: [] } as PluginRow];
  bridge({ plugins: async () => plugins(), setPermission: async () => takes, setAvailability: async () => takes, settingsCall: async (method: string) => (method === "plugin.update" ? { ok: true, value: { offered: [], updated: [] } } : { ok: takes }) });
  const r = render(h(PluginsPage, {}));
  await settle();
  const said = (id: string) => r.container.querySelector(`[data-plugin=${id}] [role=alert]`)?.textContent;
  const pick = (setting: string, value: string) => r.container.querySelector(`[data-plugin=notes] [data-setting=${setting}] [data-value=${value}]`);
  for (const [setting, value] of [["permission", "allow"], ["availability", "off"], ["place", "home"]] as const) {
    await click(pick(setting, value));
    expect([setting, said("notes"), said("maps")]).toEqual([setting, "MOSS couldn’t confirm the change. Check the current setting.", undefined]);
  }
  takes = true;
  await click(pick("permission", "allow"));
  expect(said("notes")).toBeUndefined();
});

test("a bot's instructions changed elsewhere show in the open page; words being written stay, and the page says that there are new ones", async () => {
  let text = "Be brief.";
  const record = { id: "juniper", name: "Juniper", isDefault: false, instructionsBytes: 9 };
  bridge({ botRecord: async () => record, botInstructions: async () => ({ text }), botSettings: async () => [], editBot: async (_id: string, patch: { instructions?: string }) => { text = patch.instructions!; return true; } });
  const page = (rev: number) => h(BotPanel, { bot: BOT, tab: "instructions", rev, onClose: () => {} });
  const r = render(page(1));
  await settle();
  const field = () => r.container.querySelector<HTMLTextAreaElement>("textarea.ma2-instructions")!;
  const said = () => r.container.querySelector("[data-settings=instructions] [role=status]")?.textContent;
  expect(field().value).toBe("Be brief.");
  text = "Be kind.";
  r.rerender(page(2));
  await settle();
  expect([field().value, said()]).toEqual(["Be kind.", undefined]);
  fireEvent.change(field(), { target: { value: "Be kind and brief." } });
  text = "Be bold.";
  r.rerender(page(3));
  await settle();
  expect([field().value, said()]).toEqual(["Be kind and brief.", "Changed elsewhere meanwhile. Undo changes shows the new text; saving replaces it."]);
  await click([...r.container.querySelectorAll("button")].find((b) => b.textContent === "Undo changes"));
  expect([field().value, said()]).toEqual(["Be bold.", undefined]);
  // What is saved from here is no one else's change, whenever it is read back.
  fireEvent.change(field(), { target: { value: "Be quick." } });
  await click([...r.container.querySelectorAll("button")].find((b) => b.textContent === "Save instructions"));
  fireEvent.change(field(), { target: { value: "Be quick and" } });
  r.rerender(page(4));
  await settle();
  expect([text, field().value, said()]).toEqual(["Be quick.", "Be quick and", undefined]);
});

test("a bot that changed, went or came back moves the window's count of bots, and a change the engine refuses leaves the list of bots as it was read", async () => {
  const engine = new MossEngine(new SealedFrames("moss"));
  const record = { id: "juniper", name: "Juniper", mainSession: "s1", madeBy: { kind: "user" } };
  engine.notification("core.event", { type: "bot_record_changed", ts: 1, bot: record });
  expect([engine.view().botsRev, engine.view().settingsRev]).toEqual([1, undefined]);
  engine.notification("core.event", { type: "bot_record_removed", ts: 1, id: "juniper" });
  expect(engine.view().botsRev).toBe(2);
  engine.setConnection("connected");
  await engine.attach({ request: async (method: string) => { if (method === "bot.edit") throw new Error("bot.edit: refused"); return ({ "bot.records": { bots: [record] }, "bot.summaries": { summaries: [] }, "activity.list": { activity: [] }, "card.placement": { placements: [] } } as Record<string, unknown>)[method] ?? {}; } } as never);
  expect([engine.view().pieces.bots, await engine.editBot("juniper", { name: "June" }), engine.view().pieces.bots]).toEqual(["ready", false, "ready"]);
});

test("an environment's level: a raise whose card is open keeps the old level and says nothing, its yes shows the new one, a refusal says the engine's reason, and a page left at once changes nothing of it", async () => {
  let level = "ask-risky";
  const card = Promise.withResolvers<{ ok: boolean; why?: string }>(), asked: string[][] = [];
  let answer: () => Promise<{ ok: boolean; why?: string }> = () => card.promise;
  const entry = () => ({ id: "computer.level", title: "Laptop's level", kind: "choice", change: "confirm", value: level, choices: [{ value: "ask-risky", title: "Ask if risky" }, { value: "automatic", title: "Fully automatic" }] });
  bridge({
    settings: async () => ({ account: { signedIn: false }, signIns: [], computers: [{ name: "Laptop", level: "ask-risky", self: false }], devices: [] }),
    settingsCall: async (method: string) => (method === "settings.list" ? { ok: true, value: { computers: [{ computer: "Laptop", self: false, online: true, entries: [entry()] }] } } : { ok: false }),
    setLevel: (...to: string[]) => { asked.push(to); return answer(); },
  });
  const page = (settingsRev: number) => h(SettingsPage, { bots: [], section: "levels", settingsRev });
  const r = render(page(1));
  await settle();
  const at = (word: string) => [...r.container.querySelectorAll(`[role=radiogroup][aria-label="Laptop's level"] [role=radio]`)].find((b) => b.textContent === word);
  const now = () => [at("Ask if risky")?.getAttribute("aria-checked"), at("Fully automatic")?.getAttribute("aria-checked"), r.container.querySelector("[role=alert]")?.textContent];
  await click(at("Fully automatic"));
  expect([asked, now()]).toEqual([[["Laptop", "automatic"]], ["true", "false", undefined]]);
  level = "automatic";
  card.resolve({ ok: true });
  r.rerender(page(2));
  await settle();
  expect(now()).toEqual(["false", "true", undefined]);
  answer = async () => ({ ok: false, why: "Laptop can't be reached now." });
  await click(at("Ask if risky"));
  expect(now()).toEqual(["false", "true", "Laptop can't be reached now."]);
  const later = Promise.withResolvers<{ ok: boolean }>();
  answer = () => later.promise;
  await click(at("Ask if risky"));
  expect(now()[2]).toBeUndefined();
  r.unmount();
  later.resolve({ ok: true });
  await settle();
  expect(asked).toEqual([["Laptop", "automatic"], ["Laptop", "ask-risky"], ["Laptop", "ask-risky"]]);
});

test("a level's answer is waited for as long as its card may stand, and a refusal comes back in the engine's own sentence", async () => {
  const { RpcCallError, CLIENT_ERR } = await import("../src/main/client");
  const engine = new MossEngine(new SealedFrames("moss")), waits: unknown[] = [];
  let refusal: Error | undefined;
  const client = { request: async (method: string, params: unknown, ms?: number) => {
    if (method !== "computer.setLevel") return ({ "bot.records": { bots: [] }, "bot.summaries": { summaries: [] }, "activity.list": { activity: [] }, "card.placement": { placements: [] } } as Record<string, unknown>)[method] ?? {};
    waits.push([params, ms! >= 10 * 60_000]);
    if (refusal !== undefined) throw refusal;
    return { applied: false, card: "k1" };
  } };
  expect((await engine.setLevel("Laptop", "automatic")).ok).toBe(false);
  engine.setConnection("connected");
  await engine.attach(client as never);
  expect(await engine.setLevel("Laptop", "automatic")).toEqual({ ok: true });
  for (const [err, why] of [[new RpcCallError(1, "Laptop can't be reached now."), "Laptop can't be reached now."], [new RpcCallError(1, "raising Laptop's level takes the user's answer"), undefined], [new RpcCallError(CLIENT_ERR.CLOSED, "Closed."), undefined]] as const) {
    refusal = err;
    expect(await engine.setLevel("Laptop", "automatic")).toEqual({ ok: false, ...(why === undefined ? {} : { why }) });
  }
  expect(waits[0]).toEqual([{ name: "Laptop", level: "automatic" }, true]);
});

test("the archive shows a bot that was archived elsewhere, and lets go of one once its deletion went through", async () => {
  let bots = [{ id: "nova", name: "Nova" }];
  bridge({ settings: async () => ({ account: { signedIn: false }, signIns: [], computers: [], devices: [] }), archivedBots: async () => bots, deleteBot: async () => true });
  const page = (botsRev: number) => h(SettingsPage, { bots: [], section: "archived", botsRev });
  const r = render(page(1));
  await settle();
  const names = () => [...r.container.querySelectorAll("[data-archived-bot]")].map((b) => b.getAttribute("data-archived-bot"));
  expect(names()).toEqual(["nova"]);
  bots = [...bots, { id: "iris", name: "Iris" }];
  r.rerender(page(2));
  await settle();
  expect(names()).toEqual(["nova", "iris"]);
  await click(r.container.querySelector("[data-delete-archived=nova]"));
  expect(names()).toEqual(["nova", "iris"]);
  // The person's yes on the card.
  bots = bots.slice(1);
  await settle(1_700);
  expect(names()).toEqual(["iris"]);
});

test("the plugins beside the chat follow a switch in Settings", async () => {
  let enabled = true;
  bridge({ plugins: async () => [{ id: "notes", name: "Notes", enabled, tools: [] }] });
  const none = () => {};
  const page = (pluginsRev: number) => h(SideStrip, { open: true, at: "plugins", bot: BOT, bots: [BOT], environment: {} as never, wide: false, onAt: none, onFile: none, onWide: none, onSettings: none, onPlugin: none, onBot: none, pluginsRev });
  const r = render(page(1));
  await settle();
  const state = () => r.container.querySelector(".side__list small")?.textContent;
  expect(state()).toBe("On");
  enabled = false;
  r.rerender(page(2));
  await settle();
  expect(state()).toBe("Off");
});

test("Join says why it was refused, in the engine's words", async () => {
  bridge({ pairJoin: async () => ({ ok: false, why: "The engine said: the other device can't be reached" }) });
  const r = render(h(SetupGuide, { setup: undefined, botName: "Juniper", initialStep: "join", onClose: () => {}, onDone: () => {} } as never));
  r.container.querySelector<HTMLInputElement>("input[type=password]")!.value = "fixture";
  await click(r.container.querySelector("[data-setup=join]"));
  expect(r.container.querySelector("[role=alert]")?.textContent).toBe("The engine said: the other device can't be reached");
});

test("a page that can't be shown, asked for again in vain, says why and can be asked for once more", async () => {
  bridge({ pageOpen: async () => undefined, send: async () => ({ ok: false, why: "MOSS isn't connected to its engine." }) });
  const r = render(h(McpPage, { bot: "juniper", callId: "c1", from: "Notes", message: "m1" }));
  await settle();
  await click(r.container.querySelector("[data-gone] button"));
  expect(r.container.querySelector("[data-gone] [role=alert]")?.textContent).toBe("MOSS isn't connected to its engine.");
  expect(r.container.querySelector("[data-gone] button")).not.toBeNull();
});

test("moving and pinning a bot while disconnected report the interruption", async () => {
  const engine = new MossEngine(new SealedFrames("moss"));
  expect(await engine.placeBot("juniper", { index: 0, pinned: false })).toBeTruthy();
  expect(await engine.pinBot("juniper", true)).toBeTruthy();
  expect(await engine.stopWork("work")).toBeTruthy();
  expect(await engine.openPage("juniper", "c")).toBe("waiting");
});

test("a connector page opens when the engine returns", async () => {
  let reads = 0;
  bridge({ pageOpen: async () => ++reads === 1 ? "waiting" : { src: "about:blank", maxHeight: 400 } });
  const r = render(h(McpPage, { bot: "juniper", callId: "c", from: "Notes", message: "m" }));
  await settle();
  expect(r.container.querySelector("[data-gone]")).toBeNull();
  await settle(1600);
  expect(r.container.querySelector("iframe")).toBeTruthy();
});

for (const section of ["levels", "devices"]) test(section + " says when it is still reading", async () => {
  bridge({ settings: async () => ({ computers: "waiting", devices: "waiting", account: "waiting", signIns: "waiting" }) });
  const r = render(h(SettingsPage, { bots: [], section }));
  await settle();
  expect(r.container.textContent).toContain("Reading settings");
});

test("Repair sign-in reads a provider again even when its row is present", async () => {
  let reads = 0;
  const setup = { ready: false, providers: [], missing: ["default-provider"], signedOut: "dark/x" };
  bridge({ setup: async () => setup, models: async () => [], setupProviders: async () => {
    reads++;
    return [{ pluginId: "moss/model-dark", name: "Dark", providers: ["dark"], auth: [{ index: 0, method: "api-key", state: "signed-out" }] }];
  } });
  const r = render(h(SetupGuide, { setup, botName: "Juniper", onClose() {}, onDone() {} } as never));
  await settle();
  const before = reads;
  await click(r.getByText("Repair sign-in"));
  expect(reads).toBe(before + 1);
});

test("a pin still waiting on the old engine cannot overwrite the next engine's order", async () => {
  const engine = new MossEngine(new SealedFrames("moss"));
  const record = { id: "juniper", name: "Juniper", mainSession: "s1", madeBy: { kind: "user" } };
  const old = Promise.withResolvers<void>();
  const attach = async () => {
    engine.setConnection("connected");
    await engine.attach({ request: async (method: string) => {
      if (method === "bot.setOrder") return old.promise;
      return ({ "bot.records": { bots: [record] }, "bot.order": { order: { pinned: [], others: [] } }, "bot.summaries": { summaries: [] }, "activity.list": { activity: [] }, "card.placement": { placements: [] } } as Record<string, unknown>)[method] ?? {};
    } } as never);
  };
  await attach();
  const pin = engine.pinBot("juniper", true);
  expect(engine.view().bots[0]?.pinned).toBe(true);
  await attach();
  old.resolve();
  expect(await pin).toBeTruthy();
  expect(engine.view().bots[0]?.pinned).not.toBe(true);
});
