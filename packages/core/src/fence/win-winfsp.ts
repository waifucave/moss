// Windows: WinFsp (the file system the cross-computer mount uses on Windows) and MOSS's sandbox accounts.
//
// A sandbox account must never be able to make a WinFsp volume, load WinFsp's driver, or have WinFsp's launcher start a
// file system for it as another account: a bot's volumes are only ever the ones the person's own helper serves.
//
// SETUP (elevated) writes two things, recording first what was there, and REMOVE puts back exactly that:
//   1. WinFsp's DEVICE CLASS: the `Security` value in the `Properties` key of the class WinFsp makes its two control
//      devices with (`FspFsctlDeviceClassGuid`, inc/winfsp/fsctl.h). Windows gives a device of the class that descriptor
//      when the driver makes it, so every load (by anyone, at any time, a boot included) brings the devices up with a
//      deny for the sandbox group first; WinFsp's own descriptor follows it unchanged. Windows makes the key at the
//      driver's first load and lets only SYSTEM write it, so the edit runs as SYSTEM, from a scheduled task whose script
//      is in the pool's state folder (only SYSTEM and administrators write there). Only WinFsp's own value, or none, is
//      ever changed: any other value (another product's, an administrator's) is left exactly as it is.
//   2. The DRIVER'S SERVICE (`WinFsp`, `WinFsp+<install stamp>`): a deny of every right for the sandbox group, first.
// Both name only the sandbox group; the person and every other WinFsp product work as before.
//
// THE REPAIR: setup also registers a standing task (SYSTEM; its script and the record in the pool's state folder; the
// person may start it, the sandbox group may not touch it) that does one thing: put MOSS's two denies back as setup
// would (a WinFsp update or reinstall can lose them; a foreign value is still left alone). Remove deletes it first.
//
// THE CHECK is EFFECTIVE (`--check-devices` in the helper, run as the person): whether a sandbox account's token is
// granted any right on WinFsp's loaded control devices, may start or change its driver's service, or may have its
// launcher start a file system that runs as anyone but its caller; not whose value is set. When it fails the engine
// starts the repair once, waits a bounded time, and checks again; still failing, the fence refuses every sandboxed
// command on that computer, with the cause and the fix. WinFsp is present when a WinFsp driver service is registered
// (where Windows keeps every service, not WinFsp's install folder or install record, which a product bundling WinFsp
// may not write); absent, nothing is refused. A separate line says whether live folders can work.
//
// The class value is written at setup whether WinFsp is installed or not: a WinFsp installed later then makes its
// devices with the deny from their first moment.
//
// Nothing here is switched on yet (`WINFSP_BLOCK`). Runner rows: native/mount/ci/windows/doors.ts (lane WM).

import { existsSync } from "node:fs";
import { dirname, win32 } from "node:path";
import { installMarkerPath, parseInstallMarker, poolStateDir, psEncodedArgs } from "./win-sandbox";
import { sidOfAccountName } from "../platform/win-acl";

/** Off until the Windows mount is wired: setup, remove and the fence's gate don't run the block while it is false. */
export const WINFSP_BLOCK = false;

export const WINFSP_CLASS_GUID = "{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}";
export const WINFSP_CLASS_PROPERTIES = `SYSTEM\\CurrentControlSet\\Control\\Class\\${WINFSP_CLASS_GUID}\\Properties`;
/** WinFsp's own device descriptor (FSP_FSCTL_DEVICE_SDDL), as Windows keeps it in the class's Properties key. */
export const WINFSP_DEFAULT_DACL = "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;WD)";
/** The rights the service deny takes (every right a service has). */
export const WINFSP_SERVICE_DENY = "CCDCLCSWRPWPDTLOCRSDRCWDWO";
/** srt-win's group: every pool account is in it. */
export const WINFSP_SANDBOX_GROUP = "sandbox-runtime-users";
/** WinFsp's class key (the parent of `WINFSP_CLASS_PROPERTIES`). */
export const WINFSP_CLASS_KEY = `SYSTEM\\CurrentControlSet\\Control\\Class\\${WINFSP_CLASS_GUID}`;

const SID_RE = /^S-1-[0-9]+(?:-[0-9]+)+$/;

/** What setup recorded (`winfsp.json` in the pool's state folder; the owner may read it). */
export interface WinfspState {
  nonce?: string;
  done: boolean;
  /** "pending": the record was saved and the changes not finished (a setup cut off); "stamped": both in place; "foreign": the class value is someone else's (nothing changed); "unrecorded": ours is there
   *  with no record of what was before (nothing changed); "unreadable": the value couldn't be read (nothing changed). */
  outcome: "pending" | "stamped" | "foreign" | "unrecorded" | "unreadable" | "failed";
  reason?: string;
  /** Setup found MOSS's own deny on the class with no usable record, took it out, and found exactly WinFsp's own value left: that is what `class.previous` holds. */
  adopted?: boolean;
  groupSid: string;
  services: { name: string; previous: string; after: string }[];
  class: { keyExisted: boolean; classKeyExisted?: boolean; previous: string | null; after: string | null };
  devices?: string[];
  at: string;
}

/** What remove reports (`winfsp-remove.json`). */
export interface WinfspRemoved {
  nonce?: string;
  done: boolean;
  ok: boolean;
  services: { name: string; result: "restored" | "deny-taken-out" | "left (changed since setup)" | "gone" }[];
  class: { result: "restored" | "deleted" | "already as before" | "left (changed since setup)" | "none recorded"; backByteForByte: boolean; keyDeleted: boolean };
  reason?: string;
}

export function winfspStatePath(poolDir: string): string { return win32.join(poolDir, "winfsp.json"); }
export function winfspRemovedPath(poolDir: string): string { return win32.join(poolDir, "winfsp-remove.json"); }
/** Where the script says why it failed when it failed before it had saved a record of its own (a record already there is left as it was). */
export function winfspFailedPath(poolDir: string): string { return win32.join(poolDir, "winfsp-failed.json"); }
export function winfspScriptPath(poolDir: string): string { return win32.join(poolDir, "winfsp-edit.ps1"); }
export function winfspRepairScriptPath(poolDir: string): string { return win32.join(poolDir, "winfsp-repair.ps1"); }
export function winfspRepairStatusPath(poolDir: string): string { return win32.join(poolDir, "winfsp-repair.json"); }
export function winfspTaskName(ownerSid: string): string {
  if (!SID_RE.test(ownerSid)) throw new Error(`not a SID: ${ownerSid}`);
  return `MOSS WinFsp Block ${ownerSid}`;
}
export function winfspRepairTaskName(ownerSid: string): string {
  if (!SID_RE.test(ownerSid)) throw new Error(`not a SID: ${ownerSid}`);
  return `MOSS WinFsp Repair ${ownerSid}`;
}

