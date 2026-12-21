// Windows: a sandboxed command must not start a program outside its sandbox through the COM service (DCOM).
//
// The fact (run 46547805279, standard-user job): a pool command's `New-Object -ComObject MMC20.Application` succeeded and
// `ExecuteShellCommand` ran; mmc.exe, a COM LocalServer started by the DCOM launcher, is outside the command's job and outlived the
// stop and the pool's reset. The block here: the machine-wide COM restriction `MachineLaunchRestriction` (who may launch or
// activate a server) gets ONE explicit DENY ace for the sandbox group (every pool account is in it), placed FIRST (COM's check is an ordinary access check: an allow before the deny
// would win). `sandbox setup` (elevated) adds them, `sandbox remove` takes exactly them out, and the engine checks at every start
// (a feature update may reset the local value) that the list carries the deny first, that no policy value overrides them, and
// refuses pool commands otherwise.
//
// NEVER ADD `MachineAccessRestriction` (who may call a server that already runs) BACK. Runner matrix, run 46572988674 (admin job): with
// the launch deny alone, cscript is refused (0x46) and PowerShell gets a catchable 0x80070005 within seconds, no mmc.exe starts, and plain
// PowerShell, jobs, in-process COM and Git Bash all work. With the access deny (alone or with the launch deny) the pool account's PowerShell
// dies on EVERY command (an unhandled COMException, ~45 s, even `Get-ChildItem`), because PowerShell's own plumbing needs that right.

import { win32 } from "node:path";
import { psEncodedArgs } from "./win-sandbox";

/** The group every pool account is a member of (srt-win's own). */
export const DCOM_GROUP = "sandbox-runtime-users";
/** The one list and the rights it denies: launch = EXECUTE | EXECUTE_LOCAL | EXECUTE_REMOTE | ACTIVATE_LOCAL | ACTIVATE_REMOTE (0x1F).
 *  The access list is deliberately absent (see the header). */
export const DCOM_SPECS = [
  { name: "MachineLaunchRestriction", mask: 0x1f },
] as const;
export const DCOM_OLE_KEY = "HKLM\\SOFTWARE\\Microsoft\\Ole";
export const DCOM_POLICY_KEY = "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\DCOM";

/** The file in the pool's state folder (administrators' folder; the owner reads it) that records what setup did. */
export function dcomStatePath(poolDir: string): string { return win32.join(poolDir, "dcom.json"); }

/** What setup records: the group's SID, what each value was before and after, and the activation probe's result. */
export interface DcomState {
  groupSid: string;
  specs: Record<string, { existed: boolean; original: string | null; after: string }>;
  probe: "refused" | "activated" | "not-run";
  at: string;
}

/** An ABSENT `MachineLaunchRestriction` is refused, never filled in. Microsoft documents a default ("By default, administrators may obtain local and
 *  remote launch and activation permissions, and members of the Everyone group may obtain local activation and launch permissions",
 *  https://learn.microsoft.com/en-us/windows/win32/com/machinelaunchrestriction; the rights in
 *  https://learn.microsoft.com/en-us/windows/win32/com/dcom-security-enhancements-in-windows-xp-service-pack-2-and-windows-server-2003-service-pack-1),
 *  but the two pages disagree (the older table adds the Distributed COM Users group with remote rights) and neither says what Windows does with the
 *  value ABSENT; a list written from either could RAISE or LOWER what the machine allows. So setup writes nothing where there is nothing to start from.
 *  MEASURED: a stock Windows 11 client HAS the value (run 46715443224, `windows fence · arm64`: Windows 11 Enterprise client, build 26200.9974, REG_BINARY, 232 bytes,
 *  `O:BAG:BAD:(A;;CCDCLCSWRP;;;BA)(A;;CCDCSW;;;WD)(A;;CCDCLCSWRP;;;S-1-5-32-562)(A;;CCDCLCSWRP;;;LU)(A;;CCDCSW;;;AC)(A;;CCDCSW;;;S-1-15-3-1024-...)`), so this refusal costs only
 *  a machine where someone removed the value. Not a decision to reopen. */
export const DCOM_ABSENT_REFUSAL = "This Windows has no machine launch restriction (the MachineLaunchRestriction value is not set); MOSS won't create one, because it can't know what Windows would have allowed without it.";

