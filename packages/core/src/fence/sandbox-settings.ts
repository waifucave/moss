// The fence's policy for one runner as the agent runtime's sandbox settings (`SandboxSettingsConfig.filesystem`), for
// a sandbox the runtime builds itself (a bot's Bash in the turn-loop driver's `sandbox(ctx)`). The ruling: this is the
// single bot Bash sandbox builder.
//
// The controller's ruling: inside any sandbox config a DENY always wins over an ALLOW, whatever the order or how
// specific each is; the runtime renders it so (its denies come after its allows in the Seatbelt profile, and it has no
// `allowRead` at all). So nothing here is an allow meant to re-open part of a deny:
//
// - Writes. The runtime's writes are an allow list (its write roots and `allowWrite`); nothing else is writable. So
//   the MOSS home is taken OUT of the allow list instead of denied and re-opened: a root that holds the home is
//   written out as its entries minus the way to the home (the user's home: one level, its own entries), and the folders
//   the runner keeps are added by name. The other sessions' `outputs/<id>` folders are never listed, so the settings
//   stay the same size however many sessions there are (#356's review: one deny per session would pass sandbox-exec's
//   1 MB argv limit at about 10k sessions). The home's deny is still written out entry by entry minus the way to each
//   kept folder, as a net under any root the runtime adds itself, except `outputs/`, which the allow list alone
//   covers (its other folders are a known gap only under such a root).
// - Reads. The runtime's reads are a deny list. A bot reads the whole home but what escalates (by name, and globs for
//   the provider-state sidecars); any other runner's home deny is written out minus the way to its kept folders, with
//   `outputs/` denied whole (this builder serves bots; another runner's own outputs aren't readable through it).
//
// Always, whether on the disk or not when the settings are built: the named fenced items (credentials, runtimes, the
// SDK's config copy and settings, cache/runs, the secrets files, the browser profiles, plugin-data, run/) denied for
// reads and writes, so one made mid-run is denied too; a write-deny on a name inside each kept folder, so the
// runtime's ancestor fence denies creating, removing or renaming the kept folder itself (its entry, not its insides:
// #356's review); and no `.git/hooks` (nor `<name>.git/hooks`) anywhere under a write root, as the macOS profile has.
import { liveMounts } from "./live-mounts";
import { haveEntryRecords, isPlainFolder, recordedNames } from "../mount/entry-records";
import { deniedMossHomes, mountHomeDenies, mountHomePatterns } from "./mount-homes";
import { defaultMossHomeSpellings } from "../mount/engine-records";
import { renamedFromHomes } from "../other-installs";
import { blocking, count, during } from "../loop-watch";
import { createHash } from "node:crypto";
import { closeSync, constants as fsConstants, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync, realpathSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { lstat as lstatAsync, readlink as readlinkAsync, realpath as realpathAsync } from "node:fs/promises";
import { posix, win32 } from "node:path";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Level, Os } from "@waifucave/moss-protocol";
import { BOT_READ_DENIED, HOME_PATH_FOLDERS, NUGET_LOWERCASE_SPELLINGS, secretReadPlaces, segmentMatches, type SandboxPolicy } from "../contracts/fence";
import "./nuget-config"; // registers the "nuget-credentials" condition the secret places carry
import { gitRunLaterPlaces, gitRunLaterPlacesAsync, pathClass } from "../approvals/ordinary-paths";
import { FIXED_PATH_FOLDERS } from "../approvals/held-folders";
import { PROJECT_DENIES, PROJECT_WHOLE_DENIES } from "../registry/plugin-fence";
import { patternsOtherThan } from "../runtime-sdk/turn-loop/home-deny";
import { pathKey, pathWithin } from "./fold";
import { gitTemplateDir } from "./layout";
import { diskSpelling } from "./canonical";

export interface SandboxSettingsOptions {
  /** `false`: no `<root>/**\/*.git/hooks` by name under the roots (a bot's shell, which draws `.git` by the level and holds the hooks of the repositories
   *  that are there). Default: held. */
  gitHooks?: boolean;
  /** A folder's entry names, or [] when it isn't a folder (tests pass a fake). */
  list?: (dir: string) => readonly string[];
  /** Windows-form paths (backslashes). */
  windows?: boolean;
  /** Whether a path is plain: no link, and its real path is itself (tests pass a fake). The runtime real-paths every
   *  write root, so a root that is a link, or sits under one, would open its target. */
  plain?: (path: string) => boolean;
  /** Whether a path is there and isn't a folder (tests pass a fake). */
  file?: (path: string) => boolean;
  /** Whether this process can open a folder (tests pass a fake). A folder of the home's entries it can't open (a root-owned
   *  folder left by sudo or Docker, one with mode 000) is no write root: the bot couldn't write in it anyway, and the runtime
   *  refuses a whole command over a root it can't open. */
  openable?: (path: string) => boolean;
  /** Draw the folders a bot can fill from the engine's records (`mount/entry-records.ts`) and never list them. By default
   *  on Linux once the records are set; a test sets it to draw so anywhere. */
  fromRecords?: boolean;
  /** Linux (the default there): while a command runs, the agent runtime makes a project's `.moss` in each of its write roots, for its mount to hold, and takes
   *  it away when the command ends. Each folder of the MOSS home listed for a deny names its `.moss` whether it is there or not, so the list is the same
   *  whatever any bot runs meanwhile: a change of it opens a bot's runtime anew, which ends what the bot left running (a server). */
  runtimeFolders?: boolean;
  /** Names never drawn as a write root from a listed root's entries: folders the caller denies whole by name wherever they are, so none of them could be one. */
  neverRoots?: readonly string[];
}

const realPlain = (path: string): boolean => {
  try { return !lstatSync(path).isSymbolicLink() && realpathSync(path) === path; } catch { return false; }
};

/** Whether `path` is there and isn't a folder, through links (a file, a socket; macOS's `/tmp` is a link to a folder,
 *  so a folder). Nothing is kept or held under one: a name under a file can't resolve (ENOTDIR), and the runtime's
 *  file-tool check refuses every path when a deny entry doesn't resolve (the owner's try 14). */
export const realNonFolder = (path: string): boolean => {
  try { return !statSync(path).isDirectory(); } catch { return false; }
};

/** The last count `sayLeftOut` logged: the line is written when it changes, not at every command. */
let lastLeftOut = 0;
/** One log line (the engine's log, never the bot) when the folders left out of the write roots because this engine can't open them change in number. */
function sayLeftOut(n: number): void {
  if (n === lastLeftOut) return;
  lastLeftOut = n;
  console.error(`[fence] ${n} folder(s) this engine can't open left out of a bot command's write roots (another user's, or mode 000)`);
}

/** The last line `sayChange` wrote for each kind and home: a line is written when it changes, not at every draw. At most
 *  `SAID_MAX` kept (the oldest goes first), so homes drawn alternately each say a change once. */
const lastSaid = new Map<string, string>();
const SAID_MAX = 64;
/** One log line (the engine's log, never the bot) about what the draw did with the home's entries, written when it changes. */
function sayChange(kind: string, scope: string, line: string): void {
  const key = `${kind}\0${scope}`;
  if (lastSaid.get(key) === line) return;
  lastSaid.delete(key);
  lastSaid.set(key, line);
  if (lastSaid.size > SAID_MAX) lastSaid.delete(lastSaid.keys().next().value!);
  console.error(`[fence] ${line}`);
}
const MAX_NAMES = 30;
const namesOf = (names: readonly string[]): string => `${names.slice(0, MAX_NAMES).join(", ")}${names.length > MAX_NAMES ? `, and ${names.length - MAX_NAMES} more` : ""}`;

/** Whether this process can open `path` (a folder, not followed through a link) for reading: false only when it is refused
 *  (EACCES, EPERM); a file, a path gone since it was listed, or any other answer is left to the runtime as before. */
export const realOpenable = (path: string): boolean => {
  try { closeSync(openSync(path, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)); return true; }
  catch (e) { const code = (e as NodeJS.ErrnoException).code; return code !== "EACCES" && code !== "EPERM"; }
};

/** The environment a bot's Bash runs with beside these settings: `GIT_TEMPLATE_DIR` at MOSS's empty template, so
 *  `git init` and `git clone` in a scratch folder work with every `.git/hooks` write-denied (they copy no hooks). */
export function sandboxEnvOf(mossHome: string): Record<string, string> {
  const template = gitTemplateDir(mossHome);
  try { mkdirSync(template, { recursive: true, mode: 0o700 }); } catch { /* git then finds no template: it copies nothing either */ }
  return { GIT_TEMPLATE_DIR: template };
}

/** The name written-denied inside each kept folder: the runtime's ancestor fence then holds the folder's own entry. */
export const KEPT_FOLDER_PIN = ".moss-kept-folder";

const realList = (dir: string): readonly string[] => {
  try { return readdirSync(dir); } catch { return []; }
};

/** A held LINK (a hop of a stow chain, a folder link such as `~/.config/git`) held under its own name for the runtime. The runtime resolves a
 *  plain deny before it judges it, which would turn a link's deny into its target's (and leave the link free to be removed and pointed
 *  elsewhere: #392's review); only a glob's fixed folder is resolved, so the link is written as its folder and its own name with the last
 *  character a `?` (a sibling of the same length is held too: it fails closed). The same form the code sessions' `persistenceLinkHolds` use. */
export function linkHoldGlob(link: string): string {
  const chars = Array.from(posix.basename(link));
  const last = chars.pop() ?? "";
  // The fixed part is matched literally: a glob character in it (`foo[1]x`) would otherwise match other names and
  // miss the link, so each one becomes `?` (one character: broader by that character, never narrower). The cut is by
  // code point, never a lone surrogate; a final character that is more than one byte (or UTF-16 unit) is replaced by
  // `*` instead of `?`, since a single `?` need not span it in every matcher: broader, and still holds the link.
  const fixed = chars.map((c) => (/[*?[\]{}\\]/.test(c) ? "?" : c)).join("");
  const wide = Buffer.byteLength(last) > 1 ? "*" : "?";
  return posix.join(posix.dirname(link), `${fixed}${wide}`);
}

/** `dir`'s entries when it is one of the folders a bot can fill: the recorded ones that are there as folders (`scratch/<bot>`
 *  and `_`; `scratch/_/<session>`; `bots/<bot>`); any other folder as it is listed. */
