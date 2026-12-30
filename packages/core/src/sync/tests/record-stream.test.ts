// The signed record stream (lead L12's key sync): a record set on one computer appears on the others, edits and
// removals alike, also across a computer in between; concurrent versions settle alike everywhere (a dominating vector
// replaces, the later write wins, an edit beats a deletion) and the conflict is reported; only the user's computers
// take part (a phone, a browser, a revoked computer and an unknown writer are refused); a store that can't be written
// takes the entry on a later pull; caps refuse a push whole; the state file and the log hold no value.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { ContractError } from "../../contracts/common";
import type { DeviceKind } from "@waifucave/moss-protocol";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { FileDeviceRegistry } from "../../devices/registry";
import type { DeviceKey } from "../../identity/device-key";
import { toBase64 } from "../../identity/bytes";
import { type ClusterDevice, makeDeviceKey, makeLinkCluster, recordFor } from "../../links/testing";
import { type RecordEntry, type RecordFrom, type RecordSource, RecordStream, recordStatement } from "../record-stream";

const clock = new SystemClock();
setDefaultTimeout(20_000);
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const DAY = Date.UTC(2026, 11, 10, 12);
const DUMMY = ["sk-dummy-1", "sk-dummy-2", "sk-dummy-3", "sk-dummy-4"];
const STREAM = "test:all";

async function waitFor(cond: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

/** An in-memory source of string values; ids starting `k:` sync. Its writes tell the stream, as the keys stream's
 *  notifying store does, so an applied version must not come back as a new one. */
class MapSource implements RecordSource<string> {
  readonly requiresLocalComparison = true;
  readonly items = new Map<string, string>();
  locked = false;
  stream: RecordStream<string> | undefined;
  readonly applied: { id: string; from: RecordFrom }[] = [];
  /** What the stream's `meta` said while the value was already in the items (an apply in progress), per apply. */
  readonly seenDuring: ({ by: string; deleted: boolean } | undefined)[] = [];
  /** Called after the value is in the items, before `apply` returns (a slow store's remaining writes). */
  afterWrite: (() => Promise<void>) | undefined;
  #check(): void {
    if (this.locked) throw new ContractError("locked", "locked by the test");
  }
  list(): string[] {
    this.#check();
    return [...this.items.keys()];
  }
  read(id: string): string | undefined {
    this.#check();
    return this.items.get(id);
  }
  async apply(id: string, value: string | undefined, from: RecordFrom): Promise<void> {
    this.#check();
    if (value === undefined) this.items.delete(id);
    else this.items.set(id, value);
    this.applied.push({ id, from });
    const m = this.stream?.meta(id);
    this.seenDuring.push(m ? { by: m.by, deleted: m.deleted } : undefined);
    if (this.afterWrite) await this.afterWrite();
    void this.stream?.changed(id);
  }
  encode(v: string): string {
    return v;
  }
  decode(t: string): string | undefined {
    return t.startsWith(" ") ? undefined : t;
  }
  accepts(id: string): boolean {
    return id.startsWith("k:");
  }
}

interface Computer {
  d: ClusterDevice;
  home: string;
  source: MapSource;
  store: MemorySecretStore;
  stream: RecordStream<string>;
  conflicts: string[];
  logs: string[];
  set(id: string, v: string): Promise<void>;
  remove(id: string): Promise<void>;
  restart(): Promise<void>;
}

