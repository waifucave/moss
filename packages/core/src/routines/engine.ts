// The routine engine (spec §7). Owner: lane D. It reads this computer's routine files, keeps them live, fires their
// triggers, and runs each fire in a side thread of the routine's bot (`BotService.runSideThread`), whose short result
// goes to the bot's main conversation on the computer running it as a notification it writes up (the host forwards
// it there, wherever that is), on its bot's own model and effort as they are then.
//
// * **Live:** the files are read at start, on every change the folder watch sees, and once a minute besides. A new,
//   changed or deleted file takes effect at once. A file without an id gets one written into it.
// * **Once per fire:** only this computer fires its own files. Two files here with one id: the first by path runs, the
//   rest are `duplicate` and paused (the user is asked; lane H's synced list adds other computers' copies).
// * **Time zones:** a schedule runs in the routine's zone, else the user's (zone.ts), never the computer's.
// * **Runs that couldn't happen** (`not-run.ts`): each schedule remembers its last fire. A bot's routine whose time passed while MOSS or the environment was away, with
//   no internet, with all bots paused, its plan used up or its run before still going is skipped, and the bot hears of it once it can work again. Up to
//   `SCHEDULE_LATE_MS` late it runs as if on time. A coding routine follows its file's `missed:`: run once now (the default), or skipped.
// * **Levels:** a routine runs at its environment's level, as its bot does (the owner, 2026-12-27). A file's own `level:` (one from before, a coding routine's,
//   one made inside a run that works lower) only ever lowers it.
// * **Webhooks:** the key lives in the credential store (`routine-webhook:<id>`), never in the file, and a payload
//   reaches the bot labelled as untrusted outside content. A payload the forwarder held while this computer was off
//   is a missed run.
// * **States** (`RoutineView.state`): `bot-removed` while its bot isn't installed, `paused` while its file says so (a
//   routine carried over from an earlier install waits for review, §12), `duplicate`, else `active`.
// * Runs are kept per routine in `<home>/transcripts/routines/runs/<id>.ndjson`, newest last; the engine's own state
//   (last fires, last runs) in `<home>/transcripts/routines/state.json`.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, closeSync, constants, existsSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, unlinkSync, watch, writeSync, type FSWatcher } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { botLevel } from "../bots/level";
import { isAnyPluginId, levelAbove, pluginIdFromSegment, type HandedRoutine, type Level, type RoutineRunView, type RoutineStart, type RoutineThread, type RoutineTriggerForm, type RoutineView } from "@waifucave/moss-protocol";
import type { Clock, TimerHandle } from "../contracts/clock";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import { getOrCreateSecret, type SecretStore } from "../contracts/secret-store";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";
import { botSegment, transcriptsDir } from "../sessions/ids";
import type { SideThreadRun } from "../bots/service";
import { readOwnFile } from "../bots/own-file";
import { checkedFields, mintRoutineId, onceOf, parseRoutine, patchRoutine, serializeRoutine, withRan, routineFileName, routineHash, triggerSummary, withId, withPaused, withZone, ROUTINE_FILE_MAX_BYTES, type RoutineFile, type RoutinePatch, type RoutineTrigger } from "./file";
import { firesBetween, instantOf, nextRunInZone, wallOf } from "./zone";
import { callsText, entryText, heldIn, howMany, withCall, withCalls, type Brought, type WaitingCalls } from "./calls";
import { MOST_COUNTED, notRunBatch, owe, owedFrom, WHY_NOT, type Came, type Owed, type OwedRuns, type WhyNot } from "./not-run";
import { ENDING_WORDS, LOOK_WORDS } from "./ending";
import { fixedSchedule, onceAt } from "./once";
import { durationWords, timeWords } from "../clock/time-words";
import { triggerForm } from "./trigger-form";
import { isLate, untrusted, WEBHOOK_LATE_MS } from "../../../../plugins/moss/plugins/trigger-webhook/src/webhook";
import { renameOverSync } from "../platform/rename-retry";
import { writeAll } from "../sessions/durable-io";

export { untrusted, WEBHOOK_LATE_MS };

/** How late a schedule's fire may be and still run as if on time. Past it (the computer slept through the slot), the
 *  routine's `missed:` rule decides, and the one fire is not repeated for each slot missed. The same five minutes as
 *  `WEBHOOK_LATE_MS`, which a late webhook delivery is judged by. */
export const SCHEDULE_LATE_MS = 5 * 60_000;

/** The longest a timer is set for; a later fire is re-armed when it comes due. */
const MAX_TIMER_MS = 24 * 60 * 60 * 1000;
/** How often a run that couldn't begin is tried within `SCHEDULE_LATE_MS`, and how long the reasons gather before the bot is told. */
export const TRY_AGAIN_MS = 30_000;
export const TELL_MS = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;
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
/** What a call of a routine's own web address is called where the person picks what starts one. */
export const WEBHOOK_TITLE = "Web address";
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
    try {
      // (All of it or an error: one `writeSync` may write a part of it on a full disk, which the rename would keep.)
      const data = Buffer.from(text);
      writeAll(data.length, (at) => writeSync(fd, data, at, data.length - at));
    } finally {
      closeSync(fd);
    }
    renameOverSync(tmp, path);
  } catch (err) {
    // (What a full disk leaves of it goes too: every later run of the routine would leave another.)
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
    /** Gives the bot's conversation what wakes it there (`BotService.wake`). Absent: there is none (the coding routines). */
    wake?(id: string, w: { routine: string; name: string; text: string; at: number; delivery: string; missed?: true; unasked?: true; brought?: Brought; joined?: (waiting: { text: string; brought?: Brought }) => { text: string; brought: Brought } }): Promise<string | undefined>;
    archived?(): readonly string[];
    onEvent?(fn: (event: { type: string; id?: string; reason?: string }) => void): Unsubscribe;
  };
  /** This computer's approval level (lane J's registry). */
  computerLevel(): Level;
  /** Coding routines keep the full range of session levels. */
  coding?: true;
  /** Already projected by the owner, including an unknown-level hold. */
  botLevelKnown?(): boolean;
  /** The user's time zone (an account setting); `UTC` until there is one. */
  userTimeZone?(): string;
  secrets?: Pick<SecretStore, "get" | "set" | "delete">;
  /** Where the forwarder takes webhooks (lane I): `<base>/<routine>` is a routine's URL. */
  webhookBase?: string;
  /** Lane B's plugin triggers (`triggers` point): arms another type for a routine, and disarms it. */
  pluginTriggers?: {
    arm(type: string, routine: string, fields: Record<string, unknown>, bot?: string): Promise<void>;
    disarm(type: string, routine: string): Promise<void>;
    /** A schedule or a webhook, which this engine keeps itself: an enabled routine here uses that type, or no longer does. The plugin that adds the
     *  type runs only while one does; no fire waits for it. */
    uses?(type: string, routine: string, on: boolean): void;
    /** The types a bot may name in `CreateRoutine`, with their fields as the plugin describes them; whether one can work; and what one says of itself, armed. */
    offered?(): { type: string; title: string; fields?: Record<string, unknown> }[];
    check?(type: string, fields: Record<string, unknown>, bot?: string): Promise<{ summary?: string; says?: string; fields?: Record<string, unknown> }>;
    /** The same types for the person's form, with those whose service has to be connected first (`plugin-host/trigger-services.ts`). */
    starts?(): { type: string; title: unknown; fields?: Record<string, unknown>; connect?: { plugin: string; name: string; card?: true } }[];
    onSaid?(fn: (routine: string, said: { summary?: string; why?: string; note?: string }) => void): () => void;
  };
  /** Watches the folder for changes; tests turn it off and call `rescan`. */
  watchFiles?: boolean;
  /** The folder its files are in and the one its state and runs are kept in, inside the MOSS home; a bot's routines' own when left out. */
  places?: { files: string; state: string };
  /** Why a file that reads as a routine isn't one of these; undefined: it is. */
  refuse?(routine: RoutineFile): string | undefined;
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
  /** Why a run of this bot can't happen now, whatever the routine (`WHY_NOT`): no internet, all bots paused, what its model runs on used up. A run isn't started
   *  then, and the bot isn't told of those it missed until it can. Absent: it always can. */
  cannot?(bot: string): Promise<WhyNot | undefined>;
  /** Whether a routine its bot made by itself may run now (`bots/own-work.ts`: the plan): when not, that time is passed over. */
  mayRunOwn?(bot: string): Promise<boolean>;
  /** Why the routines a bot made by itself stand paused, while its switch "Sets routines by itself" is off. */
  ownOff?(bot: string): string | undefined;
  /** When a bot made the routine in its conversation, as far as that conversation says it (`made.ts`). */
  madeAt?(bot: string, id: string): number | undefined;
  warn?: (message: string) => void;
}

