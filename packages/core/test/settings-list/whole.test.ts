// A settings list too long for its record, read on another of the person's environments (settings-list/whole.ts): over real links, the real door between
// environments and the real record stream.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEVICES_METHODS, LINK_FEATURE_SETTINGS, SETTINGS_LIST_METHODS, type Caller, type SettingsComputerList } from "@waifucave/moss-protocol";
import { NOT_CARRIED } from "../../src/agents/older-place";
import { AnyPlace } from "../../src/agents/places";
import { SystemClock } from "../../src/clock/system-clock";
import { ContractError } from "../../src/contracts/common";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import { laneMethodHandlers, personMethods } from "../../src/ipc/moss";
import { deviceOfComputer } from "../../src/links/bot-relay";
import { makeLinkCluster } from "../../src/links/testing";
import { actHere, KeptThere } from "../../src/sessions/kept-there";
import { readRuleMethods } from "../../src/settings-list/reads";
import { settingsListMethods } from "../../src/settings-list/rpc";
import { SettingsList } from "../../src/settings-list/service";
import type { SettingsCaller } from "../../src/settings-list/who";
import { holdsAll, SettingsChangedThere, WholeLists } from "../../src/settings-list/whole";
import { settingsListWiring } from "../../src/settings-list/wiring";

setDefaultTimeout(30_000);
const APP: Caller = { kind: "user", client: "app" }, PHONE: Caller = { kind: "user", client: "ios", device: "f".repeat(32) };
const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => { for (const s of stops.reverse()) await s(); stops = []; });

async function until<T>(what: string, look: () => T | undefined | false | Promise<T | undefined | false>, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const v = await look();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await Bun.sleep(10);
  }
}

/** The plugins whose fields make Beta's list long: far over what a record holds, under what one from before `whole` takes. */
const PLUGINS = 40, FIELDS = 8;
const NAME = "with a name that is long too ".repeat(4).trim();
const LONG = "what it is for, in a sentence that is as long as such a sentence gets. ".repeat(3);

