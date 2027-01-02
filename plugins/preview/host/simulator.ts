// The agents' side of the simulators: which one a session uses, one lasting baguette session for each in use, and what the `Simulator` tool does with it.
// The panel's picture and the person's touches are `index.ts`'s; a touch made here is told to the panel, which shows where it landed.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_EVENT, BAGUETTE, NO_ANSWER, PLUTIL, SIPS, TYPE_MAX, XCRUN, type AgentEvent, type Device, type Done, type ToolState } from "../shared/protocol";
import { Input, type Answer } from "./input";
import { repeats, type KeyRepeat } from "./key-repeat";
import { at, called, fieldShows, line, lines, named, notOne, readTree, sameKey, seenSize, toPanel, type Element, type Glass, type Point, type Reading } from "./screen";
import type { SpawnOutside } from "./stream-source";

/** The manifest's processes for agents: one for each simulator in use at the same time. */
export const AGENT_SPAWNS = ["agent-1", "agent-2"] as const;

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
/** A failure said to the agent in its own words. */
export class Refusal extends Error {}
const refuse = (message: string): never => { throw new Refusal(message); };

/** "iOS 26.5" as a number that sorts. */
const system = (d: Device) => Number(/(\d+)(?:\.(\d+))?/.exec(d.runtime)?.slice(1, 3).map((n) => (n ?? "0").padStart(3, "0")).join("") ?? 0);

/** A program that was ended because its time was over: the Mac was busy, and nothing is known of what it did. */
export const cutShort = (r: { code: number | null }) => r.code === null;

/** An iPhone by its number: what an app is tried on first, before a folding or a thin one. */
const usual = (d: Device) => /^iPhone \d/.test(d.name);

/** What this half needs of the plugin's host. */
export interface SimulatorHost {
  devices(): Promise<{ devices: Device[]; problem?: string }>;
  fetchTool(): Promise<ToolState>;
  boot(a: unknown, agent?: string): Promise<Done>;
  shutdown(a: unknown): Promise<Done>;
  screenshotFile(udid: string, file: string): Promise<Done>;
  readonly keyRepeat: KeyRepeat;
}
export interface SimulatorApi {
  outside: { run(program: string, args?: readonly string[], opts?: { timeoutMs?: number }): Promise<{ code: number | null; stdout: string; stderr: string }> } & SpawnOutside;
  ui?: { send(event: string, data?: unknown): void };
}

export interface Pace {
  /** Two equal readings this far apart are a screen at rest. */
  quiet: number;
  /** How long a screen that hasn't changed at all is waited for. */
  patience: number;
  /** When a screen that never stops moving is given up on, after a few readings at least: a busy Mac takes seconds for one. */
  limit: number;
  /** How long an effect that is known to come (the focus, the text, a turn) is waited for where one reading takes so long that `limit` holds only a few. */
  late: number;
  /** How long a screen without any element is taken for one on its way (a turn, an app that opens). */
  empty: number;
  poll: number;
  /** How long a name is looked for. */
  find: number;
  /** A session that hasn't used its simulator for this long no longer keeps it from others. */
  free: number;
  /** A lasting process that nobody used for this long ends. */
  idle: number;
  /** An answer of baguette's that takes longer is given up on. The first reading of a new simulator was seen to take 36 s. */
  answer: number;
  /** A helper that hasn't read its first line for this long is given up on. Right after a simulator started, on a busy Mac, it was seen to take 71 s. */
  begin: number;
  /** One step of a finger's way. */
  step: number;
}
export const PACE: Pace = { quiet: 600, patience: 1500, limit: 8000, late: 30_000, empty: 3000, poll: 150, find: 3000, free: 10 * 60_000, idle: 5 * 60_000, answer: 90_000, begin: 5 * 60_000, step: 16 };

const SHORT_MS = 30_000;
/** As many readings as `limit` leaves room for on a Mac that isn't busy: there, a known effect gets no more time than `limit`. */
const READINGS = 12;
/** And as `patience` leaves room for, before it is said that nothing changed. */
const LOOKS = 6;
// In the hosted traces the incoming page normally appeared around 100 ms. On
// two missed swipes it appeared at 776 and 780 ms. The latter still had contact
// but only 45 of 330 points left to travel. Reserve most of the distance for
// after this measured interval, plus two 32 ms steps. Never stop or tap again.
const BACK_START_MS = 780 + 2 * 32;
/** Installing an app and starting one: right after a simulator started, on a busy Mac, either takes minutes. */
const START_MS = 5 * 60_000;
const PASTE_MAX = 20_000;
const LIST_MAX = 30;
const TURN_VALUES: Readonly<Record<string, string>> = { portrait: "portrait", "upside-down": "portrait-upside-down", "landscape-left": "landscape-left", "landscape-right": "landscape-right" };
/** The buttons by the name an agent gives, as baguette names them. */
const BUTTONS: Readonly<Record<string, string>> = {
  home: "home", lock: "lock", "volume-up": "volume-up", "volume-down": "volume-down", action: "action", apps: "app-switcher", keyboard: "software-keyboard",
  notifications: "pull-down-to-notification-center",
};
const DIRECTIONS: Readonly<Record<string, Point>> = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
const MODIFIERS: Readonly<Record<string, string>> = { cmd: "command", command: "command", shift: "shift", alt: "option", option: "option", ctrl: "control", control: "control" };
const KEYS: Readonly<Record<string, string>> = {
  enter: "Enter", return: "Enter", backspace: "Backspace", delete: "Backspace", tab: "Tab", escape: "Escape", esc: "Escape", space: "Space",
  up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight",
};

/** "cmd+shift+z" as baguette's key and modifiers. */
export function keyOf(value: string): { code: string; modifiers: string[] } | undefined {
  const parts = value.split("+").map((s) => s.trim());
  const last = parts.pop() ?? "";
  const modifiers = parts.map((p) => MODIFIERS[p.toLowerCase()]);
  if (modifiers.some((m) => m === undefined)) return undefined;
  const code = KEYS[last.toLowerCase()] ?? (/^[a-z]$/i.test(last) ? `Key${last.toUpperCase()}` : /^\d$/.test(last) ? `Digit${last}` : /^(Key[A-Z]|Digit\d)$/.test(last) ? last : undefined);
  return code === undefined ? undefined : { code, modifiers: modifiers as string[] };
}