/** The elevated edit. `add`: read each value's existing security descriptor, put one DENY first (never rebuild; a value that does not
 *  exist is REFUSED, exit 6, `DCOM_ABSENT_REFUSAL`), write it back, once (a list that already has it is left). Refused (exit 3) when a policy value is in
 *  force, exit 4 for a NULL DACL. `remove`: with the state, a value still exactly as we left it is put back as it was (or deleted if it
 *  did not exist); one that changed since loses only our ACE. Output: one JSON line, `{"ok":true,"state":{...}}` or `{"ok":false,...}`. */
export function dcomEditArgs(mode: "add" | "remove", state: DcomState | null, oleKey = "HKLM:\\SOFTWARE\\Microsoft\\Ole"): readonly string[] {
  // `oleKey` is the registry key the value lives in: always the real one, but for a test that must not touch the machine's value (a copy under another key).
  if (!/^HKLM:\\SOFTWARE\\Microsoft\\[A-Za-z0-9]+$/.test(oleKey)) throw new Error(`not a key this edits: ${oleKey}`);
  const stateB64 = state === null ? "" : Buffer.from(JSON.stringify(state), "utf8").toString("base64");
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$mode = '${mode}'
$stateJson = if ('${stateB64}' -ne '') { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${stateB64}')) | ConvertFrom-Json } else { $null }
$group = try { (Get-LocalGroup -Name '${DCOM_GROUP}' -ErrorAction Stop).SID } catch { $null }  # gone once the last account was removed: nothing of ours is left to take out but the recorded value
$ole = '${oleKey}'
$pol = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\DCOM'
$specs = @(@{ name = 'MachineLaunchRestriction'; mask = 0x1F })
function Get-Val($path, $name) { try { (Get-ItemProperty -LiteralPath $path -Name $name -ErrorAction Stop).$name } catch { $null } }
function Is-Ours($ace, $mask) { $group -ne $null -and $ace -ne $null -and $ace.AceType -eq 'AccessDenied' -and $ace.SecurityIdentifier.Value -eq $group.Value -and (($ace.AccessMask -band $mask) -eq $mask) }
function Fail($code, $text) { Write-Output (@{ ok = $false; reason = $text } | ConvertTo-Json -Compress); exit $code }
if ($mode -eq 'add') {
  if ($null -eq $group) { Fail 5 'the sandbox group does not exist yet' }
  foreach ($s in $specs) { if ($null -ne (Get-Val $pol $s.name)) { Fail 3 ('a group policy value ' + $s.name + ' is in force and overrides the local one; MOSS does not edit a policy value') } }
  $out = @{}
  foreach ($s in $specs) {
    $orig = Get-Val $ole $s.name
    $existed = $null -ne $orig
    if (-not $existed) { Fail 6 '${DCOM_ABSENT_REFUSAL.replace(/'/g, "''")}' }
    $sd = [Security.AccessControl.RawSecurityDescriptor]::new([byte[]]$orig, 0)
    if ($null -eq $sd.DiscretionaryAcl) { Fail 4 ($s.name + ' has a NULL access list') }
    if (Is-Ours $sd.DiscretionaryAcl[0] $s.mask) {
      $prev = if ($stateJson -ne $null) { $stateJson.specs.($s.name) } else { $null }
      $out[$s.name] = if ($prev -ne $null) { $prev } else { @{ existed = $true; original = $null; after = [Convert]::ToBase64String($orig) } }
      continue
    }
    $ace = [Security.AccessControl.CommonAce]::new([Security.AccessControl.AceFlags]::None, [Security.AccessControl.AceQualifier]::AccessDenied, [int]$s.mask, $group, $false, $null)
    $sd.DiscretionaryAcl.InsertAce(0, $ace)
    $bytes = New-Object byte[] $sd.BinaryLength
    $sd.GetBinaryForm($bytes, 0)
    Set-ItemProperty -LiteralPath $ole -Name $s.name -Value $bytes -Type Binary
    $out[$s.name] = @{ existed = $existed; original = $(if ($existed) { [Convert]::ToBase64String($orig) } else { $null }); after = [Convert]::ToBase64String($bytes) }
  }
  Write-Output (@{ ok = $true; state = @{ groupSid = $group.Value; specs = $out; probe = 'not-run'; at = (Get-Date).ToUniversalTime().ToString('o') } } | ConvertTo-Json -Compress -Depth 6)
} else {
  foreach ($s in $specs) {
    $cur = Get-Val $ole $s.name
    if ($null -eq $cur) { continue }
    $prev = if ($stateJson -ne $null) { $stateJson.specs.($s.name) } else { $null }
    if ($prev -ne $null -and [Convert]::ToBase64String($cur) -eq $prev.after) {
      if ($prev.existed -and $prev.original) { Set-ItemProperty -LiteralPath $ole -Name $s.name -Value ([Convert]::FromBase64String($prev.original)) -Type Binary; continue }
      elseif (-not $prev.existed) { Remove-ItemProperty -LiteralPath $ole -Name $s.name; continue }
      # existed with no original recorded (a state written by a setup run again over our own entry): falls through to taking only our entries out
    }
    $sd = [Security.AccessControl.RawSecurityDescriptor]::new([byte[]]$cur, 0)
    if ($null -eq $sd.DiscretionaryAcl) { continue }
    $changed = $false
    for ($i = $sd.DiscretionaryAcl.Count - 1; $i -ge 0; $i--) { if (Is-Ours $sd.DiscretionaryAcl[$i] $s.mask) { $sd.DiscretionaryAcl.RemoveAce($i); $changed = $true } }
    if ($changed) { $bytes = New-Object byte[] $sd.BinaryLength; $sd.GetBinaryForm($bytes, 0); Set-ItemProperty -LiteralPath $ole -Name $s.name -Value $bytes -Type Binary }
  }
  Write-Output (@{ ok = $true } | ConvertTo-Json -Compress)
}
`;
  return psEncodedArgs(script);
}

/** `reg query` of one value (never elevated; both keys are readable by everyone). */
export function dcomQueryArgs(key: string, name: string): readonly string[] {
  return [win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe"), "query", key, "/v", name];
}

/** The value `reg query` printed: its type and data text, or null when there is none. */
export function parseRegValue(out: string, name: string): { type: string; data: string } | null {
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+(REG_[A-Z_]+)\s*(.*)$/.exec(line);
    if (m !== null && m[1]!.toLowerCase() === name.toLowerCase()) return { type: m[2]!, data: m[3]!.trim() };
  }
  return null;
}

/** A REG_BINARY value's bytes from `reg query`'s hex text. */
export function regBinary(v: { type: string; data: string } | null): Uint8Array | null {
  if (v === null || v.type !== "REG_BINARY" || !/^(?:[0-9a-fA-F]{2})*$/.test(v.data)) return null;
  return Uint8Array.from(Buffer.from(v.data, "hex"));
}

/** An ACE of a descriptor's DACL: type (1 = access denied, 0 = access allowed), flags, mask, trustee SID. */
export interface SdAce { type: number; flags: number; mask: number; sid: string }

function sidAt(b: Uint8Array, o: number): { sid: string; len: number } | null {
  if (o + 8 > b.length || b[o] !== 1) return null;
  const n = b[o + 1]!;
  const len = 8 + 4 * n;
  if (o + len > b.length) return null;
  let ia = 0;
  for (let i = 0; i < 6; i++) ia = ia * 256 + b[o + 2 + i]!;
  const subs: number[] = [];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < n; i++) subs.push(dv.getUint32(o + 8 + 4 * i, true));
  return { sid: `S-1-${ia}${subs.map((x) => `-${x}`).join("")}`, len };
}

/** The DACL entries of a self-relative security descriptor, in order; null when it has no DACL (everyone is allowed) or does not parse
 *  whole (never judged). Allow and deny entries are read (a mask and a SID); any other shape is skipped by its size and never matches. */
export function sdDacl(b: Uint8Array): SdAce[] | null {
  if (b.length < 20 || b[0] !== 1) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const control = dv.getUint16(2, true);
  if ((control & 0x8000) === 0 || (control & 0x4) === 0) return null; // not self-relative, or no DACL present
  const off = dv.getUint32(16, true);
  if (off === 0 || off + 8 > b.length) return null;
  const count = dv.getUint16(off + 4, true);
  const out: SdAce[] = [];
  let p = off + 8;
  for (let i = 0; i < count; i++) {
    if (p + 8 > b.length) return null;
    const type = b[p]!;
    const flags = b[p + 1]!;
    const size = dv.getUint16(p + 2, true);
    if (size < 8 || p + size > b.length) return null;
    if (type === 0 || type === 1) {
      const s = sidAt(b, p + 8);
      if (s === null || 8 + s.len > size) return null;
      out.push({ type, flags, mask: dv.getUint32(p + 4, true), sid: s.sid });
    } else out.push({ type, flags, mask: 0, sid: "" }); // another shape (an object or callback ace): skipped by its size, never matched
    p += size;
  }
  return out;
}

/** Whether the list's FIRST entry is an explicit deny of all of `mask` for `groupSid`. */
export function denyFirst(b: Uint8Array | null, groupSid: string, mask: number): boolean {
  const l = b === null ? null : sdDacl(b);
  const a = l?.[0];
  return a !== undefined && a.type === 1 && (a.flags & 0x10) === 0 && a.sid.toUpperCase() === groupSid.toUpperCase() && (a.mask & mask) === mask;
}

/** What the machine reads now: per list, the policy value (SDDL text) if any and the local value's bytes. */
export interface DcomReads {
  policy: (string | null)[]; local: (Uint8Array | null)[];
  /** The sandbox group's SID NOW (looked up once per engine start); the deny must name this one, not only the recorded one. undefined: not looked up (a test). */
  currentGroupSid?: string | null;
}

/** Why the COM block is not in place, or null when it is: a policy value overrides the local one (and is never edited); otherwise both
 *  local lists must carry our deny first. `state` is what setup recorded (null: setup never ran). */
export function dcomProblem(state: DcomState | null, reads: DcomReads): string | null {
  if (state === null) return "the COM block isn't set up; set Bash up again in MOSS's Settings";
  if (state.probe === "activated") return "the COM block did not stop a sandbox account from starting a COM server when setup tried it; set Bash up again in MOSS's Settings";
  // The deny names a group by SID. A group deleted and made again (a repair, a partial remove and setup) has a new SID: an old deny still first in
  // the value would pass the check below while the pool accounts sit in a group it does not name.
  if (reads.currentGroupSid !== undefined && reads.currentGroupSid !== state.groupSid) {
    return reads.currentGroupSid === null
      ? "the sandbox group can't be found; set Bash up again in MOSS's Settings"
      : "the sandbox group was made again since setup (its SID changed), so the COM block no longer names it; set Bash up again in MOSS's Settings";
  }
  for (let i = 0; i < DCOM_SPECS.length; i++) {
    const s = DCOM_SPECS[i]!;
    if (reads.policy[i] !== null && reads.policy[i] !== undefined) return `a group policy value ${s.name} is in force and overrides the block; MOSS does not edit a policy value`;
    if (!denyFirst(reads.local[i] ?? null, state.groupSid, s.mask)) return `${s.name} does not carry the sandbox group's deny any more (a Windows update or a policy may have reset it); set Bash up again in MOSS's Settings`;
  }
  return null;
}

/** Setup's probe: a pool account starts a COM server (`MMC20.Application`); the block makes it refuse. Prints `REFUSED` or `ACTIVATED`. */
/** `allowLoopback`: the pool account's own loopback mode (setup installs a pool account with it; srt-win refuses a launch that names the other one). */
export function dcomProbeArgs(o: { launcher: string; systemRoot: string; user: string; allowLoopback?: boolean }): readonly string[] {
  const ps = win32.join(o.systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return [o.launcher, "exec", "--quiet", "--user", o.user, ...(o.allowLoopback === true ? ["--allow-loopback"] : []), "--", ps, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
    "try { $null = New-Object -ComObject MMC20.Application; 'ACTIVATED' } catch { 'REFUSED ' + $_.Exception.HResult }"];
}

/** The reap: processes of a pool account that outlived a command (a COM server, outside the job) are ended by SYSTEM. */
export function reapTaskName(ownerSid: string): string {
  if (!/^S-1-[0-9-]+$/.test(ownerSid)) throw new Error(`not a SID: ${ownerSid}`);
  return `MOSS Sandbox Reap ${ownerSid}`;
}
/** Register (or replace) the reap task: SYSTEM, ON DEMAND ONLY (no trigger: nothing runs it when MOSS is not running; the engine asks at its start, and setup asks once), one instance at a time and one more queued (a request that arrives while one runs is not lost); the owner alone may start it. */
export function registerReapTaskArgs(o: { exe: string; ownerSid: string }): readonly string[] {
  const name = reapTaskName(o.ownerSid);
  const script = [
    "$ErrorActionPreference='Stop'",
    `$exe='${o.exe.replace(/'/g, "''")}'`,
    `$name='${name}'`,
    "$action = New-ScheduledTaskAction -Execute $exe -Argument 'sandbox reap'",
    "$principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest",
    "$settings = New-ScheduledTaskSettingsSet -MultipleInstances Queue -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries",
    "Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings -Force | Out-Null",
    "$svc = New-Object -ComObject Schedule.Service; $svc.Connect()",
    "$task = $svc.GetFolder('\\').GetTask($name)",
    "$sd = $task.GetSecurityDescriptor(0xF)",
    `if ($sd -notmatch '\\(A;;GRGX;;;${o.ownerSid}\\)') { $task.SetSecurityDescriptor($sd + '(A;;GRGX;;;${o.ownerSid})', 0) }`,
  ].join("; ");
  return psEncodedArgs(script);
}
export function runReapTaskArgs(ownerSid: string): readonly string[] { return ["schtasks", "/run", "/tn", reapTaskName(ownerSid)]; }

