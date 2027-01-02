// The Windows sandbox's end: what its setup made in the system goes when the last of the two apps is removed.
//
// The setup (`sandbox first-run`, win-first-run.ts) needed the person's permission once, and so does this. It mirrors it, in two halves:
//   * `moss-core sandbox uninstall`, run by the last app's uninstaller as the person: nothing set up for them asks nothing; else it lets go of
//     what the launcher keeps for this person (`sandbox forget`) and asks Windows for the ONE prompt;
//   * `moss-core sandbox uninstall --owner <SID> [--log <file>]`, elevated: the person's protected copy is brought up to this engine and runs its
//     `sandbox remove` (accounts, network filters, tasks, the COM block, profiles, records), then the copy itself and the logs go.
//
// Only this person's own setup is touched, by the names and records MOSS made it under, never by a pattern: another Windows user's setup on
// this computer keeps its accounts and what both share. A setup that couldn't be taken away keeps its protected copy: it is what finishes the job
// later, with the same command from the engine's copy in the person's home.
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { posix, win32 } from "node:path";
import { heldWait, renameOverSync } from "../platform/rename-retry";
import { open, readFile, mkdir, unlink } from "node:fs/promises";
import { sddlOf } from "../platform/win-acl";
import { copyIfDifferent, ELEVATION_DECLINED, FIRST_RUN_FILES, OPTIONAL_COPY, SID_SHAPE, type FirstRunPlan } from "./win-first-run";
import { deleteProfileArgs, installMarkerPath, parseInstallMarker, poolStateDir, psEncodedArgs, removeDirArgs, SANDBOX_EXIT, type InstallMarker, type PoolMemberRecord } from "./win-sandbox";

const P = process.platform === "win32" ? win32 : posix;

/** `sandbox uninstall`'s exit codes, which the installers' hook reads: all gone; the sandbox is still set up; only files of it are left; the sandbox is
 *  still set up because its folder of records no longer belongs to the administrators, which the person can put right (`giveBackCommand`). */
export const UNINSTALL_EXIT = { GONE: 0, STAYS: 1, FILES: 5, OWNER: 6 } as const;

/** What gives the folder of records back to the administrators, run as one. `/skipsl`: without it `/r` goes on through a link in the folder and takes what
 *  it leads to as well (measured on Windows Server 2025, run 52620840677: a junction and a symbolic link). */
export const giveBackCommand = (records: string): string => `takeown /a /r /skipsl /f "${records}"`;

/** Where a person's setup lies. */
export interface SandboxPlaces {
  /** The protected copy the sandbox runs from, and the folder every person's lies in. */
  readonly copy: string;
  readonly copies: string;
  /** MOSS's folder of records, with the folders in it that setup makes, the innermost first. */
  readonly records: string;
  readonly folders: readonly string[];
  readonly marker: string;
  readonly pool: string;
  readonly logs: readonly string[];
}
export function sandboxPlaces(programFiles: string, programData: string, ownerSid: string): SandboxPlaces {
  const copies = P.join(programFiles, "MOSS Sandbox");
  const records = P.join(programData, "MOSS Sandbox");
  return {
    copy: P.join(copies, ownerSid), copies, records, folders: [P.join(records, "markers"), P.join(records, "pool")],
    marker: P.join(records, "markers", win32.basename(installMarkerPath(programData, ownerSid))), pool: P.join(records, "pool", win32.basename(poolStateDir(programData, ownerSid))),
    logs: ["reset", "reap"].map((w) => P.join(records, `${w}-${ownerSid}.log`)),
  };
}

/** What is there of this person's setup, as far as the caller may look. */
export const setupThere = (p: SandboxPlaces, exists: (path: string) => boolean = existsSync): string[] => [p.copy, p.marker, p.pool, ...p.logs].filter((f) => exists(f));

/** The first of MOSS's folders of records that is there and isn't owned as setup leaves it (Administrators or SYSTEM: `claimDirArgs`), or undefined. The
 *  uninstall acts only on records MOSS's setup wrote, so this is asked before any of them is read. `unread`: Windows didn't say (setup closes the
 *  folders, so the person may not be told; the elevated half always is). */