async function world(names: string[]) {
  const c = await makeLinkCluster(names, { clock });
  stops.push(() => c.close());
  let now = DAY;
  const tick = () => (now += 1_000);
  const computers = new Map<string, Computer>();
  for (const n of names) {
    const d = c.devices.get(n)!;
    const home = mkdtempSync(join(tmpdir(), "moss-ks1-records-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const source = new MapSource();
    const store = new MemorySecretStore();
    const conflicts: string[] = [];
    const logs: string[] = [];
    const start = async () => {
      const s = await RecordStream.start<string>({
        home, prefix: "test:", fileName: "test-records", self: d.id, key: d.key, store, transport: d.transport, registry: d.registry,
        now: () => now, source, onConflict: (id, kept, dropped) => conflicts.push(`${id} kept ${kept} dropped ${dropped}`), log: (l) => logs.push(l),
      });
      source.stream = s;
      return s;
    };
    const me: Computer = {
      d, home, source, store, conflicts, logs, stream: await start(),
      async set(id, v) {
        source.items.set(id, v);
        tick();
        await me.stream.changed(id);
      },
      async remove(id) {
        source.items.delete(id);
        tick();
        await me.stream.changed(id);
      },
      async restart() {
        me.stream.close();
        me.stream = await start();
      },
    };
    stops.push(() => me.stream.close());
    computers.set(n, me);
  }
  const at = (n: string) => computers.get(n)!;
  const link = async (a: string, b: string) => {
    await at(a).d.transport.connect(at(b).d.id);
  };
  return { c, at, link, tick };
}

describe("the signed record stream", () => {
  test("a local edit that can't be read yet meets the other edit once it can be read", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }]);
    l.source.items.set("k:notes", "written here while away");
    const read = l.source.read.bind(l.source);
    l.source.read = (id) => {
      if (id === "k:notes") throw new Error("the file isn't readable yet");
      return read(id);
    };
    const other = l.signed("Laptop", "k:notes", "older edit");
    expect(await l.push("Laptop", [other, l.signed("Laptop", "k:title", "new title")])).toEqual({
      ok: true, took: 1, conflicts: 0, skipped: [{ id: "k:notes", reason: "failed" }],
    });
    expect(l.source.items.get("k:title")).toBe("new title");
    expect(l.source.items.get("k:notes")).toBe("written here while away");
    expect(l.stream.meta("k:notes")).toBeUndefined();
    l.source.read = read;
    expect(await l.push("Laptop", [other])).toEqual({ ok: true, took: 1, conflicts: 1 });
    expect(l.source.items.get("k:notes")).toBe("written here while away");
    expect(l.conflicts).toHaveLength(1);
  });

  test("an edit too large to sync stays here when a removal comes from elsewhere", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }], { limits: { valueBytes: 16 } });
    const original = l.signed("Laptop", "k:notes", "first");
    await l.push("Laptop", [original]);
    const local = "large local edit 📝";
    await l.set("k:notes", local);
    const removal = l.signed("Laptop", "k:notes", undefined, { vv: { [l.id("Laptop")]: 2 }, ts: DAY + 1_000 });
    expect(await l.push("Laptop", [removal])).toMatchObject({ took: 0, skipped: [{ id: "k:notes", reason: "failed" }] });
    expect(l.source.items.get("k:notes")).toBe(local);
    expect(l.stream.meta("k:notes")?.deleted).toBe(false);
    await l.set("k:notes", "shorter");
    expect(await l.push("Laptop", [removal])).toMatchObject({ took: 1, conflicts: 1 });
    expect(l.source.items.get("k:notes")).toBe("shorter");
  });

  test("what a computer wrote before it had a new key is its own, and reaches the others once they lack it", async () => {
    const w = await world(["Studio", "Laptop"]), a = w.at("Studio"), b = w.at("Laptop");
    await b.set("k:mine", "written before");
    await b.set("k:gone", "for a while");
    await b.remove("k:gone");
    const old = (await makeDeviceKey()).id, file = join(b.home, "sync", "test-records.json");
    b.stream.close();
    await Bun.write(file, (await Bun.file(file).text()).replaceAll(b.d.id, old));
    await Bun.write(join(b.home, "devices", "former-ids.json"), JSON.stringify({ v: 1, ids: [old] }));
    await b.restart();
    // Here nothing is written anew for it.
    expect([b.stream.meta("k:mine")?.by, b.stream.writers("k:mine")]).toEqual([b.d.id, [b.d.id]]);
    const ts = b.stream.meta("k:mine")!.ts;
    await w.link("Studio", "Laptop");
    await waitFor(() => a.source.items.get("k:mine") === "written before" && a.stream.meta("k:gone")?.deleted === true);
    expect([a.stream.meta("k:mine")?.by, a.stream.meta("k:mine")!.ts - ts]).toEqual([b.d.id, 1]);
    expect([a.conflicts, b.conflicts]).toEqual([[], []]);
    // What the other one wrote since goes over it as ever.
    await a.set("k:mine", "and after");
    await waitFor(() => b.source.items.get("k:mine") === "and after");
    expect(b.conflicts).toEqual([]);
  });

  test("a restart and an edit keep a newer stream's bookkeeping outside the active records", async () => {
    const w = await world(["Studio", "Laptop"]), a = w.at("Studio");
    await a.set("k:first", "one");
    const file = join(a.home, "sync", "test-records.json");
    const saved = await Bun.file(file).json();
    saved.next = true;
    saved.records[0].annotation = "later";
    saved.records.push({ nextKind: 1 });
    await Bun.write(file, JSON.stringify(saved));
    await a.restart();
    await a.set("k:other", "two");
    const after = await Bun.file(file).json();
    expect(after.next).toBe(true);
    expect(after.records).toContainEqual(saved.records[0]);
    expect(after.records).toContainEqual({ nextKind: 1 });
    expect(a.stream.ids()).toEqual(["k:first", "k:other"]);
  });

  test("a record set on one environment appears on the others; an edit and a removal follow; nothing echoes back", async () => {
    const w = await world(["Studio", "Laptop", "Server"]);
    await w.link("Studio", "Laptop");
    await w.link("Studio", "Server");
    await w.link("Laptop", "Server");
    await w.at("Studio").set("k:openai", DUMMY[0]!);
    for (const n of ["Laptop", "Server"]) await waitFor(() => w.at(n).source.items.get("k:openai") === DUMMY[0]);
    await w.at("Laptop").set("k:openai", DUMMY[1]!);
    for (const n of ["Studio", "Server"]) await waitFor(() => w.at(n).source.items.get("k:openai") === DUMMY[1]);
    // Where the current version came from, on every computer: the laptop wrote it.
    for (const n of ["Studio", "Laptop", "Server"]) expect(w.at(n).stream.meta("k:openai")).toMatchObject({ by: w.at("Laptop").d.id, deleted: false });
    expect(w.at("Server").source.applied.at(-1)?.from.writer).toBe(w.at("Laptop").d.id);
    await w.at("Server").remove("k:openai");
    for (const n of ["Studio", "Laptop"]) await waitFor(() => !w.at(n).source.items.has("k:openai"));
    await Bun.sleep(50);
    for (const n of ["Studio", "Laptop", "Server"]) {
      expect(w.at(n).stream.meta("k:openai")).toMatchObject({ by: w.at("Server").d.id, deleted: true });
      expect(w.at(n).conflicts).toEqual([]);
    }
    // An id the source doesn't sync stays put.
    await w.at("Studio").set("local:x", DUMMY[2]!);
    await Bun.sleep(50);
    expect(w.at("Laptop").source.items.has("local:x")).toBe(false);
    // What a computer knows survives a restart: nothing changed, so no new version is made.
    const before = w.at("Laptop").stream.meta("k:openai");
    await w.at("Laptop").restart();
    await w.at("Laptop").stream.scan();
    expect(w.at("Laptop").stream.meta("k:openai")).toEqual(before!);
  });

  test("a change counts from when it was made: one looked at late doesn't win over a later one made elsewhere", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.at("Studio"), read = studio.source.read.bind(studio.source), gate = Promise.withResolvers<void>();
    (studio.source as { read(id: string): unknown }).read = async (id) => { await gate.promise; return read(id); };
    const first = studio.set("k:one", DUMMY[0]!);
    await w.at("Laptop").set("k:one", DUMMY[1]!);
    w.tick();
    gate.resolve();
    await first;
    await w.link("Studio", "Laptop");
    await waitFor(() => studio.source.items.get("k:one") === DUMMY[1]);
    await Bun.sleep(50);
    expect(["Studio", "Laptop"].map((n) => w.at(n).source.items.get("k:one"))).toEqual([DUMMY[1], DUMMY[1]]);
  });

  test("a version is on this environment's disk before another one gets it, and the one that took it has it on its own before it answers", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const onDisk = (n: string, id: string) => { try { return readFileSync(join(w.at(n).home, "sync", "test-records.json"), "utf8").includes(`"${id}"`); } catch { return false; } };
    const there: boolean[] = [];
    w.at("Laptop").source.afterWrite = async () => { there.push(onDisk("Studio", "k:new")); };
    await w.at("Studio").set("k:new", DUMMY[0]!);
    await waitFor(() => there.length > 0);
    expect(there).toEqual([true]);
    w.at("Laptop").source.afterWrite = undefined;
    await w.at("Laptop").stream.scan(); // after what was under way in its queue
    expect(onDisk("Laptop", "k:new")).toBe(true);
  });

  test("origin: the value first: while a value already reads as stored, the record names the environment it came from", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const laptop = w.at("Laptop");
    // The store takes the value and the rest of its writes are slow (a sign-in's other items, its role file).
    let seenInSlowPart: string | undefined;
    laptop.source.afterWrite = async () => {
      await Bun.sleep(50);
      seenInSlowPart = laptop.stream.meta("k:openai")?.by;
    };
    await w.at("Studio").set("k:openai", DUMMY[0]!);
    await waitFor(() => laptop.stream.meta("k:openai")?.by === w.at("Studio").d.id && seenInSlowPart !== undefined);
    expect(laptop.source.seenDuring[0]).toEqual({ by: w.at("Studio").d.id, deleted: false });
    expect(seenInSlowPart).toBe(w.at("Studio").d.id);
    expect(laptop.stream.meta("k:openai")).toMatchObject({ by: w.at("Studio").d.id, deleted: false });
  });

  test("origin: the record first: a newer version names its writer while it is put in place, not the older one's; a refused one names nobody", async () => {
    const w = await world(["Studio", "Laptop", "Server"]);
    await w.link("Studio", "Laptop");
    await w.link("Studio", "Server");
    await w.link("Laptop", "Server");
    await w.at("Studio").set("k:openai", DUMMY[0]!);
    for (const n of ["Laptop", "Server"]) await waitFor(() => w.at(n).source.items.get("k:openai") === DUMMY[0]);
    const server = w.at("Server");
    server.source.seenDuring.length = 0;
    await w.at("Laptop").set("k:openai", DUMMY[1]!);
    await waitFor(() => server.source.items.get("k:openai") === DUMMY[1]);
    expect(server.source.seenDuring.at(-1)).toEqual({ by: w.at("Laptop").d.id, deleted: false });
    // A store that refuses the version: nothing is held, no origin is told.
    server.source.locked = true;
    await w.at("Studio").set("k:two", DUMMY[2]!);
    await waitFor(() => server.logs.some((l) => l.includes("k:two") && l.includes("locked")));
    expect(server.stream.meta("k:two")).toBeUndefined();
    expect(server.source.items.has("k:two")).toBe(false);
  });

  test("a change crosses from A to C through B when A and C aren't linked", async () => {
    const w = await world(["A", "B", "C"]);
    await w.link("A", "B");
    await w.link("B", "C");
    await w.at("A").set("k:anthropic", DUMMY[0]!);
    await waitFor(() => w.at("C").source.items.get("k:anthropic") === DUMMY[0]);
    expect(w.at("C").stream.meta("k:anthropic")?.by).toBe(w.at("A").d.id);
    expect(w.at("C").d.transport.links().some((l) => l.peer === w.at("A").d.id && l.up)).toBe(false);
  });

  test("an environment that was off catches up when its link comes up, both ways", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.at("Studio").set("k:a", DUMMY[0]!);
    await w.at("Laptop").set("k:b", DUMMY[1]!);
    await w.link("Studio", "Laptop");
    await waitFor(() => w.at("Laptop").source.items.get("k:a") === DUMMY[0] && w.at("Studio").source.items.get("k:b") === DUMMY[1]);
  });

  test("concurrent writes: the later wins on both environments, the loser is dropped and reported", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.at("Studio").set("k:openai", DUMMY[0]!);
    await w.at("Laptop").set("k:openai", DUMMY[1]!); // later on the shared clock
    await w.link("Studio", "Laptop");
    await waitFor(() => w.at("Studio").source.items.get("k:openai") === DUMMY[1]);
    await Bun.sleep(50);
    expect(w.at("Laptop").source.items.get("k:openai")).toBe(DUMMY[1]!);
    const want = `k:openai kept ${w.at("Laptop").d.id} dropped ${w.at("Studio").d.id}`;
    expect(w.at("Studio").conflicts).toContain(want);
    expect(w.at("Laptop").conflicts).toContain(want);
    // A later edit on the Studio dominates both and replaces it everywhere, with no conflict.
    const before = w.at("Laptop").conflicts.length;
    await w.at("Studio").set("k:openai", DUMMY[2]!);
    await waitFor(() => w.at("Laptop").source.items.get("k:openai") === DUMMY[2]);
    expect(w.at("Laptop").conflicts.length).toBe(before);
  });

  test("an edit and a removal made apart: the later wins, both ways, and is told; at the same time the edit wins; the same value is no conflict", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }]);
    await l.set("k:x", DUMMY[0]!);
    // The laptop removed it later, apart from this edit: the removal wins here, and the conflict is told.
    const del = l.signed("Laptop", "k:x", undefined, { ts: DAY + 120_000 });
    expect(await l.push("Laptop", [del])).toEqual({ ok: true, took: 1, conflicts: 1 });
    expect(l.source.items.has("k:x")).toBe(false);
    expect(l.conflicts).toEqual([`k:x kept ${l.id("Laptop")} dropped ${l.self}`]);
    // This computer removed one; the laptop's EARLIER edit, made apart, doesn't bring it back (told all the same).
    await l.set("k:y", DUMMY[1]!);
    l.source.items.delete("k:y");
    await l.stream.changed("k:y");
    expect(await l.push("Laptop", [l.signed("Laptop", "k:y", DUMMY[2]!, { ts: DAY })])).toEqual({ ok: true, took: 1, conflicts: 1 });
    expect(l.source.items.has("k:y")).toBe(false);
    expect(l.stream.meta("k:y")).toMatchObject({ by: l.self, deleted: true });
    // At exactly the same time, the edit wins over the removal.
    await l.set("k:z", DUMMY[1]!);
    const zts = l.stream.meta("k:z")!.ts;
    expect(await l.push("Laptop", [l.signed("Laptop", "k:z", undefined, { ts: zts })])).toEqual({ ok: true, took: 1, conflicts: 1 });
    expect(l.source.items.get("k:z")).toBe(DUMMY[1]!);
    // The same value set on both while apart: taken, no conflict.
    await l.set("k:same", DUMMY[3]!);
    expect(await l.push("Laptop", [l.signed("Laptop", "k:same", DUMMY[3]!, { ts: DAY + 120_000 })])).toEqual({ ok: true, took: 1, conflicts: 0 });
    expect(l.conflicts.length).toBe(3);
    // A version made after both replaces with no conflict.
    const next = l.signed("Laptop", "k:same", DUMMY[0]!, { ts: DAY + 180_000, vv: { [l.self]: 1, [l.id("Laptop")]: 2 } });
    expect(await l.push("Laptop", [next])).toEqual({ ok: true, took: 1, conflicts: 0 });
    expect(l.source.items.get("k:same")).toBe(DUMMY[0]!);
  });

  test("a stale edit that comes after a removal is refused: nothing comes back", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }]);
    const edit = l.signed("Laptop", "k:x", DUMMY[0]!, { ts: DAY });
    const del = l.signed("Laptop", "k:x", undefined, { ts: DAY + 1_000, vv: { [l.id("Laptop")]: 2 } });
    expect(await l.push("Laptop", [edit, del])).toEqual({ ok: true, took: 2, conflicts: 0 });
    expect(l.source.items.has("k:x")).toBe(false);
    expect(await l.push("Laptop", [edit])).toEqual({ ok: true, took: 0, conflicts: 0 });
    expect(l.source.items.has("k:x")).toBe(false);
    expect(l.stream.meta("k:x")).toMatchObject({ deleted: true });
  });

  test("environments that get the same versions in any order end with the same record and value (an edit, a removal and an edit made apart; edits only)", async () => {
    const writers = new Map<string, DeviceKey>([["A", await makeDeviceKey()], ["B", await makeDeviceKey()]]);
    const a = writers.get("A")!;
    const b = writers.get("B")!;
    // A edits (E), then removes (T); B, apart, edits earlier than E (L).
    const E = sign(a, a.id, "k:x", DUMMY[0]!, { ts: DAY + 2_000, vv: { [a.id]: 1 } });
    const T = sign(a, a.id, "k:x", undefined, { ts: DAY + 3_000, vv: { [a.id]: 2 } });
    const L = sign(b, b.id, "k:x", DUMMY[1]!, { ts: DAY + 1_000, vv: { [b.id]: 1 } });
    // Edits only: A edits twice (E1, E2), B edits apart, between them (M).
    const E1 = sign(a, a.id, "k:y", DUMMY[0]!, { ts: DAY + 1_000, vv: { [a.id]: 1 } });
    const E2 = sign(a, a.id, "k:y", DUMMY[2]!, { ts: DAY + 3_000, vv: { [a.id]: 2 } });
    const M = sign(b, b.id, "k:y", DUMMY[1]!, { ts: DAY + 2_000, vv: { [b.id]: 1 } });
    const orders = <X,>(xs: X[]): X[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest])));
    const ends: string[] = [];
    const one = orders([E, T, L]);
    const two = orders([E1, E2, M]);
    for (let i = 0; i < one.length; i++) {
      const c = await lone([{ name: "A", kind: "desktop" }, { name: "B", kind: "desktop" }], { keys: writers });
      for (const e of one[i]!) await c.push("A", [e]);
      for (const e of two[i]!) await c.push("B", [e]);
      ends.push(JSON.stringify([c.stream.meta("k:x"), c.source.items.get("k:x") ?? null, c.stream.meta("k:y"), c.source.items.get("k:y") ?? null]));
    }
    expect(ends.length).toBe(6);
    expect(new Set(ends).size).toBe(1);
    expect(JSON.parse(ends[0]!)).toEqual([{ by: a.id, ts: DAY + 3_000, deleted: true }, null, { by: a.id, ts: DAY + 3_000, deleted: false }, DUMMY[2]!]);
  });

  test("a store that can't be written refuses the entry and takes it on the pull after it unlocks", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    w.at("Laptop").source.locked = true;
    await w.at("Studio").set("k:openai", DUMMY[0]!);
    await waitFor(() => w.at("Laptop").logs.some((l) => l.includes("k:openai") && l.includes("locked")));
    expect(w.at("Laptop").stream.meta("k:openai")).toBeUndefined();
    expect(w.at("Laptop").source.items.has("k:openai")).toBe(false);
    w.at("Laptop").source.locked = false;
    expect(await w.at("Laptop").stream.catchUp()).toBe(1);
    expect(w.at("Laptop").source.items.get("k:openai")).toBe(DUMMY[0]!);
    // A scan of a locked source takes nothing for removed.
    w.at("Laptop").source.locked = true;
    await w.at("Laptop").stream.scan();
    expect(w.at("Laptop").stream.meta("k:openai")?.deleted).toBe(false);
  });

  test("the state file and every log line hold no value, nor a plain hash of one", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    await w.at("Studio").set("k:a", DUMMY[0]!);
    await w.at("Studio").set("k:b", DUMMY[1]!);
    w.at("Laptop").source.locked = true;
    await w.at("Studio").set("k:c", DUMMY[2]!);
    await waitFor(() => w.at("Laptop").logs.some((l) => l.includes("k:c")));
    w.at("Laptop").source.locked = false;
    await w.at("Laptop").stream.catchUp();
    await waitFor(() => w.at("Laptop").source.items.get("k:c") === DUMMY[2]);
    for (const n of ["Studio", "Laptop"]) {
      const files = readdirSync(join(w.at(n).home, "sync"));
      expect(files).toEqual(["test-records.json"]);
      const text = readFileSync(join(w.at(n).home, "sync", "test-records.json"), "utf8") + w.at(n).logs.join("\n");
      for (const v of DUMMY) {
        expect(text.includes(v)).toBe(false);
        expect(text.includes(createHash("sha256").update(v).digest("hex"))).toBe(false);
      }
    }
  });

  test("a stream started with its first scan in the background returns at once and finds what the source holds", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-ks1-bg-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const key = await makeDeviceKey();
    const registry = await FileDeviceRegistry.open({ home, key, clock, self: { name: "Studio" } });
    const source = new MapSource();
    source.items.set("k:a", DUMMY[0]!);
    const transport = { handle: () => () => {}, links: () => [] as never, watch: () => () => {}, connect: async () => { throw new Error("no link"); } };
    const stream = await RecordStream.start<string>({ home, prefix: "test:", fileName: "test-records", self: key.id, key, store: new MemorySecretStore(), transport, registry, now: () => DAY, source, firstScanInBackground: true });
    stops.push(() => stream.close());
    await waitFor(() => stream.meta("k:a") !== undefined);
    expect(stream.meta("k:a")).toMatchObject({ by: key.id, deleted: false });
  });

  test("a change made while the stream's key store is locked gets its version once the store unlocks", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-ks1-locked-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const key = await makeDeviceKey();
    const registry = await FileDeviceRegistry.open({ home, key, clock, self: { name: "Studio" } });
    const store = new MemorySecretStore({ locked: "locked at start" });
    const source = new MapSource();
    const transport = { handle: () => () => {}, links: () => [] as never, watch: () => () => {}, connect: async () => { throw new Error("no link"); } };
    const stream = await RecordStream.start<string>({ home, prefix: "test:", fileName: "test-records", self: key.id, key, store, transport, registry, now: () => DAY, source });
    stops.push(() => stream.close());
    source.items.set("k:a", DUMMY[0]!);
    await stream.changed("k:a");
    expect(stream.meta("k:a")).toBeUndefined();
    store.unlock();
    await stream.catchUp();
    expect(stream.meta("k:a")).toMatchObject({ by: key.id, deleted: false });
  });
});

