// `Settings` of a coding session's agent: the default bot's own tools with its cards, and what stays the person's.
import { expect, test } from "bun:test";
import { settingsCall } from "../../src/agents/bridge/settings";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import type { ApprovalRequest } from "../../src/contracts/approval-broker";
import type { TurnInput } from "../../src/contracts/session-host";
import { settingsAtAttachment, settingsTools, type SettingsTools } from "../../src/settings-list/bot-tools";
import { PROXY_ADDRESS, PROXY_SIGN_IN, type BrowserProxyRow, type SettingsSources } from "../../src/settings-list/entries";
import { SettingsList } from "../../src/settings-list/service";

function world(o: { attachment?: SettingsTools["attachment"]; yes?: boolean; started?: TurnInput; readOnly?: boolean } = {}) {
  const box = { level: "ask-risky", app: "ask", proxy: { mode: "off", address: "" } as BrowserProxyRow }, asked: ApprovalRequest[] = [];
  let start: string | undefined;
  const sources: SettingsSources = {
    self: () => ({ name: "Studio", device: "a".repeat(32), os: "macos", level: box.level as never, codingStart: (start ?? box.level) as never }), setCodingStart: async (level) => { start = level; }, mainName: () => "Studio",
    call: async () => ({}), setLevel: async (level: string) => { box.level = level; }, attach: () => undefined, setAttach: async () => {}, pluginsWithSettings: () => [], storedKeys: async () => [], botsHere: async () => [],
    apps: () => [{ row: "opensky:com.apple.TextEdit", name: "TextEdit", answer: box.app as never, at: 1 }], setApp: (_row, answer) => { box.app = answer; }, appIcon: () => null,
    browserProxy: () => box.proxy, setBrowserProxy: async (row) => { box.proxy = row; },
  };
  const list = new SettingsList({
    sources, computers: () => [{ name: "Studio", device: "a".repeat(32), self: true, online: true }], peerFeatures: () => [], request: async () => ({}), store: { read: () => ({}), write: () => {} }, emit: () => {}, now: () => 1,
  });
  const deps: SettingsTools = {
    ...(o.attachment ? { attachment: o.attachment } : {}),
    list, session: "code_1", home: "/nowhere", origin: () => (o.started === undefined ? "user" : "agent"), ...(o.started === undefined ? {} : { started: () => o.started }), granted: () => true, nameOf: () => "Tests",
    routines: () => undefined, step: async () => ({}), dispatch: async () => ({}), request: async (r) => { asked.push(r); return o.yes === true; },
  };
  const tools = settingsTools(deps).map(def => settingsAtAttachment(deps, def));
  return { box, asked, tools, call: (input: unknown) => settingsCall(input, { tools, readOnly: o.readOnly === true }) };
}
const titles = (asked: ApprovalRequest[]) => asked.map((r) => (r.fields.title as { text: string }).text);
const APP = "opensky:com.apple.TextEdit";

test("it finds, reads and changes one, and says how to undo it; what narrows needs no card", async () => {
  const w = world();
  expect(JSON.parse((await w.call({ do: "search", query: "another bot settings" })).text).note).toContain("Among bots");
  const found = await w.call({ do: "search", query: "level" });
  expect([found.isError, found.text]).toEqual([false, expect.stringContaining("computer.level")]);
  expect(JSON.parse((await w.call({ do: "get", id: APP })).text)).toMatchObject({ value: "ask" });
  const set = await w.call({ do: "set", id: APP, value: "refuse" });
  expect([set.isError, set.text, w.box.app]).toEqual([false, expect.stringContaining("Undo by setting"), "refuse"]);
  expect((await w.call({ do: "set", id: "computer.level", value: "read-only" })).isError).toBe(true);
  expect([w.box.level, w.asked.length]).toEqual(["ask-risky", 0]);
});

for (const saved of ["read-only", "ask", "accept-edits"]) test(`an agent can only lower either saved level from ${saved}`, async () => {
  for (const id of ["computer.level", "coding.startLevel"]) {
    const w = world({ yes: true });
    w.box.level = saved;
    const change = await w.call({ do: "set", id, value: "ask-risky" });
    expect(change.isError).toBe(saved !== "accept-edits");
    if (change.isError) expect(change.text).toContain("Only the person raises");
    expect(w.asked).toHaveLength(0);
    expect(w.box.level).toBe(id === "computer.level" && saved === "accept-edits" ? "ask-risky" : saved);
  }
});

