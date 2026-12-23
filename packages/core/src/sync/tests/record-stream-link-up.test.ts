// The record stream at a link-up (lead L12's key and settings sync): when a link to one of the person's computers comes up
// on this side, the stream pulls from it as before and also asks it, with `sync.askpull`, to pull from this computer. So a
// version made while no link was up (a sign-in written while the engine was stopped, found at the engine's start) reaches a
// computer that holds the link as up all along and so sees no up event of its own. The request is taken only from one of
// the person's own paired computers (the check `sync.pull` uses), starts one pull that asks nothing back, and requests for
// one computer fold into the pull running or queued for it; an older build that doesn't know the request changes nothing.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceKind, LinkView } from "@waifucave/moss-protocol";
import { SystemClock } from "../../clock/system-clock";
import { ContractError } from "../../contracts/common";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { FileDeviceRegistry } from "../../devices/registry";
import { type ClusterDevice, makeDeviceKey, makeLinkCluster, recordFor } from "../../links/testing";
import { type RecordFrom, type RecordSource, RecordStream, type RecordStreamOptions } from "../record-stream";

const clock = new SystemClock();
setDefaultTimeout(20_000);
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const DAY = Date.UTC(2026, 11, 10, 12);
const DUMMY = ["sk-dummy-1", "sk-dummy-2", "sk-dummy-3"];
const STREAM = "test:all";
type Transport = RecordStreamOptions<string>["transport"];

async function settles(cond: () => boolean, ms = 3_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) return false;
    await Bun.sleep(10);
  }
  return true;
}

class MapSource implements RecordSource<string> {
  readonly items = new Map<string, string>();
  stream: RecordStream<string> | undefined;
  readonly applied: { id: string; from: RecordFrom }[] = [];
  list(): string[] {
    return [...this.items.keys()];
  }
  read(id: string): string | undefined {
    return this.items.get(id);
  }
  apply(id: string, value: string | undefined, from: RecordFrom): void {
    if (value === undefined) this.items.delete(id);
    else this.items.set(id, value);
    this.applied.push({ id, from });
    void this.stream?.changed(id);
  }
  encode(v: string): string {
    return v;
  }
  decode(t: string): string | undefined {
    return t;
  }
  accepts(id: string): boolean {
    return id.startsWith("k:");
  }
}

/** A computer's transport as its stream sees it: the real one, counting the requests it serves by method, and able to
 *  show the stream no links (`hidden`: no link is up on this side yet) or to keep a peer's events from it (`deaf`: the
 *  link stays up for it, as when the peer came back inside the silence limit and the link was adopted with no event). */
