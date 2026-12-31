// Background commands and watches (`Bash` with `run_in_background`, `Monitor`) of a session's own runtime on another environment. The runtime
// keeps only what runs on this computer, so the engine keeps these, as it keeps a connector's long work (runtime-sdk/turn-loop/connector-tasks.ts):
//
// * the agent hears at once that it runs there, and at its end how it ended and the last of what it printed, as a finished background command does
//   (`from: "task"`). A watch tells each line as it comes (`event`);
// * a lost link ends nothing: the command goes on there, and its end is told when the link is back (`TreeTools.follow`). One whose environment
//   doesn't come back is said so after `FOLLOW_AWAY_MS`;
// * it stands in the session's background tasks with its output and a stop. The agent's `TaskStop`, the pause and the session's own stop end it too.
//
// What must outlast a restart of this engine is one small file, `<home>/run/far-commands.json` (0600): which command of which session runs where, and
// how much of a watch was told. Its environment waits a while for this engine to read on (`kept-commands.ts`). An entry goes once its end was told.
import { createHash } from "node:crypto";
import type { SessionView } from "@waifucave/moss-protocol";
import type { DurableSessionHost } from "../sessions/durable-host";
import type { DeliveredInput } from "../contracts/session-host";
import type { RoutedOutcome } from "./door";
import type { TreeTools } from "./tools";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";

/** How long a start waits for a command that ends, or is refused, right away: its answer is then the call's own. */
const FIRST_MS = 1_500;
/** The output kept for the session's list of tasks, and what of it its end carries. */
const OUTPUT_MAX = 200_000, END_MAX = 30_000;
/** A watch's lines go together that come within this time, and at most so many characters of them. */
const EVENT_MS = 1_000, EVENT_MAX = 8_000;
const HELD_MAX = 200;
/** How long until an end that couldn't be recorded is told again. */
const TELL_AGAIN_MS = 5_000;
/** `Monitor`'s own time limit when the call names none. */
const WATCH_DEFAULT_MS = 300_000;
export const FAR_PREFIX = "far-";

interface Kept { session: string; callId: string; device: string; computer: string; watch?: true; title: string; startedAt: number; next: number }
interface Held extends Kept {
  id: string;
  stop: AbortController;
  output: string;
  /** Output so far that came as the command ran. */
  streamed: boolean;
  /** A watch's lines that weren't told yet, and the piece of a line that isn't whole. */
  lines: string[];
  part: string;
  flush?: ReturnType<typeof setTimeout>;
  /** Its events and its end are told one after another. */
  telling: Promise<void>;
  away: boolean;
  by?: "person" | "agent" | "pause" | "session";
  /** The session was let act since this engine started: only then does a pause end it. */
  acted: boolean;
}

export interface FarStart {
  session: string;
  callId: string;
  device: string;
  computer: string;
  tool: "Bash" | "Monitor";
  input: Record<string, unknown>;
  /** The door's run of it, kept open in the background (`TreeDoor.runOnOther`). */
  run(input: { command: string; workdir?: string; shell?: string; timeout?: number }, onOutput: (chunk: string, stream: "stdout" | "stderr", next?: number) => void, signal: AbortSignal): Promise<RoutedOutcome>;
}

export interface FarCommandsDeps {
  file: string;
  now(): number;
  host(): Pick<DurableSessionHost, "get" | "deliver" | "taskStarted" | "taskEnded" | "watch"> & Partial<Pick<DurableSessionHost, "unsure" | "whenRead">> | undefined;
  tools(): Pick<TreeTools, "follow"> | undefined;
  /** The pause and the lease (`BotGate`). */
  gate?(): { mayAct(view: Pick<SessionView, "kind">): boolean; watch(fn: () => void): () => void } | undefined;
  log?(line: string): void;
  /** Tests shorten the first wait. */
  firstMs?: number;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : undefined);
const idOf = (callId: string): string => `${FAR_PREFIX}${createHash("sha256").update(callId).digest("hex").slice(0, 12)}`;

