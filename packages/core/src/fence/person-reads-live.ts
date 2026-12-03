// The person's read rules as the daemon reads them now (`<MOSS home>/sdk/settings.json` `permissions.deny`, the file the
// coding agent's user tier reads), turned into what a bot holds (`personReadRules`), and what can't be held said to the
// person once (the engine's notices).
//
// A file that can't be read (it doesn't parse, it is empty, it can't be opened, `permissions.deny` is not a list):
//   * the last good rules this daemon read stay in force (in memory only: nothing on disk, so nothing a bot could write);
//   * with NO good copy (the file was broken when the daemon started), the rules are not followed, which is said at once
//     and at each start in the engine's notices, and to every bot in its prompt (`PersonReadRules.unreadable`). Refusing
//     every read instead would stop every bot, and the person has ruled out nothing we can name.
// Who writes the file: the person (their editor or the settings screens), the daemon's own saved-answer writes
// (`updateSdkSettings`, which refuses to replace a file that doesn't parse). No bot, tool or plugin: the MOSS home is
// write-denied for every runner (`fence/fence.ts`), and `sdk/settings.json` is a fenced item of its own (`fence/layout.ts`).
import { createHash } from "node:crypto";
import { statSync, watch as fsWatch } from "node:fs";
import { dirname } from "node:path";
import { readSdkSettingsDetailed } from "../sdk-files";
import { sdkHomeFor, sdkSettingsPath } from "../agent/paths";
import { personReadRules, type PersonReadRules, type PersonReadUnmapped } from "./person-reads";

export interface LivePersonReadsOptions {
  mossHome: string;
  userHome: string;
  /** The managed policy's deny rules; MOSS has none of its own today. */
  managed?: () => readonly string[];
  /** Where a rule that is not held (or held in part), or a file that can't be read, is told to the person: the engine's
   *  notice door. Each distinct one is told once while the daemon runs (and again at the next start). */
  tell?: (notice: { kind: string; text: string; where?: { file?: string } }) => void;
  log?: (line: string) => void;
  /** The system the rules are held on; default this one (tests). */
  os?: import("@waifucave/moss-protocol").Os;
  /** Test seam: how the settings file is read (a row counts the reads). */
  readSettings?: typeof readSdkSettingsDetailed;
}

/** A file seen again unchanged is trusted only once it is this old: a write within the same clock tick or two as the last
 *  look could leave its identity as it was (the racy-timestamp case), so a file just written is read in full each time. */
const SETTLED_MS = 2_000;

