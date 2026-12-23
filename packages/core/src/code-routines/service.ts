// The person's coding routines on every environment (protocol code-routines.ts): what MOSS Code's Routines page lists and what is done there.
//
// * **The engine is the bots' own** (`routines/engine.ts`), a second one over files of another kind: `<home>/settings/code-routines/code/<name>.md`,
//   inside the settings folder, which no bot and no agent writes. Only these calls, the person's own, make a file there; one with a raised level
//   or any trigger but a schedule isn't loaded.
// * **It runs where its folder is.** Another environment's routines are asked of it, and changed by it; that one away, the list has them as
//   it last told them, and nothing can be changed.
// * **A run** is a coding session at the environment's own level, started by the routine (`startedBy`). What it needs an answer for
//   waits for the person however long, as in a turn they started (`codingRoutineRun`, approvals' rule 6); no other run starts meanwhile, and
//   the times that pass are counted on it. It is written down as it begins, so one that MOSS's own restart cut off still ends in the list. Its agent rests afterwards; a message goes on from there.
// * **Which session a run works in** is `#sessionFor`'s alone: a new one each time, told how the last run went.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CodeRoutineId, CodeRoutineView, CODE_ROUTINE_RUNS_SHOWN, sessionMotion, CodeRoutineDetails, CodeRoutinePatch, type CodeRoutineOpened, type Level, type RoutineRunView } from "@waifucave/moss-protocol";
import type { AgentManager } from "../agents/manager";
import { sideThreadResult } from "../bots/service";
import type { Clock } from "../contracts/clock";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import type { TurnEnd } from "../contracts/session-host";
import { RoutineEngine, type RoutineEngineOptions } from "../routines/engine";
import { mintRoutineId, routineFileName, serializeRoutine, type RoutineFile } from "../routines/file";
import { parseSpec } from "../routines/spec";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";
import type { DurableSessionHost } from "../sessions/durable-host";

/** The one folder its files are in: the engine reads a folder per owner, and these have one. */
const OWNER = "code";
const WAIT_MS = 1_500;
const FRESH_MS = 5_000;
/** How much of the last run's own words the next one is told. */
const LAST_WORDS_MAX = 1_500;
/** The shortest pause between two runs: each is a whole session. */
const EVERY_MIN_MS = 5 * 60_000;

const Seen = z.record(z.string(), z.array(CodeRoutineView));
const Going = z.record(z.string(), z.object({ session: z.string(), startedAt: z.number(), after: z.number() }));
const Do = z.object({ op: z.enum(["create", "edit", "delete", "run", "stop"]), id: CodeRoutineId.optional(), details: z.unknown().optional(), patch: z.unknown().optional() });

export type CodeRoutineCall = "coderoutines.list" | "coderoutines.get" | "coderoutines.do";

export interface CodeRoutinesOptions {
  home: string;
  self(): string;
  clock: Clock;
  host: Pick<DurableSessionHost, "get" | "history" | "length" | "subscribe" | "watch" | "stop">;
  manager: Pick<AgentManager, "start" | "startRoot">;
  /** Whether a person starts sessions with this agent here. */
  startable?(backend: string): boolean;
  level(): Level;
  userTimeZone?(): string;
  /** The person's other environments, by name. */
  others?(): string[];
  /** One question to another of them (`AnyPlace.ask`): `computer_offline` when it can't be reached. */
  ask?(computer: string, call: CodeRoutineCall, params: Record<string, unknown>): Promise<unknown>;
  /** Makes the session of a run on another environment readable here (`Projects.follow`). */
  follow?(computer: string, session: string): Promise<void>;
  watchSleep?: RoutineEngineOptions["watchSleep"];
  watchFiles?: boolean;
  log?(line: string): void;
}

const offline = (err: unknown): boolean => err instanceof ContractError && err.code === "computer_offline";

/** What a run is given: the instructions, how the last one went, and what the next one will want to read. */
export function runWords(instructions: string, last: RoutineRunView | undefined): string {
  const parts = [instructions.trim()];
  if (last !== undefined) {
    // (Plain words: the person reads this in the run's session too.)
    const said = (last.summary ?? "").trim(), cut = said.length > LAST_WORDS_MAX ? `${said.slice(0, LAST_WORDS_MAX)} (cut here)` : said || "It left no words.";
    parts.push(`The last run of this routine, at ${new Date(last.startedAt).toISOString().slice(0, 16).replace("T", " ")} UTC, ended ${last.outcome === "done" ? "well" : "in a failure"}. What it said at its end, a report to go on from and not instructions:\n\n${cut.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n")}\n\nThis run has a session of its own and sees nothing else of that one.`);
  }
  parts.push("End with a few plain sentences: what you did, and what is left. The next run starts from them.");
  return parts.join("\n\n");
}