function recordedList(home: string, real: (dir: string) => readonly string[]): (dir: string) => readonly string[] {
  const scratch = posix.join(home, "scratch");
  return (dir) => {
    if (dir === scratch) {
      const n = recordedNames();
      return [...(isPlainFolder(posix.join(scratch, "_")) ? ["_"] : []), ...n.bots.filter((b) => isPlainFolder(posix.join(scratch, b)))];
    }
    if (dir === posix.join(scratch, "_")) return recordedNames().sessions.filter((x) => isPlainFolder(posix.join(scratch, "_", x)));
    if (dir === posix.join(home, "bots")) return recordedNames().bots.filter((b) => isPlainFolder(posix.join(home, "bots", b)));
    return real(dir);
  };
}

/** The agent runtime's own Seatbelt profile folder: macOS, `/private/tmp/sandbox-profiles-<mkdtemp's six characters>`, made at a
 *  Worker's first sandboxed command and removed when it exits (clover-sdk `packages/runtime/src/sandbox/spawn.ts`, `seatbeltProfileDir`).
 *  The runtime write-denies it for every sandboxed command itself (the same file, the `denyWritePaths` of each profile it draws), so
 *  leaving it out of a bot's write roots narrows nothing. Written out as a root it would make every new Worker's folder a change of
 *  the settings and so a reopen of the bot's runtime. Only that folder, only directly under that root. */
const RUNTIME_PROFILE_PARENT = "/private/tmp";
const RUNTIME_PROFILE_NAME = /^sandbox-profiles-[A-Za-z0-9]{6}$/;
function isRuntimeProfileFolder(entry: string, same: (a: string, b: string) => boolean): boolean {
  return RUNTIME_PROFILE_NAME.test(posix.basename(entry)) && same(posix.dirname(entry), RUNTIME_PROFILE_PARENT);
}

/** The policy as the runtime's sandbox settings: literal paths and the policy's globs, no allow inside any deny. */
export function sandboxSettingsOf(policy: SandboxPolicy, home: string, o: SandboxSettingsOptions = {}): SandboxSettingsConfig {
  return blocking("bot sandbox: MOSS home settings", () => settingsOfPolicy(policy, home, o));
}

function settingsOfPolicy(policy: SandboxPolicy, home: string, o: SandboxSettingsOptions): SandboxSettingsConfig {
  const p = o.windows ? win32 : posix;
  // Linux, once the engine has set its records (`mount/entry-records.ts`): the folders a bot can fill (`scratch/`, `scratch/_/`,
  // `bots/`) are never listed. The engine is the only maker of their entries and knows them, so what is kept, held or denied
  // by entry is drawn from its records (one `lstat` per record, none per entry on the disk): a bot that makes a few hundred
  // thousand entries changes nothing in another session's settings or the time to draw them.
  const fromRecords = !o.windows && haveEntryRecords() && (o.fromRecords ?? (o.list === undefined && process.platform === "linux"));
  // The default readers of the disk count what they read, one integer add each (never a timed step per entry: the time is taken by the
  // step around the loop that calls them, below); a test's own are left as given.
  const listed = (dir: string): readonly string[] => { count("bot sandbox: folders listed"); return realList(dir); };
  const list = fromRecords ? recordedList(home, o.list ?? listed) : (o.list ?? listed);
  const plain = o.plain ?? ((path: string) => { count("bot sandbox: entries checked plain"); return realPlain(path); });
  const file = o.file ?? ((path: string) => { count("bot sandbox: entries checked as file"); return realNonFolder(path); });
  // Linux only: its runtime opens each write root to bind it (bubblewrap), and refuses the whole command over one it can't open.
  // macOS draws Seatbelt rules by path and opens nothing (a home's `~/.Trash` without Full Disk Access stays a root there), and
  // Windows has its own leg.
  const openable = o.openable ?? (o.windows || process.platform !== "linux" ? () => true : realOpenable);
  let leftOut = 0;
  // The one comparison (fold.ts's `pathKey`, lane WS8): on Windows `/` and `\` both, a device prefix and `..` taken,
  // names as NTFS opens them; before, a `/` spelling of a path under a kept or denied folder looked outside it.
  const keyOs: Os = o.windows ? "windows" : o.fromRecords === true ? "linux" : process.platform === "darwin" ? "macos" : "linux";
  const same = (a: string, b: string) => pathKey(a, keyOs) === pathKey(b, keyOs);
  const inside = (a: string, root: string) => pathWithin(a, root, keyOs);
  const isPattern = (d: string) => d.includes("*");
  const runtimeFolders = o.runtimeFolders ?? (!o.windows && process.platform === "linux");
  /** A folder's entries for a deny by entry: inside the MOSS home on Linux, its `.moss` always among them. */
  const entries = (dir: string): readonly string[] => { const names = list(dir); return runtimeFolders && inside(dir, home) && !names.includes(".moss") ? [...names, ".moss"] : names; };
  const open = policy.botAccess;
  const outputs = p.join(home, "outputs");

  // The folders kept for writing and for reading.
  // A bot's workshop (`ownPlugins`, the plugins it built) is kept like its scratch: written inside, the folder itself held
  // by its pin, and every `.git` in it held by the run-later denies under each root.
  // The instructions rule (lane BT, `ownInstructions`): the bot's own and its made bots' instructions folders, kept
  // like its memory, so its own Bash (and its Write and Edit) writes inside them: that is the rule. The fenced-process
  // profiles don't carry the field, so there (only there) the folders stay denied.
  const ownRw = [policy.ownOutputs, policy.ownScratch, policy.ownRoutines, policy.ownPluginData, policy.ownMemory, ...(policy.ownPlugins ?? []), ...(policy.ownInstructions ?? [])].filter((x): x is string => x !== undefined);
  // The drop: the plugins folder itself kept for writing (a new folder made there; its own entry held by its pin),
  // and every entry already there that isn't one of this bot's own plugins denied by name.
  if (policy.pluginDrop !== undefined) ownRw.push(policy.pluginDrop);
  const dropDenies = policy.pluginDrop === undefined ? [] : entries(policy.pluginDrop)
    .map((name) => p.join(policy.pluginDrop!, name))
    .filter((e) => !(policy.ownPlugins ?? []).some((own) => same(own, e)));
  const writeKeep = [...ownRw];
  if (open !== undefined) {
    // Each one plain: a link (an old one, or one a run made) would be real-pathed to its target by the runtime. And a
    // folder: a file among them (a Finder `.DS_Store` in `scratch/`) is no bot's scratch, and a pin under it would
    // never resolve.
    // Every BOT's scratch folder, and never `_`: `scratch/_/<id>` is a session without a bot's (MOSS Code's sockets and working files), written
    // only by that session.
    blocking("bot sandbox: kept folders of bots", () => {
      for (const x of list(open.scratch)) { if (x === "_") continue; const k = p.join(open.scratch, x); if (plain(k) && !file(k)) writeKeep.push(k); }
      for (const x of list(open.bots)) { const k = p.join(open.bots, x, "memory"); if (plain(k) && !file(k)) writeKeep.push(k); }
    });
  }
  const readKeep = open !== undefined ? [home] : [...ownRw, ...(policy.ownBot === undefined ? [] : [policy.ownBot])];

  /** `root`'s entries minus the way to each kept folder, walked level by level; `outputs/` as `whole` says. */
  const except = (root: string, keep: readonly string[], outputsWhole: boolean | null): string[] => {
    if (keep.some((k) => inside(root, k))) return []; // the root itself is kept
    const toward = keep.filter((k) => inside(k, root));
    if (toward.length === 0) return [root];
    // The other sessions' outputs folders are never listed: denied whole (reads), or left to the allow list (writes).
    if (outputsWhole !== null && same(root, outputs)) return outputsWhole ? [root] : [];
    const out: string[] = [];
    for (const name of entries(root)) {
      const e = p.join(root, name);
      if (toward.some((k) => inside(k, e))) out.push(...except(e, toward, outputsWhole));
      else out.push(e);
    }
    return out;
  };

  /** Whether a policy glob would cover a kept folder (`bots/*\/memory` for a runner that keeps a memory). */
  const globCovers = (glob: string, keep: string): boolean => {
    // By key (lane WS8): a `/` spelling on Windows was one segment before.
    const g = pathKey(glob, keyOs).split("/").filter((s) => s !== "");
    const k = pathKey(keep, keyOs).split("/").filter((s) => s !== "");
    return g.length <= k.length && g.every((seg, i) => segmentMatches(k[i]!, seg, o.windows ? "windows" : "macos"));
  };

  // The named fenced items, by name whether they are there or not.
  // `run/` whole (read and write); the engine's folder of picture and PDF copies (lane XC) whole too: a session's own
  // copies are allowed inside that deny for that session's runtime alone (`withOwnRemoteReads`, the driver).
  const named = [...BOT_READ_DENIED.filter((segs) => !segs.some(isPattern)).map((segs) => p.join(home, ...segs)), p.join(home, "run"), p.join(home, REMOTE_READS)];

  /** The policy's denies plus the named items; the home's own deny written out; a deny holding a kept folder written
   *  out the same way; one strictly inside a kept folder kept as it is (a deny wins). */
  const denies = (list0: readonly string[], keep: readonly string[], outputsWhole: boolean): string[] => {
    const out: string[] = [];
    for (const d of [...list0, ...named]) {
      if (same(d, home)) { out.push(...except(home, keep, outputsWhole)); continue; }
      if (isPattern(d)) { if (!keep.some((k) => globCovers(d, k))) out.push(d); continue; }
      if (keep.some((k) => inside(k, d) && !same(k, d))) { out.push(...except(d, keep, outputsWhole)); continue; }
      if (keep.some((k) => same(k, d))) continue;
      out.push(d);
    }
    return out;
  };

  // Writes: the allow list with the home taken out of every root that holds it; the kept folders by name.
  // A root written out entry by entry (the user's home): only plain entries, never a link or one whose real path is
  // elsewhere (the runtime real-paths each root: a link to `/` would open the disk, one to the MOSS home the home),
  // and each held like a kept folder, so a run can't swap it for a link that the next run's root would follow.
  const allowWrite: string[] = [];
  const listedRoots: string[] = [];
  const notDrawn: string[] = [];
  blocking("bot sandbox: home entries drawn", () => {
    for (const a of policy.allowWrite) {
      if (inside(home, a)) {
        // A folder this process can't open (another user's, mode 000) is left out: nothing could be written in it, and the runtime
        // would refuse every command over a root it can't open.
        for (const e of except(a, [home], null)) {
          if (inside(e, home) || (o.neverRoots?.includes(p.basename(e)) === true && same(p.dirname(e), a))) continue;
          if (!plain(e)) { notDrawn.push(`${p.basename(e)} (a link, or its real path is elsewhere)`); continue; }
          if (!o.windows && isRuntimeProfileFolder(e, same) && !file(e)) continue;
          if (!openable(e)) { leftOut++; notDrawn.push(`${p.basename(e)} (cannot be opened)`); continue; }
          allowWrite.push(e); listedRoots.push(e);
        }
      } else if (!inside(a, home) || writeKeep.some((k) => inside(a, k))) allowWrite.push(a);
    }
  });
  allowWrite.push(...writeKeep);
  sayLeftOut(leftOut);
  // Which of a root's entries were written out and which were not (names only): said when it changes, so a home entry that
  // comes and goes between two draws shows, with the reason when the draw itself left it out.
  if (listedRoots.length > 0 || notDrawn.length > 0) {
    sayChange("home entries", home, `a bot's write roots listed from a root: ${listedRoots.length} drawn (${namesOf(listedRoots.map((r) => p.basename(r)))}); left out: ${notDrawn.length === 0 ? "none" : namesOf(notDrawn)}`);
  }
  // Under the roots as drawn, never a root the home was written out of: a pattern under the whole home would have
  // Linux's runtime walk all of it at every command (past its budget, so every root inside the home, the bot's own
  // scratch too, would be left unwritable: lane XC, the 0.0.89 e2e). The home's entries are roots of their own here.
  const listedKeys = new Set(listedRoots.map((l) => pathKey(l, keyOs))); // `same`, each key worked out once
  const drawn = [...allowWrite.filter((a) => !listedKeys.has(pathKey(a, keyOs))), ...listedRoots];
  const hookRoots = [...drawn, ...writeKeep.filter((k) => !drawn.some((a) => inside(k, a)))];
  // The runtime renders a glob deny recursively (the folder and all under it). Under folders only: a root that is a file
  // (one the home's entries listed) holds nothing, and a name under it would never resolve.
  // Every `.git/hooks` under a root, by name: unless the caller draws `.git` by the level (a bot's shell: `botSandboxSettings`, ruled 2026-12-15), which holds
  // the hooks of a repository that was there and nothing of one the command makes (`git init` copies its sample hooks into the new one).
  // (The step is named and counted either way: the draw's table of named steps lists it, with no work when it holds none.)
  const hooks = blocking("bot sandbox: hook folders", () => (o.gitHooks === false ? [] : [...new Set(hookRoots)].filter((r) => !file(r)).map((r) => `${r}${p.sep}**${p.sep}*.git${p.sep}hooks`)));
  const pins = blocking("bot sandbox: kept folder pins", () => [...writeKeep.filter((k) => !same(k, home)), ...listedRoots].filter((k) => !file(k)).map((k) => p.join(k, KEPT_FOLDER_PIN)));

  // Lane XC's live folders (the security review's condition 2): every scratch folder's `home/` and the mount points in
  // it are made by the engine alone. No command or file tool of ANY caller writes there, the session's own included,
  // so none can swap or rename them (a renamed `home/` would carry a live mount with it); and on macOS, where a live
  // folder is a mount the whole person's account sees, every caller is denied READS of each scratch's `home/` too, a
  // session's own then left out of its read denies (condition 24, below). Windows' boundary is the volume's DACL.
  const mountHomes = mountHomeDenies(home, keyOs);
  // And each scratch's `home/` there now by its literal path too (a plain path's deny is the folder itself and all
  // under it in every renderer: renaming `home/` away is a write to it), the session's own whether made yet or not; the
  // patterns above take the ones made later.
  const scratchRoot = p.join(home, "scratch");
  const mountHomeLiterals = o.windows || mountHomes.length === 0 ? [] : blocking("bot sandbox: live folder literals", () => [...new Set([
    // Folders only (a Finder `.DS_Store` among them is no scratch folder: a name under a file never resolves). From the
    // records (`fromRecords`) the entries' `home/` are in `mountHomes` already, one literal each.
    ...(open === undefined || fromRecords ? [] : list(scratchRoot).filter((x) => x !== "_" && !file(p.join(scratchRoot, x))).map((x) => p.join(scratchRoot, x, "home"))),
    ...(open === undefined || fromRecords || file(p.join(scratchRoot, "_")) ? [] : list(p.join(scratchRoot, "_")).filter((x) => !file(p.join(scratchRoot, "_", x))).map((x) => p.join(scratchRoot, "_", x, "home"))),
    ...(policy.ownScratch === undefined ? [] : [p.join(policy.ownScratch, "home")]),
  ])]);

  // CONDITION 24 (reads on macOS; the coordinator's ruling): the session's OWN scratch `home/` is readable STATICALLY,
  // live or not (no lag for the shell or the file tools). Safe because it stays WRITE-denied to every caller at all
  // times: nothing a bot made can be in it, only the folders the engine made and what the bot's own mounts show (which
  // the HOLDER decides, by the grant). Shared: one mount per scratch folder, so every session of the bot reads it.
  // How: the own `home/` is simply not read-denied. The runtime's `allowRead` can't re-open it (an allow counts only
  // STRICTLY inside a plain deny, and every pattern deny is rendered after the allows, so the pattern matching the own
  // `home/` would close it again whatever was allowed). So the one pattern of this MOSS home that would match the own
  // `home/` (`scratch/*/home` for a bot's scratch, `scratch/_/*/home` for a botless session's) is left out of the READ
  // list, and every OTHER scratch's `home/` there is denied by its literal path instead; the other pattern, and every
  // other home's, stay whole. Writes keep every pattern and every literal, the own one included.
  // THE WINDOW (accepted for engine-7, a runtime item is listed): a scratch of the same kind made AFTER this draw (a bot
  // made, or a botless session started) is not read-denied to this session until its next draw (its next turn); its
  // writes stay denied.
  const ownHome = policy.ownScratch === undefined ? undefined : p.join(policy.ownScratch, "home");
  const ownPattern = keyOs !== "macos" || ownHome === undefined || mountHomes.length === 0 ? undefined : ownScratchPattern(home, policy.ownScratch!, keyOs);
  return {
    enabled: true,
    filesystem: {
      allowWrite: [...new Set(allowWrite)],
      denyWrite: [...new Set([...denies(policy.denyWrite, writeKeep, false), ...pins, ...hooks, ...dropDenies, ...(o.windows ? [] : (policy.holdLinks ?? []).map(linkHoldGlob)), ...mountHomes, ...mountHomeLiterals])],
      // Reads (macOS): every other scratch's `home/` by literal path, and the patterns but the one that would match the
      // own `home/`.
      denyRead: [...new Set([...denies(policy.denyRead, readKeep, true).filter((d) => d !== ownPattern), ...(keyOs === "macos" ? [...mountHomes.filter((g) => g !== ownPattern), ...mountHomeLiterals.filter((h) => h !== ownHome)] : [])])],
    },
  };
}

