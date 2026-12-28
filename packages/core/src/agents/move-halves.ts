// The two halves of a move, on the computer a session leaves and on the one it goes to (`link.agent.place`, `move.*`); the
// session's keeper drives both (`moves.ts`).
//
// * **Leaving** (`look`, `pack`, `read`, `same`, `drop`): reads the folder, the agent's memory and the chosen files. Nothing of
//   the session's own is written or deleted, before or after.
// * **Coming** (`begin`, `write`, `place`, `drop`, `keep`): takes the pieces into a folder of MOSS's own, each file checked by its
//   hash, and only then puts them in their places. Until `keep`, `drop` takes everything back.
//
// * **Handing over** (`session`, `take`, `settle`): the session's record waits beside the copy, and with `take` this computer keeps
//   the session, or doesn't and everything is taken back. `settle` says which, whenever it is asked; asked before a `take`, none
//   can follow any more.
//
// * **A chat** (`chat: true`): its folder is MOSS's own (`agents/chat.ts`), so it goes whole and as it is, file by file, with its links and its empty
//   folders, and comes to lie in the same place there. A folder that is there from before steps aside until the move is done.
//
// * **A project** goes session by session. One whose folder another of them has brought already comes with its own things alone (`joins`), and
//   into that one copy.
//
// * **Another program's agent** (`agent`: its id): its conversation is read where that agent keeps it and put where it keeps them here (`saved-sessions.ts`).
//
// Where things come to lie: the folder in `MOSS/<name>`, or as a worktree of the clone that is there; files from elsewhere in
// `MOSS/Moved files/<folder's name>/<their path>`, never over a file that is there. What git ignored goes back in the folder.
import { createHash, randomBytes, type Hash } from "node:crypto";
import { appendFile, copyFile, lstat, mkdir, open, readdir, readFile, readlink, realpath, rename, rm, statfs, symlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import type { Os } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { isFetched } from "../sessions/named-files";
import type { SessionRecord } from "../contracts/session-host";
import { chatFolderOf, receivedRootOf } from "../bots/staged-files";
import { diffDirPath } from "../diffs/store";
import type { PersonReadRules } from "../fence/person-reads";
import { outdirPath } from "../sessions/outdir";
import { githubRemotesOf, repoOf, repositoryName } from "../sessions/work/repo";
import { keysOf, memoryOf, memoryPlace, scratchIn, type AgentMemoryDirs, type MemoryFile } from "./agent-memory";
import { transcriptPaths } from "./transcript";
import type { SavedSessions } from "./saved-sessions";
import { Carried, ignoredIn, packFolder, placeFolder, placeWorktree } from "./carry";
import { Handed, Heard, type HandOver } from "./hand-over";
import { filesOf, largeUnnamed, lookAt, mayGo, NAMED_MAX, type LookOptions, type MoveItem } from "./move-list";

export const PIECE_BYTES = 3 * 1024 * 1024;
const FILES_MAX = 200_000;
const IDLE_MS = 24 * 60 * 60_000;
const refuse = (why: string) => new ContractError("refused", why);
const Path = z.string().min(1).max(4096);
const Agent = z.string().regex(/^[\w.-]{1,128}$/);
const Session = z.string().regex(/^[\w-]{1,96}$/);

const NamedIn = z.array(z.object({ path: Path, by: z.enum(["agent", "person", "wrote", "read", "words", "command"]), why: z.string().max(200).optional() })).max(NAMED_MAX);
export const MoveFile = z.object({
  /** `pack`: the folder's. `memory`: the agent's own. `saved`: the same of another program's agent. `session`: what MOSS keeps beside the session. `ignored`: back in the
   *  folder. `outside`: from elsewhere. */
  kind: z.enum(["pack", "memory", "session", "ignored", "outside", "chat", "saved"]),
  /** Of a chat's folder: a link's words, or an empty folder. Neither has bytes. */
  link: z.string().min(1).max(4096).optional(), empty: z.literal(true).optional(),
  /** Its place among its kind, with `/`. */
  rel: z.string().min(1).max(4096), size: z.number().int().nonnegative(), mode: z.number().int().min(0).max(0o777),
});
export type MoveFile = z.infer<typeof MoveFile>;
export const Piece = z.object({ file: z.number().int().nonnegative(), data: z.string().max(PIECE_BYTES * 2), hash: z.string().length(64).optional() });
export type Piece = z.infer<typeof Piece>;

export interface Looked { items: MoveItem[]; ignored: MoveItem[]; /** Of its scratch, what is large and nobody named. */ large?: MoveItem[]; name: string; size: number; repository?: string; scratch?: string; /** Its folder, and the one that is copied, on the disk here. */ at?: { path: string; top: string }; /** Of another program's agent: its conversation as it was at this look (`SavedLook`), and what of it can't go along; `cant`: why it can't be moved now. */ stamp?: string; apart?: string; cant?: string }
export interface Packed { pack: string; /** None: the folder stays. */ carried?: Carried; files: MoveFile[]; total: number; spoke: boolean; /** Each file from elsewhere: where it lay, and its place among them. */ outside: { path: string; rel: string }[]; /** Where what goes along lies here (`Lies`). */ lies?: Lies }
/** On one side of a move, on its disk: the session's folder and the one that was copied, the home, and what MOSS keeps beside it. */
export interface Lies { root: string; top: string; home: string; beside: { received: string; outputs: string }; scratch?: string }

export interface MoveHalvesOptions {
  self(): string;
  mossHome: string;
  userHome: string;
  os: Os;
  startRoot(root: string): Promise<string>;
  reads(): PersonReadRules | undefined;
  memory(): Promise<AgentMemoryDirs>;
  /** Another program's agent on this computer whose conversations MOSS can move. */
  saved?(agent: string): { saved: SavedSessions; installed(): Promise<boolean> } | undefined;
  /** How a session becomes this computer's. */
  over?: Pick<HandOver, "arrive" | "kept" | "open" | "checkImported"> & Partial<Pick<HandOver, "keepsHere">>;
  now?(): number;
}

interface Leaving { dir: string; files: (MoveFile & { path: string })[]; hash?: { file: number; at: number; h: Hash }; same(): Promise<boolean>; /** Whether another program's conversation is still as it was packed. */ still?(): Promise<boolean>; at: number }
interface Coming { dir: string; /** The folder, or where it is here already. */ carried?: Carried; stays?: string; joins?: string; chat?: true; files: MoveFile[]; next: number; at: number; hash: Hash; written: number; undo: (() => Promise<void>)[]; clone?: string; sid?: string; agent?: string; session?: string; root?: string; handed?: Handed; importSession?: () => Promise<string>; taking?: Promise<{ root: string }>; put?: (() => Promise<void>)[] }

/** What lies in the agent's scratch folders, each with the folder it is in. */
const scratchFiles = (files: readonly MemoryFile[]) => files.filter((f) => f.rel.startsWith("scratch/")).map((f) => ({ path: f.path, size: f.size, top: f.path.slice(0, -(f.rel.length - "scratch/".length) - 1) }));

/** Everything of a chat's folder, as it lies there: what is neither a file, a folder nor a link (a socket) stays. */
async function* chatEntries(top: string, dir = top): AsyncGenerator<{ path: string; rel: string; size: number; mode: number; changed: number; link?: string; empty?: true }> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, e.name), rel = relative(top, path).split(sep).join("/");
    const st = await lstat(path);
    const has = { path, rel, size: 0, mode: st.mode & 0o777, changed: st.mtimeMs };
    if (st.isSymbolicLink()) yield { ...has, link: await readlink(path) };
    else if (st.isFile()) yield { ...has, size: st.size };
    else if (st.isDirectory()) { if ((await readdir(path)).length === 0) yield { ...has, empty: true }; else yield* chatEntries(top, path); }
  }
}