describe("only the user's environments take part", () => {
  test("a phone and a browser get nothing: their heads list nothing, their pull and push are refused, no push goes to them", async () => {
    const l = await lone([{ name: "Phone", kind: "phone" }, { name: "Browser", kind: "browser" }, { name: "Laptop", kind: "desktop" }]);
    await l.set("k:openai", DUMMY[0]!);
    // Every peer is "up" in this fake: only the laptop is sent anything.
    expect(l.sent.filter((s) => s.method === "sync.push").map((s) => s.peer)).toEqual([l.id("Laptop")]);
    for (const n of ["Phone", "Browser"]) {
      expect(await l.call("sync.heads", { prefixes: ["test:"] }, n)).toEqual({ heads: {} });
      await expect(l.call("sync.pull", { stream: STREAM }, n)).rejects.toThrow("only a paired environment syncs");
      await expect(l.call("sync.push", { stream: STREAM, entries: [l.signed(n, "k:x", DUMMY[1]!)] }, n)).rejects.toThrow("only a paired environment syncs");
    }
    expect(l.source.items.get("k:x")).toBeUndefined();
    // The laptop is answered.
    const heads = (await l.call("sync.heads", { prefixes: ["test:"] }, "Laptop")) as { heads: Record<string, unknown> };
    expect(Object.keys(heads.heads)).toEqual([STREAM]);
    const page = (await l.call("sync.pull", { stream: STREAM }, "Laptop")) as { entries: RecordEntry[] };
    expect(page.entries.map((e) => [e.id, e.value])).toEqual([["k:openai", DUMMY[0]!]]);
  });

  test("a revoked environment gets nothing new and its push is refused", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }, { name: "Old", kind: "desktop" }]);
    await l.registry.revoke(l.id("Old"));
    await l.set("k:openai", DUMMY[0]!);
    expect(l.sent.filter((s) => s.method === "sync.push").map((s) => s.peer)).toEqual([l.id("Laptop")]);
    expect(await l.call("sync.heads", {}, "Old")).toEqual({ heads: {} });
    await expect(l.call("sync.pull", { stream: STREAM }, "Old")).rejects.toThrow("only a paired environment syncs");
    await expect(l.call("sync.push", { stream: STREAM, entries: [l.signed("Old", "k:x", DUMMY[1]!)] }, "Old")).rejects.toThrow("only a paired environment syncs");
    // A version the revoked computer wrote, passed on by a current one, is skipped; the rest is taken.
    const r = await l.call("sync.push", { stream: STREAM, entries: [l.signed("Old", "k:x", DUMMY[1]!), l.signed("Laptop", "k:y", DUMMY[2]!)] }, "Laptop");
    expect(r).toEqual({ ok: true, took: 1, conflicts: 0, skipped: [{ id: "k:x", reason: "not_writer" }] });
    expect(l.source.items.has("k:x")).toBe(false);
    expect(l.source.items.get("k:y")).toBe(DUMMY[2]!);
  });

  test("a version signed by a device not in this registry, or by another key than its writer's, is skipped; the rest taken", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }]);
    const stranger = await makeDeviceKey();
    const forged = sign(stranger, stranger.id, "k:a", DUMMY[0]!);
    const misattributed = sign(stranger, l.id("Laptop"), "k:b", DUMMY[1]!);
    const good = l.signed("Laptop", "k:c", DUMMY[2]!);
    const r = await l.call("sync.push", { stream: STREAM, entries: [forged, misattributed, good] }, "Laptop");
    expect(r).toEqual({ ok: true, took: 1, conflicts: 0, skipped: [{ id: "k:a", reason: "not_writer" }, { id: "k:b", reason: "not_writer" }] });
    expect([...l.source.items.keys()]).toEqual(["k:c"]);
  });

  test("caps refuse a push whole; an id the source doesn't take or a value it can't is skipped", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }], { limits: { pushEntries: 2, valueBytes: 32 } });
    const three = ["k:1", "k:2", "k:3"].map((id) => l.signed("Laptop", id, DUMMY[0]!));
    expect(await l.call("sync.push", { stream: STREAM, entries: three }, "Laptop")).toMatchObject({ ok: false, reason: "too_many" });
    const big = [l.signed("Laptop", "k:1", DUMMY[0]!), l.signed("Laptop", "k:2", "x".repeat(33))];
    expect(await l.call("sync.push", { stream: STREAM, entries: big }, "Laptop")).toMatchObject({ ok: false, reason: "too_large" });
    expect(l.source.items.size).toBe(0);
    const odd = [l.signed("Laptop", "other:1", DUMMY[0]!), l.signed("Laptop", "k:2", " not canonical")];
    expect(await l.call("sync.push", { stream: STREAM, entries: odd }, "Laptop")).toEqual({
      ok: true, took: 0, conflicts: 0, skipped: [{ id: "other:1", reason: "not_accepted" }, { id: "k:2", reason: "bad_value" }],
    });
  });

  test("an environment revoked after the first change is sent nothing for the next", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }, { name: "Old", kind: "desktop" }]);
    await l.set("k:a", DUMMY[0]!);
    expect(l.sent.filter((s) => s.method === "sync.push").map((s) => s.peer).sort()).toEqual([l.id("Laptop"), l.id("Old")].sort());
    l.sent.length = 0;
    await l.registry.revoke(l.id("Old"));
    await l.set("k:a", DUMMY[1]!);
    expect(l.sent.filter((s) => s.method === "sync.push").map((s) => s.peer)).toEqual([l.id("Laptop")]);
  });

  test("a push that would pass the records cap is refused whole", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }], { limits: { records: 2 } });
    await l.set("k:mine", DUMMY[0]!);
    const two = [l.signed("Laptop", "k:1", DUMMY[1]!), l.signed("Laptop", "k:2", DUMMY[2]!)];
    expect(await l.push("Laptop", two)).toMatchObject({ ok: false, reason: "over_quota" });
    expect([...l.source.items.keys()]).toEqual(["k:mine"]);
  });

  test("a restart keeps the vectors and the digest key: nothing changed reads as nothing changed, and old versions stay old", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }]);
    await l.set("k:a", DUMMY[0]!);
    const first = l.signed("Laptop", "k:b", DUMMY[1]!);
    expect(await l.push("Laptop", [first])).toMatchObject({ ok: true, took: 1 });
    const before = [l.stream.meta("k:a"), l.stream.meta("k:b")];
    await l.restart();
    await l.stream.scan();
    expect([l.stream.meta("k:a"), l.stream.meta("k:b")]).toEqual(before);
    expect(await l.push("Laptop", [first])).toEqual({ ok: true, took: 0, conflicts: 0 });
  });

  test("a stream that was closed takes nothing: what it had asked for before comes to the one started after it, as its writer's version, not as one of this environment's own", async () => {
    const w = await world(["A", "B"]);
    await w.link("A", "B");
    const a = w.at("A"), b = w.at("B");
    await b.set("k:a", DUMMY[0]!);
    await waitFor(() => a.stream.meta("k:a")?.by === b.d.id && a.source.items.get("k:a") === DUMMY[0]);
    /** `at`'s requests go through `on` first. */
    const through = (d: ClusterDevice, on: (method: string) => Promise<void>) => {
      const connect = d.transport.connect.bind(d.transport);
      d.transport.connect = async (peer) => {
        const link = await connect(peer);
        return new Proxy(link, {
          get: (t, k) => k !== "request" ? Reflect.get(t, k, t) : async (method: string, params: unknown) => { await on(method); return t.request(method, params); },
        });
      };
    };
    // Each look of A's at what B holds waits until it is let go: the first is the closed stream's, the next the new one's.
    const held: (() => void)[] = [];
    through(a.d, async (method) => { if (method === "sync.heads") await new Promise<void>((go) => held.push(go)); });
    // What B sends of itself finds A stopped.
    through(b.d, async (method) => { if (method === "sync.push") throw new Error("A is off"); });
    const before = a.source.applied.length;
    const late = a.stream.catchUpFrom(b.d.id);
    await waitFor(() => held.length === 1);
    a.stream.close();
    await b.set("k:a", DUMMY[1]!);
    w.tick();
    await a.restart();
    await waitFor(() => held.length === 2);
    held[0]!();
    expect(await late).toBe(0);
    expect(a.source.applied.length).toBe(before);
    expect(a.source.items.get("k:a")).toBe(DUMMY[0]!);
    held[1]!();
    await waitFor(() => a.source.items.get("k:a") === DUMMY[1]);
    await a.stream.scan();
    expect(a.stream.meta("k:a")).toEqual(b.stream.meta("k:a")!);
    expect(a.stream.meta("k:a")?.by).toBe(b.d.id);
  });

  test("forget clears a record quietly: a peer's copy isn't taken back, and a later write here goes past it", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }]);
    const theirs = l.signed("Laptop", "k:a", DUMMY[0]!);
    await l.push("Laptop", [theirs]);
    await l.stream.forget(["k:a"]);
    l.source.items.delete("k:a");
    await l.stream.scan();
    expect(l.stream.meta("k:a")).toBeUndefined();
    expect(await l.push("Laptop", [theirs])).toEqual({ ok: true, took: 0, conflicts: 0 });
    expect(l.source.items.has("k:a")).toBe(false);
    l.sent.length = 0;
    await l.set("k:a", DUMMY[1]!);
    const sent = l.sent.find((s) => s.method === "sync.push")?.params as { entries: RecordEntry[] };
    expect(sent.entries[0]!.vv).toEqual({ [l.id("Laptop")]: 1, [l.self]: 1 });
  });

  test("writers names every environment that wrote a version this one has seen, whoever wrote the last, also after forget and a restart", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }]);
    expect(l.stream.writers("k:a")).toEqual([]);
    const theirs = l.signed("Laptop", "k:a", DUMMY[0]!);
    await l.push("Laptop", [theirs]);
    expect(l.stream.writers("k:a")).toEqual([l.id("Laptop")]);
    await l.set("k:a", DUMMY[1]!);
    expect(l.stream.meta("k:a")?.by).toBe(l.self);
    expect(l.stream.writers("k:a")).toEqual([l.id("Laptop"), l.self].sort());
    await l.stream.forget(["k:a"]);
    expect(l.stream.writers("k:a")).toEqual([l.id("Laptop"), l.self].sort());
    await l.restart();
    expect(l.stream.writers("k:a")).toEqual([l.id("Laptop"), l.self].sort());
  });
});

