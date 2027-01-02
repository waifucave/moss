// Where another program's coding agent (Claude Code, Codex) keeps a conversation on the computer it runs on, so that a moved session takes it along
// (`move-halves.ts`). Each agent's plugin says it as data in its quirks file (`savedSessions`), from that agent's own documentation or source, and
// nothing here knows an agent by name. Only MOSS's bundled plugins' words count (as `modelList`'s do): another plugin's could name any folder.
//
// * Leaving: the conversation's own files are read, found by its id alone. No other conversation is opened, and nothing there is written.
// * Coming: they go where that agent looks for them. An older copy of the same conversation that lies there (it moved away once) is set aside
//   beside them, under a name the agent doesn't read, and stays until the person deletes it.
// * `begunFrom`: a conversation gone on from another may hold only what came after, and name the file the rest is in. Those files go along; one
//   that isn't there refuses the move, since the agent would remember only a part.
// * Never a sign-in, a setting or a list of the agent's: a file that isn't the conversation's by its name is never taken, on either side.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { createZstdDecompress } from "node:zlib";
import { z } from "zod";
import { ContractError } from "../contracts/common";
import { resolveProgram, runCapture } from "./backend";
import { firstOpen } from "../platform/first-open";
import { runBounded } from "./model-list";
import type { MemoryFile } from "./agent-memory";
import { ExportCommands, ExportedSessions } from "./session-export";

const Folder = z.string().regex(/^[\w.-]+(?:\/[\w.-]+)*$/).max(256).refine((p) => !p.split("/").includes(".."), "a relative path with no `..`");
/** A file's name, as a pattern in which `{id}` stands for the conversation's id. */
const Name = z.string().min(1).max(256).refine((p) => { try { return p.includes("{id}") && p.startsWith("^") && p.endsWith("$") && new RegExp(p.replaceAll("{id}", "x")) instanceof RegExp; } catch { return false; } }, "a whole name's pattern with `{id}`");

const SavedFiles = z.strictObject({
  /** The agent's own folder in the person's home, or the one `env` names where its launch passes that variable on. */
  home: Folder,
  env: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/).optional(),
  /** The folders in it that hold conversations, the one for those in use first. */
  folders: z.array(Folder).min(1).max(4),
  /** `by-folder`: each in a folder named after the one the session worked in. `same`: at the same place on every computer. */
  place: z.enum(["by-folder", "same"]),
  file: Name,
  /** Folders beside the file that belong to it, `{id}` standing for its id. */
  beside: z.array(z.string().regex(/^\{id\}(?:\/[\w-]+)*$/)).max(8).default([]),
  /** Where the first line of the file names the one it went on from, and what that one's file is called. */
  begunFrom: z.strictObject({ key: z.array(z.string().min(1).max(64)).min(1).max(6), file: Name }).optional(),
  /** A field of a line of the file that names things the agent keeps apart from it (`has`: a field of each), and what those are. */
  apart: z.strictObject({ key: z.string().regex(/^\w{1,64}$/), has: z.string().min(1).max(64), what: z.string().min(1).max(64) }).optional(),
  /** The agent's own command that ends well only while it is signed in. Its output is dropped. */
  signedIn: z.strictObject({
    program: z.string().regex(/^[\w-]{1,64}$/), args: z.array(z.string().max(64)).min(1).max(8),
    identity: z.strictObject({ versionArgs: z.array(z.string().max(256)).max(8), versionPattern: z.string().min(1).max(512) }),
  }).optional(),
});
export const SavedSessionsSchema = z.union([SavedFiles, ExportCommands]);
export type SavedSessionsDecl = z.infer<typeof SavedSessionsSchema>;

const SID = /^[A-Za-z0-9_-]{8,128}$/;
/** How far back a conversation's beginnings are followed. */
const BEGUN_MAX = 32;
const FIRST_LINE_MAX = 16 * 1024 * 1024;
/** A file written to later than this is looked at again before it counts as at rest. */
const QUIET_MS = 3_000;
const QUIET_TRIES = 3;
const refuse = (why: string) => new ContractError("refused", why);
/** Somebody writes to the conversation while MOSS's own agent rests. */
export const openElsewhere = (agent: string): string => `${agent} wrote to this session outside MOSS just now, so it seems to be open there too. Close it there, then move it.`;
const isThere = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);
const names = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
const named = (pattern: string, id: string): RegExp => new RegExp(pattern.replaceAll("{id}", id));
/** What the agents call the folder of a session's folder: each letter or digit as it is, anything else a dash. (One past 200 letters ends in a hash of
 *  Claude Code's own; it finds a conversation in any of these folders by its id, so the hash is left out.) */
