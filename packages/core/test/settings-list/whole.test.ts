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
import { settingsListMethods } from "../../src/settings-list/rpc";
import { SettingsList } from "../../src/settings-list/service";
import type { SettingsCaller } from "../../src/settings-list/who";
import { holdsAll, SettingsChangedThere, WholeLists } from "../../src/settings-list/whole";
import { settingsListWiring } from "../../src/settings-list/wiring";

setDefaultTimeout(30_000);
const APP: Caller = { kind: "user", client: "app" };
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

/** The plugins whose fields make Beta's list long: far over what a record holds, under what an answer may. */
const PLUGINS = 40, FIELDS = 8;
const NAME = "with a name that is long too ".repeat(4).trim();
const LONG = "what it is for, in a sentence that is as long as such a sentence gets. ".repeat(3);

async function world(names: readonly string[], older: readonly string[] = []) {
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
      plugins: () => (long ? Array.from({ length: PLUGINS }, (_, i) => ({ id: `test/p${i}`, enabled: true, name: `P${i}`, manifest: { settings: { f: { type: "string", title: "F" } } } })) : []) as never,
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
    const methods = settingsListMethods(() => wire.list);
    const old = older.includes(name);
    const place: AnyPlace = new AnyPlace({
      self: () => name, link: { transport: d.transport, registry: d.registry, level: () => "ask-risky" },
      kept: {
        // (One from before this: the list was no call the door carried, and no such change was told.)
        act: async (raw: { method: string }, from: string) => {
          asked.push(raw.method);
          await gate.hold;
          if (old && raw.method === "settings.list") throw new ContractError("invalid", NOT_CARRIED);
          return actHere({ host: {} as never, method: personMethods(laneMethodHandlers(methods)), self: () => ({ name, level: "ask-risky" }), record: (id) => d.registry.get(id) }, raw, deviceOfComputer(d.registry, from));
        },
        changed: (from: string, raw: unknown) => { SettingsChangedThere.parse(raw); asked.push("told"); wire.list.changedThere(from); return { ok: true }; },
      },
    } as never);
    const kept = new KeptThere({ host: {} as never, send: async () => ({ seq: 1 }), ask: (computer, call, params) => place.ask(computer, call, params as never), others: () => names.filter((n) => n !== name) });
    stops.push(place.mount(), () => rmSync(home, { recursive: true, force: true }), () => wire.stop());
    await wire.linksUp({ transport: d.transport, key: d.key, registry: d.registry, clock }, new MemorySecretStore());
    /** As the app, a phone or the terminal here reads it. */
    const read = async (computer: string, caller: Caller = APP, one = false): Promise<SettingsComputerList> => {
      const r = SETTINGS_LIST_METHODS.settingsList.result.parse(await methods["settings.list"]!(one ? { computer } : {}, { caller }));
      return r.computers.find((x) => x.computer === computer)!;
    };
    return { d, wire, methods, values, asked, events, gate, renamed, read };
  };
  return { c, make };
}
type One = Awaited<ReturnType<Awaited<ReturnType<typeof world>>["make"]>>;

const ids = (l: SettingsComputerList): string[] => l.entries.map((e) => e.id);
const partial = (l: SettingsComputerList): boolean => ids(l).includes("settings.partial");
const valueOf = (l: SettingsComputerList, id: string) => l.entries.find((e) => e.id === id)?.value;
/** Beta's record is on Studio, and it isn't all of Beta's list. */
const copied = (studio: One) => until("Beta's record", async () => studio.wire.list.recordSource().read(studio.d.transport.links()[0]!.peer) !== undefined);

async function pair(older: readonly string[] = []) {
  const w = await world(["Studio", "Beta"], older);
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
    // A phone linked to Studio reads the same, and nothing is asked again for it.
    expect(ids(await studio.read("Beta", { kind: "user", client: "ios", device: "f".repeat(32) }))).toEqual(ids(own));
    expect(beta.asked.filter((m) => m === "settings.list")).toHaveLength(1);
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
  const sizes = async (caller: SettingsCaller, computer?: string) => (await list.list(caller, computer)).map((x) => x.entries.length);
  for (const n of names) expect(await sizes({ kind: "app" }, n)).toEqual([120]);
  expect(await sizes({ kind: "app" })).toEqual([120, 120, 120]);
  expect(await sizes({ kind: "phone", device: id("f") })).toEqual([120, 120, 1]);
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
