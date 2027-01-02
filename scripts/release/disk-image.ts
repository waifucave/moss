// Mounting a dmg read-only for a check or a scan, the way macOS 27 wants it: `diskutil image attach` and `diskutil eject`
// (`hdiutil attach` prints a deprecation warning there). `hdiutil` stays as the fallback, for a macOS that has no `diskutil image`
// (or whose `diskutil image` refuses this one): its own attach and detach, as before. A mount is never browsable (it does not
// appear in the Finder) and is never opened.
//
// Pure over a runner, so the commands are tested without a Mac: a runner takes a command and answers whether it worked and, if
// not, one line of why (`<tool> exit <n>: <its first line of complaint>`).

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Runner = (cmd: string[]) => { ok: boolean; why: string };

/** `diskutil image attach`: read-only, not browsable, at `mountpoint` (a folder that exists). */
export const diskutilAttachCommand = (dmg: string, mountpoint: string): string[] =>
  ["diskutil", "image", "attach", "--mountOptions", "nobrowse", "--readOnly", "--mountPoint", mountpoint, dmg];

/** The fallback: `hdiutil attach`, read-only, not browsable, never opened. */
export const hdiutilAttachCommand = (dmg: string, mountpoint: string): string[] =>
  ["hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mountpoint, dmg];

export interface Attached {
  ok: boolean;
  /** What went wrong, from the tool that answered last (empty when it worked). */
  why: string;
  /** The tool that mounted it (or, when none did, the one whose refusal `why` is). */
  tool: "diskutil" | "hdiutil";
}

function device(path: string): number | undefined {
  try { return statSync(path).dev; } catch { return undefined; }
}

/** Mounts `dmg` at `mountpoint`: `diskutil image attach` first; when that does not mount it (no such verb here, or a refusal), `hdiutil attach`
 *  asks the same, and its answer is the one returned: a disk image neither can open says hdiutil's words, as it always did. */
export function attachDmg(dmg: string, mountpoint: string, run: Runner, deviceAt = device): Attached {
  const before = deviceAt(mountpoint);
  const first = run(diskutilAttachCommand(dmg, mountpoint));
  // The attach can succeed before diskutil reports a later error.
  const after = first.ok ? before : deviceAt(mountpoint);
  if (first.ok || (before !== undefined && after !== undefined && before !== after)) return { ok: true, why: "", tool: "diskutil" };
  const second = run(hdiutilAttachCommand(dmg, mountpoint));
  return { ok: second.ok, why: second.why, tool: "hdiutil" };
}

/** The one answer that is of the moment, not of the image: the machine's disk-image service, or something with a file open on the volume, is busy. */
export const DISK_BUSY = /temporarily unavailable|resource busy|EAGAIN/i;

/** The waits between tries while that is the answer: 1, 2, 4 and 8 s, then 15 s four times, about 75 s in all. A fresh macOS runner's
 *  service attaches the simulator runtimes' images for its first minutes and refuses every other attach meanwhile ("hdiutil: attach failed -
 *  Resource temporarily unavailable"); 15 s of waits was not enough eleven minutes into a runner's life (run 49056933650). */
export const BUSY_WAITS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000, 15_000];

/** Asks again for as long as the answer is DISK_BUSY, after BUSY_WAITS, and says so in the log each time; any other refusal ends it at once, and the
 *  last one is the caller's as it is. For every disk image made, mounted or let go of by our scripts and their tests. `holds`: what to say, the first
 *  time and at the end, of who holds it. `waits`, `wait` and `log` are seams for the test. */
