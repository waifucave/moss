// What starts a routine a person makes or changes by hand, over the app's own engine seam and the fake engine: every kind the engine offers, one whose service
// isn't connected, one the engine refuses, and an older engine, where a time is all there is.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEndpoint, dial } from "../src/main/client";
import { mossHello } from "../src/main/connection";
import { MossEngine, routineEditOf, routineNewOf } from "../src/main/engine";
import { SealedFrames } from "../src/main/sealed";
import type { MossBridge } from "../src/shared/view";
import { startFakeEngine, type FakeEngineOptions } from "./fake-engine/engine";
import { sampleStarts } from "./fake-engine/routine-starts";
import en from "../src/window/locales/en.json";
import ja from "../src/window/locales/ja.json";

GlobalRegistrator.register();
const { act, cleanup, render, fireEvent } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { Routines, SidePanel } = await import("../src/window/panel/SidePanel");
const { showLanguage } = await import("../src/window/window-text");
const closers: (() => unknown)[] = [];
afterEach(async () => { cleanup(); showLanguage("en"); for (const c of closers.splice(0).reverse()) await c(); });
afterAll(async () => { await GlobalRegistrator.unregister(); });

const q = <T extends Element = HTMLInputElement>(selector: string): T | null => document.querySelector<T>(selector);
async function until(what: () => unknown): Promise<void> {
  for (const end = Date.now() + 5_000; !what();) {
    if (Date.now() > end) throw new Error("timed out");
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
}
const change = async (selector: string, value: string) => act(async () => { fireEvent.change(q(selector)!, { target: { value } }); });
const press = async (selector: string) => act(async () => { fireEvent.click(q(selector)!); });
const save = () => q<HTMLButtonElement>("[data-routine-save]")!;
const kinds = () => [...document.querySelectorAll("[data-routine-start] option")].map((o) => o.getAttribute("value"));

type Options = Pick<FakeEngineOptions, "routineStarts" | "routineTriggers" | "routineOn">;
const JUNIPER = { id: "juniper", name: "Juniper", mood: "idle", unread: false } as const;
async function open(o: Options, panel = false) {
  const home = mkdtempSync(join(tmpdir(), "routine-starts-"));
  closers.push(() => rmSync(home, { recursive: true, force: true }));
  const e = await startFakeEngine({ home, ...o });
  closers.push(() => e.close());
  const client = (await dial(daemonEndpoint(home)))!;
  closers.push(() => client.close());
  await client.request("protocol.prove", { nonce: "n" });
  await client.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
  const engine = new MossEngine(new SealedFrames("moss"));
  engine.setConnection("connected");
  await engine.attach(client);
  const plugins: string[] = [];
  // As main takes them from the window (index.ts), but for the press it looks for.
  window.moss = {
    routines: (b: string) => engine.routines(b), routineStarts: (b: string) => engine.routineStarts(b), connectPart: (p: string) => engine.connectPart(p), pictures: async () => [], routineInstructions: (b: string, id: string) => engine.routineInstructions(b, id),
    createRoutine: (b: string, r: unknown) => engine.createRoutine(b, routineNewOf(structuredClone(r))!), editRoutine: (b: string, id: string, p: unknown) => engine.editRoutine(b, id, routineEditOf(structuredClone(p))!),
  } as unknown as MossBridge;
  await act(async () => { const onPlugin = (id: string) => { plugins.push(id); };
    render(panel ? h(SidePanel, { bot: JUNIPER, onPlugin, onClose: () => {} }) : h(Routines, { front: true, bot: JUNIPER, onPlugin })); });
  await until(() => q("[data-routine-new]"));
  const calls = (method: string) => e.calls().filter((c) => c.method === method).map((c) => c.params as Record<string, unknown>);
  return { plugins, calls, o };
}
async function fresh(o: Options, panel = false) {
  const w = await open(o, panel);
  await press("[data-routine-new]");
  await change("[data-routine-name]", "Morning");
  await change("[data-routine-instructions]", "Tell me.");
  return w;
}
const here = (...unconnected: Parameters<typeof sampleStarts>) => ({ routineStarts: { computer: "Studio", starts: sampleStarts(...unconnected) } });

test("how many can be rubbed out and typed again, and nothing is saved while the field is empty", async () => {
  const { calls } = await fresh(here());
  await change("[data-routine-often]", "every");
  const count = () => q("[data-routine-count]")!;
  await change("[data-routine-count]", "");
  expect([count().value, save().disabled]).toEqual(["", true]);
  // Leaving the field keeps it as it is: nothing puts the old number back under a press on Save.
  await act(async () => { fireEvent.blur(count()); });
  expect([count().value, save().disabled]).toEqual(["", true]);
  await change("[data-routine-count]", "5");
  expect([count().value, save().disabled]).toEqual(["5", false]);
  await press("[data-routine-save]");
  await until(() => calls("routine.create").length === 1);
  expect(calls("routine.create")[0]!.schedule).toBe("every 5h");
});

test("a half written routine is still there when the list can't be read again", async () => {
  await fresh(here());
  window.moss!.routines = async () => ({ waiting: true });
  await act(async () => { window.dispatchEvent(new Event("focus")); await new Promise((r) => setTimeout(r, 20)); });
  expect(q("[data-routine-form]")).not.toBeNull();
  expect([q("[data-routine-name]")!.value, q<HTMLTextAreaElement>("[data-routine-instructions]")!.value]).toEqual(["Morning", "Tell me."]);
});

/** Each kind with what is written in its form, and what goes to the engine. */
const MADE: [type: string, fields: Record<string, string>][] = [
  ["slack", { in: "#general", words: "invoice" }], ["page", { url: "https://example.com/tickets", part: "Tickets" }], ["gmail", { from: "anna@example.com" }],
  ["calendar", { before: "1h" }], ["calendar", {}], ["webhook", {}],
];
for (const [type, fields] of MADE) {
  test(`a routine is made that ${type} starts${Object.keys(fields).length === 0 ? ", with nothing filled in" : ""}`, async () => {
    const { calls } = await fresh(here());
    await until(() => q("[data-routine-start]"));
    expect(kinds()).toEqual(["schedule", "slack", "page", "gmail", "calendar", "webhook"]);
    await change("[data-routine-start]", type);
    expect(q("[data-routine-time]")).toBeNull();
    for (const [key, value] of Object.entries(fields)) await change(`[data-routine-field=${key}]`, ` ${value} `);
    await press("[data-routine-save]");
    await until(() => q("[data-routine-form]") === null);
    expect(calls("routine.create")).toEqual([{ bot: "juniper", name: "Morning", instructions: "Tell me.", thread: "fork", trigger: { type, fields } }]);
    await until(() => document.querySelectorAll("[data-routine]").length === 6);
  });
}

test("the bot's sign-in for a page is a switch: on it goes with the rest, off it isn't sent", async () => {
  for (const on of [true, false]) {
    const { calls } = await fresh(here());
    await until(() => q("[data-routine-start]"));
    await change("[data-routine-start]", "page");
    await change("[data-routine-field=url]", "https://example.com/tickets");
    const own = q("[data-routine-field=browser]")!;
    expect([own.getAttribute("role"), own.getAttribute("aria-label"), own.checked]).toEqual(["switch", "Use the bot’s sign-in", false]);
    await press("[data-routine-field=browser]");
    if (!on) await press("[data-routine-field=browser]");
    expect(q("[data-routine-field=browser]")!.checked).toBe(on);
    await press("[data-routine-save]");
    await until(() => calls("routine.create").length === 1);
    expect(calls("routine.create")[0]!.trigger).toEqual({ type: "page", fields: { url: "https://example.com/tickets", ...(on ? { browser: "bot" } : {}) } });
    cleanup();
  }
});

test("the switch of a routine that is there is as its file has it, and turning it goes alone", async () => {
  const page = sampleStarts().find((s) => s.type === "page")!;
  for (const [had, sent] of [[{ browser: "bot" }, ""], [{}, "bot"]] as const) {
    const { calls } = await open({ ...here(), routineTriggers: { "juniper-prices": { ...page, fields: { url: "https://example.com", ...had } } } });
    await press("[data-routine=juniper-prices] [data-routine-edit]");
    await until(() => q("[data-routine-trigger]"));
    expect(q("[data-routine-field=browser]")!.checked).toBe("browser" in had);
    await press("[data-routine-field=browser]");
    await press("[data-routine-save]");
    await until(() => calls("routine.edit").length === 1);
    expect(calls("routine.edit")[0]!.patch).toEqual({ trigger: { type: "page", fields: { browser: sent } } });
    cleanup();
  }
});

test("an older engine that has no switch for it: the field to write in stays, in both languages", async () => {
  const older = sampleStarts().map((s) => s.type !== "page" ? s : { ...s, form: s.form.map(({ only: _, ...f }) => f.key === "browser" ? { ...f, title: "Use the bot’s sign-in (bot)" } : f) });
  showLanguage("ja");
  const { calls } = await fresh({ routineStarts: { computer: "Studio", starts: older } });
  await until(() => q("[data-routine-start]"));
  await change("[data-routine-start]", "page");
  expect([q("[data-routine-field=browser]")!.type, q("[data-routine-field=browser]")!.parentElement!.textContent]).toEqual(["text", "ボットのログインを使う（bot）"]);
  await change("[data-routine-field=url]", "https://example.com");
  await change("[data-routine-field=browser]", "bot");
  await press("[data-routine-save]");
  await until(() => calls("routine.create").length === 1);
  expect(calls("routine.create")[0]!.trigger).toEqual({ type: "page", fields: { url: "https://example.com", browser: "bot" } });
});

test("a page needs its address before it can be made, and going back to a time sends the time alone", async () => {
  const { calls } = await fresh(here());
  await until(() => q("[data-routine-start]"));
  await change("[data-routine-start]", "page");
  expect([save().disabled, q("[data-routine-field=url]")!.maxLength]).toEqual([true, 2000]);
  await change("[data-routine-field=url]", "https://example.com");
  expect(save().disabled).toBe(false);
  await change("[data-routine-start]", "schedule");
  await press("[data-routine-save]");
  await until(() => calls("routine.create").length === 1);
  expect(calls("routine.create")).toEqual([{ bot: "juniper", name: "Morning", instructions: "Tell me.", thread: "fork", schedule: "0 9 * * *" }]);
});

test("a service that isn't connected stands there with one line and the way to connect it; once it is, the form goes on with what was written", async () => {
  const { plugins, calls, o } = await fresh(here("slack"));
  await until(() => q("[data-routine-start]"));
  expect(kinds().at(-1)).toBe("slack");
  await change("[data-routine-start]", "slack");
  expect([q("[data-routine-connect]")!.textContent, save().disabled, q("[data-routine-field]")]).toEqual(["Connect Slack to use this.Connect", true, null]);
  await press("[data-routine-connect] button");
  expect(plugins).toEqual(["plugin:moss/slack."]);
  o.routineStarts!.starts = sampleStarts();
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await until(() => q("[data-routine-field=in]"));
  await press("[data-routine-save]");
  await until(() => calls("routine.create").length === 1);
  expect(calls("routine.create")[0]).toMatchObject({ name: "Morning", trigger: { type: "slack", fields: {} } });
});

test("one of the Mac's own apps is connected by its card, asked for by the press; once it is on, the form goes on by itself", async () => {
  const { plugins, calls, o } = await fresh(here("mac-calendar"));
  await until(() => q("[data-routine-start]"));
  await change("[data-routine-start]", "calendar");
  expect(q("[data-routine-connect] span")!.textContent).toBe("Connect Apple Calendar to use this.");
  await press("[data-routine-connect] button");
  await until(() => calls("plugin.install").length === 1);
  expect([calls("plugin.install"), plugins]).toEqual([[{ source: { from: "part", id: "moss/mac-calendar" } }], []]);
  o.routineStarts!.starts = sampleStarts();
  await until(() => q("[data-routine-field=before]"));
});

test("the routines in a bot's own panel lead to the service's page as well", async () => {
  const { plugins } = await fresh(here("slack"), true);
  await until(() => q("[data-routine-start]"));
  await change("[data-routine-start]", "slack");
  await press("[data-routine-connect] button");
  expect(plugins).toEqual(["plugin:moss/slack."]);
});

test("a routine that is on another environment than its bot isn't told what is missing where the bot runs", async () => {
  const page = sampleStarts().find((s) => s.type === "page")!, { calls } = await open({ routineOn: "Attic", routineStarts: { computer: "Studio", starts: [{ ...page, connect: { plugin: "moss/slack", name: "Slack" } }] }, routineTriggers: { "juniper-prices": { ...page, fields: { url: "https://example.com" } } } });
  await press("[data-routine=juniper-prices] [data-routine-edit]");
  await until(() => calls("routine.starts").length > 0 && q("[data-routine-trigger]"));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(q("[data-routine-connect]")).toBeNull();
});

test("where the bot runs on another environment, the line names it, and Settings here isn't offered for it", async () => {
  await fresh({ routineStarts: { computer: "Attic", starts: sampleStarts("google") } });
  await until(() => q("[data-routine-start]"));
  await change("[data-routine-start]", "gmail");
  expect([q("[data-routine-connect]")!.textContent!.trim(), q("[data-routine-connect] button")]).toEqual(["Connect Google on Attic to use this.", null]);
});

test("an older engine that doesn't know the call: a time is all there is, without a word about it, and it is made as before", async () => {
  const { calls } = await fresh({});
  await until(() => calls("routine.starts").length > 0);
  expect([q("[data-routine-start]"), q("[data-routine-said]"), q("[data-routine-time]") !== null]).toEqual([null, null, true]);
  await press("[data-routine-save]");
  await until(() => calls("routine.create").length === 1);
  expect(calls("routine.create")).toEqual([{ bot: "juniper", name: "Morning", instructions: "Tell me.", thread: "fork", schedule: "0 9 * * *" }]);
});

test("what the engine refuses says why at the form, which stays as it was written; closed meanwhile, it stands in the bot's card", async () => {
  const { calls } = await fresh(here());
  await until(() => q("[data-routine-start]"));
  await change("[data-routine-start]", "gmail");
  await change("[data-routine-field=every]", "1m");
  await press("[data-routine-save]");
  await until(() => q("[data-routine-form] [data-routine-said]"));
  expect(q("[data-routine-said]")!.textContent).toContain("MOSS looks every 10 minutes at the closest");
  expect([q("[data-routine-field=every]")!.value, q("[data-routine-name]")!.value, save().disabled]).toEqual(["1m", "Morning", false]);
  await act(async () => { fireEvent.click(save()); fireEvent.click(q("[data-routine-cancel]")!); });
  await until(() => calls("routine.create").length === 2 && q("[data-routine-said]"));
  expect([q("[data-routine-form]"), q("[data-routine-said]")!.textContent]).toEqual([null, expect.stringContaining("Morning: ") as unknown as string]);
});

for (const start of sampleStarts().filter((s) => s.type !== "webhook")) {
  test(`a routine that ${start.type} starts is changed: only the changed field goes`, async () => {
    const { calls } = await open({ ...here(), routineTriggers: { "juniper-prices": { type: start.type, title: start.title, form: start.form, fields: { [start.form[0]!.key]: "before" } } } });
    await press("[data-routine=juniper-prices] [data-routine-edit]");
    await until(() => q("[data-routine-trigger]"));
    expect([q("[data-routine-start]"), q(`[data-routine-field=${start.form[0]!.key}]`)!.value]).toEqual([null, "before"]);
    await change(`[data-routine-field=${start.form[1]!.key}]`, "after");
    await press("[data-routine-save]");
    await until(() => calls("routine.edit").length === 1);
    expect(calls("routine.edit")[0]).toEqual({ bot: "juniper", id: "juniper-prices", patch: { trigger: { type: start.type, fields: { [start.form[1]!.key]: "after" } } } });
  });
}

test("a routine whose service isn't connected any more says so in its form, and its words can be changed all the same", async () => {
  const [page] = sampleStarts().filter((s) => s.type === "page");
  const { calls } = await open({ routineStarts: { computer: "Studio", starts: [{ ...page!, connect: { plugin: "moss/slack", name: "Slack" } }] }, routineTriggers: { "juniper-prices": { ...page!, fields: { url: "https://example.com" } } } });
  await press("[data-routine=juniper-prices] [data-routine-edit]");
  await until(() => q("[data-routine-connect]") && q("[data-routine-instructions]"));
  await change("[data-routine-instructions]", "Look again.");
  await press("[data-routine-save]");
  await until(() => calls("routine.edit").length === 1);
  expect(calls("routine.edit")[0]!.patch).toEqual({ instructions: "Look again." });
});

test("the window sends one start alone: with both, or none, nothing is asked of the engine", () => {
  const made = { name: "Morning", instructions: "Tell me." }, trigger = { type: "slack", fields: {} };
  expect([routineNewOf(made), routineNewOf({ ...made, schedule: "every 6h", trigger })]).toEqual([undefined, undefined]);
  expect([routineNewOf({ ...made, trigger }), routineNewOf({ ...made, schedule: "every 6h" })]).toEqual([{ ...made, trigger }, { ...made, schedule: "every 6h" }]);
});

test("every title and field a bundled plugin's trigger has is said in Japanese too", async () => {
  const own = new Map(Object.entries(en.strings).filter(([k]) => k.startsWith("moss.bots.trigger.")).map(([k, v]) => [v as string, k]));
  const words = sampleStarts().filter((s) => s.type !== "webhook").flatMap((s) => [s.title, ...s.form.map((f) => f.title)]);
  expect(words.filter((w) => !own.has(w) || (ja.strings as Record<string, unknown>)[own.get(w)!] === w)).toEqual([]);
  showLanguage("ja");
  await fresh(here("google"));
  await until(() => q("[data-routine-start]"));
  await change("[data-routine-start]", "slack");
  expect([q("option[value=slack]")!.textContent, q("[data-routine-field=in]")!.parentElement!.textContent]).toEqual(["Slackにメッセージが届いたとき", "チャンネルまたは相手"]);
  await change("[data-routine-start]", "gmail");
  expect(q("[data-routine-connect] button")!.textContent).toBe("接続");
});