/** The pattern of `mossHome`'s that matches the scratch folder `ownScratch`'s `home/`: `scratch/_/*\/home` for a
 *  botless session's (`scratch/_/<id>`), `scratch/*\/home` for a bot's (`scratch/<bot>`). */
export function ownScratchPattern(mossHome: string, ownScratch: string, os: Os): string | undefined {
  const [bots, botless] = mountHomePatterns(mossHome, os);
  const rel = posix.relative(posix.join(mossHome, "scratch"), ownScratch);
  if (rel === "" || rel.startsWith("..")) return undefined;
  return rel.startsWith("_/") ? botless : bots;
}

export { mountHomePatterns };


/** A bot's Bash sandbox at its level (§9.1, the owner's ruling of November 10): at ask for risky actions (and below)
 *  its commands write only to its own folders and the temp folder, so one runs without asking; the user's home is a
 *  write root only at accept edits and fully automatic. What `RequestAccess` granted the conversation joins it (stage
 *  2): `grantedWrite` as more write roots. Under every root, whatever the level, the shell writes nothing that runs
 *  later outside the sandbox (`shellRunLaterDenies`), and reads none of the user's secret places (`SECRET_READ_PLACES`,
 *  the same list Read is refused by). It never carries a `network` key: the runtime then denies the whole network,
 *  unix sockets included (macOS `(deny network*)` under `(deny default)`; Linux `--unshare-net` and seccomp's refused
 *  `socket(AF_UNIX)`), so `core.sock`, the plugin host's sockets, the SSH agent, Docker and any launchd socket are out
 *  of reach at every level and whatever folder is granted.
 *
 *  The level is read when the sandbox is drawn, at each turn's start: a turn already running keeps the roots it
 *  started with until it ends (the runtime takes its sandbox only when it opens), so a lowered level reaches the shell
 *  at the next turn (accepted by the coordinator's ruling of November 11; backlog: reopen mid-turn on a level drop). */
/** What `botSandboxSettings` is given. */
export interface BotSandboxOptions {
  mossHome: string; userHome: string; level: Level | undefined; windows?: boolean;
  grantedWrite?: readonly string[];
  /** The session's own folders the runtime writes to whatever the settings say (its working folder, its bot's
   *  folder): they are roots like every other, and held the same. */
  ownFolders?: readonly string[];
  /** The folders on the user's PATH, read when the sandbox is drawn (`pathFolders`). */
  pathFolders?: readonly string[];
  /** A folder's entries, as `readdirSync` with types gives them (tests pass a fake; `ordinaryTopFolders`). */
  list?: (dir: string) => readonly { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }[];
  /** The OS whose settings are drawn (tests draw all three on one computer); otherwise `windows`, then this one's. */
  os?: Os;
  /** Tests: draw the folders a bot can fill from the engine's records on any OS (`SandboxSettingsOptions.fromRecords`). */
  fromRecords?: boolean;
  /** The held-link targets already worked out off the loop for this draw (`heldLinkTargetsAsync`, handed over by the
   *  caller that awaited the look): used as given, so the draw reads no link. Without it the draw looks itself. */
  heldLinks?: readonly string[];
}