/** A time the engine keeps that no file says (a bot's first words, `bots/own-work.ts`): on the routines' clock, armed again after a sleep, and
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
  armedZone?: string;
  nextRunAt?: number;
}

interface EngineState {
  /** By routine and trigger key: the last fire. */
  fires: Record<string, number>;
  /** A cron slot as a calendar date and minute, encoded as naive UTC milliseconds.
   *  The instant in fires can change its local date when the person travels. */
  cronSlots?: Record<string, { spec: string; zone: string; through: number }>;
  lastRunAt: Record<string, number>;
  /** The webhook deliveries already run, `<ingress plugin>:<delivery id>` to when (review S1): kept for
   *  `DELIVERIES_KEPT_MS`, longer than an ingress holds one, and at most `DELIVERIES_KEPT_MAX`, oldest first out. */
  deliveries?: Record<string, number>;
  /** The routines whose webhook key the user has been shown (`routine.webhookKey` shows it once). */
  keysShown?: Record<string, number>;
  /** Runs that didn't happen and that their bots are still to be told of (`not-run.ts`). */
  notRun?: OwedRuns;
  /** Runs that couldn't begin at their time and are tried again for a few minutes, by routine: their time and why. */
  trying?: Record<string, { at: number; why: WhyNot; said?: string }>;
  /** Bots' routines set aside for the main environment (`hand-over.ts`): the file's name, since when, and where it was sent. They run nowhere here. */
  moving?: Record<string, { bot: string; name: string; at: number; to?: string }>;
  /** The ones taken from another environment: by id, when that one set it aside. */
  taken?: Record<string, number>;
  /** When a bot was last told that a routine's time comes while its run is still going: once a day is enough. */
  goingTold?: Record<string, number>;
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

/** Before the instructions that wake a bot in its conversation. */
const wakeWords = (name: string): string => `[It is time for your routine ${JSON.stringify(name)}. Below is what you or the person wrote down for it, and nobody wrote to you just now. Do it. Whether you write to them is yours to decide; a reminder they asked for, they are waiting for.]`;
const triggerKey = (id: string, i: number) => `${id}#${i}`;
const isEnded = (outcome: RoutineRunView["outcome"]) => outcome !== "running";

export class RoutineEngine {
  readonly #o: RoutineEngineOptions;
  readonly #loaded = new Map<string, Loaded>();
  readonly #running = new Set<string>();
  /** Archived files leave the folder entirely. Their return resumes a pause. */
  readonly #archived = new Set<string>();
  readonly #times = new Map<string, { time: KeptTime; timer?: TimerHandle }>();
  /** Fires that came while a routine's run was going, by id: counted on that run, never a record each. */
  readonly #skippedWhileRunning = new Map<string, { count: number; why: string }>();
  /** When a plugin's trigger started each routine's runs in the last hour. */
  readonly #pluginFires = new Map<string, number[]>();
  /** How many calls the run that is going began with, where they were more than one. */
  readonly #together = new Map<string, number>();
  #callsSaved = 0;
  /** The web address of each webhook routine here, as its ingress gave it since the start: for the person's form alone. Never written down or logged. */
  readonly #hookUrls = new Map<string, string>();
  /** What a plugin's trigger says of itself for a routine here: in words, or why it doesn't work. */
  readonly #triggerSaid = new Map<string, { summary?: string; why?: string; note?: string }>();
  #offSaid: (() => void) | undefined;
  readonly #changes = new Listeners<{ bot?: string }>();
  #state: EngineState;
  #watcher: FSWatcher | undefined;
  #rescan: TimerHandle | undefined;
  #debounce: TimerHandle | undefined;
  #offBots: Unsubscribe | undefined;
  #offSleep: Unsubscribe | undefined;
  #started = false;
  #startedAt = 0;
  #telling: TimerHandle | undefined;
  #tellBusy = false;

