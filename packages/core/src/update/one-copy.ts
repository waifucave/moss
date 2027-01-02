// MOSS and MOSS Code carry the same engine, plugins and Electron. Where both are installed, each large file of one app's folder
// that is the other's byte for byte becomes a second name of it. Windows' installer starts this at its end and does not wait
// (`engine one-copy`, packaging/windows/one-copy.nsh); Linux's packages do the same in their after-install script
// (packaging/linux/after-install.sh). On Windows it therefore runs beside whatever the person does: a file in use stays a
// copy, a setup or an uninstall ends it first, and an ended step leaves both apps whole (a rename either happened or did not).
// Nothing is written into a file: the second name is made beside it and renamed over it, so what the other app has stays as
// it was. What can't be linked (another disk, a file in use) stays a copy. MOSS's background host (resources/host) is MOSS
// Code's own app, so its files are looked for at the top of MOSS Code's too.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, link, lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Smaller files stay copies: they hold next to nothing of the whole. */
export const ONE_COPY_FROM_BYTES = 16 * 1024;
const HOST = "resources/host/";
/** The second name while it is made, beside the file it then replaces. One left by an ended step is removed by the next. */
const BESIDE = ".moss-one";

export interface OneCopy {
  /** Files of `mine` that became second names, and their bytes. */
  linked: number;
  bytes: number;
  /** Files that are the same but could not be linked, and so stayed copies. */
  kept: number;
}

/** `skip`: files of `mine` left alone (the running program, which can't be renamed over). A file of `mine` that already has a
 *  second name (the home's engine folder was linked from it) stays, and the other app's becomes its name instead. */
export async function oneCopy(mine: string, other: string, o: { skip?: readonly string[] } = {}): Promise<OneCopy> {
  const out: OneCopy = { linked: 0, bytes: 0, kept: 0 };
  const skip = new Set((o.skip ?? []).map((p) => resolve(p)));
  await clearLeft(mine);
  await clearLeft(other);
  for (const entry of await readdir(mine, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const a = join(entry.parentPath, entry.name);
    if (skip.has(resolve(a))) continue;
    const mineNow = await look(a);
    if (mineNow === undefined || mineNow.size < BigInt(ONE_COPY_FROM_BYTES)) continue;
    const rel = relative(mine, a).split(sep).join("/");
    let b = join(other, rel);
    let theirs = await look(b);
    if (theirs === undefined && rel.startsWith(HOST)) theirs = await look((b = join(other, rel.slice(HOST.length))));
    if (theirs === undefined || theirs.size !== mineNow.size || (theirs.dev === mineNow.dev && theirs.ino === mineNow.ino)) continue;
    let beside: string | undefined;
    try {
      if ((await hash(a)) !== (await hash(b))) continue;
      // Read again: the home may have been linked from the file while both were read.
      const [from, onto] = ((await look(a))?.nlink ?? 1n) > 1n && theirs.nlink === 1n ? [a, b] : [b, a];
      beside = `${onto}${BESIDE}`;
      await link(from, beside);
      await rename(beside, onto);
      out.linked++;
      out.bytes += Number(mineNow.size);
    } catch (err) {
      if (beside !== undefined) await rm(beside, { force: true }).catch(() => undefined);
      // Another disk: no file of this folder can be linked.
      if ((err as NodeJS.ErrnoException).code === "EXDEV") break;
      out.kept++;
    }
  }
  return out;
}

async function clearLeft(folder: string): Promise<void> {
  for (const rel of await readdir(folder, { recursive: true }).catch(() => [])) {
    if (rel.endsWith(BESIDE)) await rm(join(folder, rel), { force: true }).catch(() => undefined);
  }
}

/** A plain file's identity and size, or undefined for anything else (a link too). */
async function look(path: string): Promise<{ size: bigint; dev: bigint; ino: bigint; nlink: bigint } | undefined> {
  const st = await lstat(path, { bigint: true }).catch(() => undefined);
  return st?.isFile() ? st : undefined;
}

function hash(path: string): Promise<string> {
  return new Promise((done, bad) => {
    const h = createHash("sha256");
    createReadStream(path, { highWaterMark: 1 << 20 }).on("data", (c) => h.update(c)).on("error", bad).on("end", () => done(h.digest("hex")));
  });
}

/** The pipe whose name a running step holds: one step at a time for this person, from both apps together. */
export function oneCopyPipe(home = homedir()): string {
  return `\\\\.\\pipe\\moss-one-copy-${createHash("sha256").update(home.toLowerCase()).digest("hex").slice(0, 16)}`;
}

/** Waits for the name and takes it; undefined when another step still holds it after `waitMs`. Windows lets a pipe's name go
 *  when its process ends, however it ends. */
async function onlyOne(path: string, waitMs = 10 * 60_000): Promise<(() => void) | undefined> {
  for (const until = Date.now() + waitMs; ; await Bun.sleep(1000)) {
    const server = createServer();
    if (await new Promise<boolean>((done) => { server.once("error", () => done(false)); server.listen(path, () => done(true)); })) return () => void server.close();
    if (Date.now() >= until) return undefined;
  }
}

export const ONE_COPY_USAGE = "usage: moss-core engine one-copy --other <the other app's own engine file> [--log <file>]";

/** The app folder a packaged engine runs from (`<app>/resources/daemon/moss-core`), or undefined. */
export function appFolderOf(execPath: string): string | undefined {
  const daemon = dirname(execPath), resources = dirname(daemon);
  return basename(daemon) === "daemon" && basename(resources) === "resources" ? dirname(resources) : undefined;
}

/** `engine one-copy --other <file> [--log <file>]`: the files of THIS engine's app become second names of the other app's equal
 *  ones. Prints one JSON line, and adds it to the log where the home it belongs to exists (the setup that started it is gone by
 *  then). Never an error an installer must act on: what can't be linked stays a copy. */
export async function runOneCopy(argv: readonly string[], env: { execPath?: string; out(line: string): void; err(line: string): void }): Promise<number> {
  const at = argv.indexOf("--other"), engine = at < 0 ? undefined : argv[at + 1];
  const exec = env.execPath ?? process.execPath, mine = appFolderOf(exec), other = engine === undefined || !isAbsolute(engine) ? undefined : appFolderOf(engine);
  if (mine === undefined || other === undefined || resolve(other) === resolve(mine)) { env.err(ONE_COPY_USAGE); return 2; }
  const to = argv.indexOf("--log"), log = to < 0 ? undefined : argv[to + 1];
  const say = async (line: string) => {
    if (log === undefined || (await lstat(dirname(dirname(log))).catch(() => undefined)) === undefined) return;
    await mkdir(dirname(log), { recursive: true });
    await appendFile(log, `${new Date().toISOString()} ${mine}: moss-core engine one-copy: ${line}\r\n`);
  };
  let let_go: (() => void) | undefined;
  try {
    if (process.platform === "win32" && (let_go = await onlyOne(oneCopyPipe())) === undefined) return 0;
    const from = performance.now();
    const line = JSON.stringify({ ...(await oneCopy(mine, other, { skip: [exec] })), ms: Math.round(performance.now() - from) });
    env.out(line);
    await say(line);
    return 0;
  } catch (err) {
    const line = `engine one-copy: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`;
    env.err(line);
    await say(line).catch(() => undefined);
    return 1;
  } finally {
    let_go?.();
  }
}
