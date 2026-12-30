// The fenced process on Windows: the third leg of `fencedSpawner` (`fenced-process.ts`), beside Seatbelt on macOS and
// bubblewrap on Linux (spec §4, §9.1, item 76, §14.1 item 2). A command runs as one of the owner's pool principals
// (`moss-sb-<6hex>-<n>`, provisioned by `moss-core sandbox setup`) through the hash-pinned srt-win launcher, with a
// write-restricted token, WFP filters keyed to the principal and a kill-on-close job: never as the user, and never with
// a fallback to an unsandboxed shell. Every refusal below is a refusal of the whole run.
//
// The rules, each enforced where it says:
//  1. Who: the launcher must be the pinned build (`launcherProblem`) and the install marker must name this owner, at
//     every launch.
//  2. One principal per command: a pool member is leased exclusively for the command's whole run (an OS lock on its
//     `.lock` in the pool's state, `poolStateDir`, which the reset takes too), so two commands never share a
//     principal, and the lease ends with the command.
//  3. Writes: only the run's write roots, each a persistent root with its own capability SID (`acl grant
//     --persistent`), passed to `exec --write-root`; the write-restricted token lets nothing else be written, whatever
//     BUILTIN\Users or Authenticated Users may write. The roots are the runner's sandbox's `allowWrite` (`planFor`).
//     The session's grants are revoked only when this process's last command ends (`heldGrants`). Outside the
//     roots (a folder on the system drive that Users may modify, `C:\Users\Public`) the token alone refuses the write:
//     the e2e asserts it. 3b: two commands of different callers never run at once when one's read grant lies strictly
//     under the other's read deny (`grantsConflict`); a write root counts as a read grant (its group entry includes
//     read). 3c: a root this process granted before, strictly under a later command's read deny, is denied by name for
//     that command (`strayRoots`): a root's entries outlive the command.
//  4. Denies: every fenced path of the run's sandbox that exists is stamped `--deny-write` / `--deny-read` for this
//     command; a glob is expanded over what exists, one walk per folder with its own budget, and past it the folders
//     not read are denied whole (`existingDeniesOf`); a deny wins over every allow (an explicit deny ACE comes first).
//     A fenced path that doesn't exist yet can only be made inside a write root; rule 7 puts it away after the run.
//  5. Network: a pool principal's WFP filters (installed by setup with `--allow-loopback`) refuse every connection but loopback
//     (127.0.0.0/8 and ::1: one PERMIT over the BLOCK, so a command reaches a program on this computer and nothing else)
//     and the loopback proxy range 60080–60089 srt-win keeps. Windows' filter engine can't tell one sandbox account's connection from
//     another's at a listener on loopback (the accepting side has no connecting user, only the listening one), so a program of one
//     account is reachable from another account's commands, from the person's programs and from every other program on this computer.
//     A marker without `ports` is from a setup before the local ports: its filters are closed, commands launch without
//     `--allow-loopback`, and the engine says at start that `sandbox setup --force` brings them (`windowsPortsNotice`). A command the person approved to leave the sandbox
//     (`FencedRun.network`) is no sandbox principal at all: it runs as the person, with their own environment and network, as on a Mac and on Linux
//     (`runAsPerson`). No pool account runs it and no command in the sandbox runs as the person.
//  6. Environment: built here, whole. The broker gets a fixed system environment; the child gets a home folder of its
//     own, made for the command inside its temp folder and removed after it, as HOME/USERPROFILE/APPDATA (never the
//     user's: the controller's ruling 2, and the M1 floor's "HOME and TEMP in the session's own temp"), its run's temp
//     folder as TEMP/TMP, a fixed PATH and MOSS's empty git template. Nothing of the daemon's environment reaches it.
//  7. Run later: after the run, a git config key a command set in a repo under its write roots is reverted, a hook it
//     planted in such a repo's `.git/hooks` is moved aside, and a fenced path or run-later name (`.vscode`, `.envrc`,
//     `.git`…) it made under a root is moved aside and named in the result (`revertPlantedGitKeysLater`,
//     `quarantineHooks`, `quarantineWin`, `quarantinePatternMatches`): Linux's way, where the Mac refuses the write.
//     What can't be moved (a folder on its way is a link, the move failed, or a tree on another drive is over
//     `QUARANTINE_COPY_LIMITS` to copy) is left and named in the result.
//  8. Reads: the user's profile through srt-win's profile read grant (`grantProfile`), less every `denyRead`. The
//     grant's exclusions are added to the ones in force, never replacing another engine's (another MOSS home of the
//     same Windows user); a per-command read deny is dropped only when the grant IN FORCE, read back at that command
//     (`profile status`), excludes the path; otherwise it is stamped (`perExecReadDenies`). 8b: when the fenced set
//     gains a path that exists, the grant is made again with it before a command, between commands (`refreshExcludes`).
//     8c: a long command (`onFenceGrew`) is watched while it runs, and ended by its caller when its fenced set grows past
//     what was there, and shut to it, at its start.
//     8d: what is new in the grant's containers (the home's top, every folder on the way to an exclusion) is granted at
//     a command's start by srt-win's `profile grant --refresh-children` (`newFolders`, win-new-folders.ts).
//  9. Nothing carries over (spec §9.1): after each command the reset task (SYSTEM, `sandbox reset`) deletes the
//     principal's whole profile and hive and makes a fresh one from the default profile, then writes a new generation;
//     a command runs only as a principal whose generation isn't the one last used (`leaseFresh`), and marks it used
//     before it starts. The reset is off the command's path; checked at every launch; failing closed.
import { pathWithin } from "./fold";
import { foldedSpelling, insideFolded, UNJUDGEABLE, type SpellingOptions } from "./spelling";
import { randomBytes } from "node:crypto";
import { type Stats, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { lstat as lstatAsync, mkdir as mkdirAsync, open as openAsync, readFile as readFileAsync, rm as rmAsync, stat as statAsync } from "node:fs/promises";
import { dirname, join, win32 } from "node:path";
import { CWD_UNUSABLE_LINE, explainLauncherCwd, launcherNeverStarted } from "./win-launch-errors";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Caller } from "@waifucave/moss-protocol";
import { BOT_READ_DENIED, fenceContextFor, secretReadPlaces } from "../contracts/fence";
import type { MossFence } from "./fence";
import { gitTemplateDir } from "./layout";
import { ordinaryTopFolders } from "./sandbox-settings";
import { currentUserSid } from "../platform/win-pipe";
import { sddlOf, sidOfAccountName, processStartTime } from "../platform/win-acl";
import { reposUnder, revertPlantedGitKeysLater, snapshotFiles } from "./fenced-process";
import { runCommand, type FencedRun, type FencedRunResult, type FencedSpawner, type RunShell } from "./spawn";
import {
  createWindowsLockStore, isStartupPath, execArgs, isFreshGeneration, poolStateDir, poolStateFiles, resetTaskName, runResetTaskArgs, installMarkerPath, launcherProblem, minimalChildEnv, parseInstallMarker,
  sandboxLeasesDir, sessionGrantArgs, sessionGrantInput,
  retryWhileBusy, sessionForgetArgs, sessionRevokeArgs, setupBashRefusal, srtWinArch, srtWinPath, USER_STATUS_ARGS, winLaunchPlan, type InstallMarker, type LeaseStore,
  poolLockPath,
} from "./win-sandbox";
import { capRoots, credentialPlaces, droppedRootsNoteWin, homeTopRefusalNote, noLinkOnTheWay, realList, runLaterFolders, standingDenies, withoutCredentialHolders, type CredentialRootsOptions, type RootLstat } from "./win-credential-roots";
import { runLaterExtras } from "./run-later";
import { forgetDone } from "./peer-roots-windows";
import { canChangePermissions, childStoreEnv, childToolEnv, commandRLibrary, enginePathFolders, movedStoreFiles, movedStoreSecrets, npmReadStampDenied, personEnvNow, personPathFolders, stampableStoreSecrets, storePermissionNotice, STORE_VARS, toolHomeFolders, type ChildToolEnv } from "./win-tool-env";
import { winfspDefaultCheck, winfspGateNow } from "./win-winfsp";
import { windowsMountLease } from "../mount/windows-mounts";
import { runReapTaskArgs, reapAllConfirmed, DCOM_GROUP, dcomProblem, dcomStatePath, dcomQueryArgs, parseRegValue, regBinary, DCOM_SPECS, DCOM_OLE_KEY, DCOM_POLICY_KEY, type DcomState } from "./win-dcom";
import { denyListOfSharedRules, expandDriveless, foldersAboveHeld, hardlinkedFile, hardlinkRefusalText, linkAbove, MAX_PROTECTED_FOLDERS } from "./win-read-rules";
import type { PersonReadRules as SharedReadRules } from "./person-reads";
import { mossHomeIn, NewFolderWatch, parseRecordedPaths, type ChildrenFs } from "./win-new-folders";
import { mossHomeItems, mossHomesRegistryDirWin, mossHomesRegistryFile, registryStateWin, touchesRegisteredHome, type RegistryState } from "./win-home-registry";
import { ffiLib, ffiPtr } from "../platform/ffi";
import { windowsAccountHome } from "../startup-guard";
import { launcherProblemLater } from "./windows-launcher";
import { windowsMarks, type SandboxMarks } from "./win-marks";
import { findGitBash, gitBashSourcesFor, lookAtShellsHere, powershellPath, thereAtLastLook, type GitBashSources } from "./git-bash";
import { blocking, during, point } from "../loop-watch";
import { runHelper, runProfile } from "./win-profile";
/** Whether the person (this process) can change a file's permissions (WRITE_DAC): the test for a moved store's credential file a
 *  deny can be stamped on. `fs.access(W_OK)` on Windows reads only the read-only attribute, never the ACL, so the file is opened
 *  for WRITE_DAC itself; only "access denied" is a no (`canChangePermissions`: a lock is tried again, then the stamp decides and a failed
 *  stamp refuses the command). Where that can't be asked (no FFI) the answer is yes: the stamp is tried, as before. */
async function personCanWrite(p: string): Promise<boolean> {
  if (process.platform !== "win32") return true;
  const k = ffiLib("wf-write-dac", "kernel32.dll", { CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "i64" }, CloseHandle: { args: ["i64"], returns: "i32" }, GetLastError: { args: [], returns: "u32" } });
  if (k === null) return true;
  const wide = Buffer.from(`${p}\0`, "utf16le");
  try {
    return await canChangePermissions(() => {
      const h = BigInt(k.CreateFileW!(ffiPtr(wide), 0x00040000, 7, null, 3, 0x02000000, null) as number | bigint);
      if (h === 0n || h === -1n || h === 0xffffffffffffffffn) return { opened: false, error: Number(k.GetLastError!()) };
      k.CloseHandle!(h);
      return { opened: true, error: 0 };
    }, { sleep: (ms) => Bun.sleep(ms) });
  } catch { return true; }
}
/** The person's read rules as the daemon holds them for everyone but a coding session (`livePersonReads`, person-reads-live.ts): set once by the daemon; every command
 *  of a bot, of a bot's child agent, of a routine, and of another computer on this one is held to them, as on macOS and Linux. A command whose caller names its own
 *  list (`FencedRun.personReadDenies`: a coding session's, which also has its project's) is held to that one. Unset, none. */
let sharedPersonReads: (() => SharedReadRules | undefined) | undefined;
export function setSharedPersonReads(source: (() => SharedReadRules | undefined) | undefined): void { sharedPersonReads = source; }
const sharedDeniesNow = (): string[] => { try { return denyListOfSharedRules(sharedPersonReads?.()); } catch { return []; } };
const saidOnce = new Set<string>();
function sayOnce(line: string, path?: string): void {
  if (saidOnce.has(line)) return;
  saidOnce.add(line);
  console.error(`[win-fence] ${line}`);
  if (path !== undefined) { try { undeniedCredentialSink?.(path); } catch { /* telling the person never stops a command */ } }
}
/** Told to the person once per file: a moved store's credential file they can't change, which MOSS can't deny to a command (the daemon's engine notice). */
let undeniedCredentialSink: ((path: string) => void) | undefined;
export function onUndeniedCredential(sink: ((path: string) => void) | undefined): void { undeniedCredentialSink = sink; }



/** The two shells a fenced command runs in on Windows. */
export type WinShell = "bash" | "powershell";

/** Where the shells are: Git Bash by the one lookup (`findGitBash`: the setting, the two standard installs, the registry's
 *  install folder, Scoop) and Windows PowerShell from System32, never found through PATH (which a command could change).
 *  Null where it isn't installed. */
export function windowsShells(env: Readonly<Record<string, string | undefined>> = process.env, exists: (p: string) => boolean = thereAtLastLook, sources?: GitBashSources): { bash: string | null; powershell: string | null } {
  const bash = findGitBash(env, exists, sources);
  const ps = powershellPath(env);
  return { bash, powershell: ps !== null && exists(ps) ? ps : null };
}

/** Windows PowerShell writes to a pipe, pipes to a program and reads its input in the console's OEM code page: a letter outside that page comes
 *  out as "?" (or as another letter, on a computer set to another language), and the engine reads and writes UTF-8. This line gives PowerShell
 *  itself UTF-8, without a byte-order mark, and then puts the console's code page back: `cmd` reads a batch file in that page, so a person's
 *  `.bat` with a name in their own letters runs as before (.NET keeps the encodings it was handed). The price: what `cmd` or another program
 *  that writes in the console's page prints in such letters is still not readable, and PowerShell reads it as UTF-8 too. Where a console
 *  won't take the change, the command runs as it did. */