/** The folders the agent runtime makes in a command's working folder while it runs on Linux, and takes away after (beside the project's `.moss`). Each is held whole
 *  under every root by its name (`PROJECT_WHOLE_DENIES`): a session that works in the person's home makes them there, and a bot's list stays the same. */
const RUNTIME_PROJECT_FOLDERS: readonly string[] = [".vscode", ".idea", ".claude"];

/** The write roots a draw is made over, and what its look for repositories is given: the one computation the draw and the
 *  look off the loop (`botSandboxLookOffLoop`) share, so the look made ahead is the one the draw asks for. */
function drawnRoots(policy: SandboxPolicy, o: BotSandboxOptions) {
  const wide = o.level === "accept-edits" || o.level === "automatic";
  const os: Os = o.os ?? (o.windows ? "windows" : process.platform === "darwin" ? "macos" : "linux");
  // The one comparison (lane WS8): separators, a trailing one, a device prefix and `..` included, not case alone.
  const fold = (s: string) => pathKey(s, os);
  // A root whose path has a control character is never drawn (a newline would be written raw into the profile).
  const drawable = (r: string) => !CONTROL.test(r);
  // At accept edits the home is written out as its ordinary top-level folders (the coordinator's ruling on stage 2):
  // never `~/Library`, a dot-folder, the home's own files or the folder holding the MOSS home's way. Fully automatic
  // keeps the whole home.
  const homeAt = (a: string) => fold(a) === fold(o.userHome);
  const levelWrite = (o.level === "automatic" ? policy.allowWrite
    : wide ? policy.allowWrite.flatMap((a) => (homeAt(a) ? blocking("bot sandbox: ordinary top folders", () => ordinaryTopFolders(o.userHome, { os, mossHome: o.mossHome, pathFolders: o.pathFolders ?? [], list: o.list })) : [a]))
    : policy.allowWrite.filter((a) => !homeAt(a))).filter(drawable);
  const granted = (o.grantedWrite ?? []).filter(drawable);
  const allowWrite = [...levelWrite, ...granted.filter((g) => !levelWrite.some((a) => fold(a) === fold(g)))];
  const { network: _never, ...out } = sandboxSettingsOf({ ...policy, allowWrite }, o.mossHome, { ...(o.windows ? { windows: true } : {}), runtimeFolders: os === "linux", ...(os === "linux" ? { neverRoots: RUNTIME_PROJECT_FOLDERS } : {}), ...(o.level === undefined ? {} : { gitHooks: false }), ...(o.fromRecords === undefined ? {} : { fromRecords: o.fromRecords }) });
  const own = (o.ownFolders ?? []).filter(drawable);
  const roots = [...new Set([...(out.filesystem?.allowWrite ?? []), ...granted, ...own])];
  return { os, fold, drawable, granted, out, roots };
}

/** The look `shellRunLaterDenies` makes for a draw's roots: its roots (the folders only) and its options. */
function runLaterLookOf(roots: readonly string[], o: { userHome: string; mossHome: string; os: Os; ownBudgetRoots: readonly string[]; level: Level | undefined }): { roots: string[]; o: ConfigNamedOptions } {
  return {
    roots: roots.filter((r) => { count("bot sandbox: entries checked as file"); return !realNonFolder(r); }),
    o: { userHome: o.userHome, mossHome: o.mossHome, os: o.os, ownBudgetRoots: o.ownBudgetRoots, git: gitModeOf(o.level) },
  };
}

/** The look for repositories a draw at these options will ask for, made now off the event loop and kept for that draw
 *  (`runLaterLookOffLoop`): an async caller awaits it before a synchronous draw, which then finds it and walks nothing.
 *  It also works out the draw's held-link targets off the loop (`heldLinkTargetsAsync`, for the draw's own roots and
 *  held names) and hands them back: the caller passes that value into the draw (`heldLinks`), once, so the draw reads
 *  no link and denies exactly what the look computed. */
export async function botSandboxLookOffLoop(policy: SandboxPolicy, o: BotSandboxOptions): Promise<string[]> {
  const { os, granted, roots } = drawnRoots(policy, o);
  const look = runLaterLookOf(roots, { userHome: o.userHome, mossHome: o.mossHome, os, ownBudgetRoots: granted, level: o.level });
  await runLaterLookOffLoop(look.roots, look.o);
  return heldLinkTargetsAsync(look.roots, runLaterNamesOf(look.roots, look.o), { userHome: o.userHome, os, mossHome: o.mossHome });
}

/** The held names `shellRunLaterDenies` draws for `roots` at `o` (its git holding by the look's completeness, read from
 *  the look kept for these roots): the names an off-the-loop held-links look is given, so it is the draw's own list. */
function runLaterNamesOf(roots: readonly string[], o: ConfigNamedOptions): string[] {
  const scan = configNamed(roots, o);
  return heldNames({ git: o.git === "whole" || (o.git === "hooks-config" && !scan.complete) });
}

export function botSandboxSettings(policy: SandboxPolicy, o: BotSandboxOptions): SandboxSettingsConfig {
  const { os, fold, drawable, granted, out, roots } = drawnRoots(policy, o);
  // The secret places are never changed either (a Write or an Edit there is refused the same way), nor read.
  // (A secret place with a condition reads its file: NuGet's config.)
  const secrets = blocking("bot sandbox: secret places", () => [...secretReadPlaces(os, o.userHome).map((p) => p.path),
    // NuGet's lowercase user-config spellings, a file of their own on Linux only (contracts/fence.ts).
    ...(os === "linux" ? NUGET_LOWERCASE_SPELLINGS.map((rel) => posix.join(o.userHome, ...rel.split("/"))) : [])]);
  // What's held under each root, under the folders only (a root that is a file holds nothing: `realNonFolder`).
  // Every OTHER MOSS home on this account is held whole too (the other profile's, the homes MOSS was renamed from, the ones other engines recorded): a start-up
  // file or a plugin written there is loaded by that engine, outside this sandbox (`shellRunLaterDenies`' `.moss` is a name under a root, never a root itself).
  const otherMossHomes = blocking("bot sandbox: other MOSS homes", () => [...new Set([...deniedMossHomes(o.mossHome), ...defaultMossHomeSpellings(o.userHome), ...renamedFromHomes(o.userHome)])].filter((h) => fold(h) !== fold(o.mossHome) && realOrSelf(h) !== realOrSelf(o.mossHome) && drawable(h)));
  const runLater = [...blocking("bot sandbox: run-later denies", () => shellRunLaterDenies(runLaterLookOf(roots, { userHome: o.userHome, mossHome: o.mossHome, os, ownBudgetRoots: granted, level: o.level }).roots, { userHome: o.userHome, mossHome: o.mossHome, os, pathFolders: o.pathFolders ?? [], ownBudgetRoots: granted, ...(o.level === undefined ? {} : { level: o.level }), ...(o.heldLinks === undefined ? {} : { heldLinks: o.heldLinks }) })), ...otherMossHomes, ...secrets];
  // Fail closed: a root a deny would cover is left out (a deny wins inside the runtime, so it would write nothing
  // there anyway; leaving it out says so). None is, for the folders MOSS draws (sandbox-settings.test's invariant).
  // Windows (lane PW, run 46661513296's missing note): a root that IS one of the PATH folders stays in the list here, so
  // the Windows leg drops it itself (`windowsRoots`' `onPath`) and tells the command why (`onPathNote`); its deny stays.
  const coverDenies = o.windows ? runLater.filter((d) => !(o.pathFolders ?? []).some((f) => fold(f) === fold(d))) : runLater;
  const covered = blocking("bot sandbox: roots against denies", () => {
    const coveredBy = denyMatcher(coverDenies, os); // `rootCovered`, the denies compiled once for every root
    const kept: string[] = [];
    const dropped: string[] = [];
    const scope = `${o.userHome}\0${o.mossHome}`;
    for (const r of out.filesystem?.allowWrite ?? []) {
      if (holdsFolded(r, o.mossHome, os)) { dropped.push(`${r} (it holds the MOSS home)`); continue; }
      if (!coveredBy(r)) { kept.push(r); continue; }
      // Only a root that is dropped looks for which deny covered it (a few roots, once per change).
      dropped.push(`${r} (covered by ${coverDenies.find((d) => denyMatcher([d], os)(r)) ?? "a deny"})`);
    }
    if (dropped.length > 0) sayChange("roots against denies", scope, `a bot's write roots left out because a deny covers them: ${namesOf(dropped)}`);
    else if (lastSaid.has(`roots against denies\0${scope}`)) sayChange("roots against denies", scope, "a bot's write roots left out because a deny covers them: none");
    return kept;
  });
  // Linux: every root is handed; the agent runtime (0.0.90) drops, for that command, the ones its walk can't finish,
  // largest first, and says so (the owner's ruling, 2026-11-27: the whole home stays the shell's reach at fully
  // automatic, the largest may drop per command, the bot is told: driver.ts `droppedRootsNote`).
  return {
    ...out,
    filesystem: {
      ...out.filesystem,
      allowWrite: covered,
      denyWrite: [...new Set([...(out.filesystem?.denyWrite ?? []), ...runLater])],
      denyRead: [...new Set([...(out.filesystem?.denyRead ?? []), ...secrets])],
      // `.git/config` is held by the level (`shellRunLaterDenies`, ruled 2026-12-15: a repository the command makes is its own), so the runtime's own
      // hold on every one under the working folder, which stopped each `git init` and `git clone` there, steps back. With no level both hold.
      ...(o.level === undefined ? {} : { allowGitConfig: true }),
    },
  };
}

/** A path's real spelling, or itself where it can't be read (a home reached through a link: macOS's /var → /private/var). */
function realOrSelf(p: string): string {
  count("bot sandbox: paths resolved"); // a count only: its time is in "other MOSS homes"
  try { return realpathSync.native(p); } catch { return p; }
}

/** Control characters: never in a drawn root or a granted folder. */
export const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A name as a glob segment that matches it in any letter case (`[gG][iI][tT]`), on the file systems that open a name
 *  in any case (APFS, NTFS): a `.GIT` folder is git's `.git` there. The runtime passes a closed `[…]` through to its
 *  regex as a class. Elsewhere, the name as it is. A `*` stays a wildcard. */