async function world(names: readonly string[], older: readonly string[] = [], plugins = PLUGINS, beforeWhole: readonly string[] = []) {
  const c = await makeLinkCluster(names, { clock, transport: { features: [LINK_FEATURE_SETTINGS] } });
  stops.push(() => c.close());
  const make = async (name: string, long: boolean) => {
    const d = c.devices.get(name)!, home = mkdtempSync(join(tmpdir(), "moss-whole-"));
    const values: Record<string, string> = {}, asked: string[] = [], events: { computer: string; ids: string[] }[] = [];
    /** What the other environments' calls wait for here. */
    const gate: { hold?: Promise<unknown> } = {};
    /** What the person calls the others here. */
    const renamed: Record<string, string> = {};
    const registry = {
      self: () => ({ name, device: d.id, os: "macos", level: "ask-risky" }),
      list: () => names.map((n) => ({ name: renamed[n] ?? n, device: c.devices.get(n)!.id, isMain: n === "Studio", state: n === name || d.transport.links().some((l) => l.up && l.peer === c.devices.get(n)!.id) ? "online" : "offline" })),
      setLevel: async () => {},
    };
    const fields = (id: string) => Array.from({ length: FIELDS }, (_, k) => k === 0
      ? { key: "token", type: "secret", title: "Token", scope: "account", required: false, set: true }
      : { key: `f${k}`, type: "string", title: `Field ${k} ${NAME}`, help: LONG, scope: "account", required: false, value: values[`${id}.f${k}`] ?? "first", set: true });
    const wire = settingsListWiring({
      home, node: () => ({ registry }) as never, attach: () => undefined, setAttach: async () => {}, now: Date.now, log() {},
      plugins: () => (long ? Array.from({ length: plugins }, (_, i) => ({ id: `test/p${i}`, enabled: true, name: `P${i}`, manifest: { settings: { f: { type: "string", title: "F" } } } })) : []) as never,
      emit: (e) => events.push({ computer: e.computer, ids: e.ids }),
      carry: (...of) => kept.carry(...of), tell: (computer) => place.ask(computer, "list.changed", { type: "settings_changed" }),
      async dispatch(method, params) {
        const p = params as { id: string; key: string; value: string };
        if (method === "ui.settings") return { picks: [], lists: [], appearance: "system" };
        if (method === "device.relay.get") return { mode: "n0" };
        if (method === "plugin.settings.get") return { settings: fields(p.id) };
        if (method === "plugin.settings.set") { values[`${p.id}.${p.key}`] = p.value; wire.heard("plugin_settings_changed", p.id); return { applied: true }; }
        return {};
      },
    });
    const methods = { ...settingsListMethods(() => wire.list), ...readRuleMethods({ home, changed() {}, phoneLooks: (device) => wire.list.phoneLooks(device) }) };
    const old = older.includes(name);
    const place: AnyPlace = new AnyPlace({
      self: () => name, link: { transport: d.transport, registry: d.registry, level: () => "ask-risky" },
      kept: {
        // (One from before this: the list was no call the door carried, and no such change was told.)
        act: async (raw: { method: string }, from: string) => {
          asked.push(raw.method);
          await gate.hold;
          if (old && raw.method === "settings.list") throw new ContractError("invalid", NOT_CARRIED);
          // (One that answered the question and didn't know `whole` read it without it.)
          if (beforeWhole.includes(name)) delete (raw as { params?: { whole?: true } }).params?.whole;
          return actHere({ host: {} as never, method: personMethods(laneMethodHandlers(methods)), self: () => ({ name, level: "ask-risky" }), record: (id) => d.registry.get(id) }, raw, deviceOfComputer(d.registry, from));
        },
        changed: (from: string, raw: unknown) => { SettingsChangedThere.parse(raw); asked.push("told"); wire.list.changedThere(from); return { ok: true }; },
      },
    } as never);
    const kept = new KeptThere({ host: {} as never, send: async () => ({ seq: 1 }), ask: (computer, call, params) => place.ask(computer, call, params as never), others: () => names.filter((n) => n !== name) });
    stops.push(place.mount(), () => rmSync(home, { recursive: true, force: true }), () => wire.stop());
    await wire.linksUp({ transport: d.transport, key: d.key, registry: d.registry, clock }, new MemorySecretStore());
    /** As the app, a phone or the terminal here reads it. */
    const read = async (computer: string, caller: Caller = APP, one = false): Promise<SettingsComputerList> => (await readAll(caller, one ? { computer } : caller.kind === "user" && caller.client === "app" ? { look: true } : {})).find((x) => x.computer === computer)!;
    const readAll = async (caller: Caller, params: object): Promise<SettingsComputerList[]> => {
      const r = SETTINGS_LIST_METHODS.settingsList.result.parse(await methods["settings.list"]!(params, { caller }));
      return r.computers;
    };
    return { d, wire, methods, values, asked, events, gate, renamed, read, readAll };
  };
  return { c, make };
}
type One = Awaited<ReturnType<Awaited<ReturnType<typeof world>>["make"]>>;

const ids = (l: SettingsComputerList): string[] => l.entries.map((e) => e.id);
const partial = (l: SettingsComputerList): boolean => ids(l).includes("settings.partial");
const valueOf = (l: SettingsComputerList, id: string) => l.entries.find((e) => e.id === id)?.value;
/** Beta's record is on Studio, and it isn't all of Beta's list. */
const copied = (studio: One) => until("Beta's record", async () => studio.wire.list.recordSource().read(studio.d.transport.links()[0]!.peer) !== undefined);

async function pair(older: readonly string[] = [], plugins = PLUGINS, beforeWhole: readonly string[] = []) {
  const w = await world(["Studio", "Beta"], older, plugins, beforeWhole);
  const studio = await w.make("Studio", false), beta = await w.make("Beta", true);
  await studio.d.transport.connect(beta.d.id);
  await copied(studio);
  return { ...w, studio, beta };
}

