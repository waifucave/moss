// The person's coding projects on every environment: what the Projects page lists, what a project's page shows, and what is done to one.
//
// * **Its record** (`store.ts`) is on every environment, and so are its sessions as they are listed (sessions/kept-there.ts): the page is read here,
//   whichever environment a project is on.
// * **What is done with one** is done where its main agent runs, and a session goes into one or out of it where that session is kept: the engine's one
//   door carries the call there (links/one-door.ts), so nothing here asks another environment. That one away, a project is shown as it is known here.
// * **Its main agent is told** in a line of what the person does with its sessions, over the way every message to a session takes.
// * **Suggestions** are made once, where the folder is, when a project begins; a try that failed is made again only at the engine's next
//   start, and none once the person has said something.
import { missing, type TellsMissing } from "../sessions/missing";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  ProjectSuggestion, sessionMotion, type ProjectMissed, type ProjectOpened, type ProjectPatch, type ProjectRecord, type ProjectState, type ProjectToldAll, type ProjectView, type SessionView,
} from "@waifucave/moss-protocol";
import { awayError, type OutOf } from "../links/away";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";
import type { DurableSessionHost } from "../sessions/durable-host";
import { listedHere } from "../sessions/kept-there";
import { askingWords, lookAt, suggestionsOf } from "./suggest";

const SESSIONS_MAX = 1_000;
/** How long one session's environment has to say that it took the person's words, before it is called unsure. */
const TELL_MS = 10_000;
const LATE = Symbol("late");
/** How long a project's main conversation is waited for that its environment hasn't listed here yet. */
const LISTED_MS = 10_000;
/** Words of another place, on one line. */
const oneLine = (text: string, max: number): string => { const t = text.replace(/\s+/g, " ").trim(); return t.length > max ? t.slice(0, max).replace(/[\uD800-\uDBFF]$/, "") : t; };
const Made = z.record(z.string(), z.object({ at: z.number(), items: z.array(ProjectSuggestion) }));

type Host = Pick<DurableSessionHost, "projects" | "icons" | "list" | "get" | "history" | "watch" | "keptHere" | "length" | "finishProject" | "setProject" | "deliver"> & TellsMissing;

export interface ProjectsOptions {
  home: string;
  self(): string;
  host: Host;
  now(): number;
  /** The person's message to one session, here or on the environment that runs it. */
  send?(session: string, message: { text: string; clientMessageId: string }): Promise<unknown>;
  /** Whether another environment's link is up. */
  reachable?(computer: string): boolean;
  /** Whether it was one of the person's environments and isn't any more. */
  out?: OutOf;
  /** Whether the person took it off their lists: one of an environment that is out (`PutAway`). */
  putAway?(id: string): boolean;
  /** Opens a session another environment keeps (`KeptThere.open`). */
  open?(computer: string, session: string): Promise<void>;
  /** A folder of this environment on its disk. */
  folder?(root: string): Promise<string>;
  /** Whether the person's read rules keep a file back. */
  keptBack?(path: string): boolean;
  suggest?(words: string, model?: string): Promise<string>;
  log?(line: string): void;
  waitMs?: number;
}

const offline = (err: unknown): boolean => err instanceof ContractError && err.code === "computer_offline";

/** `offers`: suggestions came or are being made, which only the project's own environment knows. */
export interface ProjectsChange { offers: boolean }

