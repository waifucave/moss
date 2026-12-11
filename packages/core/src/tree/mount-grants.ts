// A MOUNT'S WRITE GRANT on the holder (lane XC's slice b; protocol `mount.ts`, WRITES): "writes under folder F on this
// computer, for this command", judged ONCE before the command starts, so a kernel request (which can't wait for a
// model or a person) is then checked against the grant, the fence and the peer floor alone.
//
// How it is settled (`TreeService`'s `tree.grant`): exactly as the same command would be let write F if it ran HERE
// in F (`cd home/<this computer>/F`, step 3b): the call is judged as `tool.run` with that command, at the stricter of
// this computer's level and the caller's (`judgePeer`: the level, the reviewer at ask-risky, or the person's signed
// yes to this computer's card), and then `peerFolderFor` decides F by the same rule (never a refused place, the
// level's shell roots, the reviewer's verdict at fully automatic). So a mount never lets a command write anything the
// command would not be let write by running here; and the card, when one is needed, is shown BEFORE the command, never
// in the middle of a kernel request.
//
// What a grant holds, and how each request is checked against it (`MountGrants.check`, from `LocalHolder.#judge`):
//   * the calling device and session: another device's or session's request never rides it;
//   * F's REAL path, resolved and fenced when granted; every path a request changes (both ends of a move) must be
//     inside it, after the request's own resolve (`r.real`). Both are the disk's own spelling (`realpath.native`: the
//     case the volume keeps), so they are compared exactly, never case-folded: on a case-sensitive APFS volume a
//     sibling `PROJ` is not inside a grant for `proj`, and on a case-insensitive one a variant spelling resolves to F's
//     own case first;
//   * the level it was judged at, and each request's own: the strictest of the holder's level (re-read at each use),
//     the grant's and the level the request carries applies, so lowering either computer's level voids it at once;
//   * a hard expiry (`MOUNT_GRANT_MAX_MS`), whatever the caller says; the caller's `tree.ungrant` at the command's end
//     drops it sooner, and the link going down drops every grant of that device. Never on disk.
// The fence, the peer floor and the hard-link refusal still judge every request before the grant is looked at.
//
// A FILE'S WRITE GRANT (tree 1.4, `tree.grant` with `file`): a plugin's pieced write to a file here
// (`files-pieced/tree-backend.ts`), judged once as a write of that file is (the card names the file). It covers that
// file (`file`, its real path) and the temps beside it (`.<name>.moss-write-<16 hex>`, the name maybe cut, in the same
// folder) and nothing else; it is bound to the calling device (and its session when the call named one: a plugin's
// names none); it lives 15 minutes from its LAST use, and the write's end drops it (`tree.ungrant`). A request after it
// is gone is refused with `reason: "grant_gone"`, so the write can ask for another (its link dropped and came back).
import { randomBytes } from "node:crypto";
import type { Caller, Level, Os } from "@waifucave/moss-protocol";
import { levelDecision, strictestLevel, type ActionEffect } from "../contracts/approval-broker";
import { ContractError } from "../contracts/common";
import { posix, win32 } from "node:path";
/** `path` at or under `root`, both the disk's own spelling: compared exactly, by this OS's separators. */
export function exactlyWithin(path: string, root: string, os: Os): boolean {
  const norm = (p: string) => (os === "windows" ? p.replace(/\//g, "\\") : p).replace(/[\\/]+$/, "");
  const p = norm(path), r = norm(root);
  const sep = os === "windows" ? "\\" : "/";
  return p === r || p.startsWith(r + sep);
}

/** The longest a grant lives: the longest a Bash call may run (10 min) and a margin. */
export const MOUNT_GRANT_MAX_MS = 15 * 60_000;
/** The most grants one device holds here at once (one per running command, a few at a time). */
export const MOUNT_GRANTS_PER_DEVICE = 16;
/** The most file write grants one device holds here at once, counted apart from its commands' (a plugin holds at most
 *  16 pieced writes open, and a computer runs several plugins). */
export const MOUNT_FILE_GRANTS_PER_DEVICE = 64;

export interface MountGrant {
  id: string;
  device: string;
  /** The calling session; none for a file's write grant asked by a plugin (no session). */
  session: string | undefined;
  /** F's real path on this computer, and its tree path (for the words). */
  real: string;
  folder: string;
  /** The level it was judged at (the stricter of this computer's and the caller's). */
  level: Level;
  expiresAt: number;
  /** A file's write grant: the file's real path, as asked and, where the volume folds names, as the disk spells it
   *  (`real` is its folder). Only it and its temps are covered, and each use moves the expiry to `MOUNT_GRANT_MAX_MS`
   *  from then. */
  file?: readonly string[];
}

export class MountGrants {
  readonly #grants = new Map<string, MountGrant>();
  constructor(private readonly o: { os: Os; now: () => number }) {}

  add(g: Omit<MountGrant, "id" | "expiresAt">, ttlMs = MOUNT_GRANT_MAX_MS): MountGrant {
    this.#sweep();
    const fileGrant = g.file !== undefined;
    const mine = [...this.#grants.values()].filter((x) => x.device === g.device && (x.file !== undefined) === fileGrant);
    if (mine.length >= (fileGrant ? MOUNT_FILE_GRANTS_PER_DEVICE : MOUNT_GRANTS_PER_DEVICE)) throw new ContractError("refused", "too many write grants from your computer at once");
    const grant: MountGrant = { ...g, id: `mg_${randomBytes(16).toString("hex")}`, expiresAt: this.o.now() + Math.min(Math.max(1, ttlMs), MOUNT_GRANT_MAX_MS) };
    this.#grants.set(grant.id, grant);
    return grant;
  }

  /** Only the device that holds it may drop it; an unknown id is no error (it may have expired). */
  drop(id: string, device: string): void {
    const g = this.#grants.get(id);
    if (g !== undefined && g.device === device) this.#grants.delete(id);
  }

  dropDevice(device: string): void {
    for (const [id, g] of this.#grants) if (g.device === device) this.#grants.delete(id);
  }

  get size(): number {
    this.#sweep();
    return this.#grants.size;
  }

  /** Throws unless grant `id` covers this change: the caller's device and session, every real path inside F, not
   *  expired, and the level (re-read now with `ownLevel`) still lets the effect through without a refusal. */
  check(id: string, as: Caller, reals: readonly string[], effect: ActionEffect, ownLevel: Level | undefined, callLevel?: Level): void {
    const g = this.#grants.get(id);
    const refuse = (why: string): never => { throw new ContractError("refused", why, { errno: "EACCES" }); };
    if (g === undefined || this.o.now() >= g.expiresAt) {
      if (g !== undefined) this.#grants.delete(id);
      // Said with its reason: a write that outlived its grant (its link dropped and came back) asks for another.
      throw new ContractError("refused", "no write grant for this (it ended, or was never given)", { errno: "EACCES", reason: "grant_gone" });
    }
    if (as.kind !== "peer" || as.device !== g.device || as.sessionId !== g.session) return refuse("that write grant is another's");
    if (reals.length === 0) return refuse("a change under a write grant names what it changes");
    if (g.file !== undefined) {
      const files = g.file;
      for (const r of reals) if (!files.some((f) => this.#fileOrTemp(r, f))) return refuse(`${g.folder} is the file this write may change; this is another`);
    } else {
      for (const r of reals) if (!exactlyWithin(r, g.real, this.o.os)) return refuse(`${g.folder} is the folder this command may write; this is outside it`);
    }
    const level = strictestLevel([ownLevel ?? g.level, g.level, ...(callLevel === undefined ? [] : [callLevel])])!;
    if (levelDecision(level, effect) === "deny") return refuse("this computer's level no longer lets another computer change files");
    if (g.file !== undefined) g.expiresAt = this.o.now() + MOUNT_GRANT_MAX_MS;
  }

  /** `real` is `file` itself, or a pieced write's temp of exactly it in the same folder (`piecedTempName`). */
  #fileOrTemp(real: string, file: string): boolean {
    const path = this.o.os === "windows" ? win32 : posix;
    const strip = (p: string) => p.replace(/[\\/]+$/, "");
    const r = strip(real), f = strip(file);
    if (r === f) return true;
    if (path.dirname(r) !== path.dirname(f)) return false;
    const m = /^\.(.+)\.moss-write-[0-9a-f]{16}$/s.exec(path.basename(r));
    return m !== null && m[1] === tempStem(path.basename(f));
  }

  #sweep(): void {
    const now = this.o.now();
    for (const [id, g] of this.#grants) if (now >= g.expiresAt) this.#grants.delete(id);
  }
}

/** The part of a file's name its pieced write's temp carries (`piecedTempName`): the whole name, or one longer than 160
 *  bytes cut there at a character's end. */
function tempStem(name: string): string {
  const chars = [...name];
  while (Buffer.byteLength(chars.join("")) > 160) chars.pop();
  return chars.join("");
}