export const folderKey = (root: string): string => root.replace(/[^A-Za-z0-9]/g, "-").slice(0, 200);

async function* below(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, e.name);
    if (e.isDirectory()) yield* below(path);
    else if (e.isFile()) yield path;
  }
}

/** A conversation's file as it reads, packed or not. */
function reading(path: string) {
  const raw = createReadStream(path);
  if (!path.endsWith(".zst")) return { raw, text: raw };
  const text = raw.pipe(createZstdDecompress());
  // (An error of the file itself isn't the pipe's.)
  raw.on("error", (err) => { text.destroy(err); });
  return { raw, text };
}

async function firstLine(path: string): Promise<string> {
  const { raw, text } = reading(path);
  const got: Buffer[] = [];
  let size = 0;
  try {
    for await (const c of text) {
      const chunk = c as Buffer, end = chunk.indexOf(10);
      got.push(end < 0 ? chunk : chunk.subarray(0, end));
      size += chunk.length;
      if (end >= 0 || size > FIRST_LINE_MAX) break;
    }
  } finally { raw.destroy(); text.destroy(); }
  return Buffer.concat(got).toString("utf8");
}

export interface SavedSessionsOptions {
  decl: SavedSessionsDecl;
  /** The backend's own identity-checked program, with the same environment as an agent. */
  command?(args: string[], maxBytes: number): Promise<string | undefined>;
  /** As the person knows the agent. */
  name: string;
  /** The environment its launch gives it. */
  env(): Readonly<Record<string, string | undefined>>;
  userHome?: string;
  now?(): number;
  /** How long a file must have been left alone to count as at rest. */
  quietMs?: number;
}

/** A conversation as it lies here. `stamp`: another one later means it was written to. `apart`: what the agent keeps elsewhere and can't go along. */
export interface SavedLook { files: MemoryFile[]; stamp: string; apart?: string; /** An export preview stays in memory. */ exported?: true }

