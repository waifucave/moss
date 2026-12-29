// Sessions' records, copied live to the user's other computers (D-M2's ask for H-M2; spec §8.5 "Transcripts", §6.4
// "A tool call's start syncs before the call runs"). The computer running a session gives each record its place; every
// other computer keeps a copy in the same order, so when it takes the bots over it finds the old runner's open turn
// and its started calls at once, without a restart, and lane D's host records them "interrupted, may have run on
// <computer>" (`DurableSessionHost.catchUp`).
//
// * **Live:** each record the runner's host writes (`tap`) is pushed to every linked computer as `sync.push` on the
//   stream `transcript:<session>`, with the base it extends. A receiver that holds a different base answers
//   `stale_base`, and the runner sends what it lacks from its history.
// * **Catch-up:** when a link comes up, each side asks the other for its streams' heads (`sync.heads`) and pulls what
//   it lacks (`sync.pull`).
// * **Only the writer:** a receiver takes a session's records only from the computer the session names as running it
//   (`not_writer` otherwise), and never from a device that isn't a paired computer.
// * **Late:** a record stamped with an older lease epoch than the receiver has seen is handed over marked `late`, so
//   the host can put it at the end (§8.5 "Events from an earlier lease that arrive late go at the end, marked late").
// * **Grants:** a record never grants by being copied (review N7). The host takes a peer's `session_grant` record as a
//   request that waits for its own card or a signed answer, never as the grant itself.
// * **Forks** (the controller's ruling; D's reviewer): two computers that each wrote a session's log at the same place
//   (an old main that kept writing, a computer that ran a bot before it paired) hold two different logs. Every push and
//   pull starts at the receiver's last held record, one record overlapping, so lane D's `ingest` compares it and
//   refuses a different one (`conflict`); the heads exchange compares the epoch at the writer's head too, for a
//   receiver that holds more than the writer. On a fork, the computer that isn't the writer walks back to where the
//   logs part, sets its own records from there aside (`setAside`), and takes the writer's; the set-aside records go to
//   the writer (`sync.push` with `late`), which appends them at the end of its log, marked late (`appendLate`). The
//   host keeps what it set aside (`earlier`) until the writer has it (`ackEarlier`): what a restart or a lost link left
//   undelivered goes again when the sync starts and whenever a link comes up (the writer adds nothing twice). A log
//   is never mixed: no computer ends up with the old main's records under the new main's.
// * **Pages:** a link takes no message over 16 MiB, and a page of large records (pictures, a command's whole output) can be
//   more. A push is cut by its bytes; a set-aside run goes whole, and in parts only where the link refuses its size, which the
//   writer puts in together; a pull whose answer didn't fit is asked again for half as many, whatever version answers.
// * **Late, per record:** in a batch, only the records from an earlier lease are marked late.
import type { SessionView } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import type { SessionRecord } from "../contracts/session-host";
import type { FileDeviceRegistry } from "../devices/registry";
import { onlyOpening } from "../sessions/earlier-shown";
import { copiedFields } from "../sessions/copied-fields";
import { projectRecords } from "../sessions/wire";
import { mountSyncStreams } from "./streams";

const PREFIX = "transcript:";
// AgentManager and CodeAgentService open agent_ ids as coding or agent views locally.
// They use the agent protocol (agents/remote.ts), outside the host's c_ and a_ transcript namespaces.
const AGENT_STREAM_ID = /^agent_[A-Za-z0-9_-]{6,64}$/;
/** Entries per push or pull. */
const BATCH = 500;
/** What one push carries at most in records, but for one that is larger by itself: far under what a link takes in one message (`MAX_FRAME`). */
const PUSH_BYTES = 4 * 1024 * 1024;

/** Lane D's host as the computer running sessions sees it (`DurableSessionHost`), structurally. */
export interface SessionRecordSource {
  viewForSync?(view: SessionView): SessionView;
  tap(fn: (entry: { record: SessionRecord; view: SessionView }) => void): Unsubscribe;
  /** As far as the records may be told of; `written`: all the log holds, for this side's own comparing (`DurableSessionHost.history`). */
  history(id: string, opts?: { afterSeq?: number; limit?: number; written?: true }): SessionRecord[];
  /** How many of them may be told of. */
  length?(id: string): number;
  /** Once the drive holds all the session's log says now; false when it refused. Awaited before another environment is told that this one holds a record. */
  settled?(id: string): Promise<boolean>;
  list(): SessionView[];
  get(id: string): SessionView | undefined;
  /** Every change of a session's view (`DurableSessionHost.watch`): a change of the computer running it sends what this
   *  computer set aside to that one at once. */
  watch?(fn: (view: SessionView) => void): Unsubscribe;
  /** Whether the session was handed from one of the person's computers to another (agents/moves.ts): then the one it left keeps
   *  a copy, which follows as any other session's does. */
  handed?(id: string): { by: string; own?: true; listed?: unknown } | undefined;
  /** The whole conversation of a session that was only listed here has come (`DurableSessionHost.listAs`). */
  hasWhole?(id: string): void;
  /** Sessions that couldn't be read until now are in the list (`DurableSessionHost.onReturned`). */
  onReturned?(fn: () => void): Unsubscribe;
}

/** What lane D's host adds so the others' copies land in it (H's ask to D): the next seq it expects for a session it
 *  copies (0 for one it doesn't know), and an append of records in order, `view` naming the session (on the first
 *  records, it opens the session dormant). */
export interface SessionRecordSink {
  head(id: string): number;
  /** Records at seqs this computer holds already are compared: the same one is skipped, a different one throws
   *  `conflict` (a fork) and nothing is written. */
  ingest(view: SessionView, records: SessionRecord[], opts: { from: string; late: boolean }): void;
  /** A fork, on a computer that doesn't run the session: its records from `fromSeq` on leave the log (kept aside) and
   *  are returned; the head becomes `fromSeq`. */
  setAside(id: string, fromSeq: number, opts: { from: string }): SessionRecord[];
  /** On the computer running the session: another computer's set-aside records, appended at the end marked late.
   *  The same records again add nothing. */
  appendLate(id: string, records: SessionRecord[], opts: { from: string; computer: string; earlierId?: string }): unknown;
  /** What this computer set aside for a session, and whether the writer has it yet. */
  earlier(id: string): { id: string; delivered?: number }[];
  readEarlier(id: string, earlierId: string): SessionRecord[];
  /** The writer has these: they aren't sent again. */
  ackEarlier(id: string, earlierId: string): void;
}