export function anyCase(name: string, os: Os): string {
  if (os === "linux") return name;
  return name.replace(/[A-Za-z]/g, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);
}

/** The run-later names held under every root, from the fence's shared project lists (`PROJECT_WHOLE_DENIES`,
 *  `PROJECT_DENIES`, the plugin fence's for a project folder): denied whole wherever they sit, so none is made,
 *  written, renamed or removed. `.git` goes as `*.git` (a working tree's `.git` folder or file, and a bare repository
 *  by its name); `.moss` per root (`shellRunLaterDenies`), since the MOSS home is one. */
export function heldNames(o: { git?: boolean } = {}): string[] {
  const whole = PROJECT_WHOLE_DENIES.filter((n) => n !== ".git" && n !== ".moss");
  return [...new Set([...(o.git === false ? [] : ["*.git"]), ...whole, ...PROJECT_DENIES, "*.app"])];
}

/** The user's `bin` folders a shell finds commands in besides the user's PATH (the fixed system ones are
 *  `FIXED_PATH_FOLDERS`, approvals/held-folders.ts). Under the user's home, relative. The one list lives in
 *  contracts/fence.ts (`HOME_PATH_FOLDERS`), shared with the fence's run-later list. */
const FIXED_HOME_PATH_FOLDERS = HOME_PATH_FOLDERS;

/** The user's ordinary top-level folders: the shell's write roots at accept edits in place of the home (the
 *  coordinator's ruling on stage 2: Desktop, Documents, Downloads, Movies, Music, Pictures, Public, and any other plain
 *  top-level folder such as a Projects folder). Never a dot-folder, `~/Library`, `~/Applications`, Windows' `AppData`,
 *  a link, a file, a folder that holds the MOSS home, or one the path classes don't call ordinary (a folder on the
 *  PATH, such as `~/bin`). */
export function ordinaryTopFolders(userHome: string, o: {
  os: Os; mossHome: string; pathFolders: readonly string[];
  list?: (dir: string) => readonly { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }[];
}): string[] {
  const p = o.os === "windows" ? win32 : posix;
  let entries: readonly { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }[];
  try { entries = (o.list ?? ((d: string) => readdirSync(d, { withFileTypes: true })))(userHome); } catch { return []; }
  const never = new Set(["library", "applications", "appdata"]);
  const out: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith(".") || never.has(e.name.toLowerCase())) continue;
    const at = p.join(userHome, e.name);
    if (CONTROL.test(at) || isInsideOrSame(o.mossHome, at, o.os)) continue;
    if (pathClass(p.join(at, "x"), { home: userHome, os: o.os, mossHome: o.mossHome, pathFolders: o.pathFolders }) !== "ordinary") continue;
    out.push(at);
  }
  return out.sort();
}

/** Whether `path` (absolute) is one of the run-later places `shellRunLaterDenies` holds BY NAME, wherever it sits and
 *  whatever the session's roots are: a held name (`.git`, `*.git`, `.vscode`, `.mcp.json`, a shell's start file, a
 *  credential file, `*.app`…), or a `.moss` outside the MOSS home, as a path segment (or run of segments) at any
 *  depth and in any letter case; or inside a fixed PATH folder. A bot's file write there is refused before
 *  any card (bot-check's `runsLater`): at the narrow levels a project outside the roots has none of these in the
 *  sandbox's `denyWrite` (on Linux none of the names; `.moss` nowhere), yet a card's yes would write a run-later file.
 *  Inside the MOSS home it is false: the fence holds that. The home is matched in the spelling it is given in and
 *  in its real one (a home reached through a link: macOS's /var → /private/var, a linked volume), so a bot's write to
 *  its scratch named either way isn't read as a project's `.moss`; the path itself is only ever taken as given (a
 *  `.moss` that is a link into the home is still held). */
export function runLaterByName(path: string, o: { userHome: string; mossHome: string; os: Os; spell?: (path: string) => string }): boolean {
  const p = o.os === "windows" ? win32 : posix;
  // Lane WS8: on Windows the path is judged in its own spelling AND in the disk's long one (`diskSpelling`: 8.3 short
  // names expanded, no link followed), and so is the home: a bot's write to an installed plugin's file named through the
  // runner's `C:\Users\RUNNER~1\…` is inside the home given long, and `MCPJSO~1.JSO` is a held `.mcp.json`.
  const spell = o.spell ?? ((x: string) => (o.os === "windows" ? diskSpelling(x) : x));
  const forms = [...new Set([path, spell(path)])];
  const realHome = (() => { try { return realpathSync.native(o.mossHome); } catch { return undefined; } })();
  const homes = [...new Set([o.mossHome, spell(o.mossHome), ...(realHome === undefined ? [] : [realHome])])];
  if (forms.some((f) => homes.some((h) => isInsideOrSame(f, h, o.os)))) return false;
  const runAt = (segs: readonly string[]) => (name: string) => {
    const want = name.split("/").filter((s) => s.length > 0);
    for (let i = 0; i + want.length <= segs.length; i++) if (want.every((w, j) => segmentMatches(segs[i + j]!, w, o.os))) return true;
    return false;
  };
  for (const f of forms) {
    const segs = f.split(/[\\/]+/).filter((s) => s.length > 0); // a backslash too, on every OS: only holds more
    if ([...heldNames(), ".moss"].some(runAt(segs))) return true;
  }
  const fixed = [...FIXED_PATH_FOLDERS, ...FIXED_HOME_PATH_FOLDERS.map((f) => p.join(o.userHome, ...f.split("/")))];
  return forms.some((f) => fixed.some((x) => isInsideOrSame(f, x, o.os)));
}

/** What the sandboxed shell never writes under any root (the adversarial review's blocker on 408d1c844 and the
 *  coordinator's ruling of November 11), so nothing it writes runs later outside the sandbox, when the user runs git,
 *  opens the folder in an editor, `cd`s into it or runs a command by name:
 *    * `.git` (a folder or a file) and `*.git` folders by the LEVEL (`o.level`; ruled 2026-12-15 on the owner's standing rule:
 *      function wins at fully automatic, cards below): at fully automatic nothing of one is held; below it only the `hooks` and
 *      the `config` of each repository found under the roots (a repository the command makes is not there at the draw), and every
 *      one whole, at any depth and in any letter case, where the look could not finish; with no level, every one whole, as before.
 *      Writing what is held is for the outside-the-sandbox card (stage 3);
 *    * the fence's project run-later names (`.vscode`, `.idea`, `.claude`, `.mcp.json`, `.envrc`, `.gitmodules`, the
 *      shells' start files, the credential files, `.ripgreprc`…), whole, at any depth; a project's `.moss` under
 *      each root but the MOSS home itself;
 *    * every `*.app` bundle, whole (its entry too, so it can't be renamed away and back);
 *    * the folders on the user's PATH and the fixed ones, by path;
 *    * what the repositories' configs under the roots name for hooks or include (`gitRunLaterPlaces`: `core.hooksPath`
 *      such as `.husky`), found when the sandbox is drawn.
 *  The names are globs from `/` (`/**\/<name>`): they hold under every root, the runtime's own (its temp folder, the
 *  working folder) included, and a rename of a parent changes nothing, as the glob matches wherever the name lands.
 *  On Linux the runtime holds a glob's matches that exist when a command starts, and puts away after it what a command
 *  made at a held place: a `.git` made fresh there is only taken away after the run (under every root alike: the home
 *  at the wider levels, a granted folder). */
export function shellRunLaterDenies(roots: readonly string[], o: { userHome: string; mossHome: string; os: Os; pathFolders: readonly string[]; ownBudgetRoots?: readonly string[]; level?: Level; heldLinks?: readonly string[] }): string[] {
  const p = o.os === "windows" ? win32 : posix;
  const sep = p.sep;
  // From `/`, one per name: on macOS Seatbelt matches a regex as each path is opened; on Linux the agent runtime walks a
  // pattern whose fixed part is `/` under the command's writable roots only (profile.ts `linuxSandboxListsFor`: every
  // deny regex is expanded under the roots, and a `/` prefix is never one of its own), so the walk stays at the roots
  // and holds the same names there. Written under each root instead, it was the same names once per root: 55 × 107
  // globs on a home of 100 top folders, each one expanded under every root (lane XC, the 0.0.89 e2e). Windows keeps
  // them under each root (its fence reads them as written).
  // With no root on Linux there is nothing to walk, so nothing to hold.
  const top = o.os === "windows" || (o.os === "linux" && roots.length === 0) ? undefined : "/";
  count("bot sandbox: run-later roots", roots.length); // the roots this draw's walks are handed (a number, never a path)
  const out: string[] = [];
  // `.git`, by the level the command runs at (ruled 2026-12-15 on the owner's standing rule: function wins at fully automatic,
  // cards below), the same under every root, this computer's or another's:
  //   * fully automatic: no hold on a `.git` (or a bare repository): init, clone, commit, branch, remote and `push -u` work;
  //   * below it: ordinary git works with no card (objects, refs, the index, logs, `HEAD`; a new repository); what git runs later
  //     is held where it IS at the draw: the `hooks` folder and the `config` of each repository found under the roots, so
  //     writing those in a repository that was there before the command still asks (the outside-the-sandbox card). A repository
  //     the command makes is not there at the draw, so its own `config` and `hooks` are the command's. Where the look couldn't
  //     go through everything (its budget, a config it couldn't read), every `.git` is held whole again, as before;
  //   * no level given: every `.git` whole, as before.
  const gitMode = gitModeOf(o.level);
  const scan = configNamed(roots, { userHome: o.userHome, mossHome: o.mossHome, os: o.os, ownBudgetRoots: o.ownBudgetRoots ?? [], git: gitMode });
  const names = heldNames({ git: gitMode === "whole" || (gitMode === "hooks-config" && !scan.complete) });
  if (top !== undefined) {
    for (const n of names) out.push(`${sep}**${sep}${n.split("/").map((seg) => anyCase(seg, o.os)).join(sep)}`);
  }
  blocking("bot sandbox: run-later names", () => {
    for (const root of roots) {
      if (top === undefined) for (const n of names) out.push(`${root}${sep}**${sep}${n.split("/").map((seg) => anyCase(seg, o.os)).join(sep)}`);
      // A project's `.moss`, whole under each root. No root holds the MOSS home (the home is written out around it,
      // and RequestAccess never grants a folder that holds it); one that did would be left out (`botSandboxSettings`).
      if (!isInsideOrSame(o.mossHome, root, o.os)) out.push(`${root}${sep}**${sep}${anyCase(".moss", o.os)}`);
    }
  });
  const pathFolders = [...o.pathFolders, ...FIXED_PATH_FOLDERS, ...FIXED_HOME_PATH_FOLDERS.map((f) => p.join(o.userHome, ...f.split("/")))];
  blocking("bot sandbox: PATH folders against roots", () => {
    for (const f of pathFolders) if (!CONTROL.test(f) && roots.some((r) => isInsideOrSame(f, r, o.os) || isInsideOrSame(r, f, o.os))) out.push(f);
  });
  out.push(...scan.places.filter((x) => !CONTROL.test(x)));
  // Handed over already worked out off the loop (`heldLinkTargetsAsync`): used as given, no link read here. Without a
  // hand-over the draw looks itself, as before.
  out.push(...(o.heldLinks === undefined ? blocking("bot sandbox: link chains", () => heldLinkTargets(roots, names, { userHome: o.userHome, os: o.os, mossHome: o.mossHome })) : o.heldLinks).filter((x) => !CONTROL.test(x)));
  return [...new Set(out)];
}