export interface Args {
  do: string; simulator?: string; name?: string; kind?: string; x?: number; y?: number; toX?: number; toY?: number; value?: string;
  hold?: number; times?: number; clear?: boolean; paths?: number[][][]; from?: number; take?: boolean; then?: string;
}

const short = (udid: string) => udid.slice(0, 8).toUpperCase();
const nameOf = (d: Device) => `${d.name} (${short(d.udid)})`;
const statusOf = (d: Device) => (d.state === "Booted" ? "running" : d.state === "Shutdown" ? "stopped" : "waiting");
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 300).replace(/[.\s]+$/, "");

interface Lane { input: Input; device: Device; used: number; busy: number; shadowed: boolean }
/** `after`: the screen at rest, when the action itself had to wait for it. */
interface Act { say: string; before?: Reading | undefined; after?: { reading: Reading; changed: boolean; still: boolean } }

// On launch the iPad can give the whole form as groups, including a value with an id
// but no label. Within the usual observation budget let the control roles arrive.
function missingRoles(r: Reading): boolean {
  return r.elements.some(e => e.kind === "group" && e.id && !e.name && e.value !== undefined) &&
    r.elements.some(e => e.kind === "group" && e.name) &&
    !r.elements.some(e => e.kind === "field" || e.kind === "password field" || e.kind === "text");
}

/** Follow the original control across a redraw. Never use another field's value to confirm a write. */
function controlIn(r: Reading, original: Element, app: string): Element | undefined {
  // AX can omit the application label while presenting the keyboard. In a partial
  // tree require the same control identifier. Two different named apps never match.
  if (app !== r.app && ((app !== "" && r.app !== "") || !original.id)) return undefined;
  const matches = r.elements.filter(e => (e.kind === original.kind ||
    (original.kind === "group" && original.id && (e.kind === "field" || e.kind === "password field"))) &&
    (original.id !== undefined ? e.id === original.id : e.name === original.name));
  if (matches.length === 1) return matches[0];
  const sameSpot = matches.filter(e => e.at.x === original.at.x && e.at.y === original.at.y);
  return sameSpot.length === 1 ? sameSpot[0] : undefined;
}

export class Simulators {
  /** Who uses a simulator: the session, and when it last did. */
  readonly #users = new Map<string, { session: string; used: number }>();
  readonly #lanes = new Map<string, Lane>();
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #turned = new Map<string, string>();
  /** How late each simulator last showed what was done to it. */
  readonly #lag = new Map<string, number>();
  #sweep?: ReturnType<typeof setInterval>;
  readonly #pace: Pace;
  constructor(private readonly api: SimulatorApi, private readonly host: SimulatorHost, pace: Partial<Pace> = {}) { this.#pace = { ...PACE, ...pace }; }

  // ---- which simulator ----

  #userOf(udid: string, session: string): "this" | "another" | undefined {
    const u = this.#users.get(udid);
    if (u === undefined) return undefined;
    if (u.session === session) return "this";
    return Date.now() - u.used < this.#pace.free ? "another" : undefined;
  }

  #mine(session: string): string | undefined {
    let best: { udid: string; used: number } | undefined;
    for (const [udid, u] of this.#users) if (u.session === session && (best === undefined || u.used >= best.used)) best = { udid, used: u.used };
    return best?.udid;
  }

