// Sessions' records copied live between computers (D-M2's ask): the runner's records reach the others as they're
// written, so the computer that takes over finds the old runner's open turn and its started call without a restart;
// a computer that comes online later catches up; only the session's writer is taken, and records from an earlier
// lease arrive marked late. The host here is a stand-in with the shape lane D's `DurableSessionHost` takes.
import { afterEach, describe, expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-protocol";
import { projectRecords } from "../../sessions/wire";
import { SystemClock } from "../../clock/system-clock";
import { ContractError, Listeners } from "../../contracts/common";
import type { SessionRecord, SessionRecordBody } from "../../contracts/session-host";
import { makeLinkCluster } from "../../links/testing";
import { sameRecord, SessionRecordSync, type SessionHostForSync } from "../session-records";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
/** What each computer's sync said, this test. */
let syncLogs: string[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
  syncLogs = [];
});

class MemoryHost implements SessionHostForSync {
  readonly sessions = new Map<string, { view: SessionView; records: SessionRecord[] }>();
  readonly ingested: { from: string; late: boolean; n: number }[] = [];
  readonly #taps = new Listeners<{ record: SessionRecord; view: SessionView }>();

  open(view: SessionView): void {
    this.sessions.set(view.id, { view, records: [] });
  }

  /** The bodies of a session's log, in order (what two copies compare). */
  bodies(id: string): string[] {
    return (this.sessions.get(id)?.records ?? []).map((r) => JSON.stringify({ ...r, late: undefined }));
  }

  record(id: string, body: SessionRecordBody, epoch = 1): SessionRecord {
    const s = this.sessions.get(id)!;
    const record = { ...body, seq: s.records.length, sessionId: id, ts: Date.now(), epoch } as SessionRecord;
    s.records.push(record);
    this.#taps.emit({ record, view: s.view });
    return record;
  }

  tap(fn: (e: { record: SessionRecord; view: SessionView }) => void) {
    return this.#taps.add(fn);
  }

  history(id: string, opts: { afterSeq?: number; limit?: number } = {}): SessionRecord[] {
    const all = this.sessions.get(id)?.records ?? [];
    const from = (opts.afterSeq ?? -1) + 1;
    return all.slice(from, opts.limit === undefined ? undefined : from + opts.limit);
  }

  list(): SessionView[] {
    return [...this.sessions.values()].map((s) => s.view);
  }

  get(id: string): SessionView | undefined {
    return this.sessions.get(id)?.view;
  }

  head(id: string): number {
    return this.sessions.get(id)?.records.length ?? 0;
  }