/** `sandbox status`'s look at the reap task: `schtasks` itself, not a PowerShell `Get-ScheduledTask`. A cold
 *  PowerShell (the ScheduledTasks module over CIM) takes most of a status child's 30 s on a loaded machine, and its
 *  failure then read as "the reap task is missing" (run 50475905749: every member ready, the COM block whole, and
 *  status not ready because that one lookup failed). `schtasks.exe` answers in well under a second, and its
 *  failures say which failure it was: see `parseReapTaskQuery`. The verbose CSV row's fields are positional
 *  (host, task name, next run, status, logon mode, last run, last result, author, task to run, start in, comment,
 *  scheduled-task state, …), as the reset task's row is read in win-fenced.ts. */
export function reapTaskQueryArgs(ownerSid: string): readonly string[] { return ["schtasks", "/query", "/tn", reapTaskName(ownerSid), "/fo", "csv", "/v", "/nh"]; }

/** What a reap-task lookup answered, told apart: the task is there (and its status word), there but disabled, not
 *  there (`schtasks` says it cannot find it), or the lookup itself failed (an exit, a timeout's 124, output that
 *  does not parse) — `detail` then carries what the lookup said, so status reports the failure instead of calling
 *  the task missing. */
export type ReapTaskLookup = { kind: "present"; status: string } | { kind: "disabled"; status: string } | { kind: "missing" } | { kind: "failed"; detail: string };

