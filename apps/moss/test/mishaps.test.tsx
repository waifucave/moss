// What a person does by accident: a second press while the first is still on its way, and a read that fails under something
// they are in the middle of.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";
import type { BotRow, BotSetting, MossBridge, ProviderRow, SettingsView } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: (_, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { PluginsPage } = await import("../src/window/plugins/PluginsPage");
const { PairDevice } = await import("../src/window/settings/PairDevice");
const { SettingsPage } = await import("../src/window/settings/SettingsPage");
const { SetupGuide } = await import("../src/window/setup/SetupGuide");
const { BotPanel } = await import("../src/window/bots/BotPanel");
const { SideStrip } = await import("../src/window/SideStrip");
afterEach(cleanup);

const settle = async (ms = 30): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const press = async (el: Element | null): Promise<void> => { await act(async () => { fireEvent.click(el!); }); };
/** A bridge of just these calls; every other one says the engine has nothing to say yet. */
function bridge(stub: Partial<MossBridge>): void {
  (window as unknown as { moss: unknown }).moss = new Proxy(stub, {
    get: (t, k: string) => (t as Record<string, unknown>)[k] ?? (k.startsWith("on") ? () => () => {} : () => Promise.resolve({ waiting: true })),
  });
}
/** A call that answers when the test says so. */
function held<T>(answer: T) {
  const calls: unknown[][] = [], go: (() => void)[] = [];
  const call = (...args: unknown[]): Promise<T> => { calls.push(args); return new Promise((res) => go.push(() => res(answer))); };
  return { call, calls, answer: async () => { await act(async () => { for (const f of go.splice(0)) f(); }); } };
}

test("a plugin's address added twice while it is read installs it once", async () => {
  const add = held({ ok: true as const });
  bridge({ plugins: async () => [], addPlugin: add.call as never });
  const r = render(h(PluginsPage, {}));
  await settle();
  const field = r.container.querySelector<HTMLInputElement>(".add__row input")!;
  await act(async () => { fireEvent.change(field, { target: { value: "npm:moss-tides" } }); });
  const button = () => [...r.container.querySelectorAll<HTMLButtonElement>(".add__row button")];
  await press(button()[0]!);
  await press(button()[0]!);
  await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
  expect(add.calls).toEqual([[{ link: "npm:moss-tides" }]]);
  expect(button().map((b) => b.disabled)).toEqual([true, true, true]);
  await add.answer();
  expect(button().map((b) => b.disabled)).toEqual([true, false, false]);
});

test("the Return that takes a word from an input method adds no plugin", async () => {
  const add = held({ ok: true as const });
  bridge({ plugins: async () => [], addPlugin: add.call as never });
  const r = render(h(PluginsPage, {}));
  await settle();
  const field = r.container.querySelector<HTMLInputElement>(".add__row input")!;
  await act(async () => { fireEvent.change(field, { target: { value: "npm:moss-tides" } }); });
  await act(async () => { fireEvent.keyDown(field, { key: "Enter", isComposing: true }); });
  await act(async () => { fireEvent.keyDown(field, { key: "Enter", keyCode: 229 }); });
  expect(add.calls).toEqual([]);
});

test("the plugins are read again when something of them changed, such as the OK on their card", async () => {
  let on = false;
  bridge({ plugins: async () => [{ id: "tides", name: "Tides", enabled: on, tools: [] }] });
  const r = render(h(PluginsPage, { rev: 0 }));
  await settle();
  expect(r.container.querySelector("[data-plugin=tides] .chip--paused")).not.toBeNull();
  on = true;
  r.rerender(h(PluginsPage, { rev: 1 }));
  await settle();
  expect(r.container.querySelector("[data-plugin=tides] .chip--paused")).toBeNull();
});

test("Show a code and Join pressed again while they are asked ask once", async () => {
  const begin = held({ ok: true as const }), join = held({ ok: true as const });
  bridge({ pairBegin: begin.call as never, pairJoin: join.call as never });
  const r = render(h(PairDevice, { pairing: undefined }));
  const show = () => r.container.querySelector<HTMLButtonElement>("[data-pair-begin]")!;
  await press(show());
  await press(show());
  expect([begin.calls.length, show().disabled]).toEqual([1, true]);
  await begin.answer();
  expect(show().disabled).toBe(false);
  await act(async () => { fireEvent.change(r.container.querySelector("[data-pair-code]")!, { target: { value: "one two" } }); });
  await press(r.container.querySelector("[data-pair-join]"));
  // While it joins nothing else is begun, so there is something to see that it works on it.
  expect([join.calls.length, show().disabled, r.container.querySelector<HTMLInputElement>("[data-pair-code]")!.disabled]).toEqual([1, true, true]);
  await join.answer();
  expect(show().disabled).toBe(false);
});

test("Bring back pressed twice brings the bot back once and says so", async () => {
  const asked: string[] = [], answer: (() => void)[] = [];
  let back = false;
  const settings: SettingsView = { account: { signedIn: false }, signIns: [], computers: [], devices: [] };
  // The engine answers in the order it was asked, and a bot that is back can't be brought back again.
  bridge({ settings: async () => settings, archivedBots: async () => (back ? [] : [{ id: "nova", name: "Nova" }]),
    restoreBot: ((id: string) => new Promise<boolean>((res) => { asked.push(id); answer.push(() => { const first = !back; back = true; res(first); }); })) as never });
  const r = render(h(SettingsPage, { bots: [], section: "archived" }));
  await settle();
  const button = () => r.container.querySelector("[data-archived-bot=nova] button");
  await press(button());
  await press(button());
  await act(async () => { for (const f of answer.splice(0)) f(); });
  await settle();
  expect(r.container.textContent).toContain("Nova is back");
  expect(asked).toEqual(["nova"]);
});

test("the setup guide keeps a key being typed when the providers can't be read again", async () => {
  let away = false;
  const rows: ProviderRow[] = [{ pluginId: "moss/model-tides", name: "Tides", auth: [{ index: 0, method: "api-key", state: "signed-out" }] }];
  bridge({ setupProviders: async () => (away ? { waiting: true as const } : rows), setup: async () => ({ waiting: true as const }) });
  const guide = (providers: string[]) => h(SetupGuide, { setup: { ready: false, missing: [], providers, dismissed: false }, botName: "MOSS", initialStep: "providers" as const, onClose() {}, onDone() {}, reaskMs: () => 60_000 });
  const r = render(guide([]));
  await settle();
  const head = r.container.querySelector("[data-setup-provider] .setup__provider-head")!;
  if (r.container.querySelector("[data-key-field]") === null) await press(head);
  await act(async () => { fireEvent.change(r.container.querySelector("[data-key-field]")!, { target: { value: "half a key" } }); });
  away = true;
  r.rerender(guide(["elsewhere"]));
  await settle();
  expect(r.container.querySelector<HTMLInputElement>("[data-key-field]")?.value).toBe("half a key");
});

/** A bot's settings, on its plugin's tab or on one of MOSS's own. */
async function botPanel(tab: string, stub: Partial<MossBridge>, onClose: () => void = () => {}) {
  bridge({ botRecord: async () => ({ id: "juniper", name: "Juniper", instructionsBytes: 9 }), botSettings: async () => [], ...stub });
  const r = render(h(BotPanel, { bot: { id: "juniper", name: "Juniper", mood: "idle" } as unknown as BotRow, onClose, tab }));
  await settle();
  return r;
}
const setting = (row: Pick<BotSetting, "key" | "type" | "title"> & Partial<BotSetting>): BotSetting => ({ pluginId: "moss/tides", pluginName: "Tides", set: false, ...row });

test("a plugin's setting the engine didn't take says so", async () => {
  const r = await botPanel("plugin:moss/tides", { botSettings: async () => [setting({ key: "loud", type: "boolean", title: "Loud", value: false })], setBotSetting: async () => false });
  await press(r.container.querySelector("[role=switch]"));
  await settle();
  expect(r.container.querySelector(".add__note")?.textContent).toBe("MOSS couldn’t confirm the change. Check the current setting.");
});

test("the Return that takes a word from an input method sets no plugin setting", async () => {
  const sent: unknown[] = [];
  const r = await botPanel("plugin:moss/tides", { botSettings: async () => [setting({ key: "harbour", type: "string", title: "Harbour", value: "" })], setBotSetting: async (_b, _p, _k, v) => { sent.push(v); return true; } });
  const field = r.container.querySelector<HTMLInputElement>(".ma2-setting__control input")!;
  await act(async () => { fireEvent.change(field, { target: { value: "みなと" } }); });
  await act(async () => { fireEvent.keyDown(field, { key: "Enter", isComposing: true }); });
  await act(async () => { fireEvent.keyDown(field, { key: "Enter", keyCode: 229 }); });
  expect(sent).toEqual([]);
  await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
  expect(sent).toEqual(["みなと"]);
});

test("Escape keeps a bot's settings open over instructions typed and not saved", async () => {
  let closed = 0;
  const r = await botPanel("instructions", { botInstructions: async () => ({ text: "Be brief." }) }, () => { closed++; });
  const field = r.container.querySelector<HTMLTextAreaElement>("[data-instructions-text]")!;
  await act(async () => { fireEvent.change(field, { target: { value: "Be brief and kind." } }); });
  await act(async () => { fireEvent.keyDown(field, { key: "Escape" }); });
  expect(closed).toBe(0);
  await act(async () => { fireEvent.change(field, { target: { value: "Be brief." } }); });
  await act(async () => { fireEvent.keyDown(field, { key: "Escape" }); });
  expect(closed).toBe(1);
});

test("the Escape that only cancels a conversion leaves the routines search as typed", async () => {
  bridge({});
  const bot = { id: "juniper", name: "Juniper", mood: "idle" } as unknown as BotRow;
  const none = () => {};
  const r = render(h(SideStrip, { open: true, at: "routines", bot, bots: [bot], environment: {} as never, wide: false, onAt: none, onFile: none, onWide: none, onSettings: none, onPlugin: none, onBot: none }));
  await settle();
  const field = r.container.querySelector<HTMLInputElement>(".library__foot input")!;
  await act(async () => { fireEvent.change(field, { target: { value: "あさ" } }); });
  await act(async () => { fireEvent.keyDown(field, { key: "Escape", isComposing: true }); });
  await act(async () => { fireEvent.keyDown(field, { key: "Escape", keyCode: 229 }); });
  expect(field.value).toBe("あさ");
  await act(async () => { fireEvent.keyDown(field, { key: "Escape" }); });
  expect(field.value).toBe("");
});
