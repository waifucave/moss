// The person's coding projects on every environment: what the Projects page lists, what a project's page shows, and what is done to one.
//
// * **Its record** (`store.ts`) is on every environment. Its sessions are on the one its main agent runs on, which answers for them
//   (`projects.get`, `projects.states`); that one away, the page has the sessions kept here and says so.
// * **Reading a session of it here** (`openSession`): the environment that keeps it hands this one a copy, which follows from then on as
//   that of any session started from here does (agents/hand-over.ts).
// * **Suggestions** are made once, where the folder is, when a project begins; a try that failed is made again only at the engine's next
//   start, and none once the person has said something.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  ProjectOpened, ProjectState, ProjectSuggestion, SessionId, SessionView, sessionMotion, type ProjectPatch, type ProjectRecord, type ProjectView,
} from "@waifucave/moss-protocol";
import { Began } from "../agents/hand-over";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import type { SessionRecord } from "../contracts/session-host";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";
import type { DurableSessionHost, HandedMeta } from "../sessions/durable-host";
import { askingWords, lookAt, suggestionsOf } from "./suggest";

const SESSIONS_MAX = 1_000;
const PAGE_RECORDS = 500;
const PAGE_BYTES = 2 * 1024 * 1024;
/** How long the list waits for another environment before it shows what it has. */
const WAIT_MS = 1_500;
const FRESH_MS = 5_000;

const States = z.object({ states: z.record(SessionId, ProjectState) });
const Theirs = z.object({ sessions: z.array(SessionView).max(SESSIONS_MAX), suggestions: ProjectOpened.shape.suggestions, looking: ProjectOpened.shape.looking, state: ProjectState });
const Page = Began.extend({ more: z.boolean() });
const Follow = z.object({ session: SessionId, after: z.number().int().min(-1) });
const Made = z.record(z.string(), z.object({ at: z.number(), items: z.array(ProjectSuggestion) }));

type Host = Pick<DurableSessionHost, "projects" | "icons" | "list" | "get" | "history" | "watch" | "keptHere" | "keepHere" | "handed" | "handedMeta" | "follow" | "ingest" | "length" | "finishProject">;

export interface ProjectsOptions {
  home: string;
  self(): string;
  host: Host;
  now(): number;
  /** One question to another of the person's environments (`AnyPlace.ask`): `computer_offline` when it can't be reached. */
  ask?(computer: string, call: "projects.get" | "projects.states" | "projects.follow" | "projects.finish", params: Record<string, unknown>): Promise<unknown>;
  /** A folder of this environment on its disk. */
  folder?(root: string): Promise<string>;
  /** Whether the person's read rules keep a file back. */
  keptBack?(path: string): boolean;
  suggest?(words: string, model?: string): Promise<string>;
  log?(line: string): void;
}

const offline = (err: unknown): boolean => err instanceof ContractError && err.code === "computer_offline";

export class Projects {
  readonly #changes = new Listeners<void>();
  readonly #offs: Unsubscribe[] = [];
  readonly #theirs = new Map<string, { at: number; states: Record<string, ProjectState>; offline: boolean; going?: Promise<void> }>();
  readonly #tried = new Set<string>();
  /** Those whose suggestions are being made now. */
  readonly #looking = new Set<string>();
  readonly #opening = new Map<string, Promise<void>>();
  #made: z.infer<typeof Made> | undefined;
  #due: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  constructor(private readonly o: ProjectsOptions) {}