class Gate implements Transport {
  readonly served: Record<string, number> = {};
  readonly deaf = new Set<string>();
  hidden = false;
  readonly #fns = new Set<(v: LinkView) => void>();
  constructor(readonly real: ClusterDevice["transport"]) {
    real.watch((v) => {
      if (!this.hidden && !this.deaf.has(v.peer)) this.#emit(v);
    });
  }
  #emit(v: LinkView): void {
    for (const fn of [...this.#fns]) fn(v);
  }
  connect: Transport["connect"] = (peer, opts) => this.real.connect(peer, opts);
  handle: Transport["handle"] = (method, fn) => this.real.handle(method, (params, from) => {
    this.served[method] = (this.served[method] ?? 0) + 1;
    return fn(params, from);
  });
  links: Transport["links"] = () => (this.hidden ? [] : this.real.links());
  watch: Transport["watch"] = (fn) => {
    this.#fns.add(fn);
    return () => this.#fns.delete(fn);
  };
  /** The link to `peer` goes down on this side: nothing is listed, the stream is told. */
  drop(peer: string): void {
    this.hidden = true;
    this.#emit({ peer, up: false } as LinkView);
  }
  /** The link to `peer` comes up on this side: the stream is told, as the transport tells it. */
  show(peer: string): void {
    this.hidden = false;
    const v = this.real.links().find((l) => l.peer === peer && l.up);
    if (!v) throw new Error("no link is up to show");
    this.#emit(v);
  }
}

interface Computer {
  d: ClusterDevice;
  gate: Gate;
  home: string;
  source: MapSource;
  store: MemorySecretStore;
  stream: RecordStream<string>;
  logs: string[];
  /** Stops the stream; the source keeps its items (the engine is off). */
  stop(): void;
  start(): Promise<void>;
}

async function world(names: string[]) {
  const c = await makeLinkCluster(names, { clock });
  stops.push(() => c.close());
  const now = () => DAY;
  const computers = new Map<string, Computer>();
  for (const n of names) {
    const d = c.devices.get(n)!;
    const home = mkdtempSync(join(tmpdir(), "moss-ks15-records-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const source = new MapSource();
    const store = new MemorySecretStore();
    const logs: string[] = [];
    const gate = new Gate(d.transport);
    const begin = async () => {
      const s = await RecordStream.start<string>({
        home, prefix: "test:", fileName: "test-records", self: d.id, key: d.key, store, transport: gate, registry: d.registry,
        now, source, log: (l) => logs.push(l),
      });
      source.stream = s;
      return s;
    };
    const me: Computer = {
      d, gate, home, source, store, logs, stream: await begin(),
      stop: () => me.stream.close(),
      async start() {
        me.stream = await begin();
      },
    };
    stops.push(() => me.stream.close());
    computers.set(n, me);
  }
  const at = (n: string) => computers.get(n)!;
  return { c, at };
}

/** A and B linked and in step; B then stops hearing of A's link (it will hold it as up whatever happens to it), and A is
 *  stopped, a sign-in is written while it is stopped, and A starts again with no link up on its side. */
async function restartedWithNoLink() {
  const w = await world(["A", "B"]);
  const [a, b] = [w.at("A"), w.at("B")];
  await a.d.transport.connect(b.d.id);
  await settles(() => a.gate.real.links().some((l) => l.up) && b.gate.real.links().some((l) => l.up));
  await Bun.sleep(300); // the exchange of the first link-up is over (on the base too: no pull of it meets the restart)
  b.gate.deaf.add(a.d.id);
  a.stop();
  a.source.items.set("k:signin", DUMMY[0]!);
  a.gate.hidden = true;
  await a.start();
  return { ...w, a, b };
}

/** A and B linked and in step; B then stops hearing of A's link. The same stream on A loses its link and a sign-in is
 *  written in the gap (pushed to nobody); A's link then comes up again on A's side only. */
async function reconnectedAfterAGap() {
  const w = await world(["A", "B"]);
  const [a, b] = [w.at("A"), w.at("B")];
  await a.d.transport.connect(b.d.id);
  await settles(() => a.gate.real.links().some((l) => l.up) && b.gate.real.links().some((l) => l.up));
  await Bun.sleep(300); // the exchange of the first link-up is over
  b.gate.deaf.add(a.d.id);
  a.gate.drop(b.d.id);
  a.source.items.set("k:signin", DUMMY[0]!);
  await a.stream.changed("k:signin");
  return { ...w, a, b };
}

describe("at a link-up each side also has the other pull", () => {
  test("a version made while no link was up reaches the environment that sees no up event of its own", async () => {
    const { a, b } = await restartedWithNoLink();
    expect(a.stream.meta("k:signin")).toMatchObject({ by: a.d.id, deleted: false });
    await Bun.sleep(100);
    expect(b.source.items.has("k:signin")).toBe(false); // pushed to nobody: no link was up on A's side
    a.gate.show(b.d.id);
    expect(await settles(() => b.source.items.get("k:signin") === DUMMY[0])).toBe(true);
    expect(b.source.applied.at(-1)?.from).toMatchObject({ writer: a.d.id, via: a.d.id });
    expect(b.stream.meta("k:signin")).toMatchObject({ by: a.d.id, deleted: false });
  });

  test("the same process reconnects with no restart, the peer sees no event, and a change made in the gap still reaches it", async () => {
    const { a, b } = await reconnectedAfterAGap();
    await Bun.sleep(100);
    expect(b.source.items.has("k:signin")).toBe(false);
    a.gate.show(b.d.id);
    expect(await settles(() => b.source.items.get("k:signin") === DUMMY[0])).toBe(true);
    expect(b.stream.meta("k:signin")).toMatchObject({ by: a.d.id, deleted: false });
  });

  test("an environment that opens this list after the link is up: both have each other's versions as it opens, and the log says it wasn't open yet", async () => {
    const w = await world(["A", "B"]);
    const [a, b] = [w.at("A"), w.at("B")];
    a.stop(); // A is starting: another list of it is open already, this one isn't
    const other = await RecordStream.start<string>({
      home: a.home, prefix: "other:", fileName: "other-records", self: a.d.id, key: a.d.key, store: a.store, transport: a.gate, registry: a.d.registry,
      now: () => DAY, source: new MapSource(),
    });
    stops.push(() => other.close());
    a.source.items.set("k:a", DUMMY[0]!);
    b.source.items.set("k:b", DUMMY[0]!);
    await b.stream.changed("k:b");
    await a.d.transport.connect(b.d.id);
    expect(await settles(() => b.logs.some((l) => l.includes("hasn't opened this list yet")))).toBe(true);
    expect(b.logs.some((l) => l.includes("failed"))).toBe(false);
    await a.start();
    expect(await settles(() => a.source.items.get("k:b") === DUMMY[0] && b.source.items.get("k:a") === DUMMY[0])).toBe(true);
  });

  test("the pull a request starts asks nothing back: A is asked by nobody, B once", async () => {
    const { a, b } = await restartedWithNoLink();
    for (const x of [a, b]) for (const k of Object.keys(x.gate.served)) x.gate.served[k] = 0;
    a.gate.show(b.d.id);
    expect(await settles(() => b.source.items.has("k:signin"))).toBe(true);
    await Bun.sleep(150);
    expect(b.gate.served["sync.askpull"]).toBe(1);
    expect(a.gate.served["sync.askpull"] ?? 0).toBe(0);
    // A pulled from B once (its own up); B pulled from A once (the request): one heads each.
    expect(b.gate.served["sync.heads"]).toBe(1);
    expect(a.gate.served["sync.heads"]).toBe(1);
  });

  test("the ordinary case, both sides see the up: each ends with the other's versions, at most one pull more per side than before", async () => {
    const w = await world(["A", "B"]);
    const [a, b] = [w.at("A"), w.at("B")];
    // Each holds a version the other lacks, made while no link was up.
    a.source.items.set("k:a", DUMMY[0]!);
    b.source.items.set("k:b", DUMMY[1]!);
    await a.stream.changed("k:a");
    await b.stream.changed("k:b");
    await a.d.transport.connect(b.d.id);
    expect(await settles(() => a.source.items.get("k:b") === DUMMY[1] && b.source.items.get("k:a") === DUMMY[0])).toBe(true);
    await Bun.sleep(200);
    // Each side was pulled from at most twice (its own up, and the request), and asked at most once.
    for (const x of [a, b]) {
      expect(x.gate.served["sync.heads"]).toBeLessThanOrEqual(2);
      expect(x.gate.served["sync.askpull"]).toBe(1);
      expect(x.gate.served["sync.pull"] ?? 0).toBeLessThanOrEqual(2);
    }
    // Nothing is made over again: no conflict-free echo, each holds one version of each.
    expect(a.stream.meta("k:b")).toMatchObject({ by: b.d.id });
    expect(b.stream.meta("k:a")).toMatchObject({ by: a.d.id });
  });
});

// ---- the request's check, folding and an older peer ----

async function lone(peers: { name: string; kind: DeviceKind; revoke?: boolean }[], o: { up?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), "moss-ks15-lone-"));
  stops.push(() => rmSync(home, { recursive: true, force: true }));
  const key = await makeDeviceKey();
  const registry = await FileDeviceRegistry.open({ home, key, clock, self: { name: "Studio" } });
  const keys = new Map<string, Awaited<ReturnType<typeof makeDeviceKey>>>();
  for (const p of peers) {
    const k = await makeDeviceKey();
    const runsCore = p.kind === "desktop" || p.kind === "server" || p.kind === "cloud";
    await registry.add({ ...recordFor(k, p.name), kind: p.kind, runsCore, ...(runsCore ? {} : { computer: undefined }) }, { via: "terminal" });
    keys.set(p.name, k);
    if (p.revoke) await registry.revoke(k.id);
  }
  const handlers = new Map<string, (params: unknown, from: string) => unknown>();
  const sent: { peer: string; method: string }[] = [];
  const watchers = new Set<(v: LinkView) => void>();
  /** Held answers to `sync.heads`: while `holdHeads`, each waits for `release()`. */
  let holdHeads = false;
  const held: (() => void)[] = [];
  let askAnswer: () => unknown = () => ({ ok: true });
  const transport = {
    handle(m: string, fn: (params: unknown, from: string) => unknown) {
      handlers.set(m, fn);
      return () => handlers.delete(m);
    },
    links: () => (o.up ? ([...keys.values()].map((k) => ({ peer: k.id, up: true })) as never) : []),
    watch: (fn: (v: LinkView) => void) => {
      watchers.add(fn);
      return () => watchers.delete(fn);
    },
    connect: async (peer: string) => ({
      request: async (method: string) => {
        sent.push({ peer, method });
        if (method === "sync.askpull") return askAnswer();
        if (method === "sync.heads") {
          if (holdHeads) await new Promise<void>((r) => held.push(r));
          return { heads: {} };
        }
        return { ok: true, took: 0, conflicts: 0 };
      },
    }) as never,
  };
  const logs: string[] = [];
  const stream = await RecordStream.start<string>({
    home, prefix: "test:", fileName: "test-records", self: key.id, key, store: new MemorySecretStore(), transport, registry,
    now: () => DAY, source: new MapSource(), log: (l) => logs.push(l),
  });
  stops.push(() => stream.close());
  const id = (n: string) => keys.get(n)!.id;
  return {
    sent, logs, id, stream,
    count: (method: string, peer?: string) => sent.filter((s) => s.method === method && (peer === undefined || s.peer === peer)).length,
    call: async (method: string, params: unknown, from: string) => handlers.get(method)!(params, from === "nobody" ? "no-such-device-0000" : id(from)),
    hold: (on: boolean) => {
      holdHeads = on;
      if (!on) for (const r of held.splice(0)) r();
    },
    askAnswer: (fn: () => unknown) => { askAnswer = fn; },
    up: (n: string, up = true) => { for (const fn of [...watchers]) fn({ peer: id(n), up } as LinkView); },
  };
}

describe("the request", () => {
  test("it is refused from a phone, a browser, a revoked environment and a device not paired, and starts nothing; a paired environment's starts a pull", async () => {
    const l = await lone([{ name: "Phone", kind: "phone" }, { name: "Browser", kind: "browser" }, { name: "Old", kind: "desktop", revoke: true }, { name: "Laptop", kind: "desktop" }]);
    for (const n of ["Phone", "Browser", "Old", "nobody"]) {
      await expect(l.call("sync.askpull", { stream: STREAM }, n)).rejects.toThrow("only a paired environment syncs");
    }
    await Bun.sleep(100);
    expect(l.count("sync.heads")).toBe(0);
    expect(l.sent).toEqual([]);
    // The paired computer's request is answered at once and starts one pull from it.
    expect(await l.call("sync.askpull", { stream: STREAM }, "Laptop")).toEqual({ ok: true });
    expect(await settles(() => l.count("sync.heads", l.id("Laptop")) === 1)).toBe(true);
    // A request for a stream this one doesn't hold is refused too.
    await expect(l.call("sync.askpull", { stream: "test:other" }, "Laptop")).rejects.toThrow("bad params");
    await expect(l.call("sync.askpull", { stream: "elsewhere:all" }, "Laptop")).rejects.toThrow("bad params");
  });

  test("ten requests while one pull runs make at most one more pull, and the queue doesn't grow", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }]);
    l.hold(true);
    await l.call("sync.askpull", { stream: STREAM }, "Laptop");
    expect(await settles(() => l.count("sync.heads") === 1)).toBe(true);
    for (let i = 0; i < 10; i++) await l.call("sync.askpull", { stream: STREAM }, "Laptop");
    await Bun.sleep(50);
    expect(l.count("sync.heads")).toBe(1); // never two pulls from the same computer at once
    l.hold(false);
    expect(await settles(() => l.count("sync.heads") === 2)).toBe(true);
    await Bun.sleep(150);
    expect(l.count("sync.heads")).toBe(2);
    // Idle again: the next request is one pull.
    await l.call("sync.askpull", { stream: STREAM }, "Laptop");
    expect(await settles(() => l.count("sync.heads") === 3)).toBe(true);
    await Bun.sleep(100);
    expect(l.count("sync.heads")).toBe(3);
    // No request went back out.
    expect(l.count("sync.askpull")).toBe(0);
  });

  test("a build that doesn't know the request changes nothing: the pull happens, no error surfaces, one line, no retry", async () => {
    const l = await lone([{ name: "Laptop", kind: "desktop" }]);
    l.askAnswer(() => {
      throw new ContractError("not_found", "serves no `sync.askpull`");
    });
    l.up("Laptop");
    expect(await settles(() => l.count("sync.askpull") === 1 && l.count("sync.heads") === 1)).toBe(true);
    await Bun.sleep(150);
    expect(l.count("sync.askpull")).toBe(1);
    expect(l.count("sync.heads")).toBe(1);
    const line = `[test: sync] ${l.id("Laptop")} hasn't opened this list yet (it is starting, or runs an older version): both sides fetch from each other as soon as it does`;
    expect(l.logs).toEqual([line]);
    // The link drops and comes back: asked again once, still one line.
    l.up("Laptop", false);
    l.up("Laptop");
    expect(await settles(() => l.count("sync.askpull") === 2 && l.count("sync.heads") === 2)).toBe(true);
    await Bun.sleep(100);
    expect(l.count("sync.askpull")).toBe(2);
    expect(l.logs).toEqual([line]);
    // Nothing but a computer is asked.
    expect(new Set(l.sent.map((s) => s.peer))).toEqual(new Set([l.id("Laptop")]));
  });

  test("links already up at the start are asked once each, environments only", async () => {
    const l = await lone([{ name: "Phone", kind: "phone" }, { name: "Laptop", kind: "desktop" }, { name: "Server", kind: "server" }], { up: true });
    expect(await settles(() => l.count("sync.askpull") === 2)).toBe(true);
    await Bun.sleep(100);
    expect(l.count("sync.askpull", l.id("Laptop"))).toBe(1);
    expect(l.count("sync.askpull", l.id("Server"))).toBe(1);
    expect(l.count("sync.askpull", l.id("Phone"))).toBe(0);
    expect(l.count("sync.heads", l.id("Phone"))).toBe(0);
  });
});