  async #list(): Promise<Device[]> {
    const { devices, problem } = await this.host.devices();
    if (problem === NO_ANSWER) refuse("This Mac is too busy to say which simulators it has. Nothing was done. Try again in a moment.");
    if (problem !== undefined) refuse(`Simulators need Xcode, and it isn't ready on this Mac: ${oneLine(problem)}. The person has to install Xcode, open it once and choose its Command Line Tools in its Settings, under Locations.`);
    if (devices.length === 0) refuse("This Mac has no iOS simulator. The person can add one in Xcode: Settings, Components, then Devices and Simulators.");
    return devices;
  }

  #asked(all: readonly Device[], asked: string): Device {
    const want = asked.trim();
    const id = /^[0-9a-f]{8}(-[0-9a-f-]{27})?$/i.test(want) ? want : /\(([0-9a-f]{8})\)$/i.exec(want)?.[1];
    const found = id !== undefined ? all.filter((d) => d.udid.toLowerCase().startsWith(id.toLowerCase())) : all.filter((d) => d.name.toLowerCase() === want.toLowerCase());
    if (found.length === 0) refuse(`There is no simulator ${JSON.stringify(want)} on this Mac. do: "list" shows them.`);
    if (found.length > 1) refuse(`${found.length} simulators are called ${JSON.stringify(want)}: ${found.map((d) => `${d.udid} (${d.runtime}, ${statusOf(d)})`).join(", ")}. Give the id.`);
    return found[0]!;
  }

  /** The simulator a call means, running: the one it names, else this session's, else the only one that runs. */
  #choose(all: readonly Device[], a: Args, session: string): Device {
    const running = all.filter((d) => d.state === "Booted");
    let d: Device | undefined;
    if (a.simulator !== undefined) d = this.#asked(all, a.simulator);
    else {
      const mine = this.#mine(session);
      d = running.find((x) => x.udid === mine);
      if (d === undefined) {
        const free = running.filter((x) => this.#userOf(x.udid, session) !== "another");
        if (free.length > 1) refuse(`${free.length} simulators are running: ${free.map(nameOf).join(", ")}. Say which one in simulator.`);
        if (free.length === 0) refuse(running.length === 0 ? 'No simulator is running. Start one with do: "start".' : `Only simulators of other sessions are running: ${running.map(nameOf).join(", ")}. Start one of your own with do: "start".`);
        d = free[0]!;
      }
    }
    if (d!.state !== "Booted") refuse(statusOf(d!) === "waiting" ? `${nameOf(d!)} is still starting or stopping. Try again in a few seconds.` : `${nameOf(d!)} is stopped. Start it with do: "start".`);
    return d!;
  }

  #claim(d: Device, a: Args, session: string): void {
    if (this.#userOf(d.udid, session) === "another" && a.take !== true) refuse(`${nameOf(d)} is in use by another session. Use another simulator, or give take: true if the person wants this one.`);
    this.#users.set(d.udid, { session, used: Date.now() });
  }

  // ---- baguette's lasting session ----

  async #lane(d: Device): Promise<Lane> {
    let lane = this.#lanes.get(d.udid);
    if (lane !== undefined && lane.input.live) return lane;
    if (lane !== undefined) await this.#drop(d.udid);
    // Taken in the same step as it is found free: two calls may come for two simulators at once.
    let name = this.#freeName();
    for (const until = Date.now() + this.#pace.answer; name === undefined; name = this.#freeName()) await this.#makeRoom(until);
    const input = new Input(this.api.outside, d.udid, name, false);
    lane = { input, device: d, used: Date.now(), busy: 1, shadowed: false };
    this.#lanes.set(d.udid, lane);
    if (!await input.start()) {
      this.#lanes.delete(d.udid);
      refuse(`The simulator's helper didn't start: ${oneLine(input.problem ?? "no reason given")}.`);
    }
    const [reads, shadowed] = await Promise.all([this.#reads(input), this.#shadowed(d.udid)]);
    lane.shadowed = shadowed;
    lane.busy--;
    if (!reads) {
      const live = input.live;
      if (this.#lanes.get(d.udid) === lane) await this.#drop(d.udid);
      refuse(live ? `The simulator's helper didn't get ready within ${seconds(this.#pace.begin)}; this Mac may be busy. Nothing was done.` : "The simulator's helper ended while it started. Nothing was done.");
    }
    if (this.#sweep === undefined) {
      this.#sweep = setInterval(() => {
        for (const [udid, l] of this.#lanes) if (l.busy === 0 && Date.now() - l.used >= this.#pace.idle) void this.#leave(udid);
      }, Math.min(30_000, this.#pace.idle));
      this.#sweep.unref?.();
    }
    return lane;
  }

  /** Whether the helper has come so far that it reads. Its start is not a question's time: a first question that waited for both was given up on, and the
   *  next call began with a new helper from nothing. A line of no known kind is answered at once and does nothing to the simulator. */
  async #reads(input: Input): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([input.ask({ type: "ready" })?.then(() => input.live) ?? false, new Promise<boolean>((r) => { timer = setTimeout(() => r(false), this.#pace.begin); })]);
    } finally { clearTimeout(timer); }
  }

  /** A process no simulator has. */
  #freeName(): string | undefined {
    const taken = new Set([...this.#lanes.values()].map((l) => l.input.name));
    return AGENT_SPAWNS.find((n) => !taken.has(n));
  }

  /** Ends the process that is longest unused; when agents are busy on every one, waits a moment. */
  async #makeRoom(until: number): Promise<void> {
    const idle = [...this.#lanes].filter(([, l]) => l.busy === 0).sort(([, x], [, y]) => x.used - y.used)[0];
    if (idle !== undefined) await this.#leave(idle[0]);
    else if (Date.now() >= until) refuse(`Agents are using ${AGENT_SPAWNS.length} other simulators, the most at one time. Try again in a moment.`);
    else await sleep(this.#pace.poll);
  }

  async #drop(udid: string): Promise<void> {
    const lane = this.#lanes.get(udid);
    if (lane === undefined) return;
    this.#lanes.delete(udid);
    if (this.#lanes.size === 0) { clearInterval(this.#sweep); this.#sweep = undefined; }
    await lane.input.stop();
  }

  /** The agents are done with it. A process that is given up on isn't: a key of it may still be down. */
  async #leave(udid: string): Promise<void> {
    await this.#drop(udid);
    await this.host.keyRepeat.back(udid);
  }

  /** What presses keys: one press is one press, however late the simulator sees its release. */
  async #single(d: Device, keys: () => Promise<Act>): Promise<Act> {
    try {
      await this.host.keyRepeat.off(d.udid).catch((err: unknown) => refuse(`${nameOf(d)} didn't take the setting that keeps a key from repeating: ${oneLine(err instanceof Error ? err.message : String(err))}. No key was pressed. Try again in a moment.`));
      return await keys();
    } finally { this.host.keyRepeat.rest(d.udid); }
  }

  async #ask(d: Device, data: object, extraMs = 0): Promise<Answer> {
    const lane = await this.#lane(d);
    lane.busy++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([lane.input.ask(data) ?? Promise.resolve({ ok: false, error: "the simulator's helper has ended" }), new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), this.#pace.answer + extraMs); })]);
      if (answer !== undefined) return answer;
      // Its answers come in order: one that is missing would leave every later one with the wrong question.
      await this.#drop(d.udid);
      return refuse(`The simulator's helper gave no answer within ${seconds(this.#pace.answer + extraMs)}. It is started again at the next call. Read the screen before you repeat anything.`);
    } finally {
      clearTimeout(timer);
      lane.busy--;
      lane.used = Date.now();
    }
  }

  async #send(d: Device, data: object, extraMs = 0): Promise<void> {
    const r = await this.#ask(d, data, extraMs);
    if (r.ok !== true) refuse(`${nameOf(d)} didn't take it: ${oneLine(String(r.error ?? "no reason given"))}.`);
  }

  async #run(program: string, args: readonly string[], timeoutMs = SHORT_MS): Promise<string> {
    const r = await this.api.outside.run(program, args, { timeoutMs });
    if (cutShort(r)) refuse(`It took longer than ${seconds(timeoutMs)} and was ended; this Mac may be busy. Read the screen before you repeat it.`);
    if (r.code !== 0) refuse(`It didn't work: ${oneLine(r.stderr || r.stdout || `exit ${r.code}`)}.`);
    return r.stdout;
  }

  /** Xcode 27's Device Hub takes a simulator's input over: touches are then reported as sent and never arrive. */
  async #shadowed(udid: string): Promise<boolean> {
    const r = await this.api.outside.run(XCRUN, ["simctl", "spawn", udid, "notifyutil", "-g", "com.apple.coredevice.dtuhidd.active"], { timeoutMs: SHORT_MS }).catch(() => undefined);
    return r?.code === 0 && /\s1\s*$/.test(r.stdout);
  }

  // ---- reading ----

  async #look(d: Device): Promise<Reading | undefined> {
    const r = await this.#ask(d, { type: "describe_ui" });
    const reading = r.ok === true ? readTree(r.tree) : undefined;
    if (reading !== undefined && this.#turned.get(d.udid) !== reading.glass.turn) {
      this.#turned.set(d.udid, reading.glass.turn);
      this.#tell({ udid: d.udid, turn: reading.glass.turn });
    }
    return reading;
  }

  async #read(d: Device): Promise<Reading> {
    const until = Date.now() + this.#pace.find;
    for (let n = 1; ; n++) {
      const r = await this.#look(d);
      if (r !== undefined) return r;
      if (Date.now() >= until && n >= 3) refuse(`${nameOf(d)} gives no text of its screen right now. It may be locked or between two apps. do: "picture" shows it.`);
      await sleep(this.#pace.poll);
    }
  }

  /** Equal readings may both be the old screen. When an action has a known effect, look for that
   *  effect within the same observation budget. Only descriptions are requested, never another input. */
  async #rest(d: Device, before?: Reading, ready?: (r: Reading) => boolean, opening = false): Promise<{ reading: Reading; changed: boolean; still: boolean }> {
    const from = Date.now();
    const was = before === undefined ? undefined : sameKey(before);
    // One that was late a moment ago is given more time now: a text was seen to arrive 15 s after its keys, in a field that had taken 6 s for its focus.
    const lag = this.#lag.get(d.udid) ?? 0;
    const limit = Math.max(this.#pace.limit, Math.min(this.#pace.late, 3 * lag));
    const patience = Math.max(this.#pace.patience, Math.min(this.#pace.limit, 2 * lag));
    let came = before === undefined;
    let last: { reading: Reading; key: string; since: number } | undefined;
    for (let n = 1; ; n++) {
      const reading = await this.#look(d);
      const now = Date.now();
      if (reading === undefined || (reading.elements.length === 0 && (now - from < this.#pace.empty || n < 4))) last = undefined;
      else {
        const key = sameKey(reading);
        if (last?.key !== key) last = { reading, key, since: now };
        const changed = key !== was;
        const shown = ready ? ready(reading) : changed;
        if (shown && !came) { came = true; this.#lag.set(d.udid, now - from); }
        const observed = shown || (ready === undefined && now - from >= patience && n >= LOOKS);
        if (observed && now - last.since >= this.#pace.quiet && !(opening && missingRoles(reading))) return { reading, changed, still: true };
      }
      // A turn was seen on a stalled Mac 11 s after its order, and eight seconds hold three readings there: what is known to come is given as many looks as elsewhere.
      if (now - from >= limit && n >= (ready === undefined || now - from >= this.#pace.late ? 4 : READINGS)) {
        const final = reading ?? await this.#read(d);
        return { reading: final, changed: sameKey(final) !== was, still: last !== undefined && now - last.since >= this.#pace.quiet };
      }
      await sleep(this.#pace.poll);
    }
  }

  #screen(d: Device, r: Reading, a: Args): string {
    const size = seenSize(r.glass);
    const head = `${nameOf(d)}, ${size.width}x${size.height} ${r.glass.turn}${r.app !== "" ? `, app ${JSON.stringify(r.app)}` : ""}`;
    return `${head}\n${r.elements.length === 0 ? 'Nothing on this screen has a text. do: "picture" shows it.' : lines(r.elements, a.from ?? 0)}`;
  }

  /** The one element of a name, looked for a moment: a page may still be on its way. */
  async #find(d: Device, a: Args): Promise<{ reading: Reading; element: Element }> {
    const until = Date.now() + this.#pace.find;
    for (let n = 1; ; n++) {
      const reading = await this.#read(d);
      const found = named(reading, a.name!, a.kind);
      // One inside another of the same name is the same thing said twice, a row and its button: the outer one is meant.
      const apart = found.filter((e) => !found.some((o) => o !== e && reading.elements.indexOf(o) < reading.elements.indexOf(e) && reading.elements.indexOf(e) < o.end));
      if (apart.length === 1) return { reading, element: apart[0]! };
      if (apart.length > 1 || (Date.now() >= until && n >= 2)) refuse(notOne(reading, a.name!, a.kind, apart));
      await sleep(this.#pace.poll);
    }
  }

  async #target(d: Device, a: Args): Promise<{ reading: Reading; element?: Element; point: Point }> {
    if (a.name !== undefined) {
      const { reading, element } = await this.#find(d, a);
      return { reading, element, point: element.at };
    }
    const reading = await this.#read(d);
    const size = seenSize(reading.glass);
    if (a.x === undefined || a.y === undefined) refuse(`do: "${a.do}" takes a name, or x and y.`);
    const point = { x: a.x!, y: a.y! };
    if (point.x < 0 || point.y < 0 || point.x >= size.width || point.y >= size.height) refuse(`${point.x},${point.y} is outside the screen, which is ${size.width}x${size.height}.`);
    const element = at(reading, point);
    return { reading, point, ...(element === undefined ? {} : { element }) };
  }

  // ---- fingers ----

  #tell(e: AgentEvent): void { try { this.api.ui?.send(AGENT_EVENT, e); } catch { /* no panel is open */ } }

  #show(d: Device, g: Glass, points: readonly Point[], up: boolean): void {
    this.#tell({ udid: d.udid, turn: g.turn, touch: { points: points.map((p) => ({ x: p.x / g.width, y: p.y / g.height })), up } });
  }

  /**
   * One or two fingers along their ways: seen points, each with its time in ms from the start. On a Mac that stalls the stroke takes longer; it doesn't
   * jump ahead, since a finger that is down, somewhere else and up again is no swipe to iOS.
   */
  async #fingers(d: Device, g: Glass, ways: readonly { x: number; y: number; ms: number }[][], releaseMoving = false): Promise<void> {
    const own = ways.map((w) => w.map((p) => {
      const q = toPanel(p, g);
      return { x: Math.max(0, Math.min(g.width - 1, q.x)), y: Math.max(0, Math.min(g.height - 1, q.y)), ms: p.ms };
    }));
    const end = Math.max(...own.map((w) => w.at(-1)!.ms));
    const where = (t: number): Point[] => own.map((w) => {
      const i = w.findIndex((p) => p.ms > t);
      if (i === -1) return w.at(-1)!;
      if (i === 0) return w[0]!;
      const p = w[i - 1]!, q = w[i]!, k = (t - p.ms) / (q.ms - p.ms);
      return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
    });
    // A touch that begins on the very edge is the system's own gesture (back, notifications, home).
    const s = own[0]![0]!;
    const edge = own.length > 1 ? undefined : s.x <= 2 ? "left" : s.x >= g.width - 3 ? "right" : s.y <= 2 ? "top" : s.y >= g.height - 3 ? "bottom" : undefined;
    const phase = (name: "down" | "move" | "up", p: Point[]) => {
      const size = { width: g.width, height: g.height };
      return p.length === 1 ? { type: `touch1-${name}`, x: p[0]!.x, y: p[0]!.y, ...size, ...(edge === undefined ? {} : { edge }) } : { type: `touch2-${name}`, x1: p[0]!.x, y1: p[0]!.y, x2: p[1]!.x, y2: p[1]!.y, ...size };
    };
    await this.#send(d, phase("down", where(0)));
    let t = 0, last = Date.now(), shown = 0;
    this.#show(d, g, where(0), false);
    try {
      for (;;) {
        await sleep(this.#pace.step);
        const now = Date.now();
        t = Math.min(end, t + Math.min(now - last, 2 * this.#pace.step));
        last = now;
        // A back swipe ends in motion. Let the lift carry the last step, instead of sending
        // a stationary pair of samples a couple of milliseconds apart at the very end.
        if (releaseMoving && t === end) break;
        await this.#send(d, phase("move", where(t)));
        if (t - shown >= 50) { shown = t; this.#show(d, g, where(t), false); }
        if (t >= end) break;
      }
    } finally {
      this.#show(d, g, where(end), true);
      if (this.#lanes.has(d.udid)) await this.#send(d, phase("up", where(end)));
    }
  }

  async #press(d: Device, g: Glass, p: Point, hold: number, times: number): Promise<void> {
    for (let i = 0; i < times; i++) {
      if (i > 0) await sleep(80);
      const size = { width: g.width, height: g.height };
      const q = toPanel(p, g);
      this.#show(d, g, [q], false);
      try { await this.#send(d, { type: "tap", x: q.x, y: q.y, ...size, duration: hold }, hold * 1000); }
      finally { this.#show(d, g, [q], true); }
    }
  }

  // ---- the actions ----

  async #tap(d: Device, a: Args): Promise<Act> {
    const { reading, element, point } = await this.#target(d, a);
    if (a.name !== undefined && element?.disabled) refuse(`${called(element)} at ${point.x},${point.y} is disabled. Nothing was tapped.`);
    await this.#press(d, reading.glass, point, a.hold ?? 0.05, a.times ?? 1);
    const how = a.hold !== undefined ? `Held for ${a.hold} s:` : (a.times ?? 1) > 1 ? `Tapped ${a.times} times:` : "Tapped";
    const say = `${how} ${element === undefined ? "" : `${called(element)} at `}${point.x},${point.y}`;
    if (element && (a.then !== undefined || a.do === "type")) {
      if ((element.kind === "field" || element.kind === "password field" || (a.do === "type" && element.kind === "group" && element.id)) && !element.states.includes("focused")) {
        const focused = (r: Reading) => controlIn(r, element, reading.app)?.states.includes("focused") === true;
        const after = await this.#rest(d, reading, focused);
        if (!focused(after.reading) && a.do === "type") refuse("The field didn't take focus. No text was sent.");
        return { say, before: reading, after };
      }
      if (element.kind === "switch" && (element.value === "on" || element.value === "off") && (a.times ?? 1) === 1) {
        const value = element.value === "on" ? "off" : "on";
        const toggled = (r: Reading) => controlIn(r, element, reading.app)?.value === value;
        const after = await this.#rest(d, reading, toggled);
        return { say: toggled(after.reading) ? say : `${say}. The switch hasn't shown the new value`, before: reading, after };
      }
    }
    return { say, before: reading };
  }

  async #swipe(d: Device, a: Args): Promise<Act> {
    const named = a.name !== undefined || a.x !== undefined || a.y !== undefined;
    const target = named ? await this.#target(d, a) : undefined;
    const reading = target?.reading ?? await this.#read(d);
    const size = seenSize(reading.glass);
    let start: Point, stop: Point;
    if (a.toX !== undefined && a.toY !== undefined) {
      if (target === undefined) refuse('do: "swipe" with toX and toY takes a start: a name, or x and y.');
      start = target!.point;
      stop = { x: a.toX, y: a.toY };
    } else {
      const way = DIRECTIONS[(a.value ?? "").toLowerCase()] ?? refuse('do: "swipe" takes value: "up", "down", "left" or "right" (the way the finger goes), or toX and toY.');
      const far = { x: size.width * 0.5, y: size.height * 0.5 };
      const middle = { x: size.width / 2, y: size.height / 2 };
      start = target?.point ?? { x: middle.x - way.x * far.x / 2, y: middle.y - way.y * far.y / 2 };
      const inside = (v: number, max: number) => Math.max(12, Math.min(max - 12, v));
      stop = { x: way.x === 0 ? start.x : inside(start.x + way.x * far.x, size.width), y: way.y === 0 ? start.y : inside(start.y + way.y * far.y, size.height) };
    }
    const hold = (a.hold ?? 0) * 1000;
    // Keep the first move of a back swipe in the edge band. At full speed even one frame
    // can put it 18 points inside the page, or twice that when the Mac misses a frame.
    const edge = start.x <= 2 && stop.x - start.x > 32 && Math.abs(stop.y - start.y) < stop.x - start.x;
    const down = edge ? { x: Math.max(1, start.x), y: start.y } : start;
    const way = [{ ...down, ms: 0 }];
    if (hold > 0) way.push({ ...down, ms: hold });
    if (edge) {
      way.push({ x: 2, y: start.y, ms: hold + 32 });
      const advance = (dx: number, ms: number) => way.push({
        x: 2 + dx, y: start.y + (stop.y - start.y) * dx / (stop.x - 2), ms: hold + ms,
      });
      advance(Math.min(30, (stop.x - 2) * 0.1), 96);
      advance(Math.min(80, (stop.x - 2) * 0.2), BACK_START_MS);
    }
    way.push({ ...stop, ms: hold + (edge ? BACK_START_MS : 0) + 300 });
    await this.#fingers(d, reading.glass, [way], edge);
    const r = (p: Point) => `${Math.round(p.x)},${Math.round(p.y)}`;
    return { say: `Swiped from ${r(down)} to ${r(stop)}`, before: reading };
  }

  async #path(d: Device, a: Args): Promise<Act> {
    const paths = a.paths ?? [];
    const good = (paths.length === 1 || paths.length === 2) && paths.every((w) => w.length >= 1 && w.length <= 200 && w.every((p) => (p.length === 2 || p.length === 3) && p.every((n) => Number.isFinite(n))));
    if (!good) refuse('do: "path" takes paths: one or two fingers, each a list of [x, y] or [x, y, ms from the start].');
    const ways = paths.map((w) => w.map((p, i) => ({ x: p[0]!, y: p[1]!, ms: p[2] ?? (w.length === 1 ? 0 : Math.round((400 * i) / (w.length - 1))) })));
    if (ways.some((w) => w.some((p, i) => p.ms < (w[i - 1]?.ms ?? 0) || p.ms > 10_000))) refuse("The times of a path go up from 0 and end within 10000 ms.");
    const reading = await this.#read(d);
    await this.#fingers(d, reading.glass, ways);
    return { say: `${ways.length === 1 ? "One finger" : "Two fingers"} went the way you gave`, before: reading };
  }

  async #type(d: Device, a: Args): Promise<Act> {
    const text = a.value ?? "";
    if (text === "" && a.clear !== true) refuse('do: "type" takes the text in value.');
    if (text.length > PASTE_MAX) refuse(`The text has ${text.length} characters; the most at one time is ${PASTE_MAX}.`);
    let before: Reading | undefined;
    let active: Reading | undefined;
    if (a.name !== undefined || a.x !== undefined) {
      const tapped = await this.#tap(d, { ...a, hold: undefined, times: 1 } as Args);
      active = (tapped.after ?? await this.#rest(d)).reading;
      before = tapped.before;
    } else if (a.then !== undefined || (a.clear && text)) active = before = await this.#read(d);
    const el = active?.elements.find((e) => e.states.includes("focused"));
    const into = a.name === undefined || el === undefined ? "" : ` into ${called(el)}`;
    // What is chosen is replaced by what comes: a text that doesn't come leaves the old one.
    if (a.clear === true) await this.#send(d, { type: "key", code: "KeyA", modifiers: ["command"] });
    if (text === "") await this.#send(d, { type: "key", code: "Backspace" });
    // Keys reach plain English letters only; everything else goes over the simulator's own pasteboard.
    const keys = text.length <= TYPE_MAX && /^[\t\n\x20-\x7e]*$/.test(text);
    if (text !== "" && keys) await this.#send(d, { type: "type", text }, text.length * 100);
    if (!keys) await this.#paste(d, text);
    const say = text === "" ? `Cleared the text${into}` : `${keys ? "Typed" : "Pasted"} ${text.length} character${text.length === 1 ? "" : "s"}${into}`;
    if (!active || el?.kind !== "field" || !text.trim() || /[\t\n]/.test(text)) return { say, before };
    // Acknowledgement means sent. Check the same field once at rest, never enter the text again.
    // A field may format its own text, so a difference is information, not a failed call.
    const current = (r: Reading) => controlIn(r, el, active.app);
    const entered = (r: Reading) => {
      const field = current(r);
      return field !== undefined && (a.clear === true || field.value !== el.value) && fieldShows(field.value ?? "", text, a.clear === true);
    };
    const after = await this.#rest(d, active, entered).catch(() => undefined);
    if (!after) return { say: `${say}. The field could not be read back. Check it before typing again`, before };
    const field = current(after.reading);
    if (!keys && a.clear && field?.value && fieldShows(field.value, text + text, true)) {
      return { say: `${say}. The field shows the pasted text twice. Check it before typing again`, before: active, after };
    }
    return { say: entered(after.reading) ? say : `${say}. The field didn't confirm the text. Check it before typing again`, before: active, after };
  }

  /** baguette fills the simulator's pasteboard first and presses paste only then: while the pasteboard is what failed, nothing has happened yet. */
  async #paste(d: Device, text: string): Promise<void> {
    for (let n = 1; ; n++) {
      const r = await this.#ask(d, { type: "paste", text });
      if (r.ok === true) return;
      const why = oneLine(String(r.error ?? "no reason given"));
      if (n >= 3 || !/pasteboard/i.test(why)) refuse(`The text was not entered: ${why}. Letters other than plain English ones go over the simulator's pasteboard.`);
      await sleep(this.#pace.patience);
    }
  }

  async #open(d: Device, a: Args, value: string): Promise<Act> {
    let bundle = value;
    if (value.startsWith("/")) {
      if (!/\.app\/?$/.test(value) || value.includes("\0") || value.length > 1024) refuse('An app to install is the full path of a built .app folder.');
      const path = value.replace(/\/$/, "");
      const r = await this.api.outside.run(PLUTIL, ["-extract", "CFBundleIdentifier", "raw", "-o", "-", `${path}/Info.plist`], { timeoutMs: SHORT_MS });
      if (r.code !== 0) refuse(`${path} has no Info.plist that names the app. Is it built for the simulator?`);
      bundle = r.stdout.trim();
      await this.#run(XCRUN, ["simctl", "install", d.udid, path], START_MS);
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(bundle)) refuse('do: "open" takes the full path of a built .app, or an app\'s bundle id such as com.apple.Preferences, in value.');
    const did = bundle === value ? "Opened" : "Installed and opened";
    const r = await this.api.outside.run(XCRUN, ["simctl", "launch", d.udid, bundle], { timeoutMs: START_MS });
    if (cutShort(r)) return { say: `${did} ${bundle}. ${await this.#lateStart(d, bundle)}` };
    if (r.code !== 0) refuse(`It didn't work: ${oneLine(r.stderr || r.stdout || `exit ${r.code}`)}.`);
    return { say: `${did} ${bundle}` };
  }

  /** Starting took too long and was ended; on a busy Mac the app often comes all the same. Says what is in front now, and refuses when it isn't the app. */
  async #lateStart(d: Device, bundle: string): Promise<string> {
    const front = (await this.#look(d).catch(() => undefined))?.app;
    const run = async (program: string, args: string[]) => {
      const r = await this.api.outside.run(program, args, { timeoutMs: SHORT_MS }).catch(() => undefined);
      return r?.code === 0 ? r.stdout.trim() : "";
    };
    const path = await run(XCRUN, ["simctl", "get_app_container", d.udid, bundle, "app"]);
    const name = async (key: string) => (path.startsWith("/") ? run(PLUTIL, ["-extract", key, "raw", "-o", "-", `${path}/Info.plist`]) : "");
    const names = [await name("CFBundleDisplayName"), await name("CFBundleName")];
    if (front && names.includes(front)) return `Starting it took longer than ${START_MS / 60_000} minutes, but it is in front now`;
    return refuse(`${bundle} took longer than ${START_MS / 60_000} minutes to start; this Mac may be busy. ${front === undefined ? "The screen couldn't be read either." : front === "" ? "No app is in front now." : `In front now: app ${JSON.stringify(front)}.`} Read the screen before you repeat it.`);
  }

  async #picture(d: Device, full: boolean): Promise<Content[]> {
    const reading = await this.#look(d).catch(() => undefined);
    const g: Glass = reading?.glass ?? { width: d.points?.width ?? 0, height: d.points?.height ?? 0, turn: "portrait" };
    const dir = await mkdtemp(join(tmpdir(), "preview-screen-"));
    try {
      const file = join(dir, "screen.png");
      const shot = await this.host.screenshotFile(d.udid, file);
      if (!shot.ok) refuse(`No picture of ${nameOf(d)}: ${oneLine(shot.message)}.`);
      const read = async () => {
        const png = await readFile(file);
        if (png.length < 24 || png.toString("hex", 0, 8) !== "89504e470d0a1a0a") refuse("The simulator gave no picture.");
        return { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
      };
      // One pixel for one point, and turned as it is seen: a place in the picture is a place the tool takes. Up to Xcode 26 simctl gives the panel's
      // unturned picture, with Xcode 27 one that is turned already: a wide one says so itself, one that is upside down only by its system.
      const came = await read();
      const size = seenSize(g);
      const done = g.turn === "portrait-upside-down" ? system(d) >= 27_000 : came.width > came.height === size.width > size.height;
      const degrees = done ? 0 : { portrait: 0, "landscape-left": 90, "portrait-upside-down": 180, "landscape-right": 270 }[g.turn];
      const scaled = !full && g.width > 0;
      const to = degrees === 0 ? size : g;
      if (scaled || degrees !== 0) await this.#run(SIPS, [...(scaled ? ["-z", String(to.height), String(to.width)] : []), ...(degrees !== 0 ? ["-r", String(degrees)] : []), file]);
      const { png, width, height } = await read();
      return [{ type: "text", text: `${nameOf(d)}, picture ${width}x${height}${scaled ? ": one pixel is one point, as x and y are here" : g.width > 0 ? `; x and y here are points of ${size.width}x${size.height}` : ""}.` }, { type: "image", data: png.toString("base64"), mimeType: "image/png" }];
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  async #act(d: Device, a: Args): Promise<Act> {
    const value = a.value ?? "";
    const looked = async () => (a.then === undefined ? {} : { before: await this.#look(d) });
    switch (a.do) {
      case "tap": return this.#tap(d, a);
      case "swipe": return this.#swipe(d, a);
      case "path": return this.#path(d, a);
      // Emptying a field needs it not: all is chosen, and deleting again deletes nothing.
      case "type": return repeats(value) || value.length > TYPE_MAX ? this.#single(d, () => this.#type(d, a)) : this.#type(d, a);
      case "key": {
        const key = keyOf(value) ?? refuse('do: "key" takes a key in value: "Enter", "Backspace", "Tab", "Escape", "Space", "Up", "Down", "Left", "Right", or a letter or digit with cmd, shift, alt or ctrl, such as "cmd+a".');
        const seen = await looked();
        return this.#single(d, async () => {
          for (let i = 0; i < (a.times ?? 1); i++) await this.#send(d, { type: "key", code: key.code, ...(key.modifiers.length > 0 ? { modifiers: key.modifiers } : {}) });
          return { say: `Pressed ${value}${(a.times ?? 1) > 1 ? ` ${a.times} times` : ""}`, ...seen };
        });
      }
      case "button": {
        const button = BUTTONS[value.toLowerCase()] ?? refuse(`do: "button" takes one of these in value: ${Object.keys(BUTTONS).join(", ")}.`);
        const seen = await looked();
        for (let i = 0; i < (a.times ?? 1); i++) await this.#send(d, { type: "button", button, ...(a.hold !== undefined ? { duration: a.hold } : {}) }, (a.hold ?? 0) * 1000);
        if (button === "home" && (a.times ?? 1) === 1 && a.hold === undefined && seen.before?.app) {
          const left = (r: Reading) => r.elements.length > 0 && r.app !== seen.before?.app;
          const after = await this.#rest(d, seen.before, left);
          return { say: left(after.reading) ? "Pressed the home button" : "Pressed the home button. Leaving the app wasn't confirmed", ...seen, after };
        }
        return { say: `Pressed the ${value.toLowerCase()} button`, ...seen };
      }
      case "rotate": {
        const to = TURN_VALUES[value.toLowerCase()] ?? refuse(`do: "rotate" takes one of these in value: ${Object.keys(TURN_VALUES).join(", ")}.`);
        const seen = await this.#look(d);
        await this.#run(BAGUETTE, ["orientation", "--udid", d.udid, to]);
        // The helper's program ends once the order is sent. Two equal readings are the screen before the turn on a Mac that is slow: look for the turn itself.
        const after = await this.#rest(d, seen, (r) => r.glass.turn === to);
        const stayed = after.reading.glass.turn !== to;
        return { say: `Turned ${nameOf(d)} to ${value.toLowerCase()}${stayed ? `; the app shows itself ${after.reading.glass.turn}` : ""}`, before: seen, after };
      }
      case "appearance": {
        const to = value.toLowerCase();
        if (to !== "light" && to !== "dark") refuse('do: "appearance" takes "light" or "dark" in value.');
        await this.#run(XCRUN, ["simctl", "ui", d.udid, "appearance", to]);
        return { say: `${nameOf(d)} is ${to} now` };
      }
      case "link": {
        if (!/^[a-z][a-z0-9+.-]*:\S+$/i.test(value) || value.length > 4096) refuse('do: "link" takes a whole link in value, such as https://example.com or myapp://page.');
        const seen = await looked();
        await this.#run(XCRUN, ["simctl", "openurl", d.udid, value]);
        // An app or the system's question comes: until then what is seen is the screen before it.
        const after = seen.before && await this.#rest(d, seen.before, (r) => sameKey(r) !== sameKey(seen.before!));
        return { say: "Opened the link (iOS may ask first whether to open the app)", ...seen, ...(after === undefined ? {} : { after }) };
      }
      case "open": {
        const seen = await looked();
        return { ...await this.#open(d, a, value), ...seen };
      }
      default: return refuse(`There is no do: ${JSON.stringify(a.do)}.`);
    }
  }

  async #start(a: Args, session: string): Promise<string> {
    const all = await this.#list();
    let d: Device;
    if (a.simulator !== undefined) d = this.#asked(all, a.simulator);
    else {
      const mine = this.#mine(session);
      const stopped = all.filter((x) => x.state === "Shutdown" && this.#userOf(x.udid, session) !== "another");
      const phones = stopped.filter((x) => x.name.startsWith("iPhone"));
      d = all.find((x) => x.udid === mine) ?? (phones.length > 0 ? phones : stopped).sort((x, y) => system(y) - system(x) || Number(usual(y)) - Number(usual(x)))[0] ?? refuse('Every simulator is in use. do: "list" shows them.');
    }
    this.#claim(d, a, session);
    if (d.state === "Booted") return `${nameOf(d)} was already running.`;
    const from = Date.now();
    const booted = await this.host.boot({ udid: d.udid }, session);
    if (!booted.ok) {
      this.#users.delete(d.udid);
      refuse(`${nameOf(d)} didn't start: ${oneLine(booted.message)}.`);
    }
    this.#claim(d, a, session);
    // The repair restarts the home screen and ends every app, so it is only right now that it costs nothing.
    if (await this.#shadowed(d.udid)) await this.api.outside.run(BAGUETTE, ["heal", "--udid", d.udid], { timeoutMs: 60_000 }).catch(() => undefined);
    return `Started ${nameOf(d)}, ${d.runtime}, in ${seconds(Date.now() - from)}.`;
  }

  async #listed(session: string): Promise<string> {
    const all = await this.#list();
    const order = ["running", "waiting", "stopped"];
    const sorted = [...all].sort((x, y) => order.indexOf(statusOf(x)) - order.indexOf(statusOf(y)) || system(y) - system(x));
    const shown = sorted.slice(0, LIST_MAX).map((d) => {
      const user = this.#userOf(d.udid, session);
      return `- ${short(d.udid)} · ${d.name} · ${d.runtime} · ${statusOf(d)}${user === undefined || statusOf(d) === "stopped" ? "" : ` · ${user} session`}`;
    });
    return shown.join("\n") + (all.length > LIST_MAX ? `\n[cut: ${LIST_MAX} of ${all.length} simulators; give simulator a name to use one that isn't shown]` : "");
  }

  /** One after the other on one simulator, in the order they came. */
  #inTurn<T>(udid: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.#queues.get(udid) ?? Promise.resolve()).then(fn);
    const tail = run.catch(() => undefined);
    this.#queues.set(udid, tail);
    void tail.then(() => { if (this.#queues.get(udid) === tail) this.#queues.delete(udid); });
    return run;
  }

  /** What the tool answers. A failure is a `Refusal` with one sentence for the agent. */
  async call(a: Args, session: string): Promise<Content[]> {
    const text = (s: string): Content[] => [{ type: "text", text: s }];
    if (a.do === "list") return text(await this.#listed(session));
    if (a.do === "start") {
      const said = await this.#start(a, session);
      return text(said);
    }
    // A live input process is bound to exactly one UDID. A tap or swipe on the
    // session's current device needn't start simctl to enumerate every runtime.
    // Explicit selections, discovery and lifecycle operations still use a fresh list.
    const mine = a.simulator === undefined && ["tap", "swipe", "path", "type", "key", "button"].includes(a.do) ? this.#mine(session) : undefined;
    const lane = mine === undefined ? undefined : this.#lanes.get(mine);
    const d = lane?.input.live ? lane.device : this.#choose(await this.#list(), a, session);
    this.#claim(d, a, session);
    if (a.do === "stop") {
      return this.#inTurn(d.udid, async () => {
        const r = await this.host.shutdown({ udid: d.udid });
        if (!r.ok) refuse(`${nameOf(d)} didn't stop: ${oneLine(r.message)}.`);
        return text(`Stopped ${nameOf(d)}.`);
      });
    }
    const tool = await this.host.fetchTool();
    if (tool.kind !== "ready") refuse(tool.kind === "mac-only" ? "The simulator's helper needs a Mac with Apple silicon." : `The simulator's helper isn't there yet: ${oneLine(tool.error ?? "it is being fetched")}.`);
    return this.#inTurn(d.udid, async () => {
      const done = () => { const u = this.#users.get(d.udid); if (u?.session === session) u.used = Date.now(); };
      try {
        if (a.do === "picture") return await this.#picture(d, a.value === "full");
        if (a.do === "read") {
          if (a.name !== undefined) {
            const { reading, element } = await this.#find(d, a);
            const i = reading.elements.indexOf(element);
            return text(lines(reading.elements.slice(i, element.end), a.from ?? 0, true));
          }
          if (a.x !== undefined || a.y !== undefined) {
            const { element, point } = await this.#target(d, a);
            return text(element === undefined ? `Nothing with a text is at ${point.x},${point.y}.` : line(element, true));
          }
          return text(this.#screen(d, (await this.#rest(d)).reading, a));
        }
        const act = await this.#act(d, a);
        const hub = this.#lanes.get(d.udid)?.shadowed === true ? "\nApple's Device Hub is open and may keep touches and keys from arriving. Stopping and starting this simulator here repairs that; it closes its apps." : "";
        if (a.then === undefined) return text(`${act.say}.${hub}`);
        const { reading, changed, still } = act.after ?? await this.#rest(d, act.before, undefined, a.do === "open");
        const note = `${act.say}.${act.before !== undefined && !changed ? " Nothing on the screen changed." : ""}${still ? "" : " The screen kept on changing; this is how it was last."}${hub}`;
        if (a.then === "picture") return [...text(note), ...await this.#picture(d, false)];
        return text(`${note}\n\n${this.#screen(d, reading, a)}`);
      } finally { done(); }
    });
  }

  // ---- ends ----

  /** The simulator was shut down, by whoever. */
  gone(udid: string): void {
    this.#users.delete(udid);
    this.#turned.delete(udid);
    this.#lag.delete(udid);
    void this.#drop(udid);
  }

  /** A session ended: what it used is free, and a process nobody else uses ends. */
  async ended(session: string): Promise<void> {
    for (const [udid, u] of [...this.#users]) {
      if (u.session !== session) continue;
      this.#users.delete(udid);
      await this.#leave(udid);
    }
  }

  async stop(): Promise<void> {
    this.#users.clear();
    await Promise.all([...this.#lanes.keys()].map((udid) => this.#drop(udid)));
  }

  /** How the picture of a simulator is turned, as last read. */
  turnOf(udid: string): string | undefined { return this.#turned.get(udid); }
}