/** The settings file's identity: changes whenever it is rewritten, replaced or removed. */
function identityOf(file: string): string {
  try {
    const st = statSync(file);
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}:${Date.now() - st.mtimeMs > SETTLED_MS ? "settled" : "fresh"}`;
  } catch {
    return "missing";
  }
}

/** The notice kinds already told in this process. */
const told = new Set<string>();

/** The rules objects already gone through (an unchanged reading is not hashed again at every open). */
let toldRules = new WeakSet<PersonReadRules>();

/** Forgets what was told (tests). */
export function forgetToldReadRules(): void { told.clear(); toldRules = new WeakSet(); }

/** The notice kind and sentence for a settings file that can't be read and has no good copy. */
export const READ_RULES_UNREADABLE_KIND = "read-rule.unreadable";
export function readRulesUnreadableSentence(file: string, why: string): string {
  return `Your read rules could not be read (${why}), so bots are not following them until the file is fixed: ${file}`;
}

/** The most notices one reading says by name; the rest are one summary (a long file of rules the system can't hold is not a flood). */
export const READ_RULE_NOTICES_MAX = 10;

/** Tells each rule of `rules` that is not held, or held in part, once (at most `READ_RULE_NOTICES_MAX` by name, then one summary). */
export function tellUnheldReadRules(rules: PersonReadRules, tell: NonNullable<LivePersonReadsOptions["tell"]>): void {
  if (toldRules.has(rules)) return;
  toldRules.add(rules);
  const all: { u: PersonReadUnmapped; kind: "not-held" | "held-in-part" }[] = [
    ...rules.unmapped.map((u) => ({ u, kind: "not-held" as const })),
    ...rules.partial.map((u) => ({ u, kind: "held-in-part" as const })),
  ];
  const idOf = (u: PersonReadUnmapped, kind: string) => `read-rule.${kind}.${createHash("sha256").update(`${u.rule}\0${u.why}`).digest("hex").slice(0, 16)}`;
  let named = 0;
  const rest: typeof all = [];
  for (const x of all) {
    const id = idOf(x.u, x.kind);
    if (told.has(id)) continue;
    if (named >= READ_RULE_NOTICES_MAX) { rest.push(x); continue; }
    named++;
    told.add(id);
    tell({ kind: id, text: x.u.say });
  }
  if (rest.length > 0) {
    const id = `read-rule.more.${createHash("sha256").update(rest.map((x) => idOf(x.u, x.kind)).join("\0")).digest("hex").slice(0, 16)}`;
    if (!told.has(id)) {
      told.add(id);
      tell({ kind: id, text: `${rest.length} more of your read rules can't be held fully by bots here (each is a pattern or a form MOSS can't turn into a place, or past the limit); the first ${READ_RULE_NOTICES_MAX} are listed in the notices above.` });
    }
  }
}

/** A reader of the person's read rules, for a bot-side session to take when it opens: the settings file now (an edit
 *  reaches the next open with no restart). Never throws; never "no rules" for a file that exists but can't be read. */
export function livePersonReads(o: LivePersonReadsOptions): () => PersonReadRules {
  const file = sdkSettingsPath(o.mossHome);
  const log = o.log ?? ((line: string) => console.error(line));
  let lastGood: string[] | undefined;
  let cached: { key: string; rules: PersonReadRules } | undefined;
  let logged: string | undefined;
  const readSettings = o.readSettings ?? readSdkSettingsDetailed;
  // The reader is called for every file a search looks at: the file is parsed again only when its identity changed.
  let seen: { identity: string; managed: string } | undefined;
  return () => {
    const identity = identityOf(file);
    const managedNow = o.managed === undefined ? "" : JSON.stringify([...o.managed()]);
    if (cached !== undefined && seen !== undefined && seen.identity === identity && seen.managed === managedNow && identity.endsWith(":settled")) return cached.rules;
    seen = { identity, managed: managedNow };
    const r = readSettings(o.mossHome);
    let user: string[] | undefined;
    let why = "";
    if (r.state === "missing") user = [];
    else if (r.state === "invalid") why = r.reason;
    else {
      const permissions: unknown = (r.value as { permissions?: unknown }).permissions;
      const deny: unknown = permissions === undefined ? undefined : typeof permissions === "object" && permissions !== null && !Array.isArray(permissions) ? (permissions as { deny?: unknown }).deny : null;
      if (deny === undefined) user = [];
      else if (Array.isArray(deny)) user = deny.filter((x): x is string => typeof x === "string");
      else why = "permissions.deny is not a list";
    }
    if (user !== undefined) { lastGood = user; logged = undefined; }
    else if (logged !== why) { logged = why; log(`person-reads: ${file} can't be read (${why}); ${lastGood === undefined ? "no earlier copy: the read rules are NOT followed" : "keeping the last good rules"}`); }
    const rules = user ?? lastGood;
    const managed = [...(o.managed?.() ?? [])];
    const key = JSON.stringify([rules ?? null, managed]);
    if (cached?.key !== key) {
      const built = personReadRules({ user: rules ?? [], managed, userHome: o.userHome, sdkHome: sdkHomeFor(o.mossHome), ...(o.os === undefined ? {} : { os: o.os }) });
      cached = { key, rules: rules === undefined ? { ...built, unreadable: file, signature: `${built.signature}|unreadable` } : built };
    }
    if (o.tell !== undefined) {
      if (rules === undefined && !told.has(READ_RULES_UNREADABLE_KIND)) {
        told.add(READ_RULES_UNREADABLE_KIND);
        o.tell({ kind: READ_RULES_UNREADABLE_KIND, text: readRulesUnreadableSentence(file, why), where: { file } });
      }
      tellUnheldReadRules(cached.rules, o.tell);
    }
    return cached.rules;
  };
}

/** Tells `onChange` when the person's read rules change on THIS computer (their settings file is written, replaced or removed, or
 *  becomes unreadable): the signature (`PersonReadRules.signature`) differs from the one last seen. For whatever keeps a copy of
 *  what a read was allowed (a mounting computer's caches, a served listing): drop it when this fires, and judge again by
 *  `personReadDenied`. Debounced; a missing folder is watched again when it appears. Returns the stop function. */
export function watchPersonReads(read: () => PersonReadRules, onChange: (rules: PersonReadRules) => void, o: { mossHome: string; debounceMs?: number }): () => void {
  const file = sdkSettingsPath(o.mossHome);
  let last: string | undefined;
  try { last = read().signature; } catch { last = undefined; }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const check = (): void => {
    timer = undefined;
    if (stopped) return;
    try {
      const rules = read();
      if (rules.signature !== last) { last = rules.signature; onChange(rules); }
    } catch { /* a reader that throws is a change nobody can judge: the next event looks again */ }
  };
  const poke = (): void => { if (timer === undefined && !stopped) timer = setTimeout(check, o.debounceMs ?? 200); };
  let watcher: ReturnType<typeof fsWatch> | undefined;
  const open = (): void => {
    try {
      watcher = fsWatch(dirname(file), { persistent: false }, poke);
      watcher.on("error", () => { watcher?.close(); watcher = undefined; setTimeout(() => { if (!stopped) open(); }, 2_000).unref?.(); });
    } catch {
      setTimeout(() => { if (!stopped) open(); }, 2_000).unref?.();
    }
  };
  open();
  return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); watcher?.close(); };
}