describe("another environment's settings, more than its record holds", () => {
  test("the copy shows at once and the whole list after it, in that environment's order, with its help", async () => {
    const { studio, beta } = await pair();
    let go = () => {};
    beta.gate.hold = new Promise<void>((done) => { go = done; });
    const copy = await studio.read("Beta");
    expect([partial(copy), copy.online, copy.self]).toEqual([true, true, false]);
    expect(studio.events.some((e) => e.ids.includes("plugin:test/p39.f7"))).toBe(false);
    go();
    await until("the word that it is in", () => studio.events.some((e) => e.computer === "Beta" && e.ids.includes("plugin:test/p39.f7")));
    const whole = await studio.read("Beta"), own = await beta.read("Beta");
    expect(whole.entries.length).toBeGreaterThan(PLUGINS * FIELDS);
    expect(ids(whole)).toEqual(ids(own));
    expect(whole.entries.map((e) => [e.value, e.help])).toEqual(own.entries.map((e) => [e.value, e.help]));
    expect([partial(whole), whole.self, whole.computer]).toEqual([false, false, "Beta"]);
    expect(beta.asked.filter((m) => m === "settings.list")).toHaveLength(1);
  });

  test("a phone's Settings are given the whole list; its other reads, as on a touch, get the copy, ask nobody, and may ask for their own environment alone", async () => {
    const { studio, beta } = await pair();
    const bytes = async (params: object) => Buffer.byteLength(JSON.stringify(await studio.readAll(PHONE, params))), has = async () => !partial(await studio.read("Beta", PHONE));
    // A long list: some 840 KB of values, of which its record holds 60.
    for (let i = 0; i < PLUGINS; i++) for (let k = 1; k < FIELDS; k++) beta.values[`test/p${i}.f${k}`] = "v".repeat(3_000);
    beta.wire.settingsChanged();
    await beta.wire.list.refresh();
    await until("Beta's new record", async () => JSON.stringify(await studio.read("Beta", PHONE)).includes("vvv"));
    const touch = await bytes({});
    for (let i = 0; i < 3; i++) expect(await bytes({})).toBe(touch);
    expect(beta.asked).toEqual([]);
    // Settings open: they read the list, then what stands beside it, and the list again when they hear that it changed.
    const beside = () => studio.methods["reads.list"]!({}, { caller: PHONE });
    studio.events.length = 0;
    expect(await has()).toBe(false);
    await beside();
    await until("the word that it is in", () => studio.events.some((e) => e.computer === "Beta"));
    const settings = await bytes({});
    await beside();
    expect(beta.asked.filter((m) => m === "settings.list")).toHaveLength(1);
    // A change while they are open.
    studio.events.length = 0;
    await beta.wire.list.set({ kind: "app" }, { computer: "Beta", id: "plugin:test/p39.f7", value: "second" });
    await until("the word of the change", () => studio.events.some((e) => e.computer === "Beta"));
    await until("the new value", async () => valueOf(await studio.read("Beta", PHONE), "plugin:test/p39.f7") === "second");
    // Closed again: nothing more of it goes out, but for the read after one last change (told, and with its record).
    await Bun.sleep(500);
    await has();
    await Bun.sleep(3_100);
    expect(await has()).toBe(false);
    const own = await bytes({ computer: "Studio" });
    console.log(`a phone's read on a touch: ${settings} bytes with the whole list, ${touch} now, ${own} for its own environment alone`);
    expect([touch < settings / 2, own < touch / 2]).toEqual([true, true]);
  });

  test("more entries than 512 come whole, in their order, to an app and a phone that take them; one from before that gets the 512 it did, with the line", async () => {
    const { studio, beta } = await pair([], 80);
    const last = "plugin:test/p79.f7", list = async (caller: Caller, params: object) => (await studio.readAll(caller, params)).find((x) => x.computer === "Beta")!;
    const own = (await beta.readAll(APP, { computer: "Beta", whole: true }))[0]!;
    expect(own.entries.length).toBeGreaterThan(80 * FIELDS);
    const whole = await list(APP, { computer: "Beta", whole: true });
    expect([ids(whole), partial(whole), valueOf(whole, last)]).toEqual([ids(own), false, "first"]);
    for (const [who, got] of [["the app", await list(APP, { computer: "Beta" })], ["its page", await list(APP, { look: true })], ["a phone", await list(PHONE, { look: true })], ["Beta's own app", (await beta.readAll(APP, {})).find((x) => x.self)!]] as const)
      expect([who, got.entries.length, got.entries[0]!.id, got.entries.filter((e) => !e.id.startsWith("plugin:test/")).length]).toEqual([who, 512, "settings.partial", own.entries.filter((e) => !e.id.startsWith("plugin:test/")).length + 1]);
    expect(ids(await list(PHONE, { look: true, whole: true }))).toEqual(ids(own));
    // A change past the 512 shows too.
    studio.events.length = 0;
    await beta.wire.list.set({ kind: "app" }, { computer: "Beta", id: last, value: "second" });
    await until("the new value", async () => valueOf(await list(APP, { look: true, whole: true }), last) === "second");
    // What its record holds stays what every version reads: at most 512, with the line.
    const record = JSON.parse((await studio.wire.list.recordSource().read(beta.d.id))!) as { id: string }[];
    expect([record.length <= 512, record[0]!.id]).toEqual([true, "settings.partial"]);
  });

  test("an environment from before that answers with its 512 and the line, and one that asks like that is given the same", async () => {
    const { studio, beta } = await pair([], 80, ["Beta"]);
    const got = (await studio.readAll(APP, { computer: "Beta", whole: true })).find((x) => x.computer === "Beta")!;
    expect([got.entries.length, partial(got)]).toEqual([512, true]);
    const r = (await beta.methods["settings.list"]!({ computer: "Beta" }, { caller: APP, from: { device: studio.d.id } })) as { computers: SettingsComputerList[] };
    expect([r.computers[0]!.entries.length, partial(r.computers[0]!)]).toEqual([512, true]);
  });

  test("a key is said to be set, and has no value", async () => {
    const { studio } = await pair();
    const keys = (await studio.read("Beta", APP, true)).entries.filter((e) => e.kind === "secret");
    expect(keys).toHaveLength(PLUGINS);
    for (const k of keys) expect([k.set, "value" in k]).toEqual([true, false]);
  });

  test("what is changed there, outside its record, shows without opening the settings again", async () => {
    const { studio, beta } = await pair();
    const id = "plugin:test/p39.f7";
    expect(valueOf(await studio.read("Beta", APP, true), id)).toBe("first");
    for (const value of ["second", "third"]) {
      studio.events.length = 0;
      await beta.wire.list.set({ kind: "app" }, { computer: "Beta", id, value });
      await until("the word of the change", () => studio.events.some((e) => e.computer === "Beta"));
      await until("the new value", async () => valueOf(await studio.read("Beta"), id) === value);
    }
  });

  test("one the person gave another name here is asked, and heard, by its own", async () => {
    const { studio, beta } = await pair();
    studio.renamed["Beta"] = "Attic";
    const id = "plugin:test/p39.f7";
    expect(valueOf(await studio.read("Attic", APP, true), id)).toBe("first");
    await beta.wire.list.set({ kind: "app" }, { computer: "Beta", id, value: "second" });
    await until("the new value", async () => valueOf(await studio.read("Attic"), id) === "second");
  });

  test("a change made there from here shows at the next look", async () => {
    const { studio, beta } = await pair();
    const id = "plugin:test/p39.f6";
    await studio.read("Beta", APP, true);
    await studio.wire.list.set({ kind: "app" }, { computer: "Beta", id, value: "from here" });
    expect(beta.values["test/p39.f6"]).toBe("from here");
    expect(valueOf(await studio.read("Beta", APP, true), id)).toBe("from here");
  });

  test("it goes away while it is asked: the copy stays with its line, and the whole list comes once it is back", async () => {
    const { c, studio, beta } = await pair();
    beta.gate.hold = new Promise(() => {});
    expect(partial(await studio.read("Beta"))).toBe(true);
    await until("the question there", () => beta.asked.includes("settings.list"));
    c.net.partition(studio.d.key.publicKey, beta.d.key.publicKey);
    await until("Beta to be away", async () => !(await studio.read("Beta")).online);
    const away = await studio.read("Beta", APP, true);
    expect([partial(away), new Set(away.entries.map((e) => e.change))]).toEqual([true, new Set(["no"])]);
    delete beta.gate.hold;
    c.net.heal(studio.d.key.publicKey, beta.d.key.publicKey);
    await until("the whole list", async () => { await studio.d.transport.connect(beta.d.id).catch(() => undefined); return !partial(await studio.read("Beta")); });
  });

  test("it goes away after its list was shown: the copy is what is shown then", async () => {
    const { c, studio, beta } = await pair();
    expect(partial(await studio.read("Beta", APP, true))).toBe(false);
    studio.events.length = 0;
    c.net.partition(studio.d.key.publicKey, beta.d.key.publicKey);
    await until("the word of it", () => studio.events.some((e) => e.computer === "Beta"));
    expect(partial(await studio.read("Beta"))).toBe(true);
  });

  test("an older one answers as before: its copy with the line, asked once", async () => {
    const { studio, beta } = await pair(["Beta"]);
    for (let i = 0; i < 3; i++) expect(partial(await studio.read("Beta", APP, true))).toBe(true);
    expect(beta.asked.filter((m) => m === "settings.list")).toHaveLength(1);
    // It takes a change as it did.
    await studio.wire.list.set({ kind: "app" }, { computer: "Beta", id: "plugin:test/p0.f1", value: "new" });
    expect(beta.values["test/p0.f1"]).toBe("new");
  });

  test("one whose record holds everything isn't asked", async () => {
    const w = await world(["Studio", "Beta"]);
    const studio = await w.make("Studio", false), beta = await w.make("Beta", false);
    await studio.d.transport.connect(beta.d.id);
    await copied(studio);
    expect(ids(await studio.read("Beta", APP, true))).toEqual(ids(await beta.read("Beta")));
    expect(beta.asked).toEqual([]);
  });

  test("an environment that is asked from another gives its own list alone", async () => {
    const { studio, beta } = await pair();
    const from = { caller: APP, from: { device: beta.d.id } };
    for (const params of [{}, { computer: "Beta" }, { computer: "Studio" }]) {
      const r = (await studio.methods["settings.list"]!(params, from)) as { computers: SettingsComputerList[] };
      expect(r.computers.map((x) => [x.computer, x.self])).toEqual([["Studio", true]]);
    }
  });
});

