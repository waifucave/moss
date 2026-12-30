// The engine copy an update set aside (`engine-copy.ts`'s `.old`, about 2.2 GB with its tree) goes once the NEW engine's first
// full start is through (plugins staged, a conversation can be opened), and not only at the next update. The daemon asks for
// this after its start; nothing waits on it.
//
// Only a copy an app placed: a server's daemon updates itself and goes back to its own `.old` (cli/self-update.ts), so nothing
// of a server's is touched. Only when the marker names the release and build that is running, and it is moved out of the way
// under the install lock: an install renames live files to `.old` and its undo puts them back.
//
// Never while a program runs from it. Linux: `/proc/<pid>/exe` and `cwd`, which follow a rename. macOS: `lsof`. Windows
// refuses to rename a folder that holds a running program. What goes is renamed to `.gone` first and removed outside the lock;
// what can't go now is tried again at the next start.
import { lstat, readdir, readlink, realpath, rename, rm } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { engineSidecars } from "../bundled-identities";
import { ENGINE_INSTALL_LOCK } from "@waifucave/moss-protocol";
import { tryFileLock } from "../lock";
import { programAnswerLater } from "../platform/program-answer";
import { engineBinaryPath, engineTreePath, isSameCopy, readEngineMarker } from "./engine-copy";
import { readInstallMarker, updatesItself } from "./install-marker";
import { STAGING_NOTES } from "./staging";

/** A server install's record (platform/login/app-presence.ts `SERVER_RECORD`, which the engine's main program doesn't import). */
const SERVER_RECORD = "server-install.json";

/** The names a set-aside copy stands under: the install's own, and the one it has while it is being removed. */
export const SET_ASIDE = [".old", ".gone"] as const;

export interface SetAsideAsk {
  home: string;
  /** The running engine's release and build, and the file it runs. */
  release: string;
  build?: string;
  execPath: string;
  platform?: NodeJS.Platform;
  /** What the running programs run from and stand in (macOS, Linux). Undefined: it can't be told, so nothing goes. */
  running?: () => Promise<readonly string[] | undefined>;
  log(line: string): void;
}

export type SetAsideOutcome =
  | { kind: "nothing" }
  | { kind: "removed"; count: number }
  | { kind: "kept"; why: string };

export async function removeSetAsideEngine(o: SetAsideAsk): Promise<SetAsideOutcome> {
  const platform = o.platform ?? process.platform;
  const bin = engineBinaryPath(o.home, platform);
  if ((await real(o.execPath)) !== (await real(bin))) return { kind: "nothing" };
  if (updatesItself(readInstallMarker(o.home, o.execPath)) || (await isThere(join(o.home, SERVER_RECORD)))) return { kind: "nothing" };
  const set = [bin, ...engineSidecars(platform).map((s) => join(dirname(bin), s.file)), engineTreePath(o.home)];
  const there: string[] = [];
  for (const path of set.flatMap((p) => SET_ASIDE.map((end) => p + end))) if (await isThere(path)) there.push(path);
  if (there.length === 0) return { kind: "nothing" };
  const kept = (why: string): SetAsideOutcome => {
    o.log(`update: the old engine copy stays (${why}); tried again at the next start`);
    return { kind: "kept", why };
  };
  const going: string[] = [];
  let held: string | undefined;
  const lock = tryFileLock(join(o.home, ENGINE_INSTALL_LOCK));
  if (lock === undefined) return kept("the engine is being installed");
  try {
    const marker = readEngineMarker(o.home);
    if (marker === undefined || !isSameCopy(marker, { release: o.release, ...(o.build !== undefined ? { build: o.build } : {}), from: marker.from })) return kept("the home's engine isn't the one running");
    if (await isThere(join(o.home, STAGING_NOTES))) return kept("an install was cut short");
    if (platform !== "win32") {
      const paths = await (o.running ?? (() => runningPaths(platform)))();
      if (paths === undefined) return kept("the running programs can't be listed");
      const targets = await Promise.all(there.map(real));
      if (paths.some((p) => targets.some((t) => p === t || p.startsWith(t + sep)))) return kept("a program still runs from it");
    }
    for (const path of there) {
      if (path.endsWith(".gone")) { going.push(path); continue; }
      const gone = `${path.slice(0, -".old".length)}.gone`;
      try {
        await rm(gone, { recursive: true, force: true });
        await rename(path, gone);
        going.push(gone);
      } catch (err) {
        held ??= code(err);
      }
    }
  } finally {
    lock.release();
  }
  let count = 0;
  for (const path of new Set(going)) {
    try {
      await rm(path, { recursive: true, force: true });
      count++;
    } catch (err) {
      held ??= code(err);
    }
  }
  if (held !== undefined) return kept(`in use or not removable: ${held}`);
  o.log("update: the old engine copy was removed");
  return { kind: "removed", count };
}

const isThere = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);
const code = (err: unknown): string => (err as NodeJS.ErrnoException)?.code ?? "unknown";
const real = (path: string): Promise<string> => realpath(path).catch(() => path);

/** What this person's running programs run from and stand in. Linux reads `/proc`; macOS asks `lsof`. */
export async function runningPaths(platform: NodeJS.Platform = process.platform): Promise<string[] | undefined> {
  if (platform === "linux") {
    const paths: string[] = [];
    for (const pid of await readdir("/proc").catch(() => [] as string[])) {
      if (!/^\d+$/.test(pid)) continue;
      // Another account's can't be read, and can't run from this person's home either.
      for (const of of ["exe", "cwd"]) await readlink(`/proc/${pid}/${of}`).then((p) => paths.push(p.replace(/ \(deleted\)$/, "")), () => undefined);
    }
    return paths.length > 0 ? paths : undefined;
  }
  if (platform !== "darwin") return undefined;
  const answer = await programAnswerLater("/usr/sbin/lsof", ["-a", "-u", String(process.getuid?.() ?? 0), "-d", "txt,cwd", "-Fn"], { limitMs: 30_000 });
  if (answer.code === null) return undefined;
  const paths = answer.stdout.split("\n").flatMap((l) => (l.startsWith("n/") ? [l.slice(1)] : []));
  return paths.length > 0 ? paths : undefined;
}
