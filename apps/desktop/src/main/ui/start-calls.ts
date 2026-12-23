// A new session's place, for a page (`sessions.start`): which environment, which of its folders, a worktree of its own, a
// GitHub repository cloned first, and the person's first message with its pictures and files. Each environment answers for
// itself (packages/core/src/agents/places.ts), and checks a folder on the disk it lies on, as `agent.start` always has.
//
// * A page gets a folder as a one-use token and a name, never a path (`PickTokens`); a token holds the folder's tree path,
//   `home/<Environment>/…`, or the path the person picked in main's own dialog on this environment.
// * What changes something (a start, a clone, stopping one) takes the person's own press, checked before this runs.
// * What the engine refuses comes back as `{ refused: { about, why, folder? } }`: about says where on the page it belongs. A
//   call that isn't what it should be is thrown, as everywhere.
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { PUT_FILE_CHUNK_BYTES, PUT_FILE_MAX_BYTES, PUT_FILES_MAX, STAGE_IMAGE_MAX_BYTES, START_ABOUT, type StartAbout } from "@waifucave/moss-protocol";
import { RpcCallError } from "../protocol/client";
import { sendImages } from "./brokers";
import { engineSentence } from "./engine-send";
import { homeTreePathOf, neutralised, obj, PickTokens, startParams, type TreeCaller, type TreeRoute } from "./tree-calls";

export const START_CALLS: ReadonlySet<string> = new Set(["agent.start", "agent.backends", "agent.options", "agent.folders", "agent.repositories", "agent.clone", "agent.cloneStatus", "agent.cloneStop"]);