test("a phone is given whole lists as far as one answer to it holds them, and the copy of the rest; the app is given all", async () => {
  const id = (c: string) => c.repeat(32), entry = (i: number) => ({ id: `x${i}`, section: "account", title: `X ${i}`, apps: ["moss"], kind: "text", value: "v".repeat(8_000), belongs: "computer", rule: "open" });
  const names = ["Attic", "Beta", "Cellar"], devices = Object.fromEntries(names.map((n) => [n, id(n[0]!.toLowerCase())]));
  const entries = Array.from({ length: 120 }, (_, i) => { const { rule: _rule, ...e } = entry(i); return { ...e, change: "yes", asOf: 5 }; });
  const list = new SettingsList({
    sources: {} as never, computers: () => names.map((name) => ({ name, device: devices[name]!, self: false, online: true })),
    peerFeatures: () => [LINK_FEATURE_SETTINGS], request: async () => ({}), emit() {}, now: () => 1,
    store: { read: () => Object.fromEntries(names.map((n) => [devices[n]!, { text: JSON.stringify([entry(0)]), at: 1 }])), write() {} },
    carry: async (computer) => ({ computers: [{ computer, device: devices[computer], self: true, online: true, entries }] }),
  });
  const sizes = async (caller: SettingsCaller, computer?: string) => (await list.list(caller, computer, true)).map((x) => x.entries.length);
  for (const n of names) expect(await sizes({ kind: "app" }, n)).toEqual([120]);
  expect(await sizes({ kind: "app" })).toEqual([120, 120, 120]);
  expect(await sizes({ kind: "phone", device: id("f") })).toEqual([120, 120, 1]);
});