/** The plain files under a folder of MOSS's own: no link is followed or taken. */
async function* plainFiles(dir: string): AsyncGenerator<{ path: string; size: number; mode: number }> {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, e.name);
    if (e.isDirectory()) yield* plainFiles(path);
    else if (e.isFile()) { const st = await lstat(path); yield { path, size: st.size, mode: 0o600 }; }
  }
}

/** The name a folder comes to have where one of that name is there (`placeFolder`). */
async function free(path: string): Promise<string> {
  for (let n = 1; ; n++) { const at = n === 1 ? path : `${path}-${n}`; if (await lstat(at).then(() => false, () => true)) return at; }
}

/** Only absence means there is nothing to restore. A sharing error must stop the move before any cleanup is armed.
 *  A short sibling of our own also leaves a person's file called `name.moving` alone, even at the name length limit. */
async function stepAside(path: string, folder: boolean): Promise<string | undefined> {
  const aside = join(dirname(path), `.moving-${randomBytes(12).toString("hex")}`);
  try {
    const st = await lstat(path);
    if (folder ? !st.isDirectory() : !st.isFile()) throw refuse(`${basename(path)} can't be replaced here.`);
    await rename(path, aside);
    return aside;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw refuse(`${basename(path)} can't be set aside here. Close it if it is open and try again.`);
  }
}

export class MoveHalves {
  readonly #leaving = new Map<string, Leaving>();
  readonly #coming = new Map<string, Coming>();
  constructor(private readonly o: MoveHalvesOptions) {}