export function whileBusy<T extends { ok: boolean; why: string }>(
  what: string, ask: () => T,
  o: { waits?: readonly number[]; wait?: (ms: number) => void; log?: (line: string) => void; holds?: () => string } = {},
): T & { tries: number } {
  const waits = o.waits ?? BUSY_WAITS, log = o.log ?? ((line: string) => console.error(line)), wait = o.wait ?? ((ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  let tries = 1;
  let r = ask();
  for (const ms of waits) {
    if (r.ok || !DISK_BUSY.test(r.why)) break;
    log(`disk image: ${what}: "${r.why}" (try ${tries}); asked again in ${ms / 1000} s${tries === 1 && o.holds !== undefined ? `; now:\n${o.holds()}` : ""}`);
    wait(ms);
    tries++;
    r = ask();
  }
  if (tries > 1) log(`disk image: ${what}: ${r.ok ? "done" : `still "${r.why}"`} on try ${tries}${r.ok || o.holds === undefined ? "" : `; now:\n${o.holds()}`}`);
  return { ...r, tries };
}

/** `hdiutil create` of `from`'s files as the volume `volname`, at `out`. It mounts a scratch volume of its own to fill it, and "Resource busy" is that
 *  volume not letting go: what a refused try left at `out` goes before the next. */
export function createDmg(from: string, out: string, volname: string, run: Runner): { ok: boolean; why: string } {
  return whileBusy(`making ${basename(out)}`, () => {
    rmSync(out, { force: true });
    return run(["hdiutil", "create", "-srcfolder", from, "-format", "UDZO", "-volname", volname, out]);
  }, { holds: diskImageHolders });
}

/** `attachDmg`, asked again while the service is busy. */
export const mountDmg = (dmg: string, mountpoint: string, run: Runner): Attached & { tries: number } =>
  whileBusy(`attaching ${basename(dmg)}`, () => attachDmg(dmg, mountpoint, run), { holds: diskImageHolders });

const plain = (path: string): string => path.replace(/^\/private(?=\/(?:var|tmp|etc)\/)/, "");

/** The one path a file or folder has, however it was given (relative, through a link): what the table says and what a caller says are held against each other
 *  by it. What is gone goes by the folder it was in. */
function placeOf(path: string): string {
  const at = resolve(plain(path)), up = dirname(at);
  try { return plain(realpathSync(at)); } catch { return up === at ? at : plain(join(placeOf(up), basename(at))); }
}

/** Whether a path of the table's is `given`, by where both are. Only one that ends in the same name is looked up: the table has every image of the machine,
 *  and the others are none of ours. */
function isPlace(listed: string, given: string): boolean {
  const place = placeOf(given);
  return listed === place || ([basename(place), basename(given)].includes(basename(listed)) && placeOf(listed) === place);
}

/** The images attached now, from `hdiutil info`: each one's file, its own device (`/dev/disk4`), and where its volumes are mounted. */
export function attachedImages(info: string): { image: string; device: string; mounts: string[] }[] {
  return info.split(/^=+$/m).flatMap((part) => {
    const image = /^image-path\s*: (.+)$/m.exec(part)?.[1]?.trim(), lines = part.split("\n").filter((l) => l.startsWith("/dev/")).map((l) => l.trimEnd().split("\t"));
    const device = lines[0]?.[0];
    return image === undefined || device === undefined ? [] : [{ image: plain(image), device, mounts: lines.flatMap((l) => l[2] === undefined ? [] : [plain(l[2])]) }];
  });
}
const readTable = (): string => String(spawnSync("hdiutil", ["info"], { encoding: "utf8", timeout: 20_000 }).stdout ?? "");

/** Lets go of `image` (a dmg's path) where it is still attached with nothing of it mounted. An eject that unmounts the volume and then can't let go of
 *  the disk leaves it so, and so does an attach that mounts nothing: no mount point names it any more, only its device does. One with a volume
 *  mounted somewhere is somebody else's. */
export function detachLeftover(image: string, run: Runner, options: { force?: boolean } = {}, table: () => string = readTable): { ok: boolean; why: string } {
  const left = (): string[] => attachedImages(table()).flatMap((a) => isPlace(a.image, image) && a.mounts.length === 0 ? [a.device] : []);
  let why = "";
  for (const device of left()) {
    if (options.force !== true && run(["hdiutil", "detach", device]).ok) continue;
    const forced = run(["hdiutil", "detach", device, "-force"]);
    if (!forced.ok) why = forced.why;
  }
  // The table has the last word: a refusal for a device that went meanwhile is none.
  return why === "" || left().length === 0 ? { ok: true, why: "" } : { ok: false, why };
}

/** Lets go of a mount made by `attachDmg`: `diskutil eject`; when that does not, `hdiutil detach`, then `hdiutil detach -force`.
 *  `force` goes straight to the forced detach after the eject (a scan that must not leave a mount behind). A busy answer whose volume is gone from
 *  the mount point all the same did let go. */
export function detachDmg(mountpoint: string, run: Runner, options: { force?: boolean } = {}, deviceAt = device): { ok: boolean; why: string } {
  const ejected = run(["diskutil", "eject", mountpoint]);
  if (ejected.ok) return ejected;
  const detached = options.force === true ? { ok: false, why: "" } : run(["hdiutil", "detach", mountpoint]);
  if (detached.ok) return detached;
  const forced = run(["hdiutil", "detach", mountpoint, "-force"]);
  const at = deviceAt(mountpoint);
  return !forced.ok && at !== undefined && at === deviceAt(dirname(mountpoint)) ? { ok: true, why: "" } : forced;
}

/** `detachDmg` and `detachLeftover`, asked again while the volume or its disk is busy: done when the image itself is no longer attached, not only when its
 *  volume is gone from the mount point. The image is read from the table while the mount point still names it, unless the caller gives it. */
export function unmountDmg(mountpoint: string, run: Runner, options: { force?: boolean; image?: string } = {}, table: () => string = readTable, deviceAt = device): { ok: boolean; why: string; tries: number } {
  const image = options.image ?? attachedImages(table()).find((a) => a.mounts.some((m) => isPlace(m, mountpoint)))?.image;
  return whileBusy(`letting go of ${basename(mountpoint)}`, () => {
    const gone = detachDmg(mountpoint, run, options, deviceAt);
    return gone.ok && image !== undefined ? detachLeftover(image, run, options, table) : gone;
  }, { holds: diskImageHolders });
}

/** What holds the disk-image service, for the log when it is busy: `hdiutil info` (the images attached, by image path and mount point: this run's own temp
 *  folders and whatever else the machine has attached), the disk-image processes by NAME and AGE only (`ps` `comm` and `etime`: never their arguments or
 *  environment), and the programs with a file open on an image's volume, by name and how many (`lsof`, which without root sees this user's own; a scan of
 *  the system's is in none of them). Pure over the texts so the shape is tested without a Mac. */
export function diskImageState(info: string, ps: string, open = ""): string {
  const infoLines = info.split("\n").map((l) => l.trimEnd()).filter((l) => l !== "").slice(0, 60).map((l) => `  ${l.slice(0, 200)}`);
  const procs = ps.split("\n").flatMap((l) => {
    const m = l.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/);
    const name = m?.[3]?.trim().split("/").pop() ?? "";
    return m !== null && /^(diskimages-help(?:er)?|hdiutil|diskarbitrationd|dmgbuild|mds_stores|mdworker\w*|XProtect\w*|fseventsd)/.test(name) ? [`  ${name} (pid ${m[1]}, running ${m[2]})`] : [];
  });
  const by = new Map<string, number>();
  for (const l of open.split("\n")) if (l.startsWith("c")) by.set(l.slice(1), (by.get(l.slice(1)) ?? 0) + 1);
  const programs = [...by].map(([name, n]) => `  ${name}${n > 1 ? ` (${n})` : ""}`);
  return ["hdiutil info:", ...(infoLines.length > 0 ? infoLines : ["  (nothing)"]), "disk-image processes:", ...(procs.length > 0 ? procs : ["  (none)"]), "files open on their volumes:", ...(programs.length > 0 ? programs : ["  (none seen)"])].join("\n");
}

function diskImageHolders(): string {
  const run = (cmd: string, args: string[]): string => String(spawnSync(cmd, args, { encoding: "utf8", timeout: 20_000 }).stdout ?? "");
  const info = run("hdiutil", ["info"]);
  const volumes = info.split("\n").flatMap((l) => /^\/dev\/\S+\s+\S*\s*(\/.+)$/.exec(l.trimEnd())?.[1] ?? []).filter((v) => !v.startsWith("/Library/Developer/") && !v.startsWith("/System/"));
  return diskImageState(info, run("ps", ["-axo", "pid=,etime=,comm="]), volumes.length === 0 ? "" : run("lsof", ["-nP", "-Fc", "+f", "--", ...volumes]));
}

/** The real runner: the command's own exit status and its first line of complaint. */
export const spawnRunner: Runner = (cmd) => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8" });
  if (r.status === 0) return { ok: true, why: "" };
  return { ok: false, why: `${cmd[0]} exit ${r.status ?? "none"}: ${((r.stderr || r.stdout || "").split("\n")[0] ?? "").trim()}` };
};