export class Projects {
  readonly #changes = new Listeners<ProjectsChange>();
  readonly #offs: Unsubscribe[] = [];
  /** The sessions last seen in a project. */
  readonly #member = new Set<string>();
  readonly #tried = new Set<string>();
  /** Those whose suggestions are being made now. */
  readonly #looking = new Set<string>();
  #made: z.infer<typeof Made> | undefined;
  #due: ReturnType<typeof setTimeout> | undefined;
  #offered = false;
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
      host.watch((v) => { if (!this.#seen(v) && host.projects.get(v.id) === undefined) return; this.#changed(); if (this.#lead(v)) void this.#suggest(v); }),
    );
    for (const v of host.list()) { this.#seen(v); if (this.#lead(v)) void this.#suggest(v); }
  }

  close(): void {
    this.#closed = true;
    if (this.#due !== undefined) clearTimeout(this.#due);
    for (const off of this.#offs.splice(0)) off();
  }

  /** Something the Projects page shows changed. */
  watch(fn: (c: ProjectsChange) => void): Unsubscribe { return this.#changes.add(fn); }

  list(): ProjectView[] {
    const { projects } = this.o.host;
    return projects.list().filter((id) => this.o.putAway?.(id) !== true).flatMap((id) => { const r = projects.get(id); return r === undefined ? [] : [this.#view(id, r)]; });
  }

  /** The other environment a project's main agent is on: what is done with the project is done there. */
  at(id: string): string | undefined {
    if (this.#here(id)) return undefined;
    const computer = this.o.host.get(id)?.computer ?? this.o.host.projects.get(id)?.computer;
    return computer === undefined || this.#same(computer) ? undefined : computer;
  }

  get(id: string): ProjectOpened { return { project: this.#view(id, this.#record(id)), sessions: this.#sessions(id), ...this.#offers(id) }; }

  edit(id: string, { icon, ...patch }: ProjectPatch): void {
    this.#record(id);
    this.o.host.projects.edit(id, patch, this.o.now());
    if (icon !== undefined) this.o.host.icons.set(id, icon ?? undefined);
  }

  async finish(id: string): Promise<void> { await this.o.host.finishProject(id); }

  /** The person's words to every session of a project that isn't archived. */
  async tell(id: string, text: string, message: string): Promise<ProjectToldAll> {
    const r = this.#record(id), { host, send } = this.o;
    if (r.finishedAt !== undefined) throw new ContractError("refused", "This project is finished: its sessions go on by themselves.");
    if (!this.#here(id)) throw new ContractError("not_found", "That project isn't here.");
    if (send === undefined) throw new ContractError("refused", "This environment isn't ready yet. Try again in a moment.");
    const missed: ProjectMissed[] = [];
    let told = 0;
    await Promise.all(this.#sessions(id).filter((v) => !v.archived).map(async (v) => {
      const miss = (why: ProjectMissed["why"], words?: string) => { missed.push({ session: v.id, ...(v.title === undefined ? {} : { title: v.title.slice(0, 400) }), environment: v.computer, why, ...(words === undefined ? {} : { words: words.slice(0, 1_000) }) }); };
      if (!this.#reachable(v.computer)) return miss("off");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<typeof LATE>((done) => { timer = setTimeout(() => done(LATE), TELL_MS); });
      try {
        if (await Promise.race([send(v.id, { text, clientMessageId: `${message}:${v.id}`.slice(0, 128) }), late]) === LATE) miss("unsure");
        else told++;
      } catch (err) { miss(offline(err) ? "off" : "refused", err instanceof Error ? err.message : undefined); } finally { clearTimeout(timer); }
    }));
    if (told > 0) await this.#word(id, `The person wrote to every session of this project themselves (${told} got it${missed.length > 0 ? `, ${missed.length} not for sure` : ""}): ${JSON.stringify(oneLine(text, 1_000))}`).catch(this.#untold(id));
    return { told, missed };
  }

  /** Puts a session kept here into a project (`undefined`: out of the one it is in). */
  async place(session: string, project: string | undefined): Promise<void> {
    const { host } = this.o;
    const v = host.get(session);
    if (v === undefined) throw new ContractError("not_found", "That session isn't here.");
    if (v.kind !== "coding" || v.bot !== undefined || v.parent !== undefined || v.sideOf !== undefined || v.private === true) throw new ContractError("refused", "Only a coding session of your own goes into a project.");
    if (!host.keptHere(session)) throw new ContractError("conflict", "This session is on its way to another environment. Try again when it is there.");
    if (v.project?.id === session) throw new ContractError("refused", "This is a project's main conversation. It stays with its project.");
    const was = v.project?.id;
    if (was === project) return;
    const about = `${JSON.stringify(oneLine(v.title ?? "A session", 120))} (${session})`;
    if (project !== undefined) {
      const r = this.#record(project);
      if (r.finishedAt !== undefined) throw new ContractError("refused", "This project is finished. Choose another one.");
      if (this.at(project) !== undefined) {
        if (!this.#reachable(r.computer)) throw this.#away(r);
        // (Its record is here before its main conversation is listed, just after the project began or the two environments met.)
        if (!(await listedHere(host, project, this.o.waitMs ?? LISTED_MS))) throw new ContractError("refused", `${r.computer} hasn't said yet what is in this project. Try again in a moment.`);
      }
      const before = v.project;
      host.setProject(session, { id: project, name: r.name });
      const asked = this.#firstWords(session);
      try {
        await this.#word(project, `The person put a session into this project: ${about}, in ${v.root ?? "its folder"} on ${v.computer}.${asked === "" ? "" : ` It began with: ${JSON.stringify(asked)}`} It is a member like the others now.`);
      } catch (err) {
        // (Said to it as its link went: it may have it, so the session stays in.)
        if (err instanceof ContractError && err.detail?.["mayHaveLanded"] === true) return;
        // The main agent wasn't told: as if it never moved.
        host.setProject(session, before);
        throw offline(err) ? this.#away(r) : err;
      }
    } else host.setProject(session, undefined);
    if (was !== undefined) await this.#word(was, `The person took ${about} out of this project. It goes on by itself and reports no more.`).catch(this.#untold(was));
  }

  /** Makes a project's session readable here (`KeptThere.open`). */
  async openSession(project: string, session: string): Promise<void> {
    // (Listed here, it says where it is; one just begun isn't yet, and is where its main agent started it.)
    const computer = this.o.host.get(session)?.computer ?? this.#record(project).computer;
    if (this.o.host.get(session) === undefined && this.o.open === undefined) throw missing(this.o.host, session, "That session isn't here.");
    await this.o.open?.(computer, session);
  }

  #same(computer: string): boolean { return computer.toLowerCase() === this.o.self().toLowerCase(); }
  #reachable(computer: string): boolean { return this.#same(computer) || this.o.reachable?.(computer) === true; }
  #away(r: ProjectRecord): ContractError { return awayError(r.computer, { out: this.o.out, there: "this project is there" }); }
  /** What the person first asked of a session. */
  #firstWords(session: string): string {
    for (const r of this.o.host.history(session, { limit: 200 })) if (r.type === "input" && r.input.from === "user") return oneLine(r.input.text, 300);
    return "";
  }
  /** One line for a project's main agent, wherever that runs, read with its next turn; it starts none. */
  async #word(id: string, text: string): Promise<void> {
    const said = this.o.host.deliver(id, { from: "note", label: "Project", text, by: { kind: "core" } });
    // (Here nothing it can't take undoes what the person did.)
    await (this.#here(id) ? said.catch(this.#untold(id)) : said);
  }
  #untold(id: string): (err: unknown) => void { return (err) => this.o.log?.(`projects: ${id} wasn't told: ${err instanceof Error ? err.message : String(err)}`); }

  // -- inside --------------------------------------------------------------------------------------------------------------

  /** Whether a session is, or was until now, one of a project's. */
  #seen(v: SessionView): boolean {
    const was = this.#member.has(v.id);
    if (v.project === undefined) this.#member.delete(v.id); else this.#member.add(v.id);
    return was || v.project !== undefined;
  }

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
    const off = !this.#reachable(r.computer), icon = this.o.host.icons.get(id);
    // (Its environment off, or its sessions not listed here yet: how it stands isn't known.)
    const state = off || this.o.host.get(id) === undefined ? undefined : this.#state(id);
    return { ...r, id, ...(icon === undefined ? {} : { icon }), ...(state === undefined ? {} : { state }), ...(off ? { offline: true as const } : {}) };
  }

  /** Told a little later, once for many changes together. */
  #changed(offers = false): void {
    this.#offered ||= offers;
    if (this.#closed || this.#due !== undefined) return;
    this.#due = setTimeout(() => { this.#due = undefined; const c = { offers: this.#offered }; this.#offered = false; this.#changes.emit(c); }, 200);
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
    this.#changed(true);
    try {
      const words = askingWords(r, await lookAt(await folder(r.root), this.o.keptBack));
      const items = words === "" ? [] : suggestionsOf(await suggest(words, v.model));
      if (this.#closed) return;
      const kept = Object.fromEntries(Object.entries(this.#offersKept()).filter(([id]) => host.projects.get(id) !== undefined));
      this.#made = { ...kept, [v.id]: { at: this.o.now(), items } };
      writeJsonAtomic(this.#file, this.#made, { mode: 0o600 });
    } catch (err) { this.o.log?.(`projects: no suggestions for ${v.id}: ${err instanceof Error ? err.message.slice(0, 200) : "failed"}`); }
    this.#looking.delete(v.id);
    this.#changed(true);
  }
}
