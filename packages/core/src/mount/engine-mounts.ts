// THE ENGINE'S MOUNTS, WIRED (lane XC's engine slice 2): the one `MountManager` of this engine, fed by the computer
// registry: a computer paired, unpaired, renamed, coming on or going off reaches `computersChanged` (a mount of one gone
// or off ends; an unavailable one is tried again at the next command); this computer no longer being main ends every
// mount (its bots stop here; the new main mounts at its bots' first command).
// What this computer can have (`supportHere`): read before every command, so a helper installed later counts.
//   * Linux: Form A needs the runtime's per-command callback (clover-sdk PR 107) and `moss-mount` with a bubblewrap
//     path the runtime and the launcher both accept; until that runtime is pinned, none.
//   * macOS: the session-scoped NFS helper (lane FS), none until it is built and shipped.
//   * Windows: WinFsp in the pool account's session (lane FS's later slice), none for now.
import type { ComputerView, Os } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../contracts/common";
import type { LiveMounts } from "../fence/live-mounts";
import { sandboxSettingsOf } from "../fence/sandbox-settings";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { uptime as osUptime } from "node:os";
import { posix } from "node:path";
import { macFenceProfile } from "../fence/macos-profile";
import { callerPlaces } from "../fence/per-caller";
import { mountHomeDenies, mountHomePatterns, mountHomeUndrawable } from "../fence/mount-homes";
import { macosMountIsAt } from "./macos-mounts";
import { MountManager, type MountHandle, type MountStarter, type MountSupport } from "./manager";

/** THE HARD GUARD's profile half (the security review's condition 2), drawn, not assumed: the settings every caller's
 *  sandbox starts from deny writes to each scratch's `home/` (and on macOS reads too). Windows: false until lane FS's
 *  WinFsp slice states its boundary (the volume's DACL) for this guard to check instead. */
