// Mounting a dmg read-only for a check or a scan, the way macOS 27 wants it: `diskutil image attach` and `diskutil eject`
// (`hdiutil attach` prints a deprecation warning there). `hdiutil` stays as the fallback, for a macOS that has no `diskutil image`
// (or whose `diskutil image` refuses this one): its own attach and detach, as before. A mount is never browsable (it does not
// appear in the Finder) and is never opened.
//
// Pure over a runner, so the commands are tested without a Mac: a runner takes a command and answers whether it worked and, if
// not, one line of why (`<tool> exit <n>: <its first line of complaint>`).

import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";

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

/** Mounts `dmg` at `mountpoint`: `diskutil image attach` first; when that does not mount it (no such verb here, or a refusal), `hdiutil attach`
 *  asks the same, and its answer is the one returned: a disk image neither can open says hdiutil's words, as it always did. */
function device(path: string): number | undefined {
  try { return statSync(path).dev; } catch { return undefined; }
}

export function attachDmg(dmg: string, mountpoint: string, run: Runner, deviceAt = device): Attached {
  const before = deviceAt(mountpoint);
  const first = run(diskutilAttachCommand(dmg, mountpoint));
  // The attach can succeed before diskutil reports a later error.
  const after = first.ok ? before : deviceAt(mountpoint);
  if (first.ok || (before !== undefined && after !== undefined && before !== after)) return { ok: true, why: "", tool: "diskutil" };
  const second = run(hdiutilAttachCommand(dmg, mountpoint));
  return { ok: second.ok, why: second.why, tool: "hdiutil" };
}

/** The refusals of the machine's disk-image service for a moment (not of the image): asked again after a wait. */
export const ATTACH_BUSY = /temporarily unavailable|resource busy|EAGAIN/i;

/** The waits between tries while the service is busy: 1, 2, 4 and 8 s, then 15 s four times, about 75 s in all. A fresh macOS runner's
 *  service attaches the simulator runtimes' images for its first minutes and refuses every other attach meanwhile ("hdiutil: attach failed -
 *  Resource temporarily unavailable"); 15 s of waits was not enough eleven minutes into a runner's life (run 49056933650). */
export const ATTACH_WAITS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000, 15_000];

/** An attach asked again while the service says it is busy (ATTACH_WAITS by default), and how many tries it took; any other refusal ends it at
 *  once. `attach` and `wait` are seams for the test (a stand-in attach that fails twice and then works). */
export function attachWithRetry<T extends { ok: boolean; why: string }>(attach: () => T, waits: readonly number[] = ATTACH_WAITS, wait: (ms: number) => void = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)): T & { tries: number } {
  let tries = 1;
  let r = attach();
  for (const ms of waits) {
    if (r.ok || !ATTACH_BUSY.test(r.why)) break;
    wait(ms);
    tries++;
    r = attach();
  }
  return { ...r, tries };
}

/** Lets go of a mount made by `attachDmg`: `diskutil eject`; when that does not, `hdiutil detach`, then `hdiutil detach -force`.
 *  `force` goes straight to the forced detach after the eject (a scan that must not leave a mount behind). */
export function detachDmg(mountpoint: string, run: Runner, options: { force?: boolean } = {}): { ok: boolean; why: string } {
  const ejected = run(["diskutil", "eject", mountpoint]);
  if (ejected.ok) return ejected;
  const detached = options.force === true ? { ok: false, why: "" } : run(["hdiutil", "detach", mountpoint]);
  if (detached.ok) return detached;
  return run(["hdiutil", "detach", mountpoint, "-force"]);
}

/** The real runner: the command's own exit status and its first line of complaint. */
export const spawnRunner: Runner = (cmd) => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8" });
  if (r.status === 0) return { ok: true, why: "" };
  return { ok: false, why: `${cmd[0]} exit ${r.status ?? "none"}: ${((r.stderr || r.stdout || "").split("\n")[0] ?? "").trim()}` };
};

// For the shell scripts (scripts/try/verify.sh): `bun scripts/release/disk-image.ts attach <dmg> <mountpoint>` and `... detach <mountpoint>`.
// Exit 0 when it worked; the reason on stderr when not.
if (import.meta.main) {
  const [verb, a, b] = process.argv.slice(2);
  const r = verb === "attach" && a !== undefined && b !== undefined ? attachDmg(a, b, spawnRunner) : verb === "detach" && a !== undefined ? detachDmg(a, spawnRunner) : { ok: false, why: "usage: disk-image.ts attach <dmg> <mountpoint> | detach <mountpoint>" };
  if (!r.ok) console.error(r.why);
  process.exit(r.ok ? 0 : 1);
}
