// The routine engine (spec §7). Owner: lane D. It reads this computer's routine files, keeps them live, fires their
// triggers, and runs each fire in a side thread of the routine's bot (`BotService.runSideThread`), whose short result
// goes to the bot's main conversation on the computer running it as a notification it writes up (the host forwards
// it there, wherever that is), on the model its file names when it names one.
//
// * **Live:** the files are read at start, on every change the folder watch sees, and once a minute besides. A new,
//   changed or deleted file takes effect at once. A file without an id gets one written into it.
// * **Once per fire:** only this computer fires its own files. Two files here with one id: the first by path runs, the
//   rest are `duplicate` and paused (the user is asked; lane H's synced list adds other computers' copies).
// * **Time zones:** a schedule runs in the routine's zone, else the user's (zone.ts), never the computer's.
// * **Missed runs:** each schedule remembers its last fire. At start (and on a wake), the fires missed while the
//   computer was off run once now (`missed: run-once`, the default) or are recorded `missed` (`skip`).
// * **Levels** (§7 "Each routine has its own approval level"): a routine runs at its computer's level unless its file
//   sets one. A level at or below the computer's applies at once. One above it waits for the user's OK on a sealed
//   change card (`routine-level`); the OK is bound to the file's hash, its bot, its place and this computer, so any
//   edit, a move or a copy (to another bot or another name) drops it back to the computer's level until a new OK. A webhook routine's card says anyone with the URL can start it.
// * **Webhooks:** the key lives in the credential store (`routine-webhook:<id>`), never in the file, and a payload
//   reaches the bot labelled as untrusted outside content. A payload the forwarder held while this computer was off
//   is a missed run, and the missed-run rule decides.
// * **States** (`RoutineView.state`): `bot-removed` while its bot isn't installed, `paused` while its file says so (a
//   routine carried over from an earlier install waits for review, §12), `duplicate`, `waiting-for-ok`, else `active`.
// * Runs are kept per routine in `<home>/transcripts/routines/runs/<id>.ndjson`, newest last; the engine's own state
//   (last fires, last runs) in `<home>/transcripts/routines/state.json`; the OKs with the core's settings, in the fenced
//   set (`<home>/settings/routine-oks.json`), so a bot can't approve its own raise.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, closeSync, constants, existsSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, watch, writeFileSync, writeSync, type FSWatcher } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { isAnyPluginId, levelAbove, pluginIdFromSegment, type Level, type RoutineRunView, type RoutineView } from "@waifucave/moss-protocol";
import type { ApprovalBroker } from "../contracts/approval-broker";
import type { Clock, TimerHandle } from "../contracts/clock";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import { getOrCreateSecret, type SecretStore } from "../contracts/secret-store";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";
import { botSegment, transcriptsDir } from "../sessions/ids";
import type { SideThreadRun } from "../bots/service";
import type { RoutineOffline } from "../local-model/offline";
import { settingsDir } from "../bots/gate";
import { readOwnFile } from "../bots/own-file";
import { mintRoutineId, onceOf, parseRoutine, patchRoutine, serializeRoutine, withRan, routineFileName, routineHash, triggerSummary, withId, withPaused, ROUTINE_FILE_MAX_BYTES, type RoutineFile, type RoutinePatch, type RoutineTrigger } from "./file";
import { firesBetween, nextRunInZone } from "./zone";
import { callsText, howMany, withCall, type WaitingCalls } from "./calls";
import { ENDING_WORDS } from "./ending";
import { fixedSchedule, onceAt } from "./once";
import { durationWords, timeWords } from "../clock/time-words";
import { isLate, untrusted, WEBHOOK_LATE_MS } from "../../../../plugins/moss/plugins/trigger-webhook/src/webhook";
import { nameInLine } from "../approvals/title-name";

/** How a routine runs at a level, in its card's sentence. */
const LEVEL_RUNS: Record<Level, string> = {
  "read-only": "only reading", ask: "and ask before everything", "ask-risky": "and ask only before risky actions", "accept-edits": "and change files without asking", automatic: "fully automatic",
};

export { untrusted, WEBHOOK_LATE_MS };

/** How late a schedule's fire may be and still run as if on time. Past it (the computer slept through the slot), the
 *  routine's `missed:` rule decides, and the one fire is not repeated for each slot missed. The same five minutes as
 *  `WEBHOOK_LATE_MS`, which a late webhook delivery is judged by. */
export const SCHEDULE_LATE_MS = 5 * 60_000;

/** The longest a timer is set for; a later fire is re-armed when it comes due. */
const MAX_TIMER_MS = 24 * 60 * 60 * 1000;
export const RESCAN_MS = 60_000;
/** The largest webhook payload a run gets. */
export const WEBHOOK_PAYLOAD_MAX_BYTES = 256 * 1024;
export const RUNS_KEPT = 500;
/** How far back "lately" goes, and after how many runs in a row that brought nothing its bot is asked what to do with it. */
export const LATELY_MS = 30 * 24 * 3_600_000;
export const QUIET_ASKS = 5;
/** How many one-time routines that ran are remembered, with their runs. */
export const ONCE_KEPT = 200;
/** What a bot or the user is told when webhook triggers can't work here (no active webhook trigger or ingress in the
 *  registry: in this build the forwarder, the default ingress, is parked). */
export const WEBHOOKS_UNAVAILABLE = "Webhook triggers aren't available in this build";
/** The note a routine file's webhook trigger lists with while they aren't (a file from an earlier build). */
export const WEBHOOK_NOT_AVAILABLE_NOTE = "not available in this build: it doesn't run from a webhook, and its key is kept";
/** How long a run delivery's id is remembered: longer than an ingress holds a delivery (the forwarder's 7 days). */
export const DELIVERIES_KEPT_MS = 8 * 24 * 60 * 60 * 1000;
export const DELIVERIES_KEPT_MAX = 50_000;

/** Replaces a file's text without writing through a link a bot put at its name: a new temporary file, created
 *  exclusively and not following a link, renamed over the name (review minor). */
function replaceFile(path: string, text: string): void {
  const tmp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, path);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* best effort */ }
    throw err;
  }
}

/** A routine's edit under a new name, with no moment in which two files hold its id: the new text replaces the file
 *  under its old name (atomically, `replaceFile`), then that one file is renamed to the new name, refused if a file is
 *  there. Stopped between the two (a crash: `between` throws in the test), the one file has the new text under the old
 *  name, and the next edit or scan carries on from it. */
export function moveRoutineFile(from: string, to: string, text: string, between: () => void = () => {}): void {
  if (existsSync(to)) throw new ContractError("conflict", `${basename(to)} is another file in the bot's routines; choose another name`);
  replaceFile(from, text);
  between();
  // A hard link refuses a name that is taken (EEXIST: never over a file that appeared there meanwhile), then the old name
  // goes. Stopped between the two, both names are the same file: the next scan keeps the new name (dropLeftoverLink).
  try {
    linkSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new ContractError("conflict", `${basename(to)} appeared meanwhile; the routine keeps its old file name`);
    throw err;
  }
  unlinkSync(from);
}

/** A rename stopped between its link and its unlink (moveRoutineFile) leaves one file under two names in one bot's folder,
 *  which a routine read refuses (a file with two links is never read as a bot's own). Before the folder is read: two
 *  `.md` names in it that are one file, no other link to it, whose routine's name gives one of the two names: the other
 *  name goes. Returns the names dropped. */
export function dropLeftoverLinks(folder: string): string[] {
  const byFile = new Map<string, string[]>();
  for (const name of readdirSync(folder).filter((n) => n.endsWith(".md"))) {
    try {
      const st = lstatSync(join(folder, name));
      if (!st.isFile() || st.nlink !== 2) continue;
      const key = `${st.dev}:${st.ino}`;
      byFile.set(key, [...(byFile.get(key) ?? []), name]);
    } catch { /* gone meanwhile */ }
  }
  const dropped: string[] = [];
  for (const names of byFile.values()) {
    if (names.length !== 2) continue;
    const text = readFileSync(join(folder, names[0]!), "utf8").slice(0, ROUTINE_FILE_MAX_BYTES);
    const parsed = parseRoutine(text, basename(names[0]!, ".md"), true);
    if (!parsed.ok) continue;
    const wanted = `${routineFileName(parsed.routine.name)}.md`;
    const drop = names[0] === wanted ? names[1] : names[1] === wanted ? names[0] : undefined;
    if (drop === undefined) continue;
    unlinkSync(join(folder, drop));
    dropped.push(drop);
  }
  return dropped;
}