export function recordsNotSetups(p: SandboxPlaces, o: { sddl?: (path: string) => string | null; exists?: (path: string) => boolean } = {}): { path: string; why: "another" | "unread" } | undefined {
  for (const path of [p.records, ...p.folders, p.pool]) {
    if (!(o.exists ?? existsSync)(path)) continue;
    const owner = /^O:(.+?)(?=G:|D:|S:|$)/.exec((o.sddl ?? sddlOf)(path) ?? "")?.[1];
    if (owner === undefined) return { path, why: "unread" };
    if (!["BA", "SY", "S-1-5-32-544", "S-1-5-18"].includes(owner)) return { path, why: "another" };
  }
  return undefined;
}

/** Why nothing was removed, for such a folder: it belongs to somebody else since, or Windows didn't say. */
export const notSetupsReason = (f: { path: string; why: "another" | "unread" }): string =>
  f.why === "another" ? `${f.path} doesn't belong to Windows' administrators any more, as MOSS's setup left it, so MOSS doesn't use what is in it`
    : `Windows didn't say whom ${f.path} belongs to, so MOSS doesn't use what is in it; try again in a moment`;

// ------------------------------------------------------------------------------------------------------------------------------------
// The accounts' SIDs, kept until the removal has finished
// ------------------------------------------------------------------------------------------------------------------------------------

/** The install marker's contents while a removal is under way: the marker goes first (from then on no command gets an account), and a removal that stops
 *  part way needs the SIDs of the accounts it took (their profiles, their entries on the Startup folders) and the launcher's list of shut system folders, which
 *  the launcher empties with each account (`shutFoldersArgs`), at its next run. It goes with the pool's folder. */
const removalRecord = (poolDir: string): string => P.join(poolDir, "removing.json");

/** What a removal takes away: the setup, and the accounts of an earlier setup that a removal took without finishing (the sandbox was set up again after
 *  it, and the accounts have new SIDs since). `shut`: the system folders an unfinished removal knew to be shut to the accounts. */
export interface ToRemove { readonly marker: InstallMarker | null; readonly earlier: readonly PoolMemberRecord[]; readonly shut: readonly string[] }

/** The setup to remove: its marker, or what an unfinished removal kept of it. */
export async function markerToRemove(markerFile: string, poolDir: string): Promise<ToRemove> {
  const read = (f: string): Promise<string | null> => readFile(f, "utf8").catch(() => null);
  const marker = parseInstallMarker(await read(markerFile));
  const text = await read(removalRecord(poolDir));
  const kept = parseInstallMarker(text);
  if (kept === null || (marker !== null && marker.ownerSid !== kept.ownerSid)) return { marker, earlier: [], shut: [] };
  const more = JSON.parse(text!) as { earlier?: unknown; shut?: unknown };
  const before = parseInstallMarker(JSON.stringify({ ...kept, members: more.earlier ?? [] }))?.members ?? [];
  const shut = Array.isArray(more.shut) ? more.shut.filter((x): x is string => typeof x === "string") : [];
  if (marker === null) return { marker: kept, earlier: before, shut };
  const now = new Set(marker.members.map((m) => m.principalSid));
  return { marker, shut, earlier: [...before, ...kept.members].filter((m, i, all) => m.principalSid !== null && !now.has(m.principalSid) && all.findIndex((x) => x.principalSid === m.principalSid) === i) };
}
/** The marker taken away, its contents kept for this removal's end: written beside the record an earlier removal left and put in its place whole, so that a
 *  computer that goes off meanwhile has the one or the other. Throws when either can't be done. */
export async function takeMarker(markerFile: string, poolDir: string, { marker, earlier, shut }: ToRemove): Promise<void> {
  if (marker !== null) {
    await mkdir(poolDir, { recursive: true });
    const file = removalRecord(poolDir), fresh = `${file}.new`;
    const h = await open(fresh, "w");
    try { await h.writeFile(JSON.stringify({ ...marker, earlier, shut }), "utf8"); await h.sync(); } finally { await h.close(); }
    renameOverSync(fresh, file);
  }
  await unlink(markerFile).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
}

// ------------------------------------------------------------------------------------------------------------------------------------
// An account's profile
// ------------------------------------------------------------------------------------------------------------------------------------