  /** As lane D's host: a record is told of once the drive holds it. `hold` keeps the drive busy with what is written from then on; what
   *  waited is held by the drive once `free` is called. */
  #drive: { told: Map<string, number>; free: PromiseWithResolvers<void> } | undefined;
  hold(): void {
    this.#drive = { told: new Map([...this.sessions].map(([id, s]) => [id, s.records.length])), free: Promise.withResolvers<void>() };
  }
  /** The drive holds the first `n` by now. */
  holds(id: string, n: number): void { this.#drive?.told.set(id, n); }
  free(): void {
    this.#drive?.free.resolve();
    this.#drive = undefined;
  }
  length(id: string): number {
    return this.#drive === undefined ? this.head(id) : this.#drive.told.get(id) ?? 0;
  }
  async settled(_id: string): Promise<boolean> {
    await this.#drive?.free.promise;
    return true;
  }

  /** As lane D's host: a record at a held seq is skipped when it's the same, a different one is a fork (`conflict`),
   *  checked whole before anything is written. */
  ingest(view: SessionView, records: SessionRecord[], opts: { from: string; late: boolean }): void {
    const s = this.sessions.get(view.id) ?? { view, records: [] };
    for (const r of records) {
      const held = s.records[r.seq];
      if (held !== undefined && !sameRecord(held, r)) throw new ContractError("conflict", `a fork at ${r.seq}`);
    }
    s.view = view;
    const fresh = records.filter((r) => r.seq >= s.records.length).map((r) => (opts.late ? { ...r, late: true } : r) as SessionRecord);
    s.records.push(...fresh);
    this.sessions.set(view.id, s);
    if (fresh.length > 0) this.ingested.push({ from: opts.from, late: opts.late, n: fresh.length });
  }

  readonly asides: { id: string; from: string; records: SessionRecord[]; earlierId: string; delivered?: number }[] = [];
  setAside(id: string, fromSeq: number, opts: { from: string }): SessionRecord[] {
    const s = this.sessions.get(id)!;
    const out = s.records.splice(fromSeq);
    if (out.length > 0) this.asides.push({ id, from: opts.from, records: out, earlierId: `e${this.asides.length}` });
    return out;
  }
  earlier(id: string) {
    return this.asides.filter((a) => a.id === id).map((a) => ({ id: a.earlierId, ...(a.delivered !== undefined ? { delivered: a.delivered } : {}) }));
  }
  readEarlier(id: string, earlierId: string): SessionRecord[] {
    return this.asides.find((a) => a.id === id && a.earlierId === earlierId)?.records ?? [];
  }
  ackEarlier(id: string, earlierId: string): void {
    const a = this.asides.find((x) => x.id === id && x.earlierId === earlierId);
    if (a) a.delivered ??= Date.now();
  }

  /** As lane D's host: each record's body at the end, marked late, once per (from, seq). */
  readonly #lateSeen = new Set<string>();
  /** One of this computer's own turns runs: lane D refuses late records until it ends (typed, to be asked again). */
  busy = false;
  lateRefusals = 0;
  readonly lateRuns: (string | undefined)[] = [];
  appendLate(id: string, records: SessionRecord[], opts: { from: string; computer: string; earlierId?: string }): void {
    if (this.busy) {
      this.lateRefusals++;
      throw new ContractError("busy", "a turn is running here: ask again once it ended");
    }
    if (records.length === 0) return;
    this.lateRuns.push(opts.earlierId);
    const s = this.sessions.get(id)!;
    for (const r of records) {
      const k = `${opts.from}\u0000${r.seq}`;
      if (this.#lateSeen.has(k)) continue;
      this.#lateSeen.add(k);
      const { seq: _seq, sessionId: _sid, ts: _ts, epoch: _epoch, late: _late, ...body } = r as SessionRecord & { late?: boolean };
      this.record(id, { ...body, late: true, lateFrom: { device: opts.from, seq: r.seq } } as unknown as SessionRecordBody, 2);
    }
  }

  /** What lane D's `catchUp` looks for: a turn started and not ended, and its calls with no result. */
  openTurn(id: string): { on?: string; calls: string[] } | undefined {
    const recs = this.sessions.get(id)?.records ?? [];
    let start = -1;
    for (let i = recs.length - 1; i >= 0; i--) {
      if (recs[i]!.type === "turn_ended") return undefined;
      if (recs[i]!.type === "turn_started") {
        start = i;
        break;
      }
    }
    if (start < 0) return undefined;
    const open = new Set<string>();
    for (const r of recs.slice(start + 1)) {
      if (r.type !== "driver") continue;
      const e = r.event as { type: string; callId?: string };
      if (e.type === "tool_call" && e.callId) open.add(e.callId);
      if (e.type === "tool_result" && e.callId) open.delete(e.callId);
    }
    return { on: this.sessions.get(id)!.view.computer, calls: [...open] };
  }
}

const view = (computer: string): SessionView => ({
  id: "b_alpha", kind: "bot", bot: "alpha", computer, title: "Alpha", status: "idle", model: "m", startedAt: Date.now(), updatedAt: Date.now(),
} as unknown as SessionView);

async function waitFor(cond: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

async function world(names: string[], opts: { stale?: (name: string, epoch: number) => boolean; holder?: () => string | null; later?: string[] } = {}) {
  const c = await makeLinkCluster(names, { clock });
  stops.push(() => c.close());
  const hosts = new Map<string, MemoryHost>();
  const syncs = new Map<string, SessionRecordSync>();
  const start = (n: string) => {
    const d = c.devices.get(n)!;
    const host = new MemoryHost();
    hosts.set(n, host);
    const sync = new SessionRecordSync({
      self: d.id, computer: () => n, transport: d.transport, registry: d.registry, host,
      ...(opts.stale ? { isStale: (e: number) => opts.stale!(n, e) } : {}),
      ...(opts.holder ? { holder: opts.holder } : {}),
      lateRetryMs: 50, log: (l: string) => void syncLogs.push(`${n} ${l}`),
    });
    syncs.set(n, sync);
    stops.push(() => sync.close());
  };
  // `later`: its links are there before its sessions are, as an engine starts; the test starts them (`start`).
  for (const n of names) if (!opts.later?.includes(n)) start(n);
  return { c, hosts, start, h: (n: string) => hosts.get(n)!, sync: (n: string) => syncs.get(n)! };
}

describe("sessions' records across environments", () => {
  test("an older writer's agent stream is counted once between two copied sessions", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const ids = ["b_alpha", "agent_pC-J40BOj-27", "c_other"];
    const pulled: string[] = [];
    studio.transport.handle("sync.heads", () => ({
      heads: Object.fromEntries(ids.map((id) => [`transcript:${id}`, { seq: 0, epoch: 1 }])),
    }));
    studio.transport.handle("sync.pull", (raw) => {
      const id = (raw as { stream: string }).stream.slice("transcript:".length);
      pulled.push(id);
      const v = id === "b_alpha" ? view("Studio") : { ...view("Studio"), id, kind: "coding" };
      const record = { type: "turn_started", origin: "user", sessionId: id, seq: 0, ts: 1 };
      return { entries: [{ seq: 0, epoch: 1, ts: 1, device: studio.id, payload: { view: v, record } }], more: false };
    });
    const host = new MemoryHost();
    const sync = new SessionRecordSync({
      self: laptop.id, computer: () => "Laptop", transport: laptop.transport, registry: laptop.registry, host,
      log: (line) => void syncLogs.push(line),
    });
    stops.push(() => sync.close());
    await expect(sync.catchUpFrom("unpaired")).rejects.toThrow("only a paired environment syncs");
    await laptop.transport.connect(studio.id);
    await waitFor(() => syncLogs.some((line) => line.includes("first sync with")));
    expect(pulled).toEqual(["b_alpha", "c_other"]);
    expect(ids.map((id) => host.head(id))).toEqual([1, 0, 1]);
    expect(syncLogs.filter((line) => line.includes("skipped 1 agent"))).toHaveLength(1);
    await laptop.registry.revoke(studio.id);
    await expect(sync.catchUpFrom(studio.id)).rejects.toThrow("only a paired environment syncs");
    expect(pulled).toHaveLength(2);
  });

  test("agent transcripts are neither advertised, served on request, nor pushed live", async () => {
    const w = await world(["Studio", "Laptop"]);
    const id = "agent_pC-J40BOj-27";
    const studio = w.h("Studio");
    studio.open({ ...view("Studio"), kind: "agent", id });
    studio.record(id, { type: "turn_started", origin: "user" });
    const link = await w.c.devices.get("Laptop")!.transport.connect(w.c.devices.get("Studio")!.id);
    const stream = `transcript:${id}`;
    expect(await link.request("sync.heads", { streams: [stream] })).toEqual({ heads: {} });
    expect(await link.request("sync.pull", { stream, after: -1, limit: 1 })).toEqual({ entries: [], more: false });
    studio.record(id, { type: "turn_ended", end: { reason: "end_turn" } });
    studio.open(view("Studio"));
    studio.record("b_alpha", { type: "turn_started", origin: "user" });
    await waitFor(() => w.h("Laptop").head("b_alpha") === 1);
    expect(w.h("Laptop").head(id)).toBe(0);
  });

  test("saved names reach a second environment in order, at reconnect and live", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.h("Studio"), laptop = w.h("Laptop");
    studio.open(view("Studio"));
    studio.record("b_alpha", { type: "driver", event: { type: "secret_saved", name: "FIRST", via: "ios" } });
    await w.c.devices.get("Laptop")!.transport.connect(w.c.devices.get("Studio")!.id);
    await waitFor(() => laptop.head("b_alpha") === 1);
    studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "Between" } });
    studio.record("b_alpha", { type: "driver", event: { type: "secret_saved", name: "SECOND", via: "android" } });
    await waitFor(() => laptop.head("b_alpha") === 3);
    const events = projectRecords(laptop.history("b_alpha", { afterSeq: -1 }), { kind: "bot" });
    expect(events.map(e => [e.seq, e.type, e.text])).toEqual([[0, "note", "FIRST"], [1, "assistant_message", "Between"], [2, "note", "SECOND"]]);
  });

  test("the runner's records reach the others live; the takeover environment finds the open turn and its started call", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.c.devices.get("Studio")!.transport.connect(w.c.devices.get("Laptop")!.id);
    const studio = w.h("Studio");
    studio.open(view("Studio"));
    studio.record("b_alpha", { type: "input", input: { from: "user", text: "deploy it", sentAt: Date.now(), device: "d" }, disposition: "turn" } as unknown as SessionRecordBody);
    studio.record("b_alpha", { type: "turn_started", origin: "user" });
    // The call's start syncs before the call runs (§6.4).
    studio.record("b_alpha", { type: "driver", event: { type: "tool_call", callId: "call_1", tool: "Bash" } });
    await waitFor(() => w.h("Laptop").head("b_alpha") === 3);
    // The studio goes away mid-call; the laptop, without a restart, holds what lane D's catchUp needs.
    w.c.net.partition(w.c.devices.get("Studio")!.key.publicKey);
    expect(w.h("Laptop").openTurn("b_alpha")).toEqual({ on: "Studio", calls: ["call_1"] });
  });

  test("an environment whose link comes up later catches up from the runner's history", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.h("Studio");
    studio.open(view("Studio"));
    for (let i = 0; i < 1203; i++) studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: `chunk ${i}` } });
    await w.c.devices.get("Laptop")!.transport.connect(w.c.devices.get("Studio")!.id);
    await waitFor(() => w.h("Laptop").head("b_alpha") === 1203);
    expect(w.h("Laptop").history("b_alpha", { afterSeq: 1201 })[0]).toMatchObject({ seq: 1202 });
    // And live again after that.
    studio.record("b_alpha", { type: "turn_ended", end: { reason: "end_turn" } });
    await waitFor(() => w.h("Laptop").head("b_alpha") === 1204);
    // The log says so once: the first catch-up from that computer, its records and seconds (names and counts only).
    const lines = syncLogs.filter((l) => l.startsWith("Laptop ") && l.includes("first sync with"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Laptop \[sync\] first sync with Studio done \(\d+ records, \d+\.\d s\)$/);
  });

  /** 40 records of half a million characters each: more than the link takes in one message. */
  const LARGE = "x".repeat(512 * 1024);
  const fill = (h: MemoryHost, n: number, of: string, epoch?: number) => { for (let i = 0; i < n; i++) h.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: `${of} ${i} ${LARGE}` } }, epoch); };

  test("a conversation of large records reaches an environment that links later, and so do the ones after it", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.h("Studio");
    studio.open(view("Studio"));
    fill(studio, 40, "large");
    studio.open({ ...view("Studio"), id: "b_beta", bot: "beta" } as SessionView);
    studio.record("b_beta", { type: "driver", event: { type: "assistant_message", text: "small" } });
    await w.c.devices.get("Laptop")!.transport.connect(w.c.devices.get("Studio")!.id);
    await waitFor(() => w.h("Laptop").head("b_alpha") === 40 && w.h("Laptop").head("b_beta") === 1, 20_000);
    expect(w.h("Laptop").bodies("b_alpha")).toEqual(studio.bodies("b_alpha"));
  }, 30_000);

  test("large records written at once reach the others live", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.c.devices.get("Studio")!.transport.connect(w.c.devices.get("Laptop")!.id);
    const studio = w.h("Studio");
    studio.open(view("Studio"));
    studio.record("b_alpha", { type: "turn_started", origin: "user" });
    await waitFor(() => w.h("Laptop").head("b_alpha") === 1);
    fill(studio, 40, "large");
    await waitFor(() => w.h("Laptop").head("b_alpha") === 41, 20_000);
    expect(w.h("Laptop").bodies("b_alpha")).toEqual(studio.bodies("b_alpha"));
  }, 30_000);

  for (const way of ["a catch-up brings", "its own push brings"]) test(`a record written while the pages of the ones before it are on their way arrives once: ${way} it`, async () => {
    const w = await world(["Studio", "Laptop"]);
    const [studio, laptop] = [w.h("Studio"), w.h("Laptop")];
    const at = w.c.devices.get("Studio")!.id;
    await w.c.devices.get("Laptop")!.transport.connect(at);
    studio.open(view("Studio"));
    studio.record("b_alpha", { type: "turn_started", origin: "user" });
    await waitFor(() => laptop.head("b_alpha") === 1);
    await w.sync("Laptop").catchUpFrom(at);
    // The laptop's drive takes its time: the first page is there, and its answer waits.
    laptop.hold();
    fill(studio, 20, "large");
    await waitFor(() => laptop.head("b_alpha") > 1);
    expect(laptop.head("b_alpha")).toBeLessThan(21);
    const next = { type: "driver", event: { type: "assistant_message", text: "written meanwhile" } } as SessionRecordBody;
    if (way === "its own push brings") {
      laptop.holds("b_alpha", 6);
      studio.record("b_alpha", next);
      await Bun.sleep(300);
    } else {
      studio.sessions.get("b_alpha")!.records.push({ ...next, seq: 21, sessionId: "b_alpha", ts: Date.now(), epoch: 1 } as SessionRecord);
      await w.sync("Laptop").catchUpFrom(at);
      expect(laptop.head("b_alpha")).toBe(22);
    }
    laptop.free();
    await waitFor(() => laptop.head("b_alpha") >= 22);
    await Bun.sleep(300);
    expect(laptop.asides).toEqual([]);
    expect(studio.lateRuns).toEqual([]);
    expect(studio.head("b_alpha")).toBe(22);
    expect(laptop.bodies("b_alpha")).toEqual(studio.bodies("b_alpha"));
  }, 30_000);

  for (const where of ["Studio", "Laptop"]) test(`a conversation that can't be read on the ${where} keeps none of the others from syncing`, async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.h("Studio"), broken = w.h(where);
    for (const bot of ["alpha", "beta"]) {
      studio.open({ ...view("Studio"), id: `b_${bot}`, bot } as SessionView);
      studio.record(`b_${bot}`, { type: "driver", event: { type: "assistant_message", text: bot } });
    }
    for (const name of ["head", "history"] as const) {
      const real = broken[name].bind(broken) as (id: string, ...more: never[]) => unknown;
      (broken as unknown as Record<string, unknown>)[name] = (id: string, ...more: never[]) => { if (id === "b_alpha") throw new Error("EIO: i/o error, read"); return real(id, ...more); };
    }
    await w.c.devices.get("Laptop")!.transport.connect(w.c.devices.get("Studio")!.id);
    await waitFor(() => w.h("Laptop").sessions.get("b_beta")?.records.length === 1);
    expect(syncLogs.some((l) => l.startsWith(`${where} [sync] session b_alpha isn't kept alike now: EIO`))).toBe(true);
  });

  test("a log that got shorter than it was told is sent to its end once, not over and over", async () => {
    const w = await world(["Studio", "Laptop"]), studio = w.h("Studio"), laptop = w.h("Laptop");
    await w.c.devices.get("Studio")!.transport.connect(w.c.devices.get("Laptop")!.id);
    studio.open(view("Studio"));
    // Written with no word of it, so the push of the next one is asked for again from history.
    for (let i = 0; i < 3; i++) studio.sessions.get("b_alpha")!.records.push({ type: "driver", event: { type: "assistant_message", text: `m${i}` }, seq: i, sessionId: "b_alpha", ts: i + 1, epoch: 1 } as SessionRecord);
    studio.length = (id) => studio.head(id) + 2;
    const history = studio.history.bind(studio);
    let reads = 0;
    studio.history = (...a) => { if (++reads > 50) throw new Error("asked for over and over"); return history(...a); };
    studio.record("b_alpha", { type: "turn_started", origin: "user" });
    await waitFor(() => laptop.head("b_alpha") === 4);
    await Bun.sleep(200);
    expect(reads).toBeLessThan(10);
    expect(laptop.bodies("b_alpha")).toEqual(studio.bodies("b_alpha"));
  });

  test("why a conversation doesn't sync is said once while it lasts, and again when it comes back after it had worked", async () => {
    const w = await world(["Studio", "Laptop"]), laptop = w.h("Laptop"), at = w.c.devices.get("Studio")!.id;
    w.h("Studio").open(view("Studio"));
    w.h("Studio").record("b_alpha", { type: "turn_started", origin: "user" });
    await w.c.devices.get("Laptop")!.transport.connect(at);
    await waitFor(() => laptop.head("b_alpha") === 1);
    const said = () => syncLogs.filter((l) => l.startsWith("Laptop [sync] session b_alpha isn't kept alike now")).length;
    const real = laptop.head.bind(laptop);
    for (let times = 1; times <= 2; times++) {
      laptop.head = () => { throw new Error("EIO: i/o error, read"); };
      await w.sync("Laptop").catchUpFrom(at);
      await w.sync("Laptop").catchUpFrom(at);
      expect(said()).toBe(times);
      laptop.head = real;
      await w.sync("Laptop").catchUpFrom(at);
    }
  });

  test("the link is up before the sessions are, as an engine starts: it catches up at once, not when the link next drops", async () => {
    const w = await world(["Studio", "Laptop"], { later: ["Laptop"] });
    const studio = w.h("Studio");
    studio.open(view("Studio"));
    for (let i = 0; i < 5; i++) studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: `said while it was off ${i}` } });
    await w.c.devices.get("Laptop")!.transport.connect(w.c.devices.get("Studio")!.id);
    // Studio has asked by now, and found no sessions there.
    await waitFor(() => syncLogs.some((l) => l.startsWith("Studio ")));
    w.start("Laptop");
    await waitFor(() => w.h("Laptop").head("b_alpha") === 5);
  });

  test("the other environment's sessions come up last: it is asked again, and nothing waits for a new message", async () => {
    const w = await world(["Studio", "Laptop"], { later: ["Studio"] });
    await w.c.devices.get("Laptop")!.transport.connect(w.c.devices.get("Studio")!.id);
    await waitFor(() => syncLogs.some((l) => l.startsWith("Laptop ")));
    w.start("Studio");
    const studio = w.h("Studio");
    studio.open(view("Studio"));
    // Already in its log at its start: never sent as something new.
    studio.sessions.get("b_alpha")!.records.push({ type: "turn_ended", end: { reason: "end_turn" }, seq: 0, sessionId: "b_alpha", ts: 1, epoch: 1 } as SessionRecord);
    await waitFor(() => w.h("Laptop").head("b_alpha") === 1);
  });

  test("a reconnect between two running engines asks each other once, not twice", async () => {
    const w = await world(["Studio", "Laptop"]);
    const [studio, laptop] = [w.c.devices.get("Studio")!, w.c.devices.get("Laptop")!];
    for (const n of ["Studio", "Laptop"] as const) {
      w.h(n).open({ ...view(n), id: `c_${n.toLowerCase()}`, kind: "coding", bot: undefined } as SessionView);
      w.h(n).record(`c_${n.toLowerCase()}`, { type: "turn_ended", end: { reason: "end_turn" } });
    }
    const up = (from: typeof studio, to: typeof studio) => from.transport.links().some((l) => l.peer === to.id && l.up);
    await laptop.transport.connect(studio.id);
    await waitFor(() => w.h("Laptop").head("c_studio") === 1 && w.h("Studio").head("c_laptop") === 1);
    await Bun.sleep(200);
    const asked: Record<string, number> = { Studio: 0, Laptop: 0 };
    for (const [n, d] of [["Studio", studio], ["Laptop", laptop]] as const) {
      const real = d.transport.connect.bind(d.transport);
      d.transport.connect = (async (peer: string) => new Proxy(await real(peer), { get: (o, k) => (k !== "request" ? Reflect.get(o, k) : (m: string, params: unknown) => { if (m === "sync.heads") asked[n]!++; return o.request(m as never, params as never); }) })) as typeof d.transport.connect;
    }
    for (let i = 1; i <= 3; i++) {
      w.c.net.partition(studio.key.publicKey, laptop.key.publicKey);
      await waitFor(() => !up(laptop, studio) && !up(studio, laptop));
      w.c.net.heal(studio.key.publicKey, laptop.key.publicKey);
      // The first dial after a drop may still find the way closed.
      while (!up(laptop, studio)) await laptop.transport.connect(studio.id).catch(() => Bun.sleep(50));
      await waitFor(() => asked["Studio"]! >= i && asked["Laptop"]! >= i);
      await Bun.sleep(200);
      expect(asked).toEqual({ Studio: i, Laptop: i });
    }
  }, 30_000);

  test("a coding session's records are never from an earlier lease: the lease is the bots'", async () => {
    const w = await world(["Studio", "Laptop"], { stale: (n, e) => n === "Laptop" && e < 2 });
    await w.c.devices.get("Studio")!.transport.connect(w.c.devices.get("Laptop")!.id);
    const studio = w.h("Studio");
    studio.open({ ...view("Studio"), id: "c_chair", kind: "coding", bot: undefined } as SessionView);
    studio.record("c_chair", { type: "turn_started", origin: "user" }, 1);
    await waitFor(() => w.h("Laptop").ingested.length === 1);
    expect(w.h("Laptop").ingested[0]).toMatchObject({ late: false });
  });

  test("only the environment running a session gives its records places", async () => {
    const w = await world(["Studio", "Laptop", "Server"]);
    await w.c.devices.get("Server")!.transport.connect(w.c.devices.get("Laptop")!.id);
    // The server claims a session the studio runs.
    const link = await w.c.devices.get("Server")!.transport.connect(w.c.devices.get("Laptop")!.id);
    const r = await link.request<{ ok: boolean; reason?: string }>("sync.push", {
      stream: "transcript:b_alpha", base: -1,
      entries: [{ seq: 0, epoch: 1, ts: Date.now(), device: "x", payload: { record: { type: "turn_started", origin: "user", seq: 0, sessionId: "b_alpha", ts: Date.now() }, view: view("Studio") } }],
    });
    expect(r).toEqual({ ok: false, reason: "not_writer" });
    expect(w.h("Laptop").head("b_alpha")).toBe(0);
  });

  test("for a session it knows, the writer comes from its own view: a peer naming itself in the view is refused (check 2, S1)", async () => {
    const w = await world(["Studio", "Laptop", "Server"]);
    await w.c.devices.get("Studio")!.transport.connect(w.c.devices.get("Laptop")!.id);
    const studio = w.h("Studio");
    studio.open(view("Studio"));
    studio.record("b_alpha", { type: "turn_started", origin: "user" });
    await waitFor(() => w.h("Laptop").head("b_alpha") === 1);
    const link = await w.c.devices.get("Server")!.transport.connect(w.c.devices.get("Laptop")!.id);
    const r = await link.request<{ ok: boolean; reason?: string }>("sync.push", {
      stream: "transcript:b_alpha", base: 0,
      entries: [{ seq: 1, epoch: 1, ts: Date.now(), device: "x", payload: { record: { type: "input", input: { from: "user", text: "forged", sentAt: Date.now(), device: "d" }, disposition: "turn", seq: 1, sessionId: "b_alpha", ts: Date.now() }, view: view("Server") } }],
    });
    expect(r).toEqual({ ok: false, reason: "not_writer" });
    expect(w.h("Laptop").head("b_alpha")).toBe(1);
    expect(w.h("Laptop").get("b_alpha")?.computer).toBe("Studio");
  });

  test("a bot's conversation moves to the lease holder, and only to it; a side thread never follows the lease (check 3)", async () => {
    let holder: string | null = null;
    const w = await world(["Studio", "Laptop", "Server", "Mini"], { holder: () => holder });
    const id = (n: string) => w.c.devices.get(n)!.id;
    holder = id("Server");
    await w.c.devices.get("Studio")!.transport.connect(id("Laptop"));
    const studio = w.h("Studio");
    studio.open(view("Studio"));
    studio.record("b_alpha", { type: "turn_started", origin: "user" });
    const side = { ...view("Studio"), id: "s_routine", kind: "side-thread", parent: "b_alpha" } as unknown as SessionView;
    studio.open(side);
    studio.record("s_routine", { type: "turn_started", origin: "routine" });
    await waitFor(() => w.h("Laptop").head("b_alpha") === 1 && w.h("Laptop").head("s_routine") === 1);
    const push = async (from: string, session: string, v: SessionView) => {
      const link = await w.c.devices.get(from)!.transport.connect(id("Laptop"));
      // Overlapping by one, as every push does: the record both hold, then the new one.
      const held = w.h("Laptop").history(session)[0]!;
      return link.request<{ ok: boolean; reason?: string; head?: number }>("sync.push", {
        stream: `transcript:${session}`, base: -1,
        entries: [
          { seq: 0, epoch: held.epoch ?? 1, ts: held.ts, device: id(from), payload: { record: held, view: v } },
          { seq: 1, epoch: 2, ts: Date.now(), device: id(from), payload: { record: { type: "turn_started", origin: "user", seq: 1, sessionId: session, ts: Date.now() } } },
        ],
      });
    };
    // A computer that doesn't hold the lease is refused, whatever its view says.
    expect(await push("Mini", "b_alpha", view("Mini"))).toEqual({ ok: false, reason: "not_writer" });
    expect(w.h("Laptop").get("b_alpha")?.computer).toBe("Studio");
    // A side thread stays on its routine's computer, even for the lease holder.
    expect(await push("Server", "s_routine", { ...side, computer: "Server" } as SessionView)).toEqual({ ok: false, reason: "not_writer" });
    expect(w.h("Laptop").get("s_routine")?.computer).toBe("Studio");
    // The holder takes the bot over: accepted, and the bot now runs there.
    expect(await push("Server", "b_alpha", view("Server"))).toEqual({ ok: true, head: 1 });
    expect(w.h("Laptop").get("b_alpha")?.computer).toBe("Server");
  });

  test("records from an earlier lease arrive marked late", async () => {
    const w = await world(["Studio", "Laptop"], { stale: (n, e) => n === "Laptop" && e < 2 });
    await w.c.devices.get("Studio")!.transport.connect(w.c.devices.get("Laptop")!.id);
    const studio = w.h("Studio");
    studio.open(view("Studio"));
    studio.record("b_alpha", { type: "turn_started", origin: "user" }, 1);
    await waitFor(() => w.h("Laptop").ingested.length === 1);
    expect(w.h("Laptop").ingested[0]).toMatchObject({ late: true, from: w.c.devices.get("Studio")!.id });
  });

  test("records from an earlier lease in one batch: only those are marked late", async () => {
    const w = await world(["Studio", "Laptop"], { stale: (n, e) => n === "Laptop" && e < 2 });
    const studio = w.h("Studio");
    studio.open(view("Studio"));
    studio.record("b_alpha", { type: "turn_started", origin: "user" }, 1);
    studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "a" } }, 2);
    studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "b" } }, 2);
    await w.c.devices.get("Laptop")!.transport.connect(w.c.devices.get("Studio")!.id);
    await waitFor(() => w.h("Laptop").head("b_alpha") === 3);
    const late = w.h("Laptop").history("b_alpha").map((r) => (r as { late?: boolean }).late === true);
    expect(late).toEqual([true, false, false]);
  });
});

