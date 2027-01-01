import { saidWords } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "./window-text";
// What the new session page asks of MOSS: where a session can run (this computer, the paired ones), the folders there, the repositories of
// the person's GitHub account, and the start itself. Everything goes through the part's own door; a folder is a one-use token and a name,
// never a path, and it is good for five minutes (the page renews the one chosen: `RENEW_MS`).
//
// The calls that reach past this computer (`agent.folders`, `agent.repositories`, `agent.clone`, a start that names its computer) may not be
// there yet: the first list of folders tells (`wide`). Without them the page offers this computer, its recent folders and the app's own
// folder dialog, as before.
import type { AgentOptions, BackendRow, FolderToken, RecentStart } from "./preselect";
import { S } from "./strings";

export const RENEW_MS = 4 * 60_000;

export interface StartFolder extends FolderToken {
  /** In a git repository, so the session can have a worktree of its own. */
  repository?: boolean;
  branch?: string;
}

export interface FolderBranches {
  repository: string;
  branch?: string;
  branches: readonly { name: string; remote?: boolean; elsewhere?: boolean }[];
}

export interface FolderList {
  folder?: StartFolder;
  up?: string;
  /** The home folder itself: a place to look from, not one to start in. */
  home?: boolean;
  folders: readonly StartFolder[];
  recent?: readonly StartFolder[];
  more?: boolean;
  git?: FolderBranches;
}

export interface StartEnvironment {
  name: string;
  here: boolean;
  online: boolean;
  /** Its approval level, which a session started there begins with. */
  level?: string;
}

export interface Repository {
  repo: string;
  private?: boolean;
  folder?: StartFolder;
}

export type CloneStatus =
  | { state: "running"; step?: "connecting" | "downloading" | "unpacking"; percent?: number }
  | { state: "done"; folder: StartFolder }
  | { state: "failed"; why: string }
  | { state: "stopped" };

/** Why MOSS did not do it, and which of the page's choices it is about. */
export interface Refusal {
  about: "environment" | "folder" | "worktree" | "clone" | "github" | "agent" | "message";
  why: string;
  folder?: StartFolder;
}

export class Refused extends Error {
  constructor(readonly refusal: Refusal) { super(refusal.why); }
}

/** The window's own word for a press it did not see: nothing was asked of the engine, so nothing chosen on the page is spent. */
export const notPressed = (err: unknown): boolean => /goes only right after the user's own key press or click/.test(err instanceof Error ? err.message : String(err));
/** Why something the page asked for didn't happen, as a person reads it: the engine's own sentence. */
export function plainReason(err: unknown): string {
  if (notPressed(err)) return S.pressAgain;
  const text = (err instanceof Error ? err.message : String(err)).replace(/^the engine said:\s*/, "").trim();
  return text === "" ? S.notStarted : saidWords(text);
}

/** What goes along with the first message, as the app takes it: the bytes themselves. */
export interface StartImage { mediaType: string; data: Uint8Array }
export interface StartFile { name: string; data: Uint8Array }

export interface StartRequest {
  agent: string;
  /** A chat has a folder of its own: one named here is added to it. */
  folder?: FolderToken;
  chat?: true;
  /** A private one: deleted when it is closed. */
  private?: true;
  computer?: string;
  worktree?: { base?: string };
  model?: string;
  effort?: string;
  prompt?: string;
  images?: readonly StartImage[];
  files?: readonly StartFile[];
  projectName?: string;
}

export interface HandedFile { name: string; size?: number; data?: Uint8Array }

export interface StartSource {
  /** Whether folders of any environment, worktrees, repositories and pictures can be asked for; known once `folders` has answered. */
  wide(): boolean;
  /** Whether they were asked for and aren't there. Until the first answer neither this nor `wide` says yes. */
  narrow(): boolean;
  environments(): Promise<StartEnvironment[]>;
  agents(computer: string | undefined): Promise<readonly BackendRow[]>;
  options(agent: string, computer: string | undefined): Promise<AgentOptions | undefined>;
  recent(): Promise<RecentStart | undefined>;
  folders(computer: string | undefined, at?: string): Promise<FolderList>;
  /** The folder of the person's own library files, on this computer. */
  library(computer: string): Promise<StartFolder | undefined>;
  /** A folder given to the app from outside (dropped on its icon), by the name the app gave the page for it; none when it isn't held any more. */
  handed(computer: string, name: string): Promise<StartFolder | undefined>;
  /** Files given to the app from outside while there is no session to put them into. Without `data`: over the bound (its `size` says so) or not readable. */
  handedFiles(): Promise<readonly HandedFile[]>;
  /** The app's own folder dialog, for this computer. Inside the press that asks for it. */
  dialog(): Promise<FolderToken | undefined>;
  repositories(computer: string, refresh?: boolean): Promise<{ signedIn: boolean; more?: boolean; repositories: readonly Repository[] }>;
  clone(computer: string, repo: string): Promise<string>;
  cloneStatus(computer: string, clone: string): Promise<CloneStatus>;
  cloneStop(computer: string, clone: string): Promise<void>;
  /** Inside the press that sends. `unsent`: the session is there but its first message is not. `note`: it was started on another environment and can't be
   *  opened from here yet, in a sentence. */
  start(request: StartRequest): Promise<{ session: string; unsent?: string; note?: string }>;
}

