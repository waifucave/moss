// What a bot's shell commands were given beyond its level's sandbox (§9.1, stage 2; the controller's ruling on
// `RequestAccess`): folders they may write to, each granted on a card. A grant holds for
// the conversation it was asked in; a folder the user answered "Always allow" for holds for every conversation of
// that bot, kept in `<home>/rules/sandbox-grants.json` (inside the fenced rules folder, owner-only), so no bot can
// write itself one.
//
// A folder is kept as the real path it had when granted: at each look it must still be that real path (a folder
// swapped for a link since is dropped, never followed) and still an ordinary folder of the user's (`isOrdinary`, read
// at each look, so a folder that went onto the PATH, say, stops being given) or a folder outside them that still passes
// the never-list (`isOutside`), and still a folder. A folder given with no card at fully automatic is the conversation's
// alone, never kept, and counted only while the level is fully automatic (`folders`).
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Level } from "@waifucave/moss-protocol";

/** The most folders and hosts one conversation (or one bot, kept) holds. */
export const GRANTS_MAX = 64;
/** The most conversations whose grants are held in memory; the one used longest ago goes first. */
export const GRANT_SESSIONS_MAX = 500;

interface KeptGrant {
  bot: string;
  folder: string;
  savedAt: number;
}

export interface SandboxGrantsOptions {
  /** MOSS's home: kept grants are saved under its rules folder. Without it they last as long as the daemon. */
  home?: string;
  /** Whether a folder is (still) one shell commands may be given: R1's ordinary class. */
  isOrdinary: (folder: string) => boolean;
  /** Whether a folder that isn't ordinary is (still) one the person's decision opens: it passes the never-list now
   *  (`outsideFolderVerdict`), read at each look like `isOrdinary`, so a folder that went onto the PATH stops being given. */
  /** Whether a folder outside the ordinary ones still passes the never-list. `auto`: it was given with no card (fully automatic), so it is judged whole again, the two card-only rules (a network share, a look cut short) included. */
  isOutside?: (folder: string, o?: { auto: boolean }) => boolean;
  now?: () => number;
  log?: (line: string) => void;
}

export function sandboxGrantsFile(home: string): string {
  return join(home, "rules", "sandbox-grants.json");
}

export class SandboxGrants {
  readonly #o: SandboxGrantsOptions;
  readonly #sessions = new Map<string, { folders: string[]; bot: string; auto: Set<string> }>();
  #kept: KeptGrant[] = [];

  constructor(o: SandboxGrantsOptions) {
    this.#o = o;
    if (o.home !== undefined) {
      try {
        const raw = JSON.parse(readFileSync(sandboxGrantsFile(o.home), "utf8")) as unknown;
        const list = Array.isArray((raw as { grants?: unknown }).grants) ? (raw as { grants: unknown[] }).grants : [];
        this.#kept = list.filter((g): g is KeptGrant => typeof (g as KeptGrant).bot === "string" && typeof (g as KeptGrant).folder === "string" && typeof (g as KeptGrant).savedAt === "number").slice(0, GRANTS_MAX * 64);
      } catch (err) {
        // A fixed line: the parse error could quote the file.
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") o.log?.("[approvals] the shell grants file is unreadable; starting with none kept");
      }
    }
  }

  #session(sessionId: string, bot: string): { folders: string[]; bot: string; auto: Set<string> } {
    let s = this.#sessions.get(sessionId);
    if (s !== undefined) this.#sessions.delete(sessionId);
    // A session id another bot held (a bot removed and one made with its id) starts with nothing.
    if (s !== undefined && s.bot !== bot) s = undefined;
    this.#sessions.set(sessionId, (s ??= { folders: [], bot, auto: new Set() }));
    while (this.#sessions.size > GRANT_SESSIONS_MAX) this.#sessions.delete(this.#sessions.keys().next().value!);
    return s;
  }

  /** A folder still as it was granted: its real path unchanged, and still ordinary, or (a person's decision) still passing the never-list. */
  #holds(folder: string, auto = false): boolean {
    let real: string;
    try { real = realpathSync.native(folder); } catch { return false; }
    try { if (!lstatSync(folder).isDirectory()) return false; } catch { return false; }
    return real === folder && (this.#o.isOrdinary(folder) || this.#o.isOutside?.(folder, { auto }) === true);
  }