export type SessionHostForSync = SessionRecordSource & SessionRecordSink;

export interface SessionRecordSyncOptions {
  self: string;
  /** This computer's tree name: the `computer` a session it runs names. */
  computer(): string;
  transport: Pick<LinkTransport, "connect" | "handle" | "links" | "watch">;
  registry: Pick<FileDeviceRegistry, "get" | "list">;
  host: SessionHostForSync;
  /** The device that holds the lease now (lease.ts `state().holder`): after a takeover or a hand-back it runs the bots,
   *  so this computer takes a known session's records from it, as its own view moves to it. */
  holder?(): string | null;
  /** The lease's fencing token, (scope, epoch) (lease.ts `isStale`). */
  isStale?(epoch: number, scope?: string): boolean;
  /** The lease record this computer is on (lease.ts `scopeId`): stamped on what it sends, beside each record's epoch. */
  scope?(): string;
  /** The first wait before set-aside records the writer couldn't take are sent again (default 1 s, doubling to a
   *  minute). */
  lateRetryMs?: number;
  /** A session the person deleted here, or one of a bot deleted here (`deletion/tombstones.ts`): its records are never
   *  taken again from any computer. */
  deleted?(id: string, bot?: string, oldestTs?: number): boolean;
  log?(line: string): void;
}

type Entry = { seq: number; epoch: number; scope?: string; ts: number; device: string; payload: { record: SessionRecord; view?: SessionView } };

export class SessionRecordSync {
  readonly #o: SessionRecordSyncOptions;
  readonly #offs: Unsubscribe[] = [];
  /** Records waiting to go out, per session: pushed together at the end of the tick. */
  readonly #outbox = new Map<string, { view: SessionView; records: SessionRecord[] }>();
  #flushing = false;
  /** Live pushes still on their way, per peer: a catch-up after the runner changed waits for them (`#settled`). */
  readonly #pushing = new Map<string, Set<Promise<void>>>();
  /** One catch-up per peer at a time; a call while one runs is one more run after it, however many calls came. */
  readonly #catching = new Map<string, { run: Promise<number>; again?: Promise<number> }>();
  /** The computers whose last answer had no session at all, or that couldn't answer: their sessions may not have been up yet. */
  readonly #noneYet = new Set<string>();
  /** The computers asked again since their link came up (`#askBack`): two with no sessions never ask each other in turns. */
  readonly #askedBack = new Set<string>();
  /** The computers whose link is up, each with a number of its own for every time it came up. */
  readonly #up = new Map<string, number>();
  #ups = 0;
  /** The computers whose first catch-up this engine start has logged (`first sync with … done`). */
  readonly #firstSynced = new Set<string>();
  /** Sessions whose fork is being resolved now. */
  readonly #forking = new Set<string>();
  /** Sessions whose set-aside records are being sent now. */
  readonly #sendingLate = new Set<string>();
  /** Per peer, the listed sessions this computer keeps whose conversation that one has asked for: only those are sent there live. */
  readonly #followers = new Map<string, Set<string>>();
  /** Conversations on their way because they were opened (`fetch`). */
  readonly #fetching = new Map<string, Promise<void>>();