/** How a command ended, in words, from what its environment answered. */
function endOf(h: Pick<Held, "computer" | "title" | "watch" | "by">, output: unknown, isError: boolean): { status: "completed" | "failed" | "stopped"; said: string } {
  const what = `${h.watch === true ? "The watch" : "The command"} "${h.title}" on ${h.computer}`;
  const o = (output !== null && typeof output === "object" ? output : {}) as { code?: unknown; timedOut?: unknown; aborted?: unknown; note?: unknown; error?: unknown; message?: unknown };
  const note = typeof o.note === "string" && o.note !== "" ? `\n(${o.note})` : "";
  if (o.aborted === true) return { status: "stopped", said: `${what} was stopped${h.by === "person" ? " by the person" : h.by === "pause" ? " with the pause" : ""}.${note}` };
  if (o.timedOut === true) return { status: "stopped", said: `${what} was ended at its time limit.${note}` };
  if (typeof o.code === "number") return { status: o.code === 0 ? "completed" : "failed", said: `${what} ended with exit code ${o.code}.${note}` };
  const why = typeof output === "string" ? output : typeof o.message === "string" ? o.message : typeof o.error === "string" ? o.error : undefined;
  return { status: isError ? "failed" : "completed", said: `${what} ended${why === undefined ? "" : `: ${why}`}.${note}` };
}

export class FarCommands {
  readonly #o: FarCommandsDeps;
  readonly #held = new Map<string, Held>();
  /** Those of sessions that can't be read now: kept in the file. */
  readonly #unread = new Map<string, Kept>();
  #offs: (() => void)[] = [];
  #watching = false;
  #closed = false;

  constructor(o: FarCommandsDeps) {
    this.#o = o;
  }

  /** Whether this session's background command goes here. */
  takes(session: string): boolean {
    return !this.#closed && this.#held.size < HELD_MAX && this.#o.host()?.get(session) !== undefined;
  }

