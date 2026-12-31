// MOSS and MOSS Code carry the same engine, plugins and Electron. Where both are installed, each large file of one app's folder
// that is the other's byte for byte becomes a second name of it. Windows' installer asks for this at its end
// (`engine one-copy`); Linux's packages do the same in their after-install script (packaging/linux/after-install.sh).
// Nothing is written into a file: the second name is made beside it and renamed over it, so what the other app has stays as
// it was. What can't be linked (another disk, a file in use) stays a copy. MOSS's background host (resources/host) is MOSS
// Code's own app, so its files are looked for at the top of MOSS Code's too.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, lstat, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Smaller files stay copies: they hold next to nothing of the whole. */
export const ONE_COPY_FROM_BYTES = 16 * 1024;
const HOST = "resources/host/";

export interface OneCopy {
  /** Files of `mine` that became second names, and their bytes. */
  linked: number;
  bytes: number;
  /** Files that are the same but could not be linked, and so stayed copies. */
  kept: number;
}

/** `skip`: files of `mine` left alone (the running program, which can't be renamed over). */
export async function oneCopy(mine: string, other: string, o: { skip?: readonly string[] } = {}): Promise<OneCopy> {
  const out: OneCopy = { linked: 0, bytes: 0, kept: 0 };
  const skip = new Set((o.skip ?? []).map((p) => resolve(p)));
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
    const beside = `${a}.moss-one`;
    try {
      if ((await hash(a)) !== (await hash(b))) continue;
      await link(b, beside);
      await rename(beside, a);
      out.linked++;
      out.bytes += Number(mineNow.size);
    } catch (err) {
      await rm(beside, { force: true }).catch(() => undefined);
      // Another disk: no file of this folder can be linked.
      if ((err as NodeJS.ErrnoException).code === "EXDEV") break;
      out.kept++;
    }
  }
  return out;
}

/** A plain file's identity and size, or undefined for anything else (a link too). */
async function look(path: string): Promise<{ size: bigint; dev: bigint; ino: bigint } | undefined> {
  const st = await lstat(path, { bigint: true }).catch(() => undefined);
  return st?.isFile() ? st : undefined;
}

function hash(path: string): Promise<string> {
  return new Promise((done, bad) => {
    const h = createHash("sha256");
    createReadStream(path, { highWaterMark: 1 << 20 }).on("data", (c) => h.update(c)).on("error", bad).on("end", () => done(h.digest("hex")));
  });
}

export const ONE_COPY_USAGE = "usage: moss-core engine one-copy --other <the other app's own engine file>";

/** The app folder a packaged engine runs from (`<app>/resources/daemon/moss-core`), or undefined. */
export function appFolderOf(execPath: string): string | undefined {
  const daemon = dirname(execPath), resources = dirname(daemon);
  return basename(daemon) === "daemon" && basename(resources) === "resources" ? dirname(resources) : undefined;
}

/** `engine one-copy --other <dir>`: the files of THIS engine's app become second names of the other app's equal ones. Prints one
 *  JSON line. Never an error an installer must act on: what can't be linked stays a copy. */
export async function runOneCopy(argv: readonly string[], env: { execPath?: string; out(line: string): void; err(line: string): void }): Promise<number> {
  const at = argv.indexOf("--other"), engine = at < 0 ? undefined : argv[at + 1];
  const exec = env.execPath ?? process.execPath, mine = appFolderOf(exec), other = engine === undefined || !isAbsolute(engine) ? undefined : appFolderOf(engine);
  if (mine === undefined || other === undefined || resolve(other) === resolve(mine)) { env.err(ONE_COPY_USAGE); return 2; }
  try {
    const from = performance.now();
    const done = await oneCopy(mine, other, { skip: [exec] });
    env.out(JSON.stringify({ ...done, ms: Math.round(performance.now() - from) }));
    return 0;
  } catch (err) {
    env.err(`engine one-copy: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
    return 1;
  }
}