  /** The environment this engine runs on. */
  get computer(): string { return this.#o.computer; }

  constructor(opts: RoutineEngineOptions) {
    this.#o = opts;
    const saved = readJson(this.#stateFile()) as Partial<EngineState> | undefined;
    const deliveries = saved?.deliveries !== null && typeof saved?.deliveries === "object" && !Array.isArray(saved.deliveries) ? saved.deliveries : {};
    this.#state = { ...saved, fires: { ...(saved?.fires ?? {}) }, lastRunAt: { ...(saved?.lastRunAt ?? {}) }, deliveries: { ...deliveries }, keysShown: { ...(saved?.keysShown ?? {}) }, pausedWhy: { ...(saved?.pausedWhy ?? {}) }, calls: { ...(saved?.calls ?? {}) }, done: { ...(saved?.done ?? {}) } };
  }

  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    this.#startedAt = this.#o.clock.now();
    mkdirSync(this.#files(), { recursive: true });
    this.#offSaid = this.#o.pluginTriggers?.onSaid?.((routine, said) => {
      this.#triggerSaid.set(routine, said);
      const l = this.#loaded.get(routine);
      if (l !== undefined) this.#changes.emit({ bot: l.bot });
    });
    // Runs that waited for the internet in older versions resume like any other retry.
    const waited = (this.#state as unknown as { waiting?: Record<string, unknown> }).waiting ?? {};
    for (const id of Object.keys(waited)) (this.#state.trying ??= {})[id] ??= { at: this.#state.fires[triggerKey(id, 0)] ?? this.#startedAt, why: "internet" };
    delete (this.#state as unknown as { waiting?: unknown }).waiting;
    for (const bot of this.#o.bots.archived?.() ?? []) this.#archived.add(bot);
    await this.rescan({ catchUp: true });
    for (const id of Object.keys(this.#state.trying ?? {})) if (!this.#loaded.has(id)) this.#forgetTry(id);
    this.#tellSoon();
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
        void this.rescan().finally(() => { tick(); void this.#tell(); });
      }, RESCAN_MS);
    };
    tick();
    this.#offSleep = this.#o.watchSleep?.(() => void this.wake().catch((err: unknown) => this.#warn(`the routines weren't re-armed after a wake: ${err instanceof Error ? err.message : String(err)}`)));
    this.#offBots = this.#o.bots.onEvent?.((e) => {
      if (e.type === "bot_removed" && e.reason === "archived" && e.id !== undefined) this.#archived.add(e.id);
      if (e.type === "bot_deleted" && e.id !== undefined) this.#archived.delete(e.id);
      if (e.type === "bot_changed" || e.type === "bot_removed") this.#soon();
    });
  }

  stop(): void {
    this.#watcher?.close();
    if (this.#telling !== undefined) this.#o.clock.clearTimeout(this.#telling);
    this.#telling = undefined;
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
        if (this.#o.clock.now() < at) { arm(); return; }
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

  /** How it did lately: its runs beside the conversation of the last 30 days that ended well, how many brought something, and how many in a row, up to now, brought nothing. */
  lately(id: string): { runs: number; brought: number; quiet: number } {
    // (What the bot does in its conversation then is told by no report.)
    if (this.#loaded.get(id)?.routine.thread === "main") return { runs: 0, brought: 0, quiet: 0 };
    const since = this.#o.clock.now() - LATELY_MS, ended = this.#readRuns(id).filter((r) => r.outcome === "done" && r.startedAt >= since);
    const last = ended.findLastIndex((r) => r.nothing !== true);
    return { runs: ended.length, brought: ended.filter((r) => r.nothing !== true).length, quiet: ended.length - 1 - last };
  }

  /** What its bot reads with a report: how that routine did lately, and what else it has. */
  #track(l: Loaded): string {
    const id = l.routine.id, now = this.lately(id), others = this.list(l.bot).filter((r) => r.id !== id && r.state === "active");
    const how = onceOf(l.routine) !== undefined ? "It was a routine that runs once, and is gone from your list." : `In the last 30 days it ran ${now.runs + 1} times and ${now.brought + 1} brought something.`;
    return `${how}${others.length === 0 ? "" : ` You also have running: ${others.slice(0, 10).map((r) => { const o = this.lately(r.id); return `${JSON.stringify(r.name)} (${r.triggers.map((t) => t.summary).join(", ")}${o.runs === 0 ? "" : `; ${o.brought} of ${o.runs} runs brought something`})`; }).join(", ")}${others.length > 10 ? ` and ${others.length - 10} more` : ""}. Remove with DeleteRoutine what you made yourself and nobody needs any more.`}`;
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
  read(id: string, bot: string): { routine: RoutineView; instructions: string; trigger?: RoutineTriggerForm; webhook?: { url?: string; keyGiven?: true } } {
    const l = this.#loaded.get(id);
    if (!l || l.bot !== bot) throw new ContractError("not_found", `no routine ${id} of this bot on this environment`);
    const read = readOwnFile(this.#o.home, l.path, { maxBytes: ROUTINE_FILE_MAX_BYTES, whole: true });
    if (!read.ok) throw new ContractError("refused", `${basename(l.path)} can't be read (${read.why})`);
    const parsed = parseRoutine(read.data.toString("utf8"), basename(l.path, ".md"), true);
    if (!parsed.ok) throw new ContractError("invalid", `${basename(l.path)} doesn't read: ${parsed.reason}`);
    if (parsed.routine.id !== id) throw new ContractError("conflict", `${basename(l.path)} now holds another routine (${parsed.routine.id}); list the routines again`);
    const only = parsed.routine.triggers.length === 1 ? parsed.routine.triggers[0]! : undefined, offered = only === undefined || !("fields" in only) ? undefined : this.triggersOffered().find((t) => t.type === only.type);
    return { routine: this.#view(l), instructions: parsed.routine.body, ...(offered === undefined || only === undefined || !("fields" in only) ? {} : { trigger: triggerForm(offered, only.fields, l.state === "active" ? this.#triggerSaid.get(id)?.note : undefined) }),
      ...(!parsed.routine.triggers.some((t) => t.type === "webhook") ? {} : { webhook: this.webhooksAvailable() && this.#hookUrls.has(id) ? { url: this.#hookUrls.get(id)!, ...(this.#state.keysShown?.[id] === undefined ? {} : { keyGiven: true as const }) } : {} }) };
  }

  /** The person's change of the fields of a plugin's trigger, as the whole trigger it makes: the plugin says first whether it can work. */
  async changedTrigger(id: string, bot: string, change: { type: string; fields: Record<string, string> }): Promise<{ type: string; fields: Record<string, unknown> }> {
    this.read(id, bot);
    const now = this.#must(id).routine.triggers, only = now.length === 1 ? now[0]! : undefined;
    if (only === undefined || only.type !== change.type || !("fields" in only)) throw new ContractError("conflict", "what starts the routine has changed meanwhile; open it again");
    const fields: Record<string, unknown> = { ...only.fields };
    for (const [k, v] of Object.entries(change.fields)) if (v.trim() === "") delete fields[k]; else fields[k] = v.trim();
    return { type: change.type, fields: (await this.checkTrigger(change.type, fields, bot)).fields };
  }

  /** What can start a routine here beside a time, for the person's form (`routine.starts`): what a plugin adds, and a call of its own web address. Nothing is
   *  asked of a plugin. One that needs a field which isn't text can't be filled in there, so it isn't among them. */
  starts(): RoutineStart[] {
    const all = (this.#o.pluginTriggers?.starts?.() ?? this.triggersOffered()).flatMap((t): RoutineStart[] => {
      const { type, title, form } = triggerForm(t, {}), must = Array.isArray(t.fields?.["required"]) ? t.fields!["required"] as unknown[] : [], connect = "connect" in t ? t.connect : undefined;
      return type.length > 64 || must.some((key) => !form.some((f) => f.key === key)) ? [] : [{ type, title, form, ...(connect === undefined ? {} : { connect }) }];
    });
    const hook: RoutineStart[] = this.webhooksAvailable() ? [{ type: "webhook", title: WEBHOOK_TITLE, form: [] }] : [];
    // What can be used now comes first.
    return [...all.filter((t) => t.connect === undefined), ...hook, ...all.filter((t) => t.connect !== undefined)].slice(0, 64);
  }

  /** What starts a routine the person makes, as it is to be written: one of `starts`, and the plugin says first whether it can work. */
  async startOf(bot: string, name: string, t: { type: string; fields: Record<string, string> }): Promise<{ type: string; fields: Record<string, unknown> }> {
    // (A look can take two minutes: what is refused anyway is said before.)
    if (!this.#o.bots.has(bot)) throw new ContractError("not_found", `no bot ${bot} on this environment`);
    this.#nameFree(bot, name.trim());
    const fields = Object.fromEntries(Object.entries(t.fields).flatMap(([k, v]) => (v.trim() === "" ? [] : [[k, v.trim()]])));
    if (t.type === "webhook") {
      if (!this.webhooksAvailable()) throw new ContractError("refused", WEBHOOKS_UNAVAILABLE);
      return { type: "webhook", fields: {} };
    }
    if (!this.triggersOffered().some((o) => o.type === t.type)) {
      const connect = this.starts().find((s) => s.type === t.type)?.connect;
      throw new ContractError("refused", connect === undefined ? `nothing on this environment starts a routine by ${JSON.stringify(t.type)}` : `${connect.name} has to be connected first`);
    }
    return { type: t.type, fields: (await this.checkTrigger(t.type, fields, bot)).fields };
  }

  readonly #creating = new Set<string>();

  #nameFree(bot: string, name: string, except?: string): string {
    const wanted = name.toLocaleLowerCase(), key = JSON.stringify([bot, wanted]);
    const taken = [...this.#loaded.values()].find((o) => o.bot === bot && o.routine.id !== except && o.routine.name.toLocaleLowerCase() === wanted);
    if (taken || this.#creating.has(key)) throw new ContractError("conflict", `the bot has a routine named ${taken?.routine.name ?? name} already`);
    return key;
  }

  /** A new routine, the person's (`routine.create`, §7) or its bot's (`CreateRoutine`): its file in the bot's folder, then loaded. A run begins as a copy of the
   *  conversation where nothing else is said. A name another routine of the bot has is refused, and no file is written over. */
  async create(bot: string, made: { name: string; instructions: string; schedule?: string; trigger?: { type: string; fields: Record<string, unknown> }; thread?: RoutineThread; byItself?: true; level?: Level }): Promise<RoutineView> {
    if (!this.#o.bots.has(bot)) throw new ContractError("not_found", `no bot ${bot} on this environment`);
    const name = made.name.trim(), body = made.instructions.trim();
    if (name === "") throw new ContractError("invalid", "a routine needs a name");
    if (body === "") throw new ContractError("invalid", "a routine needs its instructions");
    let trigger: Parameters<typeof serializeRoutine>[0]["triggers"][number];
    if (made.trigger !== undefined) trigger = made.trigger.type === "webhook" ? { type: "webhook" } : made.trigger;
    else {
      try { trigger = { type: "schedule", spec: this.fixed((made.schedule ?? "").trim()) }; }
      catch (err) { throw new ContractError("invalid", `the schedule doesn't read: ${err instanceof Error ? err.message : String(err)}`); }
    }
    const id = mintRoutineId();
    const text = serializeRoutine({
      id, name, missed: "run-once", body, thread: made.thread ?? "fork", triggers: [trigger],
      ...(made.byItself === undefined ? {} : { byItself: true, unasked: true }), ...(made.level === undefined ? {} : { level: made.level }),
    });
    const read = parseRoutine(text, name);
    if (!read.ok) throw new ContractError("invalid", read.reason);
    // Two names may make one file name ("Café" and "Caf"): the next free one.
    const file = routineFileName(name);
    // Reserve the display name until the new file is visible to other creates and renames.
    const key = this.#nameFree(bot, name);
    this.#creating.add(key);
    try {
      for (let n = 1; ; n++) {
        const path = routineFilePath(this.#o.home, bot, n === 1 ? file : `${file}-${n}`);
        await mkdir(dirname(path), { recursive: true });
        try { await writeFile(path, text, { flag: "wx" }); break; }
        catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST" || n >= 100) throw err; }
      }
      await this.rescan();
    } finally { this.#creating.delete(key); }
    const view = this.get(id);
    if (!view) throw new ContractError("failed", "the routine was written, but didn't load; look at it in the list");
    return view;
  }

  /** The user's edit (`routine.edit`, §7): that routine's own file, read again from disk (the file is the truth: a hand
   *  edit since the last scan is what is patched, and the last write wins), rewritten in place,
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
      // Changing a bot's schedule drops a zone inherited from a previous environment.
      try { patch = { ...patch, schedule: this.fixed(patch.schedule, l.routine.agent === undefined ? undefined : l.routine.timezone) }; }
      catch (err) { throw new ContractError("invalid", `the schedule doesn't read: ${err instanceof Error ? err.message : String(err)}`); }
    }
    const out = patchRoutine(read.data.toString("utf8"), fileName, patch);
    if (!out.ok) throw new ContractError("invalid", out.reason);
    if (out.routine.id !== id) throw new ContractError("conflict", `${basename(l.path)} now holds another routine (${out.routine.id}); list the routines again`);
    const folder = dirname(l.path);
    let path = l.path;
    if (patch.name !== undefined) {
      this.#nameFree(bot, out.routine.name, id);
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
   *  working once the ingress has the new key's hash). `CreateRoutine` hands back the URL only. */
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
    this.#hookUrls.set(id, url);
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
      this.#notRun(l, "off", { at: d.receivedAt });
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
      this.#notRun(l, "off", { at: w.receivedAt! });
      return "missed";
    }
    const body = Buffer.byteLength(w.body) > WEBHOOK_PAYLOAD_MAX_BYTES ? `${Buffer.from(w.body).subarray(0, WEBHOOK_PAYLOAD_MAX_BYTES).toString("utf8")}\n[cut at ${WEBHOOK_PAYLOAD_MAX_BYTES} bytes]` : w.body;
    void this.#run(l, "a webhook", untrusted("a webhook", body, w.contentType));
    return "accepted";
  }

  /** A plugin trigger fired (lane B's API, for the plugin that armed it). */
  /** A plugin's trigger fired a routine. Only a plugin that contributes that trigger type (an active `triggers`
   *  entry, `triggerOwners`) fires it; the bundled schedule and webhook types are the core's own, never fired so. */
  async fire(id: string, type: string, from: { pluginId: string; name?: string }, payload?: string, o: { detach?: boolean; /** How many new messages the payload has, and where they stand. */ came?: Came } = {}): Promise<void> {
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
    const run = this.#run(l, `its ${type} trigger`, payload === undefined ? undefined : untrusted(`the ${type} trigger`, payload), undefined, false, who, undefined, o.came === undefined ? undefined : [o.came]);
    // `detach`: the plugin's call answers once the run has started (a run is a whole turn); its refusals come before.
    if (o.detach !== true) await run;
  }

  /** MOSS pauses a routine (a plugin's trigger over its hourly cap): `paused: true` in its file, as a user would write
   *  it, so the user's ordinary resume (taking it out) resumes it; the why shows in the list until then, and its
   *  bot is told with what else didn't run. */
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
    this.#owe(l, "often", { at: this.#o.clock.now(), runs: 0, said: why.replace(/^Paused: /, "") });
  }

  /** The triggers plugins add that a bot may give a routine, and whether one can work, asked before its file is written. */
  triggersOffered(): { type: string; title: string; fields?: Record<string, unknown> }[] { return this.#o.pluginTriggers?.offered?.() ?? []; }
  /** `fields`: as they are to be written, which the plugin may have put right (`checkedFields`). */
  async checkTrigger(type: string, fields: Record<string, unknown>, bot: string): Promise<{ summary?: string; says?: string; fields: Record<string, unknown> }> {
    const said = await this.#o.pluginTriggers?.check?.(type, fields, bot) ?? {};
    return { ...said, fields: checkedFields(fields, said.fields) };
  }

  /** Reads every file again. With `catchUp`, missed fires follow the missed-run rule. */
  async rescan(opts: { catchUp?: boolean; wake?: boolean } = {}): Promise<void> {
    const found = this.#readFiles();
    const restored = new Set([...this.#archived].filter((bot) => this.#o.bots.has(bot)));
    for (const bot of restored) this.#archived.delete(bot);
    const seen = new Set<string>();
    const changedBots = new Set<string>();
    for (const f of found) {
      if (seen.has(f.routine.id)) {
        const dup: Loaded = { ...f, state: "duplicate", level: this.#levelOf(f), timers: [] };
        const key = `${f.routine.id}@${f.path}`;
        if (!this.#loaded.has(key)) this.#warn(`${f.path} has the id ${f.routine.id}, which another routine file here has; it is paused until the user chooses one`);
        this.#loaded.set(key, dup);
        continue;
      }
      seen.add(f.routine.id);
      const before = this.#loaded.get(f.routine.id);
      if (!restored.has(f.bot) && before && before.hash === f.hash && before.path === f.path && before.state === this.#stateOf(f) && before.level === this.#levelOf(f)) {
        if (before.state === "active" && before.armedZone !== this.#timeZone(f.routine)) {
          await this.#arm(before, opts.wake === true, true);
          changedBots.add(before.bot);
        } else if (opts.wake === true && before.state === "active") await this.#arm(before, true, true);
        continue;
      }
      if (before) this.#disarm(before);
      const l: Loaded = { ...f, state: this.#stateOf(f), level: this.#levelOf(f), timers: [] };
      const changedSchedule = before !== undefined && !sameSchedules(before.routine, l.routine);
      if (l.state !== "active" || changedSchedule) this.#forgetTry(f.routine.id);
      // Keep each interval's anchor through pauses and edits to other triggers. Only a
      // changed schedule starts now. A change of local clock affects cron alone.
      if (before !== undefined && changedSchedule) {
        const previous = before.routine.triggers.map((t, i) => ({ t, at: this.#state.fires[triggerKey(l.routine.id, i)] }));
        for (const [i, t] of l.routine.triggers.entries()) {
          if (!("parsed" in t) || t.parsed.kind === "once") continue;
          const match = previous.findIndex(({ t: old }) => "spec" in old && old.spec === t.spec);
          const old = match < 0 ? undefined : previous.splice(match, 1)[0]?.at;
          const moved = t.parsed.kind === "cron" && before.routine.timezone !== l.routine.timezone;
          this.#setFire(triggerKey(l.routine.id, i), old === undefined || moved ? this.#o.clock.now() : old);
        }
      }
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
      const resumed = restored.has(l.bot) || (before !== undefined && before.state !== "active");
      if (l.state === "active") await this.#arm(l, opts.catchUp === true || before === undefined, false, resumed);
    }
    for (const [key, l] of [...this.#loaded]) {
      const id = key.includes("@") ? key.slice(0, key.indexOf("@")) : key;
      const stillThere = key.includes("@") ? found.some((f) => f.path === l.path && f.routine.id === id) : seen.has(key) && this.#loaded.get(key) === l;
      if (!stillThere) {
        this.#disarm(l);
        this.#loaded.delete(key);
        this.#forgetTry(key);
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
          if (this.#state.moving?.[parsed.routine.id] !== undefined) continue;
          if (parsed.minted) {
            text = withId(text, parsed.routine.id);
            replaceFile(path, text);
          }
          const routine = parsed.routine;
          if (!this.#o.coding && routine.level !== undefined) routine.level = botLevel(routine.level);
          out.push({ routine, bot, path, hash: routineHash(text) });
        } catch (err) {
          this.#warn(`${path} isn't loaded: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    return out;
  }

  #stateOf(f: { routine: RoutineFile; bot: string; path: string; hash: string }): RoutineView["state"] {
    if (!this.#o.bots.has(f.bot)) return "bot-removed";
    if (f.routine.paused || this.#passedWhilePaused(f.routine)) return "paused";
    return "active";
  }

  #levelOf(f: { routine: RoutineFile; bot: string; path: string; hash: string }): Level {
    const computer = this.#o.computerLevel(), want = f.routine.level;
    if (!this.#o.coding) return computer === "read-only" && this.#o.botLevelKnown?.() === false ? "read-only" : botLevel(computer, want);
    return want === undefined || levelAbove(want, computer) ? computer : want;
  }

  /** A paused reminder can be given another time. Its old time is not a run,
   *  and it must not come back as one on a wake, restart or handover. */
  #passedWhilePaused(r: RoutineFile): boolean {
    const at = this.#state.fires[`${r.id}#paused`];
    if (at === undefined || r.triggers.length !== 1) return false;
    const once = onceOf(r);
    return once !== undefined && onceAt(once, this.#timeZone(r)) === at;
  }

  #timeZone(r: RoutineFile): string {
    return r.timezone ?? this.#o.userTimeZone?.() ?? "UTC";
  }

  async #arm(l: Loaded, catchUp: boolean, wake = false, resumed = false): Promise<void> {
    const now = this.#o.clock.now();
    if (wake) {
      // Only the schedule timers are redone; a plugin's triggers stay armed.
      for (const t of l.timers) this.#o.clock.clearTimeout(t);
      l.timers = [];
    }
    const tz = this.#timeZone(l.routine);
    l.armedZone = tz;
    const own = this.#ofBot(l);
    const id = l.routine.id, pending = this.#state.trying?.[id];
    const once = onceOf(l.routine);
    if (pending && once && (onceAt(once, tz) !== pending.at || l.routine.ran !== undefined || this.#didntRun(l))) this.#forgetTry(id);
    let missed = 0, missedAt = 0;
    let onTime: number | undefined;
    let next: number | undefined;
    for (const [i, t] of l.routine.triggers.entries()) {
      if (!wake && (t.type === "schedule" || t.type === "webhook")) this.#o.pluginTriggers?.uses?.(t.type, l.routine.id, true);
      if (t.type === "schedule" && "parsed" in t && t.parsed.kind === "once") {
        if (l.routine.ran !== undefined) continue;
        if (this.#didntRun(l) !== undefined) continue;
        const at = onceAt(t.parsed, tz);
        if (resumed && at <= now) this.#setFire(`${id}#paused`, at);
        if (this.#state.fires[`${id}#paused`] === at) {
          if (l.routine.triggers.length === 1) l.state = "paused";
          continue;
        }
        next = next === undefined ? at : Math.min(next, at);
        if (this.#state.trying?.[id]?.at !== at) this.#armOnce(l, at, at);
      } else if (t.type === "schedule" && "parsed" in t && t.parsed.kind !== "once") {
        const key = triggerKey(l.routine.id, i);
        let last = this.#state.fires[key];
        let after = now;
        let moved = false;
        if (t.parsed.kind === "cron") {
          const slots = this.#state.cronSlots ??= {};
          const kept = slots[key];
          if (!kept || kept.spec !== t.spec || !Number.isFinite(kept.through)) {
            slots[key] = { spec: t.spec, zone: tz, through: wallOf(last ?? now, tz) };
            this.#saveState();
          } else if (kept.zone !== tz) {
            moved = true;
            const here = wallOf(now, tz);
            // Walk only the new day's unserved slots. A crossed time is a missed run,
            // even if the change of zone happened inside the normal timer grace.
            const start = Math.max(kept.through, Math.floor(here / 86_400_000) * 86_400_000 - 1);
            const crossed = !resumed && start < here ? firesBetween(t.parsed, start, here, "UTC", MOST_COUNTED) : [];
            const latest = crossed.at(-1);
            kept.zone = tz;
            if (latest !== undefined) {
              kept.through = latest;
              this.#notRun(l, "began", { at: instantOf(latest, tz) ?? now, runs: crossed.length, said: "the time zone moved past its scheduled time" });
            }
            this.#setFire(key, now);
          }
          // Going west can put a served hour ahead of the clock. Ignore it on
          // restart and on wake as well as when choosing the next timer.
          const through = slots[key]!.through;
          if (through > wallOf(now, tz)) after = instantOf(through, tz) ?? now;
          if (last !== undefined && wallOf(last, tz) < through) last = Math.max(last, instantOf(through, tz) ?? last);
        }
        if (last === undefined) this.#setFire(key, now);
        else if (resumed) {
          // A deliberate pause is silent. Advance only through elapsed slots so a
          // restart cannot mistake them for downtime or move the next interval.
          const through = t.parsed.kind === "interval" ? now - (now - last) % t.parsed.ms : now;
          if (through > last) {
            last = through;
            this.#setFire(key, last);
          }
        } else if (catchUp && !moved) {
          const fires = firesBetween(t.parsed, last, now, tz, own ? MOST_COUNTED : 1), first = fires[0];
          // A fire under the grace late still runs as if on time (a coding routine's only after a sleep); the rule is for the ones made late.
          if (first !== undefined) {
            last = now;
            this.#setFire(key, last);
            if ((wake || own) && now - first <= SCHEDULE_LATE_MS) onTime = first;
            else { missed += fires.length; missedAt = Math.max(missedAt, fires.at(-1)!); }
          }
        }
        // An interval counts from its last fire; a cron from now, in the routine's zone. A fire already due (missed,
        // and handled above) isn't fired again by the timer.
        const due = t.parsed.kind === "interval" ? (last ?? now) + t.parsed.ms : nextRunInZone(t.parsed, after, tz);
        const at = due <= now && t.parsed.kind === "interval" ? now + t.parsed.ms : due;
        next = next === undefined ? at : Math.min(next, at);
        this.#schedule(l, i, t, at);
      } else if (!wake && t.type !== "webhook" && "fields" in t) {
        try {
          await this.#o.pluginTriggers?.arm(t.type, l.routine.id, t.fields, l.bot);
        } catch (err) {
          this.#warn(`${l.routine.id}'s ${t.type} trigger wasn't armed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    if (next === undefined) delete l.nextRunAt;
    else l.nextRunAt = next;
    if (l.routine.ran !== undefined && !this.#running.has(l.routine.id)) this.#cutOff(l);
    // Re-arming replaces the retry timer too. Settle its original slot before taking a newer one.
    if (pending && this.#state.trying?.[id] === pending) this.#retry(l, missed > 0 || onTime !== undefined);
    if (missed === 0 && onTime !== undefined) {
      void this.#run(l, "its schedule", undefined, undefined, false, undefined, onTime);
    } else if (missed > 0) {
      if (l.routine.missed === "run-once") void this.#run(l, "its schedule, for the runs missed while this environment was off");
      else this.#notRun(l, wake ? "asleep" : "off", { at: missedAt, runs: missed });
    }
  }

  /** A one-time routine due at `due`: looked at again at `when`. */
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
    if (this.#ofBot(l)) {
      // (One held by the switch is late for that, whatever else was so.)
      if (now - due > SCHEDULE_LATE_MS) this.#notRun(l, due < this.#startedAt ? "off" : "asleep", { at: due });
      else await this.#run(l, "its schedule", undefined, () => this.#ran(l), true, undefined, due);
      return;
    }
    // A coding routine's runs as soon as it can, and is told how late it is.
    const late = now - due <= SCHEDULE_LATE_MS ? undefined
      : `[This was to run at ${timeWords(due, this.#timeZone(l.routine))} and runs only now, ${durationWords(now - due)} late: this environment was off or asleep, or had no connection. Say so in one short sentence of your report.]`;
    let began = false;
    await this.#run(l, "its schedule", late, () => { began = true; this.#ran(l); }, true);
    // It couldn't begin (the bots are paused, no connection yet): it stays due, and is tried again.
    const here = this.#loaded.get(id);
    if (!began && here !== undefined && here.routine.ran === undefined && here.state === "active" && this.#started) this.#armOnce(here, due, now + RESCAN_MS);
  }

  /** Its one run begins: said in its file before anything of it is done, so it never runs again, wherever the file is by then. */
  #ran(l: Loaded): void {
    const at = new Date(this.#o.clock.now()).toISOString();
    l.routine = { ...l.routine, ran: at };
    delete l.nextRunAt;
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

  // ---- Handing over to the main environment (`hand-over.ts`) ----

  /** The bots' routines here that can go now: none whose run is going, none that is a second file of one id, and none a service calls. */
  toHand(): string[] {
    return [...this.#loaded].filter(([key, l]) => !key.includes("@") && this.#ofBot(l) && (l.state === "active" || l.state === "paused") && !this.#running.has(key) && this.#state.trying?.[key] === undefined && l.routine.ran === undefined
      && this.#state.notRun?.telling?.[l.bot]?.runs[key] === undefined && !l.routine.triggers.some((t) => t.type === "webhook")).map(([key]) => key);
  }

  #asideFile(id: string): string { return join(this.#kept(), "moved", `${id}.md`); }

  /** Stops running it here, with a copy of its file and a word in the state that it is so, before the file goes. False: it can't go now. */
  async setAside(id: string): Promise<boolean> {
    const l = this.#loaded.get(id);
    if (l === undefined || !this.toHand().includes(id)) return false;
    const read = readOwnFile(this.#o.home, l.path, { maxBytes: ROUTINE_FILE_MAX_BYTES, whole: true });
    if (!read.ok) return false;
    mkdirSync(join(this.#kept(), "moved"), { recursive: true });
    replaceFile(this.#asideFile(id), read.data.toString("utf8"));
    (this.#state.moving ??= {})[id] = { bot: l.bot, name: basename(l.path, ".md"), at: this.#o.clock.now() };
    this.#saveState();
    this.#disarm(l);
    this.#loaded.delete(id);
    rmSync(l.path, { force: true });
    this.#changes.emit({ bot: l.bot });
    return true;
  }

  /** What stands set aside, and where it was sent. */
  aside(): { id: string; at: number; to?: string }[] {
    return Object.entries(this.#state.moving ?? {}).map(([id, m]) => ({ id, at: m.at, ...(m.to === undefined ? {} : { to: m.to }) }));
  }

  /** One that was set aside as it goes to `to`: that it may be there from now on is written down first. */
  sentAside(id: string, to: string): HandedRoutine | undefined {
    const m = this.#state.moving?.[id];
    if (m === undefined || !existsSync(this.#asideFile(id))) return undefined;
    m.to = to;
    this.#saveState();
    const owed = this.#state.notRun?.due[m.bot]?.[id];
    return {
      id, bot: m.bot, at: m.at, name: m.name, text: readFileSync(this.#asideFile(id), "utf8"), runs: this.#readRuns(id).slice(-200), zone: this.#o.userTimeZone?.() ?? "UTC",
      fires: Object.fromEntries(Object.entries(this.#state.fires).filter(([key]) => key.startsWith(`${id}#`))), ...(owed === undefined ? {} : { owed }),
    };
  }

  /** It arrived: nothing of it is due here any more. The copy stays. */
  async letGo(id: string): Promise<void> {
    const m = this.#state.moving?.[id];
    if (m === undefined) return;
    // (A stop between setting it aside and taking its file away leaves the file: it goes now, before anything reads it.)
    const left = join(this.#files(), botSegment(m.bot), `${m.name}.md`);
    if (existsSync(left)) { const p = parseRoutine(readFileSync(left, "utf8"), m.name, true); if (p.ok && p.routine.id === id) rmSync(left, { force: true }); }
    delete this.#state.moving![id];
    for (const key of Object.keys(this.#state.fires)) if (key.startsWith(`${id}#`)) {
      delete this.#state.fires[key];
      delete this.#state.cronSlots?.[key];
    }
    if (this.#state.notRun?.due[m.bot] !== undefined) delete this.#state.notRun.due[m.bot]![id];
    this.#dropCalls(id);
    this.#saveState();
    this.#changes.emit({ bot: m.bot });
  }

  /** It didn't go: its file is back, and it runs here on. */
  async bringBack(id: string): Promise<void> {
    const m = this.#state.moving?.[id];
    if (m === undefined) return;
    if (existsSync(this.#asideFile(id))) this.#putFile(m.bot, m.name, readFileSync(this.#asideFile(id), "utf8"));
    delete this.#state.moving![id];
    this.#saveState();
    await this.rescan();
  }

  /** Whether this handing over arrived here, whatever became of the routine since. */
  took(q: { id: string; at: number }): boolean { return this.#state.taken?.[q.id] === q.at; }

  /** One another environment hands over, taken by its id. False: it can't run here, so it stays where it is. */
  async take(h: HandedRoutine): Promise<boolean> {
    if (this.took(h) || this.#loaded.has(h.id)) return true;
    let text = h.text;
    const parsed = parseRoutine(text, h.name, true);
    if (!parsed.ok || parsed.routine.id !== h.id || parsed.routine.agent !== undefined || !this.#o.bots.has(h.bot)) return false;
    // Something that happens starts it, and nothing here knows that: it would never run.
    for (const t of parsed.routine.triggers) if (t.type !== "schedule" && t.type !== "webhook" && this.#o.triggerOwners !== undefined && this.#o.triggerOwners(t.type).length === 0) return false;
    // Its times stay what they were where the two environments' clocks are in different zones.
    if (parsed.routine.timezone === undefined && h.zone !== (this.#o.userTimeZone?.() ?? "UTC")) text = withZone(text, h.zone);
    if (h.runs.length > 0 && !existsSync(this.#runsFile(h.id))) {
      mkdirSync(join(this.#kept(), "runs"), { recursive: true });
      replaceFile(this.#runsFile(h.id), `${h.runs.map((r) => JSON.stringify({ ...r, routine: h.id })).join("\n")}\n`);
    }
    for (const [key, at] of Object.entries(h.fires)) if (key.startsWith(`${h.id}#`)) this.#state.fires[key] = at;
    const last = h.runs.at(-1)?.startedAt;
    if (last !== undefined) this.#state.lastRunAt[h.id] = last;
    const owed = owedFrom(h.owed);
    if (owed !== undefined) ((this.#state.notRun ??= { due: {} }).due[h.bot] ??= {})[h.id] = owed;
    // (It went from here once, and comes back.)
    if (this.#state.moving?.[h.id] !== undefined) delete this.#state.moving[h.id];
    this.#saveState();
    const path = this.#putFile(h.bot, h.name, text);
    await this.rescan({ catchUp: true });
    // It isn't both here and there.
    if (!this.#loaded.has(h.id)) { rmSync(path, { force: true }); return false; }
    // (Once it is here: a stop before this and the file says so by itself.)
    (this.#state.taken ??= {})[h.id] = h.at;
    this.#saveState();
    if (owed !== undefined) this.#tellSoon();
    return true;
  }

  /** A routine's file under its name in the bot's folder, or the next free one. */
  #putFile(bot: string, name: string, text: string): string {
    const base = /^[a-z0-9][a-z0-9-]{0,120}$/.test(name) ? name : "routine";
    let path = join(this.#files(), botSegment(bot), `${base}.md`);
    // (There already: a stop came between this and the word that it is.)
    if (existsSync(path) && readFileSync(path, "utf8") === text) return path;
    for (let n = 2; existsSync(path); n++) path = join(this.#files(), botSegment(bot), `${base}-${n}.md`);
    mkdirSync(dirname(path), { recursive: true });
    replaceFile(path, text);
    return path;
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
      if (this.#o.clock.now() < at) {
        this.#schedule(l, i, t, at);
        return;
      }
      const now = this.#o.clock.now();
      const tz = this.#timeZone(l.routine);
      if (l.armedZone !== tz) { void this.rescan(); return; }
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
        const more = spec === undefined || !this.#ofBot(l) ? [] : firesBetween(spec, at, now, tz, MOST_COUNTED);
        this.#notRun(l, "asleep", { at: more.at(-1) ?? at, runs: 1 + more.length });
        return;
      }
      void this.#run(l, "its schedule", undefined, undefined, false, undefined, at);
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
    const slot = this.#state.cronSlots?.[key];
    if (slot) slot.through = Math.max(slot.through, wallOf(at, slot.zone));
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

  /** Whether it is a bot's routine, not a coding one. */
  #ofBot(l: Loaded): boolean { return l.routine.agent === undefined; }

  /** Why no run of it can begin now. */
  async #cannot(l: Loaded): Promise<WhyNot | undefined> {
    if (!this.#ofBot(l)) return undefined;
    return await this.#o.cannot?.(l.bot) ?? (l.routine.byItself === true && await this.#o.mayRunOwn?.(l.bot) === false ? "plan" : undefined);
  }

  /** Whether its bot's switch "Sets routines by itself" is off, and it is one of those: it stands as paused. */
  #switchedOff(l: Loaded): boolean { return l.routine.byItself === true && this.#o.ownOff?.(l.bot) !== undefined; }

  /** Why a routine stands paused by its bot's switch; undefined for one that doesn't. The person's resume makes it theirs (`RoutinePatch.byItself`). */
  heldBySwitch(id: string): string | undefined { const l = this.#loaded.get(id); return l !== undefined && this.#switchedOff(l) ? this.#o.ownOff!(l.bot) : undefined; }

  #forgetTry(id: string): void {
    if (this.#state.trying?.[id] === undefined) return;
    delete this.#state.trying[id];
    this.#saveState();
  }

  /** A retry timer can itself sleep through the grace. Keep the original reason, and clear the wait before telling the bot. */
  #retry(l: Loaded, overtaken = false): void {
    const id = l.routine.id, t = this.#state.trying?.[id];
    if (t === undefined || this.#running.has(id)) return;
    if (overtaken || this.#o.clock.now() - t.at > SCHEDULE_LATE_MS) {
      delete this.#state.trying![id];
      this.#notRun(l, t.why, t);
    } else if (onceOf(l.routine) !== undefined) void this.#runOnce(l, t.at);
    else void this.#run(l, "its schedule", undefined, undefined, false, undefined, t.at);
  }

  /** A run couldn't begin at its time `at`: tried again while it is no later than one that counts as on time, and then it is one that didn't happen. */
  #tryAgain(l: Loaded, at: number, why: WhyNot, said: string | undefined): RoutineRunView {
    const id = l.routine.id, now = this.#o.clock.now(), before = this.#state.trying?.[id];
    // Its next time came meanwhile: the one before didn't happen.
    if (before !== undefined && before.at !== at) { delete this.#state.trying![id]; this.#notRun(l, before.why, { at: before.at, ...(before.said === undefined ? {} : { said: before.said }) }); }
    if (now - at >= SCHEDULE_LATE_MS) {
      if (this.#state.trying !== undefined) delete this.#state.trying[id];
      return this.#notRun(l, why, { at, ...(said === undefined ? {} : { said }) });
    }
    (this.#state.trying ??= {})[id] = { at, why, ...(said === undefined ? {} : { said }) };
    this.#saveState();
    const timer = this.#o.clock.setTimeout(() => {
      l.timers = l.timers.filter((x) => x !== timer);
      if (this.#loaded.get(id) !== l || this.#state.trying?.[id]?.at !== at) return;
      this.#retry(l);
    }, TRY_AGAIN_MS);
    l.timers.push(timer);
    return { routine: id, session: "none", startedAt: now, endedAt: now, outcome: "skipped", summary: `It is tried again in a moment: ${WHY_NOT[why]}.` };
  }

  /** The one door for a run that doesn't happen (`not-run.ts`): owed to its bot first, then written down among its runs. A one-time routine is over with it. */
  #notRun(l: Loaded, why: WhyNot, o: { at: number; runs?: number; said?: string; came?: Came[] }): RoutineRunView {
    const id = l.routine.id, runs = o.runs ?? 1, now = this.#o.clock.now(), said = o.said === undefined ? "" : ` (${o.said})`;
    this.#owe(l, why, o);
    const summary = `${runs === 1 ? "It didn't run" : `${runs >= MOST_COUNTED ? `${MOST_COUNTED} or more` : runs} runs didn't happen`}: ${WHY_NOT[why]}${said}.`;
    // (One whose run is going has it noted on that run.)
    const run = why === "going" ? { routine: id, session: "none", startedAt: now, endedAt: now, outcome: "skipped" as const, summary } : this.#record(l, { outcome: "missed", summary });
    // One that runs once stays listed as one that didn't run until its bot was told (`#tellBot`); where nobody is told, it is over now.
    if (this.#ofBot(l) && onceOf(l.routine) !== undefined && l.routine.ran === undefined) { delete l.nextRunAt; if (this.#didntRun(l) === undefined) { this.#ran(l); void this.#goneOnce(id); } }
    return run;
  }

  /** A one-time routine whose moment passed without a run, while its bot is still to be told; undefined for any other, and for one that has a new moment. */
  #didntRun(l: Loaded): Owed | undefined {
    const once = onceOf(l.routine), owed = this.#state.notRun, o = owed?.due[l.bot]?.[l.routine.id] ?? owed?.telling?.[l.bot]?.runs[l.routine.id];
    return once !== undefined && o?.once === true && onceAt(once, this.#timeZone(l.routine)) === o.last ? o : undefined;
  }
  /** Of a routine whose one run didn't happen: when it was to be, and why. Its bot hears of it as soon as it can. */
  didntRun(id: string): { at: number; why: string } | undefined {
    const l = this.#loaded.get(id), o = l === undefined ? undefined : this.#didntRun(l);
    return o === undefined ? undefined : { at: o.last, why: o.why.map((w) => WHY_NOT[w]).join("; ") };
  }

  #owe(l: Loaded, why: WhyNot, o: { at: number; runs?: number; said?: string; came?: Came[] }): void {
    // (While its bot's switch is off nothing is said of its repeated ones. One that was to run once is, when the switch is on again.)
    const held = this.#switchedOff(l);
    if (!this.#ofBot(l) || this.#o.bots.wake === undefined || held && onceOf(l.routine) === undefined) return;
    if (held) why = "switch";
    const once = onceOf(l.routine) !== undefined, owed = (this.#state.notRun ??= { due: {} });
    // (One time is one run, however often it is found late.)
    if (once && this.#didntRun(l) !== undefined) return;
    if (once) delete owed.due[l.bot]?.[l.routine.id];
    owe(owed, l.bot, l.routine.id, { name: l.routine.name, runs: o.runs ?? 1, last: o.at, why, ...(o.said === undefined ? {} : { said: o.said }), does: l.routine.body.trim(), ...(once ? { once: true as const } : {}), ...(o.came === undefined ? {} : { came: o.came }) });
    this.#saveState();
    this.#tellSoon();
  }

  /** The bots are told of the runs that didn't happen, after a moment in which more may come. Looked at again each minute while something is owed. */
  #tellSoon(): void {
    if (this.#telling !== undefined || !this.#started || this.#state.notRun === undefined) return;
    this.#telling = this.#o.clock.setTimeout(() => { this.#telling = undefined; void this.#tell(); }, TELL_MS);
  }

  async #tell(): Promise<void> {
    const owed = this.#state.notRun;
    if (owed === undefined || this.#tellBusy || !this.#started) return;
    this.#tellBusy = true;
    try {
      for (const bot of new Set([...Object.keys(owed.telling ?? {}), ...Object.keys(owed.due)])) {
        await this.#tellBot(owed, bot).catch((err: unknown) => this.#warn(`${bot} isn't told yet of the routines that didn't run: ${err instanceof Error ? err.message : String(err)}`));
      }
      if (Object.keys(owed.due).length === 0 && Object.keys(owed.telling ?? {}).length === 0) { delete this.#state.notRun; this.#saveState(); }
    } finally { this.#tellBusy = false; }
  }

  async #tellBot(owed: OwedRuns, bot: string): Promise<void> {
    if (!this.#o.bots.has(bot) || await this.#o.cannot?.(bot) !== undefined) return;
    const now = this.#o.clock.now();
    if (owed.telling?.[bot] === undefined) {
      const due = owed.due[bot] ?? {}, runs: Record<string, Owed> = {};
      for (const [id, o] of Object.entries(due)) {
        // (On its way to the main environment, and what is owed goes with it.)
        if (this.#state.moving?.[id] !== undefined) continue;
        const l = this.#loaded.get(id), often = o.why.includes("often"), going = o.why.every((w) => w === "going");
        // Paused or taken away since, or MOSS's own pause taken back: there is nothing to say of it.
        // (A one-time one that got a new moment runs then.)
        if (l !== undefined && this.#switchedOff(l) && o.why.includes("switch")) continue;
        if (l === undefined || this.#switchedOff(l) || l.state !== (often ? "paused" : "active") || o.once === true && this.#didntRun(l) === undefined) { delete due[id]; continue; }
        // Not over yet: its run is going, it is tried again, or it is one the bot made by itself while its plan is nearly used up.
        if (this.#running.has(id) || this.#state.trying?.[id] !== undefined || l?.routine.byItself === true && await this.#o.mayRunOwn?.(bot) === false) continue;
        if (going && now - (this.#state.goingTold?.[id] ?? -DAY_MS) < DAY_MS) continue;
        if (going) (this.#state.goingTold ??= {})[id] = now;
        runs[id] = o;
        delete due[id];
      }
      if (Object.keys(due).length === 0) delete owed.due[bot];
      if (Object.keys(runs).length > 0) (owed.telling ??= {})[bot] = { id: randomBytes(9).toString("hex"), runs };
      this.#saveState();
    }
    const telling = owed.telling?.[bot];
    if (telling === undefined) return;
    const { sent, rest, text } = notRunBatch(telling.runs, this.#o.userTimeZone?.());
    await this.#o.bots.wake!(bot, { routine: sent[0]![0], name: "Routines that didn't run", text, at: now, delivery: `routines-not-run:${telling.id}`, missed: true });
    // Told, on disk: a one-time one is over now.
    for (const [id, o] of sent) {
      const l = this.#loaded.get(id);
      if (o.once !== true || l === undefined || this.#didntRun(l) !== o) continue;
      this.#ran(l);
      await this.#goneOnce(id);
    }
    if (rest.length === 0) delete owed.telling![bot];
    else owed.telling![bot] = { id: randomBytes(9).toString("hex"), runs: Object.fromEntries(rest) };
    this.#saveState();
    if (rest.length > 0 || owed.due[bot] !== undefined) this.#tellSoon();
  }

  async #run(l: Loaded, why: string, extra?: string | WaitingCalls, onSession?: (id: string) => void, once = false, plugin?: string, due?: number, came?: Came[]): Promise<RoutineRunView> {
    const id = l.routine.id, manual = onSession !== undefined && !once;
    // A fire while its run is going starts nothing: counted on that run (its summary says so when it ends), with no
    // record or change of its own, so a trigger firing in a loop doesn't rewrite the runs file each time. One that carries something waits for the end of it.
    if (this.#running.has(id) && extra !== undefined) return this.#callWaits(id, why, extra, plugin, came?.[0]);
    if (this.#running.has(id)) {
      const s = this.#skippedWhileRunning.get(id);
      this.#skippedWhileRunning.set(id, { count: (s?.count ?? 0) + 1, why: s?.why ?? why });
      this.#o.passed?.(id);
      const now = this.#o.clock.now();
      if (!manual && this.#ofBot(l)) return this.#notRun(l, "going", { at: due ?? now });
      return { routine: id, session: "none", startedAt: now, endedAt: now, outcome: "skipped", summary: `Fired by ${why} while its last run was still going.` };
    }
    this.#running.add(id);
    this.#skippedWhileRunning.delete(id);
    let ended = false, began = false;
    const opened = (session: string): void => { began = true; onSession?.(session); };
    try {
      if (!manual && this.#switchedOff(l)) return once && due !== undefined ? this.#notRun(l, "switch", { at: due }) : { routine: id, session: "none", startedAt: this.#o.clock.now(), outcome: "skipped", summary: "Its bot sets no routines by itself just now." };
      const cannot = await this.#cannot(l);
      if (cannot !== undefined && manual) return { routine: id, session: "none", startedAt: this.#o.clock.now(), outcome: "skipped", summary: `It can't run now: ${WHY_NOT[cannot]}.` };
      if (cannot !== undefined) return due === undefined ? this.#notRun(l, cannot, { at: this.#o.clock.now(), ...(came === undefined ? {} : { came }) }) : this.#tryAgain(l, due, cannot, undefined);
      if (this.#state.trying?.[id] !== undefined) { delete this.#state.trying[id]; this.#saveState(); }
      if (l.routine.thread === "main" && this.#o.bots.wake !== undefined) {
        const at = this.#o.clock.now(), head = [wakeWords(l.routine.name), l.routine.body.trim()].join("\n\n");
        const came: WaitingCalls | undefined = typeof extra === "string" ? { calls: [{ at, from: why, text: extra }] } : extra;
        // Distinct messages can arrive in the same millisecond. A queued wake still joins them,
        // but once taken it must not suppress the next payload as a retransmission.
        const delivery = `routine-wake:${id}:${came === undefined ? at : randomBytes(12).toString("hex")}`;
        const begun = await this.#o.bots.wake(l.bot, {
          routine: id, name: l.routine.name, ...(came === undefined ? { text: head } : { ...entryText(head, came), joined: (waiting) => entryText(head, withCalls(heldIn(waiting), came)) }),
          at, delivery, ...(l.routine.unasked === true ? { unasked: true as const } : {}),
        });
        if (begun === undefined) return { routine: id, session: "none", startedAt: at, endedAt: at, outcome: "skipped", summary: "Its last time still waits in the conversation." };
        opened(begun);
        if (once) ended = true;
        return this.#ended(id, { routine: id, session: begun, startedAt: at, endedAt: at, outcome: "done", summary: "It woke the bot in its conversation." });
      }
      const quiet = l.routine.byItself !== true && once ? 0 : this.lately(id).quiet, words = [
        ...(extra === undefined ? [] : [typeof extra === "string" ? extra : callsText(extra)]),
        ...(once && l.routine.byItself !== true ? [] : [LOOK_WORDS, ENDING_WORDS]),
        ...(once || quiet < QUIET_ASKS ? [] : [`[Its last ${quiet} runs brought nothing. Decide now: keep it, change when it runs or what it looks at (EditRoutine), or delete it when nobody needs it any more (DeleteRoutine).]`]),
      ];
      const run = await this.#o.bots.runSideThread(l.bot, {
        routine: id, name: l.routine.name, text: words.length === 0 ? l.routine.body : `${l.routine.body.trimEnd()}\n\n${words.join("\n\n")}`,
        ...(l.routine.unasked === true ? { unasked: true as const } : {}), ...(l.routine.thread === "fork" ? { chat: true } : {}), lately: () => this.#track(l), always: once && l.routine.byItself !== true,
        computer: this.#o.computer, level: l.level, onSession: opened,
      });
      const noted = this.#ended(id, run);
      if (once) ended = true;
      return noted;
    } catch (err) {
      const now = this.#o.clock.now();
      if (!manual && !began && this.#ofBot(l)) {
        const said = err instanceof Error ? err.message : String(err);
        return due === undefined ? this.#notRun(l, "began", { at: now, said, ...(came === undefined ? {} : { came }) }) : this.#tryAgain(l, due, "began", said);
      }
      // A coding one that runs once and couldn't begin is still to run: nothing is written down of a try.
      if (once && this.#loaded.get(id)?.routine.ran === undefined) return { routine: id, session: "none", startedAt: now, endedAt: now, outcome: "skipped", summary: `It didn't run: ${err instanceof Error ? err.message : String(err)}` };
      if (once) ended = true;
      const summary = `It didn't run: ${err instanceof Error ? err.message : String(err)}`;
      return this.#record(l, { outcome: "skipped", summary: this.#withSkipped(id, { summary }).summary! });
    } finally {
      this.#running.delete(id);
      this.#skippedWhileRunning.delete(id);
      if (ended) await this.#goneOnce(id);
      this.#callsAfter(id);
      if (this.#state.notRun?.due[l.bot]?.[id] !== undefined) this.#tellSoon();
    }
  }

  /** A call that came while its run was going: kept, in the same file as every delivery's mark, so a restart loses none. */
  #callWaits(id: string, why: string, what: string | WaitingCalls, plugin?: string, came?: Came): RoutineRunView {
    const now = this.#o.clock.now(), had = this.#state.calls?.[id];
    const c = typeof what === "string" ? withCall(had, { at: now, from: why, text: what, ...(plugin === undefined ? {} : { plugin }), ...(came === undefined ? {} : { came }) }) : withCalls(had, what);
    (this.#state.calls ??= {})[id] = c;
    // (Once the earliest go, a trigger that fires in a loop is written down every few seconds, not each time.)
    if (c.left === undefined || now - this.#callsSaved >= 5_000) { this.#callsSaved = now; this.#saveState(); }
    return { routine: id, session: "none", startedAt: now, endedAt: now, outcome: "skipped", summary: `Fired by ${why} while its last run was still going: the next run has it.` };
  }

  /** Its run is over: one more begins with all that came meanwhile. */
  #callsAfter(id: string): void {
    const c = this.#state.calls?.[id], l = this.#loaded.get(id);
    if (c === undefined || !this.#started || this.#running.has(id)) return;
    this.#dropCalls(id);
    if (l?.state !== "active") return;
    // It is one run toward the hour's cap of what a plugin's trigger may start.
    const plugin = c.calls.find((x) => x.plugin !== undefined)?.plugin;
    if (plugin !== undefined && !this.#mayFire(l, plugin)) return;
    const n = howMany(c), came = c.calls.flatMap((x) => x.came ?? []);
    if (n > 1) this.#together.set(id, n);
    void this.#run(l, n === 1 ? c.calls[0]!.from : `${n} calls that came during its last run`, c, undefined, false, plugin, undefined, came.length === 0 ? undefined : came);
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
      if (all.length > RUNS_KEPT * 2) replaceFile(this.#runsFile(id), `${all.slice(-RUNS_KEPT).map((r) => JSON.stringify(r)).join("\n")}\n`);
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
    const last = this.#state.lastRunAt[l.routine.id], off = l.state === "active" && l.routine.byItself === true ? this.#o.ownOff?.(l.bot) : undefined;
    const didnt = l.state === "active" ? this.didntRun(l.routine.id) : undefined;
    const how = l.state === "duplicate" ? undefined : this.lately(l.routine.id), madeAt = l.state === "duplicate" ? undefined : this.#o.madeAt?.(l.bot, l.routine.id);
    return {
      id: l.routine.id, name: l.routine.name.slice(0, 200), bot: l.bot, computer: this.#o.computer,
      file: `home/${this.#o.computer}/.moss/routines/${botSegment(l.bot)}/${basename(l.path)}`,
      triggers: l.routine.triggers.map((t) => (t.type === "webhook" && !this.webhooksAvailable() ? { type: "webhook", summary: WEBHOOK_NOT_AVAILABLE_NOTE }
        : t.type !== "schedule" && t.type !== "webhook" && this.#triggerSaid.get(l.routine.id)?.summary !== undefined ? { type: t.type, summary: this.#triggerSaid.get(l.routine.id)!.summary! } : triggerSummary(t))),
      level: l.level, state: off === undefined && didnt === undefined ? l.state : "paused",
      ...(off === undefined && l.state === "active" && this.#triggerSaid.get(l.routine.id)?.why !== undefined ? { pausedWhy: `Nothing starts it now: ${this.#triggerSaid.get(l.routine.id)!.why!}`.slice(0, 300) } : {}),
      ...(didnt === undefined ? {} : { pausedWhy: `It didn't run: ${didnt.why}. Its bot is told as soon as it can work.` }),
      ...(off === undefined ? {} : { pausedWhy: off.slice(0, 300) }),
      ...(onceOf(l.routine) === undefined ? {} : { once: true as const }), ...(l.routine.thread === undefined ? {} : { thread: l.routine.thread }), ...(l.routine.triggers.some(t => t.type === "schedule") ? { zone: this.#timeZone(l.routine) } : {}), ...(l.routine.thread === "fork" ? { chat: true as const } : {}),
      ...(l.state === "paused" && this.#passedWhilePaused(l.routine) ? { pausedWhy: new Intl.DateTimeFormat().resolvedOptions().locale.startsWith("ja")
        ? "一時停止中に予定時刻を過ぎました。新しい時刻を設定してください。"
        : "Its time passed while it was paused. Set a new time." } : {}),
      ...(l.routine.byItself !== true && madeAt === undefined ? {} : { made: { by: l.routine.byItself === true ? "itself" as const : "conversation" as const, ...(madeAt === undefined ? {} : { at: madeAt }) } }),
      ...(how === undefined || how.runs === 0 ? {} : { lately: { runs: how.runs, brought: how.brought } }),
      ...(l.state === "paused" && this.#state.pausedWhy?.[l.routine.id] !== undefined ? { pausedWhy: this.#state.pausedWhy[l.routine.id]!.slice(0, 300) } : {}),
      ...(last === undefined ? {} : { lastRunAt: last }),
      ...(l.state === "active" && off === undefined && didnt === undefined && l.nextRunAt !== undefined ? { nextRunAt: l.nextRunAt } : {}),
    };
  }
}

function sameKey(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function sameSchedules(a: RoutineFile, b: RoutineFile): boolean {
  const specs = (r: RoutineFile) => r.triggers.flatMap((t, i) => "spec" in t ? [[i, t.spec]] : []);
  return a.timezone === b.timezone && JSON.stringify(specs(a)) === JSON.stringify(specs(b));
}