export const PS_UTF8 = "try { $mossPage = [Console]::OutputEncoding.CodePage; [Console]::InputEncoding = [Console]::OutputEncoding = $OutputEncoding = New-Object System.Text.UTF8Encoding $false; & ($env:SystemRoot + '\\System32\\chcp.com') $mossPage > $null } catch {}";
/** A script whose first statement must be its own (`using`, `param` with or without attributes, `begin`/`process`/`end`): nothing may go before it. */
const PS_OWN_FIRST = /^\s*(?:(?:<#[\s\S]*?#>|#[^\n]*\n)\s*)*(?:using\s+(?:namespace|module|assembly)\b|(?:\[\s*[\w.]+\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\s*\]\s*)*param\s*\(|(?:begin|process|end|dynamicparam)\s*\{)/i;
/** `command` as Windows PowerShell is handed it: the UTF-8 line on a line of its own before it, so an error still shows only the command's. */
export function psCommand(command: string, newline = "\n"): string {
  return PS_OWN_FIRST.test(command) ? command : `${PS_UTF8}${newline}${command}`;
}

/** The argv that runs `command` in `shell`. PowerShell starts without profiles (`-NoProfile`: a profile is a place
 *  the OS runs code from, fenced) and never reads its input interactively. */
export function shellArgv(shell: WinShell, exe: string, command: string): string[] {
  return shell === "powershell" ? [exe, "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", psCommand(command)] : [exe, "-c", command];
}

/** A command longer than this many characters is handed to the shell as a script file (`shellScriptArgv`): the command, the
 *  environment, the write roots and the deny lists share one Windows command line (`WIN_ARGV_LIMIT`), so a long heredoc
 *  would be refused. Shorter ones are passed as before. */
export const WIN_COMMAND_INLINE_MAX = 6_000;

/** The argv that runs the command in `scriptPath` (a file the command's own folder holds): Git Bash reads it as a script,
 *  PowerShell runs it as a `-File`, with the same options as `shellArgv`. */
export function shellScriptArgv(shell: WinShell, exe: string, scriptPath: string): string[] {
  return shell === "powershell"
    ? [exe, "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath]
    : [exe, scriptPath.replace(/\\/g, "/")];
}

/** The script for a command too long for the command line, written in `dir` (the command's own home folder, which goes with
 *  the command and is readable by its account): UTF-8, with the byte-order mark Windows PowerShell needs to read non-ASCII text;
 *  PowerShell's ends with `-Command`'s exit code (below). */
export function writeCommandScript(shell: WinShell, command: string, dir: string): string {
  // The host's own join (the same as win32's on Windows): a test on another OS writes where it points, never a backslashed name in its cwd.
  const path = join(dir, shell === "powershell" ? "command.ps1" : "command.sh");
  // A script file ends with exit code 0 when its last statement fails (-File), a `-Command` with 1: the script ends with the same test
  // as `-Command` makes (`$?` of the last statement, which this reads before anything else runs); an explicit `exit N` ends it before.
  writeFileSync(path, shell === "powershell" ? `\uFEFF${psCommand(command, "\r\n")}\r\nif ($?) { exit 0 } else { exit 1 }\r\n` : command, { mode: 0o600 });
  return path;
}

/** One command's sandbox in srt-win's terms. */
export interface WinPlan {
  /** Persistent write roots: the only places the command writes (rule 3). */
  readonly writeRoots: readonly string[];
  /** Read grants beyond what the principal reads already (its own profile, the system). */
  readonly readGrants: readonly string[];
  /** Fenced paths to stamp for this command, as given (globs expanded at launch, over what exists). */
  readonly denyRead: readonly string[];
  readonly denyWrite: readonly string[];
  /** Granted paths under a read deny: left out of the profile read grant's deny (srt-win `--deny-read-except`). */
  readonly denyReadExcept: readonly string[];
}

const fold = (p: string) => win32.normalize(p).replace(/[\\/]+$/, "").toLowerCase();
const uniq = (paths: readonly string[]) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) { const k = fold(p); if (!seen.has(k)) { seen.add(k); out.push(win32.normalize(p)); } }
  return out;
};
/** Whether `child` is `dir` or sits under it, by the fence's one comparison (`pathWithin`, lane WS8: a device prefix,
 *  `/` and `\\`, `..`, trailing dots and streams, case). A device path it can't place is under nothing. */
export function winUnder(child: string, dir: string): boolean {
  return pathWithin(child, dir, "windows");
}

/** The plan from the runtime's sandbox settings: a bot's Bash gets on Windows exactly the settings Seatbelt and
 *  bubblewrap get on macOS and Linux (`botSandboxSettings`, the single bot Bash sandbox builder). `allowWrite` are the
 *  write roots; `denyWrite` and `denyRead` the stamps. */
export function planFromSettings(s: SandboxSettingsConfig): WinPlan {
  const f = s.filesystem ?? {};
  const roots = uniq(f.allowWrite ?? []);
  return { writeRoots: roots, readGrants: [], denyRead: uniq(f.denyRead ?? []), denyWrite: uniq(f.denyWrite ?? []), denyReadExcept: roots };
}

/** The plan from the fence's policy for a run that brings no settings (the computer node's Bash): Addendum 3's
 *  per-launch plan (`winLaunchPlan`: the fenced set, the home default-deny and the caller's own folders), written into
 *  the caller's own folders and the fence's temp folder; the run's working folder too when the policy lets the caller
 *  write it. The user's whole home is not a root here: a persistent grant walks a root's whole tree. */
/** Why a command's folder can't be its working folder when the daemon itself sees it isn't one, else null. */
export function missingFolderNote(cwd: string): string | null {
  try {
    return statSync(cwd).isDirectory() ? null : `the folder ${cwd} isn't a folder (it is a file), so the command can't run in it; run it from a folder that exists`;
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    return code === "ENOENT" || code === "ENOTDIR" ? `the folder ${cwd} isn't there (it was removed or renamed away), so the command can't run in it; run it from a folder that exists` : null;
  }
}

export function planFromPolicy(fence: Pick<MossFence, "policy" | "mossHome" | "temp" | "contextFor">, caller: Caller, cwd: string, o: { bots?: readonly string[]; entries?: (dir: string) => readonly string[] } = {}): WinPlan {
  const ctx = fence.contextFor?.(caller) ?? fenceContextFor(caller);
  const policy = fence.policy(ctx);
  const plan = winLaunchPlan({ policy, mossHome: fence.mossHome, caller, bots: o.bots ?? [], ...(o.entries ? { entries: o.entries } : {}) });
  const denied = (p: string) => plan.denyWrite.some((d) => winUnder(p, d) && !plan.grantWrite.some((g) => winUnder(p, g)));
  // Another computer's call (lane XC): its write roots are the narrowed policy's alone (`peerFence`: its own folder for
  // the call), never the shared temp folder every other caller writes, nor its working folder.
  if (caller.kind === "peer") {
    const roots = uniq(policy.allowWrite);
    return { writeRoots: roots, readGrants: uniq(plan.grantRead), denyRead: plan.denyRead, denyWrite: plan.denyWrite, denyReadExcept: uniq([...roots, ...plan.grantRead]) };
  }
  const cwdRoot = policy.allowWrite.some((a) => winUnder(cwd, a)) && !denied(cwd) ? [cwd] : [];
  const roots = uniq([...plan.grantWrite, fence.temp, ...cwdRoot]);
  return { writeRoots: roots, readGrants: uniq(plan.grantRead), denyRead: plan.denyRead, denyWrite: plan.denyWrite, denyReadExcept: uniq([...roots, ...plan.grantRead]) };
}

/** srt-win refuses a write root on the user's temp folder or on anything above it (its profile read grant leaves the
 *  temp folder ungranted as a whole, and its protected exclusions, `.ssh` and the like, sit under the home). So, on
 *  Windows, a root that is the temp folder becomes the session's own folder inside it (the M1 floor's "temp folder per
 *  session"), and a root that is the home becomes the home's ordinary top-level folders (what "accept edits" writes on
 *  every OS: never a dot-folder, AppData or the MOSS home's way). Any other root above the temp folder is dropped. */
export function windowsRoots(roots: readonly string[], o: {
  home: string; temp: string; sessionTemp: string; homeFolders: () => readonly string[]; excluded?: readonly string[];
  /** The person's PATH folders (from the registry at this command), wherever they are: never a root themselves (a PATH
   *  lookup isn't recursive, so a project folder inside one stays a root; the folder itself gets the standing deny). */
  homePath?: readonly string[];
  /** The person's tool homes, wherever they are: never a root, nor inside one (their subfolders run). */
  toolHomes?: readonly string[];
  /** Filled with the roots left out because they are, or lie in, one of `homePath` (for the session's note). */
  onPath?: string[];
  /** The run-later folders (`runLaterFolders`, with this computer's extras at the call site): never a root, nor inside
   *  one. A root that holds one stays whole: the grant carries a standing deny on each that exists (`standingDenies`).
   *  Default: the shared list without extras. */
  runLater?: readonly string[];
  /** `lstat` of one path (tests pass a fake): a root that is a link, or is reached through one, is dropped. */
  lstat?: RootLstat;
  /** The session's own places (the MOSS home): never dropped by the cap. */
  keep?: readonly string[];
  /** Filled with the roots left out past `WIN_ROOTS_MAX`, for the command's note. */
  dropped?: string[];
} & CredentialRootsOptions): string[] {
  const out: string[] = [];
  for (const r of roots) {
    if (fold(r) === fold(o.home)) { out.push(...o.homeFolders(), o.sessionTemp); continue; }
    if (winUnder(o.temp, r)) { if (fold(r) === fold(o.temp)) out.push(o.sessionTemp); continue; }
    out.push(r);
  }
  // At fully automatic the home is written out entry by entry (`sandboxSettingsOf`: the MOSS home is inside it), so its
  // own entries arrive here as roots (lane PW, run 46572056795). On Windows:
  //  - none of the home's own FILES is a root (`NTUSER.DAT` and its logs, `ntuser.ini`: the profile's registry hive,
  //    held open by the system; accept edits never writes them either);
  //  - no root holds a credential name: srt-win refuses a whole command whose write grant would be inherited by a path
  //    it excludes by name, existing or not (`~\.cargo\credentials`), and its profile grant makes its own protected
  //    folders (`.docker`, `.config`, …) when missing, so every account's home has some.
  //  - `AppData` is never a root, nor anything inside it, at any level (the Windows reviewer's ruling 1): it is other
  //    programs' data (browser profiles, editors' settings, the npm shims on the person's PATH), and a command's own
  //    APPDATA and LOCALAPPDATA are its per-command folders. Only the command's own temp folders under the temp folder
  //    stay (`winUnder(r, o.temp)`), and the session's own places (`keep`).
  //  - The home can't be listed: no root at the home's top at all (fails closed; the protected list alone would guard
  //    only the hive files).
  //  - No root is a run-later folder nor inside one (`runLater`: `.config\git`, `.config\fish`, `.vim`, the PowerShell
  //    profiles' folders in Documents, …; the security reviewer's should-fix a). A root that holds one stays whole
  //    (Documents is where a bot saves a file): its grant carries a standing deny for the sandbox group on each one
  //    that exists, kept with the persistent root and gone when it is forgotten (`standingDenies`, at the grant); one
  //    that doesn't exist yet is denied by name per command and put away after the run, as before.
  //  - No root is a link or reached through one (`noLinkOnTheWay`, every part `lstat`ed; the security reviewer's should-fix
  //    b): a junction at the home's top pointing at `.ssh` is dropped, not judged by where it leads.
  //  - At most `WIN_ROOTS_MAX` roots; the rest are left out and said (`dropped`).
  const list = o.list ?? realList;
  const top = list(o.home);
  const homeFiles = new Set((top ?? []).filter((e) => e.kind !== "folder").map((e) => fold(win32.join(o.home, e.name))));
  const appData = win32.join(o.home, "AppData");
  const own = (r: string) => winUnder(r, o.temp) || (o.keep ?? []).some((k) => winUnder(r, k));
  const kept = out.filter((r) => !homeFiles.has(fold(r))
    && (!winUnder(r, appData) || own(r))
    && (top !== undefined || fold(win32.dirname(r)) !== fold(o.home) || own(r)));
  //  - Lane PW: a folder of the person's PATH under their home (`homePath`) is never a write root nor inside one: a
  //    command would plant a program there that the person, or the next command, runs. A root that holds one keeps it
  //    write-denied by name (the bot sandbox's PATH folders, `hostPathFolders`).
  const notOnPath = (r: string) => !(o.homePath ?? []).some((p) => fold(r) === fold(p)) && !(o.toolHomes ?? []).some((p) => winUnder(r, p));
  o.onPath?.push(...uniq(kept.filter((r) => !notOnPath(r))));
  const later = o.runLater ?? runLaterFolders(o.home);
  const notLater = (r: string) => !later.some((f) => winUnder(r, f));
  const all = uniq(withoutCredentialHolders(kept.filter(notOnPath), credentialPlaces(o.home, o.excluded ?? []), { list }))
    // A volume's root (`D:\\`) is never a write root, whatever is on the PATH (the security reviewer's nit).
    .filter((r) => win32.parse(r).root.replace(/[\\/]+$/, "").toLowerCase() !== win32.normalize(r).replace(/[\\/]+$/, "").toLowerCase())
    .filter((r) => notOnPath(r) && notLater(r) && noLinkOnTheWay(r, o.lstat));
  const capped = capRoots(all, [o.temp, ...(o.keep ?? [])]);
  o.dropped?.push(...capped.dropped);
  return capped.roots;
}

/** Where the heal's journal lives: MOSS's own folder under the user's AppData\Local (the daemon has no other per-user machine state on
 *  Windows; the app installs under AppData\Local\Programs, the pool's records are ProgramData's, srt-win's are its own). */
export function poolJournalDir(home: string): string { return join(home, "AppData", "Local", "MOSS", "pool-denies"); }

/** Whether a path is a Startup folder or inside one, judged by its spelling as given, by the folded spelling the other checks compare
 *  (a trailing dot or space, an 8.3 name, a stream suffix and the `\\?\` prefix all fold away) and by its real path (a link's target):
 *  setup's standing deny on a Startup folder is never the heal's to take off, whichever way the folder is named. */
export function startupGuarded(x: string, o: SpellingOptions = {}): boolean {
  if (isStartupPath(x) || isStartupPath(foldedSpelling(x, o))) return true;
  try { return isStartupPath(realpathSync.native(x)); } catch { return false; }
}

/** The heal's one command per path: take the explicit DENY entries of `sid` off `path` (the object itself, never a link's target: `/L`). */
export function healRemoveArgs(systemRoot: string, path: string, sid: string): string[] {
  return [win32.join(systemRoot, "System32", "icacls.exe"), path, "/remove:d", `*${sid}`, "/L"];
}

/** Whether `x` and every folder from its allowed root (the longest of `roots` that holds it) down to it is a plain folder or file, not a
 *  link or junction (lstat reports a junction as a link): `icacls` would follow one. A path outside every root, or that can't be read, is not. */
export function linkFreeUnder(x: string, roots: readonly string[]): boolean {
  const root = roots.filter((rt) => insideFolded(x, rt)).sort((a, b) => b.length - a.length)[0];
  if (root === undefined) return false;
  let p = x;
  for (let i = 0; i < 64; i++) {
    try { if (lstatSync(p).isSymbolicLink()) return false; } catch { return false; }
    if (foldedSpelling(p) === foldedSpelling(root)) return true;
    const up = win32.dirname(p);
    if (up === p) return false;
    p = up;
  }
  return false;
}

const GLOB = /[*?[\]{}]/;

/** One glob segment as a case-insensitive regular expression (`*` any run of a name, `?` one character, `[..]` a
 *  class, as the deny lists write case folding: `.[vV][sS]…`). */
function segmentRe(seg: string): RegExp {
  return new RegExp(`^${seg.replace(/[.+^$()|\\{}]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
}

/** How many folder entries the walk of one root may read before it stops (rule 4's budget), and how many unwalked
 *  folders it may deny whole when it stops. */
export const WALK_BUDGET_PER_ROOT = 200_000;
export const UNWALKED_DENY_LIMIT = 256;

/** The paths a deny list names that exist now: literal paths as they are, a glob expanded over what exists (its `*`
 *  one whole name, `**` any depth). A path that doesn't exist isn't stamped (srt-win fails an exec on one). */
export function existingDenies(paths: readonly string[], o: WalkOptions = {}): string[] {
  return existingDeniesOf(paths, o).paths;
}

const diskAnswers = (paths: readonly string[]): Promise<unknown> => Promise.all(paths.map((p) => lstatAsync(p).catch(() => undefined)));

/** Rule 8c's decision at one look (lane WS8): a new protected root ends the command; new paths its read denies match
 *  are stamped for its account (`sid`), live, or end it when its account's SID isn't known; nothing new, nothing. */
export function lateFenceStep(o: { freshReads: readonly string[]; excludesGrew: boolean; sid: string | null }): { kind: "end" } | { kind: "stamp"; paths: string[] } | { kind: "none" } {
  if (o.excludesGrew) return { kind: "end" };
  if (o.freshReads.length === 0) return { kind: "none" };
  if (o.sid === null) return { kind: "end" };
  return { kind: "stamp", paths: [...o.freshReads] };
}

/** Rule 8c: what a long command's watch looks at, each time: the literal read denies that exist and the matches of
 *  the fixed-depth globs (expanded a segment at a time, listing only the folders the pattern names, never walking a
 *  tree). A `**` glob is not watched: it would walk a whole tree every time (none is among a bot's read denies; a
 *  match made later under one is the per-command stamp's limit, as for a foreground command). */
export function watchedReadDenies(denyRead: readonly string[], o: WalkOptions = {}): string[] {
  return existingDeniesOf(denyRead.filter((p) => !win32.normalize(p).split("\\").includes("**")), o).paths;
}

export interface WalkOptions {
  exists?: (p: string) => boolean;
  list?: (dir: string) => readonly string[];
  isDir?: (p: string) => boolean;
  /** Entries one root's walk may read (`WALK_BUDGET_PER_ROOT`). */
  budget?: number;
  /** Folder names a `**` walk does not go into (and so matches nothing inside): the write denies leave a dependency folder out
   *  (`WRITE_WALK_SKIPS`). A name matches case-blind; the root the walk starts at is never skipped by its own name. */
  skipFolders?: readonly string[];
}

/** The write denies' walk does not go into a `node_modules` folder: a held name inside a dependency (a package's `.gitmodules`, `.npmrc`)
 *  is not a start-up place of the person's, and a package manager gives every file of one a second name (a hard link), which a deny
 *  on a file can't be stamped on. The same name at a project's top is held as before; the read denies are walked whole. */
export const WRITE_WALK_SKIPS: readonly string[] = ["node_modules"];

/** `existingDenies`, and the roots whose walk stopped at its budget. Rule 4's walk:
 *  - A glob with no `**` matches at fixed depths only: it is expanded segment by segment, never walking a tree.
 *  - The `**` globs under one folder (the deny lists' `<root>\**\.vscode` and the rest, ~40 of them) share ONE walk of
 *    that folder, each entry tested against every pattern, with a budget of its own per folder: one large root never
 *    starves another's patterns.
 *  - Past a folder's budget it fails closed without losing the root: the folders the walk had queued but not read are
 *    denied whole (collapsed to their parents until at most `UNWALKED_DENY_LIMIT` remain), so what wasn't looked at
 *    can't be written, and what was looked at stays writable. Never through a link (`isDir` is lstat's). */
export function existingDeniesOf(paths: readonly string[], o: WalkOptions = {}): { paths: string[]; exhausted: boolean; unwalked: string[]; skipped: string[] } {
  const exists = o.exists ?? ((p: string) => { try { lstatSync(p); return true; } catch { return false; } });
  // On the disk, one listing gives each entry's kind (a link or junction is not a folder: never walked through), so
  // the walk makes no stat call per entry.
  const kinds = new Map<string, boolean>();
  const list = o.list ?? ((d: string) => {
    try { return readdirSync(d, { withFileTypes: true }).map((e) => { kinds.set(fold(win32.join(d, e.name)), e.isDirectory() && !e.isSymbolicLink()); return e.name; }); }
    catch { return []; }
  });
  const isDir = o.isDir ?? ((p: string) => { const k = kinds.get(fold(p)); if (k !== undefined) return k; try { return lstatSync(p).isDirectory(); } catch { return false; } });
  const perRoot = o.budget ?? WALK_BUDGET_PER_ROOT;
  const out: string[] = [];
  const unwalked: string[] = [];
  const skip = new Set((o.skipFolders ?? []).map((x) => x.toLowerCase()));
  const skipped: string[] = [];
  // Fixed-depth globs: expanded one segment at a time (bounded by the pattern's own depth).
  const fixed = (base: string, segs: readonly string[]): void => {
    if (segs.length === 0) { if (exists(base)) out.push(base); return; }
    const [seg, ...rest] = segs as [string, ...string[]];
    if (!GLOB.test(seg)) { fixed(win32.join(base, seg), rest); return; }
    const re = segmentRe(seg);
    for (const n of list(base)) if (re.test(n)) fixed(win32.join(base, n), rest);
  };
  // `**` globs, grouped by the folder they start under.
  const deep = new Map<string, { key: string; tail: RegExp[] }[]>();
  for (const p of paths) {
    if (!GLOB.test(p)) { if (exists(p)) out.push(p); continue; }
    const parts = win32.normalize(p).split("\\");
    const first = parts.findIndex((x) => GLOB.test(x));
    const prefix = parts.slice(0, first).join("\\") || "\\";
    const rest = parts.slice(first);
    const star = rest.indexOf("**");
    if (star < 0) { fixed(prefix, rest); continue; }
    // Segments before `**` are fixed-depth: expand them, then each folder they reach starts a shared walk.
    // After a second `**` (none in MOSS's lists) only the names after the last one are matched: a wider deny, never
    // a narrower one.
    const before = rest.slice(0, star), after = rest.slice(rest.lastIndexOf("**") + 1);
    const starts: string[] = [];
    const reach = (base: string, segs: readonly string[]): void => {
      if (segs.length === 0) { if (isDir(base)) starts.push(base); return; }
      const [seg, ...more] = segs as [string, ...string[]];
      if (!GLOB.test(seg)) { reach(win32.join(base, seg), more); return; }
      const re = segmentRe(seg);
      for (const n of list(base)) if (re.test(n)) reach(win32.join(base, n), more);
    };
    reach(prefix, before);
    for (const s of starts) {
      const k = fold(s);
      const group = deep.get(k) ?? [];
      group.push({ key: s, tail: after.map(segmentRe) });
      deep.set(k, group);
    }
  }
  for (const group of deep.values()) {
    const root = group[0]!.key;
    // A path relative to the root matches `**\<tail>` when its last `tail.length` names match the tail.
    const matches = (names: readonly string[]): boolean => group.some((g) => {
      if (names.length < g.tail.length) return false;
      const end = names.slice(names.length - g.tail.length);
      return g.tail.every((re, i) => re.test(end[i]!));
    });
    if (matches([])) out.push(root);
    let budget = perRoot;
    const queue: { dir: string; names: string[] }[] = [{ dir: root, names: [] }];
    let head = 0;
    while (head < queue.length) {
      if (budget <= 0) break;
      const { dir, names } = queue[head++]!;
      for (const n of list(dir)) {
        budget--;
        const c = win32.join(dir, n), cn = [...names, n];
        if (matches(cn)) out.push(c);
        if (isDir(c)) { if (skip.has(n.toLowerCase())) { if (skipped.length < 16) skipped.push(c); } else queue.push({ dir: c, names: cn }); }
      }
    }
    if (head < queue.length) {
      // Fail closed: what the walk didn't read is denied whole, collapsed to parents within the limit.
      let left = queue.slice(head).map((q) => q.dir);
      while (left.length > UNWALKED_DENY_LIMIT) {
        const up = uniq(left.map((d) => (fold(d) === fold(root) ? d : win32.dirname(d))));
        if (up.length === left.length) break;
        left = up;
      }
      unwalked.push(...left);
    }
  }
  return { paths: uniq([...out, ...unwalked]), exhausted: unwalked.length > 0, unwalked: uniq(unwalked), skipped };
}

/** CreateProcessW's command line holds 32 767 characters; past ~30 000 (with quoting) the command isn't run. */
export const WIN_ARGV_LIMIT = 30_000;

/** The broker's argv for one command, or why it can't be built. */
export function winExecArgv(o: {
  launcher: string; user: string; plan: WinPlan; denyRead: readonly string[]; denyWrite: readonly string[];
  env: Readonly<Record<string, string>>; shell: readonly string[]; heldBy: number;
  /** A pool account's session says its loopback mode (its filters carry the loopback PERMIT); the escape account's does not. */
  allowLoopback?: boolean;
  /** The command's input is kept open for it (`FencedRun.stdinPort`). */
  forwardStdin?: boolean;
}): { argv: string[] } | { refused: string } {
  const base = [...execArgs({ launcher: o.launcher, shell: o.shell, denyRead: o.denyRead, denyWrite: o.denyWrite, env: o.env, writeRoots: o.plan.writeRoots, user: o.user, heldBy: o.heldBy, allowLoopback: o.allowLoopback === true, forwardStdin: o.forwardStdin === true })];
  // `--deny-read-except` sits with the other options, before `--`.
  const dash = base.indexOf("--");
  const except = o.plan.denyReadExcept.flatMap((p) => ["--deny-read-except", p]);
  const argv = [...base.slice(0, dash), ...except, ...base.slice(dash)];
  const length = argv.reduce((n, a) => n + a.length + 3, 0);
  if (length > WIN_ARGV_LIMIT) {
    return { refused: `the command and its sandbox (${o.denyRead.length} read denies, ${o.denyWrite.length} write denies, ${o.plan.writeRoots.length} write roots) don't fit Windows' command line (~${length} of ${WIN_ARGV_LIMIT} characters); nothing ran` };
  }
  return { argv };
}

/** The variables `winChildEnv` sets itself: a tool home never overrides one. */
const WIN_CHILD_FIXED_KEYS = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "USERNAME", "PROGRAMFILES", "PROGRAMDATA", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "GIT_TEMPLATE_DIR", "LANG", "TERM", "CHERE_INVOKING", "CARGO_HOME"]);

/** The system's variables a command gets as the machine has them: none is a secret, and build tools, installers and Python's
 *  `getpass` fail without them (`vswhere` and MSBuild read `ProgramFiles(x86)`, .NET `ProgramFiles` and `ProgramW6432`). */
const WIN_CHILD_SYSTEM_VARS: readonly string[] = [
  "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432",
  "ProgramData", "ALLUSERSPROFILE", "SystemDrive", "COMPUTERNAME", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "OS",
];

/** The most folders named to git as safe for one command (each with its sub-folders: two entries): the environment shares one command line. */
const GIT_SAFE_FOLDERS_MAX = 24;

/** `safe.directory` for exactly `folders` and what is inside each (`dir` and `dir/*`, git's own spelling: forward slashes), through
 *  git's command-scope environment config, so the person's repository opens for a command run by another account (git refuses
 *  a repository its caller doesn't own: "detected dubious ownership"). Never `*`. */
export function gitSafeDirectoryEnv(folders: readonly string[]): Record<string, string> {
  const seen = new Set<string>();
  const values: string[] = [];
  for (const f of folders) {
    if (!win32.isAbsolute(f)) continue;
    const dir = win32.normalize(f).replace(/[\\/]+$/, "").replace(/\\/g, "/");
    if (/^[A-Za-z]:$/.test(dir) || dir === "" || seen.has(dir.toLowerCase())) continue;
    seen.add(dir.toLowerCase());
    if (seen.size > GIT_SAFE_FOLDERS_MAX) break;
    values.push(dir, `${dir}/*`);
  }
  if (values.length === 0) return {};
  const out: Record<string, string> = { GIT_CONFIG_COUNT: String(values.length) };
  values.forEach((v, i) => { out[`GIT_CONFIG_KEY_${i}`] = "safe.directory"; out[`GIT_CONFIG_VALUE_${i}`] = v; });
  return out;
}

/** The environment of a command run as the person (`runAsPerson`): this engine's own, which is the person's, whole, with Git
 *  for Windows' own folders added to the end of the Path when it holds none of them, so `bash -c` finds `git` and the Unix
 *  tools however the person's Path is set. Windows spells the Path any way it likes (`Path`, `PATH`): the variable that is there is the one added to. */
export function personRunEnv(env: Readonly<Record<string, string | undefined>>, gitRoot: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (typeof v === "string") out[k] = v;
  if (gitRoot === null) return out;
  const pathKey = Object.keys(out).find((k) => k.toLowerCase() === "path") ?? "Path";
  const have = (out[pathKey] ?? "").split(";").filter((p) => p.trim() !== "").map(fold);
  const wanted = [win32.join(gitRoot, "cmd"), win32.join(gitRoot, "mingw64", "bin"), win32.join(gitRoot, "usr", "bin")].filter((f) => !have.includes(fold(f)));
  if (wanted.length > 0) out[pathKey] = [...(out[pathKey] ?? "").split(";").filter((p) => p !== ""), ...wanted].join(";");
  return out;
}

/** The child's environment (rule 6): the principal's profile as its home, the run's temp folder, a fixed PATH (then
 *  the person's PATH and tool homes, `tools`). */
export function winChildEnv(o: {
  profileRoot: string; temp: string; systemRoot: string; gitRoot: string | null; gitTemplate: string; tools?: ChildToolEnv; stores?: Readonly<Record<string, string>>;
  /** The account the command runs as, for `USERNAME` (a domain or computer prefix is dropped). */
  username?: string;
  /** The folders the command may work in (its own folder and its write roots): git trusts a repository there although its owner
   *  is the person and the command runs as a pool account (`safe.directory`, by `GIT_CONFIG_COUNT`; never `*`). */
  safeDirectories?: readonly string[];
  /** Where the system's own variables are read from (`WIN_CHILD_SYSTEM_VARS`): this process's, which are the machine's. */
  system?: Readonly<Record<string, string | undefined>>;
}): Record<string, string> {
  const sys = o.systemRoot;
  const fixed = [
    ...(o.gitRoot ? [win32.join(o.gitRoot, "cmd"), win32.join(o.gitRoot, "mingw64", "bin"), win32.join(o.gitRoot, "usr", "bin")] : []),
    win32.join(sys, "System32"), sys, win32.join(sys, "System32", "Wbem"), win32.join(sys, "System32", "WindowsPowerShell", "v1.0"),
  ];
  // Lane PW: the person's machine and user PATH after the fixed folders (`childToolEnv`: read from the registry at each
  // command, never an entry in a write root), and only the tool homes, never another variable of theirs.
  const tail = (o.tools?.path ?? []).filter((p) => !fixed.some((f) => fold(f) === fold(p)));
  const path = [...fixed, ...tail].join(";");
  const toolVars = Object.fromEntries(Object.entries(o.tools?.vars ?? {}).filter(([k]) => !WIN_CHILD_FIXED_KEYS.has(k.toUpperCase())));
  // The person's dependency stores, read-only, and the command's own redirects (`childStoreEnv`, lane PW).
  const stores = Object.fromEntries(Object.entries(o.stores ?? {}).filter(([k]) => STORE_VARS.includes(k)));
  // The machine's own non-secret variables (build tools find Visual Studio, .NET and the SDKs by them): forwarded as they are.
  const sysEnv = o.system ?? process.env;
  const system: Record<string, string> = {};
  for (const name of WIN_CHILD_SYSTEM_VARS) {
    const key = Object.keys(sysEnv).find((k) => k.toLowerCase() === name.toLowerCase());
    const v = key === undefined ? undefined : sysEnv[key];
    if (typeof v === "string" && v !== "") system[name] = v;
  }
  if (system.SystemDrive === undefined) { const root = win32.parse(sys).root.replace(/[\\/]+$/, ""); if (/^[A-Za-z]:$/.test(root)) system.SystemDrive = root; }
  const git = gitSafeDirectoryEnv(o.safeDirectories ?? []);
  const user = o.username === undefined ? "" : (o.username.split("\\").pop() ?? "").trim();
  return {
    ...toolVars,
    ...stores,
    ...system,
    ...git,
    ...(user === "" ? {} : { USERNAME: user }),
    PATH: path,
    PATHEXT: o.tools?.pathext ?? ".COM;.EXE;.BAT;.CMD;.VBS;.JS;.WS;.MSC;.PS1",
    SystemRoot: sys, windir: sys, ComSpec: win32.join(sys, "System32", "cmd.exe"),
    HOME: o.profileRoot, USERPROFILE: o.profileRoot,
    APPDATA: win32.join(o.profileRoot, "AppData", "Roaming"), LOCALAPPDATA: win32.join(o.profileRoot, "AppData", "Local"),
    TEMP: o.temp, TMP: o.temp, TMPDIR: o.temp,
    GIT_TEMPLATE_DIR: o.gitTemplate,
    LANG: "en_US.UTF-8", TERM: "dumb",
    // Git Bash: no login profile, no Windows paths rewritten into a command's arguments.
    CHERE_INVOKING: "1",
  };
}

/** Folders already named to a caller by `onPathNote`: once per session. */
const onPathNoted = new Set<string>();
/** The command's note when a folder it was to write in is, or lies in, one of the person's PATH folders or tool homes
 *  (the security reviewer's should-fix 2: a scripts repo the person put on their PATH and opened in MOSS Code): which
 *  folder, why, and that the file tools still can; once per session and folder, under the home or anywhere else. */
export function onPathNote(caller: string, folders: readonly string[], home: string): string | null {
  const fresh = folders.filter((f) => !onPathNoted.has(`${caller}|${fold(f)}`));
  if (fresh.length === 0) return null;
  for (const f of fresh) onPathNoted.add(`${caller}|${fold(f)}`);
  const named = fresh.slice(0, 5).map((d) => (d.toLowerCase().startsWith(`${home.toLowerCase()}\\`) ? `~\\${d.slice(home.length + 1)}` : d)).join(", ");
  return `moss: ${named}${fresh.length > 5 ? ", …" : ""} ${fresh.length === 1 ? "is" : "are"} on your PATH or hold${fresh.length === 1 ? "s" : ""} a tool's own files (what your shells run by name), so commands may not write there (a global install puts programs where your shells find them); to run one such command, ask to run that one command outside the sandbox; a file tool's change there asks you each time.\n`;
}

/** What the Windows leg needs from the machine; `windowsDeps` gives the real ones (tests pass fakes). */
export interface WinFencedDeps {
  readonly launcher: string;
  /** What this person's MOSS processes tell each other (a Repair under way, commands running); absent in most tests. */
  readonly marks?: SandboxMarks;
  /** Why the launcher can't be used, or null when it is the pinned build (`launcherProblem`: the digest check). */
  launcherProblem(): string | null;
  /** `launcherProblem` with the launcher read off the event loop: the check of every launch. Absent (a test's fake), `launcherProblem`
   *  is used everywhere, every time. */
  launcherProblemLater?(): Promise<string | null>;
  readonly ownerSid: string | null;
  /** `%ProgramData%`, where `sandbox setup` writes the install marker. */
  readonly programData: string | null;
  readonly systemRoot: string;
  readonly shells: { bash: string | null; powershell: string | null };
  /** Looks anew where the shells are, off the main thread, before a command starts (`shells` answers from the last look). None: `shells` is asked as it is. */
  readonly lookAtShells?: () => Promise<void>;
  readonly leases: () => LeaseStore;
  /** The pool's state folder (`poolStateDir`): the leases' locks and each principal's generation and used record. */
  readonly leasesDir: string;
  /** A test may send a store file straight to the launcher as after an inconclusive WRITE_DAC check. */
  tryStoreStamp?(path: string): boolean;
  /** A short helper process (srt-win's acl and status, reg): exit code and output. */
  exec(argv: readonly string[], o?: { stdin?: string; timeoutMs?: number }): Promise<{ code: number; stdout: string; stderr: string }>;
  readFile(path: string): string | null;
  /** `readFile` off the event loop, for a look that repeats (the reset watch's poll); `readFile` itself when left out. */
  readFileLater?(path: string): Promise<string | null>;
  /** A path's owner and access list as SDDL, from the OS (locale-proof: `platform/win-acl.ts` `sddlOf`); null when it can't be read. */
  sddlOf?(path: string): string | null;
  /** The COM block's check, overridable in tests (default: the machine's launch and access restrictions through `reg query`, with `dcomProblem`). */
  comProblem?(): Promise<string | null>;
  /** WinFsp's block (`win-winfsp.ts`): why a pool command is refused, or null. Read only while `WINFSP_BLOCK` is on; absent, the default
   *  check (`winfspDefaultCheck`: the helper beside the engine, this owner's repair task). */
  winfspProblem?(): Promise<string | null>;
  /** The bot's live folders: the command's account leased on them until the returned function is called (null: none).
   *  Absent: the engine's own (`windowsMountLease`). */
  mountLease?(caller: Caller, accountSid: string, command: string): Promise<(() => Promise<void>) | null>;
  /** The sandbox group's SID now (looked up once per engine start; the COM block's deny must name it). Absent: not looked up (a test). */
  groupSid?(): string | null;
  /** A process's creation time as text; null ONLY when there is no such process; undefined when it can't be looked into (that is ALIVE, never dead). A pid with another start time is another process (pid reuse). Absent: the pid alone, by a signal. */
  processStart?(pid: number): string | null | undefined;
  /** How long the engine's start waits for the reap task's word before the first command (default 30 s; 0: no start reap, a test). */
  startReapMs?: number;
  /** A runner probe only: also pass the stamped paths to the launcher per exec (to see whether its exit takes the engine's stamp off). */
  alsoPerExec?: boolean;
  /** How long, and how often, an account's remade generation is watched for after its reset was asked (its stamps come off when it appears). */
  resetWatchMs?: number;
  resetPollMs?: number;
  /** While an account's generation isn't remade after its command, how often the reset task is asked again (it runs one
   *  instance at a time and drops a run asked while one is under way): 20 s by default, within `resetWatchMs`. */
  resetAskAgainMs?: number;
  /** Writes an existing file whole, off the event loop; false when it can't (nothing is then promised). With `flush` it is also flushed to disk before it returns (the pool's
   *  `.used` record); without, it is not (the reap requests: the reap task reads one right after it is written; if one is lost in a crash that reap simply isn't confirmed, and the next engine start writes a new request for each account it holds). */
  writeFile(path: string, text: string, flush: boolean): Promise<boolean>;
  /** How long a command waits for a free, reset principal before it is refused, and how often it looks. */
  readonly leaseTimeoutMs?: number;
  readonly leasePollMs?: number;
  /** How long a command's session grant waits while another process's profile grant is being written or removed
   *  (srt-win's exit 25, `profile_operation_in_progress`), and how often it tries again. */
  readonly profileBusyWaitMs?: number;
  readonly profileBusyPollMs?: number;
  /** How often a command looks (`srt-win profile status`, registry only) at whether another engine let go of the profile read grant this one made. */
  readonly profileLookEveryMs?: number;
  /** How long a command's first profile grant waits for the commands running now (exit 22/24) before it goes on with a note, and how the background grant that follows is paced. */
  /** How long a launch waits for an account's last process of an earlier command to be gone (and its poll) before the account is refused. */
  readonly accountResetWaitMs?: number;
  readonly accountResetPollMs?: number;
  /** The account's profile folder, when known before srt-win says it (default: the engine's USERPROFILE on Windows). */
  readonly profileDir?: string;
  /** Whether a path exists (the profile grant's exclusions are the candidates that do): the OS's, unless a test stands one in. */
  readonly pathExists?: (p: string) => boolean;
  readonly profileHeldWaitMs?: number;
  readonly profileHeldRetryMs?: number;
  readonly profileHeldPollMs?: number;
  /** Rule 8c: how often a long command's fenced set is looked at again (`FencedRun.onFenceGrew`). */
  readonly fenceWatchMs?: number;
  /** Resolves once the disk answers for these paths: what the watch of a running command waits for before each look. Absent, an `lstat` of each. */
  readonly diskAnswers?: (paths: readonly string[]) => Promise<unknown>;
  /** Rule 8d: how the containers of the profile read grant are looked at (tests), and how long a refresh may take. */
  readonly childrenFs?: ChildrenFs;
  /** Rule 8d's guard: this user's list of MOSS homes (`registryStateWin`), its homes or why there are none to read. A test's stand-in. */
  readonly mossHomes?: () => RegistryState;
  /** Rule 8d: how a command's read denies are matched on the disk inside a new folder (`lateDeniesUnder`); the real disk when absent. */
  readonly lateWalk?: WalkOptions;
  readonly newFoldersRefreshMs?: number;
  readonly newFoldersStartMs?: number;
}

declare const __MOSS_TEST_BUILD__: string | false | undefined;

// The launcher grants the Windows logon profile. USERPROFILE can instead
// name a redirected workspace. Never count that workspace's separate denies
// as missing from a current logon-profile grant after an engine restart.
let accountProfile: string | undefined;
export function profileHomeForGrant(account: string | undefined, inherited: string | undefined): string | undefined {
  return account && win32.isAbsolute(account) ? account : inherited;
}

/** The real machine's deps. */
export function windowsDeps(mossHome: string, o: { ownerSid: string | null; programData: string | null }): WinFencedDeps {
  const env = minimalChildEnv();
  const marks = windowsMarks(o.ownerSid);
  const profileDir = process.platform === "win32"
    ? profileHomeForGrant(accountProfile ??= windowsAccountHome(), process.env.USERPROFILE)
    : undefined;
  // The pool's state lives where only SYSTEM and administrators write (`poolStateDir`); without the owner's SID or
  // ProgramData it is the old per-home folder, which no install has (every launch is then refused at `install`).
  const leasesDir = o.ownerSid !== null && o.programData !== null ? poolStateDir(o.programData, o.ownerSid) : sandboxLeasesDir(mossHome);
  let store: LeaseStore | undefined;
  // The launcher is the protected copy's (`%ProgramFiles%\MOSS Sandbox\<SID>\srt-win.exe`, written elevated by the app's setup
  // button (`sandbox first-run`), admin-write only), never the one beside the daemon in its user-writable install folder: nothing can
  // swap it between the digest check and the spawn. `MOSS_SRT_WIN` names another only in a dev or test build (run
  // from source, or `__MOSS_TEST_BUILD__` a label); a release build (`false`) never reads it. The digest is checked
  // at every launch either way.
  const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
  const override = typeof __MOSS_TEST_BUILD__ === "boolean" ? undefined : process.env.MOSS_SRT_WIN;
  const launcher = override ?? (o.ownerSid === null ? srtWinPath() : win32.join(programFiles, "MOSS Sandbox", o.ownerSid, "srt-win.exe"));
  // The shells' first look, off the main thread: what asks for them later has an answer.
  void lookAtShellsHere(mossHome).catch(() => undefined);
  return {
    ...(marks === undefined ? {} : { marks }),
    launcher,
    ...(profileDir ? { profileDir } : {}),
    launcherProblem() { return launcherProblem(this.launcher, srtWinArch()); },
    launcherProblemLater() { return launcherProblemLater(this.launcher, srtWinArch()); },
    ownerSid: o.ownerSid,
    programData: o.programData,
    systemRoot: process.env.SystemRoot ?? "C:\\Windows",
    // Looked up at each command (the setting and a Git installed meanwhile apply without a restart): the command's start waits for `lookAtShells`.
    lookAtShells: () => lookAtShellsHere(mossHome),
    get shells() { return windowsShells(process.env, thereAtLastLook, process.platform === "win32" ? gitBashSourcesFor(mossHome) : undefined); },
    leases: () => (store ??= createWindowsLockStore(leasesDir, { poolState: o.ownerSid !== null && o.programData !== null, closeBeside: true })),
    leasesDir,
    sddlOf,
    groupSid: () => sidOfAccountName(DCOM_GROUP),
    processStart: processStartTime,
    async exec(argv, x = {}) {
      try {
        if (process.platform === "win32" && argv[0] === launcher && argv[1] === "profile" &&
            (argv[2] === "grant" || argv[2] === "status") && x.stdin === undefined) {
          return await during(argv[2] === "grant" ? "win fence: profile grant worker" : "win fence: profile status worker",
            () => runProfile(launcher, argv.slice(1), env, x.timeoutMs ?? 120_000));
        }
        if (process.platform === "win32") return await runHelper(argv, { env, timeoutMs: x.timeoutMs ?? 120_000, ...(x.stdin === undefined ? {} : { stdin: x.stdin }) });
        const p = Bun.spawn([...argv], { stdin: x.stdin === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true, env });
        if (x.stdin !== undefined && p.stdin) { p.stdin.write(x.stdin); await p.stdin.end(); }
        const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, x.timeoutMs ?? 120_000);
        const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
        const code = await p.exited;
        clearTimeout(timer);
        return { code, stdout, stderr };
      } catch (e) {
        return { code: 1, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
      }
    },
    readFile: (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } },
    readFileLater: (p) => readFileAsync(p, "utf8").catch(() => null),
    // `r+`: the file must already be there (setup made it; the owner can't make one in that folder).
    // The write and the flush to disk (FlushFileBuffers, 0.2-1.8 s on a busy machine; only when `flush`) run on the runtime's work pool: the event loop is never held for them.
    writeFile: async (p, text, flush) => {
      let handle: Awaited<ReturnType<typeof openAsync>> | null = null;
      let ok = false;
      try { handle = await openAsync(p, "r+"); await handle.truncate(0); await handle.write(text, 0); if (flush) await handle.sync(); ok = true; } catch { /* false below */ }
      try { await handle?.close(); } catch { ok = false; }
      return ok;
    },
  };
}

/** The git config files and hook folders a command could plant something in that runs later, under its write roots. */
function gitPlaces(roots: readonly string[]): { configs: string[]; hooks: string[] } {
  const found = blocking("fence: git places walk", () => reposUnder(roots.filter((r) => { try { return statSync(r).isDirectory(); } catch { return false; } }), 2_000));
  const configs = found.files;
  const hooks = [...new Set(configs.map((c) => join(c, "..", "hooks")))];
  return { configs, hooks };
}

/** What each hook folder holds, by name (a sample hook git itself writes is no hook). */
function hookFiles(dirs: readonly string[]): Map<string, boolean> {
  const m = new Map<string, boolean>();
  for (const d of dirs) {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { continue; }
    for (const n of names) if (!n.endsWith(".sample")) m.set(join(d, n), true);
  }
  return m;
}

/** Whether every folder holding `path` is a plain folder, read without following links (a junction or symbolic
 *  link reads as a link): the move below never goes through one (the git cleanup's `chainIsClean`, for Windows). */
export function winChainIsClean(path: string, lstat: (p: string) => { isDirectory(): boolean; isSymbolicLink(): boolean } = lstatSync): boolean {
  let at = win32.dirname(path);
  for (;;) {
    try { const st = lstat(at); if (st.isSymbolicLink() || !st.isDirectory()) return false; } catch { return false; }
    const up = win32.dirname(at);
    if (up === at) return true;
    at = up;
  }
}

/** Rule 7's move aside: each path a command made (`false` in `before`: it wasn't there) goes into the MOSS home's
 *  quarantine. Across drives (a write root on another volume: a rename can't) it is copied there, links kept as
 *  links, and then deleted. Left where it is, and NAMED in the result, when a folder on its way is a link
 *  (`winChainIsClean`: the move would act through it) or the move fails (the reviewer's WS2 finding 4). */
/** The most a move across drives copies of one planted tree into the MOSS home (the WS3 reviewer's finding 4): past
 *  either it is left where it is and named. Counted before anything is copied, never following a link. */
export const QUARANTINE_COPY_LIMITS = { bytes: 64 * 1024 * 1024, entries: 10_000 } as const;

/** Whether the tree at `p` (itself included) fits `limits`, walked without following links; stops at the first
 *  excess, so a huge tree costs no more than the limit to measure. */
export function treeWithin(p: string, limits: { bytes: number; entries: number }): boolean {
  let bytes = 0, entries = 0;
  const stack = [p];
  while (stack.length > 0) {
    const at = stack.pop()!;
    const st = lstatSync(at);
    entries++;
    bytes += st.isFile() ? st.size : 0;
    if (entries > limits.entries || bytes > limits.bytes) return false;
    if (st.isDirectory() && !st.isSymbolicLink()) for (const n of readdirSync(at)) stack.push(join(at, n));
  }
  return true;
}

export function quarantineWin(before: Map<string, boolean>, mossHome: string, o: { rename?: (from: string, to: string) => void; limits?: { bytes: number; entries: number } } = {}): string | null {
  const rename = o.rename ?? renameSync;
  const limits = o.limits ?? QUARANTINE_COPY_LIMITS;
  const moved: string[] = [];
  const left: string[] = [];
  for (const [p, wasThere] of before) {
    if (wasThere) continue;
    try { lstatSync(p); } catch { continue; } // not made
    if (!winChainIsClean(p)) { left.push(`${p} (a folder on its way is a link)`); continue; }
    const qdir = join(mossHome, "quarantine");
    const q = join(qdir, `${win32.basename(p)}.quarantined-${randomBytes(4).toString("hex")}`);
    try {
      mkdirSync(qdir, { recursive: true });
      try { rename(p, q); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
        // Across drives it is copied: never more than `limits` (counted first), or it stays and is named.
        if (!treeWithin(p, limits)) { left.push(`${p} (more than ${limits.entries} entries or ${Math.round(limits.bytes / 1048576)} MB to copy across drives)`); continue; }
        cpSync(p, q, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
        rmSync(p, { recursive: true, force: true });
      }
      moved.push(p);
    } catch (e) { left.push(`${p} (${(e as Error).message.slice(0, 120)})`); }
  }
  const lines = [moved.length === 0 ? null : `moss: the run planted ${moved.join(", ")}; quarantined\n`,
    left.length === 0 ? null : `moss: the run planted ${left.join(", ")}; it could NOT be moved aside, and is still there\n`].filter((l): l is string => l !== null);
  return lines.length === 0 ? null : lines.join("");
}

/** A hook a command planted under its write roots is moved aside (rule 7); the report line, or null. */
function quarantineHooks(before: Map<string, boolean>, dirs: readonly string[], mossHome: string): string | null {
  const after = hookFiles(dirs);
  const planted = new Map<string, boolean>();
  for (const p of after.keys()) planted.set(p, before.has(p));
  return quarantineWin(planted, mossHome);
}

/** Rule 7 for the run-later names (the reviewer's "runs later" finding 1): a deny pattern (`<root>\**\.vscode`,
 *  `.envrc`, `.mcp.json`, `.claude`, `.husky`, `.git`…) is stamped only on what exists when the command starts, so a
 *  name the command MAKES under a write root carries no deny. After the run the patterns whose folder is under a write
 *  root are walked again; a match that wasn't there before is moved aside into the MOSS home's quarantine (the
 *  shallowest first, so a planted folder goes whole) and named in the result, as Linux's sandbox puts away what a
 *  command made at a held place. The Mac refuses the write itself (Seatbelt matches the pattern as the path opens);
 *  here the name exists until the command ends, so something the command itself starts could use it before then:
 *  that is the residual. `before` is the pre-run walk's result. */
export function quarantinePatternMatches(patterns: readonly string[], roots: readonly string[], before: readonly string[], mossHome: string, o: WalkOptions = {}, keep: (path: string) => boolean = () => true): string | null {
  const under = patterns.filter((p) => GLOB.test(p) && roots.some((r) => winUnder(p.split(/[*?[]/)[0]!.replace(/[\\/]+$/, ""), r)));
  if (under.length === 0) return null;
  const had = new Set(before.map(fold));
  const now = existingDeniesOf(under, { ...o, skipFolders: WRITE_WALK_SKIPS });
  const unwalked = new Set(now.unwalked.map(fold));
  const fresh = now.paths.filter((p) => !had.has(fold(p)) && !unwalked.has(fold(p)) && keep(p)).sort((a, b) => a.length - b.length);
  const planted = new Map<string, boolean>();
  for (const p of fresh) if (![...planted.keys()].some((q) => winUnder(p, q))) planted.set(p, false);
  return quarantineWin(planted, mossHome);
}

/** What the profile read grant may exclude (rule 8's floor, `grantProfile`): every literal read deny a bot's shell
 *  carries (the fence's own, the secret places of `SECRET_READ_PLACES`, the MOSS home's key places of
 *  `BOT_READ_DENIED`; `withSecretReads`, `withBotKeyReads`) inside the home. Bots read the most, so what a bot may not
 *  read, no caller may (win-fenced.test.ts checks the list against a bot's shell denies). Never the MOSS home or a
 *  folder above it, nor anything in the folders sessions are given (a bot's folder, its scratch, an agent's outputs):
 *  srt-win refuses every session grant that lies inside an exclusion, or reaches one. */
export function profileExcludeCandidates(fence: Pick<MossFence, "policy" | "contextFor" | "home" | "mossHome">): string[] {
  try {
    const bot = { kind: "session", sessionId: "profile-read-grant", sessionKind: "bot", bot: "profile-read-grant" } as Caller;
    const denied = [...fence.policy(fence.contextFor?.(bot) ?? fenceContextFor(bot)).denyRead,
      ...secretReadPlaces("windows", fence.home).map((x) => x.path), ...BOT_READ_DENIED.map((rel) => win32.join(fence.mossHome, ...rel))];
    const sessionFolders = ["bots", "scratch", "outputs"].map((d) => win32.join(fence.mossHome, d));
    return uniq(denied.filter((p) => !GLOB.test(p) && winUnder(p, fence.home) && !winUnder(fence.mossHome, p) && !sessionFolders.some((f) => winUnder(p, f))));
  } catch { return []; }
}

/** The profile read grant, by launcher and MOSS home: made once per process for each home (`grantProfile`), again
 *  after one that failed. */
const profileGrants = new Map<string, Promise<string | null>>();
/** Rule 8b: this process's commands past their exclusions' check and not yet ended, every spawner counted. */
let commandsActive = 0;
/** The exclusions the last grant this process made succeeded with, by the same key (rule 8b). */
const grantedExcludes = new Map<string, string[]>();
/** When this process last looked at (or made) the profile read grant on disk, by the same key: `grantProfile`'s once-in-a-while look. */
const profileLookedAt = new Map<string, number>();
/** A profile read grant refused because something of this machine is running, being made in the background: the note commands answer meanwhile. */
const profileHeld = new Map<string, { note: string; until: number }>();
/** The other MOSS homes already said to be left out of the write roots (once each, per process). */
const leftOutHomes = new Set<string>();
/** Rule 8d: what is new in the grant's containers, by the same key (`newFolders`): the watch, and the one look (with
 *  its refresh) in flight, which every command starting meanwhile waits for. */
const newFolderWatches = new Map<string, { watch: NewFolderWatch; flight: Promise<NewFoldersLook> | null; toldWaiting: Set<string>; granted: Map<string, string>; homes: Map<string, string> }>();
/** Rule 8d's layer 3, by the same key: the read denies a full grant would carry for a MOSS home found later inside a folder
 *  rule 8d granted (its secret items, by name), stamped for every command from then on and excluded by the next full grant. */
const homeReadDenies = new Map<string, Set<string>>();
/** What no command of any home may read in a MOSS home found inside a granted folder: its run folders and what bots may never
 *  read there, the names without a pattern (a pattern has no path to stamp). */
export function mossHomeReadDenies(home: string): string[] {
  return mossHomeItems(home);
}
/** One look at the containers: its time listing, its time in srt-win's refresh (0 when none ran), and the command's
 *  note when the refresh didn't complete. `behind`: the command started before the refresh ended (`NEW_FOLDERS_START_MS`). */
export interface NewFoldersLook { readonly listMs: number; readonly stampMs: number; readonly note: string | null; readonly behind?: boolean }
/** How long a command waits for a refresh before it starts anyway, the refresh finishing behind it: srt-win's stamp
 *  returns only once Windows has carried the new folder's entry down to everything in it, so a big new folder (a fresh
 *  clone) would hold the command for its whole walk. The folder's own entry is written first; a file not yet reached
 *  reads a moment later. */
export const NEW_FOLDERS_START_MS = 3_000;
/** Rule 8d's late stamps (the reviewers' item: a command already running gains read on what a refresh grants, the entry
 *  being the sandbox GROUP's): every command of this process from the moment its read denies are drawn until it ends,
 *  with what it may not read and how to stamp for its account. Before a refresh grants a new folder, each one's read
 *  denies that match inside it are stamped for its account (`stampRunningFor`), as STANDING stamps: noted and journaled
 *  before the stamp and taken off only after the account's reset, as rule 8c's late stamps are (lane WA's `noteStanding`,
 *  `holderOp`); never at the command's end, which would lift the account's other standing stamps with them. */
export interface RunningReads {
  readonly denyRead: readonly string[];
  /** How its denies are matched on the disk (a test's stand-in disk); the real one when absent. */
  readonly walk?: WalkOptions;
  /** What was stamped for it late, folded (rule 8c's watcher and the refresh share it). */
  readonly lateStamped: Set<string>;
  /** Stamps `paths` for its account as standing stamps; false when that can't be done (no SID, past the cap, the stamp failed). */
  stamp(paths: readonly string[]): Promise<boolean>;
}
const runningReads = new Set<RunningReads>();
/** The pool accounts this process holds now, every spawner of it, by `<leases folder>\0<principal>`, counted (rule 8d: an
 *  account locked by anyone else is another engine's command, or the reset task, which this process can't stamp for). */
const leasedHere = new Map<string, number>();
const leaseKey = (leasesDir: string, principal: string) => `${fold(leasesDir)}\0${principal}`;
/** Rule 8d: the generation each of this process's ended commands used, by account, until a different one is read (its reset
 *  remade it). The account's lock held while that generation is still the one marked used can only be its reset's: a lease
 *  takes only a generation not yet used, and this process held the lock from that lease to the command's end. */
const resetAskedHere = new Map<string, string>();
/** `tryLock` with why it gave no lock, where the store can say (`unavailable`: the lock file can't be opened, so nobody can
 *  lease the account either); a store that can't say reads every refusal as `held`. */
type LockWhy = { guard: { release(): void }; why?: undefined } | { guard: null; why: "held" | "unavailable" };
function lockWhy(store: LeaseStore, path: string): LockWhy {
  const ex = (store as LeaseStore & { tryLockEx?: (p: string) => LockWhy }).tryLockEx;
  if (ex !== undefined) return ex.call(store, path);
  const g = store.tryLock(path);
  return g === null ? { guard: null, why: "held" } : { guard: g };
}

/** Rule 8d, for whoever holds a pool account's lock on this engine's behalf: a command (its lease) and, with lane WA's
 *  session affinity, a binding kept while its session is idle. Marks the account as this process's own, so the refresh's
 *  probe (`otherEngineHolds`) doesn't take its lock for another engine's; the returned function lets it go (call it once,
 *  after the lock itself is let go). */
export function holdAccountHere(leasesDir: string, principal: string): () => void {
  const k = leaseKey(leasesDir, principal);
  leasedHere.set(k, (leasedHere.get(k) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (leasedHere.get(k) ?? 1) - 1;
    if (n <= 0) leasedHere.delete(k); else leasedHere.set(k, n);
  };
}

/** Rule 8d, for whatever an account may read with while a refresh grants a new folder: a running command and, with lane
 *  WA's session affinity, an idle binding (its standing stamps hold for the whole binding). Before a refresh writes an
 *  allow, every registered entry's read denies that match inside the new folder are stamped through its `stamp`; when one
 *  can't be, nothing is granted. The returned function unregisters it. */
export function holdReadsForRefresh(entry: RunningReads): () => void {
  runningReads.add(entry);
  return () => { runningReads.delete(entry); };
}
/** How many entries a refresh stamps for now (`holdReadsForRefresh`); a test's look at what a command left registered. */
export function refreshReadsCount(): number { return runningReads.size; }

/** The paths a command's read denies match at or under the new `fresh` folders, on the disk now: the literal ones, and
 *  each glob whose fixed part lies under one of them, or (a `**` right after its fixed part) re-based on it; a fixed-depth
 *  glob above one is expanded as it is (it lists only the folders it names). */
export function lateDeniesUnder(denyRead: readonly string[], fresh: readonly string[], o: WalkOptions = {}): string[] {
  const relevant: string[] = [];
  for (const d of denyRead) {
    const segs = win32.normalize(d).split("\\");
    const at = segs.findIndex((x) => GLOB.test(x));
    if (at < 0) { if (fresh.some((f) => winUnder(d, f))) relevant.push(d); continue; }
    const fixed = segs.slice(0, at).join("\\");
    if (fresh.some((f) => winUnder(fixed, f))) { relevant.push(d); continue; }
    const inside = fresh.filter((f) => winUnder(f, fixed));
    if (inside.length === 0) continue;
    if (segs[at] === "**") for (const f of inside) relevant.push([f, ...segs.slice(at)].join("\\"));
    else relevant.push(d);
  }
  if (relevant.length === 0) return [];
  return existingDeniesOf(relevant, o).paths.filter((x) => fresh.some((f) => winUnder(x, f)));
}

/** Before a refresh grants `fresh`: each running command's read denies inside them stamped for its account, as standing
 *  stamps (`RunningReads.stamp`). False when one can't be: then nothing is granted this time. */
async function stampRunningFor(fresh: readonly string[], extra: readonly string[] = []): Promise<boolean> {
  for (const run of [...runningReads]) {
    const paths = lateDeniesUnder([...run.denyRead, ...extra], fresh, run.walk).filter((x) => !run.lateStamped.has(fold(x)));
    if (paths.length === 0) continue;
    if (!(await run.stamp(paths))) return false;
    for (const x of paths) run.lateStamped.add(fold(x));
  }
  return true;
}
/** How long one refresh may take (srt-win's own process, never the command's wait: `NEW_FOLDERS_START_MS`). Long, as a
 *  refresh ended halfway leaves a new folder recorded with part of it not yet reached (the engine's next start finishes
 *  it); srt-win's lock is held for the whole of it, so a session grant meanwhile waits (`profileBusy`). */
export const NEW_FOLDERS_REFRESH_MS = 600_000;
/** How many new names one refresh names (`--only`), within the command line's length; the rest are readable after the
 *  engine's next start. */
export const NEW_FOLDERS_MAX = 100;

/** The literal paths the profile read grant in force excludes, from `srt-win profile status` (its `exclusions`: every
 *  protected path, built-in and added, of whichever run made the grant last), or [] when it can't be read or a grant
 *  is half-written (`in_progress`): then no per-exec deny is dropped. */
export function parseProfileExclusions(stdout: string): string[] {
  try {
    const o = JSON.parse(stdout) as { exclusions?: unknown; state?: unknown };
    if (o.state === "in_progress" || !Array.isArray(o.exclusions)) return [];
    return o.exclusions.filter((e): e is string => typeof e === "string").map((e) => e.replace(/^\\\\\?\\/, "")).filter((e) => !GLOB.test(e));
  } catch { return []; }
}

/** A command's plan while it runs (rule 3b): its caller, every folder its grants open to the sandbox group (its read
 *  grants AND its write roots: a root's group entry is srt-win's `MODIFY_NO_FDC`, read included), its literal read
 *  denies. */
interface PlanInFlight { readonly caller: string; readonly opens: readonly string[]; readonly denyRead: readonly string[]; readonly roots?: readonly string[] }
const plansInFlight = new Set<PlanInFlight>();
/** The folders the commands in flight open, every spawner of this process (a Windows peer folder's forget waits while one
 *  names its root: peer-roots-windows.ts). */
export function openedInFlight(): string[] { return [...plansInFlight].flatMap((p) => [...p.opens]); }
/** The WRITE roots the commands in flight were granted, every spawner of this process: what a forget of the person's
 *  roots leaves alone (a read grant, the home itself for a bot, keeps its own entries whatever a root's forget takes). */
function rootsInFlight(): string[] { return [...plansInFlight].flatMap((p) => [...(p.roots ?? [])]); }
/** Told each time a command's write roots are granted, with its caller (a Windows peer folder's record: a peer-only root
 *  a local session grants too is never forgotten). */
export const rootGrantListeners = new Set<(roots: readonly string[], caller: Caller) => void>();
/** Rule 3c: every write root this process has granted, by its folded path. A root is PERSISTENT (`acl grant
 *  --persistent`): its group entry, read included, stays after the command and the daemon, so a later command of
 *  another caller whose plan denies a folder above it stamps that root by name (`strayRoots`). */
const grantedRoots = new Map<string, string>();
/** The persistent roots THIS process granted in the person's folders (the home, outside the MOSS home and the temp
 *  folder; a peer's calls are left to their own record, peer-roots-windows.ts), with the launcher that granted each,
 *  and each caller's CURRENT roots (what its last command's plan named). The security reviewer's should-fix c on the
 *  fully automatic level: a persistent root's group entry outlives the command and the engine, and at that level the
 *  roots are the person's own folders. So they are forgotten (`acl forget`), never between two commands that both use
 *  one (a session's ten commands in a row grant each root once):
 *  - at the engine's start, whatever an earlier engine process OF THIS MOSS HOME left (a crash): each root in its record
 *    (`<moss home>\\run\\win-roots.json`, written before each grant), one `acl forget` each, before the first grant
 *    (`forgetWindowsRootsAtStart`); never another MOSS home's (a development and a release engine on one account),
 *    whose commands may be running (`acl forget --all` is `sandbox remove`'s alone);
 *  - at the engine's stop, every one; when this computer's level is lowered, every one; when a session ends, the ones
 *    no other caller's current plan names (`forgetWindowsRoots`, `windowsSessionEnded`);
 *  - after a command, a root that caller's earlier plan named and its new one doesn't (its own level lowered, a folder
 *    gone), when no other caller's current plan names it.
 *  Forgets run BEHIND the commands: none is ever waited for by a command but one of its own roots' (it is then granted
 *  again), and a root a command in flight opens is never forgotten. The cost: a forgotten root's next grant is its
 *  first again, which walks its tree (0.3 to 14 s for a populated home's roots at fully automatic on the runner; about
 *  21 s for a 10k-file tree, 34 s for 100k): once per engine start, level raise or new session after the last one
 *  using it ended. */
interface RootHere { readonly path: string; readonly mossHome: string; readonly deps: Pick<WinFencedDeps, "launcher" | "exec"> }
/** This MOSS home's record of the person's-folder roots its engines granted, written BEFORE each grant (so a crash's are
 *  in it) and pruned as each is forgotten: what `forgetWindowsRootsAtStart` forgets, and nothing else. */
export function windowsRootsRecordPath(mossHome: string): string { return join(mossHome, "run", "win-roots.json"); }
export function readRootsRecord(mossHome: string): string[] {
  try {
    const file = windowsRootsRecordPath(mossHome);
    const st = lstatSync(file);
    if (!st.isFile() || st.size > 1_000_000) return [];
    const j = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown; roots?: unknown };
    return j.version === 1 && Array.isArray(j.roots) ? j.roots.filter((x): x is string => typeof x === "string" && win32.isAbsolute(x)) : [];
  } catch { return []; }
}
/** Adds and removes roots in the record (a temporary name, then a rename); false when it can't be written. */
export function writeRootsRecord(mossHome: string, add: readonly string[], remove: readonly string[] = []): boolean {
  const now = readRootsRecord(mossHome);
  const gone = new Set(remove.map(fold));
  const next = now.filter((x) => !gone.has(fold(x)));
  for (const a of add) if (!gone.has(fold(a)) && !next.some((x) => fold(x) === fold(a))) next.push(a);
  if (next.length === now.length && next.every((x, i) => x === now[i])) return true;
  const file = windowsRootsRecordPath(mossHome);
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify({ version: 1, roots: next })}\n`, { flag: "wx" });
    renameSync(tmp, file);
    return true;
  } catch { try { rmSync(tmp, { force: true }); } catch { /* gone */ } return false; }
}
/** Roots a forget left because a command in flight opened them: forgotten when a command ends (the reviewer's nit). */
const deferredForgets = new Set<string>();
const rootsHere = new Map<string, RootHere>();
const currentRootsOf = new Map<string, Set<string>>();
/** The start duties' gate (see `forgetWindowsRootsAtStart`): armed by the daemon before its first locked srt-win call, opened when `startDuties` ends (or the wait runs out). */
let startGate: { promise: Promise<void>; open: () => void } | null = null;
export function expectStartDuties(maxWaitMs = 120_000): void {
  if (startGate !== null) return;
  let open!: () => void;
  const promise = new Promise<void>((r) => { open = r; });
  const t = setTimeout(open, maxWaitMs); (t as { unref?: () => void }).unref?.();
  startGate = { promise, open };
}
/** For tests: the gate as if no engine had armed it. */
export function resetStartDuties(): void { startGate?.open(); startGate = null; }
const startGateOpen = (): Promise<void> => startGate?.promise ?? Promise.resolve();
/** Resolves when the start duties' gate is open (at once when no engine armed it): for a caller outside this module that runs a locked srt-win call at start. */
export const startDutiesDone = startGateOpen;
/** The forgets running now, by root: a command that grants one of these waits for it (its own root), no other. */
const forgetting = new Map<string, Promise<boolean>>();
/** How many times each root got its FIRST grant in this process (not a persistent root when it was granted): tests. */
const firstGrants = new Map<string, number>();
export function windowsFirstGrants(): ReadonlyMap<string, number> { return firstGrants; }
/** Resolves once every grant, revoke and forget this process started has ended (tests: srt-win's list read after it). */
export async function windowsGrantsSettled(): Promise<void> {
  await grantsInTurn(async () => {});
  await Promise.all([...forgetting.values()]);
}
/** The roots this process granted that are still to be forgotten (tests and the log). */
export function windowsRootsHere(): string[] { return [...rootsHere.values()].map((x) => x.path); }
/** Starts the forget of each of `keys` that this process granted, no caller's current plan names, no command in flight
 *  opens and no forget runs on already, all in this one synchronous step (a command adds its flight and looks for its
 *  roots' forgets in one too: either it waits for this forget, or this forget sees its flight and leaves the root).
 *  Resolves when the ones started end. */
function forgetBehind(keys: Iterable<string>, log?: (line: string) => void): Promise<unknown> {
  const named = new Set<string>();
  for (const set of currentRootsOf.values()) for (const k of set) named.add(k);
  const open = rootsInFlight();
  const started: Promise<boolean>[] = [];
  for (const key of keys) {
    const x = rootsHere.get(key);
    if (x === undefined || named.has(key)) { deferredForgets.delete(key); continue; }
    if (forgetting.has(key)) continue;
    if (open.some((p) => winUnder(p, x.path) || winUnder(x.path, p))) { deferredForgets.add(key); continue; }
    deferredForgets.delete(key);
    const p = (async () => {
      let r: { code: number; stdout: string; stderr: string };
      try { r = await x.deps.exec([x.deps.launcher, "acl", "forget", "--json", x.path], { timeoutMs: 600_000 }); }
      catch (e) { r = { code: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) }; }
      if (!forgetDone(r, x.path)) {
        log?.(`[win-fence] the write grant on ${x.path} couldn't be taken back (srt-win acl forget exited ${r.code}); tried again at the stop`);
        return false;
      }
      rootsHere.delete(key);
      grantedRoots.delete(key);
      writeRootsRecord(x.mossHome, [], [x.path]);
      return true;
    })().finally(() => { forgetting.delete(key); });
    forgetting.set(key, p);
    started.push(p);
  }
  return Promise.all(started);
}
/** At the engine's stop ("stop", waiting at most `waitMs`) or when this computer's level is lowered ("lowered", not
 *  waited for): every root this process granted in the person's folders is forgotten, but one a command in flight
 *  opens (every caller's next command draws and grants again what its level gives). What is left is returned and said. */