/** The waits before a whole packaging step is made again: each try is minutes long, and its own tool (dmgbuild, for electron-builder) has asked for some 20 s. */
export const PACK_WAITS: readonly number[] = [15_000, 30_000];

/** `cmd` with its output shown as it comes, made again while what ended it was a busy disk image: it says so on a line of `hdiutil`'s own ("hdiutil: couldn't
 *  eject "disk33" - Resource busy"). It answers the exit code of the last try. */
export function runWhileBusy(cmd: readonly string[], o: { waits?: readonly number[]; wait?: (ms: number) => void; log?: (line: string) => void } = {}): number {
  const dir = mkdtempSync(join(tmpdir(), "moss-run-while-busy-")), said = join(dir, "out");
  try {
    let status = 1;
    whileBusy(basename(cmd[0]!), () => {
      const r = spawnSync("/bin/bash", ["-c", 'set -o pipefail; out=$1; shift; "$@" 2>&1 | tee "$out"', "run", said, ...cmd], { stdio: "inherit" });
      status = r.status ?? 1;
      const why = status === 0 ? "" : readFileSync(said, "utf8").split("\n").findLast((l) => l.includes("hdiutil: ") && DISK_BUSY.test(l))?.trim().slice(0, 300) ?? `exit ${status}`;
      return { ok: status === 0, why };
    }, { waits: PACK_WAITS, holds: diskImageHolders, ...o });
    return status;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
/** The same as a command, for a caller that starts a program (`release/build.ts`). */
export const whileBusyCommand = (cmd: readonly string[]): string[] => [process.execPath, fileURLToPath(import.meta.url), "run", ...cmd];

// For the shell scripts: `bun scripts/release/disk-image.ts attach <dmg> <mountpoint>`, `... detach <mountpoint>`, and `... ask <hdiutil's own words>` for a
// command of their own (native/mount/macos/ci/e2e.sh). Each is asked again while busy. Exit 0 when it worked; the reason on stderr when not.
// `... run <command>`: `runWhileBusy`, with the command's own exit code.
if (import.meta.main) {
  const [verb, a, b] = process.argv.slice(2);
  if (verb === "run" && a !== undefined) process.exit(runWhileBusy(process.argv.slice(3)));
  const r = verb === "attach" && a !== undefined && b !== undefined ? mountDmg(a, b, spawnRunner) : verb === "detach" && a !== undefined ? unmountDmg(a, spawnRunner)
    : verb === "ask" && a !== undefined ? whileBusy(`hdiutil ${a}`, () => spawnRunner(["hdiutil", ...process.argv.slice(3)]), { holds: diskImageHolders })
    : { ok: false, why: "usage: disk-image.ts attach <dmg> <mountpoint> | detach <mountpoint> | ask <hdiutil arguments> | run <command>" };
  if (!r.ok) console.error(r.why);
  process.exit(r.ok ? 0 : 1);
}
