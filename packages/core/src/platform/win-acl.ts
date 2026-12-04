// What a Windows file or folder's access list really says, read back from the OS after `icacls` has been asked to lock it. `icacls
// /inheritance:r /grant:r *SID` removes the inherited entries and replaces only that SID's own grant: an explicit allow entry for another
// account stays, and a folder made by someone else keeps that account as its OWNER (who can rewrite the list later). So the lock is never
// taken for done: the owner and the allow entries are read (`GetNamedSecurityInfoW`, as SDDL) and anything but the user, SYSTEM and
// Administrators is a refusal. One helper for the run folder, the plugin run folder and the secrets files.
import { ffiLib, ffiPtr, ffiWide } from "./ffi";

const SYSTEM_SID = "S-1-5-18", ADMINISTRATORS_SID = "S-1-5-32-544";
/** SDDL's short names for the trustees that can appear on a locked file; any other is read as its own text and, not being the user's SID, refused. */
const SHORT: Record<string, string> = { SY: SYSTEM_SID, BA: ADMINISTRATORS_SID, CO: "S-1-3-0" };

/** The problem with an access list given as SDDL (owner and DACL), or null when only the user, SYSTEM and Administrators own it or may be
 *  allowed in it. Deny entries are harmless. Pure. */
export function ownerOnlyProblemOfSddl(sddl: string, userSid: string): string | null {
  // "LA" is the machine's own Administrator account (RID 500: SDDL abbreviates it, and it is who owns what a runneradmin makes): an administrator, as trusted as Administrators.
  const trusted = new Set([userSid.toUpperCase(), SYSTEM_SID, ADMINISTRATORS_SID, "LA"]);
  const sid = (t: string): string => (SHORT[t.toUpperCase()] ?? t).toUpperCase();
  const owner = /(?:^|[^A-Z])O:(.+?)(?=G:|D:|S:|$)/.exec(sddl)?.[1] ?? "";
  if (owner === "" || !trusted.has(sid(owner))) return `it is owned by ${owner === "" ? "no one it could read" : sid(owner)}, not the user, Administrators or SYSTEM`;
  if (!sddl.includes("D:")) return "it has no access list";
  const dacl = sddl.slice(sddl.indexOf("D:") + 2);
  // What stands between the entries is the list's flags: P (protected), AI, AR. A NULL list (`D:NO_ACCESS_CONTROL`) gives everyone full access, and
  // anything else there is not a list this reads: both refuse. An EMPTY list (`D:P`, no entries) grants no one and is fine.
  const between = dacl.replace(/\([^)]*\)/g, "|").split("S:")[0]!.replace(/\|/g, "");
  if (/NO_ACCESS_CONTROL/i.test(between)) return "it has a NULL access list, which gives everyone full access";
  if (!/^(?:P|AI|AR)*$/.test(between)) return `its access list has parts this does not read (${between.slice(0, 40)})`;
  const foreign: string[] = [];
  for (const m of dacl.matchAll(/\(([^)]*)\)/g)) {
    const f = m[1]!.split(";");
    const type = f[0] ?? "";
    // Allow entries (A, OA and the callback forms): the trustee is the sixth field, as `type;flags;rights;object;inherit;trustee`.
    if (!/^(A|OA|XA|ZA)$/.test(type)) continue;
    const trustee = sid(f[5] ?? "");
    if (!trusted.has(trustee)) foreign.push(trustee);
  }
  return foreign.length > 0 ? `it grants access to ${[...new Set(foreign)].join(", ")}` : null;
}