  start(): void {
    const { host } = this.o;
    // A project from before there were records: what it is called and whether it is pinned are its main session's.
    for (const v of host.list()) {
      if (!this.#lead(v) || !host.keptHere(v.id) || host.projects.get(v.id) !== undefined || v.root === undefined || v.backend === undefined) continue;
      try {
        host.projects.put(v.id, { name: (v.title ?? v.project!.name).slice(0, 120), ...(v.pinned ? { pinned: true } : {}), computer: v.computer, root: v.root, backend: v.backend, createdAt: v.startedAt, updatedAt: v.startedAt });
      } catch (err) { this.o.log?.(`projects: ${v.id} has no record: ${err instanceof Error ? err.message : String(err)}`); }
    }
    this.#offs.push(
      host.projects.watch(() => this.#changed()),
      host.watch((v) => { if (v.project === undefined && host.projects.get(v.id) === undefined) return; this.#changed(); if (this.#lead(v)) void this.#suggest(v); }),
    );
    for (const v of host.list()) if (this.#lead(v)) void this.#suggest(v);
  }

  close(): void {
    this.#closed = true;
    if (this.#due !== undefined) clearTimeout(this.#due);
    for (const off of this.#offs.splice(0)) off();
  }

  /** Something the Projects page shows changed. */
  watch(fn: () => void): Unsubscribe { return this.#changes.add(fn); }

  async list(): Promise<ProjectView[]> {
    const { projects } = this.o.host;
    const all = projects.list().flatMap((id) => { const r = projects.get(id); return r === undefined ? [] : [{ id, r }]; });
    const away = [...new Set(all.filter(({ id }) => !this.#here(id)).map(({ r }) => r.computer))];
    let waiting: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(away.map((c) => this.#askStates(c))), new Promise<void>((r) => { waiting = setTimeout(r, WAIT_MS); })]);
    clearTimeout(waiting);
    return all.map(({ id, r }) => this.#view(id, r));
  }

  async get(id: string): Promise<ProjectOpened> {
    const r = this.#record(id);
    if (this.#here(id)) return { project: this.#view(id, r), sessions: this.#sessions(id), ...this.#offers(id) };
    try {
      const got = Theirs.parse(await this.#ask(r.computer, "projects.get", { id }));
      const known = this.#theirs.get(r.computer);
      this.#theirs.set(r.computer, { at: known?.at ?? 0, states: { ...known?.states, [id]: got.state }, offline: false });
      return { project: this.#view(id, r), sessions: got.sessions, suggestions: got.suggestions, ...(got.looking ? { looking: true as const } : {}) };
    } catch (err) {
      if (!offline(err)) throw err;
      this.#theirs.set(r.computer, { at: this.o.now(), states: {}, offline: true });
      return { project: this.#view(id, r), sessions: this.#sessions(id), suggestions: [] };
    }
  }

  edit(id: string, { icon, ...patch }: ProjectPatch): void {
    this.#record(id);
    this.o.host.projects.edit(id, patch, this.o.now());
    if (icon !== undefined) this.o.host.icons.set(id, icon ?? undefined);
  }

  async finish(id: string): Promise<void> {
    if (this.#here(id) || this.o.host.projects.get(id) === undefined) return this.o.host.finishProject(id);
    await this.#ask(this.#record(id).computer, "projects.finish", { id });
  }

  /** Makes a project's session readable here. */
  openSession(project: string, session: string): Promise<void> {
    if (this.o.host.get(session) !== undefined) return Promise.resolve();
    return this.follow(this.#record(project).computer, session);
  }

  /** The same for a session of that environment's which a routine there started (`code-routines/`). */
  follow(computer: string, session: string): Promise<void> {
    let going = this.#opening.get(session);
    if (going === undefined) this.#opening.set(session, (going = this.#copy(computer, session).finally(() => this.#opening.delete(session))));
    return going;
  }

  async #copy(computer: string, session: string): Promise<void> {
    const { host } = this.o;
    for (let after = -1; ;) {
      const page = Page.parse(await this.#ask(computer, "projects.follow", { session, after }));
      const records = page.records as unknown as SessionRecord[];
      if (after === -1) host.follow(page.view, page.meta as HandedMeta, records, { from: computer, by: page.view.computer, start: host.handed(session)?.move ?? randomBytes(12).toString("hex") });
      // (What it wrote meanwhile may have come by itself already.)
      else if (host.length(session) <= records.at(-1)!.seq) host.ingest(host.get(session)!, records, { from: computer, late: false });
      if (!page.more) return;
      after = records.at(-1)!.seq;
    }
  }

  // -- for another of the person's environments --------------------------------------------------------------------------

  /** What another environment asks about the projects whose main agent runs here. */
  async answer(call: string, raw: unknown): Promise<unknown> {
    const { host } = this.o;
    if (call === "projects.states") return { states: Object.fromEntries(host.projects.list().filter((id) => this.#here(id)).map((id) => [id, this.#state(id)])) };
    if (call === "projects.follow") return this.#hand(Follow.parse(raw));
    const { id } = z.object({ id: SessionId }).parse(raw);
    if (!this.#here(id)) throw new ContractError("not_found", "That project isn't here.");
    if (call === "projects.finish") { await host.finishProject(id); return { ok: true }; }
    return { sessions: this.#sessions(id), ...this.#offers(id), state: this.#state(id) };
  }

  #hand({ session, after }: z.infer<typeof Follow>): z.infer<typeof Page> {
    const { host } = this.o;
    const v = host.get(session);
    if (v?.kind !== "coding" || (v.project === undefined && host.projects.get(session) === undefined && v.startedBy?.kind !== "routine") || !host.keptHere(session)) throw new ContractError("not_found", "That session isn't here.");
    if (v.computer.toLowerCase() !== this.o.self().toLowerCase()) throw new ContractError("refused", `This session's agent works on ${v.computer} for ${this.o.self()}. Open it on ${this.o.self()}.`);
    if (host.handed(session) === undefined) host.keepHere(session, randomBytes(12).toString("hex"));
    const records: SessionRecord[] = [];
    let bytes = 0, more = false;
    for (const r of host.history(session, { afterSeq: after, limit: PAGE_RECORDS })) {
      bytes += JSON.stringify(r).length;
      if (records.length > 0 && bytes > PAGE_BYTES) break;
      records.push(r);
    }
    if (records.length > 0) more = records.at(-1)!.seq < host.length(session) - 1;
    return { view: host.get(session)!, meta: host.handedMeta(session) as z.infer<typeof Page>["meta"], records: records as unknown as Record<string, unknown>[], more };
  }

  // -- inside --------------------------------------------------------------------------------------------------------------

  #lead(v: SessionView): boolean { return v.kind === "coding" && v.project?.id === v.id; }
  /** Its main agent runs here. */
  #here(id: string): boolean { return this.o.host.get(id) !== undefined && this.o.host.keptHere(id); }

  #record(id: string): ProjectRecord {
    const r = this.o.host.projects.get(id);
    if (r === undefined) throw new ContractError("not_found", "That project isn't there any more.");
    return r;
  }

  #sessions(id: string): SessionView[] {
    return this.o.host.list().filter((v) => v.kind === "coding" && v.id !== id && v.project?.id === id).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, SESSIONS_MAX);
  }

  #state(id: string): ProjectState {
    const lead = this.o.host.get(id), sessions = this.#sessions(id), all = lead === undefined ? sessions : [lead, ...sessions];
    return {
      sessions: sessions.length, working: all.filter((v) => sessionMotion(v) === "running").length,
      needsYou: all.filter((v) => (v.needsYou?.cards ?? 0) + (v.needsYou?.questions ?? 0) > 0).length,
      lastAt: all.reduce((at, v) => Math.max(at, v.updatedAt), this.o.host.projects.get(id)?.createdAt ?? 0),
    };
  }

  #view(id: string, r: ProjectRecord): ProjectView {
    const here = this.#here(id), theirs = here ? undefined : this.#theirs.get(r.computer);
    const state = here ? this.#state(id) : theirs?.states[id], icon = this.o.host.icons.get(id);
    return { ...r, id, ...(icon === undefined ? {} : { icon }), ...(state === undefined ? {} : { state }), ...(theirs?.offline ? { offline: true as const } : {}), here: this.o.host.get(id) !== undefined };
  }

  #ask(computer: string, call: Parameters<NonNullable<ProjectsOptions["ask"]>>[1], params: Record<string, unknown>): Promise<unknown> {
    if (this.o.ask === undefined) return Promise.reject(new ContractError("computer_offline", `${computer} can't be reached now.`));
    return this.o.ask(computer, call, params);
  }

  #askStates(computer: string): Promise<void> {
    const had = this.#theirs.get(computer);
    if (had?.going !== undefined) return had.going;
    if (had !== undefined && this.o.now() - had.at < FRESH_MS) return Promise.resolve();
    const going = (async () => {
      let next: { states: Record<string, ProjectState>; offline: boolean };
      try { next = { states: States.parse(await this.#ask(computer, "projects.states", {})).states, offline: false }; } catch (err) { next = { states: {}, offline: offline(err) }; }
      const was = this.#theirs.get(computer);
      this.#theirs.set(computer, { ...next, at: this.o.now() });
      if (was === undefined || was.offline !== next.offline || !Bun.deepEquals(was.states, next.states)) this.#changed();
    })();
    this.#theirs.set(computer, { at: had?.at ?? 0, states: had?.states ?? {}, offline: had?.offline ?? false, going });
    return going;
  }

  /** Told a little later, once for many changes together. */
  #changed(): void {
    if (this.#closed || this.#due !== undefined) return;
    this.#due = setTimeout(() => { this.#due = undefined; this.#changes.emit(); }, 200);
  }

  // -- suggestions ---------------------------------------------------------------------------------------------------------

  get #file(): string { return join(this.o.home, "settings", "project-suggestions.json"); }
  #offersKept(): z.infer<typeof Made> {
    if (this.#made === undefined) {
      let read: unknown;
      try { read = existsSync(this.#file) ? readJson(this.#file) : {}; } catch { read = {}; }
      const parsed = Made.safeParse(read);
      this.#made = parsed.success ? parsed.data : {};
    }
    return this.#made;
  }

  #spokenTo(id: string): boolean { return this.o.host.history(id, { limit: 200 }).some((r) => r.type === "input" && r.input.from === "user"); }
  #offers(id: string): Pick<ProjectOpened, "suggestions" | "looking"> {
    if (this.#spokenTo(id)) return { suggestions: [] };
    return { suggestions: this.#offersKept()[id]?.items ?? [], ...(this.#looking.has(id) ? { looking: true as const } : {}) };
  }

  async #suggest(v: SessionView): Promise<void> {
    const { suggest, folder, host } = this.o;
    const r = host.projects.get(v.id);
    if (suggest === undefined || folder === undefined || r === undefined || r.finishedAt !== undefined || this.#tried.has(v.id)) return;
    this.#tried.add(v.id);
    if (!this.#here(v.id) || this.#offersKept()[v.id] !== undefined || this.#spokenTo(v.id)) return;
    this.#looking.add(v.id);
    try {
      const words = askingWords(r, await lookAt(await folder(r.root), this.o.keptBack));
      const items = words === "" ? [] : suggestionsOf(await suggest(words, v.model));
      if (this.#closed) return;
      const kept = Object.fromEntries(Object.entries(this.#offersKept()).filter(([id]) => host.projects.get(id) !== undefined));
      this.#made = { ...kept, [v.id]: { at: this.o.now(), items } };
      writeJsonAtomic(this.#file, this.#made, { mode: 0o600 });
    } catch (err) { this.o.log?.(`projects: no suggestions for ${v.id}: ${err instanceof Error ? err.message.slice(0, 200) : "failed"}`); }
    this.#looking.delete(v.id);
    this.#changed();
  }
}
