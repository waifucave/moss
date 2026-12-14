// The sandbox draw a bot's Windows Bash and PowerShell command gets, kept for the session between two commands while
// nothing it was drawn from has changed. A draw is 0.3 to 0.5 s of the engine's main thread (the whole of
// `botSandboxSettings`, its folder listings and link lookups, and the file fence's read denies on top), and the turn
// has drawn the same settings at its start. A command reuses the session's last draw when its KEY is the same, and
// draws as it does without this when it is not (the new draw is kept in its place). Only the Windows command path
// uses this; a turn's start draws as before everywhere.
//
// WHAT THE DRAW READS, AND THE PART OF THE KEY THAT HOLDS IT (each part is worked out again at every command, from
// the same function the draw takes it from; a draw is reused only when every part is the one it was drawn with):
//
//   input of the draw                                                   key part
//   ------------------------------------------------------------------  ----------------------------------------
//   the session, its bot, its kind                                      session, bot (the kept draw is the session's)
//   the caller the fence's policy is read for                           caller
//   the approval level (a session's own, else its computer's)           level
//   the fence's policy for the caller (writes, denies, own folders,     policy (a hash of the policy as drawn now)
//     the workshop, dev folders, loopback ports)
//   the folders granted to the session and its bot (each looked at      grants (what `grants.folders` answers now)
//     again on disk at every look)
//   the person's PATH folders and tool homes                            path (what `hostShellHeldFolders` answers now)
//   the session's own folders (its scratch, its bot's folder)           own
//   the live mounts (what the repository look may enter)                mounts (`liveMounts.revision`)
//   the other MOSS homes held whole, each as the disk resolves it       homes
//   the user's secret places (some depend on files)                     secrets
//   the MOSS home, the user's home, the system                          fixed for the engine's run (in `homes`/`own`)
//   the folders the draw lists: the MOSS home and its parents, scratch/,  folders (device, inode, times and entry count
//     bots/ and each bots/<x> and its memory/, plugins/, the folders on      of each; a folder changed in the 2 s
//     the way to each own folder, the user's home                            before the draw is not kept)
//   held names that are links under the write roots, and each root       links (what `heldLinkTargets` and the roots'
//     being a folder                                                         type answer now, for the kept roots)
//   how old the draw is                                                 age (under `KEPT_DRAW_TTL_MS`)
//
// The repositories' configs under the roots and the inside of a link's chain are read by the draw but not stamped:
// they are as current as the age says. The repository look keeps its own answer for 10 s (`SCAN_TTL_MS`,
// sandbox-settings.ts), and a draw may have reused one made earlier, so a kept draw expires 10 s after its own draw
// or 10 s after the look it used was made (`scanLookMadeAt`), whichever is first: never staler than a draw made now.
//
// A draw that throws is never kept, and the next command draws again. The value handed out is a copy each time.
import { readdirSync, realpathSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Os } from "@waifucave/moss-protocol";
import { secretReadPlaces, type SandboxPolicy } from "../contracts/fence";
import { defaultMossHomeSpellings } from "../mount/engine-records";
import { renamedFromHomes } from "../other-installs";
import { count as tally } from "../loop-watch";
import { pathWithin } from "./fold";
import { liveMounts } from "./live-mounts";
import { deniedMossHomes } from "./mount-homes";
import { heldLinkTargets, heldNames, realNonFolder, scanLookMadeAt } from "./sandbox-settings";

/** How long a draw is reused: as long as the repository look is kept (`SCAN_TTL_MS`, sandbox-settings.ts). */
export const KEPT_DRAW_TTL_MS = 10_000;
/** A folder changed this recently before a draw was read is not trusted by its stamp (a file system's coarse times). */
const RACY_MS = 2_000;
/** The most sessions whose draw is kept; the one used longest ago goes first. */
const KEPT_SESSIONS_MAX = 200;

/** What one command's draw is judged by: the parts that are compared as text, the folders to stamp, and the part
 *  that is worked out from the draw itself. */
export interface DrawKey<V> {
  parts: Record<string, string>;
  /** The folders the draw lists, from its inputs (read before the draw). */
  folders(): { dir: string; counted: boolean }[];
  /** What is worked out from the roots the draw handed out (`links`). */
  after(value: V): string;
}