test("a list too long for one answer to a phone comes as its first 512 with the line, where those fit", async () => {
  const entries = Array.from({ length: 900 }, (_, i) => ({ id: `x${i}`, section: "account", title: `X ${i}`, apps: ["moss"], kind: "text", value: "v".repeat(3_000), belongs: "computer", change: "yes", asOf: 5 }));
  const list = new SettingsList({
    sources: {} as never, computers: () => [{ name: "Beta", device: "b".repeat(32), self: false, online: true }], peerFeatures: () => [LINK_FEATURE_SETTINGS], request: async () => ({}), emit() {}, now: () => 1,
    store: { read: () => ({ ["b".repeat(32)]: { text: "[]", at: 1 } }), write() {} }, carry: async () => ({ computers: [{ device: "b".repeat(32), entries }] }),
  });
  const read = async (caller: SettingsCaller) => { const e = (await list.list(caller, undefined, true))[0]!.entries; return [e.length, e[0]?.id]; };
  await list.list({ kind: "app" }, "Beta");
  expect([await read({ kind: "app" }), await read({ kind: "phone", device: "f".repeat(32) })]).toEqual([[900, "x0"], [512, "settings.partial"]]);
});

test("a touch while an installed phone's Settings are open doesn't end them: the change after it comes whole; a minute after they closed it doesn't; an app that says it looks is given by its word alone", async () => {
  let now = 1_000_000;
  const beta = "b".repeat(32), entry = { section: "account", title: "X", apps: ["moss"], kind: "text", value: "v", belongs: "computer" }, said: string[] = [];
  const list = new SettingsList({
    sources: {} as never, computers: () => [{ name: "Beta", device: beta, self: false, online: true }], peerFeatures: () => [LINK_FEATURE_SETTINGS], request: async () => ({}), emit: (e) => void said.push(e.computer), now: () => now,
    store: { read: () => ({ [beta]: { text: JSON.stringify([{ ...entry, id: "x0", rule: "open" }]), at: 1 } }), write() {} },
    carry: async () => ({ computers: [{ device: beta, entries: Array.from({ length: 9 }, (_, i) => ({ ...entry, id: `x${i}`, change: "yes", asOf: 5 })) }] }),
  });
  const phone = { kind: "phone" as const, device: "f".repeat(32) }, read = async (look = false) => (await list.list(phone, undefined, look))[0]!.entries.length, after = (ms: number) => { now += ms; };
  expect(await read()).toBe(1);
  list.phoneLooks(phone.device);
  await until("the word that it is in", () => said.length > 0);
  expect(await read()).toBe(9);
  list.phoneLooks(phone.device);
  for (let i = 0; i < 3; i++) {
    after(10_000);
    expect(await read()).toBe(1);
  }
  list.changedThere("Beta");
  expect(await read()).toBe(9);
  list.phoneLooks(phone.device);
  after(20_000);
  expect(await read()).toBe(1);
  after(60_000);
  list.changedThere("Beta");
  expect(await read()).toBe(1);
  // (A later version of the app.)
  expect(await read(true)).toBe(9);
  list.phoneLooks(phone.device);
  list.changedThere("Beta");
  expect([await read(), await read(true)]).toEqual([1, 9]);
});

