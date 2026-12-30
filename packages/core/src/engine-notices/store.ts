// The engine's notices: what the engine has to tell the person that is neither a card to answer nor a chat message
// (a command from another computer left more in a folder than MOSS could check; two relays are on). A source calls
// `add` next to its log line; the person's own windows list, mark seen and dismiss them (`notices.*`, rpc.ts), and
// `notice_changed` tells them live.
//
// * One list, the newest `NOTICES_MAX`, in `<home>/notices.json` (inside the home's default write-deny, so no bot, tool or
//   plugin writes it), so notices survive a restart. A file that can't be read is an empty list, said once in the log;
//   a write that fails never fails the source.
// * The same notice said again (same `kind`, same where) is the same notice: its count goes up, its time moves, it is
//   unseen again and its sentence is the newest one. Never a flood.
// * Dismiss removes; the same thing said later is a new notice. Seen keeps it in the list.
// * A condition (`stand`) is said once for as long as it lasts, dismissed or not, a restart included; `ended` takes it away.
// * Every sentence and every `where` is cleaned and cut here: the sources are the engine's own, but a computer's name
//   and a folder come from another computer.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { EngineNotice, NOTICES_MAX } from "@waifucave/moss-protocol";
import { toldOf } from "@waifucave/moss-plugin-sdk/told";

/** `<MOSS home>/notices.json`. */
export function noticesPath(home: string): string {
  return join(home, "notices.json");
}

/** What a source says: its kind, the sentence, and where it is about. */
export interface NoticeInput {
  /** A short stable string per source (`peer-folder-unchecked`, `two-relays`). */
  kind: string;
  /** A plain sentence for the person (never JSON, never more than one path). */
  text: string;
  where?: { computer?: string; folder?: string; file?: string; bot?: string };
  /** A bot's warning: `text` is its few words, `said` the sentence under them (`bots/warnings.ts`). */
  warning?: EngineNotice["warning"];
  said?: string;
}

/** What a notice of a condition is about, and when it is over by itself. */
export interface Standing { of: string; until?: number }

export interface EngineNoticeStoreOptions {
  home: string;
  now?: () => number;
  /** Told of every change: the notices now as they are, or (`gone`) the ones removed as they were. */
  emit?: (change: { notices: EngineNotice[]; gone: boolean }) => void;
  log?: (line: string) => void;
  /** Kept at most (the newest); default `NOTICES_MAX`. */
  max?: number;
  /** Of one kind from one computer, the newest this many are kept apart; older ones fold into a count on the oldest kept. */
  perComputer?: number;
  /** A burst writes the file and tells the apps at most this often (a trailing write follows); 0 for every change at once. */
  minIntervalMs?: number;
}

/** Kinds that say a condition which holds until it ends (two relays are on), not an event that happened: the cap never
 *  evicts one for the sake of per-event notices. */
export const STANDING_KINDS: ReadonlySet<string> = new Set(["two-relays", "windows-local-ports"]);

const stays = (n: EngineNotice): boolean => STANDING_KINDS.has(n.kind) || n.warning !== undefined;

const KIND = /^[a-z][a-z0-9._-]*$/;
// Control, zero-width and bidirectional marks become a space: they draw nothing and could pad or reorder words.
const UNSHOWN = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\u2800\u3164\ufeff]+/g;

function clean(s: unknown, max: number): string {
  if (typeof s !== "string") return "";
  const words = s.replace(UNSHOWN, " ").replace(/\s+/g, " ").trim();
  const chars = [...words];
  return chars.length > max ? chars.slice(0, max).join("").trimEnd() : words;
}

/** A notice's words by their keys, for the app that shows it. Read from the whole sentence: the English one that goes with them can be cut. */
function told(input: NoticeInput): Pick<EngineNotice, "told"> {
  const of = (words: string | undefined) => {
    const t = toldOf(clean(words, 4_000), input.warning);
    return t?.names === undefined ? t : { ...t, names: Object.fromEntries(Object.entries(t.names).map(([k, v]) => [k, clean(v, 400)])) };
  };
  const text = of(input.text), said = of(input.said);
  return text === undefined && said === undefined ? {} : { told: { ...(text === undefined ? {} : { text }), ...(said === undefined ? {} : { said }) } };
}