/** Whether a profile folder, as Windows' own list gives it for the account's SID, is this sandbox account's: named after it (`C:\Users\<account>`, or
 *  `<account>.<computer>` and the like where that name was taken). */
export function isAccountsProfile(root: string, principal: string): boolean {
  const leaf = win32.basename(root).toLowerCase(), name = principal.toLowerCase();
  return /^moss-sb-[0-9a-f]{6}-(?:[1-9][0-9]?|e)$/.test(name) && (leaf === name || leaf.startsWith(`${name}.`));
}

/** A sandbox account's profile deleted as Windows deletes one, else by hand; any other profile is `kept`. `root`: its folder by Windows' list, null when the
 *  list names none; then only an account Windows itself named in this run (`live`) has its entry taken away. */
export async function removeAccountProfile(o: { principal: string; sid: string; root: string | null; live: boolean; run(argv: readonly string[]): Promise<{ code: number }> }): Promise<"deleted" | "by hand" | "kept"> {
  if (o.root === null ? !o.live : !isAccountsProfile(o.root, o.principal)) return "kept";
  if ((await o.run(deleteProfileArgs(o.sid))).code === 0) return "deleted";
  await o.run(["reg", "unload", `HKU\\${o.sid}`]);
  await o.run(["reg", "delete", `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\${o.sid}`, "/f"]);
  if (o.root !== null) await o.run(removeDirArgs(o.root));
  return "by hand";
}

/** The other people of this computer with a setup of their own, by its record (`markers\<SID>.json`). */
export function otherOwners(markers: readonly string[], ownerSid: string): string[] {
  return markers.map((f) => /^(S-1-[0-9-]+)\.json$/i.exec(f)?.[1]).filter((s): s is string => s !== undefined && s.toUpperCase() !== ownerSid.toUpperCase());
}

// ------------------------------------------------------------------------------------------------------------------------------------
// What the launcher keeps under names that aren't MOSS's (another program may use the same launcher)
// ------------------------------------------------------------------------------------------------------------------------------------

/** The launcher's key in the machine's registry, and its folder in ProgramData. */
export const LAUNCHER_KEY = "HKLM\\SOFTWARE\\sandbox-runtime";
export const launcherFolder = (programData: string): string => P.join(programData, "sandbox-runtime");

/** And its notes in a person's own app data: which folders it gave an entry on, for whom. */
export const launcherStore = (profile: string): string => P.join(profile, "AppData", "Local", "sandbox-runtime");

/** What of these wasn't there before MOSS's first setup on this computer (`stores`: the people whose notes weren't): only that is MOSS's to take
 *  away. Beside the markers, where only administrators write; a setup from before this record says nothing, and all of it then stays. */
export interface LauncherRecord { readonly key: boolean; readonly folder: boolean; readonly stores: readonly string[] }
export const launcherRecordPath = (programData: string): string => P.join(programData, "MOSS Sandbox", "launcher.json");
export function parseLauncherRecord(text: string | null): LauncherRecord {
  try {
    const o = JSON.parse(text ?? "") as { key?: unknown; folder?: unknown; stores?: unknown };
    return { key: o.key === true, folder: o.folder === true, stores: Array.isArray(o.stores) ? o.stores.filter((x): x is string => typeof x === "string") : [] };
  } catch { return { key: false, folder: false, stores: [] }; }
}

/** The system folders the launcher keeps shut to its accounts (its own list). Its uninstall takes ONE account's entries off them and then empties
 *  the list, so it is given back for the next account of the pool. */
export const SHUT_FOLDERS_VALUE = "AmbientDenies";
export const shutFoldersQuery: readonly string[] = ["reg", "query", LAUNCHER_KEY, "/v", SHUT_FOLDERS_VALUE];
/** `reg query`'s line of a list value: its entries are separated by a written `\0`. */
export function parseShutFolders(out: string): string[] {
  const m = new RegExp(`^\\s*${SHUT_FOLDERS_VALUE}\\s+REG_MULTI_SZ\\s+(.*?)\\s*$`, "im").exec(out);
  return m === null ? [] : m[1]!.split("\\0").filter((x) => x !== "");
}
/** Whether the list is given back once the accounts' loop has ended: when it stopped part way (the accounts that are left still have their entries, and the
 *  next run takes them off by this list), and while another person's accounts are shut out of the same folders. */