/** One agent's saved conversations on this computer. */
export class SavedSessions {
  readonly #store: FileSessions | ExportedSessions;
  constructor(o: SavedSessionsOptions) {
    this.#store = "export" in o.decl ? new ExportedSessions({ ...o, decl: o.decl }) : new FileSessions({ ...o, decl: o.decl });
  }
  get name(): string { return this.#store.name; }
  signedIn() { return this.#store.signedIn(); }
  filesOf(sid: string, root: string): Promise<MemoryFile[]> {
    return this.#store instanceof FileSessions ? this.#store.filesOf(sid, root) : Promise.resolve([]);
  }
  look(sid: string, root: string, was?: string, dir?: string) { return this.#store.look(sid, root, was, dir); }
  still(sid: string, root: string, stamp: string) { return this.#store.still(sid, root, stamp); }
  get commands() { return this.#store instanceof ExportedSessions ? this.#store : undefined; }
  async put(files: readonly { rel: string; from: string; size: number }[], sid: string, root: string) {
    if (this.#store instanceof FileSessions) return this.#store.put(files, sid, root);
    // No command-level undo. Never delete an agent's own conversation on a failed handover.
    await this.#store.importSession(files, sid, root, false);
    return async () => {};
  }
}

class FileSessions {
  constructor(private readonly o: SavedSessionsOptions & { decl: z.infer<typeof SavedFiles> }) {}
  get name(): string { return this.o.name; }

  async #home(): Promise<string> {
    const env = this.o.env(), given = this.o.decl.env === undefined ? undefined : env[this.o.decl.env];
    const dir = given !== undefined && given !== "" && isAbsolute(given) ? given : join((process.platform === "win32" ? env["USERPROFILE"] : env["HOME"]) || (this.o.userHome ?? homedir()), ...this.o.decl.home.split("/"));
    return realpath(dir).catch(() => dir);
  }

  /** Whether the agent says it is signed in here; undefined where there is no way to ask it. */
  async signedIn(): Promise<boolean | undefined> {
    const s = this.o.decl.signedIn;
    if (s === undefined) return undefined;
    const env = this.o.env() as Record<string, string>;
    const path = await resolveProgram(s.program, env["PATH"] ?? env["Path"]);
    if (path === undefined) return false;
    // Only a look before a move: one macOS would ask the person about isn't started for it, so it can't be asked here.
    if (await firstOpen.asks(path)) return undefined;
    const said = await runCapture(path, [...s.identity.versionArgs], env, 10_000).catch(() => undefined);
    if (said === undefined || !new RegExp(s.identity.versionPattern, "m").test(said.trim())) return false;
    return (await runBounded(path, s.args, env, 15_000, 64 * 1024)) !== undefined;
  }

  /** The files with that name, `by-folder` in the folders under each of `folders`, `same` anywhere below them. */
  async #find(home: string, name: RegExp): Promise<string[]> {
    const out: string[] = [];
    for (const f of this.o.decl.folders) {
      const top = join(home, ...f.split("/"));
      if (this.o.decl.place === "same") { for await (const p of below(top)) if (name.test(basename(p))) out.push(p); continue; }
      for (const key of await names(top)) for (const n of await names(join(top, key))) if (name.test(n) && await lstat(join(top, key, n)).then((s) => s.isFile(), () => false)) out.push(join(top, key, n));
    }
    return out;
  }

  async #begunFrom(path: string): Promise<string | undefined> {
    const from = this.o.decl.begunFrom;
    if (from === undefined) return undefined;
    let at: unknown;
    try { at = JSON.parse(await firstLine(path)); } catch { throw refuse(`${this.name}'s record of this session can't be read.`); }
    for (const k of from.key) at = typeof at === "object" && at !== null && Object.hasOwn(at, k) ? (at as Record<string, unknown>)[k] : undefined;
    if (at === undefined || at === null) return undefined;
    if (typeof at !== "string" || !SID.test(at)) throw refuse(`${this.name}'s record of this session can't be read.`);
    return at;
  }

  /** The conversation's files, each with the name it goes under; none when it isn't here. `root`: the session's folder. */
  async filesOf(sid: string, root: string): Promise<MemoryFile[]> {
    if (!SID.test(sid)) return [];
    const { decl } = this.o, home = await this.#home(), files: MemoryFile[] = [];
    const add = async (path: string, from: string) => {
      const st = await lstat(path);
      if (st.isFile()) files.push({ rel: relative(from, path).split(sep).join("/"), path, size: st.size, mode: 0o600 });
    };
    const found = await this.#find(home, named(decl.file, sid));
    if (decl.place === "by-folder") {
      // (The one in its own folder counts; of others the one written last.)
      const age = new Map(await Promise.all(found.map(async (p) => [p, (basename(dirname(p)) === folderKey(root) ? 1e15 : 0) + (await lstat(p)).mtimeMs] as const)));
      const its = found.sort((a, b) => age.get(b)! - age.get(a)!)[0];
      if (its === undefined) return [];
      await add(its, dirname(its));
      for (const b of decl.beside) for await (const p of below(join(dirname(its), ...b.replace("{id}", sid).split("/")))) await add(p, dirname(its));
      return files;
    }
    const seen = new Set<string>(), left = [...found];
    for (const p of found) await add(p, home);
    while (left.length > 0) {
      const id = await this.#begunFrom(left.pop()!);
      if (id === undefined || seen.has(id)) continue;
      if (seen.size >= BEGUN_MAX) throw refuse(`This session goes back through too many others of ${this.name}.`);
      seen.add(id);
      const before = (await this.#find(home, named(decl.begunFrom!.file, id))).filter((p) => !files.some((f) => f.path === p));
      if (before.length === 0 && !files.some((f) => named(decl.begunFrom!.file, id).test(basename(f.path)))) throw refuse(`This session began from another one of ${this.name}, whose record isn't on this environment any more.`);
      for (const p of before) { await add(p, home); left.push(p); }
    }
    return files;
  }

  /** The files, once nothing writes to them: MOSS's own agent is at rest, so whoever still does is outside MOSS. `was`: the stamp of an earlier
   *  look since which MOSS's agent did nothing. */
  async look(sid: string, root: string, was?: string): Promise<SavedLook> {
    const quiet = this.o.quietMs ?? QUIET_MS;
    let files = await this.filesOf(sid, root), stamp = await this.#stamp(files, sid);
    for (let n = 0; files.length > 0 && Math.abs(Date.now() - stamp.last) < quiet; n++) {
      if (n >= QUIET_TRIES) throw this.#open();
      await new Promise((r) => setTimeout(r, quiet));
      const next = await this.filesOf(sid, root), now = await this.#stamp(next, sid);
      [files, stamp] = [next, now];
    }
    if (was !== undefined && was !== stamp.of) throw this.#open();
    const { apart } = this.o.decl;
    for (const f of apart === undefined ? [] : files) if (await this.#keepsApart(f.path, apart!)) return { files, stamp: stamp.of, apart: apart!.what };
    return { files, stamp: stamp.of };
  }

  /** Whether the conversation is still as it was at `stamp`. */
  async still(sid: string, root: string, stamp: string): Promise<boolean> { return (await this.#stamp(await this.filesOf(sid, root), sid)).of === stamp; }

  #open(): ContractError { return refuse(openElsewhere(this.name)); }

  async #stamp(files: readonly MemoryFile[], sid: string): Promise<{ of: string; last: number }> {
    const its = files.filter((f) => this.#its(f.rel, sid) === "own");
    const all = await Promise.all(its.map(async (f) => { const st = await lstat(f.path); return [f.rel, st.size, st.mtimeMs] as const; }));
    return { of: createHash("sha256").update(JSON.stringify(all.sort((a, b) => (a[0] < b[0] ? -1 : 1)))).digest("hex"), last: Math.max(0, ...all.map((x) => x[2])) };
  }

  async #keepsApart(path: string, apart: NonNullable<z.infer<typeof SavedFiles>["apart"]>): Promise<boolean> {
    if (!/\.jsonl(?:\.zst)?$/.test(path)) return false;
    const { raw, text } = reading(path), mark = `"${apart.key}":[{`;
    try {
      for await (const line of createInterface({ input: text, crlfDelay: Infinity })) {
        if (!line.includes(mark)) continue;
        const own = (JSON.parse(line) as Record<string, unknown>)[apart.key];
        if (Array.isArray(own) && own.some((x) => typeof x === "object" && x !== null && Object.hasOwn(x, apart.has))) return true;
      }
    } catch { throw refuse(`${this.name}'s record of this session can't be read.`); } finally { raw.destroy(); text.destroy(); }
    return false;
  }

  /** Whether `rel` can be one of the conversation's names, as `filesOf` gives them. */
  #its(rel: string, sid: string): "own" | "begun" | undefined {
    const parts = rel.split("/"), { decl } = this.o;
    if (!SID.test(sid) || parts.some((s) => s === "" || s === "." || s === ".." || /[\\\u0000-\u001f:]/.test(s))) return undefined;
    if (decl.place === "by-folder") {
      if (parts.length === 1) return named(decl.file, sid).test(rel) ? "own" : undefined;
      return decl.beside.some((b) => rel.startsWith(`${b.replace("{id}", sid)}/`)) ? "own" : undefined;
    }
    const folder = decl.folders.find((f) => rel.startsWith(`${f}/`)), file = parts.at(-1)!;
    if (folder === undefined || !parts.slice(folder.split("/").length, -1).every((s) => /^[\w-]+$/.test(s))) return undefined;
    return named(decl.file, sid).test(file) ? "own" : decl.begunFrom !== undefined && named(decl.begunFrom.file, "[A-Za-z0-9_-]{8,128}").test(file) ? "begun" : undefined;
  }

  /** Puts a conversation's files in their places for a session in `root`; answers how to take that back. */
  async put(files: readonly { rel: string; from: string; size: number }[], sid: string, root: string): Promise<() => Promise<void>> {
    const { decl } = this.o, home = await this.#home();
    const its = files.map((f) => ({ ...f, is: this.#its(f.rel, sid) }));
    if (its.some((f) => f.is === undefined) || !its.some((f) => f.is === "own")) throw refuse(`${this.name}'s record of this session came with a name that isn't its own.`);
    const top = decl.place === "same" ? home : join(home, ...decl.folders[0]!.split("/"), folderKey(root));
    const undo: (() => Promise<unknown>)[] = [];
    const back = async () => { for (const u of undo.splice(0).reverse()) await u().catch(() => {}); };
    const aside = async (path: string) => {
      if (!await isThere(path)) return;
      const to = `${path}.superseded-${this.o.now?.() ?? Date.now()}`;
      await rename(path, to);
      undo.push(() => rename(to, path));
    };
    try {
      for (const old of await this.#find(home, named(decl.file, sid))) {
        await aside(old);
        if (decl.place === "by-folder") for (const dir of new Set(decl.beside.map((b) => b.replace("{id}", sid).split("/")[0]!))) await aside(join(dirname(old), dir));
      }
      for (const f of its) {
        const to = join(top, ...f.rel.split("/"));
        if (f.is === "begun") {
          // What it began from may be here, in use for itself: that one stays, unless it is an older copy that ends sooner.
          const plain = f.rel.replace(/\.zst$/, ""), other = join(top, ...(plain === f.rel ? `${plain}.zst` : plain).split("/"));
          if (await isThere(other) || await lstat(to).then((s) => s.size >= f.size, () => false)) continue;
          await aside(to);
        }
        await mkdir(dirname(to), { recursive: true, mode: 0o700 });
        // (What is made is taken back also when only a part of it was written.)
        const h = await open(to, "wx", 0o600);
        undo.push(() => rm(to, { force: true }));
        await h.close();
        await copyFile(f.from, to);
      }
    } catch (err) { await back(); throw err; }
    return back;
  }
}