/** A folder as a notice shows it. The confirmation card uses the full path from the unchecked list. */
export const noticeFolderName = (path: string): string => clean(path, 300);

function whereOf(w: NoticeInput["where"]): EngineNotice["where"] {
  if (w === undefined) return undefined;
  const out: NonNullable<EngineNotice["where"]> = {};
  const computer = clean(w.computer, 200);
  const folder = noticeFolderName(w.folder ?? "");
  const bot = clean(w.bot, 128);
  const file = clean(w.file, 300);
  if (computer !== "") out.computer = computer;
  if (folder !== "") out.folder = folder;
  if (file !== "") out.file = file;
  if (bot !== "") out.bot = bot;
  return Object.keys(out).length === 0 ? undefined : out;
}

/** What makes two notices the same one. */
function keyOf(kind: string, where: EngineNotice["where"]): string {
  return JSON.stringify([kind, where?.computer ?? "", where?.folder ?? "", where?.file ?? "", where?.bot ?? ""]);
}

export class EngineNoticeStore {
  readonly #path: string;
  readonly #now: () => number;
  readonly #emit: ((change: { notices: EngineNotice[]; gone: boolean }) => void) | undefined;
  readonly #log: (line: string) => void;
  readonly #max: number;
  readonly #perComputer: number;
  readonly #minMs: number;
  /** Newest first. */
  #list: EngineNotice[] = [];
  /** The conditions that last, by kind. */
  #standing = new Map<string, Standing>();

  constructor(o: EngineNoticeStoreOptions) {
    this.#path = noticesPath(o.home);
    this.#now = o.now ?? Date.now;
    this.#emit = o.emit;
    this.#log = o.log ?? (() => {});
    this.#max = Math.max(1, Math.min(o.max ?? NOTICES_MAX, NOTICES_MAX));
    this.#perComputer = Math.max(1, o.perComputer ?? 10);
    this.#minMs = o.minIntervalMs ?? 500;
    this.#load();
  }

  #load(): void {
    let text: string;
    try {
      text = readFileSync(this.#path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") this.#log("[notices] the notices file couldn't be read; starting with none");
      return;
    }
    try {
      const raw = JSON.parse(text) as { notices?: unknown; standing?: unknown; told?: Record<string, unknown> };
      for (const [kind, s] of Object.entries((raw?.standing ?? {}) as Record<string, Partial<Standing> | null>)) {
        if (KIND.test(kind) && typeof s?.of === "string") this.#standing.set(kind, { of: s.of, ...(typeof s.until === "number" ? { until: s.until } : {}) });
      }
      const items = Array.isArray(raw?.notices) ? raw.notices : [];
      const kept: EngineNotice[] = [];
      const keys = new Set<string>();
      for (const item of items) {
        const p = EngineNotice.safeParse(item);
        if (!p.success) continue;
        const key = keyOf(p.data.kind, p.data.where);
        if (keys.has(key)) continue;
        keys.add(key);
        // An older engine kept no keys: they are read from the sentence.
        const known = EngineNotice.shape.told.safeParse(raw.told?.[p.data.id]).data;
        kept.push({ ...p.data, ...(known === undefined ? told(p.data) : { told: known }) });
      }
      this.#list = kept.sort((a, b) => b.at - a.at);
      this.#trim();
    } catch {
      this.#log("[notices] the notices file didn't parse; starting with none");
    }
  }