export const shutFoldersNeeded = (o: { shut: readonly string[]; stopped: boolean; others: number }): boolean => o.shut.length > 0 && (o.stopped || o.others > 0);
export const shutFoldersArgs = (folders: readonly string[]): readonly string[] => ["reg", "add", LAUNCHER_KEY, "/v", SHUT_FOLDERS_VALUE, "/t", "REG_MULTI_SZ", "/d", folders.join("\\0"), "/f"];

/** The key deleted when nothing is kept in it any more: no value but an empty list, no key but the launcher's own three, empty. Exit 0 gone, 5 in use. */
export function launcherKeyRemoveArgs(): readonly string[] {
  return psEncodedArgs([
    "$ErrorActionPreference='Stop'",
    `$k='Registry::${LAUNCHER_KEY.replace("HKLM", "HKEY_LOCAL_MACHINE")}'`,
    "if (-not (Test-Path -LiteralPath $k)) { exit 0 }",
    "$root = Get-Item -LiteralPath $k",
    `foreach ($n in $root.GetValueNames()) { if (@('${SHUT_FOLDERS_VALUE}','LoopbackModes') -notcontains $n -or @($root.GetValue($n) | Where-Object { $_ }).Count -gt 0) { Write-Output ('in use: ' + $n); exit 5 } }`,
    "foreach ($s in Get-ChildItem -LiteralPath $k) { if (@('Cred','Ca','Users') -notcontains $s.PSChildName -or $s.ValueCount -gt 0 -or $s.SubKeyCount -gt 0) { Write-Output ('in use: ' + $s.PSChildName); exit 5 } }",
    "Remove-Item -LiteralPath $k -Recurse -Force",
    "exit 0",
  ].join("; "));
}

/** Folders removed only while they are empty, in this order; those that are still there and why. */
export function removeEmptyFolders(folders: readonly string[]): string[] {
  const left: string[] = [];
  for (const f of folders) {
    try { rmdirSync(f); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") left.push(f); }
  }
  return left;
}

/** Whether what a note names is gone (the launcher can't clear such a note itself). Anything it can't tell counts as there. */
function noteIsStale(path: unknown): boolean {
  if (typeof path !== "string" || path === "") return false;
  try { lstatSync(path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "")); return false; } catch (e) { return ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? ""); }
}

/** A person's notes of the launcher deleted when they hold nothing any more: every table empty, but for notes on a file or folder that is gone. Answers why
 *  not, or undefined when they are gone. */
