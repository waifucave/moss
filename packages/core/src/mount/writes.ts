// WRITES AROUND A COMMAND (lane XC's engine slice 3): what the driver does for a Bash command that runs here.
//   * BEFORE (its PreToolUse, where a card may take as long as the person does): for each other computer whose live
//     folder the session has, the folders the command names there (`grant-folders.ts`), each asked with `tree.grant`;
//     the holder's `read_only` / `not_granted` answers mean "no grant". The grants are settled for exactly this call
//     (the session, the tool-use id and the very command text): the runtime's per-command callback takes them.
//   * AFTER (its PostToolUse): the command's grants let go (`tree.ungrant`), and the notes: refused changes, the
//     holder's reason for a grant it refused, and (macOS) why a write the sandbox refused under `home/<Computer>/` had
//     no grant asked for it.
//   * A BACKGROUND JOB (lane MR2): when the command's result says processes it started live on as background task(s)
//     (the runtime's own two anchored forms, `backgroundTaskIds`), its grants are NOT let go at PostToolUse: they stay
//     live under the same key until the last of those tasks ends. The id read from the result is a CLAIM (the result
//     carries the command's own output): the grants are renewed (`tree.renew`, before the holder's 15-minute cap) only
//     while that id is in the session's live task set as the driver reports it (`tasksNow`), and an id that isn't in
//     the set at the first report after the command is let go then. A made-up id keeps the grant at most to the
//     holder's own cap. A renewal that fails stops for that grant, and at its expiry the bot is told in one sentence
//     why (`manager.tell` through `tell`): an older holder (`not_found`, it serves no `tree.renew`), a refusal, or the
//     holder out of reach.
//   * A WINDOWS BACKGROUND JOB (lane MR4): the core's own shell tool runs it (`fence/win-shell-tools.ts`, ids `win_bg_<hex>`), not
//     the runtime, so no runtime task names it. The tool tells `jobStarted` (before the job's own spawn takes the grants
//     settled for its command) and `jobEnded` (the job's own end: exit, TaskStop, an abort, the fence growing): the
//     command's grants stay live under the same key while a job it started lives, renewed as above, and are let go at
//     the job's end. The result's text is never read for it.
//   * The session's level changing, or the session ending: every grant of it let go, background ones too.
// ON only with the mount switch AND the pinned runtime at 0.0.101+ (`mount/engine-wiring.ts`); off: `on()` false,
// nothing is asked and nothing granted. A grant reaches the point's writes only at 0.0.102+ (`MOUNT_WRITES_RUNTIME_MIN`,
// `command-sandbox.ts`; below it read-only and the bot told). The note still reports refused changes.
import { posix } from "node:path";
import type { Os, TurnOrigin } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { grantFolders, namedPaths } from "./grant-folders";
import { EngineGrants, RefusedChanges, type HeldGrant } from "./grants";
import { mountTrace, mountTraceOn } from "./trace";

/** For the holder's card on a grant: what started the turn, and the gate asked again after the person's answer. */
export interface GrantAsk {
  origin?: TurnOrigin;
  afterAnswer?: () => Promise<void>;
}

