// A small replicated map of signed records, kept alike on the user's paired computers (lead L12's key sync; spec §8.5).
// The keys stream (`keys.ts`, prefix `keys:`), the plugin list (`plugins:`) and the settings (`settings:`) each run one.
//
// The user of a stream gives a `RecordSource`: the ids of its local items (`list`), an item's current value (`read`),
// a way to write or remove a version that won here (`apply`), a canonical text form of a value (`encode`, `decode`) and
// which ids it syncs at all (`accepts`). The stream never keeps a value itself: values stay in the source.
//
// * **Versions.** Each record has a version vector, one counter per computer that wrote it, a time on the shared clock
//   (`now`), its writer, a deleted flag, and the writer's signature with its link key over the statement
//   `moss-record-v1 / stream / id / vector / time / writer / SHA-256 of the value's text (or "-" for a deletion)`.
//   Every computer keeps, as a record's current version, the HIGHEST of every version it has seen, in one total order
//   (`recordWinner`): the later time, then (at the same time) an edit before a deletion, then the larger writer id. A
//   new version here is always timed after the one it follows (the shared clock, or one past that version's time), so
//   a later change always wins over what it changed, and computers that saw the same versions hold the same one,
//   whatever order they came in. Version vectors say what a computer has seen (heads, pulls) and whether two versions
//   were made apart: when they were, and their values differ, `onConflict(id, kept, dropped)` says so on every computer
//   that sees both. The loser is DROPPED (no conflict copy): a removal and an edit made apart, the later one wins, and
//   the person is told. Deletions stay as signed tombstones, so a removal crosses computers like an edit; a stale edit
//   that comes after one is refused.
// * **Metadata only on disk.** The state file `<home>/sync/<fileName>.json` keeps, per record, the vector, writer,
//   time, deleted flag and signature, and a keyed digest of the value (HMAC-SHA256 under a key derived from the device
//   item `device:record-sync-key` in the contract secret store, never synced) so a local change is noticed without
//   keeping the value. Never a value, never a plain hash of one.
// * **Local changes.** `changed(id)` (the source wrote or removed an item) and `scan()` (every id, also every
//   `scanEveryMs`) read the item, compare its keyed digest with the record's, and make a new version of this
//   computer's only when it differs. So a write the stream itself applied never echoes back as a new version.
// * **Writers come from the receiver's own state.** A version counts only when its writer is this computer or a
//   computer in THIS computer's registry (runs the core: desktop, server or cloud; never a phone or a browser; not
//   revoked; and `entitled` when given) and its signature checks against that writer's key there. An entry refused for
//   its writer, its counters, its time, an id the source doesn't take, or a value the source can't take is skipped
//   and the rest of the push taken. Counters and times are bounded as in `memory.ts`.
// * **Only over the live link.** Values travel only inside the end-to-end encrypted link (`sync.push` and `sync.pull`
//   on the stream `<prefix>all`, mounted with `mountSyncStreams`), never as mail and never through the durable outbox:
//   computers that are never on together wait. Each change goes to every linked computer that passes the check above
//   at send time; each computer passes on what it takes (with the original writer's signature), so a change crosses
//   computers that aren't linked directly. When a link comes up each side asks the other's heads and pulls what it
//   lacks, and also asks the other side (`sync.askpull`, one request per stream, answered at once) to pull from it: the
//   other side may hold that link as up all along (this computer was stopped and started inside its silence limit) and
//   so never pulls by itself, and a version made here while no link was up is pushed to nobody. A request starts one
//   pull on the receiver, which asks nothing back; requests for one computer are folded into the pull running or queued
//   for it. A pull or push or request from anything that isn't such a computer is refused, and its heads list nothing.
// * **A store that can't be written.** When `apply` throws (a locked store), the entry is not taken and nothing of it
//   is kept: the next pull brings it again. `catchUp()` pulls from every linked computer now (call it on unlock).
//   `list` and `read` must THROW while the source can't be read, never answer "nothing", or a scan would take every
//   item for removed. A change told while the stream's own key can't be read is found by the full scan that runs as
//   soon as it can.
// * **The queue.** `list`, `read` and `apply` run inside the stream's one queue: a source must never AWAIT `changed`,
//   `scan`, `catchUp` or `forget` from them (that waits on itself); call them without waiting instead.
// * **Caps, at the receiver:** entries per push, bytes per value, records per stream. A push over any is refused whole.
//
// Exported API: `RecordStream.start(options)`, `changed(id)`, `removedUnoffered(id)`, `scan()`, `catchUp()`, `catchUpFrom(peer)`,
// `meta(id)`, `ids()`, `watch(fn)`, `forget(ids)`, `close()`; the types `RecordSource`, `RecordFrom`, `RecordMeta`,
// `RecordStreamOptions`, `RecordLimits`, `RecordEntry`, `RecordPushResult`, `RecordSkip`; `isSyncComputer`,
// `recordStatement` (what a writer signs) and `recordWinner` (the order above).
import { createHash, createHmac, hkdfSync } from "node:crypto";
import { join } from "node:path";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { DeviceChange, DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import { getOrCreateSecret, type SecretStore } from "../contracts/secret-store";
import { type Bytes, fromBase64, toBase64, utf8 } from "../identity/bytes";
import { queueFileWrite } from "../file-writes";
import { readJson } from "../sessions/atomic-file";
import type { LeftCopy } from "./left-copies";
import { COUNTER_STEP, MAX_AHEAD_MS, MAX_COUNTER, isVv, leq, merge, type Vv, vvText } from "./memory";
import { mountSyncStreams } from "./streams";
import { formerIds } from "../devices/new-key";
import { StoredFields } from "./stored-fields";

const DEVICE_RE = /^[a-z0-9]{16,64}$/;
const PREFIX_RE = /^[a-z][a-z0-9-]{0,31}:$/;
const FILE_RE = /^[a-z][a-z0-9-]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
/** The device item a stream's digest key is derived from (one for every stream; never synced). */
export const RECORD_KEY_ITEM = "device:record-sync-key";
/** What one pull page carries at most in values. */
const PAGE_BYTES = 1024 * 1024;

export interface RecordLimits {
  /** Entries in one `sync.push` or one pull page. */
  pushEntries: number;
  /** Bytes in one value's text. */
  valueBytes: number;
  /** Records (tombstones too) in one stream. */
  records: number;
}

export const RECORD_LIMITS: RecordLimits = { pushEntries: 64, valueBytes: 64 * 1024, records: 4_096 };

/** Who wrote the version being applied, and which computer sent it. */
export interface RecordFrom {
  writer: string;
  via: string;
  /** A first meeting: this computer holds no version of the item, or only versions it wrote itself (no other computer's
   *  in its context) and this one was made without seeing them. Always given by the stream. */
  firstMeeting?: boolean;
}

/** What a stream's user gives it. `list` and `read` THROW while the items can't be read (a locked store). */
export interface RecordSource<V> {
  /** This source can replace a local edit only after the stream has read and
   *  compared it. Other sources handle their own read conflicts in apply. */
  requiresLocalComparison?: boolean;
  /** The ids of the local items this source syncs. */
  list(): string[] | Promise<string[]>;
  /** An item's current value, or undefined when there is none. */
  read(id: string): V | undefined | Promise<V | undefined>;
  /** Writes (or, for undefined, removes) a version that won here. A throw leaves it untaken (pulled again later). */
  apply(id: string, value: V | undefined, from: RecordFrom): void | Promise<void>;
  /** The value's canonical text: `encode(decode(t)) === t` for every text a computer sends. */
  encode(value: V): string;
  /** A received text's value for `id`, or undefined when it isn't one this source takes. */
  decode(text: string, id: string): V | undefined;
  /** Whether this id syncs at all; checked on every read, write and receipt. */
  accepts(id: string): boolean;
  /** Whether this computer's own value of an id it holds may become a new version (none: always). False, while the stream
   *  holds no version of the id: the item only takes what other computers wrote, and a look here makes none of it (a
   *  default the build made, untouched). Once the stream holds one (a removal made here, or a version taken), it syncs
   *  as any item. */
  offers?(id: string): boolean;
  /** When an item that isn't there now may have been lost to damage of what held it (the time of day), rather than removed. A version from before then
   *  is no removal: the record is kept as `forget` keeps one, neither removed elsewhere nor offered from here, until the item is written here again
   *  or a newer version comes. */
  lostAt?(id: string): number | undefined;
}

/** A record's current version, without its value. */
export interface RecordMeta {
  /** The computer that wrote the current version. */
  by: string;
  /** When it was written (shared clock, ms). */
  ts: number;
  deleted: boolean;
}

/** One version on the wire: `value` is the value's text, absent for a deletion. */
export interface RecordEntry {
  id: string;
  vv: Vv;
  ts: number;
  by: string;
  deleted: boolean;
  sig: string;
  value?: string;
}

/** Why one entry was skipped while the rest were taken. */
export type RecordSkip = "not_writer" | "counters" | "ahead" | "not_accepted" | "bad_value" | "locked" | "failed";

export type RecordPushResult =
  | { ok: true; took: number; conflicts: number; skipped?: { id: string; reason: RecordSkip }[] }
  | { ok: false; reason: "too_many" | "too_large" | "over_quota" | "refused" | "not_ready"; detail?: string };

export interface RecordStreamOptions<V> {
  /** The MOSS home: the state file is `sync/<fileName>.json` there. */
  home: string;
  /** The stream's prefix on the sync methods, `[a-z][a-z0-9-]*:` (`keys:`); its one stream is `<prefix>all`. */
  prefix: string;
  /** The state file's name, `[a-z][a-z0-9-]*` (a file name on every OS). */
  fileName: string;
  /** This computer's device id and its link key, which signs its versions. */
  self: string;
  key: { sign(data: Uint8Array): Uint8Array };
  /** The contract secret store: the digest key's device item lives there. */
  store: Pick<SecretStore, "get" | "set">;
  transport: Pick<LinkTransport, "connect" | "handle" | "links" | "watch">;
  registry: {
    get(id: string): DeviceRecord | undefined;
    verify(id: string, data: Uint8Array, signature: Uint8Array): Promise<boolean>;
    watch?(fn: (change: DeviceChange) => void): Unsubscribe;
  };
  /** The shared clock (§6.4). */
  now(): number;
  source: RecordSource<V>;
  /** Narrows which of the user's computers take part (it never widens the computers-only rule). */
  entitled?(device: DeviceRecord): boolean;
  /** Scans the source this often (none by default). */
  scanEveryMs?: number;
  /** `start` returns without waiting for its first scan, which runs in the background. */
  firstScanInBackground?: boolean;
  /** Two concurrent versions with different values met: `kept`'s writer won and `dropped`'s was dropped. */
  onConflict?(id: string, kept: string, dropped: string): void;
  /** Whether this value of `id` is a copy this computer still has to remove (`LeftCopies.has`): never taken for its own. */
  leftBehind?(id: string, mac: string): boolean;
  /** Once the records are read, before anything is looked at, offered or sent. `letGo` forgets the ones `pick` names, as `leave` does, and the stream goes on. A
   *  throw is a stream that can't be read yet: it is asked again. */
  loaded?(records: { meta(id: string): RecordMeta | undefined; writers(id: string): string[]; letGo(pick: (id: string) => boolean, keep: (items: LeftCopy[]) => void): Promise<void> }): Promise<void>;
  limits?: Partial<RecordLimits>;
  log?(line: string): void;
}

interface Version {
  vv: Vv;
  ts: number;
  by: string;
  deleted: boolean;
  sig: string;
}

interface Tracked {
  cur: Version;
  /** Every version this computer has seen of the record, merged. */
  ctx: Vv;
  /** The keyed digest of the current value (absent for a deletion). */
  mac?: string;
  /** `forget` cleared it here: its versions are kept (so a peer's copy isn't taken back and a new write here goes
   *  past them), but it is neither offered nor sent, and has no value here. "left": `leave` cleared it, for this run alone: the
   *  file doesn't keep it, so a stream started once this computer is paired again takes the others' copies anew. */
  quiet?: "forgotten" | "left";
}

/** A computer of the user's in `registry` that runs the core and isn't revoked: never a phone or a browser. */
export function isSyncComputer(d: DeviceRecord | undefined): d is DeviceRecord {
  return d !== undefined && d.runsCore && d.revokedAt === undefined && (d.kind === "desktop" || d.kind === "server" || d.kind === "cloud");
}

export class RecordStream<V> {
  readonly stream: string;
  readonly #o: RecordStreamOptions<V>;
  readonly #limits: RecordLimits;
  readonly #records = new Map<string, Tracked>();
  /** The ids this computer had before a new key (devices/new-key.ts): what it wrote under one is its own. */
  readonly #former: ReadonlySet<string>;
  #stored = new StoredFields(undefined, []);
  readonly #signed: Vv = {};
  readonly #offs: Unsubscribe[] = [];
  readonly #watchers = new Set<(ids: string[]) => void>();
  /** The versions `#apply` is writing through the source right now, by record id (`meta` answers with them). */
  readonly #arriving = new Map<string, Version>();
  /** Records changed and not yet pushed: the id, and the computer the change came from (not pushed back). */
  readonly #dirty = new Map<string, string | undefined>();
  readonly #up = new Set<string>();
  readonly #warned = new Set<string>();
  /** The pull running from each computer (up, or asked for); `again`: another was asked for meanwhile and runs after it. */
  readonly #pulls = new Map<string, { again: boolean }>();
  /** Settles when the scan `start` runs is done: a request to pull from this computer waits for its versions. */
  #firstScan: Promise<void> = Promise.resolve();
  #macKey: Buffer | undefined;
  #loaded = false;
  /** The scan `start` runs is under way: no second one is queued when it makes the stream ready. */
  #startScan = false;
  #queue: Promise<unknown> = Promise.resolve();
  #flushing = false;
  /** The damage each record is past (`RecordSource.lostAt`), kept with the state (`past`): it was kept through that one, or its item was here after it. An
   *  item that goes from then on is removed as any; only a later damage counts again. */
  readonly #past = new Map<string, number>();
  /** When each item was last said to have changed here, until it is looked at. */
  readonly #changedAt = new Map<string, number>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #closed = false;
  /** This computer was removed from the person's devices (`leave`): nothing is taken, looked at or sent any more. */
  #left = false;

  private constructor(o: RecordStreamOptions<V>) {
    if (!PREFIX_RE.test(o.prefix)) throw new ContractError("invalid", `bad record stream prefix ${o.prefix}`);
    if (!FILE_RE.test(o.fileName)) throw new ContractError("invalid", `bad record stream file name ${o.fileName}`);
    this.#o = o;
    this.#limits = { ...RECORD_LIMITS, ...o.limits };
    this.stream = `${o.prefix}all`;
    this.#former = new Set(formerIds(o.home));
  }

  /** Who wrote it, as this computer names it: itself under its id of now. */
  #writer(by: string): string { return this.#former.has(by) ? this.#o.self : by; }

  /** Mounts the stream, scans the source once and catches up from every linked computer. */
  static async start<V>(o: RecordStreamOptions<V>): Promise<RecordStream<V>> {
    const s = new RecordStream(o);
    let scanned!: () => void;
    s.#firstScan = new Promise<void>((r) => { scanned = r; });
    s.#mount();
    s.#startScan = true;
    const first = s.scan().finally(() => {
      s.#startScan = false;
      scanned();
    });
    if (o.firstScanInBackground !== true) await first;
    if (o.scanEveryMs !== undefined && o.scanEveryMs > 0) {
      s.#timer = setInterval(() => void s.#tick(), o.scanEveryMs);
      (s.#timer as { unref?: () => void }).unref?.();
    }
    return s;
  }

  /** The periodic tick: scans the source, then pulls from every linked computer, so a version a peer missed while the link
   *  stayed up (a push that failed, a stream locked at link-up) arrives without a link change. The pulls go through the
   *  one-at-a-time, folded `#pullFrom`, so a tick never piles a second pull on one still running, and aren't waited for. */
  async #tick(): Promise<void> {
    await this.scan();
    if (this.#closed) return;
    for (const l of this.#o.transport.links()) if (l.up && this.#isComputer(l.peer)) void this.#pullFrom(l.peer);
  }

  /** The source wrote or removed `id` here: a new version of this computer's when its value differs from the record's. */
  changed(id: string): Promise<void> {
    if (this.#closed) return Promise.resolve();
    // Its time is this moment's: the look may wait for one before it, and a later change elsewhere must still win over this one.
    this.#changedAt.set(id, this.#o.now());
    return this.#serial(() => this.#look([id])).catch((e: unknown) => this.#log(`looking at ${id}: ${errCode(e)}`));
  }

  /** The source removed an item it never offered (`offers` was false, so this computer holds no version of it): a removal
   *  of this computer's is made all the same, so it reaches the other computers as any removal does. An item the stream
   *  holds a version of is looked at as `changed` does; one the source still has is left. */
  removedUnoffered(id: string): Promise<void> {
    if (this.#closed) return Promise.resolve();
    return this.#serial(async () => {
      if (this.#records.has(id)) return this.#look([id]);
      if (!(await this.#ready()) || !validId(id) || !this.#o.source.accepts(id)) return;
      if ((await this.#o.source.read(id)) !== undefined) return;
      this.#version(id, undefined);
      await this.#save();
      this.#mark(id, undefined);
      this.#emit([id]);
    }).catch((e: unknown) => this.#log(`looking at ${id}: ${errCode(e)}`));
  }

  /** Looks at every item of the source (and every record), and sends what changed. */
  scan(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    return this.#serial(async () => {
      if (!(await this.#ready())) return;
      let ids: string[];
      try {
        ids = await this.#o.source.list();
      } catch (e) {
        this.#warn("scan", `the items can't be listed now (${errCode(e)}); the scan waits`);
        return;
      }
      const all = new Set(ids);
      for (const [id, t] of this.#records) if (!t.cur.deleted && !t.quiet) all.add(id);
      await this.#look([...all].sort());
    }).catch((e: unknown) => this.#log(`scanning: ${errCode(e)}`));
  }

  /** Pulls from every linked computer what it holds beyond this one's records; the versions taken. */
  async catchUp(): Promise<number> {
    await this.scan();
    const peers = this.#o.transport.links().filter((l) => l.up && this.#isComputer(l.peer)).map((l) => l.peer);
    const counts = await Promise.all(peers.map((p) => this.catchUpFrom(p).catch((e: unknown) => {
      this.#log(`catching up from ${p}: ${errCode(e)}`);
      return 0;
    })));
    return counts.reduce((a, b) => a + b, 0);
  }

  /** Pulls what `peer` holds beyond this computer's records; the versions taken. */
  async catchUpFrom(peer: string): Promise<number> {
    if (this.#closed || !this.#isComputer(peer)) return 0;
    if (!(await this.#serial(() => this.#ready()))) return 0;
    const link = await this.#o.transport.connect(peer);
    const { heads } = await link.request<{ heads: Record<string, { digest?: unknown }> }>("sync.heads", { prefixes: [this.#o.prefix] });
    const head = heads?.[this.stream];
    if (!head || head.digest === this.#digest()) return 0;
    let taken = 0;
    let after = "";
    for (let pages = 0; pages < 10_000; pages++) {
      if (!this.#isComputer(peer)) break;
      const page = await link.request<{ entries?: unknown; more?: unknown; next?: unknown }>("sync.pull", {
        stream: this.stream, have: this.#have(), after, limit: this.#limits.pushEntries,
      });
      if (this.#closed) break;
      const r = await this.#serial(() => this.#take(page.entries, peer));
      if (!r.ok) {
        this.#log(`catching up from ${peer}: refused (${r.reason}${r.detail ? `: ${r.detail}` : ""})`);
        break;
      }
      taken += r.took;
      if (page.more !== true || typeof page.next !== "string" || page.next <= after) break;
      after = page.next;
    }
    return taken;
  }

  /** A record's current version, without its value; undefined when there is none. */
  meta(id: string): RecordMeta | undefined {
    // A version being put in place: its value can already be in the store (and read as signed in) before the records
    // hold it, so the computer it came from is told from the first moment the value shows, not after the write ends.
    const arriving = this.#arriving.get(id);
    if (arriving) return { by: this.#writer(arriving.by), ts: arriving.ts, deleted: arriving.deleted };
    const t = this.#records.get(id);
    return t && !t.quiet ? { by: this.#writer(t.cur.by), ts: t.cur.ts, deleted: t.cur.deleted } : undefined;
  }

  /** Every computer that wrote a version of `id` that this computer has seen (this one included once it wrote one), sorted;
   *  empty when there is no record. Tombstones and forgotten records are included: it is what the record's version vector
   *  names, so "only this computer ever wrote it" can be told whoever wrote the last version. */
  writers(id: string): string[] {
    return [...new Set(Object.keys(this.#records.get(id)?.ctx ?? {}).map((w) => this.#writer(w)))].sort();
  }

  /** Every record's id, tombstones too. */
  ids(): string[] {
    return [...this.#records].filter(([, t]) => !t.quiet).map(([id]) => id).sort();
  }

  /** Called with the ids whose current version changed (here or from another computer). */
  watch(fn: (ids: string[]) => void): Unsubscribe {
    this.#watchers.add(fn);
    return () => this.#watchers.delete(fn);
  }

  /** Clears `ids` here without telling anyone: their versions are kept (so another computer's copy isn't taken back,
   *  and a write here later goes past them), but they are neither offered nor sent, and `meta` and `ids` leave them out
   *  until a newer version comes. The caller removes the values. */
  forget(ids: Iterable<string>): Promise<void> {
    const list = [...ids];
    return this.#serial(async () => {
      if (!(await this.#ready())) return;
      const done: string[] = [];
      for (const id of list) {
        const t = this.#records.get(id);
        if (!t || t.quiet) continue;
        this.#records.set(id, { cur: t.cur, ctx: t.ctx, quiet: "forgotten" });
        done.push(id);
      }
      if (done.length > 0) {
        await this.#save();
        this.#emit(done);
      }
    });
  }

  /** This computer was removed from the person's devices: nothing goes over the link any more, a page still on its way in is not taken, and every current
   *  version `pick` names is forgotten (as `forget` does). `keep` gets them, each with its value's digest, before anything is changed; the
   *  caller removes the values. False while the records can't be read (a locked store): asked again later. */
  leave(pick: (id: string) => boolean, keep: (items: LeftCopy[]) => void): Promise<boolean> {
    this.#left = true;
    this.#stop();
    return this.#serial(async () => {
      if (!(await this.#ready())) return false;
      await this.#letGo(pick, keep);
      return true;
    });
  }

  async #letGo(pick: (id: string) => boolean, keep: (items: LeftCopy[]) => void): Promise<void> {
    const gone = this.ids().filter((id) => !this.#records.get(id)!.cur.deleted && pick(id));
    if (gone.length === 0) return;
    keep(gone.map((id) => { const mac = this.#records.get(id)!.mac; return { id, ...(mac === undefined ? {} : { mac }) }; }));
    for (const id of gone) { const t = this.#records.get(id)!; this.#records.set(id, { cur: t.cur, ctx: t.ctx, quiet: "left" }); }
    await this.#save();
    this.#emit(gone);
  }

  /** Whether the records can be read now; they are, once this says so. */
  load(): Promise<boolean> {
    return this.#serial(() => this.#ready());
  }

  /** The keyed digest of a value's text, as the records hold it. Throws while the key can't be read. */
  async digest(text: string): Promise<string> {
    if (!(await this.#ready())) throw new ContractError("locked", "the record sync key can't be read now");
    return this.#mac(text);
  }

  close(): void {
    this.#closed = true;
    this.#stop();
    this.#watchers.clear();
  }

  #stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    for (const off of this.#offs.splice(0)) off();
  }

  // ---- the link ----

  #mount(): void {
    const t = this.#o.transport;
    this.#offs.push(mountSyncStreams(t, this.#o.prefix, {
      // Anything but a computer of the user's is told nothing (a throw here would fail the other streams' heads too).
      heads: ({ streams }, from) => {
        if (!this.#isComputer(from) || !this.#loaded || (streams && !streams.has(this.stream))) return {};
        return { [this.stream]: { digest: this.#digest(), records: this.#records.size } };
      },
      pull: (raw, from) => {
        this.#mustBeComputer(from);
        if (raw.stream !== this.stream) throw new ContractError("invalid", "sync.pull: bad params");
        return this.#serial(() => this.#pull(raw));
      },
      push: (raw, from) => {
        this.#mustBeComputer(from);
        if (raw.stream !== this.stream || !Array.isArray(raw.entries)) throw new ContractError("invalid", "sync.push: bad params");
        return this.#serial(() => this.#take(raw.entries, from));
      },
    }));
    // The same check as `pull` and `push`: only one of the user's computers starts a pull. The pull is folded into one
    // already running or queued for that computer, and asks nothing back; the answer doesn't wait for it.
    this.#offs.push(mountAskPull(t, this.stream, (from) => {
      this.#mustBeComputer(from);
      void this.#pullFrom(from);
      return { ok: true };
    }));
    this.#offs.push(t.watch((v) => {
      if (v.up && !this.#up.has(v.peer)) {
        this.#up.add(v.peer);
        if (this.#isComputer(v.peer)) this.#linkedUp(v.peer);
      } else if (!v.up) this.#up.delete(v.peer);
    }));
    for (const l of t.links()) {
      if (!l.up || this.#up.has(l.peer)) continue;
      this.#up.add(l.peer);
      if (this.#isComputer(l.peer)) this.#linkedUp(l.peer);
    }
  }

  /** A link to `peer` came up on this side: pull from it, and ask it to pull from this computer. */
  #linkedUp(peer: string): void {
    void this.#pullFrom(peer);
    void this.#askPull(peer);
  }

  /** Pulls from `peer` now, or once the pull already running from it ends: any number of calls meanwhile make one more. */
  #pullFrom(peer: string): Promise<void> {
    const running = this.#pulls.get(peer);
    if (running) {
      running.again = true;
      return Promise.resolve();
    }
    const state = { again: false };
    this.#pulls.set(peer, state);
    return (async () => {
      try {
        do {
          state.again = false;
          await this.catchUpFrom(peer).catch((e: unknown) => this.#log(`catching up from ${peer}: ${errCode(e)}`));
        } while (state.again && !this.#closed);
      } finally {
        this.#pulls.delete(peer);
      }
    })();
  }

  /** Asks `peer` (once per link-up, once the first scan has made this computer's versions) to pull this stream from this
   *  computer. A computer that hasn't opened this stream yet (it is starting) or doesn't know it (an older build) says so: said once per
   *  computer, never retried, since a stream that opens pulls from every linked computer itself and asks them to pull from it. */
  async #askPull(peer: string): Promise<void> {
    try {
      await this.#firstScan;
      if (this.#closed || !this.#isComputer(peer) || !(await this.#serial(() => this.#ready()))) return;
      const link = await this.#o.transport.connect(peer);
      await link.request("sync.askpull", { stream: this.stream });
    } catch (e) {
      // One line per computer for every stream of this transport together (an older build answers not-found to each).
      const said = askMounts.get(this.#o.transport)?.said;
      const code = errCode(e), closedThere = code === "invalid" || code === "not_found";
      const once = closedThere ? `${peer} not open` : peer;
      if (said && !said.has(once)) {
        said.add(once);
        this.#log(closedThere ? `${peer} hasn't opened this list yet (it is starting, or runs an older version): both sides fetch from each other as soon as it does`
          : `asking ${peer} to pull failed (${code})`);
      }
    }
  }

  async #pull(raw: Record<string, unknown>): Promise<{ entries: RecordEntry[]; more: boolean; next: string }> {
    if (!(await this.#ready())) throw new ContractError("locked", "this environment's records can't be read now");
    const after = typeof raw.after === "string" ? raw.after : "";
    const limit = Math.min(Math.max(1, Math.floor(typeof raw.limit === "number" ? raw.limit : this.#limits.pushEntries)), this.#limits.pushEntries);
    const have = (raw.have && typeof raw.have === "object" ? raw.have : {}) as Record<string, unknown>;
    const want = [...this.#records].filter(([id, t]) => id > after && !t.quiet && this.#o.source.accepts(id) && !(isVv(have[id]) && leq(t.cur.vv, have[id] as Vv)))
      .map(([id]) => id).sort();
    await this.#signAnew(want);
    const entries: RecordEntry[] = [];
    let bytes = 0;
    let next = after;
    for (const id of want) {
      if (entries.length >= limit || bytes >= PAGE_BYTES) break;
      next = id;
      const e = await this.#entry(id);
      if (!e) continue;
      entries.push(e);
      bytes += e.value?.length ?? 0;
    }
    return { entries, more: want.some((id) => id > next), next };
  }

  // ---- taking versions ----

  /** Takes versions `from` sent (a push or a pull page). Caps are all or none; an entry refused for its writer, its
   *  counters, its time, its id or its value is skipped and the rest taken. Runs in the queue. */
  async #take(raw: unknown, from: string): Promise<RecordPushResult> {
    if (this.#left) return { ok: false, reason: "refused" };
    // Closed: an answer still on its way when the stream stopped is not taken. Its values would be written with nobody keeping whose they
    // are, and the next stream on this home would find them as changes made here. It asks the others itself.
    if (this.#closed) return { ok: false, reason: "not_ready", detail: "the stream was closed" };
    if (!(await this.#ready())) return { ok: false, reason: "not_ready", detail: "this environment's records can't be written now" };
    if (!this.#isComputer(from)) return { ok: false, reason: "refused" };
    if (!Array.isArray(raw)) return { ok: false, reason: "refused" };
    if (raw.length > this.#limits.pushEntries) return { ok: false, reason: "too_many", detail: `more than ${this.#limits.pushEntries} entries` };
    const skipped: { id: string; reason: RecordSkip }[] = [];
    const checked: { v: Version; id: string; value?: V; text?: string }[] = [];
    for (const e of raw as RecordEntry[]) {
      const c = await this.#check(e);
      if ("reason" in c) return { ok: false, reason: c.reason, ...(c.detail ? { detail: c.detail } : {}) };
      if ("skip" in c) {
        skipped.push({ id: typeof e?.id === "string" ? e.id.slice(0, 200) : "?", reason: c.skip });
        continue;
      }
      checked.push(c);
    }
    const fresh = new Set(checked.map((c) => c.id).filter((id) => !this.#records.has(id)));
    if (this.#records.size + fresh.size > this.#limits.records) return { ok: false, reason: "over_quota", detail: `more than ${this.#limits.records} records` };
    let took = 0;
    let conflicts = 0;
    const changed: string[] = [];
    for (const c of checked) {
      if (this.#closed) break; // closed meanwhile: what was taken so far is kept below, the rest is asked for again
      // A local write nobody versioned yet becomes a version first, so it meets this one as a concurrent version.
      try {
        await this.#look([c.id], true);
      } catch (e) {
        skipped.push({ id: c.id, reason: isLocked(e) ? "locked" : "failed" });
        continue;
      }
      const r = await this.#apply(c, from);
      if (r === "locked" || r === "failed") {
        skipped.push({ id: c.id, reason: r });
        continue;
      }
      if (r === "old") continue;
      this.#noteSigned(c.v);
      took++;
      changed.push(c.id);
      if (r === "conflict") conflicts++;
      // What this computer now holds goes on to the others; back to the sender too when the sender's lost here.
      this.#mark(c.id, this.#records.get(c.id)?.cur === c.v ? from : undefined);
    }
    for (const s of skipped) this.#log(`${s.id} from ${from} skipped: ${s.reason}`);
    if (took > 0) {
      await this.#save();
      this.#emit(changed);
    }
    return { ok: true, took, conflicts, ...(skipped.length > 0 ? { skipped } : {}) };
  }

  /** One entry's shape, writer, signature, counters, time and value. */
  async #check(e: RecordEntry): Promise<{ v: Version; id: string; value?: V; text?: string } | { skip: RecordSkip } | { reason: "refused" | "too_large"; detail?: string }> {
    if (!e || typeof e !== "object" || !validId(e.id)) return { reason: "refused" };
    if (e.vv && typeof e.vv === "object" && Object.values(e.vv).some((n) => typeof n === "number" && n > MAX_COUNTER)) return { skip: "counters" };
    if (!isVv(e.vv) || typeof e.ts !== "number" || !Number.isSafeInteger(e.ts) || typeof e.by !== "string" || !DEVICE_RE.test(e.by)) return { reason: "refused" };
    if (typeof e.sig !== "string" || typeof e.deleted !== "boolean" || !(e.vv[e.by]! >= 1)) return { reason: "refused" };
    if (e.deleted ? e.value !== undefined : typeof e.value !== "string") return { reason: "refused" };
    if (e.value !== undefined && utf8(e.value).length > this.#limits.valueBytes) return { reason: "too_large", detail: `a value is over ${this.#limits.valueBytes} bytes` };
    if (!this.#o.source.accepts(e.id)) return { skip: "not_accepted" };
    // The writer, from this computer's own registry: this computer or a computer of the user's, whose key made the
    // signature. What the sender says about it is never taken on its word.
    if (e.by !== this.#o.self && !this.#isComputer(e.by)) return { skip: "not_writer" };
    const v: Version = { vv: { ...e.vv }, ts: e.ts, by: e.by, deleted: e.deleted, sig: e.sig };
    const sig = fromBase64(e.sig);
    if (!sig || !(await this.#o.registry.verify(e.by, statement(this.stream, e.id, v, e.value), sig))) return { skip: "not_writer" };
    for (const [w, n] of Object.entries(e.vv)) {
      if (w === e.by || this.#o.registry.get(w)?.revokedAt !== undefined) continue;
      if (n > (this.#signed[w] ?? 0) + COUNTER_STEP) return { skip: "counters" };
    }
    if (e.ts > this.#o.now() + MAX_AHEAD_MS) return { skip: "ahead" };
    if (e.value === undefined) return { v, id: e.id };
    const value = this.#o.source.decode(e.value, e.id);
    if (value === undefined || this.#o.source.encode(value) !== e.value) return { skip: "bad_value" };
    return { v, id: e.id, value, text: e.value };
  }

  /** Puts one checked version in place: through the source first, then in the records. */
  async #apply(c: { v: Version; id: string; value?: V; text?: string }, via: string): Promise<"old" | "new" | "same" | "conflict" | "locked" | "failed"> {
    const t = this.#records.get(c.id);
    if (t && leq(c.v.vv, t.ctx)) return "old";
    const mac = c.text === undefined ? undefined : this.#mac(c.text);
    const firstMeeting = !t || (!leq(t.cur.vv, c.v.vv) && Object.keys(t.ctx).every((w) => this.#writer(w) === this.#o.self));
    const put = async (): Promise<"locked" | "failed" | undefined> => {
      this.#arriving.set(c.id, c.v);
      const damage = this.#o.source.lostAt?.(c.id);
      try {
        await this.#o.source.apply(c.id, c.value, { writer: c.v.by, via, firstMeeting });
        if (c.value !== undefined && damage !== undefined) this.#past.set(c.id, damage);
        return undefined;
      } catch (e) {
        return isLocked(e) ? "locked" : "failed";
      } finally {
        this.#arriving.delete(c.id);
      }
    };
    if (!t) {
      // Nothing here to remove when this computer never had the record, but an item it holds and never offered (`offers`).
      if (!c.v.deleted || this.#o.source.offers?.(c.id) === false) {
        const bad = await put();
        if (bad) return bad;
      }
      this.#records.set(c.id, { cur: c.v, ctx: { ...c.v.vv }, ...(mac !== undefined ? { mac } : {}) });
      return "new";
    }
    // The current version is the highest of every version seen (`recordWinner`, a total order), so every computer that
    // has seen the same versions holds the same one, whatever order they came in.
    const ctx = merge(t.ctx, c.v.vv);
    const winner = winnerOf(t.cur, c.v);
    const same = !t.quiet && t.cur.deleted === c.v.deleted && t.mac === mac;
    if (winner === c.v && !same && (!c.v.deleted || !t.quiet)) {
      const bad = await put();
      if (bad) return bad;
    }
    if (winner === c.v) this.#records.set(c.id, { cur: c.v, ctx, ...(mac !== undefined ? { mac } : {}) });
    else this.#records.set(c.id, { ...t, ctx });
    const concurrent = !leq(t.cur.vv, c.v.vv) && !leq(c.v.vv, t.cur.vv);
    if (!concurrent || same || t.quiet) return same ? "same" : "new";
    const loser = winner === c.v ? t.cur : c.v;
    try {
      this.#o.onConflict?.(c.id, winner.by, loser.by);
    } catch (e) {
      this.#log(`telling of ${c.id}'s conflict: ${errCode(e)}`);
    }
    return "conflict";
  }

  #noteSigned(v: Version): void {
    const n = v.vv[v.by] ?? 0;
    if (n > (this.#signed[v.by] ?? 0)) this.#signed[v.by] = n;
  }

  // ---- this computer's own changes ----

  /** Reads `ids` from the source and gives each that differs from its record a new version of this computer's. Runs in
   *  the queue. A locked source stops the look (`rethrow`: and is passed on), and an item that can't be read is left as
   *  it is, so nothing is ever taken for removed. */
  async #look(ids: string[], rethrow = false): Promise<void> {
    if (this.#left) return;
    if (!(await this.#ready())) {
      if (rethrow) throw new ContractError("locked", "the records can't be read now");
      return;
    }
    const made: string[] = [];
    let kept = false;
    try {
      for (const id of ids) {
        // An item the source doesn't offer is looked at only once the stream holds a version of it (it then syncs as any).
        if (!validId(id) || !this.#o.source.accepts(id) || (this.#o.source.offers?.(id) === false && !this.#records.has(id))) continue;
        let value: V | undefined;
        // (Asked first: an item read after it was here after it.)
        const damage = this.#o.source.lostAt?.(id);
        try {
          value = await this.#o.source.read(id);
        } catch (e) {
          // A scan can pass over one unreadable item. A source relying on this
          // comparison must leave the incoming version untaken too.
          if (isLocked(e) || (rethrow && this.#o.source.requiresLocalComparison)) throw e;
          this.#warn(`unread:${id}`, `${id} can't be read here (${errCode(e)}); it is left as it is`);
          continue;
        }
        const at = this.#changedAt.get(id);
        this.#changedAt.delete(id);
        const t = this.#records.get(id);
        if (value === undefined) {
          if (t && !t.cur.deleted && !t.quiet) {
            const lost = this.#o.source.lostAt?.(id);
            if (lost !== undefined && lost > t.cur.ts && lost > (this.#past.get(id) ?? -Infinity)) {
              this.#past.set(id, lost);
              this.#records.set(id, { cur: t.cur, ctx: t.ctx, quiet: "forgotten" });
              this.#log(`${id} was lost here with a damaged file; the other environments keep it`);
              kept = true;
              continue;
            }
            this.#version(id, undefined, at);
            made.push(id);
          }
          continue;
        }
        if (damage !== undefined && damage > (this.#past.get(id) ?? -Infinity)) { this.#past.set(id, damage); kept ||= t !== undefined; }
        const text = this.#o.source.encode(value);
        if (utf8(text).length > this.#limits.valueBytes) {
          this.#warn(`big:${id}`, `${id} is over ${this.#limits.valueBytes} bytes and doesn't sync`);
          if (rethrow && this.#o.source.requiresLocalComparison) throw new ContractError("failed", "the local edit is too large to sync");
          continue;
        }
        const mac = this.#mac(text);
        if (t && !t.cur.deleted && !t.quiet && t.mac === mac) continue;
        if (this.#o.leftBehind?.(id, mac) === true) continue;
        if (!t && this.#records.size >= this.#limits.records) {
          this.#warn("records", `more than ${this.#limits.records} records; the rest don't sync`);
          continue;
        }
        this.#version(id, text, at);
        made.push(id);
      }
    } catch (e) {
      if (rethrow) throw e;
      this.#warn(`read:${errCode(e)}`, `the items can't be read now (${errCode(e)}); their changes wait`);
    } finally {
      if (made.length > 0 || kept) {
        await this.#save();
        for (const id of made) this.#mark(id, undefined);
        this.#emit(made);
      }
    }
  }

  /** What this computer wrote under an id it had before, and another one of the person's lacks: nobody takes a version signed with a key that was removed,
   *  so each gets one of now, with its value and its time. */
  async #signAnew(ids: readonly string[]): Promise<void> {
    const made: string[] = [];
    for (const id of ids) {
      const t = this.#records.get(id);
      if (t === undefined || t.quiet || !this.#former.has(t.cur.by)) continue;
      let text: string | undefined;
      if (!t.cur.deleted) {
        let value: V | undefined;
        try { value = await this.#o.source.read(id); } catch { continue; }
        if (value === undefined) continue;
        text = this.#o.source.encode(value);
        // (A change that wasn't looked at yet: the look makes its version.)
        if (this.#mac(text) !== t.mac) continue;
      }
      this.#version(id, text, t.cur.ts);
      made.push(id);
    }
    if (made.length === 0) return;
    await this.#save();
    for (const id of made) this.#mark(id, undefined);
  }

  /** A new version of this computer's, one past every version it has seen of the record, signed with its link key. */
  #version(id: string, text: string | undefined, at = this.#o.now()): void {
    const t = this.#records.get(id);
    const ctx = t?.ctx ?? {};
    const vv = { ...ctx, [this.#o.self]: (ctx[this.#o.self] ?? 0) + 1 };
    // Always after the version it follows, whatever the clock says.
    const ts = Math.max(at, (t?.cur.ts ?? 0) + 1);
    const unsigned: Version = { vv, ts, by: this.#o.self, deleted: text === undefined, sig: "" };
    const v: Version = { ...unsigned, sig: toBase64(this.#o.key.sign(statement(this.stream, id, unsigned, text))) };
    this.#records.set(id, { cur: v, ctx: vv, ...(text !== undefined ? { mac: this.#mac(text) } : {}) });
    this.#noteSigned(v);
  }

  // ---- sending ----

  #mark(id: string, from: string | undefined): void {
    this.#dirty.set(id, from);
    if (this.#flushing) return;
    this.#flushing = true;
    queueMicrotask(() => void this.#flush().catch((e: unknown) => this.#log(`sending: ${errCode(e)}`)));
  }

  async #flush(): Promise<void> {
    this.#flushing = false;
    if (this.#closed) return;
    const batch = [...this.#dirty];
    this.#dirty.clear();
    const up = this.#o.transport.links().filter((l) => l.up && this.#isComputer(l.peer)).map((l) => l.peer);
    for (const peer of up) {
      const ids = batch.filter(([, from]) => from !== peer).map(([id]) => id);
      if (ids.length > 0) void this.#push(peer, ids);
    }
  }

  async #push(peer: string, ids: string[]): Promise<void> {
    try {
      const entries = await this.#serial(async () => {
        const out: RecordEntry[] = [];
        for (const id of ids) {
          const e = await this.#entry(id);
          if (e) out.push(e);
        }
        return out;
      });
      const link = await this.#o.transport.connect(peer);
      for (let i = 0; i < entries.length; i += this.#limits.pushEntries) {
        // Checked again at the moment of sending: a computer revoked meanwhile gets nothing.
        if (this.#closed || this.#left || !this.#isComputer(peer)) return;
        const r = await link.request<RecordPushResult>("sync.push", { stream: this.stream, entries: entries.slice(i, i + this.#limits.pushEntries) });
        if (!r.ok) this.#log(`${peer} refused a push: ${r.reason}${r.detail ? ` (${r.detail})` : ""}`);
      }
    } catch {
      // Off now, or the link dropped: the heads on the next link-up bring it.
    }
  }

  /** A record's current version with its value's text; undefined when the source no longer holds that value (a newer
   *  local change, which the next look finds) or can't be read now. */
  async #entry(id: string): Promise<RecordEntry | undefined> {
    const t = this.#records.get(id);
    if (!t || t.quiet || !this.#o.source.accepts(id)) return undefined;
    const base: RecordEntry = { id, vv: { ...t.cur.vv }, ts: t.cur.ts, by: t.cur.by, deleted: t.cur.deleted, sig: t.cur.sig };
    if (t.cur.deleted) return base;
    let value: V | undefined;
    try {
      value = await this.#o.source.read(id);
    } catch {
      return undefined;
    }
    if (value === undefined) return undefined;
    const text = this.#o.source.encode(value);
    if (this.#mac(text) !== t.mac) return undefined;
    return { ...base, value: text };
  }

  // ---- state ----

  /** The digest key and the state file, once: false while the key can't be had (a locked store). */
  async #ready(): Promise<boolean> {
    if (this.#loaded) return true;
    try {
      const item = await getOrCreateSecret(this.#o.store, { owner: { kind: "device" }, name: RECORD_KEY_ITEM }, () => toBase64(crypto.getRandomValues(new Uint8Array(32))), { synced: false });
      const raw = fromBase64(item.value.reveal());
      if (!raw || raw.length < 32) throw new ContractError("invalid", "the record sync key is damaged");
      this.#macKey = Buffer.from(hkdfSync("sha256", raw, new Uint8Array(0), utf8(`moss-record-v1 digest ${this.stream}`), 32));
    } catch (e) {
      this.#warn(`key:${errCode(e)}`, `the record sync key can't be read now (${errCode(e)}); syncing waits`);
      return false;
    }
    const saved = readJson(this.#file()) as { records?: unknown; signed?: unknown } | undefined;
    this.#stored = new StoredFields(saved, ["stream", "records", "signed"]);
    if (isVv(saved?.signed)) Object.assign(this.#signed, saved.signed);
    if (saved && Array.isArray(saved.records)) {
      for (const r of saved.records as { id?: unknown; vv?: unknown; ts?: unknown; by?: unknown; deleted?: unknown; sig?: unknown; mac?: unknown; ctx?: unknown; quiet?: unknown; past?: unknown }[]) {
        if (!validId(r?.id) || !isVv(r.vv) || !isVv(r.ctx) || typeof r.ts !== "number" || typeof r.by !== "string" || typeof r.deleted !== "boolean" || typeof r.sig !== "string") {
          if (r && typeof r === "object") this.#stored.other.push(r);
          continue;
        }
        this.#stored.remember(r.id, r, ["id", "vv", "ts", "by", "deleted", "sig", "ctx", "mac", "quiet", "past"]);
        if (typeof r.past === "number" && Number.isFinite(r.past)) this.#past.set(r.id, r.past);
        const cur: Version = { vv: r.vv, ts: r.ts, by: r.by, deleted: r.deleted, sig: r.sig };
        // An older MOSS kept what it cleared when it was removed (`true`): the others' copies are wanted again once it is paired again.
        if (r.quiet === true) { this.#noteSigned(cur); continue; }
        this.#records.set(r.id, { cur, ctx: r.ctx, ...(typeof r.mac === "string" && r.quiet !== "forgotten" ? { mac: r.mac } : {}), ...(r.quiet === "forgotten" ? { quiet: "forgotten" as const } : {}) });
        this.#noteSigned(cur);
      }
    }
    try {
      await this.#o.loaded?.({ meta: (id) => this.meta(id), writers: (id) => this.writers(id), letGo: (pick, keep) => this.#letGo(pick, keep) });
    } catch (e) {
      this.#warn(`loaded:${errCode(e)}`, `the records can't be readied now (${errCode(e)}); syncing waits`);
      return false;
    }
    this.#loaded = true;
    // A change told while the stream couldn't start (its key's store locked) is found by a full look now.
    if (!this.#startScan) queueMicrotask(() => void this.scan());
    return true;
  }

  /** Resolves once the records are on the drive. Awaited inside the queue (`#serial`), so no version is sent, offered or answered for before it is kept. */
  #save(): Promise<void> {
    // The signatures stay as they are: this file is in the person's own home on his own computer.
    const rows = [...this.#records].filter(([, t]) => t.quiet !== "left").sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, t]) => ({ ...this.#stored.row(id), id, ...t.cur, ctx: t.ctx, ...(t.mac !== undefined ? { mac: t.mac } : {}), ...(t.quiet ? { quiet: t.quiet } : {}), ...(this.#past.has(id) ? { past: this.#past.get(id) } : {}) }));
    const records = [...rows, ...this.#stored.other];
    return queueFileWrite(this.#file(), `${JSON.stringify({ v: 1, ...this.#stored.extra, stream: this.stream, records, signed: this.#signed }, null, 2)}\n`, { mode: 0o600, flush: true, what: `sync ${this.stream}`, log: (l) => this.#log(l) });
  }

  #file(): string {
    return join(this.#o.home, "sync", `${this.#o.fileName}.json`);
  }

  #mac(text: string): string {
    return createHmac("sha256", this.#macKey!).update(text, "utf8").digest("hex");
  }

  #digest(): string {
    const lines = [...this.#records].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, t]) => `${id}\0${vvText(t.cur.vv)}\0${t.cur.by}\0${t.cur.deleted ? 1 : 0}\0${t.cur.sig}`);
    return createHash("sha256").update(lines.join("\n"), "utf8").digest("hex");
  }

  #have(): Record<string, Vv> {
    const out: Record<string, Vv> = {};
    for (const [id, t] of this.#records) out[id] = t.ctx;
    return out;
  }

  #emit(ids: string[]): void {
    for (const fn of this.#watchers) {
      try {
        fn(ids);
      } catch (e) {
        this.#log(`a watcher failed: ${errCode(e)}`);
      }
    }
  }

  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.#queue.then(fn);
    this.#queue = p.catch(() => undefined);
    return p;
  }

  // ---- who takes part ----

  /** A computer of the user's in this computer's registry, entitled to this stream; never this computer itself. */
  #isComputer(id: string): boolean {
    if (id === this.#o.self) return false;
    const d = this.#o.registry.get(id);
    return isSyncComputer(d) && (this.#o.entitled ? this.#o.entitled(d) : true);
  }

  #mustBeComputer(id: string): void {
    if (!this.#isComputer(id)) throw new ContractError("refused", "only a paired environment syncs");
  }

  #warn(key: string, line: string): void {
    if (this.#warned.has(key)) return;
    this.#warned.add(key);
    this.#log(line);
  }

  #log(line: string): void {
    this.#o.log?.(`[${this.#o.prefix} sync] ${line}`);
  }
}

interface AskMount {
  streams: Map<string, (from: string) => unknown>;
  off: Unsubscribe;
  /** Computers a failed request was said for, and those whose list wasn't open (one line each, whatever the stream). */
  said: Set<string>;
}

/** Streams share one transport and a transport keeps one handler per method: `sync.askpull` is mounted once per
 *  transport and routed by the stream's name (`<prefix>all`) to the stream that asked to take it. */
const askMounts = new WeakMap<object, AskMount>();

function mountAskPull(t: Pick<LinkTransport, "handle">, stream: string, fn: (from: string) => unknown): Unsubscribe {
  let m = askMounts.get(t);
  if (!m) {
    const streams = new Map<string, (from: string) => unknown>();
    const off = t.handle("sync.askpull", (raw, from) => {
      const name = (raw as { stream?: unknown } | undefined)?.stream;
      const take = typeof name === "string" ? streams.get(name) : undefined;
      if (!take) throw new ContractError("invalid", "sync.askpull: bad params");
      return take(from);
    });
    m = { streams, off, said: new Set() };
    askMounts.set(t, m);
  }
  const mount = m;
  mount.streams.set(stream, fn);
  return () => {
    if (mount.streams.get(stream) !== fn) return;
    mount.streams.delete(stream);
    if (mount.streams.size === 0) {
      mount.off();
      if (askMounts.get(t) === mount) askMounts.delete(t);
    }
  };
}

/** What a version's writer signs: the stream, the id, the vector, the time, the writer and its value's SHA-256. */
export function recordStatement(stream: string, id: string, v: { vv: Vv; ts: number; by: string; deleted: boolean }, value: string | undefined): Bytes {
  return statement(stream, id, v, value);
}

function statement(stream: string, id: string, v: { vv: Vv; ts: number; by: string; deleted: boolean }, value: string | undefined): Bytes {
  const hash = v.deleted || value === undefined ? "-" : createHash("sha256").update(value, "utf8").digest("hex");
  return utf8(["moss-record-v1", stream, id, vvText(v.vv), String(v.ts), v.by, v.deleted ? "deleted" : "value", hash].join("\n"));
}

/** Of two versions, the one that stays: the later by its time, then (at the same time) an edit before a deletion, then
 *  the larger writer id. A total order, so the current version is the highest of all seen, alike on every computer. */
export function recordWinner<T extends { vv: Vv; ts: number; by: string; deleted: boolean }>(a: T, b: T): T {
  if (a.ts !== b.ts) return a.ts > b.ts ? a : b;
  if (a.deleted !== b.deleted) return a.deleted ? b : a;
  if (a.by !== b.by) return a.by > b.by ? a : b;
  return vvText(a.vv) >= vvText(b.vv) ? a : b;
}

const winnerOf = recordWinner;

function validId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 512 && !CONTROL_RE.test(id);
}

function isLocked(e: unknown): boolean {
  return (e as { code?: unknown } | undefined)?.code === "locked";
}

/** An error's code or name: never its message, which could carry what was being written. */
function errCode(e: unknown): string {
  const code = (e as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && code.length <= 64) return code;
  return e instanceof Error ? e.name : "error";
}