  #write(): void {
    if (this.#closed) return;
    try {
      mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
      const tmp = `${this.#path}.${process.pid}.tmp`;
      // Beside the notices, which an older engine reads by the shape it knows.
      const keys = this.#list.flatMap((n) => (n.told === undefined ? [] : [[n.id, n.told]]));
      writeFileSync(tmp, `${JSON.stringify({ v: 1, notices: this.#list.map(({ told: _keys, ...n }) => n), ...(keys.length === 0 ? {} : { told: Object.fromEntries(keys) }), ...(this.#standing.size === 0 ? {} : { standing: Object.fromEntries(this.#standing) }) })}\n`, { mode: 0o600 });
      renameSync(tmp, this.#path);
    } catch (e) {
      this.#log(`[notices] the notices couldn't be saved: ${(e as Error).message}`);
    }
  }

  /** What changed since the last flush: notices now as they are, and ones removed as they were. */
  #pendingChanged = new Map<string, EngineNotice>();
  #pendingGone = new Map<string, EngineNotice>();
  #dirty = false;
  #lastFlush = Number.NEGATIVE_INFINITY;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The engine stopped (`close`): the notices stay in memory and are still told, none is written to its home. */
  #closed = false;

  /** Queues a change: the file and the apps hear it now, or, under a burst, once a short interval has passed. */
  #changed(changed: readonly EngineNotice[], gone: readonly EngineNotice[]): void {
    if (changed.length === 0 && gone.length === 0) return;
    for (const n of changed) { this.#pendingChanged.set(n.id, n); this.#pendingGone.delete(n.id); }
    for (const n of gone) { this.#pendingChanged.delete(n.id); this.#pendingGone.set(n.id, this.#pendingGone.get(n.id) ?? n); }
    this.#dirty = true;
    const wait = this.#minMs - (performance.now() - this.#lastFlush);
    if (wait <= 0) return this.flush();
    if (this.#timer === undefined) {
      this.#timer = setTimeout(() => this.flush(), wait);
      (this.#timer as { unref?: () => void }).unref?.();
    }
  }

  /** The engine's stop: what is pending is written now, and nothing after it (a notice added later stays in memory). */
  close(): void {
    this.flush();
    this.#closed = true;
  }

  /** Writes the file and tells the apps what changed, now (the daemon calls it at its end). */
  flush(): void {
    if (this.#timer !== undefined) { clearTimeout(this.#timer); this.#timer = undefined; }
    if (!this.#dirty) return;
    this.#dirty = false;
    this.#lastFlush = performance.now();
    const changed = [...this.#pendingChanged.values()].map((n) => this.#list.find((x) => x.id === n.id) ?? n);
    const gone = [...this.#pendingGone.values()];
    this.#pendingChanged.clear();
    this.#pendingGone.clear();
    this.#write();
    if (this.#emit === undefined) return;
    if (changed.length > 0) try { this.#emit({ notices: changed, gone: false }); } catch { /* a listener never fails a source */ }
    if (gone.length > 0) try { this.#emit({ notices: gone, gone: true }); } catch { /* a listener never fails a source */ }
  }

  /** Adds a notice, or says an existing one again. Returns it, or undefined when its kind or sentence is unusable. */
  add(input: NoticeInput): EngineNotice | undefined {
    const kind = typeof input.kind === "string" ? input.kind : "";
    const text = clean(input.text, 400);
    if (!KIND.test(kind) || kind.length > 64 || text === "") return undefined;
    const where = whereOf(input.where);
    const said = clean(input.said, 500);
    const more = { ...(input.warning === undefined ? {} : { warning: input.warning }), ...(said === "" ? {} : { said }), ...told(input) };
    const now = this.#now();
    const key = keyOf(kind, where);
    const at = this.#list.findIndex((n) => keyOf(n.kind, n.where) === key);
    let notice: EngineNotice;
    if (at >= 0) {
      const { told: _keys, ...old } = this.#list[at]!;
      notice = { ...old, ...more, text, at: Math.max(now, old.at), count: old.count + 1, seen: false };
      this.#list.splice(at, 1);
    } else {
      notice = { id: `n-${randomUUID().slice(0, 12)}`, kind, text, ...(where === undefined ? {} : { where }), first: now, at: now, count: 1, seen: false, ...more };
    }
    this.#list.unshift(notice);
    const dropped = [...this.#foldComputer(notice), ...this.#trim()];
    this.#changed([notice], dropped);
    return notice;
  }

  /** A condition that holds: a notice at its beginning. Said again while it lasts, only its words follow, and only where it still stands. */
  stand(input: NoticeInput, s: Standing): void {
    const before = this.#standing.get(input.kind);
    this.#standing.set(input.kind, s);
    if (before?.of !== s.of) {
      this.drop(input.kind);
      this.add(input);
      return;
    }
    const text = clean(input.text, 400), said = clean(input.said, 500), old = this.#list.find((n) => n.kind === input.kind);
    if (old !== undefined && text !== "" && (old.text !== text || (old.said ?? "") !== said)) {
      const { said: _said, told: _keys, ...rest } = old, now: EngineNotice = { ...rest, text, ...(said === "" ? {} : { said }), ...told(input) };
      this.#list = this.#list.map((n) => (n === old ? now : n));
      this.#changed([now], []);
    } else if (before?.until !== s.until) this.#save();
  }

  /** Includes dismissed conditions, which stay quiet until their source settles them. */
  countStanding(prefix: string): number {
    let count = 0;
    for (const kind of this.#standing.keys()) if (kind.startsWith(prefix)) count++;
    return count;
  }

  stands(kind: string): Standing | undefined { return this.#standing.get(kind); }

  /** Takes the notices of a kind away. */
  drop(kind: string): boolean {
    const gone = this.#list.filter((n) => n.kind === kind);
    if (gone.length === 0) return false;
    this.#list = this.#list.filter((n) => n.kind !== kind);
    this.#changed([], gone);
    return true;
  }

  /** A condition is over: its notice goes, and the next time it is said anew. */
  ended(kind: string): void {
    if (this.#standing.delete(kind) && !this.drop(kind)) this.#save();
  }

  /** Ends the conditions whose time has passed; the next time one is over, if any. */
  endPassed(now: number): number | undefined {
    let next: number | undefined;
    for (const [kind, { until }] of [...this.#standing]) {
      if (until === undefined) continue;
      if (until <= now) this.ended(kind); else next = Math.min(next ?? until, until);
    }
    return next;
  }

  /** The conditions alone changed: written with the next change of the list, or now. */
  #save(): void { if (!this.#dirty) this.#write(); }

  /** Cuts the list to the cap. Dismissed ones are already gone; of the rest the oldest seen goes first, then the oldest
   *  per-event notice, and a standing notice only when nothing else is left to drop. Returns the removed ones. */
  #trim(): EngineNotice[] {
    const removed: EngineNotice[] = [];
    while (this.#list.length > this.#max) {
      const oldest = (pick: (n: EngineNotice) => boolean) => { for (let i = this.#list.length - 1; i >= 0; i--) if (pick(this.#list[i]!)) return i; return -1; };
      let i = oldest((n) => !stays(n) && n.seen);
      if (i < 0) i = oldest((n) => !stays(n));
      if (i < 0) i = this.#list.length - 1;
      removed.push(...this.#list.splice(i, 1));
    }
    return removed;
  }

  /** One computer's notices of one kind: the newest `perComputer` stay apart, the older ones are removed and counted on the oldest
   *  kept (`more`), so one computer can never fill the list. Returns the removed ones as they were. */
  #foldComputer(added: EngineNotice): EngineNotice[] {
    const same = (n: EngineNotice) => n.kind === added.kind && (n.where?.computer ?? "") === (added.where?.computer ?? "");
    const group = this.#list.filter(same);
    if (group.length <= this.#perComputer) return [];
    const kept = group.slice(0, this.#perComputer);
    const removed = group.slice(this.#perComputer);
    const oldest = kept[kept.length - 1]!;
    const folded = { ...oldest, more: (oldest.more ?? 0) + removed.reduce((n, r) => n + 1 + (r.more ?? 0), 0), seen: oldest.seen && removed.every((r) => r.seen) };
    this.#list = this.#list.filter((n) => !removed.includes(n)).map((n) => (n === oldest ? folded : n));
    this.#pendingChanged.set(folded.id, folded);
    return removed;
  }

  list(): { notices: EngineNotice[]; unseen: number } {
    return { notices: this.#list.map((n) => ({ ...n })), unseen: this.#list.filter((n) => !n.seen).length };
  }

  /** Marks one notice seen, or every one (`id` undefined). How many changed. */
  seen(id?: string): number {
    const changed = this.#list.filter((n) => !n.seen && (id === undefined || n.id === id));
    if (changed.length === 0) return 0;
    this.#list = this.#list.map((n) => (changed.includes(n) ? { ...n, seen: true } : n));
    this.#changed(this.#list.filter((n) => changed.some((c) => c.id === n.id)), []);
    return changed.length;
  }

  /** Removes one notice, or every one (`id` undefined). How many were removed. */
  dismiss(id?: string): number {
    const gone = this.#list.filter((n) => id === undefined || n.id === id);
    if (gone.length === 0) return 0;
    this.#list = this.#list.filter((n) => !gone.includes(n));
    this.#changed([], gone);
    return gone.length;
  }
}