  get #dir(): string { return join(this.o.mossHome, "run", "moves"); }
  #tree(path: string, home: string): string { return ["home", this.o.self(), ...relative(home, path).split(sep)].join("/"); }
  async #look(root: string, session: string, scratch?: string): Promise<LookOptions> {
    return { userHome: this.o.userHome, mossHome: this.o.mossHome, os: this.o.os, root, reads: this.o.reads, own: [join(`${this.o.mossHome}-received`, session), ...(scratch === undefined ? [] : [scratch])] };
  }

  // -- leaving --------------------------------------------------------------------------------------------------------

  async look(raw: unknown): Promise<Looked> {
    const asked = z.object({ chat: z.literal(true), session: Session }).safeParse(raw);
    if (asked.success) {
      let size = 0;
      for await (const e of chatEntries(await this.#chatHere(asked.data.session))) size += e.size;
      return { items: [], ignored: [], name: asked.data.session, size };
    }
    const p = z.object({ root: Path, session: z.string().regex(/^[\w-]{1,128}$/), agentSession: z.string().max(128).optional(), agent: Agent.optional(), named: NamedIn }).parse(raw);
    const root = await this.o.startRoot(p.root);
    const saved = p.agent === undefined || p.agentSession === undefined ? undefined : await this.#saved(p.agent).look(p.agentSession, root).catch((err: unknown) => { if (!(err instanceof ContractError)) throw err; return { cant: err.message }; });
    const own = p.agent === undefined ? p.agentSession : undefined;
    const scratch = own === undefined ? undefined : await scratchIn(await this.o.memory(), root, own);
    const o = await this.#look(root, p.session, scratch);
    // So does what the person sent it.
    const sent = join(receivedRootOf(await realpath(this.o.mossHome)), p.session);
    const repo = await repoOf(root);
    const { top, names } = await ignoredIn(root, this.o.userHome);
    // What git ignores is shown by name, an installed package never; the largest first.
    const ignored = (await lookAt(names.map((n) => ({ path: join(top, n), by: "read" as const })), { ...o, root: join(top, ".git") })).map((i) => ({ ...i, ticked: false }))
      .sort((a, b) => b.size - a.size).slice(0, NAMED_MAX);
    let size = 0;
    for await (const f of filesOf(top, { ...o, own: [top] })) size += f.size;
    const scratched = own === undefined ? [] : scratchFiles((await memoryOf(await this.o.memory(), own)).files);
    const large = largeUnnamed(scratched, [...new Set(scratched.map((f) => f.top))], await Promise.all(p.named.map((n) => realpath(n.path).catch(() => n.path))));
    const github = repo === undefined ? undefined : githubRemotesOf(repo)[0];
    return {
      // The scratch goes along with the agent's memory; what the agent names of it needs no line of its own.
      items: (await lookAt(p.named, o)).filter((i) => (scratch === undefined || !i.path.startsWith(scratch + sep)) && !i.path.startsWith(sent + sep)),
      ignored, ...(large.length === 0 ? {} : { large }), name: repo === undefined ? basename(root) : basename(repositoryName(repo)), size: Math.max(0, size - ignored.reduce((n, i) => n + i.size, 0)),
      ...(github === undefined ? {} : { repository: `${github.owner}/${github.name}` }), ...(scratch === undefined ? {} : { scratch }), at: { path: root, top }, ...(saved === undefined ? {} : "cant" in saved ? { cant: saved.cant } : saved.files.length === 0 && !saved.exported ? {} : { stamp: saved.stamp, ...(saved.apart === undefined ? {} : { apart: saved.apart }) }),
    };
  }

  async pack(raw: unknown): Promise<Packed> {
    const chat = z.object({ chat: z.literal(true), session: Session, agentSession: z.string().max(128).optional() }).safeParse(raw);
    if (chat.success) return this.#packChat(chat.data);
    const p = z.object({ root: Path, session: z.string().regex(/^[\w-]{1,128}$/), agentSession: z.string().max(128).optional(), agent: Agent.optional(), /** The conversation at an earlier look, since which its agent here did nothing. */ stamp: z.string().max(128).optional(), take: z.array(Path).max(NAMED_MAX * 2), scratchLeft: z.array(Path).max(NAMED_MAX).default([]), /** Its folder stays where it is, on the other computer, and its agent's memory with it: only what MOSS keeps beside it goes. */ stays: z.literal(true).optional(), /** Its folder went with another session of its project. */ joins: z.literal(true).optional() }).parse(raw);
    await this.#clean();
    const id = randomBytes(12).toString("hex");
    const dir = join(this.#dir, id);
    if (p.stays === true) {
      const files: Leaving["files"] = [];
      for await (const f of this.#kept(p.session)) files.push(f);
      if (files.length > FILES_MAX) throw refuse("There are too many files beside it.");
      this.#leaving.set(id, { dir, files, same: async () => true, at: this.#now() });
      return { pack: id, files: files.map(({ path: _p, ...f }) => f), total: files.reduce((n, f) => n + f.size, 0), spoke: true, outside: [] };
    }
    const root = await this.o.startRoot(p.root);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      const folder = p.joins === true ? { top: (await ignoredIn(root, this.o.userHome)).top, same: async () => true } : await packFolder(root, dir, this.o.userHome);
      const files: Leaving["files"] = "carried" in folder ? [{ kind: "pack", rel: `${folder.carried.pack}.pack`, path: join(dir, `${folder.carried.pack}.pack`), size: folder.size, mode: 0o600 }] : [];
      const own = p.agent === undefined ? p.agentSession : undefined;
      const memory = own === undefined ? { files: [], spoke: false } : await memoryOf(await this.o.memory(), own);
      const kept = p.agent === undefined || p.agentSession === undefined ? undefined : this.#saved(p.agent), sid = p.agentSession!;
      const saved = await kept?.look(sid, root, p.stamp, dir);
      for (const f of saved?.files ?? []) files.push({ kind: "saved", rel: f.rel, path: f.path, size: f.size, mode: f.mode });
      const holds = (all: readonly string[], f: string) => all.some((s) => f === s || f.startsWith(s.replace(/[/\\]+$/, "") + sep));
      const scratched = scratchFiles(memory.files), ofScratch = p.take.filter((t) => scratched.some((f) => holds([t], f.path)));
      // (What the person ticked goes, whatever its agent said.)
      const stays = (f: string) => holds(p.scratchLeft, f) && !holds(ofScratch, f);
      for (const f of memory.files) if (!f.rel.startsWith("scratch/") || !stays(f.path)) files.push({ kind: "memory", rel: f.rel, path: f.path, size: f.size, mode: f.mode });
      for await (const f of this.#kept(p.session)) files.push(f);
      const scratch = own === undefined ? undefined : await scratchIn(await this.o.memory(), root, own);
      const o = await this.#look(root, p.session, scratch);
      const home = await realpath(this.o.userHome);
      const outside: Packed["outside"] = [];
      for (const asked of p.take) {
        if (ofScratch.includes(asked)) continue;
        const path = await realpath(asked).catch(() => undefined);
        if (path === undefined || !mayGo(path, o)) continue;
        const st = await lstat(path);
        const inside = relative(folder.top, path);
        const ignored = inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
        const fromHome = relative(home, path);
        const rel = (ignored ? inside : fromHome.startsWith("..") || isAbsolute(fromHome) ? path.replace(/^[A-Za-z]:/, (d) => d[0]!) : fromHome).split(sep).filter((s) => s !== "").join("/");
        if (!ignored) outside.push({ path, rel });
        const kind = ignored ? "ignored" as const : "outside" as const;
        if (st.isFile()) files.push({ kind, rel, path, size: st.size, mode: st.mode & 0o777 });
        else for await (const f of filesOf(path, o)) files.push({ kind, rel: `${rel}/${relative(path, f.path).split(sep).join("/")}`, path: f.path, size: f.size, mode: f.mode & 0o777 });
        if (files.length > FILES_MAX) throw refuse("There are too many files in what goes along. Take fewer.");
      }
      this.#leaving.set(id, { dir, files, same: folder.same, ...(kept === undefined || saved === undefined ? {} : { still: () => kept.still(sid, root, saved.stamp) }), at: this.#now() });
      return { pack: id, ...("carried" in folder ? { carried: folder.carried } : {}), files: files.map(({ path: _p, ...f }) => f), total: files.reduce((n, f) => n + f.size, 0), spoke: memory.spoke || (saved?.files.length ?? 0) > 0, outside, lies: await this.#lies(p.session, root, folder.top, home, scratch) };
    } catch (err) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  async #chatHere(session: string): Promise<string> {
    return realpath(chatFolderOf(await realpath(this.o.mossHome), session)).catch(() => { throw refuse("The chat's folder isn't here."); });
  }

  async #packChat(p: { session: string; agentSession?: string | undefined }): Promise<Packed> {
    await this.#clean();
    const id = randomBytes(12).toString("hex");
    const dir = join(this.#dir, id);
    const folder = await this.#chatHere(p.session);
    const read = async () => { const all = []; for await (const e of chatEntries(folder)) { all.push(e); if (all.length > FILES_MAX) throw refuse("There are too many files in the chat's folder."); } return all; };
    const entries = await read();
    const looks = (all: typeof entries) => JSON.stringify(all.map((e) => [e.rel, e.size, e.changed, e.link, e.empty, e.mode]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)));
    const files: Leaving["files"] = entries.map(({ rel, path, size, mode, link, empty }) => ({ kind: "chat", rel, path, size, mode, ...(link === undefined ? {} : { link }), ...(empty === undefined ? {} : { empty }) }));
    const memory = p.agentSession === undefined ? { files: [], spoke: false } : await memoryOf(await this.o.memory(), p.agentSession);
    for (const f of memory.files) files.push({ kind: "memory", rel: f.rel, path: f.path, size: f.size, mode: f.mode });
    for await (const f of this.#kept(p.session)) files.push(f);
    const was = looks(entries);
    this.#leaving.set(id, { dir, files, same: async () => looks(await read()) === was, at: this.#now() });
    const scratch = p.agentSession === undefined ? undefined : await scratchIn(await this.o.memory(), folder, p.agentSession);
    return { pack: id, files: files.map(({ path: _p, ...f }) => f), total: files.reduce((n, f) => n + f.size, 0), spoke: memory.spoke, outside: [], lies: await this.#lies(p.session, folder, folder, await realpath(this.o.userHome), scratch) };
  }

  /** What MOSS keeps beside a session here. */
  async *#kept(session: string): AsyncGenerator<Leaving["files"][number]> {
    for (const [name, at] of Object.entries(this.#beside(session))) for await (const f of plainFiles(at)) if (name !== "received" || !isFetched(relative(at, f.path).split(sep)[0]!)) yield { kind: "session", rel: `${name}/${relative(at, f.path).split(sep).join("/")}`, ...f };
  }

  /** The next pieces, from byte `at` of file `file` on. */
  async read(raw: unknown): Promise<{ pieces: Piece[]; next?: { file: number; at: number } }> {
    const p = z.object({ pack: z.string(), file: z.number().int().nonnegative(), at: z.number().int().nonnegative() }).parse(raw);
    const l = this.#leaving.get(p.pack);
    if (l === undefined) throw refuse("The copy was given up there.");
    l.at = this.#now();
    const pieces: Piece[] = [];
    let { file, at } = p;
    let room = PIECE_BYTES;
    while (file < l.files.length && room > 0 && pieces.length < 500) {
      const f = l.files[file]!;
      if (at === 0) l.hash = { file, at: 0, h: createHash("sha256") };
      if (l.hash?.file !== file || l.hash.at !== at) throw refuse("The copy was read out of turn.");
      const buf = Buffer.alloc(Math.min(room, f.size - at));
      if (buf.length > 0) {
        const h = await open(f.path, "r");
        try { if ((await h.read(buf, 0, buf.length, at)).bytesRead !== buf.length) throw refuse(`${basename(f.path)} changed while it was read.`); } finally { await h.close(); }
        l.hash.h.update(buf);
      }
      at += buf.length;
      l.hash.at = at;
      room -= Math.max(buf.length, 200);
      const done = at >= f.size;
      pieces.push({ file, data: buf.toString("base64"), ...(done ? { hash: l.hash.h.digest("hex") } : {}) });
      if (done) { file++; at = 0; }
    }
    return { pieces, ...(file < l.files.length ? { next: { file, at } } : {}) };
  }

  /** Whether the folder is still what was packed. */
  async same(raw: unknown): Promise<{ same: boolean; /** Its agent's conversation was written to since, and not by MOSS. */ open?: true }> {
    const l = this.#leaving.get(z.object({ pack: z.string() }).parse(raw).pack);
    return { same: l !== undefined && await l.same(), ...(l?.still !== undefined && !await l.still() ? { open: true as const } : {}) };
  }

  // -- coming ---------------------------------------------------------------------------------------------------------

  /** Where a folder called `name` would come to lie here, and the room there is. */
  async plan(raw: unknown): Promise<{ place: string; worktree: boolean; free: number; chat?: true; project?: true; /** Whether that agent is here, and signed in where that can be asked. */ agent?: { here: boolean; signedIn?: boolean } }> {
    const p = z.object({ name: z.string().min(1).max(200), repository: z.string().max(200).optional(), chat: z.literal(true).optional(), project: z.literal(true).optional(), agent: Agent.optional() }).parse(raw);
    const home = await realpath(this.o.userHome);
    // `chat` in the answer: this MOSS knows how to take one.
    if (p.chat === true) return { place: this.#tree(chatFolderOf(await realpath(this.o.mossHome), p.name), home), worktree: false, free: await this.#free(), chat: true };
    const clone = await this.#clone(p.repository);
    return { place: this.#tree(clone === undefined ? await free(join(home, "MOSS", p.name)) : join(home, "MOSS", "worktrees", basename(clone)), home), worktree: clone !== undefined, free: await this.#free(), ...(p.project === true ? { project: true as const } : {}), ...(p.agent === undefined ? {} : { agent: await this.#agentHere(p.agent) }) };
  }

  /** Another program's agent, as a session of it would find it here. */
  async #agentHere(agent: string): Promise<{ here: boolean; signedIn?: boolean }> {
    const its = this.o.saved?.(agent);
    if (its === undefined || !await its.installed()) return { here: false };
    await its.saved.commands?.checkImport(this.o.self());
    const signedIn = await its.saved.signedIn();
    return { here: true, ...(signedIn === undefined ? {} : { signedIn }) };
  }
  #saved(agent: string): SavedSessions {
    const its = this.o.saved?.(agent)?.saved;
    if (its === undefined) throw refuse(`MOSS on ${this.o.self()} doesn't know how this session's agent keeps its conversations.`);
    return its;
  }

  async begin(raw: unknown): Promise<{ move: string }> {
    const p = z.object({ carried: Carried.optional(), /** The tree path of its folder here, where nothing is carried. */ stays: Path.optional(), /** With `stays`: that folder came with another session of its project; the tree path of all of it (`Lies.top`). Its own memory and files come now. */ joins: Path.optional(), chat: z.literal(true).optional(), files: z.array(MoveFile).max(FILES_MAX), repository: z.string().max(200).optional(), agentSession: z.string().max(128).optional(), agent: Agent.optional(), session: z.string().regex(/^[\w-]{1,96}$/).optional() }).parse(raw);
    if ([p.carried, p.stays, p.chat].filter((x) => x !== undefined).length !== 1 || (p.carried !== undefined && p.files.length === 0) || (p.chat === true && p.session === undefined)) throw refuse("The copy isn't whole.");
    // The preview may have been open while the destination changed.
    if (p.agent && p.files.some(f => f.kind === "saved")) {
      const store = this.#saved(p.agent);
      if (store.commands && !(await this.#agentHere(p.agent)).here) throw refuse(`${store.name} isn't on ${this.o.self()}. Set it up there first.`);
    }
    await this.#clean();
    const total = p.files.reduce((n, f) => n + f.size, 0);
    // The pieces, and the folder and files written from them.
    if (total * 2.2 > await this.#free()) throw refuse(`There isn't room on ${this.o.self()} for it.`);
    const id = randomBytes(12).toString("hex");
    const dir = join(this.#dir, id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const clone = await this.#clone(p.repository);
    this.#coming.set(id, { dir, ...(p.carried === undefined ? {} : { carried: p.carried }), ...(p.stays === undefined ? {} : { stays: p.stays }), ...(p.joins === undefined ? {} : { joins: p.joins }), ...(p.chat === true ? { chat: true as const } : {}), files: p.files, next: 0, at: this.#now(), hash: createHash("sha256"), written: 0, undo: [], ...(clone === undefined ? {} : { clone }), ...(p.agentSession === undefined ? {} : { sid: p.agentSession }), ...(p.agent === undefined ? {} : { agent: p.agent }), ...(p.session === undefined ? {} : { session: p.session }) });
    return { move: id };
  }

  async write(raw: unknown): Promise<{ ok: true }> {
    const p = z.object({ move: z.string(), pieces: z.array(Piece).max(500) }).parse(raw);
    const c = this.#of(p.move);
    for (const piece of p.pieces) {
      const f = c.files[piece.file];
      if (f === undefined || piece.file !== c.next) throw refuse("The copy came out of turn.");
      const bytes = Buffer.from(piece.data, "base64");
      if (c.written + bytes.length > f.size) throw refuse("A file came larger than it was said to be.");
      const h = await open(join(c.dir, String(piece.file)), c.written === 0 ? "w" : "a", 0o600);
      try { await h.write(bytes); } finally { await h.close(); }
      c.hash.update(bytes);
      c.written += bytes.length;
      if (piece.hash === undefined) continue;
      if (c.written !== f.size || c.hash.digest("hex") !== piece.hash) throw refuse("A file didn't arrive whole.");
      c.next++;
      c.written = 0;
      c.hash = createHash("sha256");
    }
    return { ok: true };
  }

  /** Everything to its place: the folder, the agent's memory, the files. Answers the session's folder and where the files from
   *  elsewhere lie. */
  async place(raw: unknown): Promise<{ root: string; path: string; branch?: string; files?: string; scratch?: string; sent?: string; lies?: Lies }> {
    const c = this.#of(z.object({ move: z.string() }).parse(raw).move);
    if (c.next !== c.files.length || (c.stays === undefined && c.chat !== true && c.files[0]?.kind !== "pack")) throw refuse("The copy isn't whole yet.");
    const { carried } = c;
    if (c.joins === undefined && (c.stays !== undefined || (carried === undefined && c.chat !== true))) return this.#placeBeside(c);
    const home = await realpath(this.o.userHome);
    const pack = join(c.dir, "0");
    const put = async (from: string, to: string, mode: number, made?: () => void) => {
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to, 1);
      made?.();
      const h = await open(to, "r+");
      try { await h.chmod(mode | 0o600); } finally { await h.close(); }
    };
    try {
      const at = c.joins !== undefined ? await this.#joined(c) : carried === undefined ? await this.#placeChat(c, put) : c.clone === undefined ? await placeFolder(carried, pack, join(home, "MOSS")).then((x) => ({ ...x, branch: undefined, undo: () => rm(x.top, { recursive: true, force: true }) }))
        : await placeWorktree(carried, pack, c.clone, join(home, "MOSS", "worktrees", basename(c.clone)));
      c.undo.push(at.undo);
      let files: string | undefined;
      if (c.files.some((f) => f.kind === "outside")) {
        const under = join(home, "MOSS", "Moved files");
        await mkdir(under, { recursive: true });
        for (let n = 1; files === undefined; n++) {
          const dir = join(under, n === 1 ? basename(at.top) : `${basename(at.top)}-${n}`);
          await mkdir(dir).then(() => { files = dir; }, (err: NodeJS.ErrnoException) => { if (err.code !== "EEXIST") throw err; });
        }
        c.undo.push(() => rm(files!, { recursive: true, force: true }));
      }
      const dirs = await this.o.memory();
      const real = await realpath(at.path);
      const own = c.agent === undefined ? c.sid : undefined;
      const keys = own === undefined ? undefined : await keysOf(real);
      const saved = c.files.flatMap((f, i) => (f.kind === "saved" ? [{ rel: f.rel, from: join(c.dir, String(i)), size: f.size }] : []));
      if (saved.length > 0) {
        if (c.agent === undefined || c.sid === undefined) throw refuse("The copy isn't whole.");
        const store = this.#saved(c.agent), commands = store.commands, sid = c.sid;
        // A command has no file-level undo. Wait for the first handover page, after the source has checked for changes.
        if (commands && c.session && this.o.over && !this.o.over.keepsHere?.(c.session)) c.importSession = () => commands.importSession(saved, sid, real);
        else c.undo.push(await store.put(saved, sid, real));
      }
      for (const [i, f] of c.files.entries()) {
        if (f.kind === "pack" || f.kind === "chat" || f.kind === "saved") continue;
        const from = join(c.dir, String(i));
        if (f.kind === "memory") {
          const to = own === undefined || keys === undefined ? undefined : await memoryPlace(dirs, keys, own, f.rel);
          if (to === undefined) throw refuse("The agent's memory came with a name that isn't its own.");
          await put(from, to, 0o600);
          c.undo.push(() => rm(to, { force: true }));
          continue;
        }
        const bad = f.rel.split("/").some((s) => s === "" || s === "." || s === ".." || s.toLowerCase() === ".git" || (this.o.os === "windows" && /[\\:]/.test(s)));
        if (bad) throw refuse("A file came with a name that can't be used there.");
        if (f.kind === "session") {
          const [name, ...rel] = f.rel.split("/");
          const under = c.session === undefined ? undefined : (this.#beside(c.session) as Record<string, string>)[name!];
          if (under === undefined || rel.length === 0) throw refuse("A file came with a name that can't be used there.");
          await this.#putAgain(c, from, join(under, ...rel), f.mode, put);
          continue;
        }
        const to = join(f.kind === "ignored" ? at.top : files!, ...f.rel.split("/"));
        if (c.joins === undefined || f.kind !== "ignored") { await put(from, to, f.mode); continue; }
        // (In a folder that is there already, a file that is there stays.)
        if (await put(from, to, f.mode).then(() => true, (err: NodeJS.ErrnoException) => { if (err.code !== "EEXIST") throw err; return false; })) c.undo.push(() => rm(to, { force: true }));
      }
      c.root = this.#tree(at.path, home);
      if (saved.length && c.agent && c.sid && !c.importSession && this.#saved(c.agent).commands) await this.#checkImported(c.agent, c.root, c.sid);
      const sent = c.session !== undefined && c.files.some((f) => f.kind === "session" && f.rel.startsWith("received/")) ? this.#beside(c.session).received : undefined;
      const scratch = own === undefined ? undefined : await scratchIn(dirs, real, own);
      return { root: c.root, path: real, ...(c.session === undefined ? {} : { lies: await this.#lies(c.session, real, at.top, home, scratch) }), ...(sent === undefined ? {} : { sent }), ...(at.branch === undefined ? {} : { branch: at.branch }), ...(files === undefined ? {} : { files }), ...(scratch === undefined ? {} : { scratch }) };
    } catch (err) {
      await this.#undo(c);
      throw (err as { code?: string }).code === "ENOSPC" ? refuse(`The disk of ${this.o.self()} is full.`) : err;
    }
  }

  /** A chat's folder, in the one place a chat's folder has here. */
  async #placeChat(c: Coming, put: (from: string, to: string, mode: number) => Promise<void>): Promise<{ top: string; path: string; branch: undefined; undo(): Promise<void> }> {
    const top = chatFolderOf(await realpath(this.o.mossHome), c.session!);
    await mkdir(dirname(top), { recursive: true, mode: 0o700 });
    const aside = await stepAside(top, true);
    let made = false;
    const undo = async () => { if (made) await rm(top, { recursive: true, force: true }); if (aside) await rename(aside, top); };
    try {
      await mkdir(top, { mode: 0o700 });
      made = true;
      const links: { to: string; link: string }[] = [];
      for (const [i, f] of c.files.entries()) {
        if (f.kind !== "chat") continue;
        const parts = f.rel.split("/");
        if (parts.some((s) => s === "" || s === "." || s === ".." || (this.o.os === "windows" && (/[\\:*?"<>|]/.test(s) || /[. ]$/.test(s))))) throw refuse(`${f.rel.slice(0, 200)} has a name that can't be used on ${this.o.self()}.`);
        const to = join(top, ...parts);
        if (f.link !== undefined) links.push({ to, link: f.link });
        else if (f.empty === true) await mkdir(to, { recursive: true });
        else await put(join(c.dir, String(i)), to, f.mode).catch((err: NodeJS.ErrnoException) => { throw err.code === "EEXIST" ? refuse(`${f.rel.slice(0, 200)} and another name in its folder are the same on ${this.o.self()}.`) : err; });
      }
      // Last, so that nothing is written through one.
      for (const l of links) { await mkdir(dirname(l.to), { recursive: true }); await symlink(l.link, l.to); }
      const path = await realpath(top);
      if (aside) (c.put ??= []).push(() => rm(aside, { recursive: true, force: true }));
      return { top: path, path, branch: undefined, undo };
    } catch (err) { await undo().catch(() => {}); throw err; }
  }

  /** The folder another session of the project brought, and this one's place in it (one git carries nothing of is made). */
  async #joined(c: Coming): Promise<{ top: string; path: string; branch: undefined; undo(): Promise<void> }> {
    const top = await this.o.startRoot(c.joins!);
    const inside = c.stays === c.joins ? [] : c.stays!.startsWith(`${c.joins}/`) ? c.stays!.slice(c.joins!.length + 1).split("/") : undefined;
    if (inside === undefined || inside.some((s) => s === "" || s === "." || s === "..")) throw refuse("The copy isn't whole.");
    await mkdir(join(top, ...inside), { recursive: true });
    return { top, path: await this.o.startRoot(c.stays!), branch: undefined, undo: async () => {} };
  }

  /** A session whose folder is here already: what was kept beside it on the other computer joins what is kept here. A file that is here
   *  under that name is this computer's own (its agent was told of it) and stays. */
  async #placeBeside(c: Coming): Promise<{ root: string; path: string }> {
    const path = await this.o.startRoot(c.stays!);
    try {
      for (const [i, f] of c.files.entries()) {
        const [name, ...rel] = f.rel.split("/");
        const under = f.kind !== "session" || c.session === undefined ? undefined : (this.#beside(c.session) as Record<string, string>)[name!];
        if (under === undefined || rel.length === 0 || rel.some((s) => s === "" || s === "." || s === ".." || (this.o.os === "windows" && /[\\:]/.test(s)))) throw refuse("A file came with a name that can't be used there.");
        const to = join(under, ...rel);
        await mkdir(dirname(to), { recursive: true, mode: 0o700 });
        const made = await copyFile(join(c.dir, String(i)), to, 1).then(() => true, (err: NodeJS.ErrnoException) => { if (err.code !== "EEXIST") throw err; return false; });
        if (made) c.undo.push(() => rm(to, { force: true }));
      }
    } catch (err) {
      await this.#undo(c);
      throw (err as { code?: string }).code === "ENOSPC" ? refuse(`The disk of ${this.o.self()} is full.`) : err;
    }
    c.root = c.stays!;
    return { root: c.root, path };
  }

  /** What MOSS keeps beside a session (`deletion/session-files.ts` lists it), by the name it goes under. Its runtime's state and
   *  errors are this computer's. */
  #beside(session: string): { received: string; outputs: string; diffs: string; agent: string } {
    const home = this.o.mossHome;
    return { received: join(receivedRootOf(home), session), outputs: outdirPath(home, session), diffs: diffDirPath(home, session), agent: transcriptPaths(home, session).dir };
  }

  async #lies(session: string, root: string, top: string, home: string, scratch: string | undefined): Promise<Lies> {
    const { received, outputs } = this.#beside(session);
    return { root, top: await realpath(top), home, beside: { received, outputs }, ...(scratch === undefined ? {} : { scratch }) };
  }

  /** A session that comes back finds its own files from before: the one that is there steps aside until the move is done. */
  async #putAgain(c: Coming, from: string, to: string, mode: number, put: (from: string, to: string, mode: number, made: () => void) => Promise<void>): Promise<void> {
    const aside = await stepAside(to, false);
    let made = false;
    c.undo.push(async () => { if (made) await rm(to, { force: true }); if (aside) await rename(aside, to); });
    if (aside) (c.put ??= []).push(() => rm(aside, { force: true }));
    await put(from, to, mode, () => { made = true; });
  }

  // -- handing over ---------------------------------------------------------------------------------------------------

  async #checkImported(agent: string, root: string, sid: string): Promise<void> {
    try {
      if (!this.o.over) throw refuse("The session can't be opened here.");
      await this.o.over.checkImported(agent, root, sid);
    } catch {
      throw refuse(`${this.#saved(agent).name} couldn't open the imported session on ${this.o.self()}.`);
    }
  }

  /** The session's record, a page at a time, the first with what it is. */
  async session(raw: unknown): Promise<{ ok: true }> {
    const p = z.object({ move: z.string(), handed: Handed.optional(), /** With `handed`: the last record that is here already. */ after: z.number().int().min(-1).default(-1), records: z.array(z.record(z.string(), z.unknown())).max(20_000) }).parse(raw);
    const c = this.#of(p.move);
    const file = join(c.dir, "session.ndjson");
    if (p.handed !== undefined) {
      if (c.importSession) {
        if (!c.agent || !c.root || c.session !== p.handed.view.id || c.agent !== p.handed.record.backend || c.sid !== p.handed.record.agentSessionId) throw refuse("The copy isn't whole.");
        const sid = await c.importSession();
        await this.#checkImported(c.agent, c.root, sid);
        p.handed.record.agentSessionId = sid;
      }
      c.handed = p.handed;
      if (p.after < 0) await rm(file, { force: true });
    }
    // (Of one whose folder stays, the conversation comes first.)
    if ((c.handed === undefined && c.stays === undefined) || c.taking !== undefined) throw refuse("The copy came out of turn.");
    if (p.records.length > 0) await appendFile(file, p.records.map((r) => `${JSON.stringify(r)}\n`).join(""), { mode: 0o600 });
    return { ok: true };
  }

  /** From here on this computer keeps the session. Refused, it doesn't. */
  async take(raw: unknown): Promise<{ root: string }> {
    const p = z.object({ move: z.string(), /** What its agent hears first; none where nothing changed for it. */ heard: Heard.optional() }).parse(raw);
    const c = this.#of(p.move);
    const { over } = this.o;
    c.taking ??= (async () => {
      if (c.handed === undefined || c.root === undefined || c.session !== c.handed.view.id || over === undefined) throw refuse("The copy isn't whole yet.");
      const records: SessionRecord[] = [];
      for (const [n, l] of (await readFile(join(c.dir, "session.ndjson"), "utf8").catch(() => "")).split("\n").entries()) {
        if (l !== "") records.push(JSON.parse(l) as SessionRecord);
        if (n % 1_000 === 999) await new Promise<void>((r) => setTimeout(r, 0));
      }
      await over.arrive(c.handed, records, { move: p.move, root: c.root, ...(p.heard === undefined ? {} : { heard: p.heard }) });
      c.undo = [];
      for (const done of c.put?.splice(0) ?? []) await done().catch(() => {});
      return { root: c.root };
    })();
    return c.taking;
  }

  /** Whether that move brought the session here to stay. If it didn't, what came is taken back, and it can't any more. */
  async settle(raw: unknown): Promise<{ root?: string }> {
    const p = z.object({ move: z.string(), session: z.string() }).parse(raw);
    await this.#coming.get(p.move)?.taking?.catch(() => {});
    const root = this.o.over?.kept(p.session, p.move);
    await this.drop({ move: p.move });
    return root === undefined ? {} : { root };
  }

  /** The move is done: only the pieces go. `session`: it came to rest here (`HandOver.open`). */
  async keep(raw: unknown): Promise<{ ok: true }> { const { move, session } = z.object({ move: z.string(), session: z.string().optional() }).parse(raw); if (session !== undefined) this.o.over?.open(session, move); const c = this.#coming.get(move); if (c !== undefined) { c.undo = []; for (const done of c.put?.splice(0) ?? []) await done().catch(() => {}); } await this.drop(raw); return { ok: true }; }

  /** Either half given up: what it made goes. */
  async drop(raw: unknown): Promise<{ ok: true }> {
    const { move: id } = z.object({ move: z.string() }).parse(raw);
    const c = this.#coming.get(id);
    if (c !== undefined) await this.#undo(c);
    const dir = c?.dir ?? this.#leaving.get(id)?.dir;
    this.#coming.delete(id);
    this.#leaving.delete(id);
    if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => {});
    return { ok: true };
  }

  async close(): Promise<void> { for (const id of [...this.#coming.keys(), ...this.#leaving.keys()]) await this.drop({ move: id }); }

  #now(): number { return this.o.now?.() ?? Date.now(); }
  #of(id: string): Coming { const c = this.#coming.get(id); if (c === undefined) throw refuse("The copy was given up there."); c.at = this.#now(); return c; }
  async #undo(c: Coming): Promise<void> { for (const u of c.undo.splice(0).reverse()) await u().catch(() => {}); }
  async #free(): Promise<number> { const s = await statfs(this.o.userHome); return s.bavail * s.bsize; }
  async #clone(repository: string | undefined): Promise<string | undefined> {
    if (repository === undefined || !/^[\w.-]+\/[\w.-]+$/.test(repository)) return undefined;
    const at = join(await realpath(this.o.userHome), "MOSS", repository.split("/")[1]!);
    const repo = await repoOf(at);
    return repo !== undefined && repo.top === at && githubRemotesOf(repo).some((r) => `${r.owner}/${r.name}`.toLowerCase() === repository.toLowerCase()) ? at : undefined;
  }
  /** What a stop of the engine, or a computer that went away, left behind goes after a day. */
  async #clean(): Promise<void> {
    const now = this.#now();
    for (const [id, x] of [...this.#coming, ...this.#leaving]) if (now - x.at > IDLE_MS) await this.drop({ move: id });
    for (const name of await readdir(this.#dir).catch(() => [] as string[])) {
      if (!/^[0-9a-f]{24}$/.test(name) || this.#coming.has(name) || this.#leaving.has(name)) continue;
      const st = await lstat(join(this.#dir, name)).catch(() => undefined);
      if (st !== undefined && now - st.mtimeMs > IDLE_MS) await rm(join(this.#dir, name), { recursive: true, force: true }).catch(() => {});
    }
  }
}