export async function forgetWindowsRoots(why: "stop" | "lowered", o: { log?: (line: string) => void; waitMs?: number } = {}): Promise<string[]> {
  currentRootsOf.clear();
  if (rootsHere.size === 0) return [];
  const pass = forgetBehind([...rootsHere.keys()], o.log);
  if (why === "lowered") { void pass.then(() => { if (rootsHere.size > 0) o.log?.(`[win-fence] ${rootsHere.size} write grant(s) left in place at the level's drop (a command running, or srt-win not confirming)`); }); return windowsRootsHere(); }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<void>((done) => { timer = setTimeout(done, o.waitMs ?? 60_000); });
  await Promise.race([pass, over]).finally(() => clearTimeout(timer));
  const still = windowsRootsHere();
  if (still.length > 0) o.log?.(`[win-fence] ${still.length} write grant(s) of this engine's commands left in place at its stop: ${still.slice(0, 5).join(", ")}${still.length > 5 ? ", …" : ""}`);
  return still;
}
/** Sandboxed commands of this process past the gate below and not yet ended, every spawner's. */
const commandsInside = new Set<object>();
/** The setups of this process under way that hold new commands back (`holdCommandsForSetup`); another process's is its `repair` mark. */
const setupHolds = new Set<object>();
/** The most a setup holds commands back: one that takes longer than this lets them go, and they run as they did before there was a hold. */
export const SETUP_HOLD_MAX_MS = 20 * 60_000;
/** What a command's live output says while it waits for a Repair, and what its result says after. */
export const SETUP_WAIT_LINE = "moss: waiting for the sandbox's Repair to finish; the command then runs by itself";
export const setupWaitedLine = (ms: number): string => `moss: waited ${ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`} for the sandbox's Repair to finish\n`;

/** While the sandbox is set up again, a command that comes, in this app or the other one, waits at its start instead of ending the setup: its
 *  grants (kept between commands) would make srt-win refuse the setup's own launches. Held until `release` (always called: however the setup
 *  ends), at most `maxMs`, and never past this process. A command approved to run outside the sandbox has no part in it and isn't held. */
export function holdCommandsForSetup(o: { marks?: SandboxMarks; maxMs?: number; log?: (line: string) => void } = {}): { release(): void } {
  const hold = {};
  const mark = o.marks?.hold("repair");
  setupHolds.add(hold);
  const release = (): void => { clearTimeout(timer); setupHolds.delete(hold); mark?.release(); };
  const timer = setTimeout(() => { o.log?.("[win-fence] the sandbox's setup is still under way: the commands that waited for it go on"); release(); }, o.maxMs ?? SETUP_HOLD_MAX_MS);
  (timer as { unref?: () => void }).unref?.();
  return { release };
}
const setupUnderWay = (marks?: SandboxMarks): boolean => setupHolds.size > 0 || marks?.there("repair") === true;
/** Waits until no setup holds commands back, or `signal` is aborted. */
async function setupsOver(marks?: SandboxMarks, signal?: AbortSignal): Promise<void> {
  while (setupUnderWay(marks) && signal?.aborted !== true) await Bun.sleep(100);
}
/** Told true when the first command waits for a setup, false when none does any more: the person's one line. */
let waitingChanged: ((now: boolean) => void) | undefined;
let commandsWaiting = 0;
export function onCommandsWaitingForSetup(told: ((now: boolean) => void) | undefined): void { waitingChanged = told; }
const waitingBy = (n: 1 | -1): void => {
  commandsWaiting += n;
  if (commandsWaiting !== (n === 1 ? 1 : 0)) return;
  try { waitingChanged?.(n === 1); } catch { /* a listener never fails a command */ }
};
/** Before Windows' prompt: whether every command of this app that runs now has ended within `ms`. Ones that start meanwhile don't count: they
 *  are waited for once the prompt is answered. */
export async function commandsNowEnd(ms = 60_000): Promise<boolean> {
  const now = [...commandsInside];
  for (const until = Date.now() + ms; now.some((c) => commandsInside.has(c)); await Bun.sleep(100)) if (Date.now() >= until) return false;
  return true;
}

/** Before the sandbox is set up AGAIN (Repair, an update): srt-win refuses to run a command (setup's own first logon and COM probe are two) while any write grant is
 *  kept between sessions, and the ones kept for a bot's own folders (under the MOSS home, the temp folder) stay across engine runs, and so does the read grant
 *  on the person's profile. They are all let go (`acl forget --all`, `profile forget`, both with this engine's own pid as the one holder that doesn't count),
 *  and this process's record of them with them: every command's own grant puts back what it needs (a root's first grant walks its tree again).
 *  - "running": a command of either app still runs after a minute (its roots are in use; new ones are held back, `holdCommandsForSetup`), or another engine's (the other app's) holds a kept grant past the wait below. Nothing
 *    was let go that mattered and the setup isn't started: the person is told in one sentence to try again when it has finished.
 *  - srt-win answers 22 while a live holder is on a grant (a command that ended a moment ago keeps its stamps until its account's reset has run: a minute or two):
 *    it is asked again for up to `budgetMs` (default five minutes, the same wait and sentence as `retryWhileBusy`'s), each try in turn with the other grants
 *    and not holding them between tries.
 *  - "refused": srt-win would not let them go for another reason: the setup isn't started either (it would end "didn't finish"). */
export async function forgetKeptWriteGrants(
  deps: Pick<WinFencedDeps, "launcher" | "exec" | "marks">,
  log?: (line: string) => void,
  o: { budgetMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void>; runningMs?: number } = {},
): Promise<"done" | "running" | "refused"> {
  // Either app's: the other one's are its `commands` mark.
  const running = (): boolean => commandsInside.size > 0 || deps.marks?.there("commands") === true;
  for (const until = Date.now() + (o.runningMs ?? 60_000); running() && Date.now() < until; ) await Bun.sleep(100);
  if (running()) { log?.("[win-fence] a command is running: the kept write grants stay for now"); return "running"; }
  await forgetWindowsRoots("stop", { ...(log !== undefined ? { log } : {}), waitMs: 60_000 });
  if (plansInFlight.size > 0) { log?.("[win-fence] a command is running: the kept write grants stay for now"); return "running"; }
  const me = String(process.pid);
  const once = (argv: readonly string[]) => deps.exec([...argv], { timeoutMs: 600_000 }).catch((e: unknown) => ({ code: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) }));
  // One try: the write grants, then the profile read grant, in turn with the engine's other grants; the answer says which one was refused.
  const attempt = () => grantsInTurn(async () => {
    const w = await once([...sessionForgetArgs(deps.launcher), "--unless-held-by-others", me]);
    if (w.code !== 0) return { code: w.code, what: "the kept write grants (srt-win acl forget --all)" };
    grantedRoots.clear();
    rootsHere.clear();
    rootsSeeded.delete(deps.launcher);
    const p = await once([deps.launcher, "profile", "forget", "--unless-held-by-others", me]);
    return { code: p.code, what: "the profile read grant (srt-win profile forget)" };
  });
  const { result } = await retryWhileBusy(attempt, { ...(log !== undefined ? { say: log } : {}), ...(o.budgetMs !== undefined ? { budgetMs: o.budgetMs } : {}), ...(o.pollMs !== undefined ? { pollMs: o.pollMs } : {}), ...(o.sleep !== undefined ? { sleep: o.sleep } : {}) });
  if (result.code === 22 || result.code === 24) { log?.(`[win-fence] ${result.what} still held after the wait: a command of another engine is running`); return "running"; }
  if (result.code !== 0) { log?.(`[win-fence] ${result.what} couldn't be let go (exit ${result.code})`); return "refused"; }
  if (plansInFlight.size > 0 || running()) { log?.("[win-fence] a command started while the grants were let go"); return "running"; }
  // This process's record that the profile grant is made goes with it: its next command makes it again.
  profileGrants.clear();
  grantedExcludes.clear();
  for (const w of newFolderWatches.values()) w.watch.reset();
  newFolderWatches.clear();
  return "done";
}
/** A session ended: the roots its current plan named that no other caller's names are forgotten, behind. */
export function windowsSessionEnded(sessionId: string, log?: (line: string) => void): void {
  const key = `session:${sessionId}`;
  const had = currentRootsOf.get(key);
  if (had === undefined) return;
  currentRootsOf.delete(key);
  void forgetBehind(had, log);
}
/** At the engine's start, before its first grant (in turn with the grants: the first command waits for it): the roots
 *  this MOSS home's record names (an earlier engine process of it left them: a crash, a stop out of time) are forgotten
 *  one by one (`acl forget --json <path>`), and each confirmed leaves the record. Never another MOSS home's roots: a
 *  second engine on the account keeps its running command's writes (the Windows reviewer's should-fix 1). A root a
 *  command of this process opens is left (none at a real start). Returns what was forgotten and what was left. */