export function mountProfileDeniesInPlace(mossHome: string, os: Os): true | string {
  const no = "not every sandbox denies writes to the live folders' place yet";
  if (os === "windows") return "the live folder's boundary on Windows isn't in place yet";
  // A home whose patterns can't be spelt exactly: fail closed, with the reason.
  const undrawable = mountHomeUndrawable(mossHome);
  if (undrawable !== undefined) return undrawable;
  // A `[`: MOSS's own profile spells it exactly (a real-Seatbelt row), the agent runtime's renderers are read to, not yet
  // run: refused until a real row runs each (its macOS Seatbelt, its bubblewrap arguments; agent runtime 0.0.98).
  if (mossHome.includes("[")) return "MOSS's home folder has a [ in its path, which the agent runtime's sandbox isn't yet proven to spell exactly";
  const patterns = mountHomePatterns(mossHome, os);
  if (patterns.length === 0) return no;
  let s: ReturnType<typeof sandboxSettingsOf>;
  try { s = sandboxSettingsOf({ allowWrite: [], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" }, mossHome); } catch { return no; }
  const w = s.filesystem?.denyWrite ?? [], r = s.filesystem?.denyRead ?? [];
  if (!(patterns.every((p) => w.includes(p)) && (os !== "macos" || patterns.every((p) => r.includes(p))))) return no;
  // What MOSS's own Seatbelt profile ENFORCES, not only what the settings say: its rendering of the policy's patterns
  // must be exactly the scratch folders' `home/` (the home's path escaped character by character here, independently
  // of the renderer), for writes and reads.
  if (os === "macos") {
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\/"]/g, (ch) => (ch === "/" ? "/" : `\\${ch}`));
    const scratch = esc(posix.join(mossHome, "scratch"));
    const want = [`(regex #"^${scratch}/[^/]*/home(/|$)")`, `(regex #"^${scratch}/_/[^/]*/home(/|$)")`];
    // Drawn for a bot's own conversation, the caller whose own scratch is opened after the denies: the denies must come
    // again AFTER that opening (last match wins in Seatbelt).
    const ctx = { sessionId: "s_guard", memoryOf: "guard" };
    let profile: string;
    try {
      const own = callerPlaces(mossHome, os, ctx);
      profile = macFenceProfile({ policy: { allowWrite: [], denyWrite: [...patterns], denyRead: [...patterns], closedDoors: [], blockedAddresses: [], network: "none" }, mossHome, home: posix.dirname(mossHome), caller: own });
    } catch { return no; }
    const lines = profile.split("\n");
    const lastOpen = lines.findLastIndex((l) => l.startsWith("(allow file-read* file-write*"));
    for (const kind of ["(deny file-write*", "(deny file-read*"]) {
      for (const x of want) {
        const at = lines.findLastIndex((l) => l.startsWith(kind) && l.includes(x));
        if (at < 0 || at < lastOpen) return "MOSS's own sandbox profile can't spell the live folders' place exactly for this home folder";
      }
    }
  }
  return true;
}

/** Where the engine records when this MOSS home's scratch folders' `home/` were first denied to every command (the
 *  engine's own folder: no command or tool of a bot writes there). */
export function deniesSinceFile(mossHome: string): string {
  return posix.join(mossHome, "run", "mount-homes-since");
}

export interface OutlivedDeps {
  now: () => number;
  /** How long this computer has been up (ms): its boot is `now - uptime`. */
  uptimeMs: () => number;
  read: (path: string) => string | undefined;
  write: (path: string, text: string) => void;
}

const realOutlived: OutlivedDeps = {
  now: () => Date.now(),
  uptimeMs: () => osUptime() * 1000,
  read: (p) => { try { return readFileSync(p, "utf8"); } catch { return undefined; } },
  write: (p, t) => { mkdirSync(posix.dirname(p), { recursive: true, mode: 0o700 }); writeFileSync(p, t, { mode: 0o600, flag: "wx" }); },
};

/** THE UPGRADE WINDOW (the security review): a command an older engine started, before every profile denied the
 *  scratch folders' `home/`, keeps its profile; what outlives the engine that started it:
 *    - macOS: anything a command left running (`nohup`, a `&` it disowned, a launched app): a Seatbelt profile is the
 *      process's for life, and nothing ends it with the engine. So a session-scoped live folder (macOS's form) waits
 *      for one restart of this computer after the first engine start that drew the denies: every process then began
 *      under them.
 *    - Linux: nothing a command started there: bubblewrap runs it with `--die-with-parent` and `--unshare-pid` (MOSS's
 *      own fence, `linux-bwrap.ts`, and the agent runtime 0.0.97's, as read), so it ends with the engine; and Linux's
 *      live folder is per command, in the command's own namespace, never in a folder an older command sees.
 *    - Windows: no live folder yet (the guard says none).
 *  Called at each engine start (`engineMounts`): the first start that draws the denies records it; true once a restart of
 *  this computer came after that record, or the reason. */
export function deniesOutlivedEverything(mossHome: string, os: Os, d: OutlivedDeps = realOutlived): true | string {
  if (os !== "macos") return true;
  const at = deniesSinceFile(mossHome);
  const raw = d.read(at);
  const since = raw === undefined ? undefined : Number.parseInt(raw.trim(), 10);
  if (since === undefined || !Number.isSafeInteger(since)) {
    try { d.write(at, `${d.now()}\n`); } catch { /* recorded at the next start */ }
    return "commands started before MOSS kept other computers' folders apart may still be running; the live folder comes after this computer restarts";
  }
  const boot = d.now() - d.uptimeMs();
  return since < boot ? true : "commands started before MOSS kept other computers' folders apart may still be running; the live folder comes after this computer restarts";
}

export interface EngineMountsOptions {
  os: Os;
  /** The MOSS home, whose scratch folders' `home/` every profile must deny writes to (the hard guard). */
  mossHome: string;
  registry: { list(): readonly ComputerView[]; self(): ComputerView; watch(fn: () => void): Unsubscribe };
  live: LiveMounts;
  support: () => MountSupport;
  starter?: MountStarter;
  /** Tests: how a session mount is read back (otherwise macOS's table; elsewhere none yet). */
  verify?: (point: string, handle: MountHandle) => boolean;
  uid?: number;
  log?: (line: string) => void;
  /** Tests: the clock, uptime and record behind `deniesOutlivedEverything`. */
  outlived?: OutlivedDeps;
}

/** Why this computer has no live folder now, until each OS's way lands (the line is for the log, never the bot). */
export function supportHere(os: Os, o: { linuxLauncher?: { mossMount: string; bwrap: string }; macosHelper?: string }): MountSupport {
  if (os === "linux") return o.linuxLauncher !== undefined ? { scope: "command" } : { none: "the agent runtime can't hand a command a mount launcher yet" };
  if (os === "macos") return o.macosHelper !== undefined ? { scope: "session" } : { none: "no mount helper for macOS yet" };
  return { none: "no mount helper for Windows yet" };
}

/** This computer's support now: the one place both the manager and the bots' prompt read it. */
export function thisComputerMountSupport(os: Os): MountSupport {
  return supportHere(os, {});
}

export function engineMounts(o: EngineMountsOptions): { manager: MountManager; stop(): Promise<void> } {
  const others = () => {
    let self: string;
    try { self = o.registry.self().name; } catch { return []; }
    return o.registry.list().filter((c) => c.name !== self).map((c) => ({ name: c.name, online: c.state === "online" }));
  };
  // Read once, at this engine's start (the first start that draws the denies records it).
  const outlived = mountHomeDenies(o.mossHome, o.os).length > 0 ? deniesOutlivedEverything(o.mossHome, o.os, o.outlived) : "not every sandbox denies writes to the live folders' place yet";
  const guard = (): true | string => {
    const drawn = mountProfileDeniesInPlace(o.mossHome, o.os);
    return drawn !== true ? drawn : outlived;
  };
  const manager = new MountManager({
    os: o.os, live: o.live, support: o.support, others, profileGuard: guard,
    // A refusal at each scratch's `home/` is explained where the denies are drawn: on every computer, for a home that
    // can be spelt exactly.
    homeHeld: () => mountHomeDenies(o.mossHome, o.os).length > 0,
    // macOS: the mount read back from the kernel's table, on exactly the point as made (the review's condition 3).
    ...(o.verify ? { verify: o.verify } : o.os === "macos" ? { verify: (point: string, handle: MountHandle) => macosMountIsAt(point, handle) } : {}),
    ...(o.starter ? { starter: o.starter } : {}), ...(o.uid === undefined ? {} : { uid: o.uid }), ...(o.log ? { log: o.log } : {}),
  });
  let wasMain: boolean | undefined;
  const changed = () => {
    let main = false;
    try { main = o.registry.self().isMain; } catch { main = false; }
    const lost = wasMain === true && !main;
    wasMain = main;
    void (lost ? manager.endAll("this computer is no longer main") : manager.computersChanged())
      .catch((err: unknown) => o.log?.(`mount: following the computers failed: ${err instanceof Error ? err.message : String(err)}`));
  };
  try { wasMain = o.registry.self().isMain; } catch { wasMain = undefined; }
  const off = o.registry.watch(changed);
  return {
    manager,
    stop: async () => { off(); await manager.endAll("the engine stops"); },
  };
}