type Call = (method: string, params: unknown) => Promise<unknown>;

/** The page's source over the part's door. */
export function startSource(call: Call): StartSource {
  let wide: boolean | undefined;
  let here: string | undefined;
  const asked = async <T>(method: string, params: unknown): Promise<T> => {
    const r = await call(method, params) as (T & { refused?: Refusal }) | undefined;
    if (r?.refused !== undefined) throw new Refused(r.refused);
    return r as T;
  };
  const picked = (r: unknown): FolderToken | undefined => {
    const o = r as { picked?: FolderToken; token?: string; name?: string } | undefined;
    if (o?.picked !== undefined) return o.picked;
    return typeof o?.token === "string" ? { token: o.token, name: o.name ?? "" } : undefined;
  };
  /** Today's list: the folders the person started in last, on this computer. */
  const lastFolders = async (): Promise<FolderList> => {
    const r = await call("ui.pick", { kind: "folder", use: "agent.start", recent: true, dialog: false }).catch(() => undefined) as { recent?: StartFolder[] } | undefined;
    return { folders: [], recent: r?.recent ?? [] };
  };
  return {
    wide: () => wide === true,
    narrow: () => wide === false,
    environments: async () => {
      const r = await call("computer.list", {}) as { computers?: { name: string; link?: string; state?: string; level?: string }[] } | undefined;
      const list = (r?.computers ?? []).map((c) => ({ name: c.name, ...(c.level !== undefined ? { level: c.level } : {}), here: c.link === "self", online: c.link === "self" || c.state === undefined || c.state === "online" }));
      here = list.find((c) => c.here)?.name;
      return list.sort((a, b) => Number(b.here) - Number(a.here) || a.name.localeCompare(b.name));
    },
    agents: async (computer) => ((await call("agent.backends", wide && computer !== undefined && computer !== here ? { computer } : {})) as { backends?: BackendRow[] } | undefined)?.backends ?? [],
    options: (agent, computer) => call("agent.options", { backend: agent, ...(wide && computer !== undefined && computer !== here ? { computer } : {}) }).catch(() => undefined) as Promise<AgentOptions | undefined>,
    recent: () => call("agent.recent", {}).catch(() => undefined) as Promise<RecentStart | undefined>,
    folders: async (computer, at) => {
      if (wide === false || computer === undefined) return lastFolders();
      try {
        const r = await asked<FolderList>("agent.folders", { computer, ...(at !== undefined ? { at } : {}) });
        wide = true;
        return { ...r, folders: r?.folders ?? [] };
      } catch (e) {
        // A throw before the call ever answered: it isn't there yet. After that, it is a failure to say.
        if (e instanceof Refused || wide === true) { wide = true; throw e; }
        wide = false;
        return lastFolders();
      }
    },
    library: async (computer) => (await asked<FolderList>("agent.folders", { computer, library: true })).folder,
    handed: async (computer, name) => (await asked<FolderList>("agent.folders", { computer, handed: name })).folder,
    handedFiles: () => call("files.handed", { start: true }).then((r) => (r as { files?: HandedFile[] } | undefined)?.files ?? [], () => []),
    dialog: () => call("ui.pick", { kind: "folder", use: "agent.start" }).then(picked),
    repositories: (computer, refresh) => asked("agent.repositories", { computer, ...(refresh ? { refresh: true } : {}) }),
    clone: async (computer, repo) => (await asked<{ clone: string }>("agent.clone", { computer, repo })).clone,
    cloneStatus: (computer, clone) => asked("agent.cloneStatus", { computer, clone }),
    cloneStop: async (computer, clone) => { await asked("agent.cloneStop", { computer, clone }); },
    start: async (r) => {
      const got = await asked<{ session?: string; unsent?: string; note?: string }>("agent.start", {
        backend: r.agent, ...(r.chat ? { chat: true } : {}), ...(r.private ? { private: true } : {}), ...(r.folder !== undefined ? { root: r.folder.token } : {}),
        ...(wide && r.computer !== undefined ? { computer: r.computer, ...(r.worktree !== undefined ? { worktree: r.worktree } : {}), ...(r.images?.length ? { images: r.images } : {}), ...(r.files?.length ? { files: r.files } : {}) } : {}),
        ...(r.model !== undefined ? { model: r.model } : {}), ...(r.effort !== undefined ? { effort: r.effort } : {}),
        ...(r.prompt !== undefined && r.prompt !== "" ? { prompt: r.prompt } : {}), ...(r.projectName !== undefined ? { projectName: r.projectName } : {}),
      });
      if (got?.session === undefined) throw new Error(windowText("moss.canvas.dynamic.notStarted"));
      return { session: got.session, ...(got.unsent !== undefined ? { unsent: got.unsent } : {}), ...(got.note !== undefined ? { note: got.note } : {}) };
    },
  };
}

/** "owner/name" out of what someone typed or pasted: that, or a github.com address. */
export function repositoryOf(text: string): string | undefined {
  const m = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(text.trim());
  return m === null ? undefined : `${m[1]}/${m[2]}`;
}