function csvRow(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"') { if (line[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") { fields.push(field); field = ""; }
    else field += c;
  }
  fields.push(field);
  return fields;
}

export function parseReapTaskQuery(code: number, out: string): ReapTaskLookup {
  const detail = out.replace(/\s+/g, " ").trim().slice(0, 240);
  if (code !== 0) {
    // schtasks' own words for a task that is not there; anything else (a timeout, the scheduler unreachable, a
    // spawn failure) is the lookup failing, never a missing task.
    if (/cannot find/i.test(out)) return { kind: "missing" };
    return { kind: "failed", detail: detail === "" ? `exit ${code}` : `exit ${code}: ${detail}` };
  }
  const line = out.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('"')) ?? "";
  const fields = line === "" ? [] : csvRow(line);
  const status = (fields[3] ?? "").trim();
  const scheduledState = (fields[11] ?? "").trim();
  if (fields.length < 12 || status === "") return { kind: "failed", detail: detail === "" ? "schtasks answered with no task row" : `schtasks' answer didn't parse: ${detail}` };
  if (/disabled/i.test(status) || /disabled/i.test(scheduledState)) return { kind: "disabled", status };
  return { kind: "present", status };
}
/** The file a reap request writes (its cutoff, epoch milliseconds) before it starts the reap task (the engine's start, setup's first round): only processes created before it are ended. */
export function reapFile(poolDir: string, principal: string): string { return win32.join(poolDir, `${principal}.reap`); }