/** How long before a held grant's expiry it is renewed, and the longest wait between two renewals. */
export const RENEW_BEFORE_MS = 5 * 60_000;
export const RENEW_EVERY_MS = 10 * 60_000;
/** A holder still starting (`busy`) is asked again after this. */
export const RENEW_BUSY_RETRY_MS = 30_000;

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const REAL_TIMERS: Timers = {
  set: (fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t; },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface MountWritesDeps {
  os: Os;
  /** Whether writes through a live folder may be granted at all now. */
  on: () => boolean;
  /** The computers whose live folder `session` has now (`SessionMounts.folders`). */
  folders: (session: string) => readonly string[];
  /** Whether a tree path is an existing folder on its computer (the holder's stat). */
  isFolder: (session: string, treePath: string) => Promise<boolean>;
  /** `tree.grant` on the holder, for `session`'s `command` and its folders there (one card for them all): a grant per
   *  folder let, or the holder's refusal. */
  grant: (session: string, computer: string, folders: readonly string[], command: string, signal: AbortSignal, ask?: GrantAsk) => Promise<{ grants: { grant: string; folder: string; expiresAt: number }[] }>;
  ungrant: (computer: string, grant: string) => Promise<void>;
  /** `tree.renew` on the holder the grant came from, for `session`: the new expiry. An older holder throws `not_found`. */
  renew?: (session: string, computer: string, grant: string) => Promise<{ expiresAt: number }>;
  /** A line for the bot, beside its next command's result (`MountManager.tell`). */
  tell?: (session: string, line: string) => void;
  now: () => number;
  /** Tests: the renewal timers (otherwise unref'd `setTimeout`). */
  timers?: Timers;
  log?: (line: string) => void;
}

/** A command's grants kept for its background task(s). */
interface BackgroundHold {
  session: string;
  key: string;
  /** The task ids its result named that may still run. */
  tasks: Set<string>;
  /** The Windows background jobs its command started that still live (the core's own; their end is `jobEnded`). */
  jobs: Set<string>;
  /** Those seen in the session's live task set. */
  confirmed: Set<string>;
  /** Grants whose renewal failed: never asked again; the bot told at their expiry. */
  failed: Set<string>;
  timer?: unknown;
  notes: unknown[];
}

const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
/** `run_in_background`: the whole result is the runtime's, starting so. */
const STARTED = new RegExp(`^background task (${UUID}) started\\noutput_file: `);
/** Processes a command left running: the runtime's note, the result's last line (a failed command's `[exit N]` may follow). */
const LEFT = new RegExp(`(?:^|\\n)Processes this command started are still running\\. They are background task (${UUID})(?: \\(output_file: [^\\n]*\\))?; task_stop stops them\\.(?: Note: [^\\n]*)?(?:\\n\\[exit -?\\d+\\])?\\s*$`);

/** Whether a command that ended left processes running (the runtime's note on its result). */
export const leftRunning = (result: unknown): boolean => typeof result === "string" && LEFT.test(result);

/** The background task ids a Bash result names in the runtime's own two forms, else none. */
export function backgroundTaskIds(result: unknown): string[] {
  if (typeof result !== "string") return [];
  const out: string[] = [];
  const s = STARTED.exec(result)?.[1];
  if (s !== undefined) out.push(s);
  const l = LEFT.exec(result)?.[1];
  if (l !== undefined && !out.includes(l)) out.push(l);
  return out;
}

/** A holder's words, safe in one line. */
const clip = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().replace(/[.;:,]+$/, "").slice(0, 300);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The bot's one sentence for a tree.grant the holder refused (part 1). */
export function grantRefusedLine(computer: string, folders: readonly string[], why: string): string {
  return `${computer} gave this command no write access to ${folders.join(", ")}: ${clip(why)}.`;
}

/** The bot's one sentence when a held grant's renewal failed and it ended at the holder's cap. */
export function renewEndedLine(computer: string, folder: string, task: string | undefined, why: "older" | "refused" | "offline"): string {
  const job = task === undefined ? "this background job" : `background task ${task}`;
  const head = `${computer}'s write access to ${folder} for ${job} ended after 15 min`;
  switch (why) {
    case "older": return `${head}; ${computer} runs an older MOSS that can't extend it.`;
    case "refused": return `${head}; ${computer} didn't extend it (its level or the link to it changed since).`;
    case "offline": return `${head}; ${computer} couldn't be reached to extend it.`;
  }
}

/** The bot's one sentence (macOS) for a write the sandbox refused under `home/<computer>/` when no grant was asked. */
export function noGrantAskedLine(computer: string, path: string): string {
  const dir = posix.dirname(path);
  const folder = dir === "home" || dir === "." ? path : dir;
  return `The sandbox refused a write to ${path}: this command didn't name ${folder} as a word of its own, so no write access on ${computer} was asked for; name the folder as an argument (${folder}/…, not behind a variable), or use Write.`;
}

/** The tree path of the first write the sandbox refused under `home/<computer>/`, from the result's
 *  `<sandbox_violations>` block (macOS), or none. */
export function refusedWriteUnder(result: unknown, computer: string): string | undefined {
  if (typeof result !== "string") return undefined;
  const block = /<sandbox_violations>\n([\s\S]*?)\n<\/sandbox_violations>/.exec(result)?.[1];
  if (block === undefined) return undefined;
  const at = new RegExp(`/(home/${escapeRe(computer)}(?:/[^\\n]*)?)$`);
  for (const line of block.split("\n").slice(0, 64)) {
    if (!/\bdeny\(\d+\) file-write[\w-]* \//.test(line)) continue;
    const m = at.exec(line.trimEnd());
    if (m !== null) return m[1]!.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 300);
  }
  return undefined;
}

/** Bounded per-key records (a command whose end never came leaves one at most this long). */
const KEYED_MAX = 256;
const SEEN_MAX = 256;

export class MountWrites {
  readonly grants: EngineGrants;
  readonly refused = new RefusedChanges();
  readonly #timers: Timers;
  /** Background holds, by the command's key. */
  readonly #holds = new Map<string, BackgroundHold>();
  /** The session's live task set at the driver's last report, and every id seen live since (bounded). */
  readonly #live = new Map<string, Set<string>>();
  readonly #seen = new Map<string, Set<string>>();
  /** What waits for a key's grants to be let go (the macOS write lock, Linux's link). */
  readonly #waiters = new Map<string, (() => void)[]>();
  /** Windows background jobs running, by id: the session and the key of the command that started each. */
  readonly #jobs = new Map<string, { session: string; key: string }>();
  /** Per key: the computers a grant was asked of, and the holder's refusals said as sentences. */
  readonly #asked = new Map<string, Set<string>>();
  readonly #refusals = new Map<string, string[]>();
  constructor(private readonly d: MountWritesDeps) {
    this.grants = new EngineGrants(d.now);
    this.#timers = d.timers ?? REAL_TIMERS;
  }

  /** Before a command that runs here (never throws: what isn't granted is simply not writable). */
  async before(s: { session: string; scratch: string; toolUseId: string; command: string; signal: AbortSignal } & GrantAsk): Promise<void> {
    if (!this.d.on()) return;
    const computers = this.d.folders(s.session);
    if (computers.length === 0) return;
    // Measured only (the trace seam): the command's paths read, the folders found, the grant calls, as durations.
    const t0 = mountTraceOn ? performance.now() : 0;
    let foldersMs = 0, grantMs = 0, asked = 0;
    const named = namedPaths(s.command, { computers, scratch: s.scratch, os: this.d.os });
    const key = EngineGrants.key(s.session, s.toolUseId, s.command);
    const t1 = mountTraceOn ? performance.now() : 0;
    const held: HeldGrant[] = [];
    for (const [computer, paths] of named) {
      const f0 = mountTraceOn ? performance.now() : 0;
      const folders = await grantFolders(computer, paths, (p) => this.d.isFolder(s.session, p));
      if (mountTraceOn) foldersMs += performance.now() - f0;
      if (folders.length === 0) continue;
      keyed(this.#asked, key, () => new Set<string>()).add(computer);
      const g0 = mountTraceOn ? performance.now() : 0;
      asked++;
      // One call, one card, for all of this command's folders on that computer.
      try {
        const ask: GrantAsk = { ...(s.origin === undefined ? {} : { origin: s.origin }), ...(s.afterAnswer === undefined ? {} : { afterAnswer: s.afterAnswer }) };
        const r = await this.d.grant(s.session, computer, folders, s.command, s.signal, ask);
        // Only what was asked: a folder the holder names that wasn't is never kept.
        for (const g of r.grants) if (folders.includes(g.folder)) held.push({ id: g.grant, session: s.session, computer, folder: g.folder, expiresAt: g.expiresAt });
      } catch (err) {
        // `read_only`, `not_granted`, a refusal: no grant (the command still runs; its changes there are refused). The
        // holder's reason goes with the command's result, except for a read-only command (nothing to write) or a
        // call cancelled with the turn.
        if (!(err instanceof ContractError)) this.d.log?.(`mount: a write grant on ${computer} failed: ${err instanceof Error ? err.message : String(err)}`);
        const reason = err instanceof ContractError ? (err.detail as { reason?: unknown } | undefined)?.reason : undefined;
        if (err instanceof ContractError && reason !== "read_only" && err.code !== "cancelled") {
          keyed(this.#refusals, key, () => [] as string[]).push(grantRefusedLine(computer, folders, err.message));
        }
      }
      if (mountTraceOn) grantMs += performance.now() - g0;
    }
    if (mountTraceOn) mountTrace(`split commandGrants: named ${(t1 - t0).toFixed(3)}, folders ${foldersMs.toFixed(3)}, grants ${grantMs.toFixed(3)}, asked ${asked}, total ${(performance.now() - t0).toFixed(3)}`);
    this.grants.settle(key, held);
  }

  /** The runtime's per-command callback: the grants settled for exactly this call, live from now (under the same key,
   *  so the command's end, `after`, lets them go whether they were taken or not). A retry of the same call takes none:
   *  they were taken by its first spawn. */
  take(session: string, toolUseId: string | undefined, command: string): HeldGrant[] {
    if (toolUseId === undefined) return [];
    const key = EngineGrants.key(session, toolUseId, command);
    return this.grants.take(key, key);
  }

  /** Windows (the core's own shell tools, which see no tool-use id): the grants settled for `command` of `session`,
   *  live from now under the same key, which is returned (the call's end, `after`, lets them go). */
  takeFor(session: string, command: string): string | undefined {
    const key = this.grants.settledKey(session, command);
    if (key === undefined) return undefined;
    this.grants.take(key, key);
    return key;
  }

  /** `fn` once this call's grants are let go (the command's end, its background tasks' end, the session's); false,
   *  and `fn` not kept, when it holds none now (the caller acts at once). */
  whenReleased(session: string, toolUseId: string | undefined, command: string, fn: () => void): boolean {
    if (toolUseId === undefined) return false;
    const key = EngineGrants.key(session, toolUseId, command);
    if (!this.grants.has(key)) return false;
    // Never capped: each one is a command's write lock or link, let go only here.
    const ws = this.#waiters.get(key) ?? [];
    ws.push(fn);
    this.#waiters.set(key, ws);
    return true;
  }

  /** After a command (its PostToolUse, the foreground's end): its grants let go, unless its result names background
   *  task(s) it left running (then kept for them, below); the notes, once: refused changes, the holder's reasons for
   *  grants it refused, and why a sandbox-refused write under a live folder had no grant asked. */
  async after(s: { session: string; toolUseId: string; command: string; result?: unknown }): Promise<string | undefined> {
    const key = EngineGrants.key(s.session, s.toolUseId, s.command);
    const ids = this.grants.liveOf(key).length > 0 ? backgroundTaskIds(s.result) : [];
    const jobs = [...this.#jobs].filter(([, j]) => j.key === key).map(([id]) => id);
    if (!((ids.length > 0 || jobs.length > 0) && this.grants.has(key) && this.#hold(s.session, key, ids, jobs))) await this.#release(key);
    const lines: string[] = [];
    const refused = this.refused.take(s.session);
    if (refused !== undefined) lines.push(refused);
    lines.push(...(this.#refusals.get(key) ?? []));
    this.#refusals.delete(key);
    const asked = this.#asked.get(key);
    this.#asked.delete(key);
    if (this.d.on()) {
      for (const computer of this.d.folders(s.session)) {
        if (asked?.has(computer) === true) continue;
        const path = refusedWriteUnder(s.result, computer);
        if (path !== undefined) { lines.push(noGrantAskedLine(computer, path)); break; }
      }
    }
    return lines.length > 0 ? lines.join("\n") : undefined;
  }

  /** The session's runtime's background tasks running now (the driver, at every start and end, and 0 when it
   *  closes): a held command's task no longer in it has ended, and one never seen in it is taken as not running. */
  tasksNow(session: string, live: readonly string[]): void {
    const now = new Set(live);
    this.#live.set(session, now);
    const seen = this.#seen.get(session) ?? new Set<string>();
    for (const t of now) { seen.delete(t); seen.add(t); }
    while (seen.size > SEEN_MAX) seen.delete(seen.values().next().value!);
    this.#seen.set(session, seen);
    for (const h of [...this.#holds.values()]) {
      if (h.session !== session) continue;
      for (const t of [...h.tasks]) {
        if (now.has(t)) h.confirmed.add(t);
        else h.tasks.delete(t);
      }
      if (h.tasks.size === 0 && h.jobs.size === 0) void this.#letGo(h);
    }
  }

  /** A Windows background job is about to start for `command` of `session` (before its own spawn takes the grants settled
   *  for that command): remembered, so the command's end keeps those grants while it lives. Nothing without grants. */
  jobStarted(session: string, id: string, command: string): void {
    if (!this.d.on()) return;
    const key = this.grants.settledKey(session, command);
    if (key === undefined) return;
    this.#jobs.set(id, { session, key });
    while (this.#jobs.size > KEYED_MAX) this.#jobs.delete(this.#jobs.keys().next().value!);
  }

  /** That job ended (its exit, a stop, an abort): the grants it kept let go once it was the last thing keeping them. */
  async jobEnded(session: string, id: string): Promise<void> {
    const j = this.#jobs.get(id);
    if (j === undefined || j.session !== session) return;
    this.#jobs.delete(id);
    const h = this.#holds.get(j.key);
    if (h === undefined) return;
    h.jobs.delete(id);
    if (h.tasks.size === 0 && h.jobs.size === 0) await this.#letGo(h);
  }

  /** The session's level changed, or it ended: every grant of it let go. */
  async dropSession(session: string): Promise<void> {
    for (const h of [...this.#holds.values()]) if (h.session === session) this.#forget(h);
    for (const [id, j] of [...this.#jobs]) if (j.session === session) this.#jobs.delete(id);
    const gone = this.grants.dropSession(session);
    for (const k of [...this.#waiters.keys()]) if (k.startsWith(`${session}\0`)) this.#wake(k);
    for (const m of [this.#asked, this.#refusals]) for (const k of [...m.keys()]) if (k.startsWith(`${session}\0`)) m.delete(k);
    this.#live.delete(session);
    this.#seen.delete(session);
    await this.#ungrant(gone);
  }

  /** Background tasks held (tests). */
  get held(): number {
    return this.#holds.size;
  }

  /** Keeps `key`'s grants for these tasks and jobs: true when one may still run (a task in the live set now, or not seen
   *  yet; a job its own end hasn't come for). */
  #hold(session: string, key: string, ids: readonly string[], jobs: readonly string[]): boolean {
    const live = this.#live.get(session), seen = this.#seen.get(session);
    const h: BackgroundHold = { session, key, tasks: new Set(), jobs: new Set(jobs), confirmed: new Set(), failed: new Set(), notes: [] };
    for (const id of ids) {
      if (live?.has(id) === true) { h.tasks.add(id); h.confirmed.add(id); }
      else if (seen?.has(id) !== true) h.tasks.add(id);
      // Seen live and gone already: it ended before the command's end was heard.
    }
    if (h.tasks.size === 0 && h.jobs.size === 0) return false;
    this.#holds.set(key, h);
    this.d.log?.(`mount: ${session}'s command keeps its write grants for background task ${[...h.tasks, ...h.jobs].join(", ")}`);
    this.#schedule(h);
    return true;
  }

  /** The next renewal: `RENEW_BEFORE_MS` before the soonest expiry still renewed, at most `RENEW_EVERY_MS` away (with
   *  none left to renew, still a look every `RENEW_EVERY_MS`, which lets the hold go once no task it names runs). */
  #schedule(h: BackgroundHold, ms?: number): void {
    if (h.timer !== undefined) this.#timers.clear(h.timer);
    h.timer = undefined;
    const open = this.grants.liveOf(h.key).filter((g) => !h.failed.has(g.id));
    const soonest = open.length === 0 ? Infinity : Math.min(...open.map((g) => g.expiresAt));
    const wait = ms ?? Math.min(RENEW_EVERY_MS, Math.max(0, soonest - this.d.now() - RENEW_BEFORE_MS));
    h.timer = this.#timers.set(() => { h.timer = undefined; void this.#renew(h); }, wait);
  }

  async #renew(h: BackgroundHold): Promise<void> {
    if (this.#holds.get(h.key) !== h) return;
    // Renewed only while a task its result named is in the session's live set, or a Windows job it started lives (its
    // own end lets go); otherwise let go.
    const live = this.#live.get(h.session);
    if (h.jobs.size === 0 && ![...h.tasks].some((t) => h.confirmed.has(t) && live?.has(t) === true)) { await this.#letGo(h); return; }
    let busy = false;
    for (const g of this.grants.liveOf(h.key)) {
      if (h.failed.has(g.id)) continue;
      try {
        if (this.d.renew === undefined) throw new ContractError("not_found", "no tree.renew here");
        const r = await this.d.renew(h.session, g.computer, g.id);
        if (this.#holds.get(h.key) !== h) return;
        // The holder caps it; the engine's own checks (`forChange`, `anyLive`) read the same object.
        g.expiresAt = r.expiresAt;
      } catch (err) {
        if (this.#holds.get(h.key) !== h) return;
        const code = err instanceof ContractError ? err.code : undefined;
        if (code === "busy") { busy = true; continue; }
        h.failed.add(g.id);
        const why = code === "not_found" ? "older" : code === "refused" ? "refused" : "offline";
        this.d.log?.(`mount: renewing a write grant on ${g.computer} for ${h.session} failed (${code ?? "error"}); it ends at its expiry`);
        const task = [...h.tasks][0] ?? [...h.jobs][0];
        h.notes.push(this.#timers.set(() => {
          if (this.#holds.get(h.key) !== h) return;
          this.d.tell?.(h.session, renewEndedLine(g.computer, g.folder, task, why));
        }, Math.max(0, g.expiresAt - this.d.now())));
      }
    }
    this.#schedule(h, busy ? RENEW_BUSY_RETRY_MS : undefined);
  }

  /** A held command's last task ended: its grants let go. */
  async #letGo(h: BackgroundHold): Promise<void> {
    if (this.#holds.get(h.key) !== h) return;
    this.#forget(h);
    await this.#release(h.key);
  }

  #forget(h: BackgroundHold): void {
    if (h.timer !== undefined) this.#timers.clear(h.timer);
    for (const n of h.notes) this.#timers.clear(n);
    h.timer = undefined;
    h.notes = [];
    this.#holds.delete(h.key);
  }

  async #release(key: string): Promise<void> {
    const gone = this.grants.release(key);
    this.#wake(key);
    await this.#ungrant(gone);
  }

  #wake(key: string): void {
    const ws = this.#waiters.get(key);
    this.#waiters.delete(key);
    for (const w of ws ?? []) { try { w(); } catch { /* a waiter never fails a release */ } }
  }

  async #ungrant(gs: readonly HeldGrant[]): Promise<void> {
    await Promise.all(gs.map((g) => this.d.ungrant(g.computer, g.id).catch(() => { /* it expires on the holder anyway */ })));
  }
}

/** `m`'s entry for `key`, made when missing; the oldest entry goes past `KEYED_MAX`. */
function keyed<V>(m: Map<string, V>, key: string, make: () => V): V {
  let v = m.get(key);
  if (v === undefined) {
    v = make();
    m.set(key, v);
    while (m.size > KEYED_MAX) m.delete(m.keys().next().value!);
  }
  return v;
}