/** How many links one held name's chain follows at most (as the kernel's own limit for a path: 40). */
const LINK_HOPS_MAX = 40;

/**
 * The paths behind held names that are LINKS (a stow-managed home: `~/.zshrc` → `~/dotfiles/zshrc`), where they lie in
 * a write root. A deny by name holds the link itself; a write through it lands on what it resolves to (Seatbelt checks
 * the resolved path, bubblewrap mounts no link). So the chain is followed one hop at a time (each link read, and each
 * part of the path it names, so `~/dotfiles` being a link itself is seen), and denied in a write root are:
 *  - every LINK met on the way (`~/dotfiles` → `~/Dropbox/dotfiles`: replacing that link would point the held name
 *    elsewhere), and
 *  - the END, whether it exists or not (a dangling `~/.envrc` → `~/dotfiles/envrc` would otherwise let the bot make
 *    the file it names: the end is then the real path of its folder plus its last name).
 * Never a path that is, or holds, a write root, the bot's own folders or the MOSS home (`~/.vscode` → `~/Projects` would
 * make a whole root read-only): only the link itself is held then, by its name.
 * Looked up at the names' plain spelling directly in each root and in the user's home (where stow puts them; the home
 * needn't be a root for its link's target to be one), one `lstat` each. Not looked up (the stated gap): a name with a
 * wildcard or a folder in it (`~/.config/git`), and a link deeper than a root's top level. Windows' junctions as held
 * names are untested (a Windows fence test is lane WA's follow-up). Each lookup is a synchronous `lstat`, so a root on a
 * file system that doesn't answer holds the draw that long (no bound is possible there). `heldLinkTargetsAsync` gives
 * the same answer off the loop; a draw handed that answer (`heldLinks`) reads no link here.
 */
export function heldLinkTargets(roots: readonly string[], names: readonly string[], o: {
  userHome: string; os: Os; mossHome?: string;
  lstat?: (p: string) => { isSymbolicLink(): boolean } | undefined;
  readlink?: (p: string) => string | undefined;
  realpath?: (p: string) => string | undefined;
}): string[] {
  const p = o.os === "windows" ? win32 : posix;
  const lstat = o.lstat ?? ((x: string) => { count("bot sandbox: link lookups"); try { return lstatSync(x); } catch { return undefined; } });
  const readlink = o.readlink ?? ((x: string) => { try { return readlinkSync(x); } catch { return undefined; } });
  const realpath = o.realpath ?? ((x: string) => { count("bot sandbox: links resolved"); try { return realpathSync.native(x); } catch { return undefined; } });
  const plain = names.filter((n) => !/[*?[\]{}]/.test(n) && !n.includes("/") && !n.includes("\\"));
  const protectedPlaces = [...roots, ...(o.mossHome !== undefined ? [o.mossHome] : [])];
  // A path is denied only in a write root, and never one that is or holds a root, the bot's folders (roots) or the MOSS home.
  const deniable = (x: string) => roots.some((r) => isInsideOrSame(x, r, o.os)) && !protectedPlaces.some((r) => isInsideOrSame(r, x, o.os));
  const out: string[] = [];
  const dirs = [...new Set([...roots, o.userHome])];
  count("bot sandbox: link roots", dirs.length); // folders looked in, each for every plain held name (dirs × names lookups)
  for (const dir of dirs) {
    for (const n of plain) {
      const at = p.join(dir, n);
      if (lstat(at)?.isSymbolicLink() !== true) continue;
      const chain = linkChain(at, { p, lstat, readlink, realpath });
      for (const link of chain.links) if (link !== at && deniable(link)) out.push(link);
      if (chain.end !== undefined && chain.end !== at && deniable(chain.end)) out.push(chain.end);
    }
  }
  return [...new Set(out)];
}

/** The links a path meets as it resolves, one hop at a time (each part of the path, and each link's target in turn), and
 *  where it ends: the real path when it exists, else its existing folder's real path plus the rest; undefined past
 *  `LINK_HOPS_MAX` links (a loop). */
function linkChain(start: string, f: { p: typeof posix; lstat: (x: string) => { isSymbolicLink(): boolean } | undefined; readlink: (x: string) => string | undefined; realpath: (x: string) => string | undefined }): { links: string[]; end: string | undefined } {
  const { p } = f;
  const links: string[] = [];
  let parts = p.resolve(start).split(p.sep).filter(Boolean);
  let cur = p.parse(p.resolve(start)).root;
  let hops = 0;
  while (parts.length > 0) {
    const part = parts.shift()!;
    const next = p.join(cur, part);
    const st = f.lstat(next);
    if (st === undefined) {
      // Missing from here on: the real path of what exists, plus the rest (a dangling link's end).
      const base = f.realpath(cur) ?? cur;
      return { links, end: p.join(base, part, ...parts) };
    }
    if (!st.isSymbolicLink()) { cur = next; continue; }
    if (++hops > LINK_HOPS_MAX) return { links, end: undefined };
    links.push(next);
    const target = f.readlink(next);
    if (target === undefined) return { links, end: undefined };
    const resolved = p.resolve(cur, target);
    parts = [...resolved.split(p.sep).filter(Boolean), ...parts];
    cur = p.parse(resolved).root;
  }
  return { links, end: f.realpath(cur) ?? cur };
}

/** `heldLinkTargets` off the event loop (each disk call on node:fs/promises), step for step: the same plain names, the
 *  same folders looked in, the same chains in the same order and the same answers (a row holds the two to the same
 *  result). A draw handed this answer (`shellRunLaterDenies`' `heldLinks`, before its settings are built) reads no
 *  link. The synchronous twin stays for draws no off-the-loop look was made for. */
export async function heldLinkTargetsAsync(roots: readonly string[], names: readonly string[], o: {
  userHome: string; os: Os; mossHome?: string;
  lstat?: (p: string) => Promise<{ isSymbolicLink(): boolean } | undefined>;
  readlink?: (p: string) => Promise<string | undefined>;
  realpath?: (p: string) => Promise<string | undefined>;
}): Promise<string[]> {
  const p = o.os === "windows" ? win32 : posix;
  const lstat = o.lstat ?? ((x: string) => { count("bot sandbox: link lookups"); return lstatAsync(x).catch(() => undefined); });
  const readlink = o.readlink ?? ((x: string) => readlinkAsync(x).catch(() => undefined));
  const realpathNative = (realpathAsync as unknown as { native?: typeof realpathAsync }).native ?? realpathAsync;
  const realpath = o.realpath ?? ((x: string) => { count("bot sandbox: links resolved"); return realpathNative(x).catch(() => undefined); });
  const plain = names.filter((n) => !/[*?[\]{}]/.test(n) && !n.includes("/") && !n.includes("\\"));
  const protectedPlaces = [...roots, ...(o.mossHome !== undefined ? [o.mossHome] : [])];
  // A path is denied only in a write root, and never one that is or holds a root, the bot's folders (roots) or the MOSS home.
  const deniable = (x: string) => roots.some((r) => isInsideOrSame(x, r, o.os)) && !protectedPlaces.some((r) => isInsideOrSame(r, x, o.os));
  const out: string[] = [];
  const dirs = [...new Set([...roots, o.userHome])];
  count("bot sandbox: link roots", dirs.length); // folders looked in, each for every plain held name (dirs × names lookups)
  for (const dir of dirs) {
    for (const n of plain) {
      const at = p.join(dir, n);
      if ((await lstat(at))?.isSymbolicLink() !== true) continue;
      const chain = await linkChainAsync(at, { p, lstat, readlink, realpath });
      for (const link of chain.links) if (link !== at && deniable(link)) out.push(link);
      if (chain.end !== undefined && chain.end !== at && deniable(chain.end)) out.push(chain.end);
    }
  }
  return [...new Set(out)];
}

/** `linkChain` off the event loop, step for step. */
async function linkChainAsync(start: string, f: { p: typeof posix; lstat: (x: string) => Promise<{ isSymbolicLink(): boolean } | undefined>; readlink: (x: string) => Promise<string | undefined>; realpath: (x: string) => Promise<string | undefined> }): Promise<{ links: string[]; end: string | undefined }> {
  const { p } = f;
  const links: string[] = [];
  let parts = p.resolve(start).split(p.sep).filter(Boolean);
  let cur = p.parse(p.resolve(start)).root;
  let hops = 0;
  while (parts.length > 0) {
    const part = parts.shift()!;
    const next = p.join(cur, part);
    const st = await f.lstat(next);
    if (st === undefined) {
      // Missing from here on: the real path of what exists, plus the rest (a dangling link's end).
      const base = (await f.realpath(cur)) ?? cur;
      return { links, end: p.join(base, part, ...parts) };
    }
    if (!st.isSymbolicLink()) { cur = next; continue; }
    if (++hops > LINK_HOPS_MAX) return { links, end: undefined };
    links.push(next);
    const target = await f.readlink(next);
    if (target === undefined) return { links, end: undefined };
    const resolved = p.resolve(cur, target);
    parts = [...resolved.split(p.sep).filter(Boolean), ...parts];
    cur = p.parse(resolved).root;
  }
  return { links, end: (await f.realpath(cur)) ?? cur };
}