/** `path`'s owner and DACL as SDDL, from the OS; null when they can't be read. */
export function sddlOf(path: string): string | null {
  if (process.platform !== "win32") return null;
  const a = ffiLib("win-acl-adv", "advapi32.dll", {
    GetNamedSecurityInfoW: { args: ["ptr", "u32", "u32", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "u32" },
    ConvertSecurityDescriptorToStringSecurityDescriptorW: { args: ["u64", "u32", "u32", "ptr", "ptr"], returns: "i32" },
  });
  const k = ffiLib("win-acl-k32", "kernel32.dll", { LocalFree: { args: ["u64"], returns: "u64" }, lstrlenW: { args: ["u64"], returns: "i32" } });
  if (a === null || k === null) return null;
  const name = Buffer.from(`${path}\0`, "utf16le");
  const sd = new BigUint64Array(1);
  const OWNER_AND_DACL = 0x1 | 0x4; // OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
  if ((a.GetNamedSecurityInfoW!(ffiPtr(name), 1 /* SE_FILE_OBJECT */, OWNER_AND_DACL, null, null, null, null, ffiPtr(sd)) as number) !== 0) return null;
  try {
    const str = new BigUint64Array(1), len = new Uint32Array(1);
    if ((a.ConvertSecurityDescriptorToStringSecurityDescriptorW!(sd[0]!, 1, OWNER_AND_DACL, ffiPtr(str), ffiPtr(len)) as number) === 0) return null;
    try { return ffiWide(str[0]!, k.lstrlenW!(str[0]!) as number); } finally { k.LocalFree!(str[0]!); }
  } finally { k.LocalFree!(sd[0]!); }
}

/** Why `path` is not the user's alone on Windows, or null when it is. Fails closed: an access list that can't be read is a problem. */
export function ownerOnlyProblem(path: string, userSid: string): string | null {
  // Off Windows there is no such list to read: a caller with `os: "win32"` there is a test with an injected runner.
  if (process.platform !== "win32") return null;
  const sddl = sddlOf(path);
  return sddl === null ? "its access list could not be read" : ownerOnlyProblemOfSddl(sddl, userSid);
}

/** A local account or group's SID as a string, from its name (`LookupAccountNameW`; no child process); null when it can't be found or read. */
export function sidOfAccountName(name: string, o: { localGroup?: boolean } = {}): string | null {
  if (process.platform !== "win32") return null;
  const lk = ffiLib("win-acl-lookup", "advapi32.dll", {
    LookupAccountNameW: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    ConvertSidToStringSidW: { args: ["ptr", "ptr"], returns: "i32" },
  });
  const k = ffiLib("win-acl-k32", "kernel32.dll", { LocalFree: { args: ["u64"], returns: "u64" }, lstrlenW: { args: ["u64"], returns: "i32" } });
  if (lk === null || k === null) return null;
  // `localGroup`: this computer's own local group only (`<computer>\name`, a SidTypeAlias): never a domain group that
  // happens to have the same name when the local one is gone.
  const qualified = o.localGroup === true && process.env.COMPUTERNAME ? `${process.env.COMPUTERNAME}\\${name}` : name;
  const nm = Buffer.from(`${qualified}\0`, "utf16le");
  const sid = Buffer.alloc(68), cbSid = new Uint32Array([68]);
  const dom = Buffer.alloc(2 * 256), cbDom = new Uint32Array([256]);
  const use = new Uint32Array(1);
  if ((lk.LookupAccountNameW!(null, ffiPtr(nm), ffiPtr(sid), ffiPtr(cbSid), ffiPtr(dom), ffiPtr(cbDom), ffiPtr(use)) as number) === 0) return null;
  if (o.localGroup === true && use[0] !== 4 /* SidTypeAlias */) return null;
  const str = new BigUint64Array(1);
  if ((lk.ConvertSidToStringSidW!(ffiPtr(sid), ffiPtr(str)) as number) === 0) return null;
  try { return ffiWide(str[0]!, k.lstrlenW!(str[0]!) as number); } finally { k.LocalFree!(str[0]!); }
}

/** A process's creation time (the FILETIME as a decimal string); null ONLY when there is no such process; undefined when one may exist but can't be looked into
 *  (access denied, or any other failure): that is ALIVE for the caller, never dead. With the pid it names one process for good: a pid is reused quickly, its creation
 *  time is not. When the process can't be opened, `kill(pid, 0)` tells the two apart (ESRCH: no such process; success or EPERM: there is one). No child process. */
export function processStartTime(pid: number): string | null | undefined {
  if (process.platform !== "win32" || !Number.isInteger(pid) || pid <= 0) return undefined;
  const k = ffiLib("win-acl-k32-proc", "kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
    GetProcessTimes: { args: ["u64", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    GetExitCodeProcess: { args: ["u64", "ptr"], returns: "i32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });
  if (k === null) return undefined;
  const h = BigInt(k.OpenProcess!(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid) as number | bigint);
  if (h === 0n) {
    try { process.kill(pid, 0); return undefined; } catch (e) { return (e as NodeJS.ErrnoException).code === "ESRCH" ? null : undefined; }
  }
  try {
    // A process that has EXITED but is still referenced (a handle somewhere keeps its object) can still be opened: it is not alive (STILL_ACTIVE is 259).
    const code = new Uint32Array(1);
    if ((k.GetExitCodeProcess!(h, ffiPtr(code)) as number) !== 0 && code[0] !== 259) return null;
    const t = new BigUint64Array(4);
    const at = (i: number): unknown => ffiPtr(new BigUint64Array(t.buffer, i * 8, 1));
    if ((k.GetProcessTimes!(h, at(0), at(1), at(2), at(3)) as number) === 0) return undefined;
    return t[0]!.toString();
  } finally { k.CloseHandle!(h); }
}