/** `<principal>.reaped`: the cutoff the reap last confirmed (no process of the account older than it remains). */
export function reapedFile(poolDir: string, principal: string): string { return win32.join(poolDir, `${principal}.reaped`); }

/** What the engine needs of its deps to ask for a reap. */
export interface ReapDeps {
  readonly ownerSid: string | null;
  readonly leasesDir: string;
  exec(argv: readonly string[], o?: { timeoutMs?: number }): Promise<{ code: number }>;
  readFile(path: string): string | null | Promise<string | null>;
  /** Writes the request (the cutoff), without holding the event loop; false when it can't. The request is written WITHOUT a flush (`flush` is false: the reap task reads it right
   *  after it is written; if it is lost in a crash that reap simply isn't confirmed, and the next engine start writes a new request for each account it holds). A synchronous writer is fine too. */
  writeFile(path: string, text: string, flush: boolean): boolean | Promise<boolean>;
}

/** The engine's start: asks the reap task once for every account in `principals` and waits (up to `timeoutMs` in all) for each word. Returns the accounts whose word came
 *  (the reap confirmed no process of the account older than the cutoff remains): the others are not confirmed (the request could not be written, the task failed or did not answer
 *  in time); `onConfirmed` is awaited for each account as its word comes. One `schtasks /run` for all (the task takes every account whose cutoff is newer than its word). Never throws. */