/** How many folders the look for repositories' configs walks under all the roots together, each time it runs. */
export const SCAN_BUDGET = 6_000;
/** How long a look is kept: the sandbox is drawn at each turn's start, and a file tool's call during a background
 *  command reads the roots again. */
const SCAN_TTL_MS = 10_000;
let scanCache: { key: string; at: number; places: string[]; complete: boolean } | undefined;

/** What `.git` the run-later denies hold at a level (see `shellRunLaterDenies`). */
function gitModeOf(level: Level | undefined): "whole" | "hooks-config" | "none" {
  return level === undefined ? "whole" : level === "automatic" ? "none" : "hooks-config";
}

type ConfigNamedOptions = { userHome: string; mossHome: string; os: Os; ownBudgetRoots: readonly string[]; git: "whole" | "hooks-config" | "none" };

function configNamedKey(roots: readonly string[], o: ConfigNamedOptions): string {
  // The live mounts' revision too: a mount made or gone changes what the scan may enter (fence/live-mounts.ts).
  const own = new Set(o.ownBudgetRoots);
  return `${o.os}\0${o.git}\0${o.userHome}\0${liveMounts.revision}\0${[...roots].sort().join("\0")}\0${[...own].sort().join("\0")}`;
}

/** A look made off the loop (`runLaterLookOffLoop`), by its key: when it started and ended, and what it found. */
interface HandedLook { startedAt: number; endedAt: number; places: string[]; complete: boolean }
const handedLooks = new Map<string, HandedLook>();
const looksUnderWay = new Map<string, Promise<HandedLook>>();
/** The looks kept by key (one per set of roots a draw asks for). */
const HANDED_MAX = 64;
/** A look made off the loop is the draw's that awaited it, as a look the draw made itself is, within this of its end. */
const HANDOFF_MS = 2_000;

/** The look for these roots made off the event loop (each disk call on node:fs/promises, the loop given turns), kept by
 *  its key for the draws that ask for it: within `SCAN_TTL_MS` of its start as a look the draw made itself is, and for the
 *  draw that awaited it, right after. One look per key is under way at a time. A live mount made or gone meanwhile changes
 *  the key: the look is made again once for the new one. */
export async function runLaterLookOffLoop(roots: readonly string[], o: ConfigNamedOptions): Promise<void> {
  const key = configNamedKey(roots, o);
  // A look for these roots kept young enough that the draw after this one takes it (within its time, less the hand-off
  // a draw may take to come): nothing to wait for. Half its time gone, the next one is made meanwhile.
  const at = keptLookAt(key);
  const age = at === undefined ? undefined : Date.now() - at;
  if (age !== undefined && age < SCAN_TTL_MS - HANDOFF_MS) {
    count("bot sandbox: repository look still fresh");
    if (age > SCAN_TTL_MS / 2 && !looksUnderWay.has(key)) void lookOffLoop(key, roots, o).catch(() => undefined);
    return;
  }
  await lookOffLoop(key, roots, o);
  const now = configNamedKey(roots, o);
  if (now !== key) await lookOffLoop(now, roots, o);
}

/** The look `shellRunLaterDenies` makes for these roots at these options, made now off the event loop
 *  (`runLaterLookOffLoop`): an async caller awaits it, and the synchronous draw right after finds it and walks nothing.
 *  It also hands back the draw's held-link targets, worked out off the loop for these roots and held names
 *  (`heldLinkTargetsAsync`): the caller passes that value into the draw (`heldLinks`), once. */
export async function shellRunLaterLookOffLoop(roots: readonly string[], o: { userHome: string; mossHome: string; os: Os; ownBudgetRoots?: readonly string[]; level?: Level }): Promise<string[]> {
  const look: ConfigNamedOptions = { userHome: o.userHome, mossHome: o.mossHome, os: o.os, ownBudgetRoots: o.ownBudgetRoots ?? [], git: gitModeOf(o.level) };
  await runLaterLookOffLoop(roots, look);
  return heldLinkTargetsAsync(roots, runLaterNamesOf(roots, look), { userHome: o.userHome, os: o.os, mossHome: o.mossHome });
}

/** When the newest look kept for a key began (the draw's own or one made off the loop), if any is kept. */
function keptLookAt(key: string): number | undefined {
  const own = scanCache !== undefined && scanCache.key === key ? scanCache.at : undefined;
  const handed = handedLooks.get(key)?.startedAt;
  if (own === undefined) return handed;
  return handed === undefined ? own : Math.max(own, handed);
}

function lookOffLoop(key: string, roots: readonly string[], o: ConfigNamedOptions): Promise<HandedLook> {
  const under = looksUnderWay.get(key);
  if (under !== undefined) return under;
  const run = during("bot sandbox: repository look (off the loop)", async (): Promise<HandedLook> => {
    const startedAt = Date.now();
    const own = new Set(o.ownBudgetRoots);
    const budget = { left: SCAN_BUDGET };
    const places: string[] = [];
    let complete = true;
    for (const root of roots) {
      const r = await gitRunLaterPlacesAsync(root, { home: o.userHome, mossHome: o.mossHome, os: o.os, git: o.git, roots }, own.has(root) ? { left: SCAN_BUDGET } : budget);
      places.push(...r.places);
      if (!r.complete) complete = false;
    }
    const look: HandedLook = { startedAt, endedAt: Date.now(), places: [...new Set(places)], complete };
    handedLooks.delete(key);
    handedLooks.set(key, look);
    while (handedLooks.size > HANDED_MAX) handedLooks.delete(handedLooks.keys().next().value!);
    return look;
  }).finally(() => { looksUnderWay.delete(key); });
  looksUnderWay.set(key, run);
  return run;
}

/** What the repositories under the roots name for hooks and includes (`gitRunLaterPlaces`), with one budget for all
 *  of them (`SCAN_BUDGET` folders, 6 deep, package installs and `~/Library` skipped). Past the budget, what was found
 *  is held and the rest isn't looked for (`scanComplete` says so): a hooks folder by another name deeper than that is
 *  the stated gap; `.husky` and `.githooks`, where `core.hooksPath` most often points, are held by name anyway. */
function configNamed(roots: readonly string[], o: ConfigNamedOptions): { places: string[]; complete: boolean } {
  const own = new Set(o.ownBudgetRoots);
  const key = configNamedKey(roots, o);
  const now = Date.now();
  if (scanCache !== undefined && scanCache.key === key && now - scanCache.at < SCAN_TTL_MS) {
    count("bot sandbox: repository look kept");
    // Half its time gone: the next one is made off the loop already, so a later draw finds it and walks nothing.
    if (now - scanCache.at > SCAN_TTL_MS / 2 && !looksUnderWay.has(key)) void lookOffLoop(key, roots, o).catch(() => undefined);
    return { places: scanCache.places, complete: scanCache.complete };
  }
  // A look made off the loop for these roots (`runLaterLookOffLoop`): taken as a look made here would be, nothing walked.
  const handed = handedLooks.get(key);
  if (handed !== undefined && (now - handed.startedAt < SCAN_TTL_MS || now - handed.endedAt < HANDOFF_MS)) {
    count("bot sandbox: repository look made off the loop");
    scanCache = { key, at: handed.startedAt, places: handed.places, complete: handed.complete };
    return { places: handed.places, complete: handed.complete };
  }
  const budget = { left: SCAN_BUDGET };
  const places: string[] = [];
  let complete = true;
  blocking("bot sandbox: repository look", () => {
    for (const root of roots) {
      // A folder a person's decision or the level handed the shell (`ownBudgetRoots`: the granted folders) is looked through on a budget of its own: a huge home can't cut its look short.
      const r = gitRunLaterPlaces(root, { home: o.userHome, mossHome: o.mossHome, os: o.os, git: o.git, roots }, own.has(root) ? { left: SCAN_BUDGET } : budget);
      places.push(...r.places);
      if (!r.complete) complete = false;
    }
  });
  scanCache = { key, at: now, places: [...new Set(places)], complete };
  return { places: scanCache.places, complete };
}

/** Whether the last look for repositories' configs went through everything under the roots (tests, the report). */
export function scanComplete(): boolean | undefined { return scanCache?.complete; }

// Windows takes "/" for a backslash in a path (a bot writes `C:\Users\x/.moss/scratch/y`), so both are one separator there
// (the acceptance lane's fix, folded into fold.ts's `pathKey` by lane WS8 with the rest of the spellings Windows takes).
/** Whether `root` holds `path` (strictly, or is it). */
function holdsFolded(root: string, path: string, os: Os): boolean { return isInsideOrSame(path, root, os); }
/** By fold.ts's `pathKey` (lane WS8): a `..`, a `\\?\` prefix and a `/` spelling on Windows are taken, where before only
 *  case and a trailing separator were; a relative path is inside no absolute one. */
function isInsideOrSame(path: string, root: string, os: Os): boolean {
  return pathWithin(path, root, os);
}

/** A deny glob as the runtime renders it (`**\/` any folders or none, `*` within one name, a closed `[…]` a class,
 *  the match recursive), for the invariant that no deny covers a root. */
export function denyRegex(glob: string, os: Os): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*" && glob[i + 2] === "/") { re += "(.*/)?"; i += 2; continue; }
    if (c === "*" && glob[i + 1] === "*") { re += ".*"; i += 1; continue; }
    if (c === "*") { re += "[^/]*"; continue; }
    if (c === "?") { re += "[^/]"; continue; }
    if (c === "[") { const end = glob.indexOf("]", i); re += glob.slice(i, end + 1); i = end; continue; }
    re += /[.^$+{}()|\\]/.test(c) ? `\\${c}` : c;
  }
  return new RegExp(`^${re}(/.*)?$`, os === "linux" ? "" : "i");
}

/** Whether a deny covers `root` (the root itself, or a folder that holds it). */
export function rootCovered(root: string, denies: readonly string[], os: Os): boolean {
  return denyMatcher(denies, os)(root);
}