const q = (s: string): string => s.replace(/'/g, "''");

/** The SYSTEM script. `add` (setup): records what is there BEFORE any change, then stamps; `repair` (the standing task):
 *  the same from the record, doing nothing without a record of a stamp (or of a setup cut off after its record, whose deny
 *  is on the class), and changing nothing (only its status) when it finds a foreign value; `remove`: puts back what was
 *  recorded, from a setup cut off after its record as from a finished one. Every value is compared and restored as bytes. The record
 *  and its group are read when it runs (`groupSid` null: the sandbox group's SID is looked up then).
 *
 *  A script that fails anywhere says so: once its own record is saved, the failure goes into that record (`done`, outcome
 *  `failed`, a plain `reason`, its nonce); before that nothing has been changed, a record already there is left as it was,
 *  and the failure goes in `winfsp-failed.json` (remove: in its own result file). When setup finds MOSS's deny on the class
 *  with no usable record, it takes that deny out of the value: exactly WinFsp's own descriptor left (its owner and group SYSTEM
 *  or none, its three entries, nothing else) is adopted as what was there before; anything else stays refused. */
export function winfspEditScript(o: { mode: "add" | "remove" | "repair"; groupSid: string | null; ownerSid: string; dir: string; nonce: string | null }): string {
  if (o.groupSid !== null && !SID_RE.test(o.groupSid)) throw new Error(`not a SID: ${o.groupSid}`);
  if (!SID_RE.test(o.ownerSid)) throw new Error(`not a SID: ${o.ownerSid}`);
  if (o.nonce !== null && !/^[0-9a-f]{16,64}$/.test(o.nonce)) throw new Error("the nonce is hex");
  return String.raw`
$ErrorActionPreference = 'Stop'
$mode = '${o.mode}'; $owner = '${o.ownerSid}'; $dir = '${q(o.dir)}'; $nonce = '${o.nonce ?? ""}'
$recordPath = Join-Path $dir 'winfsp.json'
$removedPath = Join-Path $dir 'winfsp-remove.json'
$statusPath = Join-Path $dir 'winfsp-repair.json'
$failedPath = Join-Path $dir 'winfsp-failed.json'
$recSaved = $false; $recFinal = $false; $res = $null
try {
$group = '${o.groupSid ?? ""}'
if ($group -eq '') { $group = try { (Get-LocalGroup -Name '${WINFSP_SANDBOX_GROUP}' -ErrorAction Stop).SID.Value } catch { '' } }
$prior = $null
if (Test-Path -LiteralPath $recordPath) { try { $prior = (Get-Content -Raw -LiteralPath $recordPath).TrimStart([char]0xFEFF) | ConvertFrom-Json } catch { $prior = $null } }
$keyPath = '${WINFSP_CLASS_PROPERTIES}'
$classKeyPath = '${WINFSP_CLASS_KEY}'
$default = '${WINFSP_DEFAULT_DACL}'
$svcDeny = '${WINFSP_SERVICE_DENY}'
# MOSS reads the record every 200 ms while it waits for it, and a save that meets such a read is refused ("used by another process"): tried again, 5 s at most.
function Put([string]$path, [string]$text) {
  for ($try = 1; ; $try++) {
    try { $text | Set-Content -LiteralPath $path -Encoding UTF8; return }
    catch { if ($try -ge 25 -or $_.Exception -isnot [IO.IOException]) { throw }; Start-Sleep -Milliseconds 200 }
  }
}
function Save([string]$path, $o) { if ($nonce -ne '') { $o.nonce = $nonce }; Put $path ($o | ConvertTo-Json -Compress -Depth 6); $null = & "$env:SystemRoot\System32\icacls.exe" $path /grant ('*' + $owner + ':R') }
function Status($o) { $o.at = (Get-Date).ToUniversalTime().ToString('o'); Save $statusPath $o }
function B64($b) { if ($null -eq $b) { $null } else { [Convert]::ToBase64String([byte[]]$b) } }
function Dacl([byte[]]$b) { ([Security.AccessControl.RawSecurityDescriptor]::new($b, 0)).GetSddlForm('Access') }
function Full([byte[]]$b) { ([Security.AccessControl.RawSecurityDescriptor]::new($b, 0)).GetSddlForm('All') }
function Bytes([string]$sddl) { $sd = [Security.AccessControl.RawSecurityDescriptor]::new($sddl); $b = New-Object byte[] $sd.BinaryLength; $sd.GetBinaryForm($b, 0); $b }
# The groups whose deny counts as ours: the sandbox group now, and the one recorded (a group made again has a new SID).
$known = @($group); if ($prior -and $prior.groupSid -and $prior.groupSid -ne $group) { $known += $prior.groupSid }
function ClassRead {
  $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($keyPath, $false)
  if ($null -eq $k) { return @{ key = $false; value = $null } }
  try { $v = $k.GetValue('Security', $null) } finally { $k.Close() }
  if ($null -ne $v -and -not ($v -is [byte[]])) { throw 'the class value is not binary' }
  return @{ key = $true; value = $v }
}
function ClassKind($v) {
  if ($null -eq $v) { return 'absent' }
  $d = Dacl $v
  if ($d -eq $default) { return 'winfsp' }
  foreach ($g in $known) { if ($d -eq ('D:P(D;;FA;;;' + $g + ')' + $default.Substring(3))) { return "ours:$g" } }
  return 'other'
}
function Services { @(Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Services' | Where-Object { $_.PSChildName -match '^WinFsp(\+.+)?$' -and (Get-ItemProperty -LiteralPath $_.PSPath -Name Type -ErrorAction SilentlyContinue).Type -eq 2 } | ForEach-Object { $_.PSChildName }) }
function SdShow([string]$n) { $t = (& "$env:SystemRoot\System32\sc.exe" sdshow $n | Out-String).Trim(); if ($LASTEXITCODE -ne 0) { throw "sc sdshow $n (exit $LASTEXITCODE)" }; $t }
function SdSet([string]$n, [string]$t) { $null = & "$env:SystemRoot\System32\sc.exe" sdset $n $t; if ($LASTEXITCODE -ne 0) { throw "sc sdset $n (exit $LASTEXITCODE)" } }
function OurAce([string]$g) { '(D;;' + $svcDeny + ';;;' + $g + ')' }
function Strip([string]$t) { foreach ($g in $known) { $t = [regex]::Replace($t, '(?<=D:[A-Z]*)' + [regex]::Escape((OurAce $g)), '') }; $t }
function WithDeny([string]$t) { $i = $t.IndexOf('D:'); if ($i -lt 0) { throw 'no DACL in the service descriptor' }; $j = $i + 2; while ($j -lt $t.Length -and [char]::IsUpper($t[$j])) { $j++ }; $t.Substring(0, $j) + (OurAce $group) + $t.Substring($j) }
# The control devices loaded now were made before the class value was right: the deny put first in each.
function StampDevices {
  Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Security.AccessControl; using System.Security.Principal;
public static class MossWinFspDevices {
  [StructLayout(LayoutKind.Sequential)] struct US { public ushort Length; public ushort Max; public IntPtr Buffer; }
  [StructLayout(LayoutKind.Sequential)] struct OA { public int Length; public IntPtr Root; public IntPtr Name; public uint Attributes; public IntPtr Sd; public IntPtr Qos; }
  [StructLayout(LayoutKind.Sequential)] struct IOSB { public IntPtr Status; public IntPtr Info; }
  [DllImport("ntdll.dll")] static extern int NtOpenFile(out IntPtr h, uint access, ref OA oa, out IOSB io, uint share, uint options);
  [DllImport("ntdll.dll")] static extern int NtClose(IntPtr h);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetKernelObjectSecurity(IntPtr h, uint info, byte[] sd, uint len, out uint need);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetKernelObjectSecurity(IntPtr h, uint info, byte[] sd);
  public static string Stamp(string device, string group) {
    IntPtr buf = Marshal.StringToHGlobalUni(device);
    US us = new US(); us.Length = (ushort)(device.Length * 2); us.Max = us.Length; us.Buffer = buf;
    IntPtr pus = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(US)));
    try {
      Marshal.StructureToPtr(us, pus, false);
      OA oa = new OA(); oa.Length = Marshal.SizeOf(typeof(OA)); oa.Name = pus; oa.Attributes = 0x40;
      IntPtr h; IOSB io;
      int st = NtOpenFile(out h, 0x60000, ref oa, out io, 3, 0);
      if (st == unchecked((int)0xC0000034) || st == unchecked((int)0xC000003A)) return "not loaded";
      if (st < 0) return "not open 0x" + st.ToString("x8");
      try {
        uint need; GetKernelObjectSecurity(h, 4, new byte[0], 0, out need);
        byte[] b = new byte[need]; if (!GetKernelObjectSecurity(h, 4, b, need, out need)) return "unreadable";
        RawSecurityDescriptor sd = new RawSecurityDescriptor(b, 0);
        SecurityIdentifier sid = new SecurityIdentifier(group);
        RawAcl acl = sd.DiscretionaryAcl;
        if (acl.Count > 0) { CommonAce a = acl[0] as CommonAce; if (a != null && a.AceQualifier == AceQualifier.AccessDenied && a.SecurityIdentifier == sid && (a.AccessMask & 0x1F01FF) == 0x1F01FF && (a.AceFlags & AceFlags.InheritOnly) == 0) return "already"; }
        acl.InsertAce(0, new CommonAce(AceFlags.None, AceQualifier.AccessDenied, 0x1F01FF, sid, false, null));
        byte[] nb = new byte[sd.BinaryLength]; sd.GetBinaryForm(nb, 0);
        if (!SetKernelObjectSecurity(h, 4, nb)) return "set failed " + Marshal.GetLastWin32Error();
        return "stamped";
      } finally { NtClose(h); }
    } finally { Marshal.FreeHGlobal(pus); Marshal.FreeHGlobal(buf); }
  }
}
"@
  @('\Device\WinFsp.Disk', '\Device\WinFsp.Net') | ForEach-Object { $_ + ': ' + [MossWinFspDevices]::Stamp($_, $group) }
}

if ($mode -eq 'add' -or $mode -eq 'repair') {
  if ($group -eq '') { if ($mode -eq 'repair') { Status @{ outcome = 'no group'; reason = 'the sandbox group can''t be found; nothing done' }; exit 0 }; throw 'the sandbox group can''t be found' }
  if ($mode -eq 'repair') {
    # A stamp, or a setup cut off after its record was saved whose deny is on the class (the record names what was there before).
    $ours = $false
    if ($null -ne $prior -and $prior.outcome -eq 'stamped') { $ours = $true }
    elseif ($null -ne $prior -and $prior.outcome -eq 'pending' -and $prior.class.after) { try { $ours = ((B64 (ClassRead).value) -eq $prior.class.after) } catch { $ours = $false } }
    if (-not $ours) { Status @{ outcome = 'nothing to repair'; reason = 'setup has not stamped (no record of a stamp); nothing done' }; exit 0 }
  }
  $rec = @{ done = $false; outcome = 'pending'; groupSid = $group; services = @(); class = @{ keyExisted = $false; previous = $null; after = $null }; devices = @(); at = (Get-Date).ToUniversalTime().ToString('o') }
  function Refuse([string]$outcome, [string]$why) {
    if ($mode -eq 'repair') { Status @{ outcome = $outcome; reason = $why }; exit 0 }
    $rec.outcome = $outcome; $rec.reason = $why; $rec.done = $true; Save $recordPath $rec; exit 0
  }
  try { $c = ClassRead } catch { Refuse 'unreadable' ("the class value can't be read (" + $_.Exception.Message + '); nothing was changed') }
  $kind = ClassKind $c.value
  $priorClass = if ($prior) { $prior.class } else { $null }
  $matchesPrior = $priorClass -and $priorClass.after -and ((B64 $c.value) -eq $priorClass.after)
  if ($kind -eq 'other' -and -not $matchesPrior) { Refuse 'foreign' 'the value on WinFsp''s device class is neither WinFsp''s own nor MOSS''s (another product or an administrator set it); nothing was changed' }
  # MOSS's deny on the class and no usable record (missing, unreadable, or for another value): take the deny out of the
  # value; exactly WinFsp's own descriptor left (owner and group SYSTEM or none, its entries, no SACL) is what was there
  # before. Anything else is refused as before, and the repair never adopts (only setup does).
  $adopted = $null
  if ($kind -like 'ours:*' -and -not $matchesPrior) {
    $left = (Full $c.value).Replace('(D;;FA;;;' + $kind.Substring(5) + ')', '')
    if ($mode -eq 'add' -and (($left -ceq (Full (Bytes $default))) -or ($left -ceq (Full (Bytes ('O:SYG:SY' + $default)))))) { $adopted = B64 (Bytes $left) }
    else { Refuse 'unrecorded' 'MOSS''s deny is on WinFsp''s device class but there is no record of what was there before; nothing was changed' }
  }
  $classKeyHere = $null -ne [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($classKeyPath, $false)
  if ($matchesPrior) { $rec.class.keyExisted = [bool]$priorClass.keyExisted; $rec.class.classKeyExisted = if ($null -ne $priorClass.classKeyExisted) { [bool]$priorClass.classKeyExisted } else { $true }; $rec.class.previous = $priorClass.previous } else { $rec.class.keyExisted = $c.key; $rec.class.classKeyExisted = $classKeyHere; $rec.class.previous = if ($null -ne $adopted) { $adopted } else { B64 $c.value }; if ($null -ne $adopted) { $rec.adopted = $true } }
  $base = if ($null -ne $rec.class.previous) { Full ([Convert]::FromBase64String($rec.class.previous)) } else { $default }
  if ((Dacl (Bytes $base)) -ne $default) { Refuse 'failed' 'the recorded value is not WinFsp''s own; nothing was changed' }
  $new = Bytes ($base.Replace('D:P(', 'D:P(D;;FA;;;' + $group + ')('))
  $rec.class.after = B64 $new
  $svcRecs = @()
  foreach ($n in (Services)) {
    $cur = SdShow $n
    $p = if ($prior) { @($prior.services | Where-Object { $_.name -eq $n }) | Select-Object -First 1 } else { $null }
    $prev = if ($p -and $cur -eq $p.after) { $p.previous } else { Strip $cur }
    $svcRecs += @{ name = $n; previous = $prev; after = (WithDeny $prev) }
  }
  $rec.services = $svcRecs
  # The record first; then the changes.
  Save $recordPath $rec
  $recSaved = $true
  $changed = @()
  try {
    if ((B64 $c.value) -ne $rec.class.after) {
      $k = [Microsoft.Win32.Registry]::LocalMachine.CreateSubKey($keyPath)
      try { $k.SetValue('Security', [byte[]]$new, [Microsoft.Win32.RegistryValueKind]::Binary) } finally { $k.Close() }
      $changed += 'class'
    }
    foreach ($s in $svcRecs) { if ((SdShow $s.name) -ne $s.after) { SdSet $s.name $s.after; $changed += $s.name } }
    $back = ClassRead
    if ((B64 $back.value) -ne $rec.class.after) { throw 'the class value did not read back as written' }
    foreach ($s in $svcRecs) { if ((SdShow $s.name) -ne $s.after) { throw ('the service ' + $s.name + ' did not read back as written') } }
    $rec.devices = @(StampDevices)
    $rec.outcome = 'stamped'
  } catch { $rec.outcome = 'failed'; $rec.reason = $_.Exception.Message }
  $rec.done = $true; Save $recordPath $rec; $recFinal = $true
  if ($mode -eq 'repair') { Status @{ outcome = $rec.outcome; reason = $rec.reason; changed = $changed; devices = $rec.devices } }
  exit 0
}

# remove
$res = @{ done = $false; ok = $true; services = @(); class = @{ result = 'none recorded'; backByteForByte = $false; keyDeleted = $false } }
if ($null -eq $prior) { $res.done = $true; Save $removedPath $res; exit 0 }
try {
  foreach ($s in @($prior.services)) {
    if (-not (@(Services) -contains $s.name)) { $res.services += @{ name = $s.name; result = 'gone' }; continue }
    $cur = SdShow $s.name
    if ($cur -eq $s.after) { SdSet $s.name $s.previous; $res.services += @{ name = $s.name; result = 'restored' } }
    elseif ((Strip $cur) -ne $cur) { SdSet $s.name (Strip $cur); $res.services += @{ name = $s.name; result = 'deny-taken-out' } }
    else { $res.services += @{ name = $s.name; result = 'left (changed since setup)' } }
  }
  if (($prior.outcome -eq 'stamped' -or $prior.outcome -eq 'failed' -or $prior.outcome -eq 'pending') -and $null -ne $prior.class.after) {
    $c = ClassRead
    $cur = B64 $c.value
    if ($cur -eq $prior.class.after) {
      $k = [Microsoft.Win32.Registry]::LocalMachine.CreateSubKey($keyPath)
      try {
        if ($null -eq $prior.class.previous) { $k.DeleteValue('Security', $false); $res.class.result = 'deleted' }
        else { $k.SetValue('Security', [byte[]][Convert]::FromBase64String($prior.class.previous), [Microsoft.Win32.RegistryValueKind]::Binary); $res.class.result = 'restored' }
        $empty = ($k.ValueCount -eq 0 -and $k.SubKeyCount -eq 0)
      } finally { $k.Close() }
      if (-not $prior.class.keyExisted -and $empty) {
        [Microsoft.Win32.Registry]::LocalMachine.DeleteSubKey($keyPath, $false); $res.class.keyDeleted = $true
        # The class key itself, when setup made it (WinFsp had never been loaded) and nothing else is in it now.
        if ($prior.class.classKeyExisted -eq $false) {
          $ck = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($classKeyPath, $false)
          if ($null -ne $ck) { $ckEmpty = ($ck.ValueCount -eq 0 -and $ck.SubKeyCount -eq 0); $ck.Close(); if ($ckEmpty) { [Microsoft.Win32.Registry]::LocalMachine.DeleteSubKey($classKeyPath, $false); $res.class.classKeyDeleted = $true } }
        }
      }
    } elseif ($cur -eq $prior.class.previous) { $res.class.result = 'already as before' }
    else { $res.class.result = 'left (changed since setup)'; $res.ok = $false }
    $res.class.backByteForByte = ((B64 (ClassRead).value) -eq $prior.class.previous)
  }
} catch { $res.ok = $false; $res.reason = $_.Exception.Message }
$res.done = $true; Save $removedPath $res; exit 0
} catch {
  $why = '' + $_.Exception.Message
  try {
    if ($mode -eq 'remove') { if ($null -eq $res) { $res = @{ services = @(); class = @{ result = 'none recorded'; backByteForByte = $false; keyDeleted = $false } } }; $res.ok = $false; $res.reason = $why; $res.done = $true; Save $removedPath $res }
    elseif ($recSaved -and -not $recFinal) { $rec.outcome = 'failed'; $rec.reason = $why; $rec.done = $true; Save $recordPath $rec; if ($mode -eq 'repair') { Status @{ outcome = 'failed'; reason = $why } } }
    elseif ($mode -eq 'repair') { Status @{ outcome = 'failed'; reason = $why } }
    elseif (-not $recSaved) { Save $failedPath @{ done = $true; outcome = 'failed'; reason = $why } }
  } catch { }
  exit 0
}
`;
}

/** What setup's and remove's edit needs: an elevated process's exec, and its files. */
export interface WinfspEditDeps {
  exec(argv: readonly string[], o?: { timeoutMs?: number }): Promise<{ code: number; out: string }>;
  readFile(path: string): string | null;
  writeFile(path: string, text: string): boolean;
  removeFile(path: string): void;
  poolDir: string;
  ownerSid: string;
  groupSid: string;
  systemRoot: string;
  nonce(): string;
  sleep?(ms: number): Promise<void>;
  /** The edit script's text (default `winfspEditScript`): a seam for a row that makes the script fail where a failure can't otherwise be made. */
  editScript?(o: Parameters<typeof winfspEditScript>[0]): string;
}

const powershellOf = (systemRoot: string): string => win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const schtasksOf = (systemRoot: string): string => win32.join(systemRoot, "System32", "schtasks.exe");

/** Register (or replace) a SYSTEM task whose action runs `script`. `standing`: the repair's descriptor (the owner may
 *  read and start it; the sandbox group is denied everything, first). */
export function winfspRegisterTaskArgs(o: { name: string; script: string; systemRoot: string; ownerSid?: string; denyGroupSid?: string }): readonly string[] {
  for (const s of [o.ownerSid, o.denyGroupSid]) if (s !== undefined && !SID_RE.test(s)) throw new Error(`not a SID: ${s}`);
  const lines = [
    "$ErrorActionPreference='Stop'",
    `$action = New-ScheduledTaskAction -Execute '${q(powershellOf(o.systemRoot))}' -Argument '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${q(o.script)}"'`,
    "$principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest",
    "$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries",
    `Register-ScheduledTask -TaskName '${q(o.name)}' -Action $action -Principal $principal -Settings $settings -Force | Out-Null`,
  ];
  if (o.ownerSid !== undefined || o.denyGroupSid !== undefined) {
    lines.push(
      "$svc = New-Object -ComObject Schedule.Service; $svc.Connect()",
      `$task = $svc.GetFolder('\\').GetTask('${q(o.name)}')`,
      "$sd = $task.GetSecurityDescriptor(0xF)",
      ...(o.denyGroupSid !== undefined ? [`$i = $sd.IndexOf('D:') + 2; while ($i -lt $sd.Length -and [char]::IsUpper($sd[$i])) { $i++ }; if ($sd -notmatch '\\(D;;GA;;;${o.denyGroupSid}\\)') { $sd = $sd.Substring(0, $i) + '(D;;GA;;;${o.denyGroupSid})' + $sd.Substring($i) }`] : []),
      ...(o.ownerSid !== undefined ? [`if ($sd -notmatch '\\(A;;GRGX;;;${o.ownerSid}\\)') { $sd = $sd + '(A;;GRGX;;;${o.ownerSid})' }`] : []),
      "$task.SetSecurityDescriptor($sd, 0)",
    );
  }
  return psEncodedArgs(lines.join("; "));
}

/** What the script's record or failure note says, when it carries this run's nonce (`null`: it is not this run's, or isn't readable yet). */
function ofThisRun(text: string | null, nonce: string): { json: { done?: boolean; outcome?: string; reason?: string }; text: string } | null {
  if (text === null) return null;
  const t = text.replace(/^\uFEFF/, "");
  try {
    const json = JSON.parse(t) as { nonce?: string; done?: boolean; outcome?: string; reason?: string };
    return json !== null && typeof json === "object" && json.nonce === nonce ? { json, text: t } : null;
  } catch { return null; /* still being written */ }
}

/** Run the edit as SYSTEM: the script into the pool's state folder, a one-shot task (SYSTEM, its script that file), run,
 *  its result (carrying this run's nonce) awaited, the task deleted. A script that failed says so in its record (or, before
 *  it had one of its own, in `winfsp-failed.json`): that is the reason given. When the wait ends with no finished record, the
 *  record is read once more and its state is the reason; a task still running then is ended (`schtasks /End`), so nothing of
 *  it goes on unseen, and the reason says so. */
async function runAsSystem(deps: WinfspEditDeps, mode: "add" | "remove", out: string, timeoutMs: number): Promise<{ text: string | null; why?: string }> {
  const nonce = deps.nonce();
  const what = mode === "add" ? "setup" : "removal";
  const script = winfspScriptPath(deps.poolDir);
  const failedFile = winfspFailedPath(deps.poolDir);
  const edit = deps.editScript ?? winfspEditScript;
  deps.removeFile(failedFile);
  if (!deps.writeFile(script, edit({ mode, groupSid: deps.groupSid, ownerSid: deps.ownerSid, dir: deps.poolDir, nonce }))) return { text: null, why: `${script} can't be written` };
  const name = winfspTaskName(deps.ownerSid);
  const schtasks = schtasksOf(deps.systemRoot);
  const reg = await deps.exec([...winfspRegisterTaskArgs({ name, script, systemRoot: deps.systemRoot })], { timeoutMs: 60_000 });
  if (reg.code !== 0) { deps.removeFile(script); return { text: null, why: `registering the task failed (exit ${reg.code}) ${reg.out.trim().slice(0, 300)}` }; }
  try {
    const run = await deps.exec([schtasks, "/Run", "/TN", name], { timeoutMs: 30_000 });
    if (run.code !== 0) return { text: null, why: `running the task failed (exit ${run.code})` };
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const look = (): { text: string | null; why?: string } | null => {
      const rec = ofThisRun(deps.readFile(out), nonce);
      if (rec !== null && rec.json.done === true) return { text: rec.text };
      const note = ofThisRun(deps.readFile(failedFile), nonce);
      if (note !== null && note.json.done === true) return { text: null, why: `the ${what} failed: ${note.json.reason ?? "no reason given"}` };
      return null;
    };
    for (const until = Date.now() + timeoutMs; Date.now() < until;) {
      const r = look();
      if (r !== null) return r;
      await sleep(200);
    }
    // The wait is over: one more read, then say what the record says.
    const last = look();
    if (last !== null) return last;
    const seconds = timeoutMs / 1000;
    const rec = ofThisRun(deps.readFile(out), nonce);
    const ended = await deps.exec([schtasks, "/End", "/TN", name], { timeoutMs: 30_000 });
    const endNote = ended.code === 0 ? "the task was ended" : "the task could not be ended";
    return rec !== null
      ? { text: null, why: `the ${what} was still working after ${seconds} s (its record says ${rec.json.outcome ?? "nothing"}); ${endNote}` }
      : { text: null, why: `the ${what} left no record from this run after ${seconds} s (the task did not start, or stopped before it saved one); ${endNote}` };
  } finally {
    await deps.exec([schtasks, "/Delete", "/F", "/TN", name], { timeoutMs: 30_000 });
    deps.removeFile(script);
  }
}

/** `sandbox setup`'s WinFsp step: the edit, then (stamped) the standing repair task. Returns the record (left in
 *  `winfsp.json`, readable to the owner). */
export async function winfspSetup(deps: WinfspEditDeps, timeoutMs = 120_000): Promise<{ ok: boolean; state: WinfspState | null; why?: string }> {
  const file = winfspStatePath(deps.poolDir);
  const r = await runAsSystem(deps, "add", file, timeoutMs);
  if (r.text === null) return { ok: false, state: null, why: r.why };
  const state = JSON.parse(r.text) as WinfspState;
  if (state.outcome !== "stamped") return { ok: false, state, why: state.outcome === "failed" ? `the setup failed: ${state.reason ?? "no reason given"}` : (state.reason ?? state.outcome) };
  const script = winfspRepairScriptPath(deps.poolDir);
  if (!deps.writeFile(script, winfspEditScript({ mode: "repair", groupSid: null, ownerSid: deps.ownerSid, dir: deps.poolDir, nonce: null }))) return { ok: false, state, why: `${script} can't be written` };
  const reg = await deps.exec([...winfspRegisterTaskArgs({ name: winfspRepairTaskName(deps.ownerSid), script, systemRoot: deps.systemRoot, ownerSid: deps.ownerSid, denyGroupSid: deps.groupSid })], { timeoutMs: 60_000 });
  if (reg.code !== 0) return { ok: false, state, why: `registering the repair task failed (exit ${reg.code}) ${reg.out.trim().slice(0, 300)}` };
  return { ok: true, state };
}

/** `sandbox remove`'s WinFsp step, BEFORE the group or the record is deleted: the repair task and its script go first
 *  (nothing may put a deny back meanwhile), then everything is put back as recorded. */
export async function winfspRemove(deps: WinfspEditDeps, timeoutMs = 120_000): Promise<{ ok: boolean; removed: WinfspRemoved | null; why?: string }> {
  const schtasks = schtasksOf(deps.systemRoot);
  const name = winfspRepairTaskName(deps.ownerSid);
  if ((await deps.exec([schtasks, "/Query", "/TN", name], { timeoutMs: 30_000 })).code === 0) {
    await deps.exec([schtasks, "/Delete", "/F", "/TN", name], { timeoutMs: 30_000 });
    if ((await deps.exec([schtasks, "/Query", "/TN", name], { timeoutMs: 30_000 })).code === 0) return { ok: false, removed: null, why: "the repair task couldn't be deleted" };
  }
  deps.removeFile(winfspRepairScriptPath(deps.poolDir));
  deps.removeFile(winfspRepairStatusPath(deps.poolDir));
  if (deps.readFile(winfspStatePath(deps.poolDir)) === null) return { ok: true, removed: null };
  const file = winfspRemovedPath(deps.poolDir);
  const r = await runAsSystem(deps, "remove", file, timeoutMs);
  if (r.text === null) return { ok: false, removed: null, why: r.why };
  const removed = JSON.parse(r.text) as WinfspRemoved;
  if (removed.ok) deps.removeFile(winfspStatePath(deps.poolDir));
  return { ok: removed.ok, removed, why: removed.reason === undefined ? undefined : `the removal failed: ${removed.reason}` };
}

/** The helper's effective check, as the engine runs it (the person, unelevated): loads the driver when it isn't. */
export function winfspCheckArgs(helper: string, groupSid: string): readonly string[] {
  if (!SID_RE.test(groupSid)) throw new Error(`not a SID: ${groupSid}`);
  return [helper, "--check-devices", groupSid, "--load"];
}

/** Whether live folders can work, from the check's output (the person may make a WinFsp volume). */
export function winfspLiveFolders(out: string): { possible: boolean; why: string } {
  const m = /check: live folders: (.*)/.exec(out);
  const line = m?.[1]?.trim() ?? "unknown";
  return { possible: line.startsWith("possible"), why: line };
}

/** Why every sandboxed command is refused on this computer, or null. Effective: the helper's check (`check`; null: it
 *  couldn't be run). One sentence: the cause and the fix. */
export function winfspProblem(i: { installed: boolean; check: { code: number; out: string } | null; missing?: "helper" | "group" }): string | null {
  if (!i.installed) return null;
  if (i.missing === "group") return "WinFsp is on this environment and MOSS's sandbox group (sandbox-runtime-users) can't be found, so MOSS can't check that its sandbox accounts are kept out of WinFsp; run `moss-core sandbox setup` again as an administrator";
  if (i.check === null) return "WinFsp is on this environment and MOSS can't check that its sandbox accounts are kept out of it (MOSS's WinFsp check isn't installed); reinstall MOSS";
  if (i.check.code === 0 && /check: SAFE/.test(i.check.out)) return null;
  const cause = (/FAILS CLOSED: (.*)/.exec(i.check.out)?.[1]?.trim() ?? `the check gave no verdict (exit ${i.check.code})`).slice(0, 400);
  const launcher = /WinFsp's launcher start "([^"]+)"/.exec(cause)?.[1];
  const fix = launcher !== undefined
    ? `remove the program that registered "${launcher}" with WinFsp's launcher (WinFsp's own Developer feature registers memfs), or ask it to run as its caller`
    : "run `moss-core sandbox setup` again as an administrator";
  return `Commands can't run sandboxed on this environment while WinFsp lets MOSS's sandbox accounts make a volume of their own (${cause}); ${fix}.`;
}

/** What a person sees while the repair task is still working after a WinFsp change (not a fault to fix by hand). */
export const WINFSP_REPAIRING = "MOSS is repairing its sandbox after a WinFsp change; try again in a moment";
/** How long a started repair is waited for before the command is refused. */
export const WINFSP_REPAIR_WAIT_MS = 60_000;

/** The gate the fence and the mount call: null while the block is off; on, the check's answer, failing closed when
 *  there is no check. */
export async function winfspGateNow(check: (() => Promise<string | null>) | undefined, enabled: boolean = WINFSP_BLOCK): Promise<string | null> {
  if (!enabled) return null;
  if (check === undefined) return "WinFsp's devices can't be checked here";
  try { return await check(); } catch (e) { return `WinFsp's devices couldn't be checked (${e instanceof Error ? e.message : String(e)})`; }
}

/** Whether a WinFsp driver service is registered (`reg query` of the services' key: where Windows keeps every service,
 *  whatever folder WinFsp was installed in and whether or not it wrote its own install record). */
export function winfspServicesArgs(systemRoot: string): readonly string[] {
  return [win32.join(systemRoot, "System32", "reg.exe"), "query", "HKLM\\SYSTEM\\CurrentControlSet\\Services", "/k", "/f", "WinFsp"];
}
/** Whether the services' key read says, in so many words, that no WinFsp service is there (`reg query /f` prints its
 *  count; the exit code of a search with no match is printed by a runner row, `doors.absent.regQuery`). */
export function winfspServicesAbsent(code: number, out: string): boolean {
  return /End of search: 0 match\(es\) found/i.test(out) && (code === 0 || code === 1);
}
export function winfspServicesPresent(out: string): boolean {
  return out.split(/\r?\n/).some((l) => /\\Services\\WinFsp(\+[^\\\s]+)?\s*$/i.test(l.trim()));
}

/** The engine's check with its looks cached. WinFsp's presence (a WinFsp driver service registered) is read again every
 *  minute; the effective check at most every 2 s, with the sandbox group looked up and every sandbox account (the
 *  install marker's members) judged at each look. When it fails, the repair task is started ONCE (at most once a
 *  minute), and the check is read again until it passes, the repair's status file says it ended, or `repairWaitMs` (60 s)
 *  is up. A refusal while that repair is still working says so (`WINFSP_REPAIRING`); one for a repair that ended, failed
 *  or could not be started names the cause and sends the person to `sandbox setup`. */
export function makeWinfspCheck(o: {
  exec(argv: readonly string[], o?: { timeoutMs?: number }): Promise<{ code: number; stdout: string }>;
  helper: string | null;
  groupSid(): string | null;
  /** The sandbox accounts (the install marker's members): each one's token is judged. */
  members?(): readonly { name: string; sid: string }[];
  systemRoot?: string;
  /** Start the standing repair task (null: none registered). */
  repair?: (() => Promise<boolean>) | null;
  repairWaitMs?: number;
  /** The repair task's status file (written when it ends: `outcome`, `at`), or null while there is none. A plain file
   *  read, made only when a command is about to be refused. */
  repairStatus?: (() => { outcome?: string; at?: string } | null) | null;
  now?(): number;
  sleep?(ms: number): Promise<void>;
  /** Each look, for a row or a log: the check's output and what was done. */
  onLook?(what: { out: string; repaired: boolean }): void;
}): () => Promise<string | null> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let present: { at: number; v: boolean } | null = null;
  let last: { at: number; v: string | null } | null = null;
  let repairedAt = -Infinity;
  let repairStarted = false;
  // Did the repair that was last started end? Its status file is stamped with the time it ended; one older than the
  // start is an earlier repair's.
  const repairEnded = (): boolean => {
    let st: { outcome?: string; at?: string } | null = null;
    try { st = o.repairStatus?.() ?? null; } catch { st = null; }
    const at = st?.at === undefined ? NaN : Date.parse(st.at);
    return st !== null && Number.isFinite(at) && at >= repairedAt;
  };
  // The refusal for a problem `v`: while a started repair has not ended (within its wait), it is still working.
  const refusal = (v: string): string =>
    repairStarted && now() - repairedAt <= (o.repairWaitMs ?? WINFSP_REPAIR_WAIT_MS) + 5_000 && !repairEnded() ? WINFSP_REPAIRING : v;
  const look = async (): Promise<{ check: { code: number; out: string } | null; missing?: "helper" | "group" }> => {
    const g = o.groupSid();
    if (g === null) return { check: null, missing: "group" };
    if (o.helper === null) return { check: null, missing: "helper" };
    const members = (o.members?.() ?? []).filter((m) => SID_RE.test(m.sid) && /^[^:\s"]+$/.test(m.name)).flatMap((m) => ["--member", `${m.name}:${m.sid}`]);
    const r = await o.exec([...winfspCheckArgs(o.helper, g), ...members], { timeoutMs: 30_000 });
    return { check: { code: r.code, out: r.stdout } };
  };
  // Is WinFsp here? With the helper, it decides (by WinFsp's driver services and devices; it says SAFE at once where
  // there is none): run every time. Without the helper (or the group), the services' key is read; WinFsp counts as
  // ABSENT only when that read says so in so many words ("0 match"); a read that fails (reg.exe refused by a policy, a
  // timeout, anything) counts as present, and the answer is a refusal.
  const presentByRegistry = async (): Promise<boolean> => {
    if (present === null || now() - present.at > 60_000) {
      const r = await o.exec(winfspServicesArgs(o.systemRoot ?? "C:\\Windows"), { timeoutMs: 30_000 });
      present = { at: now(), v: winfspServicesPresent(r.stdout) || !winfspServicesAbsent(r.code, r.stdout) };
    }
    return present.v;
  };
  return async () => {
    if ((o.helper === null || o.groupSid() === null) && !(await presentByRegistry())) return null;
    if (last !== null && now() - last.at < 2_000) return last.v;
    let l = await look();
    let v = winfspProblem({ installed: true, ...l });
    let repaired = false;
    if (v !== null && l.check !== null && o.repair && now() - repairedAt > 60_000) {
      repairedAt = now();
      repaired = true;
      repairStarted = false;
      if (await o.repair()) {
        repairStarted = true;
        for (const until = now() + (o.repairWaitMs ?? WINFSP_REPAIR_WAIT_MS); now() < until;) {
          await sleep(1_000);
          l = await look();
          v = winfspProblem({ installed: true, ...l });
          if (v === null) break;
          if (repairEnded()) {
            // The repair stamps its end after its change: this look may have read the state from before it, so read once more.
            l = await look();
            v = winfspProblem({ installed: true, ...l });
            break;
          }
        }
      }
    }
    if (v !== null) v = refusal(v);
    o.onLook?.({ out: l.check?.out ?? "", repaired });
    last = { at: now(), v };
    return v;
  };
}

/** What the fence's deps offer the default check. */
export interface WinfspFenceDeps {
  exec(argv: readonly string[], o?: { timeoutMs?: number }): Promise<{ code: number; stdout: string; stderr: string }>;
  readonly ownerSid: string | null;
  readonly programData?: string | null;
  readonly systemRoot: string;
  readFile?(path: string): string | null;
  groupSid?(): string | null;
}
const defaults = new WeakMap<object, () => Promise<string | null>>();
/** The check the fence uses when its deps name none: the helper beside the engine (its protected copy's folder), the
 *  sandbox group looked up at every look, the install marker's members, the repair task of this owner. Made once per deps. */
export function winfspDefaultCheck(deps: WinfspFenceDeps): () => Promise<string | null> {
  let c = defaults.get(deps);
  if (c !== undefined) return c;
  const helper = win32.join(dirname(process.execPath), "moss-mount.exe");
  c = makeWinfspCheck({
    exec: (argv, x) => deps.exec(argv, x),
    helper: existsSync(helper) ? helper : null,
    // This computer's own local group, looked up at every look (never a domain group of the same name).
    groupSid: () => (process.platform === "win32" ? sidOfAccountName(WINFSP_SANDBOX_GROUP, { localGroup: true }) : (deps.groupSid?.() ?? null)),
    members: () => {
      if (deps.ownerSid === null || !deps.programData || deps.readFile === undefined) return [];
      const m = parseInstallMarker(deps.readFile(installMarkerPath(deps.programData, deps.ownerSid)));
      return (m?.members ?? []).flatMap((x) => (x.principalSid ? [{ name: x.principal, sid: x.principalSid }] : []));
    },
    systemRoot: deps.systemRoot,
    repairStatus: () => {
      if (deps.ownerSid === null || !deps.programData || deps.readFile === undefined) return null;
      try { return JSON.parse((deps.readFile(winfspRepairStatusPath(poolStateDir(deps.programData, deps.ownerSid))) ?? "").replace(/^\uFEFF/, "")) as { outcome?: string; at?: string }; } catch { return null; }
    },
    repair: deps.ownerSid === null ? null : async () => (await deps.exec([schtasksOf(deps.systemRoot), "/Run", "/TN", winfspRepairTaskName(deps.ownerSid!)], { timeoutMs: 30_000 })).code === 0,
  });
  defaults.set(deps, c);
  return c;
}

/** The sandbox group's SID now (srt-win's group; every pool account is in it). */
export async function winfspGroupSid(exec: (argv: readonly string[]) => Promise<{ code: number; out: string }>): Promise<string | null> {
  const r = await exec([...psEncodedArgs(`try { (Get-LocalGroup -Name '${WINFSP_SANDBOX_GROUP}' -ErrorAction Stop).SID.Value } catch { '' }`)]);
  const sid = r.out.trim().split(/\r?\n/).pop()?.trim() ?? "";
  return SID_RE.test(sid) ? sid : null;
}

/** `sandbox setup` and `sandbox remove`'s WinFsp step, whole: one call from the CLI. `message` is the line to print. */
export async function winfspCliStep(mode: "add" | "remove", o: { run(argv: readonly string[], timeoutMs?: number): Promise<{ code: number; out: string }>; poolDir: string; ownerSid: string; systemRoot: string; editScript?: WinfspEditDeps["editScript"] }): Promise<{ ok: boolean; message: string }> {
  const fs = await import("node:fs");
  const exec = (argv: readonly string[], x?: { timeoutMs?: number }) => o.run(argv, x?.timeoutMs);
  const groupSid = await winfspGroupSid(exec);
  if (groupSid === null) return { ok: false, message: "WinFsp: the sandbox group can't be found" };
  const deps: WinfspEditDeps = {
    exec, poolDir: o.poolDir, ownerSid: o.ownerSid, groupSid, systemRoot: o.systemRoot,
    readFile: (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } },
    writeFile: (p, t) => { try { fs.writeFileSync(p, t, "utf8"); return true; } catch { return false; } },
    removeFile: (p) => { try { fs.unlinkSync(p); } catch { /* gone */ } },
    ...(o.editScript === undefined ? {} : { editScript: o.editScript }),
    nonce: () => (globalThis.crypto.getRandomValues(new Uint8Array(16)) as Uint8Array).reduce((s, b) => s + b.toString(16).padStart(2, "0"), ""),
  };
  if (mode === "add") {
    const r = await winfspSetup(deps);
    return { ok: r.ok, message: r.ok ? "WinFsp's device class and driver service deny MOSS's sandbox accounts (what was there before is recorded); the repair task is registered" : `WinFsp: ${r.why}` };
  }
  const r = await winfspRemove(deps);
  return { ok: r.ok, message: r.ok ? (r.removed === null ? "WinFsp: nothing of setup's to put back" : `WinFsp: put back as it was before setup (class ${r.removed.class.result}, byte for byte: ${r.removed.class.backByteForByte})`) : `WinFsp couldn't be put back as it was (${r.why ?? "see winfsp-remove.json"}); run remove again` };
}