// ---- helpers ----

function sign(key: DeviceKey, by: string, id: string, value: string | undefined, o: { vv?: Record<string, number>; ts?: number } = {}): RecordEntry {
  const v = { vv: o.vv ?? { [by]: 1 }, ts: o.ts ?? DAY, by, deleted: value === undefined };
  return { id, ...v, sig: toBase64(key.sign(recordStatement(STREAM, id, v, value))), ...(value !== undefined ? { value } : {}) };
}

/** One computer with a real registry and a fake transport whose handlers a test calls with any sender; every paired
 *  device counts as linked, so what is sent to whom shows. */
async function lone(peers: { name: string; kind: DeviceKind }[], o: { limits?: { pushEntries?: number; valueBytes?: number; records?: number }; keys?: Map<string, DeviceKey> } = {}) {
  const home = mkdtempSync(join(tmpdir(), "moss-ks1-lone-"));
  stops.push(() => rmSync(home, { recursive: true, force: true }));
  const key = await makeDeviceKey();
  const registry = await FileDeviceRegistry.open({ home, key, clock, self: { name: "Studio" } });
  const keys = new Map<string, DeviceKey>();
  for (const p of peers) {
    const k = o.keys?.get(p.name) ?? (await makeDeviceKey());
    const runsCore = p.kind === "desktop" || p.kind === "server" || p.kind === "cloud";
    const rec = recordFor(k, p.name);
    await registry.add({ ...rec, kind: p.kind, runsCore, ...(runsCore ? {} : { computer: undefined }) }, { via: "terminal" });
    keys.set(p.name, k);
  }
  const handlers = new Map<string, (params: unknown, from: string) => unknown>();
  const sent: { peer: string; method: string; params: unknown }[] = [];
  const transport = {
    handle(m: string, fn: (params: unknown, from: string) => unknown) {
      handlers.set(m, fn);
      return () => handlers.delete(m);
    },
    links: () => [...keys.values()].map((k) => ({ peer: k.id, up: true })) as never,
    watch: () => () => {},
    connect: async (peer: string) => ({
      request: async (method: string, params: unknown) => {
        sent.push({ peer, method, params });
        return { ok: true, took: 0, conflicts: 0 };
      },
    }) as never,
  };
  const source = new MapSource();
  const conflicts: string[] = [];
  const store = new MemorySecretStore();
  const open = async () => {
    const s = await RecordStream.start<string>({
      home, prefix: "test:", fileName: "test-records", self: key.id, key, store, transport, registry,
      now: () => DAY + 60_000, source, ...(o.limits ? { limits: o.limits } : {}),
      onConflict: (cid, kept, dropped) => conflicts.push(`${cid} kept ${kept} dropped ${dropped}`),
    });
    source.stream = s;
    stops.push(() => s.close());
    return s;
  };
  let stream = await open();
  const id = (n: string) => keys.get(n)!.id;
  return {
    registry, source, sent, id, conflicts, self: key.id, key: (n: string) => keys.get(n)!, home,
    get stream() {
      return stream;
    },
    async restart() {
      stream.close();
      stream = await open();
    },
    async set(rid: string, v: string) {
      source.items.set(rid, v);
      await stream.changed(rid);
      await Bun.sleep(20);
    },
    call: async (method: string, params: unknown, from: string) => handlers.get(method)!(params, id(from)),
    signed: (n: string, rid: string, v: string | undefined, so: { vv?: Record<string, number>; ts?: number } = {}) => sign(keys.get(n)!, keys.get(n)!.id, rid, v, so),
    push: (from: string, entries: RecordEntry[]) => handlers.get("sync.push")!({ stream: STREAM, entries }, id(from)),
  };
}
