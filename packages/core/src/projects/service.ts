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
  ProjectOpened, ProjectState, ProjectToldAll, ProjectSuggestion, SessionId, SessionView, sessionMotion, type ProjectMissed, type ProjectPatch, type ProjectRecord, type ProjectView,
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
const Tell = z.object({ id: SessionId, text: z.string().min(1), message: z.string().min(1).max(64) });
const Place = z.object({ session: SessionId, project: SessionId.nullable() });
const Word = z.object({ id: SessionId, session: SessionId, joins: z.boolean(), line: z.string().min(1).max(2_000) });
/** How long one session's environment has to say that it took the person's words, before it is called unsure. */
const TELL_MS = 10_000;
const LATE = Symbol("late");
/** Words of another place, on one line. */
const oneLine = (text: string, max: number): string => { const t = text.replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1)}\u2026` : t; };
const Made = z.record(z.string(), z.object({ at: z.number(), items: z.array(ProjectSuggestion) }));

type Host = Pick<DurableSessionHost, "projects" | "icons" | "list" | "get" | "history" | "watch" | "keptHere" | "keepHere" | "handed" | "handedMeta" | "follow" | "ingest" | "length" | "finishProject" | "setProject" | "deliver">;

export interface ProjectsOptions {
  home: string;
  self(): string;
  host: Host;
  now(): number;
  /** One question to another of the person's environments (`AnyPlace.ask`): `computer_offline` when it can't be reached. */
  ask?(computer: string, call: "projects.get" | "projects.states" | "projects.follow" | "projects.finish" | "projects.tell" | "projects.place" | "projects.told", params: Record<string, unknown>): Promise<unknown>;
  /** The person's message to one session, here or on the environment that runs it. */
  send?(session: string, message: { text: string; clientMessageId: string }): Promise<unknown>;
  /** Whether another environment's link is up. */
  reachable?(computer: string): boolean;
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

  /** The person's words to every session of a project that isn't archived. Its own environment has them all, so it sends them. */
  async tell(id: string, text: string, message: string): Promise<ProjectToldAll> {
    const r = this.#record(id), { host, send } = this.o;
    if (r.finishedAt !== undefined) throw new ContractError("refused", "This project is finished: its sessions go on by themselves.");
    if (!this.#here(id)) {
      try { return ProjectToldAll.parse(await this.#ask(r.computer, "projects.tell", { id, text, message })); } catch (err) { throw offline(err) ? this.#away(r) : err; }
    }
    if (send === undefined) throw new ContractError("refused", "This environment isn't ready yet. Try again in a moment.");
    const missed: ProjectMissed[] = [];
    let told = 0;
    await Promise.all(this.#sessions(id).filter((v) => !v.archived).map(async (v) => {
      const miss = (why: ProjectMissed["why"], words?: string) => { missed.push({ session: v.id, ...(v.title === undefined ? {} : { title: v.title.slice(0, 400) }), environment: v.computer, why, ...(words === undefined ? {} : { words: words.slice(0, 1_000) }) }); };
      if (!this.#same(v.computer) && this.o.reachable?.(v.computer) !== true) return miss("off");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<typeof LATE>((done) => { timer = setTimeout(() => done(LATE), TELL_MS); });
      try {
        if (await Promise.race([send(v.id, { text, clientMessageId: `${message}:${v.id}`.slice(0, 128) }), late]) === LATE) miss("unsure");
        else told++;
      } catch (err) { miss(offline(err) ? "off" : "refused", err instanceof Error ? err.message : undefined); } finally { clearTimeout(timer); }
    }));
    if (told > 0) await this.#note(id, `The person wrote to every session of this project themselves (${told} got it${missed.length > 0 ? `, ${missed.length} not for sure` : ""}): ${JSON.stringify(oneLine(text, 1_000))}`);
    return { told, missed };
  }

  /** Puts a session into a project (`undefined`: out of the one it is in), on the environment that keeps it. */
  async place(session: string, project: string | undefined): Promise<void> {
    const { host } = this.o;
    const v = host.get(session);
    if (v === undefined) throw new ContractError("not_found", "That session isn't here.");
    if (!host.keptHere(session)) {
      if (this.#same(v.computer)) throw new ContractError("conflict", "This session is on its way to another environment. Try again when it is there.");
      try { await this.#ask(v.computer, "projects.place", { session, project: project ?? null }); } catch (err) {
        throw offline(err) ? new ContractError("computer_offline", `${v.computer} can't be reached now, and this session is there. Try again when it is back.`) : err;
      }
      return;
    }
    if (v.kind !== "coding" || v.bot !== undefined || v.parent !== undefined || v.sideOf !== undefined) throw new ContractError("refused", "Only a coding session of your own goes into a project.");
    if (v.project?.id === session) throw new ContractError("refused", "This is a project's main conversation. It stays with its project.");
    const was = v.project?.id;
    if (was === project) return;
    const about = `${JSON.stringify(oneLine(v.title ?? "A session", 120))} (${session})`;
    if (project !== undefined) {
      const r = this.#record(project);
      if (r.finishedAt !== undefined) throw new ContractError("refused", "This project is finished. Choose another one.");
      // Its turns are told to the main conversation, so that one has to be known here.
      try { if (host.get(project) === undefined) await this.follow(r.computer, project); } catch (err) { throw offline(err) ? this.#away(r) : err; }
      const before = v.project;
      host.setProject(session, { id: project, name: r.name });
      const asked = this.#firstWords(session);
      try {
        await this.#word(project, session, true, `The person put a session into this project: ${about}, in ${v.root ?? "its folder"} on ${v.computer}.${asked === "" ? "" : ` It began with: ${JSON.stringify(asked)}`} It is a member like the others now.`);
      } catch (err) {
        // The main agent's environment doesn't have it: as if it never moved.
        host.setProject(session, before);
        throw offline(err) ? this.#away(r) : err;
      }
    } else host.setProject(session, undefined);
    if (was !== undefined) await this.#word(was, session, false, `The person took ${about} out of this project. It goes on by itself and reports no more.`).catch((err: unknown) => this.o.log?.(`projects: ${was} wasn't told that ${session} left: ${err instanceof Error ? err.message : String(err)}`));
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
  async answer(call: string, raw: unknown, from?: string): Promise<unknown> {
    const { host } = this.o;
    if (call === "projects.tell") { const p = Tell.parse(raw); this.#mine(p.id); return this.tell(p.id, p.text, p.message); }
    if (call === "projects.place") { const p = Place.parse(raw); if (!host.keptHere(p.session)) throw new ContractError("not_found", "That session isn't here."); await this.place(p.session, p.project ?? undefined); return { ok: true }; }
    if (call === "projects.told") {
      const p = Word.parse(raw);
      this.#mine(p.id);
      // A new member of another environment is readable here, as one the main agent started there.
      if (p.joins && from !== undefined && !this.#same(from) && !host.keptHere(p.session)) await this.follow(from, p.session);
      await this.#note(p.id, p.line);
      return { ok: true };
    }
    if (call === "projects.states") return { states: Object.fromEntries(host.projects.list().filter((id) => this.#here(id)).map((id) => [id, this.#state(id)])) };
    if (call === "projects.follow") return this.#hand(Follow.parse(raw));
    const { id } = z.object({ id: SessionId }).parse(raw);
    this.#mine(id);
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

  #mine(id: string): void { if (!this.#here(id)) throw new ContractError("not_found", "That project isn't here."); }
  #same(computer: string): boolean { return computer.toLowerCase() === this.o.self().toLowerCase(); }
  #away(r: ProjectRecord): ContractError { return new ContractError("computer_offline", `${r.computer} can't be reached now, and this project is there. Try again when it is back.`); }
  /** What the person first asked of a session. */
  #firstWords(session: string): string {
    for (const r of this.o.host.history(session, { limit: 200 })) if (r.type === "input" && r.input.from === "user") return oneLine(r.input.text, 300);
    return "";
  }
  /** One line for a project's main agent, wherever that runs. */
  async #word(id: string, session: string, joins: boolean, line: string): Promise<void> {
    if (this.#here(id)) return this.#note(id, line);
    await this.#ask(this.#record(id).computer, "projects.told", { id, session, joins, line });
  }
  /** Read with its next turn; it starts none. */
  async #note(id: string, text: string): Promise<void> {
    try { await this.o.host.deliver(id, { from: "note", label: "Project", text, by: { kind: "core" } }); } catch (err) { this.o.log?.(`projects: ${id} wasn't told: ${err instanceof Error ? err.message : String(err)}`); }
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