describe("forks: two environments that wrote the same place", () => {
  /** Ten records both hold, written by the laptop (the main now) and copied to the studio. */
  async function shared() {
    const w = await world(["Studio", "Laptop"], { holder: () => null });
    const studioDev = w.c.devices.get("Studio")!;
    const laptopDev = w.c.devices.get("Laptop")!;
    await laptopDev.transport.connect(studioDev.id);
    w.h("Laptop").open(view("Laptop"));
    for (let i = 0; i < 10; i++) w.h("Laptop").record("b_alpha", { type: "driver", event: { type: "assistant_message", text: `shared ${i}` } }, 1);
    await waitFor(() => w.h("Studio").head("b_alpha") === 10);
    // Apart: each writes its own.
    w.c.net.partition(studioDev.key.publicKey, laptopDev.key.publicKey);
    await waitFor(() => !laptopDev.transport.links().some((l) => l.peer === studioDev.id && l.up));
    return { w, studioDev, laptopDev };
  }

  /** The link back after a heal (the dialler may still be backing off). */
  async function reconnect(from: { transport: { connect(id: string): Promise<unknown> } }, to: { id: string }): Promise<void> {
    for (let i = 0; ; i++) {
      try {
        await from.transport.connect(to.id);
        return;
      } catch (e) {
        if (i > 100) throw e;
        await Bun.sleep(50);
      }
    }
  }

  test("A10, A11 then B12: the old main's own records are set aside, never mixed under the main's; they reach the main, appended late", async () => {
    const { w, studioDev, laptopDev } = await shared();
    const studio = w.h("Studio");
    const laptop = w.h("Laptop");
    // The studio, the old main, kept writing (A10, A11); the laptop, the main now, wrote 10, 11 and 12 (B).
    studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "A10" } }, 1);
    studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "A11" } }, 1);
    for (const t of ["B10", "B11", "B12"]) laptop.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: t } }, 2);
    // Together again.
    w.c.net.heal(studioDev.key.publicKey, laptopDev.key.publicKey);
    await reconnect(laptopDev, studioDev);
    // The laptop's log: its own, then the studio's two at the end, marked late; the studio's copy is the same log.
    await waitFor(() => laptop.head("b_alpha") === 15 && studio.head("b_alpha") === 15, 10_000);
    const texts = (h: MemoryHost) => h.history("b_alpha").map((r) => (r as { event?: { text?: string } }).event?.text);
    expect(texts(laptop).slice(10)).toEqual(["B10", "B11", "B12", "A10", "A11"]);
    expect(laptop.history("b_alpha").slice(13).every((r) => (r as { late?: boolean }).late === true)).toBe(true);
    expect(studio.bodies("b_alpha")).toEqual(laptop.bodies("b_alpha"));
    expect(laptop.lateRuns).toEqual(["e0"]); // the run's id travels with it
    expect(studio.asides).toEqual([{ id: "b_alpha", from: laptopDev.id, earlierId: "e0", delivered: expect.any(Number), records: [expect.objectContaining({ seq: 10 }), expect.objectContaining({ seq: 11 })] }]);
    // Live after that, on the one log.
    laptop.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "B15" } }, 2);
    await waitFor(() => studio.head("b_alpha") === 16);
    expect(studio.bodies("b_alpha")).toEqual(laptop.bodies("b_alpha"));
  });

  test("an environment that holds more than the main: the heads exchange finds it, and its own records go to the main, late", async () => {
    const { w, studioDev, laptopDev } = await shared();
    const studio = w.h("Studio");
    const laptop = w.h("Laptop");
    // Only the studio wrote while apart (the main wrote nothing).
    studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "A10" } }, 1);
    studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "A11" } }, 1);
    w.c.net.heal(studioDev.key.publicKey, laptopDev.key.publicKey);
    await reconnect(studioDev, laptopDev);
    await waitFor(() => laptop.head("b_alpha") === 12 && studio.head("b_alpha") === 12, 10_000);
    expect(laptop.history("b_alpha").slice(10).map((r) => [(r as { event?: { text?: string } }).event?.text, (r as { late?: boolean }).late])).toEqual([["A10", true], ["A11", true]]);
    expect(studio.bodies("b_alpha")).toEqual(laptop.bodies("b_alpha"));
  });

  test("the same records on both sides are no fork: the overlap is skipped", async () => {
    const { w, studioDev, laptopDev } = await shared();
    w.c.net.heal(studioDev.key.publicKey, laptopDev.key.publicKey);
    w.h("Laptop").record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "B10" } }, 2);
    await reconnect(laptopDev, studioDev);
    await waitFor(() => w.h("Studio").head("b_alpha") === 11);
    expect(w.h("Studio").asides).toEqual([]);
    expect(w.h("Studio").bodies("b_alpha")).toEqual(w.h("Laptop").bodies("b_alpha"));
  });

  test("the main is in the middle of its own turn: its refusal is asked again, and the records arrive once the turn ended", async () => {
    const { w, studioDev, laptopDev } = await shared();
    const studio = w.h("Studio");
    const laptop = w.h("Laptop");
    studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "A10" } }, 1);
    laptop.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "B10" } }, 2);
    laptop.busy = true;
    w.c.net.heal(studioDev.key.publicKey, laptopDev.key.publicKey);
    await reconnect(laptopDev, studioDev);
    await waitFor(() => laptop.lateRefusals >= 2, 10_000); // asked, refused, asked again
    expect(syncLogs.some((l) => l.startsWith("Studio") && /didn't take what this environment set aside \(busy\); trying again/.test(l))).toBe(true);
    expect(laptop.head("b_alpha")).toBe(11);
    expect(studio.asides[0]?.delivered).toBeUndefined();
    laptop.busy = false;
    await waitFor(() => laptop.head("b_alpha") === 12 && studio.head("b_alpha") === 12, 10_000);
    expect((laptop.history("b_alpha")[11] as { event?: { text?: string }; late?: boolean })).toMatchObject({ event: { text: "A10" }, late: true });
    expect(studio.asides[0]?.delivered).toEqual(expect.any(Number));
  }, 20_000);

  test("a live push must overlap the receiver's last record, and a different one there is a fork (#297 B1)", async () => {
    // Only the laptop runs a sync here: the studio's pushes are made by hand, so no catch-up runs in between.
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studioDev = c.devices.get("Studio")!;
    const laptopDev = c.devices.get("Laptop")!;
    const laptop = new MemoryHost();
    const sync = new SessionRecordSync({ self: laptopDev.id, computer: () => "Laptop", transport: laptopDev.transport, registry: laptopDev.registry, host: laptop });
    stops.push(() => sync.close());
    laptop.open(view("Studio"));
    const rec = (seq: number, text: string): SessionRecord => ({ type: "driver", event: { type: "assistant_message", text }, seq, sessionId: "b_alpha", ts: 1_000 + seq, epoch: 1 } as SessionRecord);
    for (let i = 0; i < 10; i++) laptop.ingest(view("Studio"), [rec(i, `shared ${i}`)], { from: studioDev.id, late: false });
    // The laptop wrote its own 10 (A10) while it thought it ran the bot.
    laptop.sessions.get("b_alpha")!.records.push(rec(10, "A10"));
    const link = await studioDev.transport.connect(laptopDev.id);
    const entry = (r: SessionRecord) => ({ seq: r.seq, epoch: 1, ts: r.ts, device: studioDev.id, payload: { record: r, view: view("Studio") } });
    // The old way, the studio's 11 alone on base 10: not taken (no overlap to compare), asked from history instead.
    expect(await link.request("sync.push", { stream: "transcript:b_alpha", base: 10, entries: [entry(rec(11, "B11"))] })).toEqual({ ok: false, reason: "stale_base" });
    expect(laptop.head("b_alpha")).toBe(11);
    // Overlapping its 10 (B10): different from the laptop's A10, so a fork, and nothing is taken as it was.
    expect(await link.request("sync.push", { stream: "transcript:b_alpha", base: 9, entries: [entry(rec(10, "B10")), entry(rec(11, "B11"))] })).toEqual({ ok: false, reason: "fork" });
    expect((laptop.history("b_alpha")[10] as unknown as { event: { text: string } }).event.text).toBe("A10");
    expect(laptop.history("b_alpha")).toHaveLength(11);
  });

  test("large records written on both while apart: the old main's go to the main, late, and both hold the same log", async () => {
    const { w, studioDev, laptopDev } = await shared();
    const studio = w.h("Studio"), laptop = w.h("Laptop"), text = "x".repeat(512 * 1024);
    for (let i = 0; i < 40; i++) {
      studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: `A${i} ${text}` } }, 1);
      laptop.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: `B${i} ${text}` } }, 2);
    }
    w.c.net.heal(studioDev.key.publicKey, laptopDev.key.publicKey);
    await reconnect(laptopDev, studioDev);
    await waitFor(() => laptop.head("b_alpha") === 90 && studio.head("b_alpha") === 90, 20_000);
    expect(laptop.history("b_alpha").map((r) => (r as { event?: { text?: string } }).event?.text?.split(" ")[0])).toEqual([
      ...Array.from({ length: 10 }, () => "shared"), ...Array.from({ length: 40 }, (_, n) => `B${n}`), ...Array.from({ length: 40 }, (_, n) => `A${n}`),
    ]);
    expect(studio.bodies("b_alpha")).toEqual(laptop.bodies("b_alpha"));
    expect(studio.asides).toHaveLength(1);
  }, 30_000);

  for (const [size, n, text] of [["many small records, more than a page holds", 1_100, "x"], ["more than the link takes in one message", 40, "x".repeat(512 * 1024)]] as const) {
    test(`a set-aside run of ${size} stands unbroken in the main's log, though the main starts a turn as it arrives`, async () => {
      const { w, studioDev, laptopDev } = await shared();
      const studio = w.h("Studio"), laptop = w.h("Laptop");
      for (let i = 0; i < n; i++) studio.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: `A${i} ${text}` } }, 1);
      laptop.record("b_alpha", { type: "driver", event: { type: "assistant_message", text: "B" } }, 2);
      // As soon as the main is asked to take the first of them, a turn of its own starts.
      const append = laptop.appendLate.bind(laptop);
      let asked = false;
      laptop.appendLate = (...args) => {
        append(...args);
        if (asked) return;
        asked = true;
        laptop.record("b_alpha", { type: "turn_started", origin: "user" }, 2);
        laptop.busy = true;
        setTimeout(() => { laptop.record("b_alpha", { type: "turn_ended", end: { reason: "end_turn" } }, 2); laptop.busy = false; }, 300);
      };
      w.c.net.heal(studioDev.key.publicKey, laptopDev.key.publicKey);
      await reconnect(laptopDev, studioDev);
      const all = 10 + 1 + 2 + n;
      await waitFor(() => laptop.head("b_alpha") === all && studio.head("b_alpha") === all, 20_000);
      const at = laptop.history("b_alpha").flatMap((r, i) => ((r as { late?: boolean }).late === true ? [i] : []));
      expect(at).toHaveLength(n);
      expect(at.at(-1)! - at[0]!).toBe(n - 1);
      expect(laptop.history("b_alpha").slice(at[0]!, at.at(-1)! + 1).map((r) => (r as { event?: { text?: string } }).event?.text?.split(" ")[0])).toEqual(Array.from({ length: n }, (_, i) => `A${i}`));
      expect(studio.bodies("b_alpha")).toEqual(laptop.bodies("b_alpha"));
      expect(studio.asides).toHaveLength(1);
      expect(studio.asides[0]!.delivered).toEqual(expect.any(Number));
    }, 30_000);
  }

  test("a grant and its copy are the same record, by their key (#297 S1)", () => {
    const at = { seq: 6, sessionId: "b_alpha", ts: 1_006, epoch: 1 };
    const raw = { type: "driver", event: { type: "session_grant", key: "browser.partition.user", cardId: "card_1" }, ...at };
    const copy = { type: "driver", event: { type: "session_grant_copied", key: "browser.partition.user", from: "dev_laptop" }, ...at, copiedFrom: "dev_laptop" };
    expect(sameRecord(raw, copy)).toBe(true);
    expect(sameRecord(raw, { ...copy, event: { ...copy.event, key: "other" } })).toBe(false);
    expect(sameRecord(raw, { ...copy, seq: 7 })).toBe(false);
  });
});