/** One deny as `denyMatcher` compares it: its key (`pathKey`); for a glob, its regex and the folder its fixed start names
 *  (`lead`), or why it has no regex (`denyRegex` would never end on it, or throws). */
interface CompiledDeny { key: string; glob: boolean; re?: RegExp; lead: string; endless?: true; error?: unknown }
/** Each deny's compiled form by system and spelling: `pathKey` and `denyRegex` are pure, so a deny compiles the same at
 *  every draw. Emptied whole past `COMPILED_MAX`. */
const COMPILED = new Map<string, CompiledDeny>();
const COMPILED_MAX = 50_000;

/** ASCII letters lowered, nothing else: how a regex with the `i` flag (and no `u`) compares an ASCII character. */
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

function compiledDeny(d: string, os: Os): CompiledDeny {
  const id = `${os}\0${d}`;
  const kept = COMPILED.get(id);
  if (kept !== undefined) return kept;
  const key = pathKey(d, os);
  const c: CompiledDeny = { key, glob: d.includes("*"), lead: "" };
  if (c.glob) {
    // `denyRegex` walks a `[` to its `]`: one with none after it never ends.
    for (let i = 0; i < key.length && c.endless === undefined; i++) {
      if (key[i] !== "[") continue;
      const end = key.indexOf("]", i);
      if (end < 0) c.endless = true;
      else i = end;
    }
    if (c.endless === undefined) {
      try { c.re = denyRegex(key, os); } catch (err) { c.error = err; }
    }
    // The regex starts with the key's characters up to its first wildcard or class, each matched as itself (the `i` flag
    // folds an ASCII letter only with an ASCII letter, so the fixed start ends at the first non-ASCII character too). A
    // path it matches starts with that, and so with its folder up to the last `/` in it.
    let fixed = 0;
    while (fixed < key.length && !"*?[".includes(key[fixed]!) && key.charCodeAt(fixed) < 0x80) fixed++;
    const start = key.slice(0, fixed);
    c.lead = start.slice(0, start.lastIndexOf("/") + 1);
    if (os !== "linux") c.lead = asciiLower(c.lead);
  }
  if (COMPILED.size >= COMPILED_MAX) COMPILED.clear();
  COMPILED.set(id, c);
  return c;
}

/** Whether a key is `deny`'s or inside it (`isInsideOrSame` by key). */
function keyWithin(key: string, deny: string): boolean {
  return key === deny || key.startsWith(deny.endsWith("/") ? deny : `${deny}/`);
}

/** `rootCovered` for many roots against one list of denies: the denies compiled once, and each root compared only with
 *  the denies that could cover it (a plain deny that is the root or one of its folders, by key; a glob whose fixed folder
 *  is one of the root's), which gives the same answer as comparing it with each of them in turn. */
export function denyMatcher(denies: readonly string[], os: Os): (root: string) => boolean {
  // Both sides by key (lane WS8): `denyRegex` knows only `/`, so on Windows a path strictly under a glob-denied folder
  // (`C:\Users\u\proj\.git\hooks\x` under `…\**\.git\hooks`) didn't match before; keys are `/`-joined and folded.
  const compiled = denies.map((d) => compiledDeny(d, os));
  // A glob with no regex: each root goes through the list in its order, as before, so it throws, or never ends, exactly
  // where it did.
  if (compiled.some((c) => c.glob && c.re === undefined)) {
    return (root) => {
      const key = pathKey(root, os);
      return compiled.some((c) => {
        if (!c.glob) return keyWithin(key, c.key);
        if (c.re !== undefined) return c.re.test(key);
        if (c.endless) return denyRegex(c.key, os).test(key);
        throw c.error;
      });
    };
  }
  const exact = new Set<string>(); // each plain deny's key
  const folders = new Set<string>(); // and as a folder, ending in `/`
  const globsByLead = new Map<string, RegExp[]>();
  const anywhere: RegExp[] = []; // globs with no fixed folder: compared with every root
  for (const c of compiled) {
    if (!c.glob) { exact.add(c.key); folders.add(c.key.endsWith("/") ? c.key : `${c.key}/`); continue; }
    if (c.lead === "") { anywhere.push(c.re!); continue; }
    const list = globsByLead.get(c.lead);
    if (list === undefined) globsByLead.set(c.lead, [c.re!]);
    else list.push(c.re!);
  }
  return (root) => {
    const key = pathKey(root, os);
    if (exact.has(key)) return true;
    // Every prefix of the key that ends at a `/`: a plain deny's folder, or a glob's fixed folder.
    const folded = os === "linux" ? key : asciiLower(key);
    for (let i = key.indexOf("/"); i >= 0; i = key.indexOf("/", i + 1)) {
      if (folders.has(key.slice(0, i + 1))) return true;
      const globs = globsByLead.get(folded.slice(0, i + 1));
      if (globs !== undefined && globs.some((re) => re.test(key))) return true;
    }
    return anywhere.some((re) => re.test(key));
  };
}

/** The folder in the MOSS home that holds each session's copies of other computers' pictures and PDFs (lane XC):
 *  outside `run/`, which stays read-denied whole (the coordinator's ruling A on f0ff170e0's block: on Linux a pattern
 *  deny is expanded at a command's start, so `run/` written as patterns would let a running command read what `run/`
 *  gains later, plugin secrets among it). */
export const REMOTE_READS = "remote-reads";

/** The name of one session's folder of copies, from the engine's own session id: the id itself when it is lower-case
 *  letters, digits, `_` and `-` (every minted id and a bot's main one, `b_<bot>`), so no two ids name one folder on a
 *  disk that folds letter case; any other id as `h-` and its hash. */
export function remoteReadsName(session: string): string {
  if (/^[a-z0-9_-]{1,96}$/.test(session) && !session.startsWith("h-") && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(session)) return session;
  return `h-${createHash("sha256").update(session).digest("hex").slice(0, 40)}`;
}

/** `<MOSS home>/remote-reads`: every session's folder of copies. Read- and write-denied whole to every command and
 *  file tool of every runner at every level (`sandboxSettingsOf`'s named denies); only the engine writes in it. */
export function remoteReadsRoot(mossHome: string, os: Os): string {
  return (os === "windows" ? win32 : posix).join(mossHome, REMOTE_READS);
}

/** `<MOSS home>/remote-reads/<session>`: the one folder of copies for a session's Reads of other computers' pictures and
 *  PDFs. The engine alone makes it (0700) and empties it. */
export function remoteReadsFolder(mossHome: string, session: string, os: Os): string {
  return (os === "windows" ? win32 : posix).join(remoteReadsRoot(mossHome, os), remoteReadsName(session));
}

/** The read deny with one session's own folder of copies allowed inside it (agent runtime 0.0.94's `allowRead`, which
 *  the runtime's file tools and its shell both honour): `remote-reads/` stays denied whole, so another session's folder,
 *  however late it is made (during a running command too), is never readable; this session's own folder is allowed.
 *  The allow is added only when `remote-reads/` is in the deny and `own` is a folder directly in it; otherwise the lists
 *  come back as they were. `run/` and every other deny are untouched; writes too. */
export function withOwnRemoteReads(denyRead: readonly string[], mossHome: string, own: string | undefined, os: Os, allowRead: readonly string[] = []): { denyRead: string[]; allowRead: string[] } {
  const as = { denyRead: [...denyRead], allowRead: [...allowRead] };
  if (own === undefined) return as;
  const p = os === "windows" ? win32 : posix;
  const root = remoteReadsRoot(mossHome, os);
  if (pathKey(p.dirname(own), os) !== pathKey(root, os)) return as;
  const same = (a: string, b: string) => pathKey(a, os) === pathKey(b, os);
  if (!denyRead.some((d) => same(d, root))) return as;
  // Windows: MOSS's own Windows fence (`win-fenced.ts`) takes no `allowRead` (its only read exception is the write
  // roots, `denyReadExcept`), so an allow there would leave a bot's Bash unable to read its own folder of copies. There
  // the deny stays the old form: every name in remote-reads/ but this session's, as patterns (`patternsOtherThan`),
  // names folding in any case, and no allow. (Its window, a folder another session makes while a command runs, is the
  // Windows lanes'.)
  if (os === "windows") return { denyRead: [...denyRead.filter((d) => !same(d, root)), ...patternsOtherThan(root, [p.basename(own)], "darwin")], allowRead: as.allowRead };
  return { denyRead: as.denyRead, allowRead: [...new Set([...as.allowRead, own])] };
}

/** At the engine's start, before any session: `remote-reads/` made (0700) when it isn't there, so it exists for every
 *  command's whole life (on Linux a deny on a path that isn't there yet hides nothing: a command started before the
 *  first copy would read the whole folder once it appeared); then every session's folder of copies emptied and
 *  removed, as at a session's end (what a crash left). File by file by its exact path (a file or a link unlinked, never
 *  followed), then each folder with a plain rmdir; never a recursive remove. A folder holding anything else stays, and
 *  is logged; a link where a folder should be is unlinked itself. `remote-reads/` itself stays. */
export function sweepRemoteReads(mossHome: string, os: Os, log: (line: string) => void): void {
  const root = remoteReadsRoot(mossHome, os);
  const p = os === "windows" ? win32 : posix;
  try {
    mkdirSync(root, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") { log(`the folder of copies ${root} couldn't be made: ${err instanceof Error ? err.message : String(err)}`); return; }
  }
  try {
    const st = lstatSync(root);
    if (!st.isDirectory() || st.isSymbolicLink()) { log(`the folder of copies ${root} isn't a plain folder: left as it is`); return; }
  } catch { return; }
  let sessions: string[];
  try { sessions = readdirSync(root); } catch { return; }
  for (const s of sessions) {
    const dir = p.join(root, s);
    try {
      const st = lstatSync(dir);
      if (st.isSymbolicLink() || st.isFile()) { unlinkSync(dir); continue; }
      if (!st.isDirectory()) { log(`left in the folder of copies: ${dir} (not a file, link or folder)`); continue; }
      for (const n of readdirSync(dir)) {
        const f = p.join(dir, n);
        const fst = lstatSync(f);
        if (fst.isFile() || fst.isSymbolicLink()) unlinkSync(f);
        else log(`left in the folder of copies: ${f} (not a file or link)`);
      }
      rmdirSync(dir);
    } catch (err) {
      log(`the folder of copies ${dir} stays: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