test("a list a phone has whole stays so when one before it arrives", async () => {
  const id = (c: string) => c.repeat(32), entry = { section: "account", title: "X", apps: ["moss"], kind: "text", value: "v".repeat(8_000), belongs: "computer" };
  const names = ["Attic", "Beta", "Cellar"], devices = Object.fromEntries(names.map((n) => [n, id(n[0]!.toLowerCase())])), here = new Set(["Beta", "Cellar"]);
  const list = new SettingsList({
    sources: {} as never, computers: () => names.map((name) => ({ name, device: devices[name]!, self: false, online: true })), peerFeatures: () => [LINK_FEATURE_SETTINGS], request: async () => ({}), emit() {}, now: Date.now,
    store: { read: () => Object.fromEntries(names.map((n) => [devices[n]!, { text: JSON.stringify([{ ...entry, id: "x", rule: "open" }]), at: 1 }])), write() {} },
    carry: async (computer) => here.has(computer) ? { computers: [{ device: devices[computer], entries: Array.from({ length: 120 }, (_, i) => ({ ...entry, id: `x${i}`, change: "yes", asOf: 5 })) }] } : undefined,
  });
  const held = async () => { for (const n of names) await list.list({ kind: "app" }, n); }, sizes = async () => (await list.list({ kind: "phone", device: id("f") }, undefined, true)).map((x) => x.entries.length);
  await held();
  expect(await sizes()).toEqual([1, 120, 120]);
  here.add("Attic");
  await held();
  expect(await sizes()).toEqual([1, 120, 120]);
});

