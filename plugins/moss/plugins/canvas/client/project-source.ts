import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// What the Projects page asks of MOSS (`projects.*`, each act the person's own press). A folder is a one-use token and a name, as on the new
// session page (start.ts); those a project already has come back by the engine's own path, which this page only shows and hands back.
import type { ProjectColour, ProjectOpened, ProjectView } from "@waifucave/moss-plugin-sdk/ui";
import { Refused, type Refusal, type StartFolder } from "./start";
import { S } from "./strings";

export interface ProjectSaid {
  name: string;
  icon?: string;
  colour?: ProjectColour;
  goal?: string;
  instructions?: string;
}
export interface ProjectRequest extends ProjectSaid {
  agent: string;
  computer: string;
  folder: StartFolder;
  /** Folders beside its own, as tokens. */
  folders: readonly string[];
  model?: string;
  effort?: string;
}
export type ProjectChange = Partial<{ [K in keyof ProjectSaid]: ProjectSaid[K] | null }> & { name?: string; folders?: readonly string[]; pinned?: boolean };

export interface ProjectSource {
  get(id: string): Promise<ProjectOpened>;
  /** `note`: it was started on another environment and can't be opened from here yet, in a sentence. */
  create(p: ProjectRequest): Promise<{ project: string; note?: string }>;
  edit(id: string, patch: ProjectChange): Promise<void>;
  /** Puts a session that is in none into it. */
  join(project: string, session: string): Promise<void>;
  /** Makes one of its sessions readable here. */
  open(project: string, session: string): Promise<void>;
}

export function projectSource(call: (method: string, params: unknown) => Promise<unknown>): ProjectSource {
  const asked = async <T>(method: string, params: unknown): Promise<T> => {
    const r = await call(method, params) as (T & { refused?: Refusal }) | undefined;
    if (r?.refused !== undefined) throw new Refused(r.refused);
    return r as T;
  };
  const given = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "")) as T;
  return {
    get: (id) => asked("projects.get", { id }),
    create: ({ agent, folder, folders, ...said }) => asked<{ project: string; note?: string }>("projects.create", { ...given(said), backend: agent, root: folder.token, ...(folders.length > 0 ? { folders } : {}) }),
    edit: async (id, patch) => { await asked("projects.edit", { id, patch }); },
    join: async (project, session) => { await asked("projects.moveSession", { session, project }); },
    open: async (project, session) => { await asked("projects.openSession", { project, session }); },
  };
}

/** The same calls, but a project made with them takes `session` in. One that can't go in is said where the new project is, which stays. */
export function projectFor(session: string, calls: ProjectSource): ProjectSource {
  return { ...calls, create: async (p) => {
    const made = await calls.create(p);
    const why = await calls.join(made.project, session).then(() => undefined, (e: unknown) => S.madeNotJoined(e instanceof Error ? e.message : String(e)));
    const note = [made.note, why].filter((x) => x !== undefined).join(" ");
    return { project: made.project, ...(note === "" ? {} : { note }) };
  } };
}

/** A folder's place in words, from its tree path: its name, and its environment. */
export function placeOf(path: string): { name: string; environment: string } {
  const parts = path.split("/");
  return { name: parts.length > 2 ? parts.at(-1)! : parts[1] ?? path, environment: parts[1] ?? "" };
}

const DAY = 86_400_000;
/** How long ago, in the few letters a card has room for. */
export function agoOf(at: number, now: number): string {
  const s = Math.max(0, now - at);
  if (s < 60_000) return S.now;
  if (s < 3_600_000) return S.minutes(Math.floor(s / 60_000));
  if (s < DAY) return S.hours(Math.floor(s / 3_600_000));
  return s < 30 * DAY ? S.days(Math.floor(s / DAY)) : new Date(at).toLocaleDateString(windowLanguage(), { month: "short", day: "numeric" });
}

export type ProjectSort = "recent" | "name";
/** The projects a search and an order leave, the pinned apart. */
export function projectsShown(all: readonly ProjectView[], o: { find: string; sort: ProjectSort; finished: boolean }): { pinned: ProjectView[]; rest: ProjectView[] } {
  const word = o.find.trim().toLowerCase();
  const at = (p: ProjectView) => p.state?.lastAt ?? p.updatedAt;
  const list = all.filter((p) => (p.finishedAt !== undefined) === o.finished && (word === "" || [p.name, p.goal ?? "", p.computer, placeOf(p.root).name].some((x) => x.toLowerCase().includes(word))))
    .sort((a, b) => (o.sort === "name" ? a.name.localeCompare(b.name) : (b.state?.needsYou ? 1 : 0) - (a.state?.needsYou ? 1 : 0) || at(b) - at(a)));
  return { pinned: list.filter((p) => p.pinned), rest: list.filter((p) => !p.pinned) };
}