export async function removeLauncherStore(folder: string): Promise<string | undefined> {
  const file = P.join(folder, "state.db");
  try {
    if (existsSync(file)) {
      const { Database } = await import("bun:sqlite");
      const db = new Database(file, { readwrite: true, create: false });
      try {
        for (const { name } of db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
          const rows = db.query(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all() as { canonical_path?: unknown }[];
          if (rows.some((r) => !noteIsStale(r.canonical_path))) return `something is noted in it (${name})`;
        }
      } finally { db.close(true); }
    }
    const held = heldWait();
    for (const f of ["state.db", "state.db-wal", "state.db-shm", ".acl-init.lock"]) held(P.join(folder, f), () => rmSync(P.join(folder, f), { force: true }));
  } catch (e) { return (e as Error).message; }
  return removeEmptyFolders([folder]).length > 0 ? "there are other files in it" : undefined;
}

/** The denies setup gave these accounts, off these folders' own lists, the accounts gone or not (icacls doesn't find one that is gone). Any other entry
 *  stays, and a list without one isn't written. Exit 0 when none is left. */
export function removeEntriesArgs(folders: readonly string[], sids: readonly string[]): readonly string[] {
  for (const s of sids) if (!SID_SHAPE.test(s)) throw new Error(`not a SID: ${s}`);
  const list = (xs: readonly string[]): string => `@(${xs.map((x) => `'${x.replaceAll("'", "''")}'`).join(",")})`;
  return psEncodedArgs([
    "$ErrorActionPreference='Stop'; $bad = 0",
    `foreach ($p in ${list(folders)}) { if (-not (Test-Path -LiteralPath $p)) { continue }`,
    "try { $d = [IO.DirectoryInfo]::new($p); $a = $d.GetAccessControl('Access')",
    `$r = @($a.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) | Where-Object { $_.AccessControlType -eq 'Deny' -and ${list(sids)} -contains $_.IdentityReference.Value })`,
    "if ($r.Count -gt 0) { foreach ($x in $r) { $a.RemoveAccessRuleSpecific($x) }; $d.SetAccessControl($a) } } catch { Write-Output ($p + ': ' + $_.Exception.Message); $bad = 1 } }",
    "exit $bad",
  ].join("; "));
}

// ------------------------------------------------------------------------------------------------------------------------------------
// The person's half: `moss-core sandbox uninstall`
// ------------------------------------------------------------------------------------------------------------------------------------

export interface PersonUninstallDeps {
  readonly ownerSid: string | null;
  readonly programFiles: string;
  readonly programData: string;
  readonly execPath: string;
  readonly logFile?: string;
  /** The engine that finishes it later, once the apps are gone: the copy in the person's home, which stays with their data (else the protected copy). */
  readonly finishWith: string;
  exists(path: string): boolean;
  /** A folder's owner and access list (`sddlOf`), null when the person may not be told. */
  sddl?(path: string): string | null;
  /** `sandbox forget`: the launcher's grants for this person. */
  forget(): Promise<number>;
  startElevated(plan: FirstRunPlan): Promise<number>;
  /** What the elevated half wrote to `logFile`. */
  readLog?(): string;
  say(line: string): void;
}

export async function uninstallSandbox(d: PersonUninstallDeps): Promise<number> {
  if (d.ownerSid === null) { d.say("sandbox uninstall: Windows didn't say who you are; nothing was changed"); return UNINSTALL_EXIT.STAYS; }
  const places = sandboxPlaces(d.programFiles, d.programData, d.ownerSid);
  // The protected copy lies where only administrators write; records alone count when setup wrote them.
  const foreign = !d.exists(places.copy) && recordsNotSetups(places, { exists: d.exists, ...(d.sddl !== undefined ? { sddl: d.sddl } : {}) })?.why === "another";
  if (foreign || setupThere(places, d.exists).length === 0) { d.say("sandbox uninstall: no sandbox is set up for you here"); return UNINSTALL_EXIT.GONE; }
  // As the person and before the accounts go: an administrator who answers the prompt for them would let go of their own alone.
  if (await d.forget() !== 0) d.say("sandbox uninstall: some of the folders bots' commands used may keep an entry of an account that is gone");
  const code = await d.startElevated({ file: d.execPath, args: ["sandbox", "uninstall", "--owner", d.ownerSid, ...(d.logFile !== undefined ? ["--log", d.logFile] : [])] });
  for (const line of (d.readLog?.() ?? "").split(/\r?\n/)) if (line !== "") d.say(line);
  // The elevated half has said it, whatever it was.
  if (code === UNINSTALL_EXIT.GONE || code === UNINSTALL_EXIT.FILES) return code;
  if (code === UNINSTALL_EXIT.OWNER) { d.say(`sandbox uninstall: if you changed the owner yourself, enter this in a terminal opened as administrator: ${giveBackCommand(places.records)}. Then remove the sandbox: "${d.finishWith}" sandbox uninstall`); return code; }
  d.say(`sandbox uninstall: ${code === ELEVATION_DECLINED ? "Windows' question was answered No" : `it didn't finish (exit ${code})`}. Still there: the accounts whose names begin with moss-sb-, the tasks MOSS Sandbox Reset and MOSS Sandbox Reap, ${places.copy} and ${places.records}. To remove them: "${d.finishWith}" sandbox uninstall`);
  return UNINSTALL_EXIT.STAYS;
}

// ------------------------------------------------------------------------------------------------------------------------------------
// The elevated half: `moss-core sandbox uninstall --owner <SID>`
// ------------------------------------------------------------------------------------------------------------------------------------

export interface ElevatedUninstallDeps {
  elevated(): Promise<boolean>;
  readonly selfPath: string;
  readonly programFiles: string;
  readonly programData: string;
  /** A launcher file's problem against the pin. */
  problemOf(path: string): string | null;
  /** A folder's owner and access list (`sddlOf`). */
  sddl?(path: string): string | null;
  /** Runs the copy's `sandbox remove`, answering its exit code; its output goes to `say`. */
  runRemove(copyEngine: string, say: (line: string) => void): Promise<number>;
  say(line: string): void;
}

export async function runSandboxUninstall(args: readonly string[], d: ElevatedUninstallDeps): Promise<number> {
  const valueOf = (flag: string): string | undefined => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const logFile = valueOf("--log");
  const say = (line: string): void => {
    d.say(line);
    if (logFile !== undefined) { try { appendFileSync(logFile, `${line}\n`); } catch { /* the log is a courtesy */ } }
  };
  const owner = valueOf("--owner");
  if (owner === undefined || !SID_SHAPE.test(owner)) { say("sandbox uninstall: --owner <the person's SID> is needed"); return UNINSTALL_EXIT.STAYS; }
  if (!(await d.elevated())) { say("sandbox uninstall needs elevation"); return SANDBOX_EXIT.NOT_ELEVATED; }
  const p = sandboxPlaces(d.programFiles, d.programData, owner);
  const foreign = recordsNotSetups(p, d.sddl !== undefined ? { sddl: d.sddl } : {});
  if (foreign !== undefined) {
    if (foreign.why === "unread") { say(`sandbox uninstall: nothing was removed: ${notSetupsReason(foreign)}`); return UNINSTALL_EXIT.STAYS; }
    if (!existsSync(p.copy)) { say(`sandbox uninstall: no sandbox is set up for this person here; ${foreign.path} doesn't belong to Windows' administrators, so it isn't MOSS's and stays`); return UNINSTALL_EXIT.GONE; }
    say(`sandbox uninstall: nothing was removed: ${notSetupsReason(foreign)}`);
    return UNINSTALL_EXIT.OWNER;
  }
  if (setupThere(p).length === 0) { say("sandbox uninstall: no sandbox is set up for this person here"); return UNINSTALL_EXIT.GONE; }
  const engine = P.join(p.copy, "moss-core.exe");
  const from = P.dirname(d.selfPath);
  const held = heldWait();
  // An update that changes nothing the sandbox must match leaves an older engine in the protected copy: this one's own `remove` is run, as
  // setup runs its own `setup`. Without a launcher of its own beside it, the copy goes on as it is.
  if (P.normalize(from).toLowerCase() !== P.normalize(p.copy).toLowerCase() && d.problemOf(P.join(from, "srt-win.exe")) === null) {
    try {
      mkdirSync(p.copy, { recursive: true });
      for (const f of FIRST_RUN_FILES) copyIfDifferent(f === "moss-core.exe" ? d.selfPath : P.join(from, f), P.join(p.copy, f), held);
    } catch (e) { say(`sandbox uninstall: the protected copy couldn't be brought up to date (${(e as Error).message}); it goes on as it is`); }
  }
  if (!existsSync(engine)) { say(`sandbox uninstall: ${engine} is missing, and it is what takes the sandbox away`); return UNINSTALL_EXIT.STAYS; }
  const code = await d.runRemove(engine, say);
  if (code !== 0) { say(`sandbox uninstall: remove exited ${code}`); return UNINSTALL_EXIT.STAYS; }
  // The copy's own files by their names (and what a replaced one left beside it), then each folder that is empty.
  const ours = (f: string): boolean => FIRST_RUN_FILES.some((n) => f === n || f === `${n}.new` || f === `${n}.old`) || OPTIONAL_COPY.test(f);
  let names: string[] = [];
  try { names = readdirSync(p.copy); } catch { /* gone */ }
  for (const f of [...names.filter(ours).map((n) => P.join(p.copy, n)), ...p.logs]) {
    try { held(f, () => rmSync(f, { force: true })); } catch (e) { say(`sandbox uninstall: ${f} couldn't be deleted (${(e as Error).message})`); }
  }
  removeEmptyFolders([p.copy, p.copies, ...p.folders, p.records]);
  const left = setupThere(p);
  if (left.length === 0) { say("sandbox uninstall: done: nothing MOSS set up in Windows for its sandbox is left"); return UNINSTALL_EXIT.GONE; }
  say(`sandbox uninstall: the sandbox is gone, and these are left; you can delete them: ${left.join(", ")}`);
  return UNINSTALL_EXIT.FILES;
}