export function forgetWindowsRootsAtStart(deps: Pick<WinFencedDeps, "launcher" | "exec">, mossHome: string, log?: (line: string) => void): Promise<{ forgotten: string[]; left: string[] }> {
  return grantsInTurn(async () => {
    // Every srt-win call that takes its lock first runs the launcher's own crash recovery, which lifts a dead engine's stamps for EVERY account. So no such call
    // is made before the start reap has answered (or timed out): this one waits for `startDuties` when the daemon said it will run them (`expectStartDuties`).
    await startGateOpen();
    const forgotten: string[] = [];
    const left: string[] = [];
    const open = rootsInFlight();
    for (const path of readRootsRecord(mossHome)) {
      if (open.some((p) => winUnder(p, path) || winUnder(path, p))) { left.push(path); continue; }
      let r: { code: number; stdout: string; stderr: string };
      try { r = await deps.exec([deps.launcher, "acl", "forget", "--json", path], { timeoutMs: 600_000 }); }
      catch (e) { r = { code: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) }; }
      if (!forgetDone(r, path)) { left.push(path); continue; }
      forgotten.push(path);
      rootsHere.delete(fold(path));
      grantedRoots.delete(fold(path));
      for (const set of currentRootsOf.values()) set.delete(fold(path));
    }
    // A bot's command used to be granted write on `scratch\\_` (the folder of the sessions without a bot) as a persistent root, which no record names (it is
    // in the MOSS home): one forget of that exact path at every start takes a grant an earlier engine left. `absent` (the usual answer) is done; it is never
    // part of what this returns, and a command that opens it is not waited for.
    const storeScratch = win32.join(mossHome, "scratch", "_");
    if (!open.some((p) => winUnder(p, storeScratch) || winUnder(storeScratch, p))) {
      try {
        const r = await deps.exec([deps.launcher, "acl", "forget", "--json", storeScratch], { timeoutMs: 600_000 });
        if (!forgetDone(r, storeScratch)) log?.(`[win-fence] a write grant on ${storeScratch} (an earlier engine's) couldn't be confirmed taken back at the start (srt-win acl forget exited ${r.code})`);
        else { rootsHere.delete(fold(storeScratch)); grantedRoots.delete(fold(storeScratch)); }
      } catch (e) { log?.(`[win-fence] a write grant on ${storeScratch} (an earlier engine's) couldn't be taken back at the start: ${e instanceof Error ? e.message : String(e)}`); }
    }
    writeRootsRecord(mossHome, [], forgotten);
    if (left.length > 0) log?.(`[win-fence] ${left.length} write grant(s) an earlier engine of this MOSS home left couldn't be taken back at the start: ${left.slice(0, 5).join(", ")}`);
    return { forgotten, left };
  });
}
/** Rule 3c across a restart (the WS4 reviewer's item 2): srt-win keeps the roots it granted for this user (`user status`,
 *  `persistent_grants.roots`, and `pending` for an absent volume) after the engine that granted them is gone, so the
 *  record is seeded from that list once per process and launcher, before any command's plan is drawn. A seed that
 *  fails is not kept: the next command reads it again. */
const rootsSeeded = new Map<string, Promise<boolean>>();
/** The persistent roots srt-win lists for the calling user, as plain paths (`persistent_grants.roots`, and `pending`
 *  when present); null when the output isn't that shape (not JSON, no `persistent_grants` object, `roots` not a list
 *  of strings, `pending` present but not one): the seed then counts as failed, never as an empty list (the WS5
 *  reviewer's should-fix 2). */
export function parsePersistentRoots(stdout: string): string[] | null {
  let o: unknown;
  try { o = JSON.parse(stdout); } catch { return null; }
  if (typeof o !== "object" || o === null) return null;
  const g = (o as { persistent_grants?: unknown }).persistent_grants;
  if (typeof g !== "object" || g === null) return null;
  const { roots, pending } = g as { roots?: unknown; pending?: unknown };
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string" && x.length > 0);
  if (!strings(roots) || (pending !== undefined && !strings(pending))) return null;
  return [...roots, ...(pending ?? [])].map((x) => x.replace(/^\\\\\?\\/, ""));
}
/** The roots this process granted that lie strictly under one of `denyRead` without being denied by name there, and
 *  under none of the command's own folders (`own`): each gets a read deny of its own for the command. */
export function strayRoots(granted: Iterable<string>, denyRead: readonly string[], own: readonly string[]): string[] {
  const same = (a: string, b: string) => win32.normalize(a).toUpperCase() === win32.normalize(b).toUpperCase();
  return [...granted].filter((g) => !own.some((o) => winUnder(g, o)) && !denyRead.some((d) => same(d, g)) && denyRead.some((d) => winUnder(g, d)));
}
/** The roots this process granted that lie strictly under a place the person's rules hold (`held`: what exists of them now) without being denied by name
 *  there, and that are not the command's own roots or read grants (`own`; those are `personRootsUnder`'s): each gets a read deny of its own for the
 *  command, since the root's own allow would beat the deny it inherits, whoever's folder it lies in. */
export function strayRootsUnder(granted: Iterable<string>, held: readonly string[], own: readonly string[]): string[] {
  const same = (a: string, b: string) => win32.normalize(a).toUpperCase() === win32.normalize(b).toUpperCase();
  return [...granted].filter((g) => !own.some((o) => same(o, g)) && !held.some((d) => same(d, g)) && held.some((d) => winUnder(g, d)));
}
/** The command's own roots and read grants that lie at or under a place the person's rules deny (`held`: what exists of them
 *  now): each is denied by name for the command and left out of its grant's exceptions, so a grant never re-opens a rule. */
export function personRootsUnder(held: readonly string[], own: readonly string[]): string[] {
  return held.length === 0 ? [] : uniq(own).filter((g) => held.some((d) => winUnder(g, d)));
}
const callerKey = (c: Caller): string => c.kind === "session" ? `session:${c.sessionId}` : c.kind === "plugin" ? `plugin:${c.pluginId}` : c.kind;
/** Two commands of different callers where one's read grant lies STRICTLY under the other's read deny and the other
 *  doesn't deny that very folder too. Windows orders an object's explicit deny before its explicit allow, and a
 *  closer inherited entry before a farther one: a grant on the denied folder itself (a bot's on the MOSS home beside a
 *  coding session's deny of it), or on a folder the other denies by name (another session's folder that existed when
 *  the other started), is still refused to it; only a deeper grant beneath a farther deny (a folder made since) would
 *  open to it. */
export function grantsConflict(x: PlanInFlight, y: PlanInFlight): boolean {
  return grantsConflictPair(x, y) !== undefined;
}
/** `grantsConflict`, naming the pair that collided: the folder one command opens (`opens`) and the read deny of the other it lies under (`deny`). */
export function grantsConflictPair(x: PlanInFlight, y: PlanInFlight): { opens: string; deny: string } | undefined {
  if (x.caller === y.caller) return undefined;
  const same = (a: string, b: string) => win32.normalize(a).toUpperCase() === win32.normalize(b).toUpperCase();
  const pair = (a: PlanInFlight, b: PlanInFlight): { opens: string; deny: string } | undefined => {
    for (const g of a.opens) {
      if (b.denyRead.some((d) => same(d, g))) continue;
      const d = b.denyRead.find((e) => winUnder(g, e));
      if (d !== undefined) return { opens: g, deny: d };
    }
    return undefined;
  };
  return pair(x, y) ?? pair(y, x);
}

/** Rules 4 and 7 around a root its caller checks by identity (`identityChecked`, a Windows peer folder): the write deny
 *  patterns rule 4 still walks (none whose fixed part lies in that root), which of their matches it keeps (none in that
 *  root), what is stamped there instead (the caller's record), and the roots rule 7's path-based belts still cover. */
