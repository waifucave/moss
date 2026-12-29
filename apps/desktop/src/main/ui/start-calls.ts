// A new session's place, for a page (`sessions.start`): which environment, which of its folders, a worktree of its own, a
// GitHub repository cloned first, and the person's first message with its pictures and files. Each environment answers for
// itself (packages/core/src/agents/places.ts), and checks a folder on the disk it lies on, as `agent.start` always has.
//
// * A page gets a folder as a one-use token and a name, never a path (`PickTokens`); a token holds the folder's tree path,
//   `home/<Environment>/…`, or the path the person picked in main's own dialog on this environment.
// * What changes something (a start, a clone, stopping one) takes the person's own press, checked before this runs.
// * What the engine refuses comes back as `{ refused: { about, why, folder? } }`: about says where on the page it belongs. A
//   call that isn't what it should be is thrown, as everywhere.
// * The folders are looked through for a session that is there already too (`for: "session.addFolder"`, the message box's /add-dir): those
//   tokens are good for that call alone.
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { STAGE_IMAGE_MAX_BYTES, START_ABOUT, type StartAbout } from "@waifucave/moss-protocol";
import { RpcCallError } from "../protocol/client";
import { SESSION_PICTURES_MAX, sendImages } from "./brokers";
import { sendWith, sentFiles } from "./sent-with";
import { engineSentence } from "./engine-send";
import { homeTreePathOf, neutralised, obj, PickTokens, startParams, type PickUse, type TreeCaller, type TreeRoute } from "./tree-calls";

export const START_CALLS: ReadonlySet<string> = new Set(["agent.start", "agent.backends", "agent.options", "agent.folders", "agent.repositories", "agent.clone", "agent.cloneStatus", "agent.cloneStop"]);

/** Whether `agent.folders` looks for a folder to give a session, and not to start one in. */
export const forSession = (params: unknown): boolean => obj(params).for === "session.addFolder";