/** Whether two names are one file (a case-only rename on a case-insensitive disk). */
function sameFile(a: string, b: string): boolean {
  try {
    const x = lstatSync(a);
    const y = lstatSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

export function routinesDir(home: string): string {
  return join(home, "routines");
}

export function routineFilePath(home: string, bot: string, name: string): string {
  return join(routinesDir(home), botSegment(bot), `${name}.md`);
}

export interface RoutineEngineOptions {
  home: string;
  /** This computer's name. */
  computer: string;
  clock: Clock;
  bots: {
    has(id: string): boolean;
    runSideThread(id: string, run: SideThreadRun): Promise<RoutineRunView>;
    /** A note of MOSS's in the bot's conversation, which starts no turn (a routine it paused). */
    note?(id: string, label: string, text: string): Promise<void>;
    onEvent?(fn: (event: { type: string }) => void): Unsubscribe;
  };
  /** This computer's approval level (lane J's registry). */
  computerLevel(): Level;
  /** The user's time zone (an account setting); `UTC` until there is one. */
  userTimeZone?(): string;
  /** Shows the raise's card (lane C's broker); without it a raised level never applies. */
  approvals?: Pick<ApprovalBroker, "request">;
  secrets?: Pick<SecretStore, "get" | "set" | "delete">;
  /** Where the forwarder takes webhooks (lane I): `<base>/<routine>` is a routine's URL. */
  webhookBase?: string;
  /** Lane B's plugin triggers (`triggers` point): arms another type for a routine, and disarms it. */
  pluginTriggers?: {
    arm(type: string, routine: string, fields: Record<string, unknown>): Promise<void>;
    disarm(type: string, routine: string): Promise<void>;
    /** A schedule or a webhook, which this engine keeps itself: an enabled routine here uses that type, or no longer does. The plugin that adds the
     *  type runs only while one does; no fire waits for it. */
    uses?(type: string, routine: string, on: boolean): void;
    /** The types a bot may name in `Routine`, with their fields as the plugin describes them; whether one can work; and what one says of itself, armed. */
    offered?(): { type: string; title: string; fields?: Record<string, unknown> }[];
    check?(type: string, fields: Record<string, unknown>): Promise<{ summary?: string; says?: string }>;
    onSaid?(fn: (routine: string, said: { summary?: string; why?: string }) => void): () => void;
  };
  /** Watches the folder for changes; tests turn it off and call `rescan`. */
  watchFiles?: boolean;
  /** The folder its files are in and the one its state and runs are kept in, inside the MOSS home; a bot's routines' own when left out. */
  places?: { files: string; state: string };
  /** Why a file that reads as a routine isn't one of these; undefined: it is. */
  refuse?(routine: RoutineFile): string | undefined;
  /** A file's level only ever lowers its runs' (the coding routines): one above the computer's waits for no OK, and none can be given. */
  levelOnlyLowers?: true;
  /** Hears that a routine's time came while its run was going (`passedOver`). */
  passed?(id: string): void;
  /** Tells the engine when the computer wakes from sleep: it calls `onWake` then, and `start` subscribes to it (the
   *  boot-clock `watchSleep`). Absent: nothing tells it, and a late timer is still caught by `SCHEDULE_LATE_MS`. */
  watchSleep?(onWake: () => void): Unsubscribe;
  /** Registers a webhook routine with the `webhook.ingress` plugins (webhooks.ts) and gives back its URL. */
  /** The plugins whose active `triggers` entry has this type: the ones that may fire it (`fire`). */
  triggerOwners?(type: string): string[];
  /** Registers a webhook routine with its ingress (its trigger's named one, else the first), giving its URL. */
  registerWebhook?(id: string, key: string, ingress?: string): Promise<string>;
  /** Whether webhook triggers can work here, read at each use (the registry's active webhook trigger and ingress).
   *  Absent: they can. While they can't, no key is minted and nothing is registered, and a routine file's webhook
   *  trigger lists with a note (its stored key is left alone). */
  webhooksAvailable?(): boolean;
  /** What a run does with no internet (`local-model/offline.ts`): what a routine without a choice of its own does, whether its model can't be reached now,
   *  and a call when it can again. Absent: a run is started whatever. */
  internet?: {
    rule(): RoutineOffline;
    /** Whether the local model can run it. */
    local(): boolean;
    none(bot: string, model: string | undefined): Promise<boolean>;
    whenBack(bot: string, model: string | undefined, fn: () => void): void;
  };
  /** Whether a routine its bot made by itself may run now (`bots/own-work.ts`: its switch, the plan): when not, that time is passed over. */
  mayRunOwn?(bot: string, model: string | undefined): Promise<boolean>;
  /** A word for why none of a bot's own routines run now, while its switch is off. */
  ownOff?(bot: string): string | undefined;
  warn?: (message: string) => void;
}

/** A time the engine keeps that no file says (a bot's looks and its first words, `bots/own-work.ts`): on the routines' clock, armed again after a sleep, and
 *  one whose moment passed while this environment was away is never made up. It isn't among the bot's routines. */
export interface KeptTime {
  /** When it is due next; undefined: not again. */
  next(now: number): number | undefined;
  due(): Promise<void>;
}

interface Loaded {
  routine: RoutineFile;
  bot: string;
  path: string;
  hash: string;
  state: RoutineView["state"];
  /** The level its runs get now. */
  level: Level;
  timers: TimerHandle[];
  nextRunAt?: number;
}

interface EngineState {
  /** By routine and trigger key: the last fire. */
  fires: Record<string, number>;
  lastRunAt: Record<string, number>;
  /** The webhook deliveries already run, `<ingress plugin>:<delivery id>` to when (review S1): kept for
   *  `DELIVERIES_KEPT_MS`, longer than an ingress holds one, and at most `DELIVERIES_KEPT_MAX`, oldest first out. */
  deliveries?: Record<string, number>;
  /** The routines whose webhook key the user has been shown (`routine.webhookKey` shows it once). */
  keysShown?: Record<string, number>;
  /** The routines whose run waits for the connection, by id, with why it was to run: one run each, however often it was due meanwhile. */
  waiting?: Record<string, { why: string; extra?: string }>;
  /** What came for a routine while its run was going (`calls.ts`): the run after it has them. */
  calls?: Record<string, WaitingCalls>;
  /** The one-time routines that ran, by id, the latest last: their files are gone, and their runs stay readable. */
  done?: Record<string, { bot: string; name: string; at: number }>;
  /** Why MOSS paused a routine (a plugin's trigger over `PLUGIN_FIRES_PER_HOUR`), by id, while its file says paused. */
  pausedWhy?: Record<string, string>;
}

/** The most runs a plugin's triggers may start for one routine in any hour; the next fire pauses it (each run is a
 *  paid bot turn, and a bot-built trigger with a bug fires in a loop). A constant, not a setting. */
export const PLUGIN_FIRES_PER_HOUR = 30;
const PLUGIN_FIRES_WINDOW_MS = 3_600_000;

interface RoutineOk {
  hash: string;
  computer: string;
  /** The bot and the file the user said yes to (review B1): the same text moved or copied to another bot, or to
   *  another file, needs its own OK. */
  bot: string;
  /** Its path inside the routines folder, `<bot>/<name>.md`. */
  file: string;
  level: Level;
  cardId?: string;
}

const triggerKey = (id: string, i: number) => `${id}#${i}`;
const isEnded = (outcome: RoutineRunView["outcome"]) => outcome !== "running";

export class RoutineEngine {
  readonly #o: RoutineEngineOptions;
  readonly #loaded = new Map<string, Loaded>();
  readonly #running = new Set<string>();
  readonly #times = new Map<string, { time: KeptTime; timer?: TimerHandle }>();
  /** Fires that came while a routine's run was going, by id: counted on that run, never a record each. */
  readonly #skippedWhileRunning = new Map<string, { count: number; why: string }>();
  /** When a plugin's trigger started each routine's runs in the last hour. */
  readonly #pluginFires = new Map<string, number[]>();
  /** How many calls the run that is going began with, where they were more than one. */
  readonly #together = new Map<string, number>();
  #callsSaved = 0;
  /** What a plugin's trigger says of itself for a routine here: in words, or why it doesn't work. */
  readonly #triggerSaid = new Map<string, { summary?: string; why?: string }>();
  #offSaid: (() => void) | undefined;
  readonly #asking = new Set<string>();
  readonly #changes = new Listeners<{ bot?: string }>();
  #state: EngineState;
  #watcher: FSWatcher | undefined;
  #rescan: TimerHandle | undefined;
  #debounce: TimerHandle | undefined;
  #offBots: Unsubscribe | undefined;
  #offSleep: Unsubscribe | undefined;
  #started = false;

  constructor(opts: RoutineEngineOptions) {
    this.#o = opts;
    const saved = readJson(this.#stateFile()) as Partial<EngineState> | undefined;
    const deliveries = saved?.deliveries !== null && typeof saved?.deliveries === "object" && !Array.isArray(saved.deliveries) ? saved.deliveries : {};
    this.#state = { ...saved, fires: { ...(saved?.fires ?? {}) }, lastRunAt: { ...(saved?.lastRunAt ?? {}) }, deliveries: { ...deliveries }, keysShown: { ...(saved?.keysShown ?? {}) }, pausedWhy: { ...(saved?.pausedWhy ?? {}) }, waiting: { ...(saved?.waiting ?? {}) }, calls: { ...(saved?.calls ?? {}) }, done: { ...(saved?.done ?? {}) } };
  }

  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    mkdirSync(this.#files(), { recursive: true });
    this.#offSaid = this.#o.pluginTriggers?.onSaid?.((routine, said) => {
      this.#triggerSaid.set(routine, said);
      const l = this.#loaded.get(routine);
      if (l !== undefined) this.#changes.emit({ bot: l.bot });
    });
    await this.rescan({ catchUp: true });
    // What waited for the internet when the engine stopped: run now, or when the connection is back.
    for (const [id, owed] of Object.entries(this.#state.waiting ?? {})) {
      const l = this.#loaded.get(id);
      // (A one-time routine that waited is due as it is: the scan above runs it.)
      if (l !== undefined && onceOf(l.routine) !== undefined) continue;
      delete this.#state.waiting![id];
      if (l?.state === "active") void this.#run(l, owed.why, owed.extra);
    }
    // What came during a run the engine's stop cut off: the next run has it.
    for (const id of Object.keys(this.#state.calls ?? {})) this.#callsAfter(id);
    if (this.#o.watchFiles !== false) {
      try {
        this.#watcher = watch(this.#files(), { recursive: true }, () => this.#soon());
      } catch (err) {
        this.#warn(`the routines folder isn't watched (${err instanceof Error ? err.message : String(err)}); it is read once a minute`);
      }
    }
    const tick = () => {
      this.#rescan = this.#o.clock.setTimeout(() => {
        void this.rescan().finally(tick);
      }, RESCAN_MS);
    };
    tick();
    this.#offSleep = this.#o.watchSleep?.(() => void this.wake().catch((err: unknown) => this.#warn(`the routines weren't re-armed after a wake: ${err instanceof Error ? err.message : String(err)}`)));
    this.#offBots = this.#o.bots.onEvent?.((e) => {
      if (e.type === "bot_changed" || e.type === "bot_removed") this.#soon();
    });
  }

  stop(): void {
    this.#watcher?.close();
    if (this.#rescan) this.#o.clock.clearTimeout(this.#rescan);
    if (this.#debounce) this.#o.clock.clearTimeout(this.#debounce);
    this.#offBots?.();
    this.#offSaid?.();
    this.#offSleep?.();
    this.#offSleep = undefined;
    for (const l of this.#loaded.values()) this.#disarm(l);
    for (const id of [...this.#times.keys()]) this.#dropTime(id);
    this.#started = false;
  }

  /** Keeps a time under `id`, in place of the one there. */
  keepTime(id: string, time: KeptTime): void {
    this.#dropTime(id);
    this.#times.set(id, { time });
    this.#armTime(id);
  }
  /** Lets go of the times under `id`. */
  dropTime(id: string): void { this.#dropTime(id); }

  #dropTime(id: string): void {
    const kept = this.#times.get(id);
    if (kept?.timer !== undefined) this.#o.clock.clearTimeout(kept.timer);
    this.#times.delete(id);
  }

  #armTime(id: string): void {
    const kept = this.#times.get(id);
    if (kept === undefined) return;
    if (kept.timer !== undefined) this.#o.clock.clearTimeout(kept.timer);
    const at = kept.time.next(this.#o.clock.now());
    if (at === undefined) { this.#times.delete(id); return; }
    const arm = (): void => {
      const left = Math.max(0, at - this.#o.clock.now());
      kept.timer = this.#o.clock.setTimeout(() => {
        if (this.#times.get(id) !== kept) return;
        if (left > MAX_TIMER_MS) { arm(); return; }
        const late = this.#o.clock.now() - at > SCHEDULE_LATE_MS;
        void (late ? Promise.resolve() : kept.time.due().catch((err: unknown) => this.#warn(`${id} went wrong: ${err instanceof Error ? err.message : String(err)}`)))
          .then(() => { if (this.#times.get(id) === kept) this.#armTime(id); });
      }, Math.min(left, MAX_TIMER_MS));
    };
    arm();
  }

  /** The computer woke from sleep: every routine's schedule is armed again, file changed or not, and a fire missed
   *  meanwhile follows the missed-run rule (one that is under `SCHEDULE_LATE_MS` late runs as on time). */
  async wake(): Promise<void> {
    for (const id of [...this.#times.keys()]) this.#armTime(id);
    await this.rescan({ catchUp: true, wake: true });
  }

  list(bot?: string): RoutineView[] {
    return [...this.#loaded.values()].filter((l) => bot === undefined || l.bot === bot).map((l) => this.#view(l));
  }

  get(id: string): RoutineView | undefined {
    const l = this.#loaded.get(id);
    return l ? this.#view(l) : undefined;
  }

  /** A routine as its file has it. */
  file(id: string): RoutineFile | undefined {
    return this.#loaded.get(id)?.routine;
  }

  /** A schedule as a file keeps it (`once.ts`), in a zone or the person's. */
  fixed(schedule: string, timeZone?: string): string { return fixedSchedule(schedule, this.#o.clock.now(), timeZone ?? this.#o.userTimeZone?.() ?? "UTC"); }

  /** How it did lately: its runs of the last 30 days that ended well, how many brought something, and how many in a row, up to now, brought nothing. */
  lately(id: string): { runs: number; brought: number; quiet: number } {
    const since = this.#o.clock.now() - LATELY_MS, ended = this.#readRuns(id).filter((r) => r.outcome === "done" && r.startedAt >= since);
    const last = ended.findLastIndex((r) => r.nothing !== true);
    return { runs: ended.length, brought: ended.filter((r) => r.nothing !== true).length, quiet: ended.length - 1 - last };
  }

  /** What its bot reads with a report: how that routine did lately, and what else it has. */
  #track(l: Loaded): string {
    const id = l.routine.id, now = this.lately(id), others = this.list(l.bot).filter((r) => r.id !== id && r.state === "active");
    const how = onceOf(l.routine) !== undefined ? "It was a routine that runs once, and is gone from your list." : `In the last 30 days it ran ${now.runs + 1} times and ${now.brought + 1} brought something.`;
    return `${how}${others.length === 0 ? "" : ` You also have running: ${others.slice(0, 10).map((r) => { const o = this.lately(r.id); return `${JSON.stringify(r.name)} (${r.triggers.map((t) => t.summary).join(", ")}${o.runs === 0 ? "" : `; ${o.brought} of ${o.runs} runs brought something`})`; }).join(", ")}${others.length > 10 ? ` and ${others.length - 10} more` : ""}. Remove with Routine what you made yourself and nobody needs any more.`}`;
  }

  /** Whether a run of it is going on. */
  running(id: string): boolean {
    return this.#running.has(id);
  }

  /** How often its time has come since its run began, which started nothing. */
  passedOver(id: string): number {
    return this.#skippedWhileRunning.get(id)?.count ?? 0;
  }

  /** A run that began before the engine last stopped and isn't over: no other starts until it is, and then it is in the list as any run. */
  adopt(id: string, run: Promise<RoutineRunView>): void {
    if (this.#running.has(id)) return;
    this.#running.add(id);
    void run.then((r) => this.#ended(id, r), (err: unknown) => this.#warn(`${id}'s run wasn't recorded: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => { this.#running.delete(id); this.#skippedWhileRunning.delete(id); this.#callsAfter(id); });
  }

  /** Takes a routine away, its file and its list of runs. */
  async remove(id: string): Promise<void> {
    const l = this.#must(id);
    rmSync(l.path, { force: true });
    await this.rescan();
    rmSync(this.#runsFile(id), { force: true });
  }

  /** A routine's runs, newest first. */
  runs(id: string, opts: { before?: number; limit?: number } = {}): { runs: RoutineRunView[]; next?: number } {
    const all = this.#readRuns(id).reverse();
    const start = opts.before ?? 0;
    const limit = opts.limit ?? 50;
    const page = all.slice(start, start + limit);
    return { runs: page, ...(start + limit < all.length ? { next: start + limit } : {}) };
  }

  watch(fn: (change: { bot?: string }) => void): Unsubscribe {
    return this.#changes.add(fn);
  }

  /** `routine.runNow`: runs it now; resolves with the side thread's id as the run starts. */
  async runNow(id: string): Promise<string> {
    const l = this.#must(id);
    if (l.state !== "active") throw new ContractError("refused", `the routine ${id} is ${l.state}`);
    return new Promise((resolve, reject) => {
      void this.#run(l, "the user", undefined, resolve).then((run) => {
        if (run.outcome === "skipped" || run.outcome === "missed") reject(new ContractError("refused", run.summary ?? "the run was skipped"));
      }, reject);
    });
  }

  /** The person saw it (opened it, ran it by hand): from now on its runs are as those of any routine. */
  async seen(id: string): Promise<void> {
    const l = this.#loaded.get(id);
    if (l?.routine.unasked === true && l.state !== "duplicate") await this.edit(id, l.bot, { unasked: null });
  }

  /** A routine of the bot with its instructions as its file has them now (`routine.get`, the person's edit view). */
  read(id: string, bot: string): { routine: RoutineView; instructions: string } {
    const l = this.#loaded.get(id);
    if (!l || l.bot !== bot) throw new ContractError("not_found", `no routine ${id} of this bot on this environment`);
    const read = readOwnFile(this.#o.home, l.path, { maxBytes: ROUTINE_FILE_MAX_BYTES, whole: true });
    if (!read.ok) throw new ContractError("refused", `${basename(l.path)} can't be read (${read.why})`);
    const parsed = parseRoutine(read.data.toString("utf8"), basename(l.path, ".md"), true);
    if (!parsed.ok) throw new ContractError("invalid", `${basename(l.path)} doesn't read: ${parsed.reason}`);
    if (parsed.routine.id !== id) throw new ContractError("conflict", `${basename(l.path)} now holds another routine (${parsed.routine.id}); list the routines again`);
    return { routine: this.#view(l), instructions: parsed.routine.body };
  }

  /** The person's own new routine (`routine.create`, §7): its file in the bot's folder, written as the `Routine` tool writes one, then loaded. As there, a
   *  run begins as a copy of the conversation. A name another routine of the bot has is refused, and no file is written over. */
  async create(bot: string, made: { name: string; schedule: string; instructions: string; model?: string; effort?: string; offline?: RoutineOffline }): Promise<RoutineView> {
    if (!this.#o.bots.has(bot)) throw new ContractError("not_found", `no bot ${bot} on this environment`);
    const name = made.name.trim(), body = made.instructions.trim();
    if (name === "") throw new ContractError("invalid", "a routine needs a name");
    if (body === "") throw new ContractError("invalid", "a routine needs its instructions");
    let spec: string;
    try { spec = this.fixed(made.schedule.trim()); }
    catch (err) { throw new ContractError("invalid", `the schedule doesn't read: ${err instanceof Error ? err.message : String(err)}`); }
    const taken = [...this.#loaded.values()].find((o) => o.bot === bot && o.routine.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (taken) throw new ContractError("conflict", `the bot has a routine named ${taken.routine.name} already`);
    const id = mintRoutineId(), model = made.model?.trim(), effort = made.effort?.trim();
    const text = serializeRoutine({
      id, name, missed: "run-once", body, chat: true, triggers: [{ type: "schedule", spec }],
      ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(made.offline === undefined ? {} : { offline: made.offline }),
    });
    const read = parseRoutine(text, name);
    if (!read.ok) throw new ContractError("invalid", read.reason);
    // Two names may make one file name ("Café" and "Caf"): the next free one.
    const file = routineFileName(name);
    for (let n = 1; ; n++) {
      const path = routineFilePath(this.#o.home, bot, n === 1 ? file : `${file}-${n}`);
      await mkdir(dirname(path), { recursive: true });
      try { await writeFile(path, text, { flag: "wx" }); break; }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST" || n >= 100) throw err; }
    }
    await this.rescan();
    const view = this.get(id);
    if (!view) throw new ContractError("failed", "the routine was written, but didn't load; look at it in the list");
    return view;
  }

  /** The user's edit (`routine.edit`, §7): that routine's own file, read again from disk (the file is the truth: a hand
   *  edit since the last scan is what is patched, and the last write wins), rewritten as the `Routine` tool writes it,
   *  then loaded again. A new name renames the file inside the bot's own folder, never over another file; a name
   *  another routine of the bot has is refused. A routine of another bot is not found through this bot. */
  async edit(id: string, bot: string, patch: RoutinePatch): Promise<RoutineView> {
    const l = this.#loaded.get(id);
    if (!l || l.bot !== bot) throw new ContractError("not_found", `no routine ${id} of this bot on this environment`);
    if (l.state === "duplicate") throw new ContractError("refused", `the routine ${id} has a copy with the same id here; choose one first`);
    const read = readOwnFile(this.#o.home, l.path, { maxBytes: ROUTINE_FILE_MAX_BYTES, whole: true });
    if (!read.ok) throw new ContractError("refused", read.why === "too-large" ? `${basename(l.path)} is too large to edit` : `${basename(l.path)} can't be edited (${read.why})`);
    const fileName = basename(l.path, ".md");
    if (patch.schedule !== undefined) {
      try { patch = { ...patch, schedule: fixedSchedule(patch.schedule, this.#o.clock.now(), this.#timeZone(l.routine)) }; }
      catch (err) { throw new ContractError("invalid", `the schedule doesn't read: ${err instanceof Error ? err.message : String(err)}`); }
    }
    const out = patchRoutine(read.data.toString("utf8"), fileName, patch);
    if (!out.ok) throw new ContractError("invalid", out.reason);
    if (out.routine.id !== id) throw new ContractError("conflict", `${basename(l.path)} now holds another routine (${out.routine.id}); list the routines again`);
    const folder = dirname(l.path);
    let path = l.path;
    if (patch.name !== undefined) {
      const wanted = out.routine.name.toLocaleLowerCase();
      const taken = [...this.#loaded.values()].find((o) => o.bot === bot && o.routine.id !== id && o.routine.name.toLocaleLowerCase() === wanted);
      if (taken) throw new ContractError("conflict", `the bot has a routine named ${taken.routine.name} already`);
      const next = join(folder, `${routineFileName(out.routine.name)}.md`);
      if (dirname(next) !== folder) throw new ContractError("invalid", "a routine's file stays in its bot's folder");
      if (next !== l.path && existsSync(next) && !sameFile(next, l.path)) throw new ContractError("conflict", `${basename(next)} is another file in the bot's routines; choose another name`);
      path = next;
    }
    if (path === l.path || sameFile(path, l.path)) replaceFile(l.path, out.text);
    else moveRoutineFile(l.path, path, out.text);
    await this.rescan();
    const view = this.get(id);
    if (!view) throw new ContractError("not_found", `the routine ${id} didn't load again after the edit`);
    return view;
  }

  /** The routine's webhook URL and key, minting the key the first time, or a new one with `rotate` (the old one stops
   *  working once the ingress has the new key's hash). The `Routine` tool hands back the URL only. */
  async webhook(id: string, opts: { rotate?: boolean } = {}): Promise<{ url: string; key: string }> {
    const l = this.#must(id);
    const trigger = l.routine.triggers.find((t): t is Extract<RoutineTrigger, { type: "webhook" }> => t.type === "webhook");
    if (trigger === undefined) throw new ContractError("invalid", `the routine ${id} has no webhook trigger`);
    // Before a key is minted or stored: nothing is made for a trigger that can't work.
    if (!this.webhooksAvailable()) throw new ContractError("refused", `${WEBHOOKS_UNAVAILABLE}, so ${id} has no webhook URL`);
    if (!this.#o.secrets) throw new ContractError("refused", "no credential store holds webhook keys here");
    const ref = { owner: { kind: "core" as const }, name: `routine-webhook:${id}` };
    const fresh = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    let key: string;
    if (opts.rotate) { key = fresh(); await this.#o.secrets.set(ref, key); }
    else key = (await getOrCreateSecret(this.#o.secrets, ref, fresh)).value.reveal(); // one key even from two processes at once
    const url = this.#o.registerWebhook === undefined
      ? `${(this.#o.webhookBase ?? "https://hooks.waifucave.com").replace(/\/+$/, "")}/${id}`
      : await this.#o.registerWebhook(id, key, trigger.ingress);
    return { url, key };
  }

  /** `routine.webhookKey`, the user's only: the key is shown once; after that only a new one (`rotate`) is shown. */
  async revealWebhookKey(id: string, opts: { rotate?: boolean } = {}): Promise<{ url: string; key: string }> {
    const shown = (this.#state.keysShown ??= {});
    if (shown[id] !== undefined && !opts.rotate) throw new ContractError("refused", `the key of ${id} was shown once already; ask for a new one (rotate) to see a key again`);
    const out = await this.webhook(id, opts);
    shown[id] = this.#o.clock.now();
    this.#saveState();
    return out;
  }

  /** Whether webhook triggers can work here now (`EngineOptions.webhooksAvailable`). */
  webhooksAvailable(): boolean {
    return this.#o.webhooksAvailable?.() ?? true;
  }

  /** The routines here with a webhook trigger, each with the ingress its trigger names (the ingress registers each,
   *  and again when the name changes). */
  webhookRoutines(): { id: string; ingress?: string }[] {
    const out: { id: string; ingress?: string }[] = [];
    // None while webhook triggers can't work: nothing to register, and no retry or warning for one.
    if (!this.webhooksAvailable()) return out;
    for (const [key, l] of this.#loaded) {
      if (key.includes("@") || l.state !== "active") continue;
      const t = l.routine.triggers.find((x): x is Extract<RoutineTrigger, { type: "webhook" }> => x.type === "webhook");
      if (t !== undefined) out.push({ id: key, ...(t.ingress === undefined ? {} : { ingress: t.ingress }) });
    }
    return out;
  }

  /** A delivery an ingress plugin took (its service checked the key's hash): run once per delivery id, with the
   *  missed-run rule for one held while this computer was away. */
  async deliverWebhook(d: { ingress: string; id: string; routine: string; receivedAt: number; body: string; contentType?: string }): Promise<"accepted" | "refused" | "missed" | "duplicate"> {
    // Never while webhook triggers can't work here, whatever an ingress still holds (not only because none is chosen).
    if (!this.webhooksAvailable()) return "refused";
    const l = this.#loaded.get(d.routine);
    if (!l || l.state !== "active" || !l.routine.triggers.some((t) => t.type === "webhook")) return "refused";
    const seen = (this.#state.deliveries ??= {});
    const key = `${d.ingress}:${d.id}`;
    if (seen[key] !== undefined) return "duplicate";
    const now = this.#o.clock.now();
    seen[key] = now;
    const kept = Object.entries(seen).filter(([, at]) => now - at <= DELIVERIES_KEPT_MS).sort((a, b) => a[1] - b[1]).slice(-DELIVERIES_KEPT_MAX);
    if (kept.length !== Object.keys(seen).length) this.#state.deliveries = Object.fromEntries(kept);
    this.#saveState();
    if (isLate(d.receivedAt, this.#o.clock.now()) && l.routine.missed === "skip") {
      this.#record(l, { outcome: "missed", summary: "A webhook that arrived while this environment was away; the routine skips missed runs." });
      return "missed";
    }
    const body = Buffer.byteLength(d.body) > WEBHOOK_PAYLOAD_MAX_BYTES ? `${Buffer.from(d.body).subarray(0, WEBHOOK_PAYLOAD_MAX_BYTES).toString("utf8")}\n[cut at ${WEBHOOK_PAYLOAD_MAX_BYTES} bytes]` : d.body;
    void this.#run(l, "a webhook", untrusted("a webhook", body, d.contentType));
    return "accepted";
  }

  /** A webhook arrived for a routine here (lane I's forwarder, through the `webhook.ingress` point). */
  async receiveWebhook(w: { routine: string; key: string; body: string; contentType?: string; receivedAt?: number }): Promise<"accepted" | "refused" | "missed"> {
    if (!this.webhooksAvailable()) return "refused";
    const l = this.#loaded.get(w.routine);
    if (!l || !l.routine.triggers.some((t) => t.type === "webhook") || !this.#o.secrets) return "refused";
    const stored = (await this.#o.secrets.get({ owner: { kind: "core" }, name: `routine-webhook:${w.routine}` }))?.value.reveal();
    if (stored === undefined || !sameKey(stored, w.key)) return "refused";
    if (l.state !== "active") return "refused";
    const late = w.receivedAt !== undefined && isLate(w.receivedAt, this.#o.clock.now());
    if (late && l.routine.missed === "skip") {
      this.#record(l, { outcome: "missed", summary: "A webhook that arrived while this environment was off; the routine skips missed runs." });
      return "missed";
    }
    const body = Buffer.byteLength(w.body) > WEBHOOK_PAYLOAD_MAX_BYTES ? `${Buffer.from(w.body).subarray(0, WEBHOOK_PAYLOAD_MAX_BYTES).toString("utf8")}\n[cut at ${WEBHOOK_PAYLOAD_MAX_BYTES} bytes]` : w.body;
    void this.#run(l, "a webhook", untrusted("a webhook", body, w.contentType));
    return "accepted";
  }

  /** A plugin trigger fired (lane B's API, for the plugin that armed it). */
  /** A plugin's trigger fired a routine. Only a plugin that contributes that trigger type (an active `triggers`
   *  entry, `triggerOwners`) fires it; the bundled schedule and webhook types are the core's own, never fired so. */
  async fire(id: string, type: string, from: { pluginId: string; name?: string }, payload?: string, o: { detach?: boolean } = {}): Promise<void> {
    if (type === "schedule" || type === "webhook") throw new ContractError("refused", `${type} triggers are the core's own; no plugin fires them`);
    const owners = this.#o.triggerOwners?.(type) ?? [];
    if (!owners.includes(from.pluginId)) throw new ContractError("refused", `${from.pluginId} doesn't contribute the ${type} trigger, so it can't fire it`);
    const l = this.#must(id);
    if (!l.routine.triggers.some((t) => t.type === type)) throw new ContractError("refused", `the routine ${id} has no ${type} trigger`);
    if (l.state === "paused") throw new ContractError("refused", `the routine ${l.routine.name} is paused${this.#state.pausedWhy?.[id] ? ` (${this.#state.pausedWhy[id]})` : ""}; it runs again once the user resumes it`);
    if (l.state !== "active") return;
    // At most PLUGIN_FIRES_PER_HOUR runs started by plugin triggers in any hour; the next pauses the routine. A fire
    // while a run is going starts none, so it isn't counted: one with nothing to say is noted on that run, the others wait, and the one run they start counts.
    const who = (from.name ?? "").trim() || from.pluginId;
    if (!this.#running.has(id) && !this.#mayFire(l, who)) {
      throw new ContractError("refused", `the routine ${l.routine.name} is paused: ${who} started it ${PLUGIN_FIRES_PER_HOUR} times in an hour; it runs again once the user resumes it`);
    }
    const run = this.#run(l, `its ${type} trigger`, payload === undefined ? undefined : untrusted(`the ${type} trigger`, payload), undefined, false, who);
    // `detach`: the plugin's call answers once the run has started (a run is a whole turn); its refusals come before.
    if (o.detach !== true) await run;
  }

  /** MOSS pauses a routine (a plugin's trigger over its hourly cap): `paused: true` in its file, as a user would write
   *  it, so the user's ordinary resume (taking it out) resumes it; the why shows in the list until then; one note in the
   *  bot's conversation. */
  #pauseForFires(l: Loaded, why: string): void {
    const id = l.routine.id;
    if (this.#state.pausedWhy?.[id] !== undefined) return;
    (this.#state.pausedWhy ??= {})[id] = why;
    if (this.#state.calls?.[id] !== undefined) delete this.#state.calls[id];
    this.#saveState();
    this.#disarm(l);
    l.state = "paused";
    try {
      const read = readOwnFile(this.#o.home, l.path, { maxBytes: ROUTINE_FILE_MAX_BYTES, whole: true });
      if (read.ok) {
        const text = withPaused(read.data.toString("utf8"));
        replaceFile(l.path, text);
        l.hash = routineHash(text);
        l.routine = { ...l.routine, paused: true };
      }
    } catch (err) {
      this.#warn(`${l.path} couldn't be marked paused: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.#warn(`${id}: ${why}`);
    this.#changes.emit({ bot: l.bot });
    void this.#o.bots.note?.(l.bot, "Routine paused", `${why}: the routine "${l.routine.name}" won't run until you resume it (take \`paused: true\` out of its file).`)
      .catch((err: unknown) => this.#warn(`${id}'s pause note didn't reach ${l.bot}: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** The bot pauses one the person set, whose purpose is gone, outside the person's own turn: they read in the conversation that it did, and why. */
  async pauseFor(id: string, bot: string, why: string): Promise<RoutineView> {
    const { name } = await this.edit(id, bot, { paused: true });
    (this.#state.pausedWhy ??= {})[id] = why.slice(0, 300);
    this.#saveState();
    this.#changes.emit({ bot });
    await this.#o.bots.note?.(bot, "Routine paused", `Paused the routine "${name}": ${why}`);
    return this.get(id)!;
  }

  /** The triggers plugins add that a bot may give a routine, and whether one can work, asked before its file is written. */
  triggersOffered(): { type: string; title: string; fields?: Record<string, unknown> }[] { return this.#o.pluginTriggers?.offered?.() ?? []; }
  async checkTrigger(type: string, fields: Record<string, unknown>): Promise<{ summary?: string; says?: string }> { return await this.#o.pluginTriggers?.check?.(type, fields) ?? {}; }

  /** Reads every file again. With `catchUp`, missed fires follow the missed-run rule. */
  async rescan(opts: { catchUp?: boolean; wake?: boolean } = {}): Promise<void> {
    const found = this.#readFiles();
    const seen = new Set<string>();
    const changedBots = new Set<string>();
    for (const f of found) {
      if (seen.has(f.routine.id)) {
        const dup: Loaded = { ...f, state: "duplicate", level: this.#o.computerLevel(), timers: [] };
        const key = `${f.routine.id}@${f.path}`;
        if (!this.#loaded.has(key)) this.#warn(`${f.path} has the id ${f.routine.id}, which another routine file here has; it is paused until the user chooses one`);
        this.#loaded.set(key, dup);
        continue;
      }
      seen.add(f.routine.id);
      const before = this.#loaded.get(f.routine.id);
      if (before && before.hash === f.hash && before.path === f.path && before.state === this.#stateOf(f) && before.level === this.#levelOf(f)) {
        if (opts.wake === true && before.state === "active") await this.#arm(before, true, true);
        continue;
      }
      if (before) this.#disarm(before);
      const l: Loaded = { ...f, state: this.#stateOf(f), level: this.#levelOf(f), timers: [] };
      // The user resumed a routine MOSS paused (took `paused` out of its file): the why goes, and the hour's count.
      if (!f.routine.paused && this.#state.pausedWhy?.[f.routine.id] !== undefined) {
        delete this.#state.pausedWhy[f.routine.id];
        this.#pluginFires.delete(f.routine.id);
        this.#saveState();
      }
      this.#loaded.set(f.routine.id, l);
      // (Paused, it hears of nothing that came before.)
      if (l.state !== "active") this.#dropCalls(l.routine.id);
      changedBots.add(l.bot);
      if (l.state === "waiting-for-ok") void this.#askForRaise(l);
      if (l.state === "active") await this.#arm(l, opts.catchUp === true || before === undefined);
    }
    for (const [key, l] of [...this.#loaded]) {
      const id = key.includes("@") ? key.slice(0, key.indexOf("@")) : key;
      const stillThere = key.includes("@") ? found.some((f) => f.path === l.path && f.routine.id === id) : seen.has(key) && this.#loaded.get(key) === l;
      if (!stillThere) {
        this.#disarm(l);
        this.#loaded.delete(key);
        this.#dropCalls(key);
        changedBots.add(l.bot);
      }
    }
    for (const bot of changedBots) this.#changes.emit({ bot });
  }

  // ---------------------------------------------------------------------------------------------

  #must(id: string): Loaded {
    const l = this.#loaded.get(id);
    if (!l) throw new ContractError("not_found", `no routine ${id} on this environment`);
    return l;
  }

  #warn(message: string): void {
    this.#o.warn?.(message);
  }

  #soon(): void {
    if (this.#debounce) this.#o.clock.clearTimeout(this.#debounce);
    this.#debounce = this.#o.clock.setTimeout(() => {
      this.#debounce = undefined;
      void this.rescan();
    }, 200);
  }

  #readFiles(): { routine: RoutineFile; bot: string; path: string; hash: string }[] {
    const root = this.#files();
    if (!existsSync(root)) return [];
    const out: { routine: RoutineFile; bot: string; path: string; hash: string }[] = [];
    for (const folder of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!folder.isDirectory()) continue;
      const bot = pluginIdFromSegment(folder.name);
      if (!isAnyPluginId(bot) || botSegment(bot) !== folder.name) continue;
      for (const drop of dropLeftoverLinks(join(root, folder.name))) this.#warn(`${folder.name}/${drop} was a second name of a routine file (a rename cut short); it is dropped`);
      for (const file of readdirSync(join(root, folder.name)).filter((n) => n.endsWith(".md")).sort()) {
        const path = join(root, folder.name, file);
        try {
          // Never through a link the bot left (toward another bot's routine or data, the fence review): the folder and
          // the file are read as the bot's own, from the MOSS home down.
          const read = readOwnFile(this.#o.home, path, { maxBytes: ROUTINE_FILE_MAX_BYTES, whole: true });
          if (!read.ok) {
            if (read.why === "too-large") this.#warn(`${path} is larger than ${ROUTINE_FILE_MAX_BYTES} bytes; it isn't loaded`);
            else if (read.why === "link" || read.why === "moved") this.#warn(`${path} is a link, or under one; it isn't loaded`);
            continue;
          }
          let text = read.data.toString("utf8");
          const parsed = parseRoutine(text, basename(file, ".md"), true);
          if (!parsed.ok) {
            this.#warn(`${path} isn't loaded: ${parsed.reason}`);
            continue;
          }
          const refused = this.#o.refuse?.(parsed.routine);
          if (refused !== undefined) {
            this.#warn(`${path} isn't loaded: ${refused}`);
            continue;
          }
          if (parsed.minted) {
            text = withId(text, parsed.routine.id);
            replaceFile(path, text);
          }
          out.push({ routine: parsed.routine, bot, path, hash: routineHash(text) });
        } catch (err) {
          this.#warn(`${path} isn't loaded: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    return out;
  }

  #stateOf(f: { routine: RoutineFile; bot: string; path: string; hash: string }): RoutineView["state"] {
    if (!this.#o.bots.has(f.bot)) return "bot-removed";
    if (f.routine.paused) return "paused";
    // (Its one run is going, or was: what it runs at was settled as it began.)
    if (f.routine.ran !== undefined) return "active";
    const want = f.routine.level;
    if (this.#o.levelOnlyLowers !== true && want !== undefined && levelAbove(want, this.#o.computerLevel()) && !this.#hasOk(f, want)) return "waiting-for-ok";
    return "active";
  }

  #levelOf(f: { routine: RoutineFile; bot: string; path: string; hash: string }): Level {
    const computer = this.#o.computerLevel();
    const want = f.routine.level;
    if (want === undefined) return computer;
    if (!levelAbove(want, computer)) return want;
    return this.#o.levelOnlyLowers !== true && this.#hasOk(f, want) ? want : computer;
  }

  #oksFile(): string {
    return join(settingsDir(this.#o.home), "routine-oks.json");
  }

  #oks(): Record<string, RoutineOk> {
    return ((readJson(this.#oksFile()) as Record<string, RoutineOk> | undefined) ?? {});
  }

  /** The file's place in the routines folder, as an OK names it. */
  #okFile(path: string): string {
    return relative(this.#files(), path).split(sep).join("/");
  }

  #hasOk(f: { routine: RoutineFile; bot: string; path: string; hash: string }, level: Level): boolean {
    const ok = this.#oks()[f.routine.id];
    return ok !== undefined && ok.hash === f.hash && ok.computer === this.#o.computer && ok.level === level
      && ok.bot === f.bot && ok.file === this.#okFile(f.path);
  }

  async #askForRaise(l: Loaded): Promise<void> {
    const approvals = this.#o.approvals;
    const level = l.routine.level;
    const asking = `${l.routine.id}:${l.hash}:${l.bot}:${this.#okFile(l.path)}`;
    if (!approvals || level === undefined || this.#asking.has(asking)) return;
    this.#asking.add(asking);
    try {
      const webhook = l.routine.triggers.some((t) => t.type === "webhook");
      const decision = await approvals.request({
        kind: "change", change: "routine-level", bot: l.bot, origin: "routine", computers: [this.#o.computer], effect: "other",
        fields: {
          // The routine's name is chosen by whoever wrote the routine (a bot, maybe one that was led astray): it is a row of its own (a name),
          // never a word of the title, and the level is said by the engine alone, in its own words.
          title: { type: "text", text: "Let a routine run at a higher level?" },
          what: { type: "text", text: `The routine named below asks to run at ${level}, above this environment's level (${this.#o.computerLevel()}).${webhook ? " Anyone with its webhook URL can start it." : ""}` },
          detail: { type: "rows", rows: [{ label: "The routine", value: l.routine.name, name: true }] },
          computer: { type: "text", text: this.#o.computer },
          command: { type: "code", code: l.routine.body.slice(0, 64_000), language: "markdown" },
        },
        words: { labels: { detail: "Which one", command: "What it does" }, title: "Let a routine do more?", says: `wants ${nameInLine(l.routine.name) ?? "a routine"} to run ${LEVEL_RUNS[level]}`, folded: ["command"], acts: nameInLine(l.routine.name) === undefined ? ["detail"] : [] },
      });
      if (!decision.allowed || decision.by !== "card") return;
      const oks = this.#oks();
      oks[l.routine.id] = { hash: l.hash, computer: this.#o.computer, bot: l.bot, file: this.#okFile(l.path), level, ...(decision.cardId === undefined ? {} : { cardId: decision.cardId }) };
      writeJsonAtomic(this.#oksFile(), oks);
      await this.rescan();
    } catch (err) {
      this.#warn(`the card for ${l.routine.id}'s level wasn't shown: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.#asking.delete(asking);
    }
  }

  #timeZone(r: RoutineFile): string {
    return r.timezone ?? this.#o.userTimeZone?.() ?? "UTC";
  }

  async #arm(l: Loaded, catchUp: boolean, wake = false): Promise<void> {
    const now = this.#o.clock.now();
    if (wake) {
      // Only the schedule timers are redone; a plugin's triggers stay armed.
      for (const t of l.timers) this.#o.clock.clearTimeout(t);
      l.timers = [];
    }
    const tz = this.#timeZone(l.routine);
    let missed = 0;
    let onTime = false;
    let next: number | undefined;
    for (const [i, t] of l.routine.triggers.entries()) {
      if (!wake && (t.type === "schedule" || t.type === "webhook")) this.#o.pluginTriggers?.uses?.(t.type, l.routine.id, true);
      if (t.type === "schedule" && "parsed" in t && t.parsed.kind === "once") {
        if (l.routine.ran !== undefined) continue;
        const at = onceAt(t.parsed, tz);
        next = next === undefined ? at : Math.min(next, at);
        this.#armOnce(l, at, at);
      } else if (t.type === "schedule" && "parsed" in t && t.parsed.kind !== "once") {
        const key = triggerKey(l.routine.id, i);
        const last = this.#state.fires[key];
        if (last === undefined) this.#setFire(key, now);
        else if (catchUp) {
          const first = firesBetween(t.parsed, last, now, tz, 1)[0];
          // On a wake, a fire under the grace late still runs as if on time; the rule is for the ones the sleep made late.
          if (first !== undefined) {
            if (wake && now - first <= SCHEDULE_LATE_MS) onTime = true;
            else missed++;
          }
        }
        // An interval counts from its last fire; a cron from now, in the routine's zone. A fire already due (missed,
        // and handled above) isn't fired again by the timer.
        const due = t.parsed.kind === "interval" ? (last ?? now) + t.parsed.ms : nextRunInZone(t.parsed, now, tz);
        const at = due <= now && t.parsed.kind === "interval" ? now + t.parsed.ms : due;
        next = next === undefined ? at : Math.min(next, at);
        this.#schedule(l, i, t, at);
      } else if (!wake && t.type !== "webhook" && "fields" in t) {
        try {
          await this.#o.pluginTriggers?.arm(t.type, l.routine.id, t.fields);
        } catch (err) {
          this.#warn(`${l.routine.id}'s ${t.type} trigger wasn't armed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    if (next === undefined) delete l.nextRunAt;
    else l.nextRunAt = next;
    if (l.routine.ran !== undefined && !this.#running.has(l.routine.id)) this.#cutOff(l);
    if (missed === 0 && onTime) {
      for (const [i, t] of l.routine.triggers.entries()) if (t.type === "schedule") this.#setFire(triggerKey(l.routine.id, i), now);
      void this.#run(l, "its schedule");
    } else if (missed > 0) {
      for (const [i, t] of l.routine.triggers.entries()) if (t.type === "schedule") this.#setFire(triggerKey(l.routine.id, i), now);
      if (l.routine.missed === "run-once") void this.#run(l, "its schedule, for the runs missed while this environment was off");
      else this.#record(l, { outcome: "missed", summary: `${missed === 1 ? "A run was" : "Runs were"} missed while this environment was off; the routine skips missed runs.` });
    }
  }

  /** A one-time routine due at `due`: looked at again at `when`. Late or not, it runs, whatever its missed-run rule says. */
  #armOnce(l: Loaded, due: number, when: number): void {
    const timer = this.#o.clock.setTimeout(() => {
      l.timers = l.timers.filter((x) => x !== timer);
      if (this.#loaded.get(l.routine.id) !== l || l.routine.ran !== undefined) return;
      if (this.#o.clock.now() < due) { this.#armOnce(l, due, due); return; }
      void this.#runOnce(l, due);
    }, Math.min(Math.max(0, when - this.#o.clock.now()), MAX_TIMER_MS));
    l.timers.push(timer);
  }

  async #runOnce(l: Loaded, due: number): Promise<void> {
    const id = l.routine.id, now = this.#o.clock.now();
    const late = now - due <= SCHEDULE_LATE_MS ? undefined
      : `[This was to run at ${timeWords(due)} and runs only now, ${durationWords(now - due)} late: this environment was off or asleep, or had no connection. Say so in one short sentence of your report.]`;
    let began = false;
    await this.#run(l, "its schedule", late, () => { began = true; this.#ran(l); }, true);
    // It couldn't begin (the bots are paused, no connection yet): it stays due, and is tried again.
    const here = this.#loaded.get(id);
    if (!began && here !== undefined && here.routine.ran === undefined && here.state === "active" && this.#started) this.#armOnce(here, due, now + (here.routine.own === undefined ? RESCAN_MS : 15 * RESCAN_MS));
  }

  /** Its one run begins: said in its file before anything of it is done, so it never runs again, wherever the file is by then. */
  #ran(l: Loaded): void {
    const at = new Date(this.#o.clock.now()).toISOString();
    l.routine = { ...l.routine, ran: at };
    delete l.nextRunAt;
    if (this.#state.waiting?.[l.routine.id] !== undefined) delete this.#state.waiting[l.routine.id];
    this.#setFire(`${l.routine.id}#began`, this.#o.clock.now());
    const read = readOwnFile(this.#o.home, l.path, { maxBytes: ROUTINE_FILE_MAX_BYTES, whole: true });
    if (!read.ok) return;
    const text = withRan(read.data.toString("utf8"), at);
    replaceFile(l.path, text);
    l.hash = routineHash(text);
  }

  /** A one-time routine's run is over: it leaves the list, and its runs stay. */
  async #goneOnce(id: string): Promise<void> {
    const l = this.#loaded.get(id);
    if (l === undefined || l.routine.ran === undefined) return;
    const done = (this.#state.done ??= {});
    delete done[id];
    delete this.#state.fires[`${id}#began`];
    done[id] = { bot: l.bot, name: l.routine.name, at: this.#o.clock.now() };
    for (const old of Object.keys(done).slice(0, -ONCE_KEPT)) { delete done[old]; rmSync(this.#runsFile(old), { force: true }); }
    this.#saveState();
    // (One with another trigger as well stays for that one.)
    if (l.routine.triggers.length === 1) { rmSync(l.path, { force: true }); await this.rescan(); }
  }

  /** Its file says its one run began, and nothing of it runs here: the engine stopped meanwhile (its bot is told as of any run cut off), or it ran elsewhere. */
  #cutOff(l: Loaded): void {
    const id = l.routine.id;
    if (this.#state.fires[`${id}#began`] !== undefined) this.#record(l, { outcome: "failed", summary: "This environment stopped while it ran." });
    queueMicrotask(() => void this.#goneOnce(id));
  }

  /** The one-time routines of a bot that ran, the latest first, with their runs. */
  done(bot: string): { id: string; name: string; at: number }[] {
    return Object.entries(this.#state.done ?? {}).filter(([id, d]) => d.bot === bot && !this.#loaded.has(id)).map(([id, d]) => ({ id, name: d.name, at: d.at })).reverse();
  }

  #schedule(l: Loaded, i: number, t: RoutineTrigger & { type: "schedule" }, at: number): void {
    const delay = Math.max(0, at - this.#o.clock.now());
    const timer = this.#o.clock.setTimeout(() => {
      l.timers = l.timers.filter((x) => x !== timer);
      if (this.#loaded.get(l.routine.id) !== l) return;
      if (delay > MAX_TIMER_MS) {
        this.#schedule(l, i, t, at);
        return;
      }
      const now = this.#o.clock.now();
      const tz = this.#timeZone(l.routine);
      // A fire that comes after its slot is counted from now, not from the slot, so a late one never fires again for
      // each slot it missed; one late by more than the grace follows the routine's missed-run rule instead of running.
      const spec = "parsed" in t && t.parsed.kind !== "once" ? t.parsed : undefined;
      let next = spec === undefined ? at : nextRunInZone(spec, at, tz);
      const passed = spec !== undefined && next <= now;
      if (passed) next = nextRunInZone(spec, now, tz);
      this.#setFire(triggerKey(l.routine.id, i), passed || now - at > SCHEDULE_LATE_MS ? now : at);
      l.nextRunAt = next;
      this.#schedule(l, i, t, next);
      if (now - at > SCHEDULE_LATE_MS && l.routine.missed === "skip") {
        this.#record(l, { outcome: "missed", summary: "A run was missed while this environment was away; the routine skips missed runs." });
        return;
      }
      void this.#run(l, "its schedule");
    }, Math.min(delay, MAX_TIMER_MS));
    l.timers.push(timer);
  }

  #disarm(l: Loaded): void {
    for (const t of l.timers) this.#o.clock.clearTimeout(t);
    l.timers = [];
    for (const t of l.routine.triggers) {
      if (t.type === "schedule" || t.type === "webhook") this.#o.pluginTriggers?.uses?.(t.type, l.routine.id, false);
      else void this.#o.pluginTriggers?.disarm(t.type, l.routine.id).catch(() => {});
    }
  }

  #setFire(key: string, at: number): void {
    this.#state.fires[key] = at;
    this.#saveState();
  }

  #files(): string {
    return this.#o.places?.files ?? routinesDir(this.#o.home);
  }

  #kept(): string {
    return this.#o.places?.state ?? join(transcriptsDir(this.#o.home), "routines");
  }

  #stateFile(): string {
    return join(this.#kept(), "state.json");
  }

  #saveState(): void {
    try {
      writeJsonAtomic(this.#stateFile(), this.#state);
    } catch (err) {
      this.#warn(`the routines' state wasn't saved: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** What a routine does with no internet: its own choice, else the setting; the local model only where there is one. */
  offlineRule(id: string): RoutineOffline {
    const rule = this.#loaded.get(id)?.routine.offline ?? this.#o.internet?.rule() ?? "wait";
    return rule === "local" && this.#o.internet?.local() !== true ? "wait" : rule;
  }

  /** The one run of a routine that waited for the connection, once it is back. */
  #whenBack(l: Loaded): void {
    const id = l.routine.id;
    this.#o.internet?.whenBack(l.bot, l.routine.model, () => {
      const owed = this.#state.waiting?.[id];
      const now = this.#loaded.get(id);
      if (owed === undefined || !this.#started) return;
      delete this.#state.waiting![id];
      this.#saveState();
      const once = now === undefined ? undefined : onceOf(now.routine);
      if (once !== undefined) { if (now!.state === "active" && now!.routine.ran === undefined) void this.#runOnce(now!, onceAt(once, this.#timeZone(now!.routine))); return; }
      if (now?.state === "active") void this.#run(now, `${owed.why}, which waited for the internet`, owed.extra);
    });
  }

  /** With no internet: the record of a run that doesn't start now, or undefined when it goes on (there is a connection, or the local model runs it). */
  async #withoutInternet(l: Loaded, why: string, extra: string | undefined, once: boolean, plugin?: string): Promise<RoutineRunView | undefined> {
    const id = l.routine.id;
    const waiting = this.#state.waiting?.[id] !== undefined;
    if (this.#o.internet === undefined || !(await this.#o.internet.none(l.bot, l.routine.model))) return undefined;
    const rule = this.offlineRule(id);
    if (rule === "local") return undefined;
    if (rule === "skip" && !once) return this.#record(l, { outcome: "missed", summary: "There was no internet; the routine skips a run then." });
    if (!waiting) {
      (this.#state.waiting ??= {})[id] = { why, ...(extra === undefined ? {} : { extra }) };
      this.#saveState();
      this.#whenBack(l);
    } else if (extra !== undefined) return this.#callWaits(id, why, extra, plugin);
    const now = this.#o.clock.now();
    return { routine: id, session: "none", startedAt: now, endedAt: now, outcome: "skipped", summary: "No internet: it runs once when the connection is back." };
  }

  async #run(l: Loaded, why: string, extra?: string, onSession?: (id: string) => void, once = false, plugin?: string): Promise<RoutineRunView> {
    const id = l.routine.id;
    // A fire while its run is going starts nothing: counted on that run (its summary says so when it ends), with no
    // record or change of its own, so a trigger firing in a loop doesn't rewrite the runs file each time. One that carries something waits for the end of it.
    if (this.#running.has(id) && extra !== undefined) return this.#callWaits(id, why, extra, plugin);
    if (this.#running.has(id)) {
      const s = this.#skippedWhileRunning.get(id);
      this.#skippedWhileRunning.set(id, { count: (s?.count ?? 0) + 1, why: s?.why ?? why });
      this.#o.passed?.(id);
      const now = this.#o.clock.now();
      return { routine: id, session: "none", startedAt: now, endedAt: now, outcome: "skipped", summary: `Fired by ${why} while its last run was still going.` };
    }
    this.#running.add(id);
    this.#skippedWhileRunning.delete(id);
    let ended = false;
    try {
      const instead = await this.#withoutInternet(l, why, extra, once, plugin);
      if (instead !== undefined) return instead;
      if (l.routine.own !== undefined && onSession === undefined && await this.#o.mayRunOwn?.(l.bot, l.routine.model) === false) {
        const now = this.#o.clock.now();
        return { routine: id, session: "none", startedAt: now, endedAt: now, outcome: "skipped", summary: "Passed over: its bot starts nothing by itself just now." };
      }
      const quiet = l.routine.own === undefined && once ? 0 : this.lately(id).quiet, words = [
        ...(extra === undefined ? [] : [extra]),
        ...(once && l.routine.own === undefined ? [] : [ENDING_WORDS]),
        ...(once || quiet < QUIET_ASKS ? [] : [l.routine.own !== undefined
          ? `[Its last ${quiet} runs brought nothing. Decide now, with Routine: keep it, change it (when it runs, or what it looks at) or remove it.]`
          : `[Its last ${quiet} runs brought nothing. The person set it, so don't change or remove it: when it no longer has a use, say so in your report and ask whether to keep, change or remove it.]`]),
      ];
      const run = await this.#o.bots.runSideThread(l.bot, {
        routine: id, name: l.routine.name, text: words.length === 0 ? l.routine.body : `${l.routine.body.trimEnd()}\n\n${words.join("\n\n")}`,
        ...(l.routine.unasked === true ? { unasked: true as const } : {}), ...(l.routine.chat === true ? { chat: true } : {}), lately: () => this.#track(l), always: once && l.routine.own === undefined,
        computer: this.#o.computer, level: l.level, ...(onSession === undefined ? {} : { onSession }),
        ...(l.routine.model === undefined ? {} : { model: l.routine.model }), ...(l.routine.effort === undefined ? {} : { effort: l.routine.effort }),
      });
      const noted = this.#ended(id, run);
      if (once) ended = true;
      // TODO(B-M2): send the result to the notifier plugins (kind "routine-result", `failed: run.outcome === "failed"`)
      // once lane B's plugin host (B-M2) carries the core's notifier calls. No core path reaches notifiers on main yet,
      // so until then no routine result reaches a notifier at all, failed or not.
      return noted;
    } catch (err) {
      const now = this.#o.clock.now();
      // One that runs once and couldn't begin is still to run: nothing is written down of a try.
      if (once && this.#loaded.get(id)?.routine.ran === undefined) return { routine: id, session: "none", startedAt: now, endedAt: now, outcome: "skipped", summary: `It didn't run: ${err instanceof Error ? err.message : String(err)}` };
      if (once) ended = true;
      const summary = `It didn't run: ${err instanceof Error ? err.message : String(err)}`;
      return this.#record(l, { outcome: "skipped", summary: this.#withSkipped(id, { summary }).summary! });
    } finally {
      this.#running.delete(id);
      this.#skippedWhileRunning.delete(id);
      if (ended) await this.#goneOnce(id);
      this.#callsAfter(id);
    }
  }

  /** A call that came while its run was going, or while that waits for the internet: kept, in the same file as every delivery's mark, so a restart loses none. */
  #callWaits(id: string, why: string, text: string, plugin?: string): RoutineRunView {
    const now = this.#o.clock.now(), had = this.#state.calls?.[id], c = withCall(had, { at: now, from: why, text, ...(plugin === undefined ? {} : { plugin }) });
    (this.#state.calls ??= {})[id] = c;
    // (Once the earliest go, a trigger that fires in a loop is written down every few seconds, not each time.)
    if (c.left === undefined || now - this.#callsSaved >= 5_000) { this.#callsSaved = now; this.#saveState(); }
    return { routine: id, session: "none", startedAt: now, endedAt: now, outcome: "skipped", summary: `Fired by ${why} while its last run was still going: the next run has it.` };
  }

  /** Its run is over: one more begins with all that came meanwhile. */
  #callsAfter(id: string): void {
    const c = this.#state.calls?.[id], l = this.#loaded.get(id);
    if (c === undefined || !this.#started || this.#state.waiting?.[id] !== undefined || this.#running.has(id)) return;
    this.#dropCalls(id);
    if (l?.state !== "active") return;
    // It is one run toward the hour's cap of what a plugin's trigger may start.
    const plugin = c.calls.find((x) => x.plugin !== undefined)?.plugin;
    if (plugin !== undefined && !this.#mayFire(l, plugin)) return;
    const n = howMany(c);
    if (n > 1) this.#together.set(id, n);
    void this.#run(l, n === 1 ? c.calls[0]!.from : `${n} calls that came during its last run`, callsText(c), undefined, false, plugin);
  }
  #dropCalls(id: string): void {
    if (this.#state.calls?.[id] === undefined) return;
    delete this.#state.calls[id];
    this.#saveState();
  }

  /** Whether a plugin's trigger may start one more run of it this hour; when not, the routine is paused. */
  #mayFire(l: Loaded, who: string): boolean {
    const id = l.routine.id, now = this.#o.clock.now(), fires = (this.#pluginFires.get(id) ?? []).filter((t) => now - t < PLUGIN_FIRES_WINDOW_MS), may = fires.length < PLUGIN_FIRES_PER_HOUR;
    if (may) fires.push(now);
    this.#pluginFires.set(id, fires);
    if (!may) this.#pauseForFires(l, `Paused: ${who} started it ${PLUGIN_FIRES_PER_HOUR} times in an hour`);
    return may;
  }

  #ended(id: string, run: RoutineRunView): RoutineRunView {
    this.#state.lastRunAt[id] = run.startedAt;
    this.#saveState();
    const noted = this.#withSkipped(id, run);
    const l = this.#loaded.get(id);
    // (Taken away while it ran: nothing is kept of it.)
    if (l !== undefined) {
      this.#appendRun(id, noted);
      this.#changes.emit({ bot: l.bot });
    }
    return noted;
  }

  /** A run's summary with the fires that came while it ran (they started nothing), at most 4000 characters. */
  #withSkipped<R extends { summary?: string }>(id: string, run: R): R {
    const s = this.#skippedWhileRunning.get(id), n = this.#together.get(id);
    this.#skippedWhileRunning.delete(id);
    this.#together.delete(id);
    if (n !== undefined) run = { ...run, summary: `${n} calls together: ${run.summary ?? ""}` };
    if (s === undefined) return { ...run, ...(run.summary === undefined ? {} : { summary: run.summary.slice(0, 4000) }) };
    const note = `\n(${s.count} more fire${s.count === 1 ? "" : "s"}, by ${s.why}, came while it ran and started nothing.)`;
    return { ...run, summary: `${(run.summary ?? "").slice(0, 4000 - note.length)}${note}` };
  }

  #record(l: Loaded, r: { outcome: RoutineRunView["outcome"]; summary: string }): RoutineRunView {
    const now = this.#o.clock.now();
    const run: RoutineRunView = { routine: l.routine.id, session: "none", startedAt: now, endedAt: now, outcome: r.outcome, summary: r.summary };
    if (!isEnded(run.outcome)) return run;
    this.#appendRun(l.routine.id, run);
    this.#changes.emit({ bot: l.bot });
    return run;
  }

  #runsFile(id: string): string {
    return join(this.#kept(), "runs", `${id}.ndjson`);
  }

  #appendRun(id: string, run: RoutineRunView): void {
    try {
      mkdirSync(join(this.#kept(), "runs"), { recursive: true });
      appendFileSync(this.#runsFile(id), `${JSON.stringify(run)}\n`);
      const all = this.#readRuns(id);
      if (all.length > RUNS_KEPT * 2) writeFileSync(this.#runsFile(id), `${all.slice(-RUNS_KEPT).map((r) => JSON.stringify(r)).join("\n")}\n`);
    } catch (err) {
      this.#warn(`${id}'s run wasn't recorded: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  #readRuns(id: string): RoutineRunView[] {
    if (!existsSync(this.#runsFile(id))) return [];
    const out: RoutineRunView[] = [];
    for (const line of readFileSync(this.#runsFile(id), "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        out.push(JSON.parse(line) as RoutineRunView);
      } catch {
        // A torn last line is skipped.
      }
    }
    return out;
  }

  #view(l: Loaded): RoutineView {
    const last = this.#state.lastRunAt[l.routine.id], off = l.state === "active" && l.routine.own !== undefined ? this.#o.ownOff?.(l.bot) : undefined;
    const how = l.state === "duplicate" ? undefined : this.lately(l.routine.id);
    return {
      id: l.routine.id, name: l.routine.name.slice(0, 200), bot: l.bot, computer: this.#o.computer,
      file: `home/${this.#o.computer}/.moss/routines/${botSegment(l.bot)}/${basename(l.path)}`,
      triggers: l.routine.triggers.map((t) => (t.type === "webhook" && !this.webhooksAvailable() ? { type: "webhook", summary: WEBHOOK_NOT_AVAILABLE_NOTE }
        : t.type !== "schedule" && t.type !== "webhook" && this.#triggerSaid.get(l.routine.id)?.summary !== undefined ? { type: t.type, summary: this.#triggerSaid.get(l.routine.id)!.summary! } : triggerSummary(t))),
      level: l.level, state: off === undefined ? l.state : "paused",
      ...(off === undefined ? l.state === "active" && this.#triggerSaid.get(l.routine.id)?.why !== undefined ? { pausedWhy: `Nothing starts it now: ${this.#triggerSaid.get(l.routine.id)!.why!}`.slice(0, 300) } : {} : { pausedWhy: off.slice(0, 300) }),
      ...(onceOf(l.routine) === undefined ? {} : { once: true as const }), ...(l.routine.chat === true ? { chat: true as const } : {}),
      ...(l.routine.own === undefined ? {} : { own: l.routine.own }), ...(how === undefined || how.runs === 0 ? {} : { lately: { runs: how.runs, brought: how.brought } }),
      ...(l.state === "paused" && this.#state.pausedWhy?.[l.routine.id] !== undefined ? { pausedWhy: this.#state.pausedWhy[l.routine.id]!.slice(0, 300) } : {}),
      ...(l.routine.model === undefined ? {} : { model: l.routine.model }),
      ...(l.routine.effort === undefined ? {} : { effort: l.routine.effort }),
      ...(l.routine.offline === undefined ? {} : { offline: l.routine.offline }),
      ...(this.#state.waiting?.[l.routine.id] === undefined ? {} : { waitsForInternet: true as const }),
      ...(last === undefined ? {} : { lastRunAt: last }),
      ...(l.state === "active" && off === undefined && l.nextRunAt !== undefined ? { nextRunAt: l.nextRunAt } : {}),
    };
  }
}

function sameKey(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