  constructor(o: SessionRecordSyncOptions) {
    this.#o = o;
    const t = o.transport;
    this.#offs.push(o.host.tap(({ record, view }) => {
      if (view.computer !== o.computer() || this.#apart(view.id)) return;
      const box = this.#outbox.get(record.sessionId) ?? { view, records: [] };
      box.view = view;
      box.records.push(record);
      this.#outbox.set(record.sessionId, box);
      if (!this.#flushing) {
        this.#flushing = true;
        queueMicrotask(() => void this.#flush());
      }
    }));
    // The sync methods carry other streams too (a bot's memory, `memory.ts`): this owns `transcript:…` (streams.ts).
    this.#offs.push(mountSyncStreams(t, PREFIX, {
      heads: ({ streams: names }, from) => {
        this.#mustBeComputer(from);
        if (names === undefined) this.#askBack(from);
        const heads: Record<string, { seq: number; epoch: number }> = {};
        for (const v of o.host.list()) {
          if (this.#apart(v.id) || !this.#follows(from, v.id)) continue;
          const stream = `${PREFIX}${v.id}`;
          if (names && !names.has(stream)) continue;
          try {
            const n = this.#told(v.id);
            if (n === 0) continue;
            const last = o.host.history(v.id, { afterSeq: n - 2, limit: 1 })[0];
            heads[stream] = { seq: n - 1, epoch: last?.epoch ?? 0 };
            this.#heldUpLast.delete(v.id);
          } catch (e) { this.#heldUp(v.id, v.id, e); }
        }
        return heads;
      },
      pull: async (raw, from) => {
        this.#mustBeComputer(from);
        const p = raw as { stream?: unknown; after?: unknown; limit?: unknown } | undefined;
        const id = sessionOf(p?.stream);
        if (!id || typeof p?.after !== "number" || typeof p.limit !== "number") throw new ContractError("invalid", "sync.pull: bad params");
        let view = o.host.get(id);
        if (!view || this.#apart(id)) return { entries: [], more: false };
        // The link-up list can name a just-opened session before the first flush. A read of it must
        // get that opening, not an empty page that leaves the reader listed and ignoring live pushes.
        if (this.#told(id) === 0 && o.host.head(id) > 0) {
          await o.host.settled?.(id);
          this.#mustBeComputer(from);
          view = o.host.get(id);
          if (!view || this.#apart(id)) return { entries: [], more: false };
        }
        // Whoever reads a listed session's conversation follows it from then on.
        if (this.#onDemand(id)) { const its = this.#followers.get(from) ?? new Set(); its.add(id); this.#followers.set(from, its); }
        const limit = Math.min(Math.max(1, Math.floor(p.limit)), BATCH);
        const records = o.host.history(id, { afterSeq: p.after, limit: limit + 1 });
        const page = records.slice(0, limit);
        return { entries: page.map((r, i) => this.#entry(r, i === 0 ? view : undefined)), more: records.length > limit };
      },
      push: (raw, from) => {
        this.#mustBeComputer(from);
        const p = raw as { stream?: unknown; base?: unknown; entries?: unknown; head?: unknown; late?: unknown; earlierId?: unknown; part?: unknown; parts?: unknown } | undefined;
        const id = sessionOf(p?.stream);
        if (id && this.#apart(id)) return { ok: false, reason: "refused" };
        if (p?.late === true && id && Array.isArray(p.entries)) return this.#keptFirst(id, this.#takeLate(id, p.entries as Entry[], from, p));
        if (!id || typeof p?.base !== "number" || !Array.isArray(p.entries)) throw new ContractError("invalid", "sync.push: bad params");
        return this.#keptFirst(id, this.#take(id, p.base, p.entries as Entry[], from, typeof p.head === "number" ? p.head : undefined));
      },
    }));
    // A link coming up: catch up from that computer, and offer it what this one writes.
    const linked = (v: { peer: string; up: boolean }) => {
      if (v.up && !this.#up.has(v.peer)) {
        this.#up.set(v.peer, ++this.#ups);
        if (this.#isComputer(v.peer)) {
          const began = Date.now();
          void this.catchUpFrom(v.peer).then((records) => {
            // Once per computer per engine start: the first catch-up of the sessions' records that finished. Names and counts only.
            if (this.#firstSynced.has(v.peer)) return;
            this.#firstSynced.add(v.peer);
            const d = this.#o.registry.get(v.peer);
            this.#log(`first sync with ${d?.computer ?? d?.name ?? "a paired environment"} done (${records} records, ${((Date.now() - began) / 1000).toFixed(1)} s)`);
          }, (e: unknown) => this.#log(`catching up from ${v.peer}: ${errText(e)}`));
          void this.#sendAllLate();
        }
      } else if (!v.up) { this.#up.delete(v.peer); this.#askedBack.delete(v.peer); this.#lateParts.delete(v.peer); }
    };
    this.#offs.push(t.watch(linked));
    // At a start the link is often up before this is: that computer is caught up from now, not when its link next drops.
    queueMicrotask(() => { if (!this.#closed) for (const l of t.links()) linked(l); });
    // What an earlier run set aside and couldn't deliver goes now (when the writer is reachable).
    queueMicrotask(() => void this.#sendAllLate());
    // And when the computer a session names as running it changes (the lease moved, a hand-back): this computer's copy
    // is compared with that one's log at once (a fork set aside), and what it set aside goes there, with no message needed
    // first.
    const runners = new Map<string, string>();
    const offWatch = o.host.watch?.((v) => {
      const was = runners.get(v.id);
      runners.set(v.id, v.computer);
      if (was === undefined || was === v.computer) return;
      // The logs are compared now, not at the runner's next record: a fork found here is set aside and sent at once.
      const runner = v.computer === o.computer() ? undefined : o.registry.list().find((d) => d.computer === v.computer && d.runsCore && d.revokedAt === undefined);
      // After this computer's own last records have gone to it: in a hand-over they were pushed while this computer still
      // ran the session and take their places there, in order; only a log that really parted is set aside.
      if (runner !== undefined && o.transport.links().some((l) => l.peer === runner.id && l.up)) {
        void this.#settled(runner.id).then(() => (o.host.get(v.id)?.computer === v.computer ? this.catchUpFrom(runner.id) : 0)).catch((e: unknown) => this.#log(`catching up from ${runner.id} as ${v.computer} runs ${v.id} now: ${errText(e)}`));
      }
      if (o.host.earlier(v.id).some((e) => e.delivered === undefined)) void this.#sendLate(v.id);
    });
    if (offWatch) this.#offs.push(offWatch);
    // What was written elsewhere while a copy here couldn't be read wasn't taken: it comes now.
    const offReturned = o.host.onReturned?.(() => {
      for (const l of o.transport.links()) if (l.up && this.#isComputer(l.peer)) void this.catchUpFrom(l.peer).catch((e: unknown) => this.#log(`catching up from ${l.peer}: ${errText(e)}`));
    });
    if (offReturned) this.#offs.push(offReturned);
  }

  /** A computer that asks for every session's head has its sessions up now. Where it had none when this one asked (it was
   *  still starting), it is asked again; one that answered with its sessions isn't. Nor is one whose link went meanwhile, which is why this one's own
   *  question failed: it is caught up when its link comes back, or was already. */
  #askBack(peer: string): void {
    const link = this.#up.get(peer);
    const ask = () => {
      if (this.#closed || this.#up.get(peer) !== link || !this.#noneYet.has(peer) || this.#askedBack.has(peer)) return;
      this.#askedBack.add(peer);
      void this.catchUpFrom(peer).catch((e: unknown) => this.#log(`catching up from ${peer}: ${errText(e)}`));
    };
    // An answer still on its way is read first.
    const going = this.#catching.get(peer)?.run;
    if (going === undefined) ask();
    else void going.then(ask, ask);
  }

  /** Every session's set-aside records the writer doesn't have yet (at start, and when a link comes up). */
  async #sendAllLate(): Promise<void> {
    for (const v of this.#o.host.list()) {
      if (this.#o.host.earlier(v.id).some((e) => e.delivered === undefined)) await this.#sendLate(v.id);
    }
  }

  /** Pulls what `peer` holds beyond this computer's copies. A call while one to that peer runs waits for it and then
   *  runs once more (what changed meanwhile, the runner most of all, is seen); calls beyond that join the queued run. */
  catchUpFrom(peer: string): Promise<number> {
    const now = this.#catching.get(peer);
    if (now?.again) return now.again;
    const start = (): Promise<number> => {
      const run = this.#catchUpOnce(peer);
      const slot = { run };
      this.#catching.set(peer, slot);
      const done = () => {
        const cur = this.#catching.get(peer);
        if (cur === slot) this.#catching.delete(peer);
      };
      run.then(done, done);
      return run;
    };
    if (!now) return start();
    const again = now.run.then(start, start);
    now.again = again;
    return again;
  }

  /** What this computer pushed live to `peer` has arrived or failed (the outbox first sent). */
  async #settled(peer: string): Promise<void> {
    if (this.#outbox.size > 0) await this.#flush();
    const going = this.#pushing.get(peer);
    if (going !== undefined && going.size > 0) await Promise.allSettled([...going]);
  }

  async #catchUpOnce(peer: string): Promise<number> {
    this.#mustBeComputer(peer);
    const link = await this.#o.transport.connect(peer);
    const { heads } = await link.request<{ heads: Record<string, { seq: number; epoch: number }> }>("sync.heads", { prefixes: [PREFIX] })
      .catch((e: unknown) => { this.#noneYet.add(peer); throw e; });
    if (Object.keys(heads).length === 0) this.#noneYet.add(peer);
    else this.#noneYet.delete(peer);
    this.#mustBeComputer(peer);
    let skipped = 0;
    let taken = 0;
    for (const [stream, head] of Object.entries(heads)) {
      const id = sessionOf(stream);
      if (!id || this.#o.deleted?.(id, undefined, Number.POSITIVE_INFINITY)) continue;
      // Older peers advertised these alongside ordinary sessions. Skip the entire stream before
      // any overlap comparison, fork recovery or ingest, even when it has more than one page.
      if (this.#apart(id)) { skipped++; continue; }
      taken += await this.#one(peer, id, () => this.#catchUpSession(link, peer, id, head));
    }
    // Listed sessions whose conversation is here: that computer names only those it was asked for since it started, so it is asked again.
    for (const v of this.#o.host.list()) {
      const k = heads[`${PREFIX}${v.id}`] === undefined && AGENT_STREAM_ID.test(v.id) && !this.#apart(v.id) ? this.#o.host.handed?.(v.id) : undefined;
      if (k === undefined || k.by.toLowerCase() !== this.#o.registry.get(peer)?.computer?.toLowerCase()) continue;
      taken += await this.#one(peer, v.id, () => this.#pullRest(link, peer, v.id));
    }
    if (skipped) this.#log(`skipped ${skipped} agent transcript(s) during catch-up from ${peer}`);
    return taken;
  }

  /** One session of a catch-up: what fails for it is said, and the others go on. A link that went ends the catch-up. */
  async #one(peer: string, id: string, run: () => Promise<number>): Promise<number> {
    const from = `${id}\u0000${peer}`;
    try {
      const taken = await run();
      this.#heldUpLast.delete(from);
      return taken;
    } catch (e) {
      if (!this.#up.has(peer) || !this.#isComputer(peer)) throw e;
      this.#heldUp(from, id, e);
      return 0;
    }
  }

  readonly #heldUpLast = new Map<string, string>();
  /** A session that doesn't sync now, said again only when why changes, or once it had worked again. `at`: the session's own reading here, or its
   *  catch-up from one peer. */
  #heldUp(at: string, id: string, e: unknown): void {
    const why = errText(e);
    if (this.#heldUpLast.get(at) === why) return;
    this.#heldUpLast.set(at, why);
    this.#log(`session ${id} isn't kept alike now: ${why}; the others are`);
  }

  async #catchUpSession(link: Link, peer: string, id: string, head: { seq: number; epoch: number }): Promise<number> {
    // This computer holds more than the writer: the record at the writer's head tells whether it's the same log
    // (the epoch first, then the record itself); what follows it here is this computer's own, a fork.
    const have = this.#o.host.head(id);
    if (have > 0 && head.seq < have - 1) {
      if (this.#writerView(id, peer) === undefined) return 0;
      const mine = this.#o.host.history(id, { afterSeq: head.seq - 1, limit: 1, written: true })[0];
      let same = mine !== undefined && (mine.epoch ?? 0) === head.epoch;
      if (same) {
        const theirs = await link.request<{ entries: Entry[] }>("sync.pull", { stream: `${PREFIX}${id}`, after: head.seq - 1, limit: 1 });
        same = sameRecord(mine, theirs.entries[0]?.payload?.record);
      }
      await this.#resolveFork(peer, id, same ? head.seq + 1 : head.seq, same);
      return 0;
    }
    return this.#pullRest(link, peer, id, head.seq);
  }

  /** What `peer` holds of a session beyond this computer's copy, up to `head` where it is known. */
  async #pullRest(link: Link, peer: string, id: string, head = Number.POSITIVE_INFINITY): Promise<number> {
    let taken = 0;
    const pull = pullPages(link, id);
    for (;;) {
      const have = this.#o.host.head(id);
      // Even at the same length, the last record is compared: two logs of one length can still differ there.
      if (head < have - 1) break;
      // From the last record held here, so the first one overlaps and a fork shows.
      const after = Math.max(-1, have - 2);
      const page = await pull(after, BATCH, 2);
      if (page.entries.length === 0) break;
      this.#mustBeComputer(peer);
      const r = this.#take(id, after, page.entries, peer);
      if (!r.ok) {
        if (r.reason === "fork") await this.#forkDone(id);
        break;
      }
      taken += Math.max(0, r.head - have + 1);
      if (!page.more) break;
    }
    return taken;
  }

  /** The person opened a session that is only listed here: its conversation comes from `peer`, which keeps it, and follows from then on. */
  fetch(peer: string, id: string): Promise<void> {
    const going = this.#fetching.get(id);
    if (going !== undefined) return going;
    const run = (async () => {
      this.#mustBeComputer(peer);
      const link = await this.#o.transport.connect(peer);
      await this.#pullRest(link, peer, id);
      if (this.#o.host.head(id) === 0) throw new ContractError("not_found", "That conversation didn't come.");
      this.#o.host.hasWhole?.(id);
      // (What was written there while the last page was on its way.)
      await this.#pullRest(link, peer, id);
      // Read here as soon as this answers.
      if (await this.#o.host.settled?.(id) === false) throw new ContractError("failed", "That conversation couldn't be saved on this environment.");
    })().finally(() => this.#fetching.delete(id));
    this.#fetching.set(id, run);
    return run;
  }

  close(): void {
    this.#closed = true;
    for (const t of this.#lateTries.values()) if (t.timer) clearTimeout(t.timer);
    this.#lateTries.clear();
    for (const off of this.#offs.splice(0)) off();
  }

  // ---- inside ----

  /** An agent's session, which another way carries (agents/remote.ts), or one that is only listed here: never copied by itself. */
  #apart(id: string): boolean {
    if (!AGENT_STREAM_ID.test(id)) return false;
    const k = this.#o.host.handed?.(id);
    return k === undefined || k.listed !== undefined;
  }
  /** Only agent_ conversations are fetched on open and subscribed again on reconnect. The list also
   *  marks the host's c_ and a_ sessions as own, but their transcripts follow from the first record. */
  #onDemand(id: string): boolean { return AGENT_STREAM_ID.test(id) && this.#o.host.handed?.(id)?.own === true; }
  #follows(peer: string, id: string): boolean { return !this.#onDemand(id) || this.#followers.get(peer)?.has(id) === true; }

  async #flush(): Promise<void> {
    this.#flushing = false;
    const batches = [...this.#outbox.entries()];
    this.#outbox.clear();
    const peers = this.#o.transport.links().filter((l) => l.up && this.#isComputer(l.peer)).map((l) => l.peer);
    for (const peer of peers) {
      for (const [id, box] of batches) {
        if (!this.#follows(peer, id)) continue;
        // One record before the new ones, so the receiver compares it: a live push finds a fork as a pull does.
        const first = box.records[0]!;
        const prev = first.seq > 0 ? this.#o.host.history(id, { afterSeq: first.seq - 2, limit: 1 })[0] : undefined;
        const records = prev !== undefined && prev.seq === first.seq - 1 ? [prev, ...box.records] : box.records;
        const going = this.#pushing.get(peer) ?? new Set<Promise<void>>();
        this.#pushing.set(peer, going);
        const p = this.#push(peer, id, records, box.view);
        going.add(p);
        void p.finally(() => going.delete(p));
      }
    }
  }

  async #push(peer: string, id: string, records: SessionRecord[], view: SessionView): Promise<void> {
    const key = `${peer}\u0000${id}`;
    const all = [...overlapping(records)];
    // One message goes at once, as the link keeps its order. Several, each waiting for the last one's answer, go in turn.
    if (all.length > 1 || this.#turns.has(key)) return this.#inTurn(key, () => this.#sendPages(peer, id, all, view, () => this.#resendFrom(peer, id)));
    return this.#sendPages(peer, id, all, view, () => {
      const going = this.#resending.get(key) ?? this.#inTurn(key, () => this.#resendFrom(peer, id)).finally(() => this.#resending.delete(key));
      this.#resending.set(key, going);
      return going;
    });
  }

  /** `lacking`: the peer holds another base. */
  async #sendPages(peer: string, id: string, all: readonly SessionRecord[][], view: SessionView, lacking: () => Promise<void>): Promise<void> {
    try {
      const link = await this.#o.transport.connect(peer);
      const last = all.at(-1)!.at(-1)!.seq;
      for (const page of all) {
        const r = await link.request<{ ok: boolean; reason?: string }>("sync.push", { stream: `${PREFIX}${id}`, base: page[0]!.seq - 1, entries: page.map((rec, i) => this.#entry(rec, i === 0 ? view : undefined)), head: this.#headNow(id, last) });
        if (r.ok) continue;
        if (r.reason === "stale_base") await lacking();
        return;
      }
    } catch {
      // An offline peer catches up when its link comes back.
    }
  }

  /** Where this computer's log ends as a page goes out, `sent` at least: the peer can hold no record of this log past it by then, so what it holds
   *  past it is its own. */
  #headNow(id: string, sent: number): number {
    return Math.max(sent, this.#o.host.get(id) === undefined ? -1 : this.#told(id) - 1);
  }

  /** Per peer and session, the last send of several messages under way or waiting. */
  readonly #turns = new Map<string, Promise<void>>();
  /** Per peer and session, the resend a live push of one message asked for, waiting or under way: every other such push joins it. */
  readonly #resending = new Map<string, Promise<void>>();

  /** Runs `send` once the sends in turn before it are over, and keeps every later push of that session to that peer behind it. */
  #inTurn(key: string, send: () => Promise<void>): Promise<void> {
    const before = this.#turns.get(key);
    const run = before === undefined ? send() : before.then(send);
    const over = run.catch(() => {}).then(() => { if (this.#turns.get(key) === over) this.#turns.delete(key); });
    this.#turns.set(key, over);
    return run;
  }

  /** The peer holds another base: send it what it lacks, from this computer's history. Run in turn (`#inTurn`). */
  async #resendFrom(peer: string, id: string): Promise<void> {
    const link = await this.#o.transport.connect(peer);
    const stream = `${PREFIX}${id}`;
    const { heads } = await link.request<{ heads: Record<string, { seq: number }> }>("sync.heads", { streams: [stream] });
    const view = this.#o.host.get(id);
    if (!view) return;
    // (What is written from here on has a push of its own, behind this.)
    const last = this.#told(id) - 1;
    // From the peer's last record (or this computer's, if the peer holds more), one record overlapping: a fork shows
    // there, and the peer's own records past this computer's head show as its being ahead (`head`).
    let after = Math.min(heads[stream]?.seq ?? -1, last) - 1;
    for (;;) {
      const records = this.#o.host.history(id, { afterSeq: Math.max(-1, after), limit: BATCH });
      if (records.length === 0) break;
      const page: SessionRecord[] = overlapping(records).next().value!;
      const sent = page.at(-1)!.seq;
      const r = await link.request<{ ok: boolean }>("sync.push", { stream, base: Math.max(-1, after), head: this.#headNow(id, sent), entries: page.map((rec, i) => this.#entry(rec, i === 0 ? view : undefined)) });
      if (!r.ok || sent >= last || page.length < 2) break;
      // The next page overlaps by one too.
      after = sent - 1;
    }
  }

  /** The view to take `from`'s records under, when `from` may write the session: the computer the session names as
   *  running it, or the lease holder a bot's conversation moves to. */
  #writerView(id: string, from: string, offered?: SessionView): SessionView | undefined {
    const known = this.#o.host.get(id);
    const view = known ?? offered;
    if (!view || view.id !== id) return undefined;
    // Only the computer running the session gives its records places. For a session this computer knows, which one
    // that is comes from its own view, never from what the sender says (H-M2's check 2): the runner changes only
    // through the lease or a hand-back. Only a bot's main conversation follows the lease (spec §6.4 "The computer
    // running a session"); a side thread stays on its routine's computer and an agent on its own (check 3).
    const writer = this.#o.registry.get(from)?.computer;
    const named = known ? known.computer : view.computer;
    const moved = known !== undefined && known.kind === "bot" && writer !== undefined && named !== writer && this.#o.holder?.() === from;
    if (writer === undefined || (named !== writer && !moved)) return undefined;
    // A peer's view never rewrites a known session's (its runner, its title); only a new session takes the sender's.
    if (!known) return view;
    const extras = offered?.id === id && offered.kind === known.kind ? copiedFields(offered) : {};
    return { ...extras, ...known, ...(moved ? { computer: writer } : {}) };
  }

  /** How many of a session's records another environment may be told of. */
  #told(id: string): number { return this.#o.host.length?.(id) ?? this.#o.host.head(id); }

  /** "This environment holds it" goes out once its drive does. */
  async #keptFirst<T extends { ok: boolean; reason?: string }>(id: string, answer: T): Promise<T | { ok: false; reason: string }> {
    if (!answer.ok || await this.#o.host.settled?.(id) !== false) return answer;
    this.#log(`session ${id}: the drive didn't keep what came of it; it is asked for again`);
    return { ok: false, reason: "refused" };
  }

  #take(id: string, base: number, entries: Entry[], from: string, senderHead?: number): { ok: true; head: number } | { ok: false; reason: "stale_base" | "not_writer" | "refused" | "fork" } {
    const head = this.#o.host.head(id);
    // Entries start at or before this computer's last record, so at least that one overlaps and the host compares it
    // (a different one is a fork); never after it. Entries that don't reach back to it are asked again from history.
    if (entries.length === 0) return { ok: true, head: head - 1 };
    const oldest = entries.reduce<number | undefined>((m, e) => (typeof e?.ts === "number" && (m === undefined || e.ts < m) ? e.ts : m), undefined);
    if (this.#o.deleted?.(id, entries.find((e) => e?.payload?.view)?.payload.view?.bot ?? this.#o.host.get(id)?.bot, oldest)) return { ok: false, reason: "refused" };
    const v = this.#writerView(id, from, entries.find((e) => e?.payload?.view)?.payload.view);
    if (v === undefined) return this.#o.host.get(id) || entries[0]?.payload?.view ? { ok: false, reason: "not_writer" } : { ok: false, reason: "refused" };
    if (base > (head > 0 ? head - 2 : -1) || base < -1) return { ok: false, reason: "stale_base" };
    if (this.#forking.has(id)) return { ok: false, reason: "fork" };
    const records: SessionRecord[] = [];
    const late: boolean[] = [];
    let next = base + 1;
    for (const e of entries) {
      const r = e?.payload?.record;
      if (!r || r.sessionId !== id || r.seq !== next) return { ok: false, reason: "refused" };
      records.push(r);
      // The lease is the bots': a coding session has one keeper whatever the lease does, so nothing of it is ever from an earlier one.
      late.push(v.kind !== "coding" && (this.#o.isStale?.(r.epoch ?? 0, typeof e.scope === "string" ? e.scope : undefined) ?? false));
      next++;
    }
    // The records this computer holds already are compared here (a grant the same as its copy): a different one is a
    // fork. Only the new ones go to the host.
    const heldCount = Math.max(0, Math.min(records.length, head - (base + 1)));
    if (heldCount > 0) {
      const mine = this.#o.host.history(id, { afterSeq: base, limit: heldCount, written: true });
      for (let i = 0; i < heldCount; i++) {
        if (!sameRecord(mine[i], records[i])) {
          void this.#resolveFork(from, id, Math.min(head - 1, next - 1), false);
          return { ok: false, reason: "fork" };
        }
      }
    }
    try {
      // Only the records from an earlier lease are marked late: the batch goes in as runs of the same mark.
      for (let i = heldCount; i < records.length;) {
        let j = i + 1;
        while (j < records.length && late[j] === late[i]) j++;
        this.#o.host.ingest(v, records.slice(i, j), { from, late: late[i]! });
        i = j;
      }
    } catch (e) {
      if (!(e instanceof ContractError && e.code === "conflict")) throw e;
      // A fork: the logs differ at or before the last record both hold.
      void this.#resolveFork(from, id, Math.min(head - 1, next - 1), false);
      return { ok: false, reason: "fork" };
    }
    const now = this.#o.host.head(id) - 1;
    // The writer's log ends before this one: what this computer holds past it is its own (it matched up to there).
    if (senderHead !== undefined && senderHead === next - 1 && now > senderHead) {
      void this.#resolveFork(from, id, senderHead + 1, true);
      return { ok: false, reason: "fork" };
    }
    // The list reached us before the host's own stream. Its records now supply the view, as when they arrived first.
    if (v.listed && !AGENT_STREAM_ID.test(id)) this.#o.host.hasWhole?.(id);
    return { ok: true, head: now };
  }

  /** Resolves a fork with `peer`, the session's writer: walks back from `at` to where the two logs part (unless
   *  `known`: they part exactly at `at`), sets this computer's records from there aside, takes the writer's, and sends
   *  the set-aside records to the writer, to be appended there marked late. */
  async #resolveFork(peer: string, id: string, at: number, known: boolean): Promise<void> {
    if (this.#forking.has(id)) return;
    this.#forking.add(id);
    const done = Promise.withResolvers<void>();
    this.#forks.set(id, done.promise);
    try {
      const link = await this.#o.transport.connect(peer);
      const pull = pullPages(link, id);
      let from = known ? at : at + 1;
      if (!known) {
        // The last seq where both hold the same record; everything after it is the fork.
        let hi = Math.min(at, this.#o.host.head(id) - 1);
        walk: while (hi >= 0) {
          const lo = Math.max(0, hi - BATCH + 1);
          const theirs: (SessionRecord | undefined)[] = [];
          while (theirs.length < hi - lo + 1) {
            const page = await pull(lo - 1 + theirs.length, hi - lo + 1 - theirs.length);
            if (page.entries.length === 0) break;
            theirs.push(...page.entries.map((e) => e?.payload?.record));
          }
          const mine = this.#o.host.history(id, { afterSeq: lo - 1, limit: hi - lo + 1, written: true });
          for (let seq = hi; seq >= lo; seq--) {
            if (sameRecord(mine[seq - lo], theirs[seq - lo])) break walk;
            from = seq;
          }
          hi = lo - 1;
        }
      }
      await this.#o.host.settled?.(id);
      const aside = this.#o.host.setAside(id, from, { from: peer });
      this.#log(`session ${id}: its log here parted from ${peer}'s at ${from}; ${aside.length} record(s) set aside for the environment running it`);
      this.#forking.delete(id);
      // The writer's records from there.
      for (;;) {
        const have = this.#o.host.head(id);
        // From the last record both now hold, overlapping by one, as every take does.
        const after = Math.max(-1, have - 2);
        const page = await pull(after, BATCH, 2);
        if (page.entries.length === 0) break;
        this.#mustBeComputer(peer);
        const r = this.#take(id, after, page.entries, peer);
        if (!r.ok || !page.more) break;
      }
      await this.#sendLate(id);
    } catch (e) {
      this.#log(`session ${id}: resolving a fork with ${peer}: ${errText(e)}`);
    } finally {
      this.#forking.delete(id);
      this.#forks.delete(id);
      done.resolve();
    }
  }

  readonly #forks = new Map<string, Promise<void>>();

  /** Waits for a fork being resolved for `id`, if one is. */
  async #forkDone(id: string): Promise<void> {
    await this.#forks.get(id);
  }

  /** Sends a session's set-aside records the writer doesn't have yet to the computer running it, each batch acked
   *  once it took them. What it can't take now (its own turn running: lane D refuses then, to be asked again; or no
   *  link) is tried again on the next link and on a timer, backing off to a minute. */
  async #sendLate(id: string): Promise<void> {
    if (this.#apart(id) || this.#sendingLate.has(id) || this.#closed) return;
    this.#sendingLate.add(id);
    let again = false;
    try {
      for (const e of this.#o.host.earlier(id)) {
        if (e.delivered !== undefined) continue;
        const view = this.#o.host.get(id);
        if (!view) return;
        const records = this.#o.host.readEarlier(id, e.id);
        // A run with nothing a person would see (status changes only), or only a new bot's own greeting, goes nowhere: no
        // "Earlier on" note over nothing (by the records' kind, `onlyOpening`).
        if (!onlyOpening(records) && projectRecords(records.filter((r) => r.type !== "status"), { kind: view.kind, botsOwn: true }).length > 0) {
          if (view.computer === this.#o.computer()) {
            // This computer runs it now: its own set-aside records go at the end of its own log.
            this.#o.host.appendLate(id, records, { from: this.#o.self, computer: this.#o.computer(), earlierId: e.id });
            if (await this.#o.host.settled?.(id) === false) { again = true; return; }
          } else {
            const runner = this.#o.registry.list().find((d) => d.computer === view.computer && d.runsCore && d.revokedAt === undefined);
            if (!runner) {
              // Kept here, shown in the conversation meanwhile; sent once a paired computer of that name is known.
              this.#lateSaid(id, `session ${id}: what this environment set aside waits: no paired environment here is ${view.computer}, the one it names as running it`);
              again = true;
              return;
            }
            let link;
            try {
              link = await this.#o.transport.connect(runner.id);
            } catch (err) {
              this.#lateSaid(id, `session ${id}: what this environment set aside waits: ${view.computer} can't be reached (${errText(err)}); sent when it can`);
              again = true;
              return;
            }
            const r = await this.#sendRun(link, id, e.id, records);
            if (!r.ok) {
              this.#lateSaid(id, `session ${id}: ${view.computer} didn't take what this environment set aside (${r.reason ?? "refused"}); trying again: ${lateRefusalWhy(r.reason)}; kept and shown here meanwhile`);
              again = true;
              return;
            }
          }
        }
        this.#o.host.ackEarlier(id, e.id);
      }
      this.#lateTries.delete(id);
      this.#lateSaidLast.delete(id);
    } catch (err) {
      this.#lateSaid(id, `session ${id}: sending what this environment set aside failed (${errText(err)}); trying again`);
      again = true;
    } finally {
      this.#sendingLate.delete(id);
      if (again) this.#retryLate(id);
    }
  }

  /** One set-aside run, in one message: the runner puts it in as one block. Only a run the link refuses for its size goes in parts, each saying its
   *  place among them, which the runner keeps until it has the last (`#takeLate`). */
  async #sendRun(link: Link, id: string, earlierId: string, records: readonly SessionRecord[]): Promise<{ ok: boolean; reason?: string }> {
    const send = (some: readonly SessionRecord[], place: { part?: number; parts?: number } = {}) =>
      link.request<{ ok: boolean; reason?: string }>("sync.push", { stream: `${PREFIX}${id}`, late: true, earlierId, ...place, entries: some.map((rec) => this.#entry(rec, undefined)) });
    try { return await send(records); } catch (err) {
      if (!(err instanceof ContractError && err.code === "refused") || records.length < 2) throw err;
    }
    const all = [...pages(records)];
    for (const [part, some] of all.entries()) {
      const r = await send(some, { part, parts: all.length });
      if (!r.ok) return r;
    }
    return { ok: true };
  }

  /** Per session, the last line said about its set-aside records waiting: said again only when it changes. */
  readonly #lateSaidLast = new Map<string, string>();

  #lateSaid(id: string, line: string): void {
    if (this.#lateSaidLast.get(id) === line) return;
    this.#lateSaidLast.set(id, line);
    this.#log(line);
  }

  /** Per session, how many times its set-aside records were tried, and the timer for the next. */
  readonly #lateTries = new Map<string, { n: number; timer?: ReturnType<typeof setTimeout> }>();
  #closed = false;

  #retryLate(id: string): void {
    if (this.#closed) return;
    const t = this.#lateTries.get(id) ?? { n: 0 };
    if (t.timer) return;
    t.n++;
    t.timer = setTimeout(() => {
      t.timer = undefined;
      void this.#sendLate(id);
    }, Math.min(60_000, (this.#o.lateRetryMs ?? 1_000) * 2 ** Math.min(t.n - 1, 6)));
    (t.timer as { unref?: () => void }).unref?.();
    this.#lateTries.set(id, t);
  }

  /** Per peer and session, the set-aside run it is sending in parts: what came of it so far. Its link going, or a part that isn't the next one, drops it, and the
   *  sender, which was never told that the run is here, begins again. */
  readonly #lateParts = new Map<string, Map<string, { run?: string; next: number; records: SessionRecord[] }>>();

  /** Another computer's set-aside records for a session this computer runs: appended at the end, marked late. A run in parts goes in with its last one,
   *  so nothing of this computer's stands inside it. */
  #takeLate(id: string, entries: Entry[], from: string, p: { earlierId?: unknown; part?: unknown; parts?: unknown }): { ok: boolean; reason?: string } {
    // The run's id names its one "Earlier on <computer>" note there.
    const earlierId = typeof p.earlierId === "string" && p.earlierId.length <= 128 ? p.earlierId : undefined;
    const parts = this.#lateParts.get(from) ?? new Map<string, { run?: string; next: number; records: SessionRecord[] }>();
    this.#lateParts.set(from, parts);
    const held = parts.get(id);
    parts.delete(id);
    const no = (reason: string, why: string) => {
      this.#log(`session ${id}: didn't take what ${this.#o.registry.get(from)?.computer ?? from} set aside (${reason}): ${why}`);
      return { ok: false, reason };
    };
    const view = this.#o.host.get(id);
    if (!view) return no("refused", "this environment doesn't hold that session");
    if (view.computer !== this.#o.computer()) return no("not_runner", `this environment reads ${view.computer} as running it`);
    let records: SessionRecord[] = [];
    for (const e of entries) {
      const r = e?.payload?.record;
      if (!r || r.sessionId !== id) return no("refused", "a record in them isn't that session's");
      records.push(r);
    }
    const computer = this.#o.registry.get(from)?.computer;
    if (computer === undefined) return no("refused", "the sender isn't a paired environment here");
    let more = false;
    if (typeof p.part === "number" && typeof p.parts === "number") {
      if (p.part !== 0 && (held === undefined || held.run !== earlierId || held.next !== p.part)) return no("refused", "a part of them came without the ones before it");
      if (p.part !== 0) records = held!.records.concat(records);
      more = p.part < p.parts - 1;
      if (more) parts.set(id, { run: earlierId, next: p.part + 1, records });
    }
    try {
      // (With none: only whether it takes them now, so a run that can't go in isn't sent to its end.)
      this.#o.host.appendLate(id, more ? [] : records, { from, computer, ...(earlierId !== undefined ? { earlierId } : {}) });
    } catch (e) {
      parts.delete(id);
      // Not now (lane D refuses while one of this computer's own turns runs): the sender asks again.
      if (e instanceof ContractError) return no(e.code, e.message);
      throw e;
    }
    return { ok: true };
  }

  #entry(record: SessionRecord, view: SessionView | undefined): Entry {
    const scope = this.#o.scope?.();
    return { seq: record.seq, epoch: record.epoch ?? 0, ...(scope ? { scope } : {}), ts: record.ts, device: this.#o.self, payload: { record, ...(view ? { view: this.#o.host.viewForSync?.(view) ?? view } : {}) } };
  }

  #isComputer(id: string): boolean {
    const d = this.#o.registry.get(id);
    return d !== undefined && d.runsCore && d.revokedAt === undefined;
  }

  #mustBeComputer(id: string): void {
    if (!this.#isComputer(id)) throw new ContractError("refused", "only a paired environment syncs");
  }

  #log(line: string): void {
    this.#o.log?.(`[sync] ${line}`);
  }
}

type Link = Awaited<ReturnType<LinkTransport["connect"]>>;

/** Asks for a session's records a page at a time. An answer too large for the link comes back refused: the same is asked for half as many, down to
 *  `least`, and the pages stay that small until some have fitted. */
function pullPages(link: Link, id: string): (after: number, limit: number, least?: number) => Promise<{ entries: Entry[]; more: boolean }> {
  let most = BATCH, fitted = 0;
  return async (after, limit, least = 1) => {
    for (;;) {
      const asked = Math.max(least, Math.min(limit, most));
      try {
        const page = await link.request<{ entries: Entry[]; more: boolean }>("sync.pull", { stream: `${PREFIX}${id}`, after, limit: asked });
        if (most < BATCH && ++fitted % 8 === 0) most = Math.min(BATCH, most * 2);
        return page;
      } catch (e) {
        if (!(e instanceof ContractError && e.code === "refused") || asked <= least) throw e;
        most = Math.floor(asked / 2);
        fitted = 0;
      }
    }
  };
}

/** `records` in order, cut where a page would pass `PUSH_BYTES` or `BATCH`; at least one in each. */
function* pages(records: readonly SessionRecord[], least = 1): Generator<SessionRecord[]> {
  let page: SessionRecord[] = [], bytes = 0;
  for (const r of records) {
    const size = Buffer.byteLength(JSON.stringify(r));
    if (page.length >= least && (bytes + size > PUSH_BYTES || page.length >= BATCH + 1)) { yield page; page = []; bytes = 0; }
    page.push(r);
    bytes += size;
  }
  if (page.length > 0) yield page;
}

/** The same, each page after the first beginning with the last record of the one before it: who takes them compares that one. */
function* overlapping(records: readonly SessionRecord[]): Generator<SessionRecord[]> {
  for (let at = 0; ;) {
    const page = pages(records.slice(at), 2).next().value;
    if (page === undefined) return;
    yield page;
    at += page.length - 1;
    if (at >= records.length - 1) return;
  }
}

/** What a refusal of set-aside records says, by its code (the receiver's own line says the rest). An older computer
 *  answers `refused` also when it runs the session but hasn't opened it yet: it takes them once it has. */
function lateRefusalWhy(reason: string | undefined): string {
  switch (reason) {
    case "not_runner": return "it reads another environment as running the session";
    case "busy": return "a turn of the session is running there; they go in when it ends";
    case "not_found": return "it doesn't hold the session";
    case "invalid": return "it found them malformed";
    default: return "it doesn't run the session now, or (an older MOSS) hasn't opened it yet";
  }
}

function sessionOf(stream: unknown): string | undefined {
  return typeof stream === "string" && stream.startsWith(PREFIX) && stream.length > PREFIX.length ? stream.slice(PREFIX.length) : undefined;
}

/** What a copy adds to a record that isn't the record (lane D's host: `late`, and `copiedFrom` on every copy). */
const IGNORED = new Set(["late", "copiedFrom"]);

/** A grant and its copy are the same record (a copy is `session_grant_copied`, with where it came from and no card):
 *  compared by their key alone. */
const GRANT_TYPES = new Set(["session_grant", "session_grant_copied"]);
function grantKeyOf(r: unknown): string | undefined {
  const x = r as { type?: unknown; event?: { type?: unknown; key?: unknown } } | null;
  if (x === null || typeof x !== "object" || x.type !== "driver" || typeof x.event !== "object" || x.event === null) return undefined;
  return GRANT_TYPES.has(x.event.type as string) && typeof x.event.key === "string" ? x.event.key : undefined;
}

/** The same record, whatever its `late` and `copiedFrom` marks, and a grant the same as its copy. */
export function sameRecord(a: unknown, b: unknown): boolean {
  const ga = grantKeyOf(a);
  const gb = grantKeyOf(b);
  if (ga !== undefined || gb !== undefined) {
    if (ga !== gb) return false;
    const rest = (r: unknown) => {
      const { event: _e, ...o } = r as Record<string, unknown>;
      return o;
    };
    return sameFields(rest(a), rest(b));
  }
  return sameFields(a, b);
}

function sameFields(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => !IGNORED.has(k) && (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => !IGNORED.has(k) && (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => sameRecord((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