interface Kept<V> {
  parts: Record<string, string>;
  dirs: { dir: string; counted: boolean }[];
  stamps: string[];
  after: string;
  /** When it stops being reused (ms): ten seconds after the draw, or after the repository look it used, the earlier. */
  until: number;
  at: number;
  value: V;
}

/** A folder's stamp: device, inode, times and (for a folder the draw lists) the number of entries. `gone` when it
 *  can't be looked at. `newest` is the later of its times (ms). */
function stampOf(dir: string, counted: boolean): { text: string; newest: number } {
  try {
    const st = statSync(dir);
    const n = counted ? readdirSync(dir).length : -1;
    return { text: `${st.dev}:${st.ino}:${st.mtimeMs}:${st.ctimeMs}:${n}`, newest: Math.max(st.mtimeMs, st.ctimeMs) };
  } catch {
    return { text: "gone", newest: 0 };
  }
}

const clone = <V>(v: V): V => structuredClone(v);

export interface KeptDrawsOptions {
  now?: () => number;
  ttlMs?: number;
  /** When the repository look the last draw used was made (ms); `scanLookMadeAt` by default (a test's own clock). */
  scanAt?: () => number | undefined;
  /** Where the reused / redrawn counts go (a test's recorder); the loop watch's tally by default. */
  count?: (name: string) => void;
}

/** One kept draw per session, with the key it was drawn under. */
export class KeptDraws<V extends SandboxSettingsConfig> {
  readonly #by = new Map<string, Kept<V>>();
  readonly #now: () => number;
  readonly #ttl: number;
  readonly #scanAt: () => number | undefined;
  readonly #count: (name: string) => void;

  constructor(o: KeptDrawsOptions = {}) {
    this.#now = o.now ?? Date.now;
    this.#ttl = o.ttlMs ?? KEPT_DRAW_TTL_MS;
    this.#scanAt = o.scanAt ?? scanLookMadeAt;
    this.#count = o.count ?? ((name) => tally(name));
  }

  /** The session's draw for this command: the kept one when `key` still holds it, else `draw()` (kept in its place). */
  get(session: string, key: DrawKey<V>, draw: () => V): V {
    const t0 = this.#now();
    const kept = this.#by.get(session);
    const why = kept === undefined ? "none kept yet" : this.#changed(kept, key, t0);
    if (kept !== undefined && why === undefined) {
      this.#by.delete(session);
      this.#by.set(session, kept);
      this.#count("bot sandbox: kept draw reused (Windows)");
      return clone(kept.value);
    }
    this.#count(`bot sandbox: kept draw redrawn (Windows): ${why}`);
    this.#by.delete(session);
    const dirs = key.folders();
    const stamps = dirs.map((d) => stampOf(d.dir, d.counted));
    // A draw that throws is not kept (the entry is already gone): the next command draws again.
    const value = draw();
    let after: string;
    try { after = key.after(value); } catch { return value; }
    if (stamps.some((s) => s.newest >= t0 - RACY_MS)) {
      this.#count("bot sandbox: kept draw not kept (Windows): a folder it lists changed within 2 s");
      return value;
    }
    // The look this draw used may be older than the draw: the kept draw goes no further than that look would have.
    const look = this.#scanAt();
    const until = Math.min(t0, look ?? t0) + this.#ttl;
    this.#by.set(session, { parts: { ...key.parts }, dirs, stamps: stamps.map((s) => s.text), after, until, at: t0, value: clone(value) });
    while (this.#by.size > KEPT_SESSIONS_MAX) this.#by.delete(this.#by.keys().next().value!);
    return value;
  }

  /** The first part of the key that is not the one the kept draw was drawn with; undefined when none. */
  #changed(kept: Kept<V>, key: DrawKey<V>, t0: number): string | undefined {
    if (t0 >= kept.until || t0 < kept.at) return "age";
    const names = new Set([...Object.keys(kept.parts), ...Object.keys(key.parts)]);
    for (const n of names) if (kept.parts[n] !== key.parts[n]) return n;
    for (let i = 0; i < kept.dirs.length; i++) if (stampOf(kept.dirs[i]!.dir, kept.dirs[i]!.counted).text !== kept.stamps[i]) return "folders";
    if (key.after(kept.value) !== kept.after) return "links";
    return undefined;
  }

