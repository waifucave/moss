// A MOUNT'S WRITE GRANTS, ENGINE SIDE (lane XC's engine slice 3; the holder's side is `tree/mount-grants.ts`).
//   * SETTLED BEFORE THE COMMAND: in the driver's PreToolUse, where a card may take as long as the person does (never
//     in the runtime's per-command callback, which has a short deadline): for each other computer the command names a
//     path of, the folders `grant-folders.ts` picks, each asked with `tree.grant` (the holder judges it as the same
//     command running there). The holder's `read_only` and `not_granted` answers mean "no grant", never an error.
//   * TAKEN BY THE SPAWN: the per-command callback takes the grants settled for exactly that call (the session, the
//     runtime's tool-use id AND the very command text; any difference: none). The id only finds them, it grants
//     nothing: what was judged is the command text, on the holder.
//   * ATTACHED PER REQUEST: a change through the mount rides the NARROWEST live grant whose folder covers every path it
//     changes, stamped with that grant's session; when two sessions of the bot hold covering grants, the narrowest one
//     wins, never the wider. A change under NO live grant is refused here (EROFS), never left to the holder's ordinary
//     judgement.
//   * DROPPED at the command's end (`tree.ungrant`), when the session's level changes, and with the session; the
//     holder's hard expiry bounds each anyway. A command whose processes live on as background tasks keeps its grants
//     (under the same key) until the last of those tasks ends, renewed on the holder meanwhile (`writes.ts`).
// The refused changes are kept per session for the note at the command's end (`refusedNote`).

export interface HeldGrant {
  /** The holder's grant id. */
  id: string;
  session: string;
  computer: string;
  /** The granted folder's tree path, `home/<computer>/…`. */
  folder: string;
  expiresAt: number;
}

const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

export class EngineGrants {
  /** Settled, not yet taken: by `session\0toolUseId\0command`. */
  readonly #settled = new Map<string, HeldGrant[]>();
  /** Taken by a running command: by a key of the command's own. */
  readonly #live = new Map<string, HeldGrant[]>();
  constructor(private readonly now: () => number) {}

  static key(session: string, toolUseId: string, command: string): string {
    return `${session}\0${toolUseId}\0${command}`;
  }

  settle(key: string, grants: HeldGrant[]): void {
    if (grants.length > 0) this.#settled.set(key, grants);
  }

