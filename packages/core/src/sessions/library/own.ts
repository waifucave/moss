// The files the person makes in the library itself, with no session: a plain folder of theirs, `MOSS/Library` in their home.
import { lstat, mkdir, open, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ContractError } from "../../contracts/common";
import { blankFile, type BlankKind } from "./blank";

/** The one place that says where they lie. A MOSS home that isn't the person's own `~/.moss` (the dev copy's, a test's) has a folder of
 *  its own beside it. `said`: as the page names it. */
export function ownFolder(o: { mossHome: string; userHome: string }): { dir: string; said: string } {
  const home = resolve(o.mossHome);
  if (home === join(resolve(o.userHome), ".moss")) return { dir: join(resolve(o.userHome), "MOSS", "Library"), said: "MOSS/Library" };
  const name = `${basename(home)}-library`;
  return { dir: join(dirname(home), name), said: name };
}

const OWN_MAX = 1_000;
/** The folder's own plain files, newest first; none while there is no folder. */
export async function ownFiles(dir: string): Promise<{ name: string; at: number; size: number }[]> {
  const out: { name: string; at: number; size: number }[] = [];
  for (const name of await readdir(dir).catch(() => [])) {
    if (name.startsWith(".") || name.length > 255) continue;
    const st = await lstat(join(dir, name)).catch(() => undefined);
    if (st?.isFile()) out.push({ name, at: st.mtimeMs, size: st.size });
  }
  return out.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name)).slice(0, OWN_MAX);
}

/** One of them on the disk, or undefined: a plain name in the folder, never a path or a link. */
export async function ownFile(dir: string, name: string): Promise<string | undefined> {
  if (name === "" || name.startsWith(".") || /[\\/\u0000]/.test(name)) return undefined;
  const at = join(dir, name);
  return (await lstat(at).catch(() => undefined))?.isFile() ? at : undefined;
}

/** A name for a new one: the person's words as a file name, and a number after it while something is called that already. */
export async function freeName(dir: string, asked: string, extension: string): Promise<string> {
  // eslint-disable-next-line no-control-regex
  let stem = asked.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  if (stem.toLowerCase().endsWith(`.${extension}`)) stem = stem.slice(0, -extension.length - 1).trimEnd();
  stem = [...stem].slice(0, 100).join("").trim();
  if (stem === "" || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)) stem = `Untitled ${stem}`.trim();
  const there = new Set((await readdir(dir).catch(() => [])).map((n) => n.normalize("NFC").toLowerCase()));
  for (let n = 1; ; n++) {
    const name = `${n === 1 ? stem : `${stem} ${n}`}.${extension}`;
    if (!there.has(name.normalize("NFC").toLowerCase())) return name;
  }
}

/** The folder, made when it isn't there. */
export async function makeOwnFolder(folder: { dir: string; said: string }): Promise<void> {
  try {
    await mkdir(folder.dir, { recursive: true });
    if ((await stat(folder.dir)).isDirectory()) return;
  } catch { /* said below */ }
  throw new ContractError("refused", `The folder ${folder.said} couldn't be made in your home. Is there a file of that name?`);
}

/** Create only the fixed template chosen on the phone. Walk from the environment's own home to
 *  Library one directory at a time, rejecting links. The final exclusive open never replaces a file. */
export async function makeBlank(folder: { dir: string; said: string }, asked: string, extension: BlankKind): Promise<string> {
  const unavailable = () => new ContractError("refused", "The library folder is unavailable on this environment.");
  const components = folder.said.split("/");
  let base = resolve(folder.dir);
  for (const _ of components) base = dirname(base);
  if (join(base, ...components) !== resolve(folder.dir)) throw unavailable();
  let here = await realpath(base);
  for (const part of components) {
    here = join(here, part);
    try { await mkdir(here, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw unavailable(); }
    if (!(await lstat(here)).isDirectory() || await realpath(here) !== here) throw unavailable();
  }
  const dir = await lstat(here);
  const name = await freeName(here, asked, extension);
  const path = join(here, name);
  const data = blankFile(extension);
  const file = await open(path, "wx", 0o600).catch(() => { throw new ContractError("conflict", "Choose another name for the new file."); });
  try {
    const now = await lstat(here), atPath = await lstat(path), atHandle = await file.stat();
    if (!now.isDirectory() || now.dev !== dir.dev || now.ino !== dir.ino || await realpath(here) !== here ||
        !atPath.isFile() || atPath.dev !== atHandle.dev || atPath.ino !== atHandle.ino || atHandle.nlink !== 1) throw unavailable();
    await file.writeFile(data);
    return name;
  } finally { await file.close(); }
}