  /** Forgets a session's kept draw (it ended). */
  forget(session: string): void {
    this.#by.delete(session);
  }

  get size(): number {
    return this.#by.size;
  }
}

const textOf = (x: unknown): string => {
  try { return JSON.stringify(x) ?? "undefined"; } catch { return "unreadable"; }
};
const real = (p: string): string => { try { return realpathSync.native(p); } catch { return p; } };

/** What the key is worked out from, at one command. */
export interface WindowsDrawInputs {
  sessionId: string;
  botId: string;
  kind: string;
  caller: unknown;
  level: string | undefined;
  policy: SandboxPolicy;
  grantedWrite: readonly string[];
  pathFolders: readonly string[];
  ownFolders: readonly string[];
  mossHome: string;
  userHome: string;
  os: Os;
}

/** The key of a command's draw (the table at the top). */
export function windowsDrawKey(i: WindowsDrawInputs): DrawKey<SandboxSettingsConfig> {
  const p = i.os === "windows" ? win32 : posix;
  const homes = [...new Set([...deniedMossHomes(i.mossHome), ...defaultMossHomeSpellings(i.userHome), ...renamedFromHomes(i.userHome)])];
  const parts: Record<string, string> = {
    session: i.sessionId,
    bot: i.botId,
    kind: i.kind,
    caller: textOf(i.caller),
    level: i.level ?? "",
    policy: createHash("sha256").update(textOf(i.policy)).digest("hex"),
    grants: textOf(i.grantedWrite),
    path: textOf(i.pathFolders),
    own: textOf(i.ownFolders),
    mounts: String(liveMounts.revision),
    homes: textOf(homes.map((h) => [h, real(h)])),
    secrets: textOf(secretReadPlaces(i.os, i.userHome).map((s) => s.path)),
    fixed: textOf([i.mossHome, i.userHome, i.os]),
  };
  /** The folders on the way from `path` up to `top` (the parent first, `top` last); none when it isn't inside it. */
  const waysTo = (path: string, top: string): string[] => {
    if (!pathWithin(path, top, i.os)) return [];
    const out: string[] = [];
    for (let at = p.dirname(path), n = 0; n < 16; n++) {
      out.push(at);
      const up = p.dirname(at);
      if (up === at || !pathWithin(up, top, i.os)) break;
      at = up;
    }
    return out;
  };
  const folders = () => {
    const pol = i.policy;
    const counted = new Set<string>([i.userHome, i.mossHome, p.join(i.mossHome, "scratch"), p.join(i.mossHome, "bots")]);
    // The folders above the MOSS home that a write root holding it is listed through.
    for (let at = p.dirname(i.mossHome), n = 0; n < 16; n++) { counted.add(at); if (p.dirname(at) === at) break; at = p.dirname(at); }
    if (pol.pluginDrop !== undefined) counted.add(pol.pluginDrop);
    const owns = [pol.ownOutputs, pol.ownScratch, pol.ownBot, pol.ownRoutines, pol.ownPluginData, pol.ownMemory, ...(pol.ownPlugins ?? []), ...(pol.ownInstructions ?? []), ...i.ownFolders]
      .filter((x): x is string => x !== undefined);
    for (const o of owns) for (const w of waysTo(o, i.mossHome)) counted.add(w);
    const plain = new Set<string>();
    // Each bot's folder and its memory: a memory made later changes its bot's folder.
    const bots = p.join(i.mossHome, "bots");
    let names: string[] = [];
    try { names = readdirSync(bots); } catch { /* none yet: the stamp of bots/ says when one is made */ }
    for (const n of names) { counted.add(p.join(bots, n)); plain.add(p.join(bots, n, "memory")); }
    return [...[...counted].map((dir) => ({ dir, counted: true })), ...[...plain].filter((d) => !counted.has(d)).map((dir) => ({ dir, counted: false }))];
  };
  const after = (v: SandboxSettingsConfig): string => {
    const roots = [...new Set([...(v.filesystem?.allowWrite ?? []), ...i.grantedWrite, ...i.ownFolders])];
    const folders = roots.filter((r) => !realNonFolder(r));
    const links = heldLinkTargets(folders, heldNames(), { userHome: i.userHome, os: i.os, mossHome: i.mossHome });
    return textOf({ roots: roots.length, files: roots.length - folders.length, links });
  };
  return { parts, folders, after };
}