test("what lets agents do more waits for the person's yes; a level never goes up from here, yes or not", async () => {
  for (const yes of [false, true]) {
    const w = world({ yes });
    expect((await w.call({ do: "set", id: APP, value: "always" })).isError).toBe(!yes);
    expect([w.box.app, titles(w.asked)]).toEqual([yes ? "always" : "ask", ["Always allow this app?"]]);
    const raise = await w.call({ do: "set", id: "computer.level", value: "automatic" });
    expect([raise.isError, raise.text, w.box.level, w.asked.length]).toEqual([true, "No change made. Only the person raises a level: in Settings, Approval level, on Studio.", "ask-risky", 1]);
  }
});

test("in a turn the person didn't start, every change is a card that says who wanted it; at read only it changes nothing and still reads", async () => {
  const w = world({ yes: true, started: { from: "session", session: "code_2", text: "Turn it off", depth: 1 } as never });
  expect((await w.call({ do: "set", id: APP, value: "refuse" })).isError).toBe(false);
  expect(titles(w.asked)).toEqual(["Change this setting?"]);
  expect(JSON.stringify(w.asked[0])).toContain("The session Tests");
  expect(w.asked[0]).toMatchObject({ session: "code_1" });
  expect(w.asked[0]!.bot).toBeUndefined();
  const r = world({ readOnly: true });
  expect([(await r.call({ do: "set", id: APP, value: "refuse" })).isError, r.box.app, (await r.call({ do: "search" })).isError]).toEqual([true, "ask", false]);
  expect((await r.call({ do: "action", action: "home.erase" })).text).toBe("Settings takes do: search, get, set, tools, set_tools.");
});

test("the built-in browser's proxy waits for the person's yes, also in the person's own turn; one MOSS can't use is said in Settings' own sentence", async () => {
  for (const yes of [false, true]) {
    const w = world({ yes });
    expect((await w.call({ do: "set", id: "browser.proxyAddress", value: "http://proxy.test:3128" })).isError).toBe(!yes);
    expect([w.box.proxy, titles(w.asked)]).toEqual([yes ? { mode: "explicit", address: "http://proxy.test:3128" } : { mode: "off", address: "" }, ["Change the proxy of the built-in browser?"]]);
    for (const [value, said] of [["http://me:word@proxy.test:1", PROXY_SIGN_IN], ["proxy.test", PROXY_ADDRESS]] as const) {
      expect(await w.call({ do: "set", id: "browser.proxyAddress", value })).toEqual({ isError: true, text: `No change made. ${said}` });
    }
    expect((await w.call({ do: "set", id: "browser.proxy", value: "off" })).isError).toBe(false);
    expect([w.box.proxy.mode, w.asked.length]).toEqual(["off", 1]);
  }
});

test("its card is the session's own, and names no bot", async () => {
  const w = world();
  await w.call({ do: "set", id: APP, value: "always" });
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic" });
  const card = new Promise<unknown>((done) => { broker.watch((e) => { if (e.type === "requested") { done(e.card); broker.cancelSession("code_1"); } }); });
  expect((await broker.request(w.asked[0]!, {})).allowed).toBe(false);
  expect(await card).toMatchObject({ session: "code_1", fields: { title: { text: "Always allow this app?" } } });
  expect(await card).not.toHaveProperty("bot");
});

test("settings use the live attachment with a stable schema", async () => {
  let name = "Laptop";
  const w = world({ attachment: { self: "Studio", current: () => name } });
  const call = { do: "set", id: APP, value: "refuse", environment_id: "Studio" };
  expect(w.tools.find(t => t.name === "SettingsSet")!.inputSchema).not.toHaveProperty("properties.environment_id");
  expect(await w.call(call)).toEqual({ text: "That is on Studio. Call attach_environment with Studio first.", isError: true });
  expect(w.box.app).toBe("ask");
  expect(w.asked).toEqual([]);
  name = "Studio";
  expect((await w.call(call)).isError).toBe(false);
  expect(w.box.app).toBe("refuse");
  expect(JSON.parse((await w.call({ do: "get", id: APP })).text).value).toBe("refuse");
});

test("a routine action remains available while attached elsewhere", async () => {
  const calls: unknown[] = [];
  const def = settingsAtAttachment({ attachment: { self: "Studio", current: () => "Laptop" } } as SettingsTools, {
    name: "SettingsAction", description: "", inputSchema: {},
    run: async input => { calls.push(input); return { text: "done", isError: false }; },
  });
  const action = { action: "routine.list", params: {} };
  expect((await def.run(action)).isError).toBe(false);
  expect((await def.run({ action: "plugin.list", params: {} })).text).toContain("attach_environment with Studio");
  expect(calls).toEqual([action]);
});
