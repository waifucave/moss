// THE RUN HOME'S LINKS — the one place a run folder's entries are linked in, and the one way it is removed.
//
// A run folder points its child at things that live elsewhere: the persistent set and `projects/` (folders in
// `sdk/`), the skills (folders), and the commands, output styles, rules, `CLAUDE.md` and `.claude.json` (files).
//
// NOT WINDOWS: a plain `symlink(target, at)`, as it always was (a relative target stays relative).
//
// WINDOWS: a plain symbolic link needs a privilege a standard user without Developer Mode does not have (EPERM), and a
// session that cannot build its run home cannot start. So by what the target IS:
//   * a FOLDER — a directory junction (`symlink(absolute, at, "junction")`), which needs no privilege. A persistent
//     folder is never copied (a write into the copy would not reach `sdk/`): where a junction cannot be made the build
//     is refused (`run_home_link_unavailable`). A skill folder is only read, so it falls back to a copy.
//   * a FILE — a symbolic link where the user may make one; else (EPERM/EACCES) a hard link (no privilege, same volume);
//     else a copy. A relative target (`./WINTER.md`) is read as its sibling: it resolves against the link's own folder.
//
// REMOVING a run folder never goes through a link. Bun's recursive `rm` cannot remove a junction (and may or may not
// descend into one), and a junction here points into `sdk/` or a user's skills, so on Windows the folder is removed by
// a walk that `lstat`s every entry, removes a link or junction as itself (`unlink`, else `rmdir`: never the target's
// contents) and descends only into what it saw as a plain directory (its real path checked to be where it was found).
// Elsewhere `rm -rf` removes links and never their targets (spec F3, measured).
import { chmod, copyFile, cp, link, lstat, readdir, realpath, rm, rmdir, stat, symlink, unlink } from "node:fs/promises";
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import { RunHomeError } from "./errors";

/** The file-system calls the run home's links go through, and the platform they are judged for (a test injects both). */
export interface LinkOps {
  platform?: NodeJS.Platform;
  symlink?: typeof symlink;
  link?: typeof link;
  copyFile?: typeof copyFile;
  cp?: typeof cp;
}

const codeOf = (error: unknown): string | undefined => (error as { code?: string } | null)?.code;

/** A symlink the user may not make (EPERM, EACCES — and EINVAL, which some Bun builds answer for a missing privilege). */
const refusedForPrivilege = (error: unknown): boolean => ["EPERM", "EACCES", "EINVAL"].includes(codeOf(error) ?? "");

/** The path a link's target names, absolute: a relative one is the link's own folder's sibling. */
const absoluteTargetOf = (target: string, at: string): string => (isAbsolute(target) ? target : resolve(dirname(at), target));

/** Where a Windows hard link, junction or copy should point: the target, through any link it is itself. */
async function followedTarget(abs: string): Promise<string> {
  try {
    if ((await lstat(abs)).isSymbolicLink()) return await realpath(abs);
  } catch { /* missing: the caller's own call says so */ }
  return abs;
}

export interface PlaceLinkOptions {
  /** A folder a child WRITES through (the persistent set, `projects/`): never copied. */
  persistent?: boolean;
}

/**
 * Makes `at` lead to `target`. `at` is a path that does not exist yet.
 *
 * Not Windows: `symlink(target, at)`, unchanged. Windows: see the head of this file.
 */
export async function placeLink(target: string, at: string, options: PlaceLinkOptions = {}, ops: LinkOps = {}): Promise<void> {
  const platform = ops.platform ?? process.platform;
  const doSymlink = ops.symlink ?? symlink;
  if (platform !== "win32") {
    await doSymlink(target, at);
    return;
  }
  const abs = absoluteTargetOf(target, at);
  let info: Awaited<ReturnType<typeof stat>> | undefined;
  try {
    info = await stat(abs);
  } catch {
    info = undefined; // dangling or unreadable: the attempts below say what is wrong
  }
  if (info?.isDirectory() === true) {
    const real = await followedTarget(abs);
    try {
      await doSymlink(real, at, "junction");
      return;
    } catch (error) {
      if (options.persistent === true) {
        throw new RunHomeError("run_home_link_unavailable", `${at} could not be linked to ${real} (${codeOf(error) ?? "error"}): a folder the child writes through is never copied, so the run folder is not built`, { cause: error });
      }
    }
    await (ops.cp ?? cp)(real, at, { recursive: true, dereference: true });
    return;
  }
  // A FILE (or a target that could not be read): a symlink where the user may, else a hard link, else a copy.
  try {
    await doSymlink(target, at, "file");
    return;
  } catch (error) {
    if (!refusedForPrivilege(error)) throw error;
  }
  const real = await followedTarget(abs);
  try {
    await (ops.link ?? link)(real, at);
    return;
  } catch { /* another volume, or a file system with no hard links: a copy */ }
  await (ops.copyFile ?? copyFile)(real, at);
}

/**
 * Removes a run folder (or anything under one) without ever going through a link.
 *
 * Not Windows: `rm -rf` (links are removed, their targets never touched). Windows: the walk described at the head of
 * this file. Idempotent: a folder that is already gone is not an error.
 */
export async function removeRunTree(path: string, ops: Pick<LinkOps, "platform"> = {}): Promise<void> {
  if ((ops.platform ?? process.platform) !== "win32") {
    await rm(path, { recursive: true, force: true });
    return;
  }
  let realParent: string;
  try {
    realParent = await realpath(dirname(path));
  } catch (error) {
    if (codeOf(error) === "ENOENT") return;
    throw error;
  }
  await removeWalking(path, realParent);
}

const sameSpelling = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

async function removeLinkItself(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return;
    await rmdir(path); // a junction: `rmdir` removes the junction, never what it leads to
  }
}

async function removeWalking(path: string, realParent: string): Promise<void> {
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink()) return removeLinkItself(path);
  if (!info.isDirectory()) {
    try {
      await unlink(path);
    } catch (error) {
      if (codeOf(error) === "ENOENT") return;
      if (codeOf(error) !== "EPERM" && codeOf(error) !== "EACCES") throw error;
      await chmod(path, 0o666); // a copy of a read-only file is read-only
      await unlink(path);
    }
    return;
  }
  // A directory `lstat` calls plain is walked only if it really is where it was found — a junction an `lstat` reported
  // as a directory leads elsewhere, and is removed as a link.
  const real = await realpath(path);
  if (!sameSpelling(real, join(realParent, basename(path)))) return removeLinkItself(path);
  for (const name of await readdir(path)) await removeWalking(join(path, name), real);
  await rmdir(path);
}

/**
 * Whether `path` is a link THIS MODULE'S build placed (or any link): a symlink, or on Windows a junction. `lstat` calls a
 * junction a link under Bun (the tree root's own link code relies on it); as a second look, on Windows a directory
 * `lstat` calls plain is still a link when its real path is not where it was found. A missing path is not one.
 */
export function isLinkEntrySync(path: string, ops: Pick<LinkOps, "platform"> = {}): boolean {
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) return true;
    if ((ops.platform ?? process.platform) !== "win32" || !info.isDirectory()) return false;
    return !sameSpelling(realpathSync(path), join(realpathSync(dirname(path)), basename(path)));
  } catch {
    return false;
  }
}