const COMPUTER = /^[^\u0000-\u001f/\\]{1,64}$/;
const REPO = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)?([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/i;
const USER_SEND = "user.send";

interface Folder { token: string; name: string; repository?: true; branch?: string }
interface Refused { refused: { about: StartAbout; why: string; folder?: Folder } }

/** The engine's refusal as the page is told it: its sentence and what it is about. */
function refusedOf(err: unknown, about: StartAbout, fallback: string): Refused {
  const said = err instanceof RpcCallError ? obj(err.data).about : undefined;
  return { refused: { about: (START_ABOUT as readonly unknown[]).includes(said) ? (said as StartAbout) : about, why: sentenceOf(err) ?? fallback } };
}
/** The engine's own sentence, when it wrote one for a person. */
function sentenceOf(err: unknown): string | undefined {
  const own = engineSentence(err);
  if (own !== undefined) return own;
  return err instanceof RpcCallError && typeof obj(err.data).about === "string" ? neutralised(err.message, 240) || undefined : undefined;
}

export async function startCall(r: TreeRoute, part: string, c: TreeCaller, has: (cap: string) => boolean): Promise<unknown> {
  const raw = obj(r.params);
  if (typeof raw.computer !== "string" || !COMPUTER.test(raw.computer)) throw r.refuse("which environment?");
  if (r.tokens === undefined) throw r.refuse("folders can't be offered here");
  const computer = raw.computer;
  const tokens = r.tokens;
  const keys = (...known: string[]) => { for (const k of Object.keys(raw)) if (k !== "computer" && !known.includes(k)) throw r.refuse(`${r.method} doesn't take ${k.slice(0, 40)}`); };

  const folderOf = (v: unknown): Folder | undefined => {
    const f = obj(v);
    if (typeof f.root !== "string") return undefined;
    return {
      token: tokens.issue(part, f.root, "agent.start"), name: neutralised(typeof f.name === "string" ? f.name : "", 80),
      ...(f.repository === true ? { repository: true as const } : {}), ...(typeof f.branch === "string" ? { branch: neutralised(f.branch, 256) } : {}),
    };
  };
  const foldersOf = (v: unknown): Folder[] => (Array.isArray(v) ? v : []).flatMap((x) => { const f = folderOf(x); return f === undefined ? [] : [f]; });

  /** A token's folder as a tree path of `computer`, or why it can't be one. The token is spent. */
  const redeem = async (token: unknown): Promise<{ root: string; name: string } | Refused> => {
    const path = tokens.redeem(token, part, "agent.start");
    if (path === undefined) return { refused: { about: "folder", why: "Choose the folder again." } };
    let root = path;
    if (isAbsolute(path)) {
      const listed = obj(await r.request("computer.list", {}));
      const self = (Array.isArray(listed.computers) ? listed.computers : []).map(obj).find((x) => x.link === "self");
      if (typeof self?.name !== "string" || self.name.toLowerCase() !== computer.toLowerCase()) return { refused: { about: "folder", why: `That folder isn't on ${computer}.` } };
      const tree = homeTreePathOf(path, self.name, homedir());
      if (tree === undefined) return { refused: { about: "folder", why: "A session works in a folder of this environment's home: pick one inside it." } };
      root = tree;
    }
    if (root.split("/")[1]?.toLowerCase() !== computer.toLowerCase()) return { refused: { about: "folder", why: `That folder isn't on ${computer}.` } };
    return { root, name: root.split("/").at(-1) ?? "" };
  };

  switch (r.method) {
    case "agent.backends":
      keys();
      try { return await r.request("agent.backends", { computer }); } catch (err) { return refusedOf(err, "environment", `${computer} didn't answer.`); }
    case "agent.options":
      keys("backend");
      if (typeof raw.backend !== "string") throw r.refuse("which agent?");
      try { return await r.request("agent.options", { backend: raw.backend, computer }); } catch (err) { return refusedOf(err, "agent", `${computer} didn't answer.`); }
    case "agent.folders": {
      keys("at");
      const at = raw.at === undefined ? undefined : await redeem(raw.at);
      if (at !== undefined && "refused" in at) return at;
      try {
        const got = obj(await r.request("agent.folders", { computer, ...(at === undefined ? {} : { root: at.root }) }));
        const git = obj(got.git);
        return {
          ...(typeof got.parent === "string" ? { folder: folderOf(got) } : { home: true, recent: foldersOf(got.recent) }),
          // The home itself is asked for without a token.
          ...(typeof got.parent === "string" && got.parent.split("/").length > 2 ? { up: tokens.issue(part, got.parent, "agent.start") } : {}),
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
    keys("backend", "root", "model", "effort", "prompt", "projectName", "worktree", "images", "files");
    const worktree = raw.worktree === undefined ? undefined : obj(raw.worktree);
    if (raw.worktree !== undefined && (raw.worktree === null || typeof raw.worktree !== "object" || Object.keys(worktree!).some((k) => k !== "base") || (worktree!.base !== undefined && (typeof worktree!.base !== "string" || worktree!.base === "" || worktree!.base.length > 256)))) throw r.refuse("a worktree names the branch it starts from, or nothing");
    // The person's first message: the same right as a send of its own.
    const images = sendImages(raw.images);
    const files = sentFiles(raw.files);
    if ((images as { error?: string }).error !== undefined) return { refused: { about: "message", why: `Attach ${(images as { error: string }).error}.` } };
    if ("error" in files) return { refused: { about: "message", why: files.error } };
    const pictures = images as { mediaType: string; data: string }[];
    // One request carries a picture to the engine: a larger one is said before anything starts.
    if (pictures.some((p) => Buffer.byteLength(p.data, "base64") > STAGE_IMAGE_MAX_BYTES)) return { refused: { about: "message", why: `A picture can be at most ${Math.floor(STAGE_IMAGE_MAX_BYTES / 104_857.6) / 10} MB.` } };
    if ((pictures.length > 0 || files.length > 0) && !has(USER_SEND)) throw r.refuse("a first message takes the user.send capability as well as sessions.start");
    let checked: Record<string, unknown>;
    try { checked = await startParams(r, c, raw, computer); } catch (err) {
      if (err instanceof RpcCallError) return refusedOf(err, "agent", `${computer} didn't answer.`);
      throw err;
    }
    const at = await redeem(raw.root);
    if ("refused" in at) return at;
    // With pictures or files the words go with them, right after the start; words alone go with the start itself.
    const { prompt, ...rest } = checked;
    const attached = pictures.length > 0 || files.length > 0;
    let session: string;
    try {
      const got = obj(await r.request("agent.start", { ...rest, computer, root: at.root, ...(worktree === undefined ? {} : { worktree }), ...(attached || prompt === undefined ? {} : { prompt }) }));
      if (typeof got.session !== "string") return { refused: { about: "agent", why: "The session didn't start." } };
      session = got.session;
    } catch (err) {
      const no = refusedOf(err, "agent", "The session didn't start.");
      return { refused: { ...no.refused, ...(no.refused.about === "folder" ? {} : { folder: folderOf(at) }) } };
    }
    r.openSession?.(c.windowId, session);
    if (!attached) return { session };
    try {
      await firstMessage(session, typeof prompt === "string" ? prompt : "", pictures, files);
      return { session };
    } catch (err) {
      return { session, unsent: sentenceOf(err) ?? "The message didn't go. It is still here to send again." };
    }
  }

  async function firstMessage(id: string, words: string, pictures: { mediaType: string; data: string }[], files: { name: string; data: Uint8Array }[]): Promise<void> {
    const images: { n: number; path: unknown }[] = [];
    for (const [i, p] of pictures.entries()) images.push({ n: i + 1, path: obj(await r.request("session.stageImage", { id, mediaType: p.mediaType, dataBase64: p.data })).path });
    const put: { n: number; path: unknown }[] = [];
    for (const [i, f] of files.entries()) {
      let upload: unknown;
      let path: unknown;
      for (let from = 0; from === 0 || from < f.data.length; from += PUT_FILE_CHUNK_BYTES) {
        const dataBase64 = Buffer.from(f.data.subarray(from, from + PUT_FILE_CHUNK_BYTES)).toString("base64");
        const got = obj(await r.request("session.putFile", { id, ...(upload === undefined ? { name: f.name } : { upload }), dataBase64, last: from + PUT_FILE_CHUNK_BYTES >= f.data.length }));
        upload = got.upload;
        path = got.path;
      }
      put.push({ n: i + 1, path });
    }
    const marks = [...images.map((x) => `[Image #${x.n}]`), ...put.map((x) => `[File #${x.n}]`)].filter((m) => !words.includes(m)).join(" ");
    await r.request("session.send", { id, message: { text: [words, marks].filter((t) => t !== "").join(" "), clientMessageId: randomUUID(), ...(images.length === 0 ? {} : { images }), ...(put.length === 0 ? {} : { files: put }) } });
  }
}

function sentFiles(v: unknown): { name: string; data: Uint8Array }[] | { error: string } {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > PUT_FILES_MAX) return { error: `Attach at most ${PUT_FILES_MAX} files.` };
  const out: { name: string; data: Uint8Array }[] = [];
  for (const x of v.map(obj)) {
    if (typeof x.name !== "string" || x.name === "" || x.name.length > 1024 || !(x.data instanceof Uint8Array)) return { error: "One of the files couldn't be read. Attach it again." };
    if (x.data.length === 0) return { error: `${neutralised(x.name, 80)} is empty.` };
    if (x.data.length > PUT_FILE_MAX_BYTES) return { error: `A file can be at most ${PUT_FILE_MAX_BYTES / 1024 / 1024} MB.` };
    out.push({ name: x.name, data: x.data });
  }
  return out;
}