  /** The folders a session's shell commands may write to beyond its level's: its own grants and its bot's kept ones.
   *  A folder given with no card because the level was fully automatic (`how: "auto"`) counts only while `level` is
   *  fully automatic: a lower level, or one not known, has only what a card answered. */
  folders(sessionId: string, bot: string, level?: Level): string[] {
    const s = this.#sessions.get(sessionId);
    const own = s !== undefined && s.bot === bot ? s.folders.filter((f) => !s.auto.has(f) || level === "automatic") : [];
    const kept = this.#kept.filter((g) => g.bot === bot).map((g) => g.folder);
    return [...new Set([...own, ...kept])].filter((f) => this.#holds(f, s?.auto.has(f) === true && !kept.includes(f)));
  }

  /** Whether `folder` (a real path) is already given to the session. */
  has(sessionId: string, bot: string, folder: string, level?: Level): boolean {
    return this.folders(sessionId, bot, level).includes(folder);
  }

  /** Every folder given to a bot now, for the place a person sees and revokes them: each with how it was given. */
  list(bot: string): { folder: string; how: "card" | "always" | "auto"; session?: string }[] {
    const out: { folder: string; how: "card" | "always" | "auto"; session?: string }[] = [];
    for (const g of this.#kept) if (g.bot === bot && this.#holds(g.folder)) out.push({ folder: g.folder, how: "always" });
    for (const [session, s] of this.#sessions) {
      if (s.bot !== bot) continue;
      for (const folder of s.folders) if (this.#holds(folder, s.auto.has(folder)) && !out.some((o) => o.folder === folder && o.how === "always")) out.push({ folder, how: s.auto.has(folder) ? "auto" : "card", session });
    }
    return out;
  }

  /** The person takes a folder back from a bot: out of every conversation of the bot's and of its kept ones. Returns how many entries went. */
  revoke(bot: string, folder: string): number {
    let n = 0;
    for (const s of this.#sessions.values()) {
      if (s.bot !== bot || !s.folders.includes(folder)) continue;
      s.folders = s.folders.filter((f) => f !== folder);
      s.auto.delete(folder);
      n++;
    }
    const before = this.#kept.length;
    this.#kept = this.#kept.filter((g) => !(g.bot === bot && g.folder === folder));
    if (this.#kept.length !== before) { n += before - this.#kept.length; this.#save(); }
    return n;
  }

  /** `how: "auto"`: given with no card because the level is fully automatic; never kept, and counted only at that level (`folders`). */
  grantFolder(sessionId: string, bot: string, folder: string, keep: boolean, how?: "auto"): void {
    const s = this.#session(sessionId, bot);
    if (!s.folders.includes(folder)) {
      s.folders = [...s.folders, folder].slice(-GRANTS_MAX);
      if (how === "auto") s.auto.add(folder);
    } else if (how !== "auto") s.auto.delete(folder); // a card's yes after a no-card one: now a person's answer
    for (const f of [...s.auto]) if (!s.folders.includes(f)) s.auto.delete(f);
    if (how === "auto" || !keep || this.#kept.some((g) => g.bot === bot && g.folder === folder)) return;
    this.#kept = [...this.#kept, { bot, folder, savedAt: this.#o.now?.() ?? Date.now() }];
    // At most GRANTS_MAX kept for one bot: its oldest go first.
    const mine = this.#kept.filter((g) => g.bot === bot);
    if (mine.length > GRANTS_MAX) {
      const drop = new Set(mine.slice(0, mine.length - GRANTS_MAX));
      this.#kept = this.#kept.filter((g) => !drop.has(g));
    }
    this.#save();
  }

  /** A bot that is gone (`bot_removed`): its kept grants and its conversations' go with it, so a bot made later with
   *  its id inherits none. */
  forgetBot(bot: string): void {
    for (const [id, s] of [...this.#sessions]) if (s.bot === bot) this.#sessions.delete(id);
    const before = this.#kept.length;
    this.#kept = this.#kept.filter((g) => g.bot !== bot);
    if (this.#kept.length !== before) this.#save();
  }

  /** A conversation that ended (stopped or failed): what it alone was granted goes; its bot's kept grants stay. */
  forgetSession(sessionId: string): void {
    this.#sessions.delete(sessionId);
  }

  #save(): void {
    if (this.#o.home === undefined) return;
    const file = sandboxGrantsFile(this.#o.home);
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ grants: this.#kept }, null, 2)}\n`, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
    } catch {
      // A fixed line: the error could name the file.
      this.#o.log?.("[approvals] saving a kept shell grant failed; it holds until the daemon restarts");
    }
  }
}