export function checkedRootSplit(denyWrite: readonly string[], roots: readonly string[], checked?: { readonly root: string; readonly stamped: readonly string[] }): {
  walk: string[]; keep: (path: string) => boolean; stamped: readonly string[]; beltRoots: string[];
} {
  if (checked === undefined) return { walk: [...denyWrite], keep: () => true, stamped: [], beltRoots: [...roots] };
  const byCaller = (p: string) => winUnder(p, checked.root);
  return {
    walk: denyWrite.filter((d) => !byCaller(d.split(/[*?[]/)[0]!.replace(/[\\/]+$/, ""))),
    keep: (p) => !byCaller(p),
    stamped: checked.stamped,
    beltRoots: roots.filter((x) => fold(x) !== fold(checked.root)),
  };
}

/** The session grants this process holds (`acl grant --holder-pid <this pid>`), counted across every spawner in it
 *  (the daemon has more than one: the bot shell's and the computer node's). srt-win's `acl revoke --holder-pid`
 *  releases ALL of a holder's grants and its holds on the kept roots, so a command that ended revoking while another
 *  ran would take that one's read grants from under it (the reviewer's finding 5). The revoke runs only when the last
 *  command of this process ends; until then a root granted by an ended command stays granted, as a persistent root
 *  does anyway (only a token carrying the root's capability SID writes there). */
const heldGrants = { inFlight: 0, chain: Promise.resolve() as Promise<unknown> };
/** `f` after every grant and revoke this process started before it: a revoke never lands between another command's
 *  count and its grant. */
/** srt-win's answer while another process writes or removes the profile read grant: exit 25, its JSON code
 *  `profile_operation_in_progress`. Only that one is tried again. */
/** What a command's live output says while its session grant waits for another process's profile operation. */
export const PROFILE_BUSY_WAIT_LINE = "moss: waiting for the sandbox's setup to finish (its read access to your profile is being changed)";

export function profileBusy(r: { code: number; stdout: string; stderr: string }): boolean {
  return r.code === 25 && `${r.stderr}\n${r.stdout}`.includes("\"code\":\"profile_operation_in_progress\"");
}

function grantsInTurn<T>(f: () => Promise<T>): Promise<T> {
  const next = heldGrants.chain.then(f, f);
  heldGrants.chain = next.catch(() => {});
  return next;
}

/** The Windows leg of the fenced spawner. */
/** The account's stamps this process holds (`acl stamp --holder-pid`), kept after a command ends and taken off when the account's reset
 *  has confirmed that none of its processes remains, at its next lease, or when the engine ends (the launcher's recovery does it for a dead
 *  holder). Keyed by pool folder and account. */
interface Standing { sid: string; paths: Set<string>; /** The same paths by kind (a deny on read or on write). */ read: Set<string>; write: Set<string>; restoring: Promise<void> | null; /** The put-away walk for names that did not exist yet (a survivor could have made one): run once nothing of the account remains. */ afterReset?: () => void;
  /** Whether the account's reset has ended every process of it and no command holds it now (its stamps may come off), and the restore itself: for `stopStandingStamps`, which has no spawner at hand. */
  liftIfSafe?: (end: number) => Promise<void> }
/** The most paths an account's stamps (and its journal) carry. A stamp that would carry more is refused: a path with no record is a path no restore or heal ever takes off. */
export const MAX_STAMPED_PATHS = 50_000;
/** A journal larger than this is not read (the cap's paths at a long path each fit). */
const JOURNAL_MAX_BYTES = 20_000_000;
const standingStamps = new Map<string, Standing>();
/** One holder (this process) stamps one path for several accounts. Since srt-win's patch 0007 each hold records the account it stands for, so `acl restore --holder-pid P
 *  --sandbox-user-sid S` takes off S's ACEs and records alone and another account's stay recorded; before it, the restore released every account's record of P while dropping
 *  only S's ACEs, which left the other account's inheritable deny on the disk with no record to lift it (the residue of rule 8c). Stamps and restores of this process still run
 *  one at a time (srt-win's own lock serialises them too; this keeps the order the engine meant). */
let holderChain: Promise<unknown> = Promise.resolve();
function holderOp<T>(fn: () => Promise<T>): Promise<T> {
  const run = holderChain.then(fn, fn);
  holderChain = run.catch(() => undefined);
  return run;
}
/** Resolves when every account's stamps this process holds have been taken off (after their resets), or after `timeoutMs`: for a test that looks at
 *  the person's folders right after a command. */
/** An engine that ended (a test of what the next start finds): the stamps it held are the launcher's recovery's now, not this process's. */
export function dropStandingStamps(): void { standingStamps.clear(); }
/** A graceful stop of the engine: the stamps this process holds come off (through the same serialised queue as every stamp), but only for an account whose reset has ended
 *  every process of it and that no command holds, because a process a command left outside its job is what they bind. Waits up to `timeoutMs` for the resets; what
 *  is still standing then is left to the next start (it lifts a dead engine's stamps once the account's reap is confirmed). Said, not thrown. */
export async function stopStandingStamps(timeoutMs = 60_000): Promise<void> {
  for (const end = Date.now() + timeoutMs; standingStamps.size > 0 && Date.now() < end; ) {
    const lifting: Promise<void>[] = [];
    for (const e of [...standingStamps.values()]) {
      if (e.restoring !== null) lifting.push(e.restoring);
      else if (e.liftIfSafe) lifting.push(e.liftIfSafe(end));
    }
    // Bounded by the deadline whatever one restore is doing (a restore may take up to its own 120 s).
    await Promise.race([Promise.all(lifting), new Promise((r) => setTimeout(r, Math.max(0, end - Date.now())))]);
    if (standingStamps.size > 0) await new Promise((r) => setTimeout(r, 250));
  }
  if (standingStamps.size > 0) console.error(`[win-fence] ${standingStamps.size} account(s) still carry this engine's stamps at its stop (their reset was not confirmed); the next start lifts them once it has reaped the account`);
}
export async function settleStandingStamps(timeoutMs = 240_000): Promise<void> {
  for (const end = Date.now() + timeoutMs; standingStamps.size > 0 && Date.now() < end; ) {
    await Promise.all([...standingStamps.values()].map((e) => e.restoring ?? Promise.resolve()));
    if (standingStamps.size > 0) await new Promise((r) => setTimeout(r, 500));
  }
}

/** The launcher's last full digest verdict per path, with the identity of the file it was read from (`launcherIdentity`). */
const launcherSeen = new Map<string, { key: string; problem: string | null }>();
/** A file's identity as its metadata gives it (size, times, file id): another file, or the same one written since, gives another. */
function launcherIdentity(st: Stats): string | null {
  return st.isFile() ? `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.birthtimeMs}:${st.ino}:${st.dev}` : null;
}

/** Whether the launcher and the install were in order at the last look, by launcher and install marker: what `available` answers with. */
const installSeen = new Map<string, boolean>();

/** Said first where a command ran in PowerShell for want of Git Bash. */
const NO_BASH_NOTE = "moss: ran in PowerShell (no Git Bash here)\n";

export function winFencedSpawner(o: {
  fence: MossFence; deps: WinFencedDeps; bots?: () => readonly string[]; grantAhead?: boolean;
  /** A Windows peer folder (peer-folder-windows.ts): the caller walks this root itself, before the run (`stamped`, the held
   *  entries it recorded by identity, is what rule 4 stamps there) and after it (by identity, not by path), so rule 4's
   *  walk and rule 7's belts skip it. */
  identityChecked?: { readonly root: string; readonly stamped: readonly string[]; readonly verify?: () => string | undefined };
}): FencedSpawner {
  const { fence, deps } = o;
  const standing = standingStamps;
  let groupNow: string | null | undefined; // the sandbox group's SID, looked up once per engine start (`comBlockProblem`)
  let comChecked: { at: number; problem: string | null } | null = null; // the COM block's last look (`comBlockProblem`)
  const refuse = (reason: string): FencedRunResult => ({ kind: "refused", reason: `a fenced process can't be started here: ${reason}` });
  /** The launcher's digest check as a synchronous look has it (`available` before anything was seen): the verdict of the last full read while the file is the same one (`launcherIdentity`), else a full read here. */
  const launcherNow = (): string | null => {
    if (deps.launcherProblemLater === undefined) return deps.launcherProblem();
    let key: string | null;
    try { key = launcherIdentity(statSync(deps.launcher)); } catch { key = null; }
    const seen = launcherSeen.get(deps.launcher);
    if (key !== null && seen?.key === key) return seen.problem;
    const problem = blocking("win fence: launcher digest read", () => deps.launcherProblem());
    if (key !== null) launcherSeen.set(deps.launcher, { key, problem });
    return problem;
  };
  /** The full digest check, the launcher read off the event loop: every launch's. */
  const launcherFresh = async (): Promise<string | null> => {
    if (deps.launcherProblemLater === undefined) return deps.launcherProblem();
    // Take the metadata snapshot before the digest as on the synchronous path.
    // Even this stat can wait seconds on Windows. The digest is always read,
    // including when no identity could be obtained for the status cache.
    const key = await during("win fence: launcher identity", () =>
      statAsync(deps.launcher).then(launcherIdentity).catch(() => null));
    const problem = await deps.launcherProblemLater();
    if (key !== null) launcherSeen.set(deps.launcher, { key, problem });
    else launcherSeen.delete(deps.launcher);
    return problem;
  };
  const installMarkerAt = (): string | null => deps.ownerSid !== null && deps.programData !== null ? installMarkerPath(deps.programData, deps.ownerSid) : null;
  /** Rule 1's first half, judged: the pinned launcher and this owner's install. */
  const installOf = (problem: string | null, markerText: string | null): { marker: InstallMarker } | { why: string } => {
    if (problem !== null) return { why: setupBashRefusal(problem) };
    if (deps.ownerSid === null) return { why: "the user's SID can't be read" };
    if (deps.programData === null) return { why: "ProgramData can't be resolved" };
    const marker = parseInstallMarker(markerText);
    if (marker === null || marker.ownerSid !== deps.ownerSid || marker.members.length === 0) return { why: setupBashRefusal(null) };
    if (marker.members.some((m) => m.principalSid === null)) return { why: setupBashRefusal("a principal's SID isn't recorded") };
    return { marker };
  };
  const seenKey = (): string => `${deps.launcher}\0${installMarkerAt() ?? ""}`;
  const noted = <T extends { marker: InstallMarker } | { why: string }>(got: T): T => { installSeen.set(seenKey(), !("why" in got)); return got; };
  /** Rule 1's first half: the pinned launcher and this owner's install. */
  const install = (): { marker: InstallMarker } | { why: string } => {
    const problem = launcherNow();
    const at = problem === null ? installMarkerAt() : null;
    return noted(installOf(problem, at === null ? null : deps.readFile(at)));
  };
  /** `install` with the files read off the event loop, the launcher's digest read in full (a launch, a start duty, the reset watches). */
  const installLater = async (): Promise<{ marker: InstallMarker } | { why: string }> => {
    const problem = await launcherFresh();
    const at = problem === null ? installMarkerAt() : null;
    return noted(installOf(problem, at === null ? null : deps.readFileLater !== undefined ? await deps.readFileLater(at).catch(() => null) : deps.readFile(at)));
  };
  /** `install` off the event loop: the last full digest verdict while the file is the same one, else a full read; the marker read every time. For
   *  what starts nothing (`available`, another engine's holds): a launch calls `installLater`, which hashes the launcher every time. */
  const installSoon = async (): Promise<{ marker: InstallMarker } | { why: string }> => {
    if (deps.launcherProblemLater === undefined) return install();
    const key = await during("win fence: launcher identity", () => statAsync(deps.launcher).then(launcherIdentity).catch(() => null));
    const seen = launcherSeen.get(deps.launcher);
    if (key === null || seen?.key !== key) return installLater();
    const at = seen.problem === null ? installMarkerAt() : null;
    return noted(installOf(seen.problem, at === null ? null : deps.readFileLater !== undefined ? await deps.readFileLater(at).catch(() => null) : deps.readFile(at)));
  };
  let looking: Promise<unknown> | undefined;
  /** One look at a time, off the event loop; what it finds is the next answer of `available`. */
  const lookAgain = (): Promise<unknown> => (looking ??= installSoon().catch(() => undefined).finally(() => { looking = undefined; }));
  /** Whether a fenced process can be started here, as last seen, and looked at again meanwhile. Asked at every permission check: the launcher's
   *  metadata alone once took 8.5 s there on a busy disk, with the engine standing still. It only decides whether to try or to ask the person;
   *  `run` checks the launcher and the install in full before every start, so a sandbox removed since is refused there. */
  const availableNow = (): boolean => {
    const seen = deps.launcherProblemLater === undefined ? undefined : installSeen.get(seenKey());
    if (seen === undefined) return !("why" in install());
    void lookAgain();
    return seen;
  };
  // Reset polls only need to know whether the installation is still there.
  // Never reuse a failure to release anything. Recheck the marker every time,
  // and do a full check for an unknown or changed image. Launches and setup
  // still call installLater directly, always hashing the image.
  const installedForReset = async (): Promise<boolean> => {
    const seen = launcherSeen.get(deps.launcher);
    if (deps.launcherProblemLater && seen?.problem === null) {
      const key = await statAsync(deps.launcher).then(launcherIdentity).catch(() => null);
      if (key !== null && key === seen.key) {
        const path = installMarkerAt();
        const text = path === null ? null : deps.readFileLater ? await deps.readFileLater(path).catch(() => null) : deps.readFile(path);
        if ("marker" in installOf(null, text)) return true;
      }
    }
    return "marker" in await installLater();
  };
  // The read half of the Mac's fence (rule 8): the principal reads the user's home as a Mac command does, through
  // srt-win's profile read grant, which never grants the key and credential stores, browser data or the registry hives
  // (they get a read deny instead). Written once per daemon, before its first command (srt-win refuses to change it
  // while a session it holds runs): a folder made in the home after it is not readable until the next daemon start.
  /** The machine-wide install record's sandbox user (`HKLM\SOFTWARE\sandbox-runtime`, `SandboxUserSid`, which
   *  srt-win's `acl grant --persistent` checks its `--sandbox-user-sid` against): read from the registry, where every
   *  user may read it, because `srt-win user status` withholds that record from a standard user (it carries no owner;
   *  only the per-principal records do). Read at each command (a `setup --force` may change it). */
  const installedSandboxSid = async (): Promise<string | null> => {
    const r = await deps.exec(["reg", "query", "HKLM\\SOFTWARE\\sandbox-runtime", "/v", "SandboxUserSid"], { timeoutMs: 15_000 });
    if (r.code !== 0) return null;
    const m = /SandboxUserSid\s+REG_SZ\s+(S-1-[0-9-]+)/i.exec(r.stdout);
    return m ? m[1]! : null;
  };
  // Rule 8's floor, kept in the profile read grant itself (`--exclude`: never granted, a read deny of its own, kept
  // while the grant is): every literal path of the fenced read set inside the home that exists when the grant is made.
  // The set is a bot's (`profileExcludes`): bots read the most, so what a bot may not read, no caller may. Two things
  // follow:
  //  - What the daemon writes WHILE a command runs (the reviewer's finding 2): with an exclusion beneath it, each
  //    folder on the way is granted child by child instead of whole, so a file the daemon makes there later (a
  //    settings or secrets file written to a temporary name and renamed over the old one, a new one) carries no
  //    grant at all, unreadable to a running command until the daemon's next start grants what is readable again.
  //  - Speed: a per-exec read deny under the profile grant is also stamped on every allow the grant recorded beneath
  //    it, then taken off after (srt-win's deny expansion: seconds a command); what is excluded here needs no per-exec
  //    deny at all (`perExecReadDenies`).
  // The profile grant covers the account's profile and nothing outside it: srt-win refuses an `--exclude` that is not inside it ("--exclude: 'X' is not
  // inside the profile 'P'") and then makes no grant at all. A folder outside the profile (a MOSS home on another drive) has nothing to exclude, so once
  // srt-win has named the profile, the list is cut to what is inside it (the first answer names the profile; the grant is asked once more).
  // Start with the process token’s account profile, falling back to USERPROFILE. The launcher can still correct it.
  let profileRoot: string | null = deps.profileDir ?? (process.platform === "win32" ? process.env.USERPROFILE ?? null : null);
  const insideProfile = (p: string): boolean => profileRoot === null || insideFolded(p, profileRoot);
  const excludeCandidates = (): string[] => uniq([...profileExcludeCandidates(fence), ...(homeReadDenies.get(grantKey) ?? [])]);
  const profileExcludes = (): string[] => blocking("win fence: profile excludes look", () => excludeCandidates().filter((p) => (deps.pathExists ?? existsSync)(p)).filter(insideProfile).slice(0, 400));
  /** The same for a running command's look, every few seconds: whether each is there is asked off the event loop, and whether a place that is there lies in
   *  the profile is asked of Windows once per place (`foldedSpelling`: a long name, for which Windows can take seconds). */
  const insideOnce = new Map<string, boolean>();
  const profileExcludesLater = async (): Promise<string[]> => {
    const all = excludeCandidates();
    const there = await Promise.all(all.map((p) => (deps.pathExists !== undefined ? deps.pathExists(p) : statAsync(p).then(() => true, () => false))));
    return all.filter((p, i) => {
      if (!there[i]) return false;
      const key = `${profileRoot ?? ""}\u0000${p}`;
      let inside = insideOnce.get(key);
      if (inside === undefined) insideOnce.set(key, (inside = insideProfile(p)));
      return inside;
    }).slice(0, 400);
  };
  /** Which file or folder stands at a path now (undefined: none that can be looked at): one put in its place is another. */
  const standsAs = (p: string): Promise<string | undefined> => lstatAsync(p, { bigint: true }).then((s) => `${s.dev}:${s.ino}`, () => undefined);
  const runProfileGrant = async (ex: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    const ask = (list: readonly string[]) => deps.exec([deps.launcher, "profile", "grant", "--quiet", "--json", ...list.filter(insideProfile).flatMap((p) => ["--exclude", p])], { timeoutMs: 1_800_000 });
    const r = await ask(ex);
    if (r.code === 0) return r;
    const named = /--exclude: '[^']*' is not inside the profile '([^']+)'/.exec(r.stderr);
    const root = named === null ? null : named[1]!.replace(/^\\\\\?\\/, "");
    if (root === null || (profileRoot !== null && fold(root) === fold(profileRoot))) return r;
    profileRoot = root;
    return ask(ex);
  };
  /** A command's read denies less what the profile grant IN FORCE excludes (a path at or under one), read back at
   *  each command (the reviewer's WS2 finding 1): another engine of the same Windows user, with another home, makes
   *  the grant too, so what this process asked for is never assumed to hold. Unreadable: nothing is dropped. */
  const perExecReadDenies = async (denies: readonly string[]): Promise<string[]> => {
    if (denies.length === 0) return [];
    const st = await deps.exec([deps.launcher, "profile", "status"], { timeoutMs: 30_000 });
    const ex = st.code === 0 ? parseProfileExclusions(st.stdout) : [];
    return ex.length === 0 ? [...denies] : denies.filter((d) => !ex.some((e) => winUnder(d, e)));
  };
  // A grant that failed is not kept: the next command tries again (the reviewer's finding 5), so one failure (a
  // command of another daemon running, srt-win's exit 24) doesn't leave the home unreadable until a restart.
  // One grant per process and home, whichever spawner asks first (the daemon has two). The exclusions are ADDED to
  // what earlier runs recorded (no `--replace-excludes`): another engine's home keeps its own (srt-win keeps every
  // added exclusion until `profile forget`, which `sandbox forget` runs at uninstall).
  const profileRegrantWhy = new Map<string, string>();
  const grantKey = `${deps.launcher}\u0000${fold(fence.mossHome)}`;
  // srt-win's registry-only `profile status`: the grant in force when it is current (null when none is, it is half-written or the answer can't be read).
  const recordedProfileGrant = async (): Promise<{ exclusions: string[] } | null> => {
    try {
      const r = await deps.exec([deps.launcher, "profile", "status"], { timeoutMs: 15_000 });
      if (r.code !== 0 || (JSON.parse(r.stdout) as { state?: unknown }).state !== "current") return null;
      return { exclusions: parseProfileExclusions(r.stdout) };
    } catch { return null; }
  };
  // A grant refused while something is running is made in the background as soon as nothing is (every few seconds, for ten minutes); commands that
  // start meanwhile do not wait for it (`grantProfile` answers them the note at once) and the next one after it is made runs under it.
  // One log line per profile grant try ("[win-fence] profile grant: ..."): why it was tried, how it ended, how long it took and waited, and srt-win's own
  // error line (it names the holder, "... are running (process N)"). Nothing of the person's home, no environment, no other process's arguments.
  const profileGrantLog = (line: string): void => console.error(`[win-fence] profile grant: ${line}`);
  const grantWhy = (r: { stderr: string }): string => {
    const said = r.stderr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
    return (said.find((l) => /\berror\b/i.test(l)) ?? said[said.length - 1] ?? "").replace(/^srt-win:\s*/, "").slice(0, 240);
  };
  const holdProfileGrant = (note: string): void => {
    if (profileHeld.has(grantKey)) return;
    const heldAt = Date.now();
    const secs = (): string => `${Math.round((Date.now() - heldAt) / 1000)} s`;
    const until = heldAt + (deps.profileHeldRetryMs ?? 600_000);
    profileHeld.set(grantKey, { note, until });
    void (async () => {
      try {
        while (Date.now() < until && !grantedExcludes.has(grantKey)) {
          await Bun.sleep(deps.profileHeldPollMs ?? 5_000);
          await setupsOver(deps.marks); // no grant is made again under a setup that has just let them go
          const ex = profileExcludes();
          const r = await runProfileGrant(ex);
          if (r.code === 0) { grantedExcludes.set(grantKey, ex); profileLookedAt.set(grantKey, Date.now()); profileGrants.set(grantKey, Promise.resolve(null)); newFolderWatches.get(grantKey)?.watch.reset(); profileGrantLog(`background retry: made after ${secs()}`); return; }
          if (r.code !== 22 && r.code !== 24 && !profileBusy(r)) { const w = grantWhy(r); profileGrantLog(`background retry: stopped after ${secs()} on exit ${r.code}${w === "" ? "" : `: ${w}`}`); return; }
        }
        if (!grantedExcludes.has(grantKey)) profileGrantLog(`background retry: gave up after ${secs()}, the grant was never made`);
      } catch { /* the next command tries again */ } finally { profileHeld.delete(grantKey); }
    })();
  };
  const grantProfileNow = (): Promise<string | null> => {
    const had = profileGrants.get(grantKey);
    if (had !== undefined) return had;
    const p = (async () => {
      // `profile grant` takes srt-win's lock, so its own crash recovery runs first and lifts a dead engine's stamps for EVERY account: it waits for the start duties
      // (the start reap's answer or timeout, then the confirmed lifts) like every other locked call at start. Commands already wait for them; the cost is the two running in turn.
      await startDuties();
      const started = Date.now();
      const why0 = profileRegrantWhy.get(grantKey);
      profileRegrantWhy.delete(grantKey);
      // A grant that is already there and current is ADOPTED, not made again: a restarted engine (an update, a crash, the app reopened) finds the
      // recorded grant covering what it would grant and runs its commands under it, whatever else of this machine is running. A grant that lacks an exclusion this engine would add is made again below.
      const recorded = await recordedProfileGrant();
      const wanted = profileExcludes();
      if (recorded !== null && wanted.every((p) => recorded.exclusions.some((e) => fold(e) === fold(p)))) {
        grantedExcludes.set(grantKey, uniq([...recorded.exclusions, ...wanted]));
        profileLookedAt.set(grantKey, Date.now());
        newFolderWatches.get(grantKey)?.watch.reset();
        profileGrantLog("adopted a current recorded grant covering this engine's exclusions: no grant tried");
        return null;
      }
      const reason = why0 ?? (recorded !== null ? "re-grant because the wanted exclusions grew past the recorded grant" : "first grant for this engine and home");
      // Another process's profile operation holds srt-win's lock (exit 25: another engine on this user, or the CLI's
      // `sandbox forget`): this grant waits it out the same bounded while a session grant does, then fails as before. A grant refused because a
      // session or command of this machine is running (22, 24: srt-win counts every live holder, the other engine's too) is waited for a shorter
      // while, then left to a background retry (`holdProfileGrant`), the command going on with the note.
      const busyUntil = Date.now() + (deps.profileBusyWaitMs ?? 120_000);
      const heldUntil = Date.now() + (deps.profileHeldWaitMs ?? 60_000);
      const waited = new Map<number, number>();
      const grant = async (ex: readonly string[]) => {
        for (;;) {
          const r = await runProfileGrant(ex);
          if (profileBusy(r) ? Date.now() < busyUntil : (r.code === 22 || r.code === 24) && Date.now() < heldUntil) {
            const t0 = Date.now();
            await Bun.sleep(deps.profileBusyPollMs ?? 1_000);
            waited.set(r.code, (waited.get(r.code) ?? 0) + (Date.now() - t0));
            continue;
          }
          return r;
        }
      };
      let excludes = profileExcludes();
      let r = await grant(excludes);
      // srt-win makes each protected folder of its own list that is missing (`.aws`, `.kube`, `.gnupg`…) to carry its
      // deny: they exist now, so the list is read again and, when it grew, granted again (a later run writes only what
      // changed). Then no per-exec deny is left on a path the grant denies already, and a launch with no per-exec read
      // deny never loads the grant's record (srt-win reads it whole for the first read deny: 15–25 s on the runner).
      if (r.code === 0) {
        const again = profileExcludes();
        if (again.some((p) => !excludes.some((e) => fold(e) === fold(p)))) { const r2 = await grant(again); if (r2.code === 0) excludes = again; else r = r2; }
      }
      const took = `${Math.round((Date.now() - started) / 1000)} s`;
      const waitedSaid = waited.size === 0 ? "no wait on exit 22/24/25" : `waited ${[...waited].map(([c, ms]) => `${Math.round(ms / 1000)} s on exit ${c}`).join(", ")}`;
      if (r.code === 0) {
        profileGrantLog(`${reason}: made in ${took} (${waitedSaid})`); grantedExcludes.set(grantKey, excludes); profileLookedAt.set(grantKey, Date.now()); newFolderWatches.get(grantKey)?.watch.reset(); return null; }
      profileGrants.delete(grantKey);
      // srt-win's own words (its `error:` line, else its last line), so a refusal in no time at all says what it was.
      const why = grantWhy(r);
      profileGrantLog(`${reason}: refused (srt-win exit ${r.code}) after ${took} (${waitedSaid})${why === "" ? "" : `: ${why}`}`);
      const held = r.code === 22 || r.code === 24;
      const note = `the read grant on your profile didn't complete (srt-win exit ${r.code}, ${took}${why === "" ? "" : `: ${why}`}): commands can't read your home folder yet${held ? "; it is made as soon as the commands running now have ended" : ""}`;
      if (held) holdProfileGrant(note);
      return note;
    })();
    profileGrants.set(grantKey, p);
    return p;
  };
  // Another engine on this person's setup (the other app) may have let go of the profile read grant for its Repair (`forgetKeptWriteGrants`): this
  // engine's once-per-process record would still say it is made, and its bots would not read the home until a restart. So, while the record says
  // "made", srt-win's registry-only `profile status` is read at most once every `profileLookEveryMs` (30 s) of commands, and a state of "none"
  // drops the record so the command in hand makes the grant again. Cost: one srt-win start (~tens of ms on the runner: said in the command's
  // timing line) per 30 s of use, none while idle; "in_progress", an unreadable answer or a failed read leave the record as it is.
  const grantProfile = async (): Promise<string | null> => {
    const held = profileHeld.get(grantKey);
    if (held !== undefined && !profileGrants.has(grantKey)) return held.note;
    if (profileGrants.has(grantKey) && grantedExcludes.has(grantKey)) {
      const now = Date.now();
      if (now - (profileLookedAt.get(grantKey) ?? now) >= (deps.profileLookEveryMs ?? 30_000)) {
        profileLookedAt.set(grantKey, now);
        let state: unknown = null;
        try {
          const r = await deps.exec([deps.launcher, "profile", "status"], { timeoutMs: 15_000 });
          if (r.code === 0) state = (JSON.parse(r.stdout) as { state?: unknown }).state;
        } catch { /* a read that fails changes nothing */ }
        if (state === "none") {
          profileGrants.delete(grantKey);
          grantedExcludes.delete(grantKey);
          newFolderWatches.get(grantKey)?.watch.reset();
          profileRegrantWhy.set(grantKey, "re-grant because `profile status` said none");
          console.error("[win-fence] the profile read grant was let go by another engine's Repair: this command makes it again");
        }
        if (process.env.MOSS_WIN_FENCE_TIMING === "1") console.error(`[win-fence] profile status look: ${Date.now() - now} ms (state ${String(state)})`);
      }
    }
    return grantProfileNow();
  };
  // Rule 8b (lane WS7): the exclusions follow the fenced set. A secret folder made after the grant (a new key store, a
  // new place the fence names) is excluded only by a per-command deny, which costs its stamp and its parent's every
  // command; so before a command, when no command of this process holds session grants (srt-win refuses a grant while
  // one does), the exclusions are read again and, when one was added, the grant is made again with them (a run that
  // changes only what changed). A command that comes meanwhile waits for it; one that fails (another engine's command,
  // srt-win's exit 24) leaves the grant as it was, and the per-command denies stand in until a later command tries.
  let refreshing: Promise<void> | null = null;
  let refreshSaid = "";
  const counted = new Set<FencedRun>();
  const refreshExcludes = async (): Promise<void> => {
    if (refreshing !== null) return refreshing;
    const had = grantedExcludes.get(grantKey);
    // The command asking is counted already (`runOne`): none other may be.
    if (had === undefined || heldGrants.inFlight > 0 || plansInFlight.size > 0 || commandsActive > 1) return;
    const now = profileExcludes();
    if (!now.some((p) => !had.some((e) => fold(e) === fold(p)))) return;
    refreshing = (async () => {
      const merged = uniq([...had, ...now]);
      const r = await runProfileGrant(merged);
      if (r.code === 0) { grantedExcludes.set(grantKey, merged); newFolderWatches.get(grantKey)?.watch.reset(); }
      // (Said once for each answer: it is tried before every command until it is taken in.)
      const said = r.code === 0 ? "" : `${now.filter((p) => !had.some((e) => fold(e) === fold(p))).map((p) => win32.basename(p)).join(", ")} not taken in yet (srt-win exit ${r.code}${grantWhy(r) === "" ? "" : `: ${grantWhy(r)}`})`;
      if (said !== "" && said !== refreshSaid) profileGrantLog(said);
      refreshSaid = said;
    })().finally(() => { refreshing = null; });
    return refreshing;
  };
  // Rule 8d (lane PW, srt-win patch 0008): what is new in the grant's containers. The home's top and every folder on
  // the way to an exclusion are granted child by child, so a folder made in one after the grant (a tool's first
  // package store, a new folder at the top of the home) carried no grant until the engine's next start. At each
  // command's start a few of those containers are looked at (`NewFolderWatch`: the home's top and the folders the
  // tools' stores and homes live in, never `AppData\Local\<app>`), off the event loop: a change time that moved, then
  // one level listed; when something is new outside MOSS's home, srt-win grants exactly that
  // (`profile grant --refresh-children --only <path>… --skip <MOSS home>`: it judges each one, adds allows only, skips
  // links and what another account owns, and runs while commands run).
  //  - The grant is the sandbox GROUP's, so a command ALREADY RUNNING gains read on it too, for the rest of its run.
  //    What the fence holds there by pattern is not one of srt-win's exclusions (another app home's
  //    `projects\*\*.provider-state.jsonl`): so before the allow is written, every running command's read denies that
  //    match inside the new folder are stamped for its own account (`stampRunningFor`); when one can't be, nothing is
  //    granted this time. A command of ANOTHER engine on this account (a second MOSS home) can't be stamped for: while
  //    any pool account is locked by another process, nothing is granted, and the names wait (`otherEngineHolds`).
  //  - One look at a time per MOSS home; a command starting meanwhile waits for it, at most `NEW_FOLDERS_START_MS`, and
  //    then goes on (srt-win's lock, held while Windows carries a big new folder's entry down to everything in it, still
  //    holds its session grant until the refresh ends: measured in win-new-folders.e2e.test.ts).
  //  - A refresh that fails, meets another profile operation past its bound, or names more than `NEW_FOLDERS_MAX`
  //    paths doesn't stop the command: the names are looked at again at the next commands (`NEW_FOLDER_TRIES`), then
  //    left readable after the engine's next start, with one log line and a note.
  /** Whether an account's lock is held by the reset this process asked for after its own command (`resetAskedHere`): the
   *  generation that command used is still there and still marked used. Read stale (another generation), the entry goes. */
  const ownResetHolds = (principal: string): boolean => {
    const k = leaseKey(deps.leasesDir, principal);
    const asked = resetAskedHere.get(k);
    if (asked === undefined) return false;
    const files = poolStateFiles(deps.leasesDir, principal);
    const gen = (deps.readFile(files.gen) ?? "").trim();
    if (gen !== asked) { resetAskedHere.delete(k); return false; }
    return !isFreshGeneration(gen, deps.readFile(files.used));
  };
  /** The pool accounts locked now by a process other than this one: another engine's command, or a reset another engine
   *  asked for (this process's own leases and bindings, `holdAccountHere`, and the resets it asked for itself, `ownResetHolds`,
   *  are not: the reset ends every process of the account before it remakes it). Each lock taken without waiting and let go
   *  at once; an account whose lock file can't be opened is skipped (nobody can lease it); none when the pool or its locks
   *  can't be read (no command of any engine runs then). */
  const otherEngineHolds = async (): Promise<string[]> => {
    const got = await installSoon();
    if ("why" in got) return [];
    let store: LeaseStore;
    try { store = deps.leases(); } catch { return []; }
    const busy: string[] = [];
    for (const m of got.marker.members) {
      if (leasedHere.has(leaseKey(deps.leasesDir, m.principal))) continue;
      const g = lockWhy(store, poolLockPath(deps.leasesDir, m.principal));
      if (g.guard !== null) { try { g.guard.release(); } catch { /* freed with the handle */ } continue; }
      if (g.why === "unavailable" || ownResetHolds(m.principal)) continue;
      busy.push(m.principal);
    }
    return busy;
  };
  const newFolders = (): Promise<NewFoldersLook> => {
    let w = newFolderWatches.get(grantKey);
    if (w === undefined) { w = { watch: new NewFolderWatch(fence.home, deps.childrenFs), flight: null, toldWaiting: new Set(), granted: new Map(), homes: new Map() }; newFolderWatches.set(grantKey, w); }
    const state = w;
    if (state.flight !== null) return state.flight;
    const look = (async (): Promise<NewFoldersLook> => {
      const started = Date.now();
      const recordNow = async () => {
        const st = await deps.exec([deps.launcher, "profile", "status", "--paths"], { timeoutMs: 30_000 });
        return st.code === 0 ? parseRecordedPaths(st.stdout) : null;
      };
      let found: string[];
      if (!state.watch.seeded) {
        const rec = await recordNow();
        if (rec === null) return { listMs: Date.now() - started, stampMs: 0, note: null };
        found = await state.watch.seed(rec);
      } else {
        found = await state.watch.check();
      }
      const listMs = Date.now() - started;
      // MOSS's own home is never refreshed: its folders are each caller's own, given by its plan's read grants and
      // denied by name to the others, and a folder made there while another caller's command runs must stay
      // unreadable to that command. srt-win is told so too (`--skip`), so this never rests on this filter alone.
      found = found.filter((f) => !winUnder(f, fence.mossHome));
      state.watch.defer(found.slice(NEW_FOLDERS_MAX));
      // Nor ANOTHER MOSS home (rule 8d's guard, fence/win-home-registry.ts): one made while this engine runs has none of its
      // exclusions recorded until its own engine's grant, and a refresh would grant it whole, what is written in it later with
      // it. Layer 1 (its secrets files and `run` keep lists of their own) holds whatever this does; here: layer 2, a name that
      // is, is inside or holds a home named in this user's list of homes (read at each look, every name it ever gave kept);
      // layer 3, a name that is or holds one by its name or what it holds (`mossHomeIn`, failing closed). Such a name is left
      // to the next full grant. The list unreadable: NO new name is granted (any folder may be a home).
      // A test's switch (`MOSS_TEST_NO_HOME_GUARD=1`, read only where `MOSS_SRT_WIN` is: run from source or a test-marked build,
      // never a release): layers 2 and 3 off, so a row proves layer 1 alone keeps the three items unread.
      const guardOff = typeof __MOSS_TEST_BUILD__ !== "boolean" && process.env.MOSS_TEST_NO_HOME_GUARD === "1";
      const listState: RegistryState = guardOff ? { kind: "ok", homes: [] } : (deps.mossHomes ?? (() => registryStateWin(mossHomesRegistryDirWin())))();
      const listed = listState.kind === "ok" ? listState.homes : null;
      if (listed !== null) for (const h of listed) state.homes.set(foldedSpelling(h), h);
      const known = [...state.homes.values()];
      const fresh: string[] = [];
      const homes: string[] = [];
      for (const f of found.slice(0, NEW_FOLDERS_MAX)) {
        const isHome = !guardOff && (listed === null || touchesRegisteredHome(f, known, (p, r) => insideFolded(p, r)) || (await mossHomeIn(f, deps.childrenFs)) !== null);
        (isHome ? homes : fresh).push(f);
      }
      let homeNote: string | null = null;
      if (homes.length > 0) {
        state.watch.settled(homes);
        const hn = homes.slice(0, 3).join(", ") + (homes.length > 3 ? ", …" : "");
        if (listed === null) {
          // A list that doesn't parse is moved aside and made again at a start (`registerMossHomeWin`); one that can't be read at all
          // (its folder's access list, a disk error) waits for whoever can fix it.
          const damaged = listState.kind === "damaged";
          console.error(`[win-fence] the new folders in the home (${hn}) aren't made readable to sandboxed commands: this user's list of MOSS homes (${mossHomesRegistryFile(mossHomesRegistryDirWin())}) ${damaged ? "doesn't parse (the next start of MOSS sets it aside and makes it again)" : "can't be read"}, so none of them can be told from another MOSS's home`);
          homeNote = `${hn} ${homes.length === 1 ? "is" : "are"} new in your home and not readable to commands ${damaged ? "until MOSS starts again" : "for now"}: MOSS's list of its homes on this environment ${damaged ? "is damaged (MOSS makes it again when it starts)" : "can't be read"}, so it can't tell ${homes.length === 1 ? "it" : "them"} from another MOSS's home`;
        } else {
          console.error(`[win-fence] the new folders in the home (${hn}) are, or hold, a MOSS home: not made readable to sandboxed commands until the engine's next start`);
          homeNote = `${hn} ${homes.length === 1 ? "is" : "are"} new in your home and ${homes.length === 1 ? "is, or holds," : "are, or hold,"} another MOSS's home: not readable to commands until MOSS starts again`;
        }
      }
      // Layer 3 again for every folder at the home's top a refresh of this engine granted: a home that appears in one later (copied
      // or restored into it) gets the denies a full grant would carry for it, by name, stamped for every command running or bound
      // now (`stampRunningFor`) and for every command from now on, and excluded by the next full grant. RESIDUAL: a command already
      // running while such a home is being copied in can read what layer 1 doesn't cover until this engine's next look.
      for (const [k, top] of guardOff ? [] : [...state.granted]) {
        const inner = await mossHomeIn(top, deps.childrenFs, { failClosed: false });
        if (inner === null) continue;
        state.granted.delete(k);
        const denies = mossHomeReadDenies(inner);
        let set = homeReadDenies.get(grantKey);
        if (set === undefined) { set = new Set(); homeReadDenies.set(grantKey, set); }
        for (const d of denies) set.add(d);
        const stamped = await stampRunningFor([inner], denies);
        console.error(`[win-fence] ${inner}: a MOSS home inside a folder made readable earlier: its secret items denied to every command from now on${stamped ? "" : " (a running command couldn't be stamped for)"}`);
      }
      if (fresh.length === 0) return { listMs, stampMs: 0, note: homeNote };
      const named = fresh.slice(0, 3).join(", ") + (fresh.length > 3 ? ", …" : "");
      const refreshAt = Date.now();
      const failed = (why: string): NewFoldersLook => {
        const given = state.watch.owe(fresh);
        console.error(`[win-fence] the new folders in the home (${named}) weren't made readable to sandboxed commands (${why})${given.length > 0 ? `; ${given.length} of them given up on until the engine's next start` : "; tried again at the next command"}`);
        return { listMs, stampMs: Date.now() - refreshAt, note: `${named} ${fresh.length === 1 ? "is" : "are"} new in your home since MOSS started and couldn't be made readable to this command yet (${why})` };
      };
      // The security reviewer's other-engine gap: a command of ANOTHER engine on this Windows account (a second MOSS home)
      // can't be stamped for, so while any pool account is locked by a process other than this one, nothing is granted:
      // the names stay owed (no try counted) and are granted at a later command's start, once the lock is free.
      const busy = await otherEngineHolds();
      if (busy.length > 0) {
        state.watch.defer(fresh);
        const unsaid = fresh.filter((f) => !state.toldWaiting.has(f.toLowerCase()));
        for (const f of unsaid) state.toldWaiting.add(f.toLowerCase());
        if (unsaid.length > 0) console.error(`[win-fence] the new folders in the home (${named}) wait: ${busy.join(", ")} ${busy.length === 1 ? "is" : "are"} in use by another process (another MOSS home's command, or a reset it asked for)`);
        return { listMs, stampMs: 0, note: unsaid.length === 0 ? null : `${unsaid.slice(0, 3).join(", ")}${unsaid.length > 3 ? ", …" : ""} ${unsaid.length === 1 ? "is" : "are"} new in your home and will be readable to commands once another MOSS on this environment has finished with its sandbox accounts (a command it runs, or the clean-up after one)` };
      }
      if (!(await stampRunningFor(fresh))) return failed("a command already running couldn't be kept from what the fence holds inside them");
      const until = refreshAt + (deps.newFoldersRefreshMs ?? NEW_FOLDERS_REFRESH_MS);
      let r: { code: number; stdout: string; stderr: string };
      for (;;) {
        r = await deps.exec([deps.launcher, "profile", "grant", "--refresh-children", "--quiet", "--json", "--skip", fence.mossHome, ...fresh.flatMap((f) => ["--only", f])], { timeoutMs: Math.max(1_000, until - Date.now()) });
        if (!profileBusy(r) || Date.now() >= until) break;
        await Bun.sleep(deps.profileBusyPollMs ?? 1_000);
      }
      if (r.code !== 0) {
        const said = r.stderr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
        const why = (said.find((l) => /\berror\b/i.test(l)) ?? said[said.length - 1] ?? "").replace(/^srt-win:\s*/, "").slice(0, 240);
        return failed(`srt-win exit ${r.code}, ${Date.now() - refreshAt} ms${why === "" ? "" : `: ${why}`}`);
      }
      state.watch.settled(fresh);
      for (const f of fresh) if (fold(win32.dirname(f)) === fold(fence.home)) state.granted.set(fold(f), f);
      try {
        const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop() ?? "{}") as { containers?: number; granted?: number; files?: number; not_owned?: unknown; plan_ms?: number; stamp_ms?: number; tree_walks?: number };
        // The windows-fence workflow's measurement (MOSS_WIN_FENCE_TIMING=1): what was refreshed, and srt-win's own times.
        if (process.env.MOSS_WIN_FENCE_TIMING === "1") console.error(`[win-fence] refreshed: ${fresh.join(" | ")}; srt-win plan ${out.plan_ms ?? "?"} ms, stamps ${out.stamp_ms ?? "?"} ms, ${out.containers ?? 0} container(s), ${out.granted ?? 0} folder(s), ${out.files ?? 0} file(s), ${out.tree_walks ?? 0} walk(s); ${Date.now() - refreshAt} ms in all`);
        if (Array.isArray(out.not_owned) && out.not_owned.length > 0) console.error(`[win-fence] ${out.not_owned.length} new folder(s) in the home aren't yours (another account made them): not made readable to sandboxed commands`);
        // A container this refresh granted is watched from now on when it is one of the watched (srt-win's record, read again).
        if ((out.containers ?? 0) > 0) { const rec = await recordNow(); if (rec !== null) await state.watch.seed(rec); }
      } catch { /* the refresh succeeded; its report is only for the log */ }
      return { listMs, stampMs: Date.now() - refreshAt, note: null };
    })().finally(() => { state.flight = null; });
    state.flight = look;
    return look;
  };
  // The read grant is made when the spawner is, off any command's path (its first run walks the profile: ~18 s on the
  // runner); a command that comes before it ends waits for it, as before.
  if (o.grantAhead !== false) setTimeout(() => { void installLater().then((got) => { if (!("why" in got)) void setupsOver(deps.marks).then(grantProfile); }); }, 0);
  // The engine's start duties, once, BEFORE its first command (every command awaits them): (1) the reap: what an earlier engine's command left running
  // outside its job is ended by the SYSTEM task (on demand only; nothing runs it while no engine does), every account asked at once; (2) the stamps a
  // DEAD engine left on an account (its journal names the holder pid) are taken off here, also for an account this process never leases. Until
  // then, while no engine runs, what stands is: the dead engine's per-path stamps (denies for that pool account on the paths in its journal, which
  // only narrow what that account may do) and any process it left running, bound by those denies; nothing else is open that was not before.
  let startDone: Promise<void> | null = null;
  const startDuties = (): Promise<void> => (startDone ??= (async () => {
    try {
      // What an account whose start reap was NOT confirmed still gets: its dead engine's stamps are not lifted here, but srt-win's own crash recovery lifts the rows
      // of a dead holder at the first call that takes its lock (the next, after this), for every account, confirmed or not. A process the dead engine left on such an account
      // is then no longer bound by those denies until its reset: the exposure the reap is there to close, left open only when the reap itself could not answer.
      // Closing it would need recovery to take a keep-these-holders input (`--keep-holder <pid>` on the locked commands); not built.
      const got = await installLater();
      if ("why" in got || deps.ownerSid === null) return;
      // The pool is per Windows user, so another engine of the same user (a dev and a release engine, an old one still draining) may hold an account for a running
      // command. CHOSEN: the engine takes each account's lock itself, WITHOUT waiting, before it asks for anything, and keeps it until its reap and its lift are
      // done. An account another engine holds is neither requested (no cutoff written, so the reap task leaves its processes alone) nor lifted. (The other choice,
      // the task killing a locked account only on its holder's cutoff, would have the task trust a file any holder of the folder could write; the lock is the OS's
      // proof of who runs a command.)
      let leasesStore: LeaseStore;
      // No lock store, no start reap: without the locks every account would be requested, which is the behaviour that ends another engine's command.
      try { leasesStore = deps.leases(); } catch { return; }
      const mine = new Map<string, { release(): void }>();
      const letGo = (principal: string): void => { const g = mine.get(principal); mine.delete(principal); try { g?.release(); } catch { /* freed with the handle */ } };
      try {
        for (const m of got.marker.members) {
          const g = leasesStore.tryLock(poolLockPath(deps.leasesDir, m.principal));
          if (g === null) console.error(`[win-fence] ${m.principal}: a command runs on this account (another engine's, or the reset task's); not reaped and no stamp lifted at this start`);
          else mine.set(m.principal, g);
        }
        // A dead engine's command can outlive it (its launcher and job may keep running): its stamps are lifted only for the accounts whose reap was CONFIRMED.
        // Without a start reap (a test with `startReapMs: 0`) every account counts as confirmed. Each account's lock is let go as soon as ITS reap and lift are done
        // (the reap is one request for all, so the longest an account stays held is the reap's wait, 30 s, when its word does not come); another engine's lease of
        // a free account is therefore never held up for the whole start.
        const asked = got.marker.members.filter((m) => mine.has(m.principal));
        const done = async (principal: string): Promise<void> => {
          const m = asked.find((x) => x.principal === principal);
          try { if (m !== undefined) await liftDeadHolders([m], new Set([principal]), (p) => mine.has(p)); } finally { letGo(principal); }
        };
        if ((deps.startReapMs ?? 30_000) > 0) {
          await reapAllConfirmed({ ownerSid: deps.ownerSid, leasesDir: deps.leasesDir, exec: async (argv) => ({ code: (await deps.exec(argv, { timeoutMs: 30_000 })).code }),
            readFile: (path) => deps.readFileLater ? during("win fence: read reap confirmation", () => deps.readFileLater!(path)) : deps.readFile(path),
            writeFile: deps.writeFile },
            asked.map((m) => m.principal), deps.startReapMs ?? 30_000, done);
          // The accounts whose word did not come: their stamps stay (said once each), and their locks are let go.
          for (const m of asked) if (mine.has(m.principal)) {
            console.error(`[win-fence] ${m.principal}: a dead engine's stamps stay if there are any: the start reap of this account was not confirmed, so a process it left may still run; the next lease's heal takes them off`);
            letGo(m.principal);
          }
        } else {
          for (const m of asked) await done(m.principal);
        }
      } finally { for (const p of [...mine.keys()]) letGo(p); }
    } catch { /* best effort: the lease path heals too */ } finally { startGate?.open(); }
  })());
  const liftDeadHolders = async (members: readonly { principal: string; principalSid?: string | null }[], reaped: ReadonlySet<string>, lockHeld: (principal: string) => boolean): Promise<void> => {
    {
      if (!(await usableJournal())) return;
      for (const m of members) {
        const holder = readJournalHolder(m.principal);
        if (holder === null || standing.has(standKey(m.principal))) continue;
        // This very process (same pid AND start time) is no dead holder; the same pid with another start time is an earlier engine, long gone.
        if (holder.pid === process.pid && (holder.start === null || holder.start === (deps.processStart?.(process.pid) ?? null))) continue;
        const pid = holder.pid;
        if (holderAlive(holder) || m.principalSid === undefined || m.principalSid === null) continue;
        if (!reaped.has(m.principal)) { console.error(`[win-fence] ${m.principal}: a dead engine's stamps (pid ${holder.pid}) stay: the start reap of this account was not confirmed, so a process it left may still run; the next lease's heal takes them off`); continue; }
        const r = await deps.exec([deps.launcher, "acl", "restore", "--holder-pid", String(pid), "--sandbox-user-sid", m.principalSid], { timeoutMs: 120_000 });
        if (r.code === 0) {
          // An exit 0 does not say the account is clean: a launcher whose records lacked an account (before patch 0007) lifted another account's ACEs and deleted the rows, so
          // an explicit deny of THIS account can still stand on a journaled path. The journal goes only when the access lists of its paths were READ and none carries one; else
          // the heal of the lease path runs here and now, under the account's lock this step holds (no command runs as it, and its reap was confirmed), and the journal stays
          // when that did not settle it (the next lease heals it).
          const proof = { principal: m.principal, heldNow: () => lockHeld(m.principal) } as unknown as LeaseProof;
          issuedProofs.add(proof);
          try {
            const why = await healAccount(proof, m.principalSid, readJournal(m.principal) ?? [], async () => null, { cause: "journal", leasedAt: Date.now(), cwd: fence.mossHome, strict: true });
            if (why === null) clearJournal(m.principal);
            else console.error(`[win-fence] ${m.principal}: a dead engine's stamps (pid ${pid}) came off but the account was not found clean at start (${why}); its journal stays and its next lease heals it`);
          } finally { issuedProofs.delete(proof); }
        } else console.error(`[win-fence] ${m.principal}: a dead engine's stamps (pid ${pid}) could not be taken off at start (exit ${r.code}); its next lease heals them`);
      }
    }
  };
  if (o.grantAhead !== false) setTimeout(() => { void startDuties(); }, 0);
  /** Rule 3c's seed (`rootsSeeded`): srt-win's own list of this user's persistent roots, once per process. */
  // No command runs until the seed has succeeded (the WS5 reviewer's should-fix 2): without it, a root granted before
  // this engine started could open another caller's folder to a running command. A failed read is not kept: the
  // next command reads it again. True when seeded.
  const seedRoots = async (): Promise<boolean> => {
    let p = rootsSeeded.get(deps.launcher);
    if (p === undefined) {
      p = (async () => {
        const st = await deps.exec([deps.launcher, ...USER_STATUS_ARGS], { timeoutMs: 30_000 });
        if (st.code !== 0) return false;
        const roots = parsePersistentRoots(st.stdout);
        if (roots === null) return false;
        for (const x of roots) grantedRoots.set(fold(x), x);
        return true;
      })();
      rootsSeeded.set(deps.launcher, p);
    }
    const ok = await p;
    if (!ok) rootsSeeded.delete(deps.launcher);
    return ok;
  };
  // A command refused with exit 27 (the launcher's `cwd_unusable`) has its account healed on the spot (it holds the lease), then the
  // run loop goes again, on an account the reset has remade. A command that was cut off before it could take its account's holds off
  // is journaled below and healed at its account's next lease. An account that can't be healed is left out of the pool for this
  // engine run, and the run loop goes again.
  const suspects = new Set<FencedRun>();
  const healFailed = new Set<FencedRun>();
  const leftOut = new Set<string>();
  /** The paths a command stamped per-exec denies on, kept from just before its launch until its launcher ended on its own (the
   *  holds it took are its own, released by its own exit): a command ended from outside (a stop, a time limit) leaves the file, and
   *  the next lease of that account finds it. One file per account, in `poolJournalDir`: MOSS's own folder under the user's
   *  AppData\Local (a user-only ACL set when it is made), outside the MOSS home (a new file there changes the fenced set the
   *  profile grant follows), outside the user's Temp (a command's own temp folders live there) and outside every root a command is
   *  granted. A folder or a parent that is not a plain folder (a link) is not used: no journal, and the refusal on the folder heals
   *  the account all the same. */
  const journalDir = poolJournalDir(fence.home);
  const journalParent = dirname(journalDir);
  const journalFile = (principal: string): string => join(journalDir, `${principal.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
  const plainFolder = (d: string): boolean => { try { const st = lstatSync(d); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } };
  const journalOk = (): boolean => plainFolder(journalParent) && plainFolder(journalDir);
  const icacls = win32.join(deps.systemRoot, "System32", "icacls.exe");
  /** The folder's DACL, read back (`icacls /save`, SDDL in a UTF-16 file): protected, and nobody in it but the owner and SYSTEM. */
  let journalWhy = "";
  const aclOnlyOwner = async (dir: string, readOnlyOthers = false, groupSid: string | null = null): Promise<boolean> => {
    const owner = deps.ownerSid;
    if (owner === null) { journalWhy = "the owner's SID is unknown"; return false; }
    const out = join(journalDir, ".acl-check");
    try {
      const done = await deps.exec([icacls, dir, "/save", out], { timeoutMs: 30_000 });
      if (done.code !== 0) { journalWhy = `icacls /save of ${dir} exited ${done.code}`; return false; }
      const raw = readFileSync(out);
      const text = (raw[0] === 0xff && raw[1] === 0xfe ? raw.subarray(2).toString("utf16le") : raw.toString("utf8")).replace(/\0/g, "");
      const sddl = /D:[^\r\n]*/.exec(text)?.[0]?.trim();
      if (sddl === undefined || !/^D:P(?:AI)?\(/.test(sddl)) { journalWhy = `${dir}: its access list is not protected (${(sddl ?? "none").slice(0, 160)})`; return false; }
      const entries = daclEntries(sddl);
      if (entries === null || entries.length === 0) { journalWhy = `${dir}: its access list could not be read (${sddl.slice(0, 160)})`; return false; }
      // Plain allow entries only, rights as letters (a right written in hex is refused on purpose: it is not one this ever writes), and
      // each trustee the owner, SYSTEM or Administrators (who can take any folder anyway; the repair leaves such an entry alone).
      // NOT done by handle: the folder is checked by path (`icacls /save`, `lstat`) and then used by path, so a parent changed between the check and
      // the use is not caught here (the parent's owner and entries are checked each command, a window of seconds); opening the folder once and
      // verifying through the handle is the stronger shape, left to the security reviewer to weigh as a should-fix.
      // The journal's PARENT may also carry an entry that only READS (a mask inside FILE_GENERIC_READ|EXECUTE, 0x1200a9): srt-win puts the sandbox
      // group's traverse/read there on a runner and on a real install (an explicit entry `inheritance:r` cannot take off), and a read cannot
      // swap the journal folder for a link. The journal's own folder stays the owner's, SYSTEM's and Administrators' alone, but for one read-only entry naming the sandbox group's own SID (below).
      const readsOnly = journalParentReadEntry;
      const bad = entries.filter((e) => {
        const m = /^A;[A-Z]*;[A-Z0-9]+;;;([^;)]+)$/.exec(e);
        if (m !== null && sddlTrusteeIsTrusted(m[1]!, owner)) return false;
        if (readOnlyOthers && readsOnly(e)) return false;
        // The journal's own folder: srt-win's read grant on the person's profile reaches it too (a Session 0 run: an explicit read-only entry for the sandbox group,
        // `inheritance:r` cannot take it off). One entry that only READS and names the sandbox GROUP's own SID is accepted there; a read cannot write or swap anything.
        // Any other trustee, or any right beyond reading, still refuses.
        // The pool accounts can therefore READ the stamped paths in the journal; they cannot write or replace it (no write right, owner and SYSTEM alone hold it). Why the entry
        // is not simply removed: what is known is that `inheritance:r` leaves it (it is explicit, not inherited) and that srt-win's profile grant put it there; what is NOT
        // known is whether srt-win puts it back at its next grant (a removal would then be undone), so it is tolerated rather than fought.
        return !(groupSid !== null && e.split(";")[5]?.toUpperCase() === groupSid.toUpperCase() && readsOnly(e));
      });
      // The OWNER of the parent too: an owner can rewrite its folder's access list, so a sandbox account (or anyone else) owning it is refused.
      if (readOnlyOthers) {
        const sd = deps.sddlOf?.(dir) ?? null;
        if (deps.sddlOf !== undefined && !journalOwnerTrusted(sd, owner)) { journalWhy = `${dir}: its owner is not the person, SYSTEM or Administrators (${(sd ?? "unreadable").slice(0, 80)})`; return false; }
      }
      if (bad.length > 0) { journalWhy = `${dir}: an entry that is not the owner's, SYSTEM's or Administrators' (${bad.slice(0, 3).join(" ")}; the owner is ${owner})`; return false; }
      return true;
    } catch (e) { journalWhy = `${dir}: ${(e as Error).message.slice(0, 120)}`; return false; } finally { try { rmSync(out, { force: true }); } catch { /* best effort */ } }
  };
  /** The journal's folder, made if it isn't there, and its DACL (and its parent's) required to be protected with the owner and SYSTEM
   *  alone: read back before each use, applied again when it isn't, and no journal at all when it still isn't (or the owner's SID is
   *  unknown, or the folder or its parent is a link). */
  const verifyJournal = async (): Promise<boolean> => {
    if (deps.ownerSid === null) { journalWhy = "the owner's SID is unknown"; return false; }
    if (!journalOk()) {
      try { lstatSync(journalDir); journalWhy = `${journalDir} exists and is not a plain folder`; return false; } catch { /* not there: made below */ }
      try {
        if (!plainFolder(journalParent)) { try { lstatSync(journalParent); journalWhy = `${journalParent} is not a plain folder`; return false; } catch { mkdirSync(journalParent, { recursive: true }); } }
        mkdirSync(journalDir);
      } catch (e) { journalWhy = `the folder could not be made: ${(e as Error).message.slice(0, 120)}`; return false; }
      if (!journalOk()) { journalWhy = "the folder made is not a plain folder"; return false; }
    }
    for (const d of [journalParent, journalDir]) {
      const readOnlyOthers = d === journalParent;
      const groupRead = d === journalDir ? (deps.groupSid?.() ?? null) : null;
      if (await aclOnlyOwner(d, readOnlyOthers, groupRead)) continue;
      const before = journalWhy;
      const done = await deps.exec([icacls, d, "/inheritance:r", "/grant:r", `*${deps.ownerSid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"], { timeoutMs: 30_000 });
      if (done.code !== 0) { journalWhy = `${before}; and setting it failed (icacls exit ${done.code}: ${(done.stdout + done.stderr).trim().slice(0, 160)})`; return false; }
      if (!(await aclOnlyOwner(d, readOnlyOthers, groupRead))) { journalWhy = `after setting it: ${journalWhy}`; return false; }
    }
    // The journal folder's own OWNER too: one made beforehand with acceptable entries but a foreign owner could be rewritten by that owner.
    if (deps.sddlOf !== undefined && !journalOwnerTrusted(deps.sddlOf(journalDir), deps.ownerSid)) { journalWhy = `${journalDir}: its owner is not the person, SYSTEM or Administrators`; return false; }
    return journalOk();
  };
  // Verified at the start of each command (a verdict under two seconds old is shared by commands that start together).
  let journalTrust = false;
  let journalCheckedAt = 0;
  let journalNoted = false;
  const usableJournal = async (): Promise<boolean> => {
    if (journalTrust && Date.now() - journalCheckedAt < 2_000) return true;
    journalTrust = await verifyJournal();
    if (!journalTrust && !journalNoted && deps.ownerSid !== null) {
      journalNoted = true;
      console.error(`[win-fence] the deny journal is not used: ${journalWhy}`);
    }
    journalCheckedAt = Date.now();
    return journalTrust;
  };
  const writeJournal = async (principal: string, paths: readonly string[]): Promise<void> => {
    try {
      if (!journalTrust || !journalOk()) return;
      try { if (!lstatSync(journalFile(principal)).isFile()) rmSync(journalFile(principal), { recursive: true, force: true }); } catch { /* not there */ }
      writeFileSync(journalFile(principal), JSON.stringify({ paths: paths.slice(0, MAX_STAMPED_PATHS), pid: process.pid, start: deps.processStart?.(process.pid) ?? null }));
    } catch { /* the refusal on the folder is the net */ }
  };
  const clearJournal = (principal: string): void => { if (!journalTrust || !journalOk()) return; try { rmSync(journalFile(principal), { force: true }); } catch { /* a stale one only costs a heal */ } };
  const readJournal = (principal: string): string[] | null => {
    if (!journalTrust || !journalOk()) return null;
    let text: string;
    try {
      // A regular file of a sane size only: a link or a huge file at its path is not a journal of ours (the heal then covers the
      // MOSS home alone).
      const st = lstatSync(journalFile(principal));
      if (!st.isFile()) return [];
      if (st.size > JOURNAL_MAX_BYTES) return [];
      text = readFileSync(journalFile(principal), "utf8");
    } catch { return null; }
    try {
      const j = JSON.parse(text) as { paths?: unknown };
      return Array.isArray(j.paths) ? j.paths.filter((x): x is string => typeof x === "string").slice(0, MAX_STAMPED_PATHS) : [];
    } catch { return []; }
  };
  /** The engine that wrote an account's journal (a stamp's holder): its pid and process start time, or null. */
  const readJournalHolder = (principal: string): { pid: number; start: string | null } | null => {
    if (!journalTrust || !journalOk()) return null;
    try {
      const st = lstatSync(journalFile(principal));
      if (!st.isFile() || st.size > JOURNAL_MAX_BYTES) return null;
      const j = JSON.parse(readFileSync(journalFile(principal), "utf8")) as { pid?: unknown; start?: unknown };
      if (typeof j.pid !== "number" || !Number.isInteger(j.pid) || j.pid <= 0) return null;
      return { pid: j.pid, start: typeof j.start === "string" ? j.start : null };
    } catch { return null; }
  };
  /** True while the recorded holder is still that process: alive AND, when its start time was recorded, the same start time (a reused pid is another process, so the holder is dead). */
  const holderAlive = (h: { pid: number; start: string | null }): boolean => {
    if (deps.processStart !== undefined) {
      const now = deps.processStart(h.pid);
      if (now === null) return false; // no such process
      if (now === undefined) return true; // can't be looked into: alive, its stamps are never lifted
      return h.start === null || h.start === now;
    }
    try { process.kill(h.pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
  };
  /** Accounts this process holds a lease on now (the standing stamps of one are never taken off under its command). */
  const heldNow = new Set<string>();
  const standKey = (principal: string): string => `${fold(deps.leasesDir)}\0${principal}`;
  /** Records that this process is about to stamp these paths for the account (before the stamp, so a stamp that half-happened is known). */
  const noteStanding = (principal: string, sid: string, read: readonly string[], write: readonly string[] = []): boolean => {
    const k = standKey(principal);
    const e = standing.get(k) ?? { sid, paths: new Set<string>(), read: new Set<string>(), write: new Set<string>(), restoring: null };
    // More paths than a record can carry: nothing is noted and the caller refuses the stamp (a path with no record is never taken off).
    if (new Set([...e.paths, ...read, ...write]).size > MAX_STAMPED_PATHS) return false;
    e.sid = sid;
    for (const x of read) { e.paths.add(x); e.read.add(x); }
    for (const x of write) { e.paths.add(x); e.write.add(x); }
    // A shutdown probe may finish after the deadline, or after a new command
    // stamped the same account. Revalidate this exact registration and lease
    // after the last await, immediately before starting the restore.
    const liftIfSafe = async (end: number): Promise<void> => {
      if (heldNow.has(principal)) return;
      const files = poolStateFiles(deps.leasesDir, principal);
      const read = (path: string) => deps.readFileLater ? deps.readFileLater(path).catch(() => null) : Promise.resolve(deps.readFile(path));
      const gen = await read(files.gen);
      const used = await read(files.used);
      if (!isFreshGeneration(gen, used) && await installedForReset()) return;
      if (Date.now() >= end || heldNow.has(principal) || standing.get(k)?.liftIfSafe !== liftIfSafe) return;
      await restoreStanding(principal);
    };
    e.liftIfSafe = liftIfSafe;
    standing.set(k, e);
    return true;
  };
  /** Rule 8d: how a refresh stamps for an account (a running command's, or lane WA's idle binding's): as rule 8c's late
   *  stamps, noted and journaled before the stamp, through the one holder queue, standing until the account's reset. Once
   *  the account's generation is another than `usedGen` (its reset remade it: every process of the one that used it ended),
   *  nothing is stamped for it: the stamps would deny the account's NEXT holder what isn't its to be denied. */
  const refreshStampFor = (principal: string, sid: string | null, usedGen: string) => async (paths: readonly string[]): Promise<boolean> => {
    if (isFreshGeneration(deps.readFile(poolStateFiles(deps.leasesDir, principal).gen), usedGen)) return true;
    if (sid === null || !noteStanding(principal, sid, paths, [])) return false;
    await writeJournal(principal, [...(standingStamps.get(standKey(principal))?.paths ?? [])]);
    const st = await holderOp(() => deps.exec([deps.launcher, "acl", "stamp", "--holder-pid", String(process.pid), "--sandbox-user-sid", sid],
      { stdin: JSON.stringify({ denyRead: paths, denyWrite: [] }), timeoutMs: 60_000 }));
    if (st.code === 0 && process.env.MOSS_WIN_FENCE_TIMING === "1") console.error(`[win-fence] ${principal}: stamped for a refresh: ${paths.map((x) => win32.basename(x)).join(",")}`);
    return st.code === 0;
  };
  /** Takes off every stamp this process holds for the account (`acl restore --holder-pid --sandbox-user-sid`), once, whoever asks; the
   *  journal goes with them. While srt-win's lock is another's (25: a Repair letting the grants go, the other app) it is asked again: a stamp left
   *  standing counts as a running command, and no read grant on the profile is made beside one. A restore that failed is said and the entry dropped: the launcher's recovery and the next lease's heal are the net. */
  const restoreStanding = (principal: string): Promise<void> => {
    const k = standKey(principal);
    const e = standing.get(k);
    if (e === undefined) return Promise.resolve();
    if (e.restoring !== null) return e.restoring;
    e.restoring = (async () => {
      try {
        const t0 = Date.now();
        // This account's records alone (srt-win's patch 0007 keeps one per account): another account's stamps of this process stay recorded.
        const once = () => holderOp(() => deps.exec([deps.launcher, "acl", "restore", "--holder-pid", String(process.pid), "--sandbox-user-sid", e.sid], { timeoutMs: 120_000 }));
        let r = await once();
        while (r.code === 25 && (setupUnderWay(deps.marks) || Date.now() - t0 < (deps.profileBusyWaitMs ?? 120_000))) { await Bun.sleep(deps.profileBusyPollMs ?? 1_000); r = await once(); }
        if (r.code !== 0) console.error(`[win-fence] ${principal}: taking its stamps off exited ${r.code}`);
        else {
          clearJournal(principal);
          if (process.env.MOSS_WIN_FENCE_TIMING === "1") console.error(`[win-fence] ${principal}: its ${e.paths.size} stamped path(s) came off in ${Date.now() - t0} ms`);
          // What a process of the account could have made since the command's own put-away (a name that did not exist, so no deny stood on it).
          try { e.afterReset?.(); } catch { /* best effort */ }
        }
      } catch (err) { console.error(`[win-fence] ${principal}: taking its stamps off failed (${err instanceof Error ? err.message : String(err)})`); }
      finally { if (standing.get(k) === e) standing.delete(k); }
    })();
    return e.restoring;
  };
  /** Rule 8d, after an ordinary command's reset was asked: what it registered for the refresh (`holdReadsForRefresh`) stays
   *  until the account has a remade generation, one other than the one it used (the reset ended every process of the
   *  account before it wrote it), or the sandbox is removed. Never on a time limit: a reset that doesn't come leaves a
   *  process that outlived the command able to run, and it is still covered by the command's denies in every new folder
   *  (a cost of more stamps only). Looked at every `resetPollMs` for `resetWatchMs`, then thirty times less often.
   *  Lane WA's bindings let go of theirs the same way. */
  const letGoAtRemade = (principal: string, usedGen: string, releases: readonly (() => void)[]): void => {
    const k = leaseKey(deps.leasesDir, principal);
    const files = poolStateFiles(deps.leasesDir, principal);
    const poll = deps.resetPollMs ?? 1_000;
    const until = Date.now() + (deps.resetWatchMs ?? 300_000);
    const done = (remade: boolean): void => {
      if (remade && resetAskedHere.get(k) === usedGen) resetAskedHere.delete(k);
      for (const r of releases) { try { r(); } catch { /* each one alone */ } }
    };
    // The generation is read off the event loop (a second's poll for up to the watch's time, on a disk that can stall).
    const readGen = (): Promise<string | null> => deps.readFileLater !== undefined ? deps.readFileLater(files.gen).catch(() => null) : Promise.resolve(deps.readFile(files.gen));
    // The reset task runs one instance at a time and drops a run asked while one is under way (another account's reset): a reset
    // asked at the command's end can be lost so, and the account then keeps its stamps, and a process of it that outlived the
    // command keeps running, until another lease asks. It is asked again while the generation isn't remade.
    const askAgain = deps.resetAskAgainMs ?? 20_000;
    let askedAt = Date.now();
    const look = async (): Promise<void> => {
      // Remade: a generation is there and it is another (an unreadable one, or the one used, is not remade).
      const remade = isFreshGeneration(await readGen(), usedGen);
      if (remade || !(await installedForReset())) { done(remade); return; }
      if (deps.ownerSid !== null && Date.now() < until && Date.now() - askedAt >= askAgain) {
        askedAt = Date.now();
        void deps.exec(runResetTaskArgs(deps.ownerSid), { timeoutMs: 30_000 }).catch(() => undefined);
      }
      const t = setTimeout(() => void look(), Date.now() < until ? poll : poll * 30);
      (t as { unref?: () => void }).unref?.();
    };
    const t = setTimeout(() => void look(), poll);
    (t as { unref?: () => void }).unref?.();
  };
  /** After an account's reset was asked: the moment its generation is remade (the reset ended every process of the account and checked that
   *  none remains before it wrote it) its stamps come off, if no command holds it by then (a new lease takes them off itself). */
  const restoreAfterReset = (principal: string): void => {
    if (!standing.has(standKey(principal))) return;
    const files = poolStateFiles(deps.leasesDir, principal);
    const until = Date.now() + (deps.resetWatchMs ?? 300_000);
    // Read off the event loop (a second's poll for up to the watch's time, on a disk that can stall).
    const later = (p: string): Promise<string | null> => deps.readFileLater !== undefined ? deps.readFileLater(p).catch(() => null) : Promise.resolve(deps.readFile(p));
    const look = async (): Promise<void> => {
      if (!standing.has(standKey(principal))) return;
      if (heldNow.has(principal)) return;
      const [gen, used] = await Promise.all([later(files.gen), later(files.used)]);
      if (!standing.has(standKey(principal)) || heldNow.has(principal)) return;
      if (isFreshGeneration(gen, used)) {
        if (process.env.MOSS_WIN_FENCE_TIMING === "1") console.error(`[win-fence] ${principal}: its reset remade the generation ${((Date.now() - (until - (deps.resetWatchMs ?? 300_000))) / 1000).toFixed(1)} s after its command ended`);
        void restoreStanding(principal); return;
      }
      // `sandbox remove` deletes the install marker and unregisters the reset task: no reset will come, and srt-win's uninstall refuses (exit 22) while
      // this process holds a stamp. The stamps are no use once the sandbox is gone: they come off as soon as the marker does.
      if (!(await installedForReset())) { if (!heldNow.has(principal)) void restoreStanding(principal); return; }
      if (Date.now() < until) { const t = setTimeout(() => void look(), deps.resetPollMs ?? 1_000); (t as { unref?: () => void }).unref?.(); }
    };
    const t = setTimeout(() => void look(), deps.resetPollMs ?? 1_000);
    (t as { unref?: () => void }).unref?.();
  };
  return {
    get available() { return availableNow(); },
    // A look of its own: one under way may have read before what the caller waits to see.
    look: async () => { await looking; await lookAgain(); },
    // Rule 8b's count: every command of this process from its exclusions' check to its end, so a fresh grant waits
    // until none is between that check and its own session grant.
    run: async (r: FencedRun): Promise<FencedRunResult> => {
      let again = 0;
      let refusedOnFolder: FencedRunResult | undefined;
      // The launcher's own `cwd_unusable` line is kept out of a streamed log: a command refused that way is run again, and its log must
      // hold the one attempt that ran (the final result still carries the refusal in words).
      const rr: FencedRun = r.onOutput === undefined ? r : { ...r, onOutput: (text: string, stream: "stdout" | "stderr") => {
        const kept = stream === "stderr" ? text.split("\n").filter((l) => !CWD_UNUSABLE_LINE.test(l)).join("\n") : text;
        if (kept === text) r.onOutput!(text, stream);
        else if (kept.trim() !== "") r.onOutput!(kept + "\n", stream);
      } };
      for (;;) {
        let res: FencedRunResult;
        try { res = await runOne(rr); } finally { if (counted.delete(rr)) commandsActive--; }
        // An account found faulty and not healed is out of the pool now: the command goes round again (it never started).
        // A run cancelled between attempts says so.
        if (healFailed.delete(rr)) { if (r.signal?.aborted) return { kind: "refused", reason: "cancelled before it started" }; continue; }
        // Refused by the launcher on entering its folder (PROVEN: win-launch-errors.ts `launcherNeverStarted`), its account healed:
        // once more on another account, up to the pool's size. Refused every time, or no account left to try, the folder is really
        // unusable and that refusal stands.
        if (suspects.delete(rr)) {
          if (r.signal?.aborted) return { kind: "refused", reason: "cancelled before it started" };
          if (again++ < 4) { refusedOnFolder = res; continue; }
          return res;
        }
        if (refusedOnFolder !== undefined && res.kind === "refused") return refusedOnFolder;
        return res;
      }
    },
  };

  /** The COM block (`win-dcom.ts`), read at every start (a feature update may reset the machine's value, a policy may override it): null when
   *  the launch list carries the sandbox group's deny first and no policy value is in force, else why a pool command is refused. Read again after
   *  2 s at most (four `reg query` calls). */
  async function comBlockProblem(): Promise<string | null> {
    if (comChecked !== null && Date.now() - comChecked.at < 2_000) return comChecked.problem;
    let state: DcomState | null = null;
    try { const t = deps.readFile(dcomStatePath(deps.leasesDir)); state = t === null ? null : (JSON.parse(t) as DcomState); } catch { state = null; }
    const policy: (string | null)[] = [];
    const local: (Uint8Array | null)[] = [];
    let problem: string | null = null;
    try {
      for (const spec of DCOM_SPECS) {
        const pol = await deps.exec(dcomQueryArgs(DCOM_POLICY_KEY, spec.name), { timeoutMs: 15_000 });
        policy.push(pol.code === 0 && parseRegValue(pol.stdout, spec.name) !== null ? parseRegValue(pol.stdout, spec.name)!.data : null);
        const loc = await deps.exec(dcomQueryArgs(DCOM_OLE_KEY, spec.name), { timeoutMs: 15_000 });
        local.push(loc.code === 0 ? regBinary(parseRegValue(loc.stdout, spec.name)) : null);
      }
      if (groupNow === undefined && deps.groupSid !== undefined) groupNow = deps.groupSid();
      problem = dcomProblem(state, { policy, local, currentGroupSid: deps.groupSid === undefined ? undefined : groupNow });
    } catch (e) { problem = `the COM block couldn't be checked (${e instanceof Error ? e.message : String(e)})`; }
    comChecked = { at: Date.now(), problem };
    return problem;
  }

  /** The shell a command runs in. Another computer's command on a Windows environment with no Git Bash here, sent with no shell named (an older MOSS, or a
   *  by-folder command), runs in PowerShell instead of being refused (its answer says so, `NO_BASH_NOTE`); one that names bash is refused in one line, as
   *  this computer's own Bash is. */
  function shellOf(r: FencedRun): { shell: WinShell; exe: string | null; fellBack: boolean } {
    const shell: WinShell = r.shell ?? "bash", exe = shell === "powershell" ? deps.shells.powershell : deps.shells.bash;
    if (exe === null && r.shell === undefined && deps.shells.powershell !== null && r.who.caller.kind === "peer") return { shell: "powershell", exe: deps.shells.powershell, fellBack: true };
    return { shell, exe, fellBack: false };
  }
  function noShell(shell: WinShell): string { return shell === "powershell" ? "Windows PowerShell isn't in System32" : "Git for Windows' bash isn't installed (Program Files\\Git, or this user's Programs\\Git)"; }

  /** A command the person approved to run outside the sandbox (`FencedRun.network`): it runs as the person, in the shell
   *  they have (Git Bash or Windows PowerShell), with the environment this engine has, which is theirs, and the network
   *  as it is, exactly as on a Mac and on Linux. It leases no account and needs no sandbox setup: nothing of the sandbox
   *  (its accounts, filters, stamps, grants or checks) is in this path. A command too long for the command line goes in
   *  as a script file in a folder made here for it and removed after. */
  async function runAsPerson(r: FencedRun): Promise<FencedRunResult> {
    await deps.lookAtShells?.();
    const { shell, exe, fellBack } = shellOf(r);
    if (exe === null) return { kind: "refused", reason: noShell(shell) };
    const folder = missingFolderNote(r.cwd);
    if (folder !== null) return { kind: "refused", reason: folder };
    const gitRoot = deps.shells.bash === null ? null : win32.dirname(win32.dirname(deps.shells.bash));
    const env = personRunEnv(process.env, gitRoot);
    let scriptDir: string | null = null;
    let argv: string[];
    try {
      if (r.command.length > WIN_COMMAND_INLINE_MAX) {
        scriptDir = join(fence.temp, `moss-outside-${randomBytes(6).toString("hex")}`);
        mkdirSync(scriptDir, { recursive: true });
        argv = shellScriptArgv(shell, exe, writeCommandScript(shell, r.command, scriptDir));
      } else argv = shellArgv(shell, exe, r.command);
    } catch (e) {
      if (scriptDir !== null) rmSync(scriptDir, { recursive: true, force: true });
      return { kind: "refused", reason: `the command is too long for Windows' command line and its script couldn't be written (${e instanceof Error ? e.message : String(e)}); nothing ran` };
    }
    // The session's live folders admit the accounts the engine names: here the person's own, while the command runs.
    const own = currentUserSid();
    const mountLease = own === null ? null : await (deps.mountLease ?? windowsMountLease)(r.who.caller, own, r.command).catch(() => null);
    try {
      const ran = await runCommand({ ...r, env }, { shell: shell === "powershell" ? "none" : "git-bash", argv });
      return fellBack && ran.kind === "exited" ? { ...ran, stderr: `${NO_BASH_NOTE}${ran.stderr}` } : ran;
    }
    finally { await mountLease?.().catch(() => undefined); if (scriptDir !== null) rmSync(scriptDir, { recursive: true, force: true }); }
  }

  async function runOne(r: FencedRun): Promise<FencedRunResult> {
    if (r.signal?.aborted) return { kind: "refused", reason: "cancelled before it started" };
    if (r.network === true) return runAsPerson(r);
    // The command's own time limit starts with its process (`runCommand`), so this wait is no part of it.
    let waited = 0;
    const command = {};
    for (;;) {
      // In first, then the look: a setup that starts now either sees this command or is seen by it, whichever app each is in.
      commandsInside.add(command);
      const mark = deps.marks?.hold("commands");
      try {
        if (!setupUnderWay(deps.marks)) {
          const res = await runInSandbox(r);
          return waited === 0 || res.kind === "refused" ? res : { ...res, stderr: `${setupWaitedLine(waited)}${res.stderr}` };
        }
      } finally { commandsInside.delete(command); mark?.release(); }
      const from = Date.now();
      if (waited === 0) { try { r.onOutput?.(`${SETUP_WAIT_LINE}\n`, "stderr"); } catch { /* a listener never fails the command */ } }
      waitingBy(1);
      try { await setupsOver(deps.marks, r.signal); } finally { waitingBy(-1); }
      if (r.signal?.aborted) return { kind: "refused", reason: "cancelled before it started" };
      waited += Math.max(1, Date.now() - from);
      // The setup let go of the read grant on the person's profile, perhaps the other app's: this command looks whether it is there.
      if (profileLookedAt.has(grantKey)) profileLookedAt.set(grantKey, 0);
    }
  }

  async function runInSandbox(r: FencedRun): Promise<FencedRunResult> {
    {
      point("win fence: command start");
      // The launcher's digest and the install marker, read off the event loop (the launcher is several MB; its read took seconds on a busy machine).
      const got = await installLater();
      point("win fence: install looked");
      if ("why" in got) return refuse(got.why);
      const com = await (deps.comProblem ?? comBlockProblem)();
      if (com !== null) return refuse(com);
      const fsp = await winfspGateNow(deps.winfspProblem ?? winfspDefaultCheck(deps));
      if (fsp !== null) return refuse(fsp);
      await startDuties();
      point("win fence: start duties");
      // Counted before the exclusions' check (the WS7 reviewer's nit): another command's check then sees this one.
      commandsActive++;
      counted.add(r);
      const readNote = await grantProfile();
      if (readNote === null) await refreshExcludes();
      point("win fence: profile grant");
      if (deps.lookAtShells !== undefined) await during("win fence: the shells looked at", () => deps.lookAtShells!());
      const { shell, exe, fellBack: fellBackToPowerShell } = shellOf(r);
      if (exe === null) return refuse(noShell(shell));
      // Rules 2 and 9: a principal for this command alone, and a fresh one.
      let leases: LeaseStore;
      try { leases = deps.leases(); } catch (e) { return refuse(e instanceof Error ? e.message : String(e)); }
      // Each phase's time, on stderr with MOSS_WIN_FENCE_TIMING=1 (the windows-fence workflow's measurement).
      const phases: string[] = [];
      let at = Date.now();
      // Each phase is also a loop-watch point (a fixed name), so a held loop is bracketed between two phases.
      const mark = (name: "seed" | "lease" | "plan" | "grant" | "denies" | "stamp" | "snapshot" | "exec" | "belt" | "revoke") => { point(`win fence: ${name}`); const now = Date.now(); phases.push(`${name} ${now - at} ms`); at = now; };
      // Rule 8d: what is new in the grant's containers, granted before this command's sandbox is drawn.
      const lookAt = Date.now();
      const fresh = readNote === null ? await Promise.race([newFolders(), Bun.sleep(deps.newFoldersStartMs ?? NEW_FOLDERS_START_MS).then((): NewFoldersLook => ({ listMs: 0, stampMs: 0, note: null, behind: true }))]) : null;
      if (fresh !== null) { phases.push(fresh.behind === true ? `children ${Date.now() - lookAt} ms (the refresh goes on behind)` : `children ${fresh.listMs}/${fresh.stampMs} ms`); at = Date.now(); }
      point("win fence: new folders look");
      // Rule 5: every command that reaches here runs only as a pool account (no network); an approved escape never does
      // (`runAsPerson`), so the escape account of an install is never leased.
      const kind = got.marker.members.filter((m) => m.network !== true);
      const open = kind.filter((m) => !leftOut.has(m.principal));
      const members = open;
      if (members.length === 0 && kind.length > 0) return refuse("every sandbox account was left out after a stopped command left it unable to enter its folder; restart MOSS");
      if (members.length === 0) return refuse(setupBashRefusal(null));
      // The command's folder must be there: the launcher starts in it (the process's own cwd), so a missing one makes the spawn itself
      // fail with an ENOENT that reads as a missing launcher. Said plainly here; a folder that exists but the sandbox account
      // can't enter is the launcher's own `cwd_unusable` (win-launch-errors.ts).
      const folder = blocking("win fence: command folder look", () => missingFolderNote(r.cwd));
      if (folder !== null) return refuse(folder);
      // Rule 3c's seed first, before an account is leased: a refusal here uses no account up (leasing marks a generation used, and a failed
      // read can wait up to 30 s for `user status`). It needs neither the plan nor the account.
      if (!(await seedRoots())) return refuse("the sandbox's list of folders it already opened (srt-win user status) couldn't be read; try again in a moment, and if it keeps failing press the setup button in MOSS's Settings again, or restart MOSS");
      mark("seed");
      const lease = await leaseFresh(leases, { ...got.marker, members }, deps.ownerSid!);
      const leasedAt = Date.now();
      mark("lease");
      if (!lease.ok) return refuse(lease.reason);
      phases.push(`flush ${lease.flushMs} ms`);
      let runHome: string | null = null;
      let flight: PlanInFlight | null = null;
      heldNow.add(lease.principal);
      const letGoHere = holdAccountHere(deps.leasesDir, lease.principal);
      /** Rule 8d: lets go of the command's reads entry, at its account's remade generation (`letGoAtRemade`). */
      let releaseReads: (() => void) | null = null;
      try {
        const drawn = blocking("win fence: plan drawn", () => r.sandbox !== undefined ? planFromSettings(r.sandbox) : planFromPolicy(fence, r.who.caller, r.cwd, { ...(o.bots ? { bots: o.bots() } : {}) }));
        const session = r.who.caller.kind === "session" ? r.who.caller.sessionId : "shared";
        const sessionTemp = win32.join(fence.temp, `moss-${session.replace(/[^A-Za-z0-9._-]/g, "_")}`);
        blocking("win fence: session temp made", () => { try { mkdirSync(sessionTemp, { recursive: true }); } catch { /* the grant below reports it */ } });
        // A dot-folder of the home as a root (the fully automatic level writes the home out entry by entry): the exclusions
        // srt-win has IN FORCE are read too, since it keeps every one ever granted, another engine's home's included (a
        // second MOSS home on this account is such a dot-folder). Unreadable: none added (srt-win's own check still
        // refuses the command, and nothing is granted).
        const dotRoots = drawn.writeRoots.some((x) => fold(win32.dirname(x)) === fold(fence.home) && win32.basename(x).startsWith("."));
        const inForce = dotRoots ? await (async () => {
          const st = await deps.exec([deps.launcher, "profile", "status"], { timeoutMs: 30_000 });
          return st.code === 0 ? parseProfileExclusions(st.stdout) : [];
        })() : [];
        // Another MOSS home on this account (the other app's, or a second home of the person's, named anything and anywhere in the home): its `run`
        // folder is excluded from the profile grant by name, so a write root that is that home, or holds it whole, is refused by srt-win for every command
        // of this engine ("a write grant on X would be inherited by the excluded X\\run"). Such a folder is left out of the write roots (a root that holds
        // one is written out by its entries): the command runs, and the engine's log says so once.
        const otherHomes = blocking("win fence: other MOSS homes", () => {
          try {
            const st = (deps.mossHomes ?? (() => registryStateWin(mossHomesRegistryDirWin())))();
            return st.kind === "ok" ? st.homes.filter((h) => fold(h) !== fold(fence.mossHome)) : [];
          } catch { return []; }
        });
        for (const h of otherHomes) {
          if (!drawn.writeRoots.some((x) => winUnder(h, x) || winUnder(x, h)) || leftOutHomes.has(fold(h))) continue;
          leftOutHomes.add(fold(h));
          console.error(`[win-fence] another MOSS home on this account (${h}) is left out of the command's write roots: srt-win refuses a write grant over the folder it excludes inside it`);
        }
        // Lane PW: the person's machine and user environment (the command's PATH and tool homes, and the PATH folders
        // under the home that are never roots): one awaited read shared by this draw and the child (`personEnvNow`, the
        // Windows reviewer's should-fix 3), its time said with the command's phases.
        const regAt = Date.now();
        const person = await personEnvNow({ systemRoot: deps.systemRoot, home: fence.home, log: (line) => console.error(line) });
        phases.push(`registry ${Date.now() - regAt} ms${person.cached ? " (shared)" : ""}`);
        const personEnv = person.env;
        point("win fence: person's environment");
        const personPath = blocking("win fence: PATH folders", () => personEnv === null ? [] : personPathFolders(personEnv, { exists: person.exists }));
        // JUDGING only (never the child's PATH): the registry unread, the engine's own Path stands in, so a PATH folder
        // at the home's top still never becomes a root (the reviewer's should-fix 2).
        const judgedPath = personEnv === null ? enginePathFolders() : personPath;
        // Every one of the person's PATH folders (the machine's too) and tool homes, WHEREVER it is (the security reviewer's
        // should-fix: `D:\\dev\\tools\\bin` on the Path inside a project root `D:\\dev`): never a root nor inside one, and a
        // standing deny when a root holds it. Never one at or above the home, the MOSS home or the temp folder, nor a
        // volume's root: those would hold every root.
        const sane = (f: string) => win32.dirname(f) !== f && ![fence.home, fence.mossHome, fence.temp].some((x) => winUnder(x, f));
        const pathNever = uniq(judgedPath).filter(sane);
        const toolNever = blocking("win fence: tool homes", () => toolHomeFolders(personEnv, fence.home, { exists: person.exists, anywhere: true }).filter(sane));
        const neverRoots = uniq([...pathNever, ...toolNever]);
        // A root granted before it was known to be one of them (a late read, a variable set since) is no one's root now:
        // out of every caller's current plan, and forgotten at once (behind any command still in it).
        const isNever = (p: string) => neverRoots.some((n) => winUnder(p, n));
        const nowNever = [...rootsHere.entries()].filter(([, x]) => isNever(x.path)).map(([k]) => k);
        if (nowNever.length > 0) {
          for (const set of currentRootsOf.values()) for (const k of nowNever) set.delete(k);
          void forgetBehind(nowNever, (line) => console.error(line));
        }
        const onPathRoots: string[] = [];
        const droppedRoots: string[] = [];
        // This computer's extras only on Windows itself (layout.ts `extrasHere`: a test elsewhere has none).
        const runLater = blocking("win fence: run-later folders", () => runLaterFolders(fence.home, process.platform === "win32" ? runLaterExtras("windows", fence.home) : {}));
        const mapped = blocking("win fence: roots mapped", () => windowsRoots(drawn.writeRoots, { home: fence.home, temp: fence.temp, sessionTemp, keep: [fence.mossHome], dropped: droppedRoots, homePath: pathNever, toolHomes: toolNever, onPath: onPathRoots,
          runLater,
          homeFolders: () => ordinaryTopFolders(fence.home, { os: "windows", mossHome: fence.mossHome, pathFolders: judgedPath }),
          // What this fence asks srt-win to exclude, and what srt-win has in force (it keeps each one recorded once
          // granted, existing or not).
          excluded: [...profileExcludeCandidates(fence), ...inForce, ...otherHomes] }));
        // The person's Read deny rules (`win-read-rules.ts`) join the command's read denies: stamped for what exists now, watched while the
        // command runs for a literal place or a fixed-depth pattern's new match (a `**` pattern's later match is held from the next command,
        // `watchedReadDenies`), their folders above protected against a rename, and (below) never re-opened by a grant.
        const personDenies = uniq(expandDriveless(r.personReadDenies ?? sharedDeniesNow(), mapped));
        const plan: WinPlan = { ...drawn, writeRoots: mapped, denyRead: personDenies.length === 0 ? drawn.denyRead : uniq([...drawn.denyRead, ...personDenies]), denyReadExcept: uniq([...mapped, ...drawn.readGrants]) };
        // The caller's own folders exist before they are granted: a root must be on the disk to carry its ACE.
        blocking("win fence: roots made", () => {
          for (const root of plan.writeRoots) {
            if (winUnder(root, fence.mossHome)) { try { mkdirSync(root, { recursive: true }); } catch { /* the grant below reports it */ } }
          }
        });
        // Each root `lstat`ed again just before its grant (the folders made above included): a link put in since the draw
        // is no root (should-fix b).
        const roots = blocking("win fence: roots looked at again", () => plan.writeRoots.filter((p) => existsSync(p) && noLinkOnTheWay(p)));
        // A root or a read grant strictly under a place the person's rules deny (an existing one, a pattern's matches too):
        // the fence's own denies leave the command's own folders out (`denyReadExcept`: a bot's scratch lies under the MOSS
        // home it may not read), but the person's rule is theirs, so such a folder is denied by name and not excepted. An
        // explicit allow on it (the grant) would otherwise beat the deny it inherits from its parent.
        // The walk of the rules is made ONCE per command (its matches are the command's stamps below, not walked again with the fence's own).
        const personHeld = personDenies.length === 0 ? [] : blocking("win fence: person's read-deny walk", () => existingDeniesOf(personDenies).paths);
        const personStray = personRootsUnder(personHeld, [...roots, ...plan.readGrants]);
        // A rename of a folder ABOVE a held place (inside a write root, whose MODIFY includes DELETE) would take the place with it, and the place's
        // own deny (this account's alone) would not follow it to a later command on another account: each such folder carries the account's DELETE
        // deny (srt-win `acl stamp` `denyDelete`). Past the cap the command is refused, never left with a folder it could rename away.
        const personAbove = foldersAboveHeld(personHeld, roots);
        if (personAbove.length > MAX_PROTECTED_FOLDERS) return refuse(`your Read deny rules hold places under ${personAbove.length} folders of this session's folders, more than the ${MAX_PROTECTED_FOLDERS} a command protects against a rename; narrow a rule (a \`**\` pattern over a large tree is the usual cause)`);
        // A link on the way from a root to a held place (a junction `proj\\shared` onto the folder the rule's file is in): the command could rename the link and the
        // next account would reach the file by the new name, with nothing to deny there. The link itself can't carry the guard (srt-win follows it), so the command
        // does not run, and says which link and which rule's place.
        const linkedAt = blocking("win fence: links above held places", () => linkAbove(personAbove, (d) => lstatSync(d).isSymbolicLink()));
        if (linkedAt !== undefined) return refuse(`a place your Read rules hold lies behind a link in a folder this command can change (${linkedAt}): the command could rename the link and reach the place by another name, so MOSS did not run it. Write the rule for the place itself (where the link leads), or remove the link`);
        if (personDenies.length > 0) phases.push(`the person's read rules ${personDenies.length} (held now: ${personHeld.length}; a root or grant under one: ${personStray.length}; folders above them: ${personAbove.length})`);
        const grantPlan = { ...plan, writeRoots: roots, denyReadExcept: personStray.length === 0 ? plan.denyReadExcept : plan.denyReadExcept.filter((e) => !personStray.some((x) => fold(x) === fold(e))) };
        // The standing denies (should-fix a, and the reviewer's should-fix 2): the run-later folders, the person's PATH
        // folders and tool homes, each that exists under a root (`~\\projA\\node_modules\\.bin` on the Path with `~\\projA` a root).
        const standingDenyList = blocking("win fence: standing denies", () => standingDenies(roots, [...runLater, ...neverRoots]));
        // Should-fix c / the reviewer's should-fix 1: the person's-folder roots go into this MOSS home's record before they
        // are granted, so a crash's are forgotten by its next start. A peer's calls keep their own record.
        // Every root outside the MOSS home and the temp folder, wherever it is (the Windows reviewer: a `D:\\dev` granted
        // through RequestAccess kept its persistent entry until uninstall): recorded, and forgotten at a session's end, the
        // engine's stop, a level drop and the next start like the home's.
        const personRoot = (x: string) => !winUnder(x, fence.mossHome) && !winUnder(x, fence.temp);
        if (r.who.caller.kind !== "peer") blocking("win fence: roots record", () => writeRootsRecord(fence.mossHome, roots.filter(personRoot)));
        const temp = r.env.TMPDIR !== undefined && roots.some((x) => winUnder(r.env.TMPDIR!, x)) ? r.env.TMPDIR : sessionTemp;
        // Rule 6: the command's home is a folder of its own inside its temp folder, made now and removed after it,
        // so what a tool keeps in its home (a git config, a cache) goes with the command too.
        runHome = win32.join(temp, `.moss-home-${randomBytes(6).toString("hex")}`);
        const runHomeWhy = await during("win fence: run home made", async () => {
          try {
            await mkdirAsync(win32.join(runHome!, "AppData", "Roaming"), { recursive: true });
            await mkdirAsync(win32.join(runHome!, "AppData", "Local"), { recursive: true });
            await mkdirAsync(commandRLibrary(runHome!), { recursive: true });
            return null;
          }
          catch (e) { return e instanceof Error ? e.message : String(e); }
        });
        if (runHomeWhy !== null) return refuse(`its home folder ${runHome} can't be made (${runHomeWhy})`);
        const template = gitTemplateDir(fence.mossHome);
        blocking("win fence: git template made", () => { try { mkdirSync(template, { recursive: true }); } catch { /* git then finds no template, and copies nothing */ } });
        // Rule 3: the session's write roots, held by the daemon (`--holder-pid`), each with its capability SID. The
        // roots' entries are for the sandbox group every pool member is in (the patched launcher's shared group), and
        // srt-win records them against the installed sandbox user, the install record's own (`marker_user_sid`):
        // so they are granted as that user, whichever member runs this command.
        mark("plan");
        // Rule 3b (the reviewer's WS2 finding 6): read grants are the sandbox group's, so while two commands run, each
        // can read what the other's grant opens. Read grants are a caller's own folders in the MOSS home (and the home
        // itself for a bot), and every plan denies by name the others' folders that exist when it starts; but a grant
        // on a folder made AFTER the other started carries an explicit allow that beats the farther deny the other
        // has above it. So a command waits while one of another caller runs whose read grant lies strictly under its
        // own read deny, or the reverse (`grantsConflict`): never both at once. Anything else a running command can
        // read through another's grant, its own plan allows too. A write root opens as a read grant does (its group
        // entry includes read, the WS3 reviewer's finding 1): a coding session's first command makes its outputs
        // folder a root while another's runs, so both count. Rule 3c: a root this process granted earlier, strictly
        // under one of this plan's read denies, is denied by name for this command (`strayRoots`).
        const own = uniq([...plan.writeRoots, ...plan.readGrants]);
        // The person's pattern matches that exist now count as literal denies here too: another session's root still granted under one (rule
        // `Read(**/secrets)` with `C:\\proj\\secrets\\gen` another command's root) carries an explicit allow that beats the deny it inherits.
        const planLiteral = plan.denyRead.filter((d) => !GLOB.test(d));
        const literalDenies = uniq([...planLiteral, ...personHeld]);
        // The person's places are denied to every root another command was granted under them, also one inside this command's OWN folders (a project
        // folder that holds another session's root): the fence's own denies leave a folder under an own root open (the command may read it), a rule of
        // the person's does not (`strayRootsUnder`).
        const strayFence = strayRoots(grantedRoots.values(), planLiteral, own);
        const stray = [...strayFence, ...strayRootsUnder(grantedRoots.values(), personHeld, own).filter((x) => !strayFence.some((y) => fold(y) === fold(x)))];
        // Only what is granted opens anything: the roots that exist (a missing one isn't granted) and the read grants.
        flight = { caller: callerKey(r.who.caller), opens: uniq([...roots, ...plan.readGrants]), denyRead: [...literalDenies, ...stray], roots };
        const waitUntil = Date.now() + (deps.leaseTimeoutMs ?? 120_000);
        let collided: { opens: string; deny: string } | undefined;
        let saidConflict = false;
        while ([...plansInFlight].some((y) => (collided = grantsConflictPair(flight!, y)) !== undefined)) {
          // Said once in the log, by name, so a wait behind another caller's command can be told apart from a slow one.
          if (!saidConflict) { saidConflict = true; console.error(`[win-fence] ${callerKey(r.who.caller)} waits for another caller's command: its folder ${collided!.opens} lies under ${collided!.deny}`); }
          if (Date.now() >= waitUntil) return refuse(`another session's command holds read grants this one may not share (${collided!.opens} lies under ${collided!.deny}); try again when it ends`);
          await Bun.sleep(deps.leasePollMs ?? 250);
        }
        plansInFlight.add(flight);
        // Should-fix c: a forget running on one of this command's own roots (and only those) is waited for; looked up in
        // the same step the flight is added, so a forget started later sees the flight and leaves the root.
        const ownForgets = roots.map((x) => forgetting.get(fold(x))).filter((p): p is Promise<boolean> => p !== undefined);
        if (ownForgets.length > 0) await Promise.all(ownForgets);
        const installed = await installedSandboxSid();
        if (installed === null) return refuse("the launcher reports no installed sandbox user; set Bash up again in MOSS's Settings");
        const grantSid = installed;
        // srt-win refuses every session grant while ANOTHER process writes or removes the profile read grant (exit 25):
        // this engine's own grant is awaited above, so that is another engine on this user (a second home) or the CLI's
        // `sandbox forget`. Tried again, a bounded while, then refused as before. The wait is what a principal lease waits
        // (2 minutes): srt-win answers 25 only while a LIVE profile operation holds its init lock (an OS lock let go when
        // its process dies, and its holder word checked), and those operations queue on that one lock, each 15-25 s on the
        // runner and often two per engine (the grant, then again for the folders it made): row 150 still met one after
        // 20 s (run 46003230665).
        const busyUntil = Date.now() + (deps.profileBusyWaitMs ?? 120_000);
        let grant: { code: number; stdout: string; stderr: string };
        let saidWaiting = false;
        for (;;) {
          // A command stopped while it waits (TaskStop, its session ending) stops waiting: whoever stopped it isn't held
          // for the rest of the bound. No grant is held between passes (the count was given back below).
          if (r.signal?.aborted) return { kind: "refused", reason: "cancelled before it started" };
          grant = await grantsInTurn(() => {
            heldGrants.inFlight++;
            return deps.exec(sessionGrantArgs({ launcher: deps.launcher, sid: grantSid, holderPid: process.pid }), {
              // Should-fix a: every run-later folder that exists under a root is denied for the sandbox group by the
              // persistent grant itself, kept with the root (a process that outlives its command still meets it).
              stdin: sessionGrantInput({ read: grantPlan.readGrants.filter((g) => !roots.some((x) => winUnder(g, x))), write: roots, ...(standingDenyList.length > 0 ? { denyWrite: standingDenyList } : {}) }), timeoutMs: 600_000,
            });
          });
          if (!profileBusy(grant) || Date.now() >= busyUntil) break;
          heldGrants.inFlight--;
          // Said once while it waits (srt-win itself waited 3 s before answering busy), to whoever streams the output.
          if (!saidWaiting) {
            saidWaiting = true;
            try { r.onOutput?.(`${PROFILE_BUSY_WAIT_LINE}\n`, "stderr"); } catch { /* a listener never fails the command */ }
          }
          // The pause ends early on the command's stop.
          await new Promise<void>((done) => {
            const onAbort = () => { clearTimeout(t); done(); };
            const t = setTimeout(() => { r.signal?.removeEventListener("abort", onAbort); done(); }, deps.profileBusyPollMs ?? 1_000);
            r.signal?.addEventListener("abort", onAbort, { once: true });
          });
        }
        /** Rule 8d: this command's reads, while it or a process it left may read what a refresh grants (from its denies' draw
         *  until its account is remade). */
        let running: RunningReads | null = null;
        try {
          mark("grant");
          if (grant.code !== 0) return refuse(`srt-win acl grant exited ${grant.code}: ${(grant.stderr || grant.stdout).trim().slice(0, 400)}`);
          for (const x of roots) { if (!grantedRoots.has(fold(x))) firstGrants.set(fold(x), (firstGrants.get(fold(x)) ?? 0) + 1); }
          for (const x of roots) grantedRoots.set(fold(x), x);
          // Should-fix c: this caller's current roots; a root its earlier plan named and this one doesn't is forgotten,
          // behind, when no other caller's current plan names it.
          if (r.who.caller.kind !== "peer") {
            // The person's folders: in the home, outside the MOSS home and the temp folder (the sessions' own folders there
            // are MOSS's).
            for (const x of roots) if (personRoot(x)) rootsHere.set(fold(x), { path: x, mossHome: fence.mossHome, deps });
            const key = callerKey(r.who.caller);
            const earlier = currentRootsOf.get(key);
            const now = new Set(roots.map(fold));
            currentRootsOf.set(key, now);
            if (earlier !== undefined) void forgetBehind([...earlier].filter((k) => !now.has(k)), (line) => console.error(line));
          }
          for (const l of rootGrantListeners) { try { l(roots, r.who.caller); } catch { /* a listener never fails the command */ } }
          // Rule 4: what exists of the fenced set, stamped for this command; past a root's walk budget, the folders it
          // didn't read are denied whole (`existingDeniesOf`). And rule 3c's stray roots, by name.
          // Rule 8d: registered BEFORE its denies are drawn from the disk, so a folder made after that draw and granted by
          // another command's refresh gets this command's denies stamped first (`stampRunningFor`).
          // The credential files beside a store the person moved (their GRADLE_USER_HOME, CARGO_HOME, npm prefix): read-denied as the default places are.
          const stores = movedStoreFiles(personEnv);
          const permission = { home: fence.home, writable: async (p: string) => deps.tryStoreStamp?.(p) || await personCanWrite(p), say: sayOnce };
          // Keep the source of each hold until after pattern expansion. A person's rule,
          // a built-in hold or another store can independently name the same npm file.
          const required = [...plan.denyRead, ...(homeReadDenies.get(grantKey) ?? []), ...await stampableStoreSecrets(stores.other, permission)];
          const npm: string[] = [];
          for (const p of await stampableStoreSecrets(stores.globalNpm, permission)) {
            if (winUnder(p, fence.home) || GLOB.test(p)) required.push(p);
            else npm.push(p);
          }
          const readDenies = [...required, ...npm];
          running = { denyRead: readDenies, ...(deps.lateWalk !== undefined ? { walk: deps.lateWalk } : {}), lateStamped: new Set(), stamp: refreshStampFor(lease.principal, got.marker.members.find((m) => m.principal === lease.principal)?.principalSid ?? null, lease.usedGen) };
          releaseReads = holdReadsForRefresh(running);
          const personKeys = new Set(personDenies.map(fold));
          const readWalk = blocking("fence: read-deny walk", () => existingDeniesOf(personDenies.length === 0 ? required : required.filter((d) => !personKeys.has(fold(d)))));
          const heldReads = blocking("win fence: stray roots looked at", () => [...readWalk.paths, ...personHeld, ...stray.filter((x) => existsSync(x)), ...personStray.filter((x) => existsSync(x))]);
          const denyRead = await perExecReadDenies(blocking("win fence: store files looked at", () => uniq([...heldReads, ...existingDenies(npm)])));
          // Rule 8c's start, for a long command: the protected places that are there already and are shut to it by its own read denies, each as it stands.
          // One under a denied folder counts only while no folder between the two is opened to the command (on one and the same folder the deny comes first).
          const shutFromStart = new Map<string, string | undefined>();
          const opened = [...roots, ...plan.readGrants];
          if (r.onFenceGrew !== undefined) await during("win fence: profile excludes look", async () => {
            for (const p of await profileExcludesLater()) if (readWalk.paths.some((d) => fold(d) === fold(p) || (winUnder(p, d) && !opened.some((g) => winUnder(p, g) && winUnder(g, d) && fold(g) !== fold(d))))) shutFromStart.set(fold(p), await standsAs(p));
          });
          // A root its caller checks by identity (`identityChecked`) is stamped with exactly what the caller recorded.
          const split = checkedRootSplit(plan.denyWrite, roots, o.identityChecked);
          const beltRoots = split.beltRoots;
          const writeWalk = blocking("fence: write-deny walk", () => existingDeniesOf(split.walk, { skipFolders: WRITE_WALK_SKIPS }));
          if (writeWalk.skipped.length > 0) console.error(`[win-fence] ${lease.principal}: held names inside node_modules are left out of this command's write denies (${writeWalk.skipped.length}${writeWalk.skipped.length >= 16 ? "+" : ""} folder(s) not walked, e.g. ${writeWalk.skipped[0]})`);
          // Only a write deny at or under a write root is stamped: nothing outside the roots is writable with the
          // write-restricted token (rule 3), and each stamp on a folder is a DACL write Windows carries down its whole
          // tree, then takes back after the command (tens of seconds on a big one).
          const denyWrite = [...writeWalk.paths.filter((d) => roots.some((x) => winUnder(d, x)) && split.keep(d)), ...split.stamped];
          mark("denies");
          // Rule 4's belt: a fenced path that doesn't exist yet but could be made inside a write root (a PowerShell
          // profile under Documents when the home's folders are written) can't carry a deny; if the command makes it,
          // it is moved aside after the run, as on Linux (`quarantineWin`).
          const missingFenced = new Map<string, boolean>();
          blocking("win fence: missing fenced paths look", () => {
            for (const d of plan.denyWrite) {
              if (GLOB.test(d) || !beltRoots.some((x) => winUnder(d, x) && fold(d) !== fold(x))) continue;
              let there = false;
              try { lstatSync(d); there = true; } catch { /* missing */ }
              if (!there && missingFenced.size < 2_000) missingFenced.set(d, false);
            }
          });
          const gitRoot = deps.shells.bash === null ? null : win32.dirname(win32.dirname(deps.shells.bash));
          const env = blocking("win fence: child environment", () => winChildEnv({ profileRoot: runHome!, temp, systemRoot: deps.systemRoot, gitRoot, gitTemplate: template, username: lease.principal, safeDirectories: [r.cwd, ...roots], tools: childToolEnv(personEnv, { home: fence.home, writeRoots: roots, exists: person.exists }),
            stores: childStoreEnv(personEnv, { home: fence.home, runHome: runHome!, exists: person.exists }) }));
          // An account an earlier command of was cut off (a stop, a time limit, the daemon ending, the launcher crashing: its journal is
          // still there) is READ, and healed only if an explicit deny for it is found (`healPoolAccount`), while this command holds its
          // lease and before anything is stamped for this one; not healed, the account is out of the pool for this engine run.
          const healSid = got.marker.members.find((m) => m.principal === lease.principal)?.principalSid ?? null;
          const healHere = (paths: readonly string[], cause: "refusal" | "journal"): Promise<string | null> => healSid === null ? Promise.resolve("its SID isn't recorded") : healAccount(lease.proof, healSid, paths, async () => {
            const noop = winExecArgv({ launcher: deps.launcher, user: lease.principal, plan: { ...grantPlan, denyRead: [], denyWrite: [] }, denyRead: [], denyWrite: [], env,
              shell: [win32.join(deps.systemRoot, "System32", "cmd.exe"), "/d", "/c", "exit 0"], heldBy: process.pid, allowLoopback: got.marker.ports === true });
            if ("refused" in noop) return noop.refused;
            const v = await runCommand({ command: "exit 0", cwd: temp, env: minimalChildEnv(), timeoutMs: 60_000, who: r.who }, { shell: "none", argv: noop.argv });
            return v.kind === "exited" && v.code === 0 ? null : v.kind === "exited" ? `it still can't start a command in ${temp} (exit ${v.code})` : `a launch as it ${v.kind === "refused" ? "was refused" : "didn't end"}`;
          }, { cause, leasedAt, cwd: r.cwd });
          const leaveOut = (why: string): FencedRunResult => {
            leftOut.add(lease.principal);
            console.error(`[win-fence] ${lease.principal} left out of the pool for this engine run: ${why}`);
            healFailed.add(r);
            // TODO(lane EN, lane/en-engine-notice): when every account is left out the person is told only by this refusal and the console
            // line above; raise an engine notice for "every sandbox account was left out; restart MOSS" once that lane's door exists.
            return refuse(`the sandbox account ${lease.principal} is left out (${why})`);
          };
          await usableJournal();
          // The stamps an earlier command of this process left on this account (kept until its reset): taken off first, by holder. The heal
          // below is for a journal with NO such record (an engine that was killed, a launcher cut off): never a command's ordinary path.
          const hadStanding = standingStamps.has(standKey(lease.principal));
          if (hadStanding) { await restoreStanding(lease.principal); clearJournal(lease.principal); }
          const leftover = hadStanding ? null : blocking("win fence: journal read", () => readJournal(lease.principal));
          if (leftover !== null) {
            const why = await healHere(leftover, "journal");
            if (why !== null) return leaveOut(why);
            clearJournal(lease.principal);
          }
          // A long command goes in as a script file in the command's own home folder (made above, removed after); the checks on
          // what runs were made on `r.command` by its caller and are the same for the file's text.
          point("win fence: journal ready");
          let shellLine: string[];
          if (r.command.length > WIN_COMMAND_INLINE_MAX) {
            try { const home = runHome; shellLine = shellScriptArgv(shell, exe, blocking("win fence: command script written", () => writeCommandScript(shell, r.command, home))); }
            catch (e) { return refuse(`the command is too long for Windows' command line and its script couldn't be written in ${runHome} (${e instanceof Error ? e.message : String(e)}); nothing ran`); }
          } else shellLine = shellArgv(shell, exe, r.command);
          const built = blocking("win fence: launcher argv", () => winExecArgv({ launcher: deps.launcher, user: lease.principal, plan: grantPlan, denyRead: deps.alsoPerExec === true ? denyRead : [], denyWrite: deps.alsoPerExec === true ? denyWrite : [], env, shell: shellLine, heldBy: process.pid, allowLoopback: got.marker.ports === true, forwardStdin: r.stdinPort !== undefined }));
          if ("refused" in built) return refuse(built.refused);
          // The stamps are this process's, not the launcher's (`acl stamp --holder-pid`): the launcher takes the denies it stamped per exec
          // off when it ends, and a process the command left outside its job (a COM server, anything that outlived it) holds the command's
          // write-restricted token and could then plant a hook or an `.envrc` the person's own tools run. These stay on the person's folders,
          // for this pool account's SID alone (so the person is unaffected), until the account's reset has ended every process of it, its next
          // lease, or this process ends (`restoreStanding`). The full list is stamped at every command, not the difference: a folder made
          // again since (a replaced `.git`) lost its deny with the old object.
          // A Windows peer folder (`identityChecked.verify`): its held places stamped FIRST, then every identity its caller recorded read
          // again, and only then the rest and the launch. A rename racing the stamps (a local command writing the same folder between the
          // record and here) can then never leave the person's entry unstamped and a decoy stamped: the command is refused instead.
          const standSid = got.marker.members.find((m) => m.principal === lease.principal)?.principalSid ?? null;
          if (standSid === null) return refuse("the sandbox account's SID isn't recorded, so the command's held places can't be stamped");
          const stampNow = (read: readonly string[], write: readonly string[], above: readonly string[] = []) => {
            // Noted BEFORE the stamp: a stamp that half happened is known and taken off.
            if (!noteStanding(lease.principal, standSid, read, [...write, ...above])) return Promise.resolve({ code: 1, stdout: "", stderr: `more than ${MAX_STAMPED_PATHS} paths would carry this account's stamps` });
            return holderOp(() => deps.exec([deps.launcher, "acl", "stamp", "--holder-pid", String(process.pid), "--sandbox-user-sid", standSid],
              { stdin: JSON.stringify({ denyRead: [...read], denyWrite: [...write], ...(above.length > 0 ? { denyDelete: [...above] } : {}) }), timeoutMs: 120_000 }));
          };
          const checkedFirst = o.identityChecked;
          // The paths about to carry this account's stamps, kept until they are taken off.
          await writeJournal(lease.principal, [...new Set([...(standingStamps.get(standKey(lease.principal))?.paths ?? []), ...checkedFirst?.stamped ?? [], ...denyRead, ...denyWrite, ...personAbove])].slice(0, MAX_STAMPED_PATHS));
          if (checkedFirst?.verify !== undefined && checkedFirst.stamped.length > 0) {
            const st = await stampNow([], checkedFirst.stamped);
            if (st.code !== 0) return refuse(`the held places in ${checkedFirst.root} couldn't be stamped before the command (srt-win acl stamp exited ${st.code})`);
            const changed = blocking("win fence: held places checked again", () => checkedFirst.verify!());
            if (changed !== undefined) return refuse(`${changed}, so it didn't run; try it again`);
          }
          if (denyRead.length > 0 || denyWrite.length > 0 || personAbove.length > 0) {
            let st = await stampNow(denyRead, denyWrite, personAbove);
            // An inconclusive WRITE_DAC check (e.g. a busy file) leaves the stamp to decide.
            // Only a global npm config held solely as such can take the existing notice path.
            // Stamp the entire remaining set again before starting the command even once.
            while (st.code !== 0) {
              const file = npm.find((p) => denyRead.includes(p) && npmReadStampDenied(p, st));
              if (!file || heldReads.some((d) => winUnder(file, d)) || personKeys.has(fold(file))) break;
              if (denyWrite.some((d) => fold(d) === fold(file)) || personAbove.some((d) => fold(d) === fold(file))) break;
              if (!(await lstatAsync(file).then((s) => s.isFile(), () => false))) break;
              sayOnce(storePermissionNotice(file), file);
              denyRead.splice(denyRead.indexOf(file), 1);
              for (let i = readDenies.length - 1; i >= required.length; i--) {
                if (fold(readDenies[i]!) === fold(file)) readDenies.splice(i, 1);
              }
              st = denyRead.length || denyWrite.length || personAbove.length
                ? await stampNow(denyRead, denyWrite, personAbove) : { code: 0, stdout: "", stderr: "" };
            }
            if (st.code !== 0) {
              const said = (st.stderr || st.stdout).trim();
              // A held file with a second name: said in plain words, naming the file once (the srt-win line stays in the engine log).
              const linked = hardlinkedFile(said);
              if (linked !== null) {
                console.error(`[win-fence] ${said.slice(0, 600)}`);
                return refuse(hardlinkRefusalText(linked, personHeld.some((x) => fold(x) === fold(linked))));
              }
              return refuse(`the command's held places couldn't be stamped (srt-win acl stamp exited ${st.code}: ${said.slice(0, 300)})`);
            }
          }
          mark("stamp");
          // Rule 7's snapshot: the git places under the roots as they are now.
          const places = gitPlaces(beltRoots);
          point("win fence: git places before");
          const configBefore = blocking("fence: git config snapshot", () => snapshotFiles(places.configs));
          const hooksBefore = blocking("fence: git hooks snapshot", () => hookFiles(places.hooks));
          mark("snapshot");
          const runShell: RunShell = shell === "powershell" ? "none" : "git-bash";
          // MOSS_WIN_FENCE_TIMING=1 (the windows-fence workflow): the broker says what it stamped (no `--quiet`), and
          // its own lines go to the timing line, never into the command's output.
          const timing = process.env.MOSS_WIN_FENCE_TIMING === "1";
          const argv = timing ? built.argv.filter((a, i) => !(a === "--quiet" && i < built.argv.indexOf("--"))) : built.argv;
          // Rule 8c (lane WS7, the WS7 reviewer's items 1 and 3; lane WS8): a long command is planned and stamped once, at
          // its start, so what the fence protects that appears later would stay open to it for its whole life, and the
          // profile grant's refresh (rule 8b) can't run while it holds its session grant. So while it runs, its fenced
          // set is looked at again every `fenceWatchMs` (`lateFenceStep` decides):
          //  - a new path its read denies match (`watchedReadDenies`: the literal ones and the fixed-depth globs; a new
          //    conversation's transcript sidecar in the MOSS home, made in a folder the command reads, is the common
          //    one) is stamped for the command's own account, live (`acl stamp`, held by this process, released when
          //    the command ends): the command keeps running, and the path is closed to it from that look on. Only when
          //    the stamp fails is it ended. (Lane WS8: ending it on each new sidecar ended every background command at
          //    every new conversation.)
          //  - a new protected ROOT (a place the profile grant must now exclude, compared with what the grant IN FORCE
          //    holds, the WS7 reviewer's point) ends it: the grant is made again only when no command runs. One that was there
          //    when the command started, and is shut to it by its own denies since, is not new to it, for as long as it is the
          //    same file or folder (`shutFromStart`): the grant can't take a place in while the stamps of a command that ended
          //    still stand (srt-win's exit 22/24, until that account's reset), so after a place appeared every background
          //    command was ended at its first look, and again when it was run again, for as long as commands followed each other.
          // Between a path's appearing and the next look it is open to the command: that is the window (`fenceWatchMs`,
          // 5 s; one look costs a few ms). Write denies are not watched: inside its own write roots the command makes
          // such paths itself (a `git clone` makes `.git\hooks`), dealt with after it as for any command (rule 4's belt).
          // A foreground command has no watch: it lives at most its 10-minute limit, and the next one is planned anew.
          const memberSid = got.marker.members.find((m) => m.principal === lease.principal)?.principalSid ?? null;
          let watchOver = false;
          const fenceWatch = r.onFenceGrew === undefined ? null : (() => {
            const had = blocking("win fence: running command's fence look", () => new Set(watchedReadDenies(plan.denyRead).map(fold)));
            const aboveDone = new Set(personAbove.map(fold));
            let busy = false, done = false;
            const end = (why: string) => { done = true; clearInterval(t); console.error(`[win-fence] ${lease.principal}: a long command is ended: ${why}`); try { r.onFenceGrew!(); } catch { /* the caller's own */ } };
            const t = setInterval(() => {
              if (busy || done) return;
              busy = true;
              void (async () => {
                // Windows now and then writes its own records for seconds, and every file call waits meanwhile (two runs: 3 to 5 s each, the engine
                // standing still). So the disk is waited for off the event loop; the look after it is the same as ever.
                await during("win fence: the disk answers", () => (deps.diskAnswers ?? diskAnswers)([fence.home, fence.mossHome, r.cwd]));
                if (done || watchOver) return;
                const excluded = await during("win fence: profile excludes look", profileExcludesLater);
                if (done || watchOver) return;
                const granted = grantedExcludes.get(grantKey);
                const grown: string[] = [];
                for (const x of granted === undefined ? [] : excluded) {
                  if (granted!.some((e) => fold(e) === fold(x))) continue;
                  const at = shutFromStart.get(fold(x));
                  if (at === undefined || (await standsAs(x)) !== at) grown.push(x);
                }
                if (done || watchOver) return;
                const step = blocking("win fence: running command's fence look", () => lateFenceStep({
                  freshReads: watchedReadDenies(plan.denyRead).filter((x) => !had.has(fold(x)) && !running!.lateStamped.has(fold(x))),
                  excludesGrew: grown.length > 0,
                  sid: memberSid,
                }));
                if (step.kind === "end") return end(grown.length > 0 ? `protected since it started: ${grown.map((x) => win32.basename(x)).join(", ")}` : "a protected path appeared and its account isn't recorded");
                if (step.kind === "none") return;
                // Noted (and journaled) BEFORE the stamp, as at the command's start: a stamp that half happened is known and taken off. Past the cap it ends the command, as a failed stamp does.
                // A new match's folders above it (a new folder in a root) carry the rename guard too, the ones already guarded left out.
                const aboveNew = foldersAboveHeld(step.paths, roots).filter((x) => !aboveDone.has(fold(x)));
                if (!noteStanding(lease.principal, memberSid!, step.paths, aboveNew)) return end("too many protected paths appeared for one account");
                await writeJournal(lease.principal, [...(standingStamps.get(standKey(lease.principal))?.paths ?? [])]);
                const stamped = await holderOp(() => deps.exec([deps.launcher, "acl", "stamp", "--holder-pid", String(process.pid), "--sandbox-user-sid", memberSid!],
                  { stdin: JSON.stringify({ denyRead: step.paths, denyWrite: [], ...(aboveNew.length > 0 ? { denyDelete: aboveNew } : {}) }), timeoutMs: 60_000 }));
                if (stamped.code !== 0) return end(`a protected path that appeared couldn't be stamped (exit ${stamped.code}: ${stamped.stderr.trim().slice(0, 200)})`);
                for (const x of aboveNew) aboveDone.add(fold(x));
                for (const x of step.paths) had.add(fold(x));
                if (process.env.MOSS_WIN_FENCE_TIMING === "1") console.error(`[win-fence] ${lease.principal}: stamped late: ${step.paths.map((x) => win32.basename(x)).join(",")}`);
              })().catch((err: unknown) => end(`the look at it failed: ${err instanceof Error ? err.message : String(err)}`)).finally(() => { busy = false; });
            }, deps.fenceWatchMs ?? 5_000);
            return t;
          })();
          // The bot's live folders (mount/windows-mounts.ts): this account leased on them for this command alone, let go
          // as soon as it has ended (before the account is let go). A command whose session has none: as before.
          point("win fence: live folder lease asked");
          const mountLease = memberSid === null ? null : await (deps.mountLease ?? windowsMountLease)(r.who.caller, memberSid, r.command);
          point("win fence: command spawned");
          const ran = await runCommand({ ...r, env: minimalChildEnv() }, { shell: runShell, argv })
            .finally(async () => { point("win fence: command ended"); watchOver = true; if (fenceWatch !== null) clearInterval(fenceWatch); await mountLease?.(); point("win fence: live folder lease let go"); });
          // A command ended from outside (a stop, a time limit) had its
          // launcher killed with its job, which never takes them off: its journal stays and the account is READ (and healed only if a deny
          // for it is found) at its next lease. Why a launcher is ever refused entering its folder (`cwd_unusable`, exit 27) is NOT
          // established: a leftover per-account deny was seen together with it in probes 1 and 4, but planting that deny does not make
          // the launcher refuse on a runner, and a refusal was seen on an account nobody had journaled (run 46404066558). Exit 27 itself:
          // the command is run once more on another account (the run loop in `run`).
          // (A launcher that never started stamped nothing.)
          // The journal stays while the stamps do (they are this process's, kept past the command): it goes when they are taken off.
          const journaledBefore = blocking("win fence: journal read", () => readJournal(lease.principal)) ?? [];
          // Refused BY THE LAUNCHER on entering its folder (proven: exit 27, empty stdout, its `cwd_unusable` line last; a command's own
          // exit 27 is its own result and never run again): the account is read first (the clear above removed its journal, so it was
          // read just before), one diagnostic is logged, and only a deny found for it is taken off, now, while its lease is held and its
          // launcher is gone; the run loop goes again. Healed and still refused further on, the refusal stands.
          if (ran.kind === "exited" && launcherNeverStarted(ran.code, ran.stdout, ran.stderr)) {
            await restoreStanding(lease.principal);
            const why = await healHere(journaledBefore, "refusal");
            if (why !== null) return leaveOut(why);
            suspects.add(r);
          }
          mark("exec");
          if (ran.kind === "refused") return ran;
          let result = ran;
          if (timing) {
            const said = ran.stderr.split(/\r?\n/).filter((l) => l.startsWith("srt-win:"));
            phases.push(`denies ${denyRead.length}r/${denyWrite.length}w (read: ${denyRead.map((d) => win32.basename(d)).join(",").slice(0, 300)}), except ${grantPlan.denyReadExcept.length}, roots ${roots.length}; ${said.join(" | ").slice(0, 1500)}`);
            result = { ...ran, stderr: ran.stderr.split(/\r?\n/).filter((l) => !l.startsWith("srt-win:")).join("\n") };
          }
          // A folder the launcher couldn't start the command in is said in words, not as its JSON line and exit code.
          if (ran.kind === "exited") {
            const refused = explainLauncherCwd(ran.code, ran.stderr);
            if (refused !== null) result = { ...result, stderr: `${refused}\n${result.stderr}` };
          }
          const after = gitPlaces(beltRoots);
          point("win fence: git places after");
          for (const p of after.configs) if (!configBefore.has(p)) configBefore.set(p, null);
          const revertedKeys = await during("fence: git config revert", () => revertPlantedGitKeysLater(configBefore));
          const notes = [fellBackToPowerShell ? NO_BASH_NOTE : null, readNote === null ? null : `moss: ${readNote}\n`, fresh?.note == null ? null : `moss: ${fresh.note}\n`, droppedRootsNoteWin(droppedRoots, fence.home), onPathNote(callerKey(r.who.caller), onPathRoots, fence.home),
            homeTopRefusalNote(`${ran.stderr}\n${ran.stdout}`, fence.home, roots), revertedKeys, blocking("fence: hooks quarantine", () => quarantineHooks(hooksBefore, after.hooks, fence.mossHome)), blocking("fence: planted-path quarantine", () => quarantineWin(missingFenced, fence.mossHome)),
            blocking("fence: pattern quarantine", () => quarantinePatternMatches(plan.denyWrite, beltRoots, writeWalk.paths, fence.mossHome))].filter((n): n is string => n !== null);
          mark("belt");
          const standEntry = standingStamps.get(standKey(lease.principal));
          if (standEntry !== undefined) {
            // Late (after the account's reset, up to a minute on): what the person made in that time is theirs, so only a path OWNED by this very
            // account is put away (a survivor of the command made it); a path whose owner can't be read stays, as does anything the person made.
            const sid = memberSid;
            const ownedHere = (x: string): boolean => {
              if (sid === null) return false;
              const sddl = deps.sddlOf?.(x) ?? null;
              return sddl !== null && sddl.toUpperCase().startsWith(`O:${sid.toUpperCase()}`);
            };
            standEntry.afterReset = () => {
              const mine = new Map<string, boolean>();
              for (const [x, was] of missingFenced) mine.set(x, was || !ownedHere(x));
              for (const f of [() => quarantineWin(mine, fence.mossHome), () => quarantinePatternMatches(plan.denyWrite, beltRoots, writeWalk.paths, fence.mossHome, {}, ownedHere)]) {
                const n = f();
                if (n !== null) console.error(`[win-fence] ${lease.principal}: after its reset: ${n.trim().slice(0, 300)}`);
              }
            };
          }
          return notes.length === 0 ? result : { ...result, stderr: result.stderr + notes.join("") };
        } finally {
          // Rule 8d: the command's entry stays registered until its account is remade (`letGoAtRemade`, in the end below): a
          // process of the account that outlived the command is still covered by its denies until the reset ends it.
          // The per-session claims end with the last command of this process (`heldGrants`); the persistent roots stay
          // (only a token carrying a root's capability SID writes there, and only a command whose sandbox names it). The account's STAMPS
          // stay (`restoreStanding`).
          await grantsInTurn(async () => {
            if (--heldGrants.inFlight === 0) await deps.exec(sessionRevokeArgs({ launcher: deps.launcher, sid: grantSid, holderPid: process.pid }), { timeoutMs: 120_000 });
          });
          mark("revoke");
          if (process.env.MOSS_WIN_FENCE_TIMING === "1") console.error(`[win-fence] ${lease.principal}: ${phases.join(", ")}`);
        }
      } finally {
        if (flight !== null) plansInFlight.delete(flight);
        // Roots a forget left because this command (or another) opened them: tried again now that it ended.
        if (deferredForgets.size > 0) { const keys = [...deferredForgets]; void forgetBehind(keys, (line) => console.error(line)); }
        // Rule 8d: the generation this command's lease marked used (the lease's own value, never one read after the lock is let
        // go: a reset could have written the next one by then); its lock held while that is still the used one is the reset's
        // (`ownResetHolds`). The account stops being this process's own (`holdAccountHere`) before its lock is let go, never after.
        const usedGen = lease.usedGen;
        if (usedGen !== "") resetAskedHere.set(leaseKey(deps.leasesDir, lease.principal), usedGen);
        letGoHere();
        lease.release();
        heldNow.delete(lease.principal);
        letGoAtRemade(lease.principal, usedGen, releaseReads === null ? [] : [releaseReads]);
        if (runHome !== null) {
          const gone = runHome;
          await during("win fence: run home removed", () => rmAsync(gone, { recursive: true, force: true }))
            .catch(() => { /* best effort: it is in the command's own temp */ });
        }
        point("win fence: command let go");
        // Rule 9: the principal's profile and hive go now, before another command takes it (the reset task, SYSTEM; it ends every process of the
        // account and checks that none remains before it writes the new generation). The account's stamps come off then.
        void deps.exec(runResetTaskArgs(deps.ownerSid!), { timeoutMs: 30_000 });
        restoreAfterReset(lease.principal);
      }
    }
  }

  async function healAccount(lease: LeaseProof, sid: string, journaled: readonly string[], verify: () => Promise<string | null>,
    o: { cause: "refusal" | "journal"; leasedAt: number; cwd: string; strict?: boolean }): Promise<string | null> {
    // The credential files beside the person's moved stores that a command's start stamps a deny on (outside the roots the heal judges).
    let also: string[] = [];
    try {
      const person = await personEnvNow({ systemRoot: deps.systemRoot, home: fence.home, log: () => undefined });
      also = await stampableStoreSecrets(movedStoreSecrets(person.env), { home: fence.home, writable: personCanWrite });
    } catch { /* none: such a path is then not judged, as before */ }
    return healPoolAccount({ deps, fence }, lease, sid, journaled, verify, { ...o, also });
  }
  function leaseFresh(leases: LeaseStore, marker: InstallMarker, ownerSid: string) { return leasePoolAccount(deps, leases, marker, ownerSid); }
}

/** The ACEs of an SDDL string whose trustee is exactly `sid` (never a longer SID with the same prefix), each with whether it is an explicit
 *  (flags without `ID`) DENY (`D` or `OD`; never an allow `A` that happens to carry the DELETE right). Reads the DACL part only. */
export function aceNaming(sddl: string, sid: string): { text: string; explicitDeny: boolean }[] | null {
  const entries = daclEntries(sddl);
  if (entries === null) return null;
  const out: { text: string; explicitDeny: boolean }[] = [];
  for (const e of entries) {
    const f = e.split(";");
    if ((f[5] ?? "").toUpperCase() !== sid.toUpperCase()) continue;
    const flags: string[] = (f[1] ?? "").toUpperCase().match(/../g) ?? [];
    out.push({ text: `(${e})`.slice(0, 80), explicitDeny: (f[0] === "D" || f[0] === "OD") && !flags.includes("ID") });
  }
  return out;
}

/** The entries of an SDDL string's DACL (the text inside each top-level parenthesis pair), split by BALANCED parentheses: a callback
 *  entry (`XA`/`XD`) carries a condition in parentheses of its own, and a quoted string in it may hold a parenthesis too. `[]` when
 *  there is no DACL; null when the list does not parse whole (an unbalanced parenthesis, text between entries), which no caller
 *  judges. The SACL (`S:`) is not read. */
/** The one kind of entry the journal's PARENT may carry besides the owner's, SYSTEM's and Administrators': an ALLOW entry (`A;`) whose mask,
 *  written in hex, lies inside FILE_GENERIC_READ|FILE_GENERIC_EXECUTE (0x1200a9: read data, read EAs, execute, read attributes, read control,
 *  synchronize). So no write, add-file, add-subfolder, delete, delete-child, write-DAC or write-owner bit, and no generic bit left unmapped
 *  (GENERIC_READ and the like are 0x80000000 and up, outside the mask); a deny entry or one written in letters is refused. */
export function journalParentReadEntry(entry: string): boolean {
  // SDDL writes some masks as letters: only FR (FILE_GENERIC_READ, 0x120089) and FX (FILE_GENERIC_EXECUTE, 0x1200a0), both inside the mask, are
  // accepted, and no other letter right (the letters are not otherwise judged).
  if (/^A;[A-Z]*;(FR|FX);;;[^;)]+$/.test(entry)) return true;
  const h = /^A;[A-Z]*;0x([0-9a-fA-F]+);;;[^;)]+$/.exec(entry);
  return h !== null && (parseInt(h[1]!, 16) & ~0x1200a9) === 0;
}

/** The owner of the journal's parent, from its SDDL (`O:`): the person, SYSTEM or Administrators; anything else (a sandbox account, an
 *  unreadable owner) is refused. */
export function journalOwnerTrusted(sddl: string | null, ownerSid: string): boolean {
  const o = sddl === null ? null : /^O:(.+?)(?=G:|D:|S:|$)/.exec(sddl)?.[1] ?? null;
  return o !== null && sddlTrusteeIsTrusted(o, ownerSid);
}

/** A trustee the journal's folders may name: the person, SYSTEM or Administrators. SDDL writes the machine's built-in Administrator account (RID 500,
 *  the runner's own user) as the alias `LA`, so `LA` is the person when the person's SID ends in -500. */
export function sddlTrusteeIsTrusted(trustee: string, ownerSid: string): boolean {
  return trustee === ownerSid || trustee === "SY" || trustee === "S-1-5-18" || trustee === "BA" || trustee === "S-1-5-32-544" || (trustee === "LA" && /-500$/.test(ownerSid));
}

export function daclEntries(sddl: string): string[] | null {
  const at = sddl.search(/D:(?=[A-Z]*(?:\(|S:|$))/);
  if (at < 0) return [];
  let i = at + 2;
  while (i < sddl.length && /[A-Z]/.test(sddl[i]!) && !sddl.startsWith("S:", i)) i++;
  const out: string[] = [];
  while (i < sddl.length && !sddl.startsWith("S:", i)) {
    if (sddl[i] !== "(") return null;
    let depth = 0;
    let quoted = false;
    let j = i;
    for (; j < sddl.length; j++) {
      const c = sddl[j]!;
      if (quoted) { if (c === '"') quoted = false; continue; }
      if (c === '"') quoted = true;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) break;
    }
    if (depth !== 0 || j >= sddl.length) return null;
    out.push(sddl.slice(i + 1, j));
    i = j + 1;
  }
  return out;
}

declare const leaseBrand: unique symbol;
/** The proofs `leasePoolAccount` issued and has not seen released: a brand is only compile time, so `healPoolAccount` also asks this. */
const issuedProofs = new WeakSet<object>();
/** Proof that a command holds an account's lease: only `leasePoolAccount` makes one. */
export interface LeaseProof { readonly [leaseBrand]: true; readonly principal: string; heldNow(): boolean }

/** The heal of an account that was refused (or whose last command was cut off), ONLY called by a command that holds the account's
 *  lease. EVIDENCE-GATED: it takes an access list's entry off only when it is looking at it.
 *
 *  What is known about the cause of the launcher's `cwd_unusable` (exit 27, 0x8007010B): a leftover per-account deny was seen
 *  together with the refusal in probes 1 and 4; planting the same deny (`(D;OICI;FILE_ALL;;;SID)` on the cwd and on the MOSS home)
 *  does NOT make the launcher refuse on a runner (run 46458889010: 14 commands, none refused); a refusal was also seen on an account
 *  nobody had journaled (run 46404066558); the older "cwd shut" e2e says a deny on a folder alone does not always stop the logon.
 *  The cause is not established. So:
 *   1. READ and LOG one compact "refusal diagnostic": every explicit entry naming the account on the MOSS home, the cwd, the journaled
 *      paths and their parents (`icacls <path>`, System32 by full path), the reset task's state, the account's generation and last-used
 *      generation, and how long after its lease this ran.
 *   2. ONLY IF an explicit deny for the account is found on a path this may touch, take off exactly those (`icacls <path> /remove:d
 *      *<SID> /L`, argv, never a shell string), and log what went. Startup paths (a pool account's standing denies from setup),
 *      anything outside the MOSS home, the user's home and the temp folder, any path with a link on the way, an unjudgeable spelling,
 *      or a glob character is never touched.
 *   3. Either way `verify` (a no-op launch in the scratch folder) decides: starts, the account is back in the pool; else it is left
 *      out, and the diagnostic says which case it was ("refused with a leftover deny, removed, healed" / "..., not healed" / "refused
 *      with NO leftover deny: cause unknown").
 *
 *  Why no process runs as the account: the lease lock (an OS lock every engine on this pool takes, and a background command keeps for
 *  its whole life) and the launcher's kill-on-close job are the guard. The `tasklist` look is a belt only: a standard user's `tasklist`
 *  prints N/A for another account's processes, so a listing that shows none proves nothing; one that shows a row for the account
 *  refuses. Each path is judged by `spelling.ts` and re-judged right before its own icacls call; a folder swapped for a junction in
 *  that gap is the residual window (icacls `/L` acts on the link itself, not the target: e2e "what the heal rests on"). */
export async function healPoolAccount({ deps, fence }: { deps: WinFencedDeps; fence: Pick<MossFence, "mossHome" | "home" | "temp"> }, lease: LeaseProof, sid: string, journaled: readonly string[], verify: () => Promise<string | null>,
  o: { cause: "refusal" | "journal"; leasedAt: number; cwd: string; /** Every journaled path must have been judged and read: the caller clears the journal on a null answer. */ strict?: boolean; /** Files outside the roots that may also be judged and healed (see `also` below). */ also?: readonly string[] }): Promise<string | null> {
  const principal = lease.principal;
  if (!issuedProofs.has(lease)) return "that is not a lease proof this engine issued";
  if (!lease.heldNow()) return "its lease isn't held";
  if (!/^S-1-5-21-[0-9-]+$/.test(sid)) return "its SID isn't one of a local account";
  const system32 = win32.join(deps.systemRoot, "System32");
  // A row for the account: it is looked at again after a second (a process of the command that just ended can still be going down)
  // before the account is refused and left out of the pool.
  const runningAsIt = async (): Promise<string | null> => {
    const listed = await deps.exec([win32.join(system32, "tasklist.exe"), "/v", "/fo", "csv", "/nh"], { timeoutMs: 60_000 });
    if (listed.code !== 0) return "the running processes couldn't be listed";
    const who = principal.toLowerCase();
    return listed.stdout.split(/\r?\n/).some((line) => { const cols = line.split('","'); const user = (cols[6] ?? "").replace(/"/g, "").toLowerCase(); return user === who || user.endsWith(`\\${who}`); })
      ? "a process still runs as it" : null;
  };
  // The account's last command may be another engine's, its reset only now ending the last process of it: a launch waits for that (bounded,
  // said once) rather than leaving the account out; only an account that still runs a process past the wait is refused.
  let busy = await runningAsIt();
  if (busy === "a process still runs as it") {
    const until = Date.now() + (deps.accountResetWaitMs ?? 30_000);
    console.error(`[win-fence] ${principal} still has a process of an earlier command going down: the launch waits for it (up to ${Math.round((deps.accountResetWaitMs ?? 30_000) / 1000)} s)`);
    do { await Bun.sleep(deps.accountResetPollMs ?? 1_000); busy = await runningAsIt(); } while (busy === "a process still runs as it" && Date.now() < until);
  }
  if (busy !== null) return busy;
  const roots = [fence.mossHome, fence.home, fence.temp];
  // `o.also`: the credential files beside a store the person moved, which this engine denies by name wherever they are (`stampableStoreSecrets`), so a
  // dead engine's stamp on one is judged and taken off like a path in a root: only these exact files, recomputed from the person's environment, never
  // a journal's own word; no link on the way from the drive's root.
  const also = new Set((o.also ?? []).filter((x) => win32.isAbsolute(x)).map((x) => foldedSpelling(x)));
  const allowed = (x: string): boolean => (win32.isAbsolute(x) || x.startsWith("/"))
    && foldedSpelling(x) !== UNJUDGEABLE && !/[*?<>|"]/.test(x) && !startupGuarded(x)
    && ((roots.some((root) => insideFolded(x, root)) && linkFreeUnder(x, roots)) || (also.has(foldedSpelling(x)) && linkFreeUnder(x, [win32.parse(x).root])));
  const targets: string[] = [];
  for (const raw of [fence.mossHome, o.cwd, ...journaled]) {
    if (typeof raw !== "string" || raw === "") continue;
    for (const x of [raw, win32.dirname(raw)]) if (allowed(x) && !targets.includes(x)) targets.push(x);
    if (targets.length >= 200) break;
  }
  // A journaled path that was not looked at (outside the roots, a link on the way, past the 200th target, gone) is not known clean.
  const judged = new Set(targets.map((t) => foldedSpelling(t)));
  // Bounded: past 500 paths each is counted as unjudged without a look (a journal that long is healed at the next lease), so the event loop is never held by thousands of lstats.
  const unjudged = o.strict === true ? journaled.filter((x) => typeof x === "string" && x !== "" && !judged.has(foldedSpelling(x))).slice(0, 5_000).reduce((n, x, i) => n + (i >= 500 || (() => { try { lstatSync(x); return true; } catch { return false; } })() ? 1 : 0), 0) : 0;
  // 1. Read, as SDDL from the OS (locale-proof; icacls prints words a non-English Windows may translate): the account's entries on each
  // target, and among them the explicit (not inherited) DENY ones whose trustee is exactly this SID.
  const found: { path: string; entries: string[]; denies: string[] }[] = [];
  let unread = unjudged;
  for (const x of targets) {
    const sddl = deps.sddlOf?.(x) ?? null;
    if (sddl === null) { unread++; continue; }
    const mine = aceNaming(sddl, sid);
    if (mine === null) { unread++; continue; } // a list that doesn't parse whole is not judged
    if (mine.length > 0) found.push({ path: x, entries: mine.map((a) => a.text).slice(0, 6), denies: mine.filter((a) => a.explicitDeny).map((a) => a.text) });
  }
  const reset = await deps.exec([win32.join(system32, "schtasks.exe"), "/query", "/tn", resetTaskName(deps.ownerSid!), "/fo", "csv", "/v", "/nh"], { timeoutMs: 30_000 });
  const rc = reset.code === 0 ? reset.stdout.trim().split('","').map((c) => c.replace(/"/g, "").slice(0, 40)) : [];
  const files = poolStateFiles(deps.leasesDir, principal);
  const gens = { gen: (deps.readFile(files.gen) ?? "").trim().slice(0, 12), used: (deps.readFile(files.used) ?? "").trim().slice(0, 12) };
  const since = Date.now() - o.leasedAt;
  // 2. Remove ONLY what was found.
  const removed: string[] = [];
  let failed: string | null = null;
  for (const f of found) {
    if (f.denies.length === 0 || failed !== null) continue;
    if (!allowed(f.path)) { f.entries.push("(not touched: the path changed)"); continue; } // judged again, right before its own call
    const done = await deps.exec(healRemoveArgs(deps.systemRoot, f.path, sid), { timeoutMs: 60_000 });
    if (done.code !== 0) failed = `removing its denies from ${f.path} failed (icacls exit ${done.code})`;
    else removed.push(f.path);
  }
  // 3. Verify, and say which case it was.
  const why = failed ?? (o.strict === true && unread > 0 ? `${unread} path(s) could not be read or judged` : await verify());
  const leftover = found.some((f) => f.denies.length > 0);
  const lead = o.cause === "journal" ? "found with" : "refused with";
  const verdict = !leftover ? `${lead} NO leftover deny: cause unknown${unread > 0 ? ` (${unread} paths could not be read)` : ""}${why === null ? "; a launch as it starts" : `; ${why}`}`
    : why === null ? `${lead} a leftover deny, removed, healed` : `${lead} a leftover deny, removed, not healed (${why})`;
  console.error(`[win-fence] refusal diagnostic: ${principal} (${o.cause}): ${verdict}; ${since} ms after its lease; reset task ${reset.code === 0 ? `status ${rc[3] ?? "?"}, last run ${rc[5] ?? "?"}` : `not read (exit ${reset.code})`}; generation ${gens.gen} used ${gens.used}; ${targets.length} paths read; entries ${JSON.stringify(found.map((f) => ({ path: f.path.slice(-80), e: f.entries })).slice(0, 8)).slice(0, 1500)}; removed ${JSON.stringify(removed.slice(0, 8).map((x) => x.slice(-80)))}${removed.length > 8 ? ` +${removed.length - 8}` : ""}`);
  return why;
}

/** Rules 2 and 9: lease a pool member no command holds (its `.lock`, an OS lock the reset takes too) whose profile
 *  the reset remade since its last command (`isFreshGeneration`: its `.gen` isn't its `.used`). The generation is
 *  marked used BEFORE the command runs, so a command that dies half way still leaves its principal for the reset. A
 *  member not remade yet is let go and the reset task asked for; past the wait, the command is refused, never run on
 *  a profile another command wrote. The reset's own work (delete and `CreateProfile`, ~10 s a member) is off every
 *  command's path: the task is started when a command ends. */
export async function leasePoolAccount(deps: WinFencedDeps, leases: LeaseStore, marker: InstallMarker, ownerSid: string): Promise<{ ok: true; principal: string; release: () => void; proof: LeaseProof; usedGen: string; flushMs: number } | { ok: false; reason: string }> {
  // Up to two minutes: when more commands come at once than the pool has principals, the later ones wait for the
  // reset to remake one (~10–30 s each on the runner, one at a time) rather than being refused.
  const deadline = Date.now() + (deps.leaseTimeoutMs ?? 120_000);
  let asked = 0;
  let stale = 0;
  // The pool state's records are read off the event loop (a disk that stalls under load held it over a second).
  const readLater = (p: string): Promise<string | null> => deps.readFileLater !== undefined ? deps.readFileLater(p).catch(() => null) : Promise.resolve(deps.readFile(p));
  for (;;) {
    stale = 0;
    for (const m of marker.members) {
      const files = poolStateFiles(deps.leasesDir, m.principal);
      const guard = leases.tryLockLater ? await leases.tryLockLater(files.lock) : leases.tryLock(files.lock);
      if (guard === null) continue;
      const gen = await readLater(files.gen);
      // The record is written and flushed (off the event loop) while the member's lock is held; the lease is handed out only after the flush is done.
      const flushAt = Date.now();
      let marked = false;
      if (isFreshGeneration(gen, await readLater(files.used))) { try { marked = await deps.writeFile(files.used, gen!.trim(), true); } catch { marked = false; } }
      if (marked) {
        const flushMs = Date.now() - flushAt;
        let released = false;
        const proof = { principal: m.principal, heldNow: () => {
          // The lease is an OS lock: a second attempt on the same file fails while this handle holds it (a standard user's `tasklist`
          // can't stand in for it).
          if (released) return false;
          const other = leases.tryLock(files.lock);
          if (other === null) return true;
          other.release();
          return false;
        } } as unknown as LeaseProof;
        issuedProofs.add(proof);
        return { ok: true, principal: m.principal, release: () => { if (!released) { released = true; issuedProofs.delete(proof); guard.release(); } }, proof, usedGen: gen!.trim(), flushMs };
      }
      stale++;
      guard.release();
    }
    // Points, so a block while a lease waits says the fence was waiting (the reset task, an account), not working.
    if (stale > 0 && Date.now() - asked >= 3_000) {
      asked = Date.now();
      point("win fence: lease: the reset task asked");
      await deps.exec(runResetTaskArgs(ownerSid), { timeoutMs: 30_000 });
      point("win fence: lease: the reset task answered");
    }
    if (Date.now() >= deadline) {
      return { ok: false, reason: stale > 0
        ? "no sandbox account was reset since its last command (the reset task didn't run, or couldn't remake its profile); set Bash up again in MOSS's Settings"
        : `the sandbox pool is busy; each of its ${marker.members.length} accounts runs a command or is being made ready. Try again in a moment` };
    }
    point("win fence: lease: waiting for an account");
    await Bun.sleep(deps.leasePollMs ?? 500);
  }
}