  /** The key of the grants settled for `command` of `session` (the earliest such call), or none. */
  settledKey(session: string, command: string): string | undefined {
    for (const k of this.#settled.keys()) if (k.startsWith(`${session}\0`) && k.endsWith(`\0${command}`) && k.split("\0").length >= 3) return k;
    return undefined;
  }

  /** The grants settled for exactly this call, moved to `liveKey`; none when anything differs. */
  take(key: string, liveKey: string): HeldGrant[] {
    const g = this.#settled.get(key);
    if (g === undefined) return [];
    this.#settled.delete(key);
    this.#live.set(liveKey, g);
    return g;
  }

  /** Whether grants are settled or live under `key` now. */
  has(key: string): boolean {
    return this.#settled.has(key) || this.#live.has(key);
  }

  /** The live grants under `key` (the same objects the requests ride: a renewal's new expiry is written into them). */
  liveOf(key: string): readonly HeldGrant[] {
    return this.#live.get(key) ?? [];
  }

  /** The command ended (or never ran): its grants, for `tree.ungrant`. */
  release(key: string): HeldGrant[] {
    const out = [...(this.#settled.get(key) ?? []), ...(this.#live.get(key) ?? [])];
    this.#settled.delete(key);
    this.#live.delete(key);
    return out;
  }

  /** Every grant of `session` (its level changed, or it ended), for `tree.ungrant`. */
  dropSession(session: string): HeldGrant[] {
    const out: HeldGrant[] = [];
    for (const m of [this.#settled, this.#live]) {
      for (const [k, gs] of m) {
        const mine = gs.filter((g) => g.session === session);
        if (mine.length === 0) continue;
        out.push(...mine);
        const rest = gs.filter((g) => g.session !== session);
        if (rest.length === 0) m.delete(k); else m.set(k, rest);
      }
    }
    return out;
  }

  /** The narrowest live grant of these sessions on `computer` covering every path (tree paths), or none. */
  forChange(sessions: readonly string[], computer: string, paths: readonly string[]): HeldGrant | undefined {
    const now = this.now();
    let best: HeldGrant | undefined;
    for (const gs of this.#live.values()) {
      for (const g of gs) {
        if (g.computer !== computer || !sessions.includes(g.session) || now >= g.expiresAt) continue;
        if (!paths.every((p) => within(p, g.folder))) continue;
        if (best === undefined || g.folder.length > best.folder.length) best = g;
      }
    }
    return best;
  }

  /** The narrowest live grant of ONE running command (`liveKey`, the key it took its grants under) on `computer`
   *  covering every path, or none: a change judged by the command that opened the file (the mount names it by the
   *  opener's lease, `as`), never by another command of the same bot. */
  forCommand(liveKey: string, computer: string, paths: readonly string[]): HeldGrant | undefined {
    const now = this.now();
    let best: HeldGrant | undefined;
    for (const g of this.#live.get(liveKey) ?? []) {
      if (g.computer !== computer || now >= g.expiresAt) continue;
      if (!paths.every((p) => within(p, g.folder))) continue;
      if (best === undefined || g.folder.length > best.folder.length) best = g;
    }
    return best;
  }

  /** Whether any live grant of these sessions on `computer` is open (`mount.writable`). */
  anyLive(sessions: readonly string[], computer: string): boolean {
    const now = this.now();
    for (const gs of this.#live.values()) for (const g of gs) if (g.computer === computer && sessions.includes(g.session) && now < g.expiresAt) return true;
    return false;
  }
}

/** Names that run code later or hold secrets: never made or changed through the live folder (the holder's peer floor
 *  refuses them; the note says the way through). */
const HELD = /(^|\/)(\.git|\.envrc|\.vscode|\.idea|\.claude|\.bashrc|\.bash_profile|\.profile|\.zshrc|\.zprofile|\.zshenv|\.zlogin|\.ssh|\.gnupg|\.aws|\.config\/fish)(\/|$)/;

export interface RefusedChange {
  computer: string;
  /** Tree path. */
  path: string;
  /** No grant covered it (the command named no folder there), or the holder refused it. */
  why: "no_grant" | "refused";
}

/** The refused changes of each session since its last note. */
export class RefusedChanges {
  readonly #by = new Map<string, { n: number; first: RefusedChange[] }>();
  add(session: string, c: RefusedChange): void {
    const r = this.#by.get(session) ?? { n: 0, first: [] };
    r.n++;
    if (r.first.length < 5 && !r.first.some((f) => f.path === c.path)) r.first.push(c);
    this.#by.set(session, r);
  }
  /** The note for `session`'s command that just ended, once; undefined when nothing was refused. */
  take(session: string): string | undefined {
    const r = this.#by.get(session);
    this.#by.delete(session);
    return r === undefined ? undefined : refusedNote(r.n, r.first);
  }
}

/** The line at a command's end: how many changes through the live folder were refused, the first few, and the way
 *  through for each kind. */
export function refusedNote(n: number, first: readonly RefusedChange[]): string {
  const shown = first.slice(0, 3).map((c) => c.path).join(", ");
  const lines = [`${n} change${n === 1 ? "" : "s"} through the live folder ${n === 1 ? "was" : "were"} refused (${shown}${n > 3 ? ", …" : ""}).`];
  const held = first.find((c) => HELD.test(c.path));
  if (held !== undefined) {
    const repo = held.path.replace(/\/\.git(\/.*)?$/, "").replace(/\/[^/]*$/, (m) => (HELD.test(m) ? "" : m));
    lines.push(`${held.path} is a place that runs code later or holds secrets: it is never made or changed through the live folder. Run it on ${held.computer} instead, where ${held.computer} judges it itself: \`cd ${repo} && git init\` (or the command you meant).`);
  }
  const noGrant = first.find((c) => c.why === "no_grant" && !HELD.test(c.path));
  if (noGrant !== undefined) {
    lines.push(`This command was let write no folder there: name the folder on ${noGrant.computer} in the command itself (home/${noGrant.computer}/<folder>/…, not behind a variable), or \`cd home/${noGrant.computer}/…\` to run it there.`);
  }
  return lines.join(" ");
}