test("an environment that couldn't be told of a change is told at the next one while its link is up, and not once it is gone", async () => {
  const beta = "b".repeat(32), told: string[] = [];
  let up = true, appearance = 0;
  const list = new SettingsList({
    sources: { self: () => ({ name: "Studio", device: "a".repeat(32), os: "macos", level: "ask-risky" }), mainName: () => "Studio", call: async (m: string) => (m === "ui.settings" ? { picks: [], lists: [], appearance: ["light", "dark"][appearance++ % 2] } : {}), attach: () => undefined, pluginsWithSettings: () => [], storedKeys: async () => [], botsHere: async () => [] } as never,
    computers: () => [{ name: "Studio", device: "a".repeat(32), self: true, online: true }, { name: "Beta", device: beta, self: false, online: up }],
    peerFeatures: () => (up ? [LINK_FEATURE_SETTINGS] : undefined), request: async () => ({}), emit() {}, now: Date.now, store: { read: () => ({}), write() {} },
    tell: async (computer) => { told.push(computer); if (told.length === 2) { up = false; list.away(beta); } throw new ContractError("computer_offline", "away"); },
  });
  await list.listFor(beta);
  for (const n of [1, 2, 2, 2]) { await list.refresh(); await Bun.sleep(1); expect(told).toHaveLength(n); }
});

test("one longer than an answer may be is cut, and says so", async () => {
  const { SETTINGS_WHOLE_MAX, SettingsComputerList: Shape } = await import("@waifucave/moss-protocol");
  const beta = { name: "Beta", linkName: "Beta", device: "b".repeat(32) };
  const entries = Array.from({ length: SETTINGS_WHOLE_MAX + 1 }, (_, i) => ({ id: `x${i}`, section: "account", title: `X ${i}`, apps: ["moss"], kind: "state", belongs: "computer", change: "no", asOf: 5 }));
  const lists = new WholeLists({ carry: async () => ({ computers: [{ device: beta.device, asOf: 5, entries }] }), changed() {} });
  const got = (await lists.read(beta, [], true))!;
  expect([got.entries.length, got.entries[0]!.id, got.entries.at(-1)!.id]).toEqual([SETTINGS_WHOLE_MAX, "settings.partial", `x${SETTINGS_WHOLE_MAX - 2}`]);
  expect(Shape.safeParse({ computer: "Beta", device: beta.device, self: false, online: true, entries: got.entries }).success).toBe(true);
});

test("after a question that got no answer, the next reader doesn't wait for a while", async () => {
  let now = 0;
  const beta = { name: "Beta", linkName: "Beta", device: "b".repeat(32) }, waits = async () => { const from = performance.now(); await lists.read(beta, [], true); return performance.now() - from > 30; };
  const lists = new WholeLists({ onceMs: 50, askMs: 60, now: () => now, carry: () => new Promise(() => {}), changed() {} });
  expect([await waits(), await waits(), await waits()]).toEqual([true, false, false]);
  await Bun.sleep(80);
  now += 30_000;
  expect(await waits()).toBe(true);
});

test("one that doesn't answer in time is let go: the copy stays, and the next look asks again", async () => {
  let asked = 0;
  const changed: string[][] = [];
  const lists = new WholeLists({ askMs: 20, carry: () => { asked++; return new Promise(() => {}); }, changed: (_c, ids) => void changed.push(ids) });
  const beta = { name: "Beta", linkName: "Beta", device: "b".repeat(32) };
  for (let i = 1; i <= 2; i++) {
    expect(await lists.read(beta, [], true)).toBeUndefined();
    expect(asked).toBe(i);
  }
  expect(changed).toEqual([]);
});

test("a record that left its help out, or entries, doesn't hold everything", () => {
  const entry = (id: string, more = {}) => ({ id, section: "account", title: id, apps: ["moss" as const], kind: "state", belongs: "computer" as const, rule: "no", ...more });
  const helped = entry("a", { help: "What it is for." });
  expect([[helped, entry("b")], [entry("a"), entry("b")], [entry("settings.partial"), helped], []].map(holdsAll)).toEqual([true, false, false, false]);
});

test("the call and the change's word are ones an environment already takes", () => {
  expect(DEVICES_METHODS.linkAgentPlace.params.safeParse({ computer: "Studio", call: "list.changed", params: { type: "settings_changed" } }).success).toBe(true);
});
