// A file of the person's message to a coding session (`session.putFile`), placed where its agent can open it, on the computer
// the agent runs on: `<MOSS home>-received/<session>/sent-<random>/<name>`, beside MOSS's home (which no agent may read) and
// never in the project, as a phone's files are (`bots/staged-files.ts`, whose names and refusals these are). It comes in
// pieces, is written without an execute bit, and is not opened or run by MOSS. Files older than a month go when another comes. A chat's
// go into its own folder (`sentRootOf`) and stay there.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rm, type FileHandle } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { PUT_FILE_CHUNK_BYTES, PUT_FILE_MAX_BYTES } from "@waifucave/moss-protocol";
import { chatsRootOf, cleanFileName, refusedKind, sentRootOf } from "../bots/staged-files";
import { ContractError } from "../contracts/common";

/** A file that lies here, sent to a session on another computer (`file.put`), a piece at a time; answers its place there. */
export async function putThere(ask: (p: PutFile) => Promise<{ upload: string; path?: string }>, session: string, file: { path: string; name: string }): Promise<string> {
  const h = await open(file.path, "r");
  try {
    const { size } = await h.stat();
    let upload: string | undefined;
    for (let at = 0; ; ) {
      const buf = Buffer.alloc(Math.min(PUT_FILE_CHUNK_BYTES, size - at));
      if ((await h.read(buf, 0, buf.length, at)).bytesRead !== buf.length) throw refuse("The file changed while it was sent.");
      at += buf.length;
      const got = await ask({ id: session, ...(upload === undefined ? { name: file.name } : { upload }), dataBase64: buf.toString("base64"), last: at >= size } as PutFile);
      if (got.path !== undefined) return got.path;
      if (at >= size) throw refuse("The file didn't get there.");
      upload = got.upload;
    }
  } finally { await h.close(); }
}

const KEEP_MS = 30 * 24 * 60 * 60_000;
const IDLE_MS = 10 * 60_000;
const OPEN_MAX = 32;

export type PutFile = { id: string; name: string; dataBase64: string; last: boolean } | { id: string; upload: string; dataBase64: string; last: boolean };

const refuse = (why: string) => new ContractError("refused", why, { about: "message" });

export class SentFiles {
  readonly #open = new Map<string, { session: string; file: FileHandle; folder: string; path: string; size: number; at: number; busy?: boolean }>();
  constructor(private readonly o: { mossHome: string; userHome: string; self(): string; now?(): number }) {}

  async put(p: PutFile): Promise<{ upload: string; path?: string }> {
    const bytes = Buffer.from(p.dataBase64, "base64");
    if (bytes.length > PUT_FILE_CHUNK_BYTES || bytes.toString("base64") !== p.dataBase64) throw new ContractError("invalid", "a file's piece isn't what it should be");
    const now = this.o.now?.() ?? Date.now();
    for (const [id, u] of this.#open) if (now - u.at > IDLE_MS && !u.busy) await this.#drop(id);
    const id = "upload" in p ? p.upload : await this.#begin(p.id, p.name, bytes, now);
    const u = this.#open.get(id);
    if (u === undefined || u.session !== p.id || u.busy) throw refuse("That file's upload has ended. Attach it again.");
    u.busy = true;
    try {
      if (u.size + bytes.length > PUT_FILE_MAX_BYTES) throw refuse(`A file can be at most ${PUT_FILE_MAX_BYTES / 1024 / 1024} MB.`);
      await u.file.write(bytes);
      u.size += bytes.length;
      u.at = now;
      if (!p.last) return { upload: id };
      await u.file.close();
      this.#open.delete(id);
      return { upload: id, path: ["home", this.o.self(), ...relative(await realpath(this.o.userHome), u.path).split(sep)].join("/") };
    } catch (err) {
      await this.#drop(id);
      throw err;
    } finally { u.busy = false; }
  }

  async close(): Promise<void> { for (const id of [...this.#open.keys()]) await this.#drop(id); }

  async #begin(session: string, asked: string, first: Buffer, now: number): Promise<string> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(session)) throw new ContractError("invalid", "which session?");
    if (this.#open.size >= OPEN_MAX) throw refuse("Too many files are on their way at once. Try again in a moment.");
    const name = cleanFileName(asked);
    const why = refusedKind(name, first.subarray(0, 16));
    if (why !== undefined) throw refuse(why);
    const root = sentRootOf(this.o.mossHome, session);
    const base = join(root, session);
    await mkdir(base, { recursive: true, mode: 0o700 });
    const real = await realpath(base);
    const inHome = relative(await realpath(this.o.userHome), real);
    // The folder must be where it was made (no link in its place), in the home the tree names.
    if (inHome === "" || inHome.startsWith("..") || (await lstat(base)).isSymbolicLink() || (await lstat(root)).isSymbolicLink()) throw refuse("This environment has no place for a message's files.");
    if (root !== chatsRootOf(this.o.mossHome)) await this.#old(real, now);
    const id = randomBytes(12).toString("hex");
    const folder = join(real, `sent-${id}`);
    await mkdir(folder, { mode: 0o700 });
    const path = join(folder, name);
    this.#open.set(id, { session, file: await open(path, "wx", 0o600), folder, path, size: 0, at: now });
    return id;
  }

  async #drop(id: string): Promise<void> {
    const u = this.#open.get(id);
    if (u === undefined) return;
    this.#open.delete(id);
    await u.file.close().catch(() => {});
    await rm(u.folder, { recursive: true, force: true }).catch(() => {});
  }

  async #old(base: string, now: number): Promise<void> {
    const open = new Set([...this.#open.values()].map((u) => u.folder));
    for (const name of await readdir(base).catch(() => [] as string[])) {
      if (!/^sent-[0-9a-f]{24}$/.test(name) || open.has(join(base, name))) continue;
      const st = await lstat(join(base, name)).catch(() => undefined);
      if (st?.isDirectory() && now - st.mtimeMs > KEEP_MS) await rm(join(base, name), { recursive: true, force: true }).catch(() => {});
    }
  }
}