const COMPUTER = /^[^\u0000-\u001f/\\]{1,64}$/;
const REPO = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)?([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/i;
const USER_SEND = "user.send";

export interface Folder { token: string; name: string; repository?: true; branch?: string }
export interface Refused { refused: { about: StartAbout; why: string; folder?: Folder } }

/** The engine's refusal as the page is told it: its sentence and what it is about. */
export function refusedOf(err: unknown, about: StartAbout, fallback: string): Refused {
  const said = err instanceof RpcCallError ? obj(err.data).about : undefined;
  return { refused: { about: (START_ABOUT as readonly unknown[]).includes(said) ? (said as StartAbout) : about, why: sentenceOf(err) ?? fallback } };
}
/** The engine's own sentence, when it wrote one for a person. */
function sentenceOf(err: unknown): string | undefined {
  const own = engineSentence(err);
  if (own !== undefined) return own;
  return err instanceof RpcCallError && typeof obj(err.data).about === "string" ? neutralised(err.message, 240) || undefined : undefined;
}

/** A token's folder as a tree path (of `computer`, when one is named), or why it can't be one. The token is spent. */
export async function redeemFolder(r: TreeRoute, part: string, token: unknown, computer?: string, use: PickUse = "agent.start"): Promise<{ root: string; name: string } | Refused> {
  const path = r.tokens?.redeem(token, part, use);
  if (path === undefined) return { refused: { about: "folder", why: "Choose the folder again." } };
  let root = path;
  if (isAbsolute(path)) {
    const listed = obj(await r.request("computer.list", {}));
    const self = (Array.isArray(listed.computers) ? listed.computers : []).map(obj).find((x) => x.link === "self");
    if (typeof self?.name !== "string" || (computer !== undefined && self.name.toLowerCase() !== computer.toLowerCase())) return { refused: { about: "folder", why: `That folder isn't on ${computer ?? "this environment"}.` } };
    const tree = homeTreePathOf(path, self.name, homedir());
    if (tree === undefined) return { refused: { about: "folder", why: "A session works in a folder of this environment's home: pick one inside it." } };
    root = tree;
  }
  if (computer !== undefined && root.split("/")[1]?.toLowerCase() !== computer.toLowerCase()) return { refused: { about: "folder", why: `That folder isn't on ${computer}.` } };
  if (use === "agent.start" && r.method === "agent.folders") r.tokens?.opening(token, part, root);
  return { root, name: root.split("/").at(-1) ?? "" };
}

export async function startCall(r: TreeRoute, part: string, c: TreeCaller, has: (cap: string) => boolean): Promise<unknown> {
  const raw = obj(r.params);
  if (typeof raw.computer !== "string" || !COMPUTER.test(raw.computer)) throw r.refuse("which environment?");
  if (r.tokens === undefined) throw r.refuse("folders can't be offered here");
  const computer = raw.computer;
  const use: PickUse = r.method === "agent.folders" && forSession(raw) ? "session.addFolder" : "agent.start";
  const tokens = r.tokens;
  const keys = (...known: string[]) => { for (const k of Object.keys(raw)) if (k !== "computer" && !known.includes(k)) throw r.refuse(`${r.method} doesn't take ${k.slice(0, 40)}`); };

  const folderOf = (v: unknown): Folder | undefined => {
    const f = obj(v);
    if (typeof f.root !== "string") return undefined;
    return {
      token: tokens.issue(part, f.root, use), name: neutralised(typeof f.name === "string" ? f.name : "", 80),
      ...(f.repository === true ? { repository: true as const } : {}), ...(typeof f.branch === "string" ? { branch: neutralised(f.branch, 256) } : {}),
    };
  };
  const foldersOf = (v: unknown): Folder[] => (Array.isArray(v) ? v : []).flatMap((x) => { const f = folderOf(x); return f === undefined ? [] : [f]; });

  const redeem = (token: unknown) => redeemFolder(r, part, token, computer, use);

  switch (r.method) {
    case "agent.backends":
      keys();
      try { return await r.request("agent.backends", { computer }); } catch (err) { return refusedOf(err, "environment", `${computer} didn't answer.`); }
    case "agent.options":
      keys("backend");
      if (typeof raw.backend !== "string") throw r.refuse("which agent?");
      try { return await r.request("agent.options", { backend: raw.backend, computer }); } catch (err) { return refusedOf(err, "agent", `${computer} didn't answer.`); }
    case "agent.folders": {
      keys("at", "for", "library", "handed");
      // The folder of the person's own library files, which only this environment names.
      const own = raw.library === true ? obj(await r.request("library.own", {})).root : undefined;
      if (raw.library === true && typeof own !== "string") return { refused: { about: "folder", why: "The library has no folder here yet." } };
      // A folder the person dropped on the app's icon, or opened with the app: main has it, the page only names which.
      const given = typeof raw.handed === "string" ? r.handedFolder?.(raw.handed) : undefined;
      if (raw.handed !== undefined && given === undefined) return { folders: [], more: false };
      const at = given !== undefined ? await redeem(tokens.issue(part, given, "agent.start")) : typeof own === "string" ? await redeem(tokens.issue(part, own, "agent.start")) : raw.at === undefined ? undefined : await redeem(raw.at);
      if (at !== undefined && "refused" in at) return at;
      try {
        const got = obj(await r.request("agent.folders", { computer, ...(at === undefined ? {} : { root: at.root }) }));
        const git = obj(got.git);
        return {
          ...(typeof got.parent === "string" ? { folder: folderOf(got) } : { home: true, recent: foldersOf(got.recent) }),
          // The home itself is asked for without a token.
          ...(typeof got.parent === "string" && got.parent.split("/").length > 2 ? { up: tokens.issue(part, got.parent, use) } : {}),
          folders: foldersOf(got.folders), more: got.more === true,
          ...(got.git === undefined ? {} : { git: { repository: git.repository, ...(git.branch === undefined ? {} : { branch: git.branch }), branches: git.branches } }),
        };
      } catch (err) {
        // The page renews its folder through this call: one the environment only didn't answer about comes back, usable again.
        const no = refusedOf(err, err instanceof RpcCallError ? "folder" : "environment", `${computer} didn't answer.`);
        return at === undefined || no.refused.about === "folder" ? no : { refused: { ...no.refused, folder: folderOf(at) } };
      }
    }
    case "agent.repositories":
      keys("refresh");
      try {
        const got = obj(await r.request("agent.repositories", { computer, ...(raw.refresh === true ? { refresh: true } : {}) }));
        return {
          signedIn: got.signedIn === true, more: got.more === true,
          repositories: (Array.isArray(got.repositories) ? got.repositories : []).map(obj).map(({ root, ...repo }) => ({ ...repo, ...(typeof root === "string" ? { folder: folderOf({ root, name: root.split("/").at(-1), repository: true }) } : {}) })),
        };
      } catch (err) { return refusedOf(err, "github", `${computer} didn't answer.`); }
    case "agent.clone": {
      keys("repo");
      const m = typeof raw.repo === "string" ? REPO.exec(raw.repo.trim()) : null;
      if (m === null || m[2] === "." || m[2] === "..") return { refused: { about: "clone", why: "Write a GitHub repository as owner/name, or paste its address." } };
      try { return { clone: obj(await r.request("agent.clone", { computer, repo: `${m[1]}/${m[2]}` })).clone }; } catch (err) { return refusedOf(err, "clone", `${computer} didn't answer.`); }
    }
    case "agent.cloneStatus": {
      keys("clone");
      if (typeof raw.clone !== "string") throw r.refuse("which clone?");
      try {
        const got = obj(await r.request("agent.cloneStatus", { computer, clone: raw.clone }));
        if (got.state === "done") return { state: "done", folder: folderOf(got.folder) };
        return got.state === "failed" ? { state: "failed", why: neutralised(String(got.why ?? ""), 500) } : got;
      } catch (err) { return refusedOf(err, "clone", `${computer} didn't answer.`); }
    }
    case "agent.cloneStop":
      keys("clone");
      if (typeof raw.clone !== "string") throw r.refuse("which clone?");
      try { await r.request("agent.cloneStop", { computer, clone: raw.clone }); return { ok: true }; } catch (err) { return refusedOf(err, "clone", `${computer} didn't answer.`); }
    default: return start();
  }

  async function start(): Promise<unknown> {
    keys("backend", "root", "chat", "private", "model", "effort", "prompt", "projectName", "worktree", "images", "files");
    const worktree = raw.worktree === undefined ? undefined : obj(raw.worktree);
    if (raw.worktree !== undefined && (raw.worktree === null || typeof raw.worktree !== "object" || Object.keys(worktree!).some((k) => k !== "base") || (worktree!.base !== undefined && (typeof worktree!.base !== "string" || worktree!.base === "" || worktree!.base.length > 256)))) throw r.refuse("a worktree names the branch it starts from, or nothing");
    // A chat has a folder of its own, made at its start (`agent.start` with `chat`): a folder named here is given to it beside that one.
    const chat = raw.chat === true;
    if (raw.chat !== undefined && (!chat || raw.worktree !== undefined || raw.projectName !== undefined)) throw r.refuse("a chat works in no worktree and is no project");
    // An engine from before private chats would start an ordinary one, which stays: it is never asked.
    if (raw.private !== undefined && (raw.private !== true || !chat)) throw r.refuse("only a chat is private");
    if (raw.private === true && r.privateChats?.() !== true) return { refused: { about: "agent", why: "The MOSS that runs here is older than private chats. Update it first." } };
    // The person's first message: the same right as a send of its own.
    // One request carries a picture to the engine: a larger one is said before anything starts.
    if (Array.isArray(raw.images) && raw.images.some((i) => (obj(i).data as { length?: number } | undefined)?.length! > STAGE_IMAGE_MAX_BYTES)) return { refused: { about: "message", why: `A picture can be at most ${Math.floor(STAGE_IMAGE_MAX_BYTES / 104_857.6) / 10} MB.` } };
    const images = sendImages(raw.images, SESSION_PICTURES_MAX);
    const files = sentFiles(raw.files);
    if ((images as { error?: string }).error !== undefined) return { refused: { about: "message", why: `Attach ${(images as { error: string }).error}.` } };
    if ("error" in files) return { refused: { about: "message", why: files.error } };
    const pictures = images as { mediaType: string; data: string }[];
    if ((pictures.length > 0 || files.length > 0) && !has(USER_SEND)) throw r.refuse("a first message takes the user.send capability as well as sessions.start");
    let checked: Record<string, unknown>;
    try { checked = await startParams(r, c, raw, computer); } catch (err) {
      if (err instanceof RpcCallError) return refusedOf(err, "agent", `${computer} didn't answer.`);
      throw err;
    }
    const at = chat && raw.root === undefined ? undefined : await redeem(raw.root);
    if (at !== undefined && "refused" in at) return at;
    // With pictures, files or a folder given to a chat the words go right after the start; words alone go with the start itself.
    const { prompt, ...rest } = checked;
    const given = chat ? at : undefined;
    const attached = pictures.length > 0 || files.length > 0 || given !== undefined;
    let session: string, note: string | undefined;
    try {
      const got = obj(await r.request("agent.start", { ...rest, computer, ...(at === undefined || chat ? { chat: true } : { root: at.root }), ...(raw.private === true ? { private: true } : {}), ...(worktree === undefined ? {} : { worktree }), ...(attached || prompt === undefined ? {} : { prompt }) }));
      if (typeof got.session !== "string") return { refused: { about: "agent", why: "The session didn't start." } };
      session = got.session;
      if (typeof got.note === "string") note = neutralised(got.note, 1_000);
    } catch (err) {
      const no = refusedOf(err, "agent", "The session didn't start.");
      return { refused: { ...no.refused, ...(at === undefined || no.refused.about === "folder" ? {} : { folder: folderOf(at) }) } };
    }
    // (Started, and not to be opened from here yet: the page says so, with nothing to press again.)
    if (note === undefined) r.openSession?.(c.windowId, session);
    if (!attached) return { session, ...(note === undefined ? {} : { note }) };
    try {
      if (given !== undefined) await r.request("session.addFolder", { id: session, folder: given.root });
      if (given !== undefined && pictures.length === 0 && files.length === 0 && typeof prompt !== "string") return { session };
      await sendWith(r.request, session, typeof prompt === "string" ? prompt : "", pictures, files);
      return { session };
    } catch (err) {
      return { session, unsent: sentenceOf(err) ?? "The message didn't go. It is still here to send again." };
    }
  }
}