  /** Starts one; what the agent reads now. `signal`: the call's own, which ends it only while it is starting. */
  async start(o: FarStart, signal: AbortSignal): Promise<{ text: string; isError: boolean }> {
    const command = str(o.input.command);
    if (command === undefined) return { text: `${o.tool} on ${o.computer} needs a command.`, isError: true };
    const watch = o.tool === "Monitor";
    const asked = watch ? (o.input.persistent === true ? undefined : typeof o.input.timeout_ms === "number" ? o.input.timeout_ms : WATCH_DEFAULT_MS) : typeof o.input.timeout === "number" ? o.input.timeout : undefined;
    const workdir = str(o.input.workdir), shell = str(o.input.shell);
    const h = this.#make({
      session: o.session, callId: o.callId, device: o.device, computer: o.computer, ...(watch ? { watch: true as const } : {}),
      title: (str(o.input.description) ?? command).split("\n")[0]!.trim().slice(0, 200), startedAt: this.#o.now(), next: 0,
    });
    const cut = () => h.stop.abort();
    signal.addEventListener("abort", cut, { once: true });
    if (signal.aborted) cut();
    const run = o.run({ command, ...(workdir === undefined ? {} : { workdir }), ...(shell === undefined ? {} : { shell }), ...(asked === undefined ? {} : { timeout: asked }) }, (chunk, stream, next) => this.#heard(h, chunk, stream, next), h.stop.signal)
      .catch((e: unknown): RoutedOutcome => ({ kind: "answered", text: e instanceof Error ? e.message : String(e), isError: true }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const first = await Promise.race([run, new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), this.#o.firstMs ?? FIRST_MS); })]);
    clearTimeout(timer);
    signal.removeEventListener("abort", cut);
    if (first !== undefined) {
      clearTimeout(h.flush);
      if (first.kind === "denied") return { text: first.reason, isError: true };
      if (first.kind !== "answered") return { text: `The command couldn't be run on ${o.computer}.`, isError: true };
      const raw = first.raw;
      if (raw === undefined || raw === null) return { text: first.text, isError: first.isError };
      return { text: this.#endText(h, endOf(h, raw, first.isError).said, raw), isError: first.isError };
    }
    this.#begin(h, command);
    if (h.lines.length > 0) h.flush ??= setTimeout(() => this.#events(h), EVENT_MS);
    this.#save();
    void run.then((out) => this.#ended(h, out.kind === "answered" ? out.raw ?? out.text : out.kind === "denied" ? out.reason : "it couldn't be run there", out.kind !== "answered" || out.isError));
    return {
      text: watch
        ? `Watching on ${o.computer} as task ${h.id}. Each line it prints arrives as a message, and so does its end. TaskStop with that id ends it.`
        : `Runs in the background on ${o.computer} as task ${h.id}. You'll be told when it ends, with the last of what it printed; don't wait for it. TaskStop with that id ends it.`,
      isError: false,
    };
  }

  /** After a start, once the sessions are up: what ran goes on, and what ended meanwhile is told. */
  restore(): void {
    const file = readJson(this.#o.file) as { v?: unknown; commands?: unknown } | undefined;
    const listed = file?.v === 1 && Array.isArray(file.commands) ? (file.commands as Kept[]).slice(0, HELD_MAX) : [];
    const host = this.#o.host();
    if (host === undefined) return;
    for (const k of listed) {
      if (k === null || typeof k !== "object" || ![k.session, k.callId, k.device, k.computer, k.title].every((x) => typeof x === "string" && x !== "") || typeof k.startedAt !== "number" || !Number.isInteger(k.next)) continue;
      if (this.#held.has(idOf(k.callId))) continue;
      const begin = () => {
        this.#unread.delete(k.callId);
        if (this.#closed) return;
        const h = this.#make({ session: k.session, callId: k.callId, device: k.device, computer: k.computer, ...(k.watch === true ? { watch: true as const } : {}), title: k.title, startedAt: k.startedAt, next: k.watch === true ? k.next : 0 });
        const view = host.get(k.session);
        // Its session is gone, or the person stopped it: nobody is left to tell.
        if (view === undefined || view.status === "stopped" || view.status === "failed") h.stop.abort();
        else this.#begin(h);
        void this.#follow(h).then(() => this.#save());
      };
      if (host.unsure?.(k.session) === true && host.whenRead !== undefined) { this.#unread.set(k.callId, k); host.whenRead(k.session, begin); } else begin();
    }
    this.#save();
  }

  async #follow(h: Held): Promise<void> {
    const tools = this.#o.tools();
    if (tools === undefined) return;
    try {
      const r = await tools.follow({ session: h.session, callId: h.callId, device: h.device, computer: h.computer, next: h.next, onOutput: (chunk, stream, next) => this.#heard(h, chunk, stream, next), signal: h.stop.signal });
      this.#ended(h, r.output, r.isError);
    } catch (e) {
      if (!this.#closed) this.#ended(h, e instanceof Error ? e.message : String(e), true);
    }
  }

  /** The engine stops: the commands go on where they run, and the next start reads on in them. */
  close(): void {
    this.#closed = true;
    for (const off of this.#offs.splice(0)) off();
    for (const h of this.#held.values()) clearTimeout(h.flush);
  }

  /** The agent's own stop (`TaskStop`): it reads the answer at once, and is told nothing more. Null for any other task. */
  stopFor(session: string, id: string): { text: string; isError: boolean } | null {
    const h = this.#held.get(id);
    if (h === undefined || h.session !== session) return null;
    this.#stop(h, "agent");
    return { text: h.away ? `${h.computer} is out of reach now: ${id} is stopped there as soon as it is back.` : `Stopped ${id} on ${h.computer}.`, isError: false };
  }

  #stop(h: Held, by: NonNullable<Held["by"]>): void {
    h.by ??= by;
    h.stop.abort();
  }

  #make(k: Kept): Held {
    return { ...k, id: idOf(k.callId), stop: new AbortController(), output: "", streamed: false, lines: [], part: "", telling: Promise.resolve(), away: false, acted: false };
  }

  #begin(h: Held, command?: string): void {
    this.#held.set(h.id, h);
    const host = this.#o.host();
    if (!this.#watching && host !== undefined) {
      this.#watching = true;
      this.#offs.push(host.watch((v) => { if (v.status === "stopped" || v.status === "failed") for (const x of this.#held.values()) if (x.session === v.id) this.#stop(x, "session"); }));
      const gate = this.#o.gate?.();
      if (gate !== undefined) this.#offs.push(gate.watch(() => this.#paused()));
    }
    this.#paused();
    host?.taskStarted(h.session, h.id, {
      title: h.title, kind: "command", far: true, step: h.callId, startedAt: h.startedAt, ...(command === undefined ? {} : { command }),
      note: () => (h.away ? `${h.computer} can't be reached now; it goes on there` : `On ${h.computer}`), read: () => h.output, stop: () => this.#stop(h, "person"),
    });
  }

  /** The pause ends a session's background commands, there as here. */
  #paused(): void {
    const gate = this.#o.gate?.(), host = this.#o.host();
    if (gate === undefined || host === undefined) return;
    for (const h of this.#held.values()) {
      const view = host.get(h.session);
      if (view === undefined) continue;
      if (gate.mayAct(view)) h.acted = true;
      else if (h.acted) this.#stop(h, "pause");
    }
  }

  #heard(h: Held, chunk: string, stream: "stdout" | "stderr", next?: number): void {
    h.away = chunk.startsWith("\n[MOSS: the link");
    h.streamed ||= !h.away;
    h.output = `${h.output}${chunk}`.slice(-OUTPUT_MAX);
    if (next !== undefined) h.next = next;
    if (h.watch !== true || stream !== "stdout") return;
    const lines = `${h.part}${chunk}`.split("\n");
    h.part = lines.pop()!.slice(-EVENT_MAX);
    h.lines.push(...lines.filter((l) => l.trim() !== ""));
    if (h.lines.length > 0 && this.#held.has(h.id)) h.flush ??= setTimeout(() => this.#events(h), EVENT_MS);
  }

  /** What a watch printed since the last time. */
  #events(h: Held): void {
    clearTimeout(h.flush);
    h.flush = undefined;
    const all = h.lines.splice(0).join("\n");
    if (all === "" || this.#closed || h.by !== undefined) return;
    const text = all.length > EVENT_MAX ? `(${all.length - EVENT_MAX} characters before this are left out)\n${all.slice(-EVENT_MAX)}` : all;
    h.telling = h.telling.then(async () => {
      try {
        await this.#o.host()?.deliver(h.session, { from: "task", task: h.id, status: "event", text });
        this.#save();
      } catch (e) {
        this.#o.log?.(`far commands: a line of ${h.id} wasn't told: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
  }

  #endText(h: Held, said: string, raw: unknown): string {
    const o = (raw !== null && typeof raw === "object" ? raw : {}) as { stdout?: unknown; stderr?: unknown };
    // (A holder too old to send output as it comes gives it with the end.)
    const printed = (h.streamed ? h.output : [o.stdout, o.stderr].filter((s) => typeof s === "string" && s !== "").join("\n")).trimEnd();
    if (printed === "") return said;
    return printed.length > END_MAX ? `${said}\nThe last ${END_MAX} characters of its output:\n${printed.slice(-END_MAX)}` : `${said}\nIts output:\n${printed}`;
  }

  #ended(h: Held, output: unknown, isError: boolean): void {
    // (The engine's own stop isn't the command's.)
    if (this.#closed) return;
    if (h.watch === true) {
      if (h.part.trim() !== "") h.lines.push(h.part);
      this.#events(h);
    }
    const end = endOf(h, output, isError);
    const host = this.#o.host();
    if (this.#held.has(h.id)) host?.taskEnded(h.session, h.id, end.status === "failed", end.status === "stopped");
    // Who stopped it knows; a session that ended hears nothing.
    if (h.by === "agent" || h.by === "session" || !this.#held.has(h.id)) return this.#gone(h);
    const input: DeliveredInput = { from: "task", task: h.id, status: end.status, text: h.watch === true ? end.said : this.#endText(h, end.said, output), deliveryId: `far-command:${h.id}` };
    const tell = async (): Promise<void> => {
      if (this.#closed) return;
      try {
        if (host?.get(h.session) !== undefined) await host.deliver(h.session, input);
        this.#gone(h);
      } catch (e) {
        this.#o.log?.(`far commands: the end of ${h.id} wasn't told yet: ${e instanceof Error ? e.message : String(e)}`);
        const view = host?.get(h.session);
        if (view === undefined || view.status === "stopped" || view.status === "failed") return this.#gone(h);
        const again = setTimeout(() => void tell(), TELL_AGAIN_MS);
        (again as { unref?: () => void }).unref?.();
      }
    };
    h.telling = h.telling.then(tell);
  }

  #gone(h: Held): void {
    this.#held.delete(h.id);
    this.#save();
  }

  #save(): void {
    const commands = [...this.#held.values(), ...this.#unread.values()].map(({ session, callId, device, computer, watch, title, startedAt, next }): Kept => ({ session, callId, device, computer, ...(watch === true ? { watch } : {}), title, startedAt, next }));
    try {
      writeJsonAtomic(this.#o.file, { v: 1, commands }, { mode: 0o600 });
    } catch (e) {
      this.#o.log?.(`far commands: the running ones couldn't be written down: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