export async function reapAllConfirmed(deps: ReapDeps, principals: readonly string[], timeoutMs = 30_000, onConfirmed?: (principal: string) => Promise<void>): Promise<Set<string>> {
  const confirmed = new Set<string>();
  try {
    if (deps.ownerSid === null || principals.length === 0) return confirmed;
    const cutoff = String(Date.now());
    // Every account's request is written at once (each on the work pool), none holds the event loop, and the task is asked only after all are in.
    const wrote = await Promise.all(principals.map(async (p) => { try { return await deps.writeFile(reapFile(deps.leasesDir, p), cutoff, false); } catch { return false; } }));
    const asked = principals.filter((_, i) => wrote[i] === true);
    if (asked.length === 0) return confirmed;
    const started = await deps.exec(runReapTaskArgs(deps.ownerSid), { timeoutMs: 30_000 });
    if (started.code !== 0) return confirmed;
    for (const until = Date.now() + timeoutMs; Date.now() < until;) {
      for (const p of asked) {
        if (confirmed.has(p) || ((await deps.readFile(reapedFile(deps.leasesDir, p))) ?? "").trim() !== cutoff) continue;
        confirmed.add(p);
        // The caller's next step for that account (its lift) runs as soon as ITS word is in, so it can let go of the account's lock at once.
        if (onConfirmed !== undefined) { try { await onConfirmed(p); } catch { /* the caller's own step is best effort */ } }
      }
      if (confirmed.size === asked.length) break;
      await new Promise<void>((r) => setTimeout(r, 100));
    }
    return confirmed;
  } catch { return confirmed; }
}

/** The awaitable the spawners use between a command's return and the taking-off of its stamps (or an after-walk): asks the SYSTEM reap task
 *  to end every process of `principal` and waits for its word.
 *  CONFIRMED (true): the task wrote this request's cutoff to `<principal>.reaped` after a second look found no process of the account.
 *  NOT CONFIRMED (false), always an answer and never a throw: the owner's SID is unknown; the cutoff can't be written (setup never made the
 *  file); `schtasks /run` fails at once (the task is missing, or disabled: it exits non-zero); or the word does not come within `timeoutMs`
 *  (20 s by default: the task is slow, was disabled in a way that still exits 0, or a process refuses to die). The caller then keeps its stamps. */
export async function reapConfirmed(deps: ReapDeps, principal: string, timeoutMs = 20_000): Promise<boolean> {
  try {
    if (deps.ownerSid === null) return false;
    const cutoff = String(Date.now());
    if (!(await deps.writeFile(reapFile(deps.leasesDir, principal), cutoff, false))) return false;
    const started = await deps.exec(runReapTaskArgs(deps.ownerSid), { timeoutMs: 30_000 });
    if (started.code !== 0) return false;
    const done = reapedFile(deps.leasesDir, principal);
    for (const until = Date.now() + timeoutMs; Date.now() < until;) {
      if (((await deps.readFile(done)) ?? "").trim() === cutoff) return true;
      await new Promise<void>((r) => setTimeout(r, 100));
    }
    return false;
  } catch { return false; }
}

/** What setup does with the COM edit's answer (a child PowerShell that writes HKLM whenever it gets there): it is awaited on every path, and the
 *  moment it has succeeded its state is recorded (`record`), so a setup that stops early leaves nothing of ours in the machine's value without a
 *  record `remove` can use. Returns the raw answer and the parsed edit. */
export async function settleDcomEdit(
  pending: Promise<{ code: number; out: string }>,
  record: (state: DcomState) => Promise<void>,
): Promise<{ added: { code: number; out: string }; edit: { ok: boolean; reason?: string; state?: DcomState } }> {
  const added = await pending;
  let edit: { ok: boolean; reason?: string; state?: DcomState } = { ok: false };
  try { edit = JSON.parse(added.out.trim().split(/\r?\n/).filter((l) => l.startsWith("{")).pop() ?? "{}"); } catch { /* not JSON: refused by the caller */ }
  if (added.code === 0 && edit.ok && edit.state !== undefined) await record(edit.state);
  return { added, edit };
}