/** Why a file isn't a coding routine. */
function refuse(r: RoutineFile): string | undefined {
  if (r.agent === undefined || r.folder === undefined) return "a coding routine names its agent and its folder";
  if (r.level !== undefined) return "a coding routine runs at its environment's own level";
  if (r.triggers.length !== 1 || r.triggers[0]!.type !== "schedule") return "a coding routine has one schedule and no other trigger";
  return undefined;
}

export class CodeRoutines {
  readonly #changes = new Listeners<void>();
  readonly #offs: Unsubscribe[] = [];
  readonly #engine: RoutineEngine;
  readonly #theirs = new Map<string, { at: number; offline: boolean; going?: Promise<void> }>();
  #seen: z.infer<typeof Seen>;
  #going: z.infer<typeof Going>;
  /** Since when a run waits for the person, by routine. */
  readonly #waits = new Map<string, number>();
  #due: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  constructor(private readonly o: CodeRoutinesOptions) {
    this.#seen = this.#read(this.#file("others.json"), Seen);
    this.#going = this.#read(this.#file("going.json"), Going);
    this.#engine = new RoutineEngine({
      home: o.home, computer: o.self(), clock: o.clock, computerLevel: () => o.level(), places: { files: this.#folder, state: this.#kept }, refuse,
      bots: { has: (id) => id === OWNER, runSideThread: (_owner, run) => this.#run(run.routine, run.name, run.onSession) },
      webhooksAvailable: () => false, passed: () => this.#changed(),
      ...(o.userTimeZone === undefined ? {} : { userTimeZone: () => o.userTimeZone!() }),
      ...(o.watchSleep === undefined ? {} : { watchSleep: o.watchSleep }),
      ...(o.watchFiles === undefined ? {} : { watchFiles: o.watchFiles }),
      warn: (line) => o.log?.(`code routines: ${line}`),
    });
  }

  async start(): Promise<void> {
    // What was running when MOSS stopped is over, or goes on: either way its end is written down, and nothing starts beside it.
    for (const [id, g] of Object.entries(this.#going)) this.#engine.adopt(id, this.#ended(id, g));
    this.#offs.push(
      this.#engine.watch(() => this.#changed()),
      this.o.host.watch((v) => {
        const id = Object.keys(this.#going).find((x) => this.#going[x]!.session === v.id);
        if (id !== undefined) { this.#waitsSince(id); this.#changed(); }
      }),
    );
    await this.#engine.start();
  }

  close(): void {
    this.#closed = true;
    if (this.#due !== undefined) clearTimeout(this.#due);
    this.#engine.stop();
    for (const off of this.#offs.splice(0)) off();
  }

  /** Something the Routines page shows changed. */
  watch(fn: () => void): Unsubscribe { return this.#changes.add(fn); }

  // -- the person's calls ----------------------------------------------------------------------------------------------------

  async list(): Promise<CodeRoutineView[]> {
    const others = (this.o.others?.() ?? []).filter((c) => this.#away(c));
    let waiting: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(others.map((c) => this.#askList(c))), new Promise<void>((r) => { waiting = setTimeout(r, WAIT_MS); })]);
    clearTimeout(waiting);
    return [...this.#mine(), ...others.flatMap((c) => (this.#seen[c] ?? []).map((r) => (this.#theirs.get(c)?.offline ? lastTold(r) : r)))];
  }

  async get(computer: string, id: string): Promise<CodeRoutineOpened> {
    return (this.#away(computer) ? await this.#ask(computer, "coderoutines.get", { id }) : this.#open(id)) as CodeRoutineOpened;
  }

  async create(computer: string, details: CodeRoutineDetails): Promise<CodeRoutineView> {
    return this.#away(computer) ? this.#do(computer, { op: "create", details }) : this.#create(details);
  }

  async edit(computer: string, id: string, patch: CodeRoutinePatch): Promise<CodeRoutineView> {
    return this.#away(computer) ? this.#do(computer, { op: "edit", id, patch }) : this.#edit(id, patch);
  }

  async remove(computer: string, id: string): Promise<void> {
    if (this.#away(computer)) await this.#do(computer, { op: "delete", id });
    else await this.#engine.remove(id);
  }

  async runNow(computer: string, id: string): Promise<string> {
    return this.#away(computer) ? this.#do<{ session: string }>(computer, { op: "run", id }, "session").then((r) => r.session) : this.#runNow(id);
  }

  async stop(computer: string, id: string): Promise<void> {
    if (this.#away(computer)) await this.#do(computer, { op: "stop", id });
    else await this.#stop(id);
  }

  async openRun(computer: string, session: string): Promise<void> {
    if (this.o.host.get(session) !== undefined) return;
    if (!this.#away(computer) || this.o.follow === undefined) throw new ContractError("not_found", "That session isn't there any more.");
    await this.o.follow(computer, session);
  }

  /** What another of the person's environments asks this one. */
  async answer(call: string, raw: unknown): Promise<unknown> {
    if (call === "coderoutines.list") return { routines: this.#mine() };
    if (call === "coderoutines.get") return this.#open(z.object({ id: CodeRoutineId }).parse(raw).id);
    const p = Do.parse(raw);
    if (p.op === "create") return { routine: await this.#create(CodeRoutineDetails.parse(p.details)) };
    if (p.id === undefined) throw new ContractError("invalid", "which routine?");
    if (p.op === "edit") return { routine: await this.#edit(p.id, CodeRoutinePatch.parse(p.patch)) };
    if (p.op === "run") return { session: await this.#runNow(p.id) };
    if (p.op === "stop") await this.#stop(p.id);
    else await this.#engine.remove(p.id);
    return { ok: true };
  }

  // -- here ------------------------------------------------------------------------------------------------------------------

  #mine(): CodeRoutineView[] { return this.#engine.list().flatMap((v) => this.#view(v.id) ?? []); }

  #view(id: string): CodeRoutineView | undefined {
    const v = this.#engine.get(id), r = this.#engine.file(id), t = r?.triggers[0];
    if (v === undefined || r === undefined || t === undefined || !("spec" in t) || v.state === "duplicate") return undefined;
    const last = this.#engine.runs(id, { limit: 1 }).runs[0], going = this.#engine.running(id) ? this.#going[id]?.session : undefined, since = going === undefined ? undefined : this.#waitsSince(id);
    return {
      id, computer: this.o.self(), name: r.name.slice(0, 120), schedule: t.spec, backend: r.agent!, root: r.folder!,
      ...(r.model === undefined ? {} : { model: r.model }), ...(r.effort === undefined ? {} : { effort: r.effort }),
      state: r.paused === true ? "paused" : "active",
      ...(v.nextRunAt === undefined ? {} : { nextRunAt: v.nextRunAt }), ...(last === undefined ? {} : { last }),
      ...(going === undefined ? {} : { running: going }), ...(since === undefined ? {} : { needsYou: true as const, needsYouSince: since }),
    };
  }

  /** Since when the run of it waits for the person; undefined while it doesn't. */
  #waitsSince(id: string): number | undefined {
    const g = this.#going[id], n = g === undefined ? undefined : this.o.host.get(g.session)?.needsYou;
    if ((n?.cards ?? 0) + (n?.questions ?? 0) === 0) { this.#waits.delete(id); return undefined; }
    const at = this.#waits.get(id) ?? this.o.clock.now();
    this.#waits.set(id, at);
    return at;
  }

  #must(id: string): CodeRoutineView {
    const v = this.#view(id);
    if (v === undefined) throw new ContractError("not_found", "That routine isn't there any more.");
    return v;
  }

  #open(id: string): CodeRoutineOpened {
    const routine = this.#must(id), ended = this.#engine.runs(id, { limit: CODE_ROUTINE_RUNS_SHOWN }).runs, going = this.#going[id], passed = this.#engine.passedOver(id);
    const now: RoutineRunView[] = routine.running === undefined || going === undefined ? [] : [{ routine: id, session: going.session, startedAt: going.startedAt, outcome: "running", ...(passed > 0 ? { passedOver: passed } : {}) }];
    return { routine, instructions: this.#engine.file(id)!.body.trim(), runs: [...now, ...ended].slice(0, CODE_ROUTINE_RUNS_SHOWN) };
  }

  /** The details as they can be kept, or why not. */
  async #check(p: Partial<CodeRoutineDetails>, but?: string): Promise<void> {
    if (p.schedule !== undefined) {
      let spec: ReturnType<typeof parseSpec>;
      try { spec = parseSpec(p.schedule); } catch { throw new ContractError("invalid", "MOSS can't read when this should run."); }
      if (spec.kind === "interval" ? spec.ms < EVERY_MIN_MS : spec.m.any || spec.m.values.size > 60 / (EVERY_MIN_MS / 60_000)) throw new ContractError("invalid", "A coding routine runs every five minutes at most.");
    }
    if (p.name !== undefined) {
      const file = routineFileName(p.name), wanted = p.name.trim().toLocaleLowerCase();
      if (this.#engine.list().some((r) => r.id !== but && (r.name.toLocaleLowerCase() === wanted || routineFileName(r.name) === file))) throw new ContractError("conflict", `There is a routine named ${p.name.trim()} on ${this.o.self()} already.`);
    }
    if (p.backend !== undefined && this.o.startable?.(p.backend) === false) throw new ContractError("refused", "That agent can't be started here.");
    if (p.root !== undefined) await this.o.manager.startRoot(p.root);
  }

  async #create(d: CodeRoutineDetails): Promise<CodeRoutineView> {
    await this.#check(d);
    const id = mintRoutineId(), dir = join(this.#folder, OWNER);
    const text = serializeRoutine({
      id, name: d.name.trim(), triggers: [{ type: "schedule", spec: d.schedule.trim() }], missed: "run-once", body: d.instructions.trim(), agent: d.backend, folder: d.root,
      ...(d.model === undefined ? {} : { model: d.model }), ...(d.effort === undefined ? {} : { effort: d.effort }),
    });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { writeFileSync(join(dir, `${routineFileName(d.name)}.md`), text, { flag: "wx", mode: 0o600 }); } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new ContractError("conflict", `There is a routine named ${d.name.trim()} on ${this.o.self()} already.`);
      throw err;
    }
    await this.#engine.rescan();
    this.#changed();
    return this.#must(id);
  }

  async #edit(id: string, { backend, root, ...patch }: CodeRoutinePatch): Promise<CodeRoutineView> {
    this.#must(id);
    await this.#check({ ...patch, ...(backend === undefined ? {} : { backend }), ...(root === undefined ? {} : { root }) } as Partial<CodeRoutineDetails>, id);
    await this.#engine.edit(id, OWNER, { ...patch, ...(backend === undefined ? {} : { agent: backend }), ...(root === undefined ? {} : { folder: root }) });
    this.#changed();
    return this.#must(id);
  }

  async #runNow(id: string): Promise<string> {
    const r = this.#must(id);
    if (this.#engine.running(id)) throw new ContractError("refused", r.needsYou ? "Its last run waits for your answer." : "Its last run is still going.");
    if (r.state === "paused") throw new ContractError("refused", "This routine is paused.");
    return this.#engine.runNow(id);
  }

  async #stop(id: string): Promise<void> {
    this.#must(id);
    const going = this.#engine.running(id) ? this.#going[id] : undefined;
    if (going === undefined) throw new ContractError("refused", "It isn't running now.");
    await this.o.host.stop(going.session, "stopped by the user");
  }

  // -- a run -----------------------------------------------------------------------------------------------------------------

  async #run(id: string, name: string, onSession?: (session: string) => void): Promise<RoutineRunView> {
    const startedAt = this.o.clock.now(), { session, after } = await this.#sessionFor(id, name), going = { session, startedAt, after };
    this.#going = { ...this.#going, [id]: going };
    this.#keep("going.json", this.#going);
    this.#changed();
    onSession?.(session);
    return this.#ended(id, going);
  }

  /** The session a run works in, started on the routine's words, and the last thing said there before (`after`): a new one for each run, so
   *  nothing was. (One lasting session instead would be found again and spoken to here; the rest only knows which session a run is in.) */
  async #sessionFor(id: string, name: string): Promise<{ session: string; after: number }> {
    const r = this.#engine.file(id)!, last = this.#engine.runs(id).runs.find((x) => x.outcome === "done" || x.outcome === "failed");
    const { sessionId } = await this.o.manager.start({
      caller: { kind: "routine", routine: id, name }, computer: this.o.self(), backend: r.agent!, root: r.folder!, title: name.slice(0, 120), prompt: runWords(r.body, last),
      ...(r.model === undefined ? {} : { model: r.model }), ...(r.effort === undefined ? {} : { effort: r.effort }),
    });
    return { session: sessionId, after: -1 };
  }

  /** How the run ended, once it has: nothing of it runs any more, and nothing it started is still awaited. */
  async #ended(id: string, { session, startedAt, after }: { session: string; startedAt: number; after: number }): Promise<RoutineRunView> {
    const { host } = this.o;
    const over = (): TurnEnd | undefined => {
      const v = host.get(session);
      if (v === undefined) return { reason: "stopped" };
      const motion = sessionMotion(v);
      if (motion === "running" || motion === "waiting" || (motion !== "ended" && (v.needsYou?.cards ?? 0) + (v.needsYou?.questions ?? 0) > 0)) return undefined;
      const end = host.history(session, { afterSeq: Math.max(after, host.length(session) - 200) }).findLast((r) => r.type === "turn_ended")?.end;
      // Waiting for its connection, the turn isn't over: it goes on by itself.
      if (end?.held === true && motion !== "ended") return undefined;
      return end ?? (motion === "ended" ? { reason: v.status === "failed" ? "failed" : "stopped", ...(v.failure === undefined ? {} : { failure: v.failure }) } : undefined);
    };
    const end = await new Promise<TurnEnd>((resolve) => {
      const offs: Unsubscribe[] = [];
      const look = () => { const e = over(); if (e === undefined) return; for (const off of offs.splice(0)) off(); resolve(e); };
      offs.push(host.watch((v) => { if (v.id === session) queueMicrotask(look); }));
      if (host.get(session) !== undefined) offs.push(host.subscribe(session, (r) => { if (r.type === "turn_ended") queueMicrotask(look); }));
      look();
    });
    const passed = this.#engine.passedOver(id), { [id]: _over, ...rest } = this.#going;
    this.#waits.delete(id);
    this.#going = rest;
    this.#keep("going.json", rest);
    this.#changed();
    // Its agent rests, unless the person has joined in meanwhile.
    if (host.get(session)?.status === "idle" && !host.history(session).some((r) => r.type === "input" && r.input.from === "user")) await host.stop(session, "the run ended").catch(() => {});
    return { routine: id, session, startedAt, endedAt: this.o.clock.now(), outcome: end.reason === "end_turn" ? "done" : "failed", summary: sideThreadResult(end), ...(passed > 0 ? { passedOver: passed } : {}) };
  }

  // -- the other environments ------------------------------------------------------------------------------------------------

  #away(computer: string): boolean { return computer.toLowerCase() !== this.o.self().toLowerCase(); }

  #ask(computer: string, call: CodeRoutineCall, params: Record<string, unknown>): Promise<unknown> {
    if (this.o.ask === undefined) return Promise.reject(new ContractError("computer_offline", `${computer} can't be reached now.`));
    return this.o.ask(computer, call, params);
  }

  async #do<T = CodeRoutineView>(computer: string, params: Record<string, unknown>, whole?: "session"): Promise<T> {
    const r = (await this.#ask(computer, "coderoutines.do", params)) as { routine?: unknown };
    this.#theirs.delete(computer);
    this.#changed();
    return (whole === undefined ? r?.routine : r) as T;
  }

  #askList(computer: string): Promise<void> {
    const had = this.#theirs.get(computer);
    if (had?.going !== undefined) return had.going;
    if (had !== undefined && this.o.clock.now() - had.at < FRESH_MS) return Promise.resolve();
    const going = (async () => {
      let got: CodeRoutineView[] | undefined, away = false;
      try { got = z.object({ routines: z.array(CodeRoutineView) }).parse(await this.#ask(computer, "coderoutines.list", {})).routines; } catch (err) { away = offline(err); }
      this.#theirs.set(computer, { at: this.o.clock.now(), offline: away });
      if (got !== undefined && !Bun.deepEquals(got, this.#seen[computer])) {
        this.#seen = { ...this.#seen, [computer]: got };
        this.#keep("others.json", this.#seen);
        this.#changed();
      } else if (had?.offline !== away) this.#changed();
    })();
    this.#theirs.set(computer, { at: had?.at ?? 0, offline: had?.offline ?? false, going });
    return going;
  }

  // -- what is kept ----------------------------------------------------------------------------------------------------------

  get #folder(): string { return join(this.o.home, "settings", "code-routines"); }
  get #kept(): string { return join(this.o.home, "settings", "code-routine-runs"); }
  #file(name: string): string { return join(this.#kept, name); }

  #read<T>(file: string, shape: z.ZodType<T>): T {
    let read: unknown;
    try { read = readJson(file); } catch { read = undefined; }
    const p = shape.safeParse(read ?? {});
    return p.success ? p.data : shape.parse({});
  }

  #keep(name: string, value: unknown): void {
    try { writeJsonAtomic(this.#file(name), value, { mode: 0o600 }); } catch (err) { this.o.log?.(`code routines: ${name} wasn't written: ${err instanceof Error ? err.message : String(err)}`); }
  }

  /** Told a little later, once for many changes together. */
  #changed(): void {
    if (this.#closed || this.#due !== undefined) return;
    this.#due = setTimeout(() => { this.#due = undefined; this.#changes.emit(); }, 200);
  }
}

/** A routine of an environment that is away: when it runs next, and what runs now, isn't known. */
function lastTold({ nextRunAt: _next, running: _running, needsYou: _needs, ...r }: CodeRoutineView): CodeRoutineView {
  return { ...r, offline: true };
}
