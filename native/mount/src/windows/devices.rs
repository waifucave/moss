//! WinFsp's control devices (`\Device\WinFsp.Disk`, `\Device\WinFsp.Net`, and their side-by-side spellings with the
//! install's suffix) and the driver that makes them: the prototype's modes for the rows, run on CI only.
//!
//! A pool command must never make a WinFsp volume. Three things hold that, each set by the elevated setup and each read
//! back by the check:
//!   1. the DEVICES: a deny of every access for the sandbox group, first in each control device's DACL;
//!   2. the DEVICES' CLASS: the same descriptor as the security override of the devices' class
//!      (`FspFsctlDeviceClassGuid`, inc/winfsp/fsctl.h), which the system applies when the driver makes the devices
//!      (IoCreateDeviceSecure), so a device made by any later load or at any boot carries the deny from its first moment;
//!   3. the DRIVER'S SERVICE: a deny of every right for the sandbox group, first in the service's descriptor, so a pool
//!      command cannot load the driver itself.
//!
//!   --stamp-devices <group SID>   (elevated) put the deny first in each loaded control device's DACL
//!   --stamp-class <group SID> --record <file>
//!                                 (SYSTEM) record the class value, then put the deny first in it (only over WinFsp's
//!                                 own default or no value; anything else is refused and nothing changes)
//!   --unstamp-class --record <file>  (SYSTEM) put the recorded value back, byte for byte
//!   --class-get [--group <SID>] [--status <file>]  (SYSTEM) the class value and its kind
//!   --stamp-service <group SID>   (elevated) put the deny first in each WinFsp driver service's descriptor
//!   --load-stamp <group SID>      (SYSTEM: the repair task) load the driver if it isn't, then stamp the devices
//!   --check-devices <group SID> [--load]
//!                                 (the person, unelevated: the engine's check before a lease) exit 0 only when every
//!                                 driver service denies the group and the devices are loaded and each denies it
//!   --probe-raw                   open each device for a new volume directly, with no access asked and with the
//!                                 access WinFsp's own DLL asks; print what the system answers
//!   --probe-start                 whether this account may load the driver itself
//!   --race <seconds>              raw opens as fast as they go while something else loads the driver: the window
//!                                 (it stops at the first volume it makes)
use super::ffi::*;
use super::{volume_params, H};

/// srt-win's group: every sandbox account is in it.
pub const SANDBOX_GROUP: &str = "sandbox-runtime-users";

/// The class WinFsp's two control devices are made with (`FspFsctlDeviceClassGuid`, the same in every WinFsp build
/// that isn't rebranded: build/VStudio/build.version.props); a class's device-property overrides live in its
/// `Properties` key (run 46921521008: a `Security` value on the class key itself is not applied).
const CLASS_KEY: &str = "SYSTEM\\CurrentControlSet\\Control\\Class\\{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}\\Properties";

/// The install's side-by-side suffix (`+<stamp>` from `...\SxS\sxs.<stamp>\`), when there is one.
fn sxs_suffix() -> Option<String> {
    let mut buf = vec![0u16; 1024];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, wide("SOFTWARE\\WinFsp").as_ptr(), wide("SxsDir").as_ptr(), RRF_RT_REG_SZ | RRF_SUBKEY_WOW6432KEY, std::ptr::null_mut(), buf.as_mut_ptr() as PVOID, &mut len) };
    if r != 0 {
        return None;
    }
    let dir = from_wide(buf.as_ptr());
    let leaf = dir.trim_end_matches('\\').rsplit('\\').next()?.to_string();
    leaf.strip_prefix("sxs.").map(|x| format!("+{x}"))
}

/// Every name in `\Device` (null when the directory can't be listed by this account).
fn device_dir() -> Option<Vec<String>> {
    let mut w: Vec<u16> = "\\Device".encode_utf16().collect();
    let mut us = UnicodeString { Length: (w.len() * 2) as u16, MaximumLength: (w.len() * 2) as u16, Buffer: w.as_mut_ptr() };
    let mut oa = ObjectAttributes { Length: std::mem::size_of::<ObjectAttributes>() as u32, RootDirectory: std::ptr::null_mut(), ObjectName: &mut us, Attributes: OBJ_CASE_INSENSITIVE, SecurityDescriptor: std::ptr::null_mut(), SecurityQualityOfService: std::ptr::null_mut() };
    let mut h: HANDLE = std::ptr::null_mut();
    if unsafe { NtOpenDirectoryObject(&mut h, DIRECTORY_QUERY | DIRECTORY_TRAVERSE, &mut oa) } < 0 {
        return None;
    }
    let dir = H(h);
    let mut out = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut ctx = 0u32;
    let mut restart = 1u8;
    for _ in 0..1000 {
        let mut ret = 0u32;
        let st = unsafe { NtQueryDirectoryObject(dir.0, buf.as_mut_ptr() as PVOID, buf.len() as u32, 0, restart, &mut ctx, &mut ret) };
        restart = 0;
        if st < 0 {
            break;
        }
        // An array of { UNICODE_STRING Name; UNICODE_STRING TypeName; }, ended by an empty entry.
        let step = 2 * std::mem::size_of::<UnicodeString>();
        let mut at = 0usize;
        while at + step <= buf.len() {
            let name = unsafe { std::ptr::read_unaligned(buf.as_ptr().add(at) as *const UnicodeString) };
            if name.Buffer.is_null() || name.Length == 0 {
                break;
            }
            let s = unsafe { std::slice::from_raw_parts(name.Buffer, name.Length as usize / 2) };
            out.push(String::from_utf16_lossy(s));
            at += step;
        }
        if st != STATUS_MORE_ENTRIES {
            break;
        }
    }
    Some(out)
}

/// The control devices to look at: every `WinFsp.Disk…` and `WinFsp.Net…` name in `\Device` (any suffix, the
/// side-by-side spellings included), and the names the install records (in case `\Device` can't be listed).
pub fn names() -> Vec<String> {
    let mut v = vec!["WinFsp.Disk".to_string(), "WinFsp.Net".to_string()];
    if let Some(x) = sxs_suffix() {
        v.push(format!("WinFsp.Disk{x}"));
        v.push(format!("WinFsp.Net{x}"));
    }
    for n in device_dir().unwrap_or_default() {
        let l = n.to_ascii_lowercase();
        if (l.starts_with("winfsp.disk") || l.starts_with("winfsp.net")) && !v.iter().any(|x| x.eq_ignore_ascii_case(&n)) {
            v.push(n);
        }
    }
    v
}

/// Every registry subkey name of HKLM\<path> (64-bit view).
fn subkeys(path: &str, wow32: bool) -> Vec<String> {
    let mut out = Vec::new();
    let mut key: HANDLE = std::ptr::null_mut();
    if unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, wide(path).as_ptr(), 0, KEY_READ | if wow32 { KEY_WOW64_32KEY } else { KEY_WOW64_64KEY }, &mut key) } != 0 {
        return out;
    }
    for i in 0..100_000u32 {
        let mut name = vec![0u16; 512];
        let mut len = name.len() as u32;
        if unsafe { RegEnumKeyExW(key, i, name.as_mut_ptr(), &mut len, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) } != 0 {
            break;
        }
        out.push(String::from_utf16_lossy(&name[..len as usize]));
    }
    unsafe { RegCloseKey(key) };
    out
}

/// WinFsp's driver services, found where Windows keeps every service (not from WinFsp's own install record, which a
/// product that bundles WinFsp in its own folder may not write): `WinFsp` and `WinFsp+<install stamp>`, and every
/// suffix a loaded device shows.
fn service_names() -> Vec<String> {
    let mut v: Vec<String> = subkeys("SYSTEM\\CurrentControlSet\\Services", false)
        .into_iter()
        .filter(|n| n.eq_ignore_ascii_case("WinFsp") || (n.len() > 7 && n[..7].eq_ignore_ascii_case("WinFsp+")))
        .collect();
    let mut add = |x: String| {
        if !v.iter().any(|y| y.eq_ignore_ascii_case(&x)) {
            v.push(x);
        }
    };
    if let Some(x) = sxs_suffix() {
        add(format!("WinFsp{x}"));
    }
    for n in names() {
        for p in ["WinFsp.Disk", "WinFsp.Net"] {
            if n.len() > p.len() && n[..p.len()].eq_ignore_ascii_case(p) {
                add(format!("WinFsp{}", &n[p.len()..]));
            }
        }
    }
    v
}

/// NtCreateFile with exactly the access given (no SYNCHRONIZE added, no synchronous I/O), the answer kept.
fn raw_open(name: &str, access: u32) -> (NTSTATUS, H) {
    let mut w: Vec<u16> = name.encode_utf16().collect();
    let mut us = UnicodeString { Length: (w.len() * 2) as u16, MaximumLength: (w.len() * 2) as u16, Buffer: w.as_mut_ptr() };
    let mut oa = ObjectAttributes { Length: std::mem::size_of::<ObjectAttributes>() as u32, RootDirectory: std::ptr::null_mut(), ObjectName: &mut us, Attributes: OBJ_CASE_INSENSITIVE, SecurityDescriptor: std::ptr::null_mut(), SecurityQualityOfService: std::ptr::null_mut() };
    let mut h: HANDLE = std::ptr::null_mut();
    let mut iosb = [0usize; 2];
    let st = unsafe { NtCreateFile(&mut h, access, &mut oa, &mut iosb, std::ptr::null_mut(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE, FILE_OPEN, 0, std::ptr::null_mut(), 0) };
    (st, H(if st >= 0 { h } else { std::ptr::null_mut() }))
}

/// A self-relative descriptor as SDDL text (`info`: which parts).
fn sddl(sd: &[u8], info: u32) -> String {
    let mut out: *mut u16 = std::ptr::null_mut();
    if sd.is_empty() || unsafe { ConvertSecurityDescriptorToStringSecurityDescriptorW(sd.as_ptr() as PVOID, 1, info, &mut out, std::ptr::null_mut()) } == 0 {
        return "(unreadable)".into();
    }
    let v = from_wide(out);
    unsafe { LocalFree(out as PVOID) };
    v
}

fn kernel_sd(h: &H) -> Result<Vec<u8>, String> {
    let mut need = 0u32;
    unsafe { GetKernelObjectSecurity(h.0, DACL_SECURITY_INFORMATION, std::ptr::null_mut(), 0, &mut need) };
    let mut buf = vec![0u8; need.max(64) as usize];
    if unsafe { GetKernelObjectSecurity(h.0, DACL_SECURITY_INFORMATION, buf.as_mut_ptr() as PVOID, buf.len() as u32, &mut need) } == 0 {
        return Err(format!("reading the DACL (error {})", unsafe { GetLastError() }));
    }
    Ok(buf)
}

/// A kernel object's whole descriptor (owner, group, DACL), for a real access check.
fn kernel_sd_full(h: &H) -> Option<Vec<u8>> {
    let info = OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
    let mut need = 0u32;
    unsafe { GetKernelObjectSecurity(h.0, info, std::ptr::null_mut(), 0, &mut need) };
    let mut buf = vec![0u8; need.max(64) as usize];
    if unsafe { GetKernelObjectSecurity(h.0, info, buf.as_mut_ptr() as PVOID, buf.len() as u32, &mut need) } == 0 {
        return None;
    }
    Some(buf)
}

fn sd_of_sddl(text: &str) -> Result<Vec<u8>, String> {
    let mut p: PVOID = std::ptr::null_mut();
    let mut len = 0u32;
    if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(text).as_ptr(), 1, &mut p, &mut len) } == 0 {
        return Err(format!("the descriptor {text} (error {})", unsafe { GetLastError() }));
    }
    let v = unsafe { std::slice::from_raw_parts(p as *const u8, len as usize) }.to_vec();
    unsafe { LocalFree(p) };
    Ok(v)
}

/// The first entry of a self-relative descriptor's DACL: (deny, inherit-only, mask, trustee SID); None when there is
/// no DACL, it is empty, or it doesn't parse.
fn first_ace(sd: &[u8]) -> Option<(bool, bool, u32, String)> {
    let u16at = |o: usize| sd.get(o..o + 2).map(|b| u16::from_le_bytes([b[0], b[1]]));
    let u32at = |o: usize| sd.get(o..o + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    if sd.first() != Some(&1) {
        return None;
    }
    let control = u16at(2)?;
    if control & 0x8000 == 0 || control & 0x4 == 0 {
        return None;
    }
    let acl = u32at(16)? as usize;
    if acl == 0 || u16at(acl + 4)? == 0 {
        return None;
    }
    let a = acl + 8;
    let ty = *sd.get(a)?;
    let flags = *sd.get(a + 1)?;
    let size = u16at(a + 2)? as usize;
    if ty > 1 || size < 16 || a + size > sd.len() {
        return None;
    }
    let mask = u32at(a + 4)?;
    let s = a + 8;
    let n = *sd.get(s + 1)? as usize;
    if *sd.get(s)? != 1 || s + 8 + 4 * n > a + size {
        return None;
    }
    let ia = sd[s + 2..s + 8].iter().fold(0u64, |x, b| x * 256 + *b as u64);
    let subs: String = (0..n).map(|i| format!("-{}", u32at(s + 8 + 4 * i).unwrap_or(0))).collect();
    Some((ty == 1, flags & 0x08 != 0, mask, format!("S-1-{ia}{subs}")))
}

/// Whether the DACL's first entry denies the group all of `mask` (an effective entry: not inherit-only). A deny first
/// wins over every allow after it, whatever groups the token holds.
fn denies_first(sd: &[u8], group: &str, mask: u32) -> bool {
    matches!(first_ace(sd), Some((true, false, m, sid)) if sid.eq_ignore_ascii_case(group) && m & mask == mask)
}

/// The SDDL text with `ace` put first in its DACL.
fn with_first(before: &str, ace: &str) -> String {
    let i = before.find("D:").map(|i| i + 2).unwrap_or(before.len());
    let flags_end = i + before[i..].chars().take_while(|c| c.is_ascii_uppercase()).count();
    format!("{}{}{}", &before[..flags_end], ace, &before[flags_end..])
}

fn valid_group(g: &str) -> bool {
    g.starts_with("S-1-5-") && g[4..].bytes().all(|c| c.is_ascii_digit() || c == b'-')
}

// ---- the devices --------------------------------------------------------------------------------------------------

pub fn stamp(group: &str) -> i32 {
    let mut code = 0;
    for n in names() {
        let (st, h) = raw_open(&format!("\\Device\\{n}"), READ_CONTROL | WRITE_DAC);
        if st < 0 {
            println!("stamp: {n}: not open (NTSTATUS 0x{:08x})", st as u32);
            continue;
        }
        let before = match kernel_sd(&h) { Ok(v) => v, Err(e) => { println!("stamp: {n}: {e}"); code = 1; continue } };
        if denies_first(&before, group, FILE_ALL) {
            println!("stamp: {n}: already {}", sddl(&before, DACL_SECURITY_INFORMATION));
            continue;
        }
        let text = sddl(&before, DACL_SECURITY_INFORMATION);
        let sd = match sd_of_sddl(&with_first(&text, &format!("(D;;FA;;;{group})"))) { Ok(v) => v, Err(e) => { println!("stamp: {n}: {e}"); code = 1; continue } };
        if unsafe { SetKernelObjectSecurity(h.0, DACL_SECURITY_INFORMATION, sd.as_ptr() as PVOID) } == 0 {
            println!("stamp: {n}: setting it (error {})", unsafe { GetLastError() });
            code = 1;
            continue;
        }
        println!("stamp: {n}: {text} -> {}", kernel_sd(&h).map(|v| sddl(&v, DACL_SECURITY_INFORMATION)).unwrap_or_default());
    }
    code
}

// ---- the devices' class -------------------------------------------------------------------------------------------
// The class's `Properties` key holds the descriptor the system gives a device of the class when it is made. Windows
// puts the driver's own default there (WinFsp's code never writes the key: its GUID is only passed to
// IoCreateDeviceSecure); only SYSTEM may write it (run 46922701060: error 5 for an elevated administrator), so setup
// writes it from a SYSTEM task. Setup changes only WinFsp's own default (or a value absent): anything else there is left
// as it is and the computer gets no mount. What was there is recorded first, in a file only SYSTEM and administrators
// write, and `--unstamp-class` puts exactly that back.

/// WinFsp's own device descriptor (FSP_FSCTL_DEVICE_SDDL) as Windows stores it in the class's Properties key.
const WINFSP_DEFAULT: &str = "O:SYG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;WD)";
const WINFSP_DEFAULT_DACL: &str = "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;WD)";
const ALL: u32 = OWNER_SECURITY_INFORMATION | 2 | DACL_SECURITY_INFORMATION;

/// The class value as the registry holds it now: Ok(None) only when it is truly ABSENT (the key or the value not
/// there); Err(<error>) when it can't be read (an account that may not read it would otherwise take WinFsp's own
/// value for none, and a record of "none" would make remove delete it: run 46969416498's admin read).
fn class_read() -> Result<Option<Vec<u8>>, i32> {
    let mut len = 0u32;
    let r = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, wide(CLASS_KEY).as_ptr(), wide("Security").as_ptr(), RRF_RT_REG_BINARY, std::ptr::null_mut(), std::ptr::null_mut(), &mut len) };
    if r == 2 {
        return Ok(None);
    }
    if r != 0 || len == 0 || len > 64 * 1024 {
        return Err(if r != 0 { r } else { -1 });
    }
    let mut buf = vec![0u8; len as usize];
    let r = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, wide(CLASS_KEY).as_ptr(), wide("Security").as_ptr(), RRF_RT_REG_BINARY, std::ptr::null_mut(), buf.as_mut_ptr() as PVOID, &mut len) };
    if r != 0 {
        return Err(r);
    }
    buf.truncate(len as usize);
    Ok(Some(buf))
}

/// For display and comparison where an unread value is simply not shown.
fn class_sd() -> Option<Vec<u8>> {
    class_read().ok().flatten()
}

/// What the value is: "absent", "winfsp" (WinFsp's own default), "ours" (that default with the group's deny first)
/// or "other" (anything else: never changed).
fn class_kind(v: &Option<Vec<u8>>, group: &str) -> &'static str {
    let Some(b) = v else { return "absent" };
    let dacl = sddl(b, DACL_SECURITY_INFORMATION);
    if dacl == WINFSP_DEFAULT_DACL {
        return "winfsp";
    }
    let ours = with_first(WINFSP_DEFAULT_DACL, &format!("(D;;FA;;;{group})"));
    if valid_group(group) && denies_first(b, group, FILE_ALL) && dacl.eq_ignore_ascii_case(&ours) {
        return "ours";
    }
    "other"
}

fn set_class(bytes: Option<&[u8]>) -> i32 {
    match bytes {
        None => unsafe { RegDeleteKeyValueW(HKEY_LOCAL_MACHINE, wide(CLASS_KEY).as_ptr(), wide("Security").as_ptr()) },
        Some(b) => {
            let mut key: HANDLE = std::ptr::null_mut();
            let mut disp = 0u32;
            let r = unsafe { RegCreateKeyExW(HKEY_LOCAL_MACHINE, wide(CLASS_KEY).as_ptr(), 0, std::ptr::null_mut(), 0, KEY_SET_VALUE | KEY_WOW64_64KEY, std::ptr::null_mut(), &mut key, &mut disp) };
            if r != 0 {
                return r;
            }
            let r = unsafe { RegSetValueExW(key, wide("Security").as_ptr(), 0, REG_BINARY, b.as_ptr(), b.len() as u32) };
            unsafe { RegCloseKey(key) };
            r
        }
    }
}

fn show(v: &Option<Vec<u8>>) -> String {
    match v {
        None => "absent".into(),
        Some(b) => format!("{} (b64 {})", sddl(b, ALL), crate::json::b64_encode(b)),
    }
}

/// `--class-get [--group <SID>] [--status <file>]`: the value, its kind, and (for the engine, from the SYSTEM task)
/// the kind written to a status file the person reads.
pub fn class_get(group: &str, status: Option<&str>) -> i32 {
    let v = match class_read() {
        Ok(v) => v,
        Err(e) => {
            println!("class: UNREADABLE by this account (error {e})");
            return 3;
        }
    };
    let kind = class_kind(&v, group);
    println!("class: {kind} {}", show(&v));
    if let Some(f) = status {
        if std::fs::write(f, format!("{kind}\n")).is_err() {
            println!("class: the status file couldn't be written");
            return 1;
        }
    }
    if kind == "ours" { 0 } else { 3 }
}

/// `--stamp-class <group SID> --record <file>` (SYSTEM): what is there recorded, then the group's deny put first.
pub fn stamp_class(group: &str, record: &str) -> i32 {
    if !valid_group(group) {
        println!("stamp-class: {group} isn't a SID");
        return 1;
    }
    let cur = match class_read() {
        Ok(v) => v,
        Err(e) => {
            println!("stamp-class: REFUSED: the value can't be read by this account (error {e}); nothing recorded or changed");
            return 7;
        }
    };
    let kind = class_kind(&cur, group);
    println!("stamp-class: found {kind} {}", show(&cur));
    match kind {
        "ours" => {
            let have = std::fs::read_to_string(record).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok());
            if have.is_none() {
                println!("stamp-class: ours, but the record of what was there before is missing: remove can't put it back");
                return 6;
            }
            println!("stamp-class: already in place");
            return 0;
        }
        "other" => {
            println!("stamp-class: REFUSED: the value is neither WinFsp's own nor ours (another product or an administrator set it); nothing changed");
            return 4;
        }
        _ => {}
    }
    let base = cur.as_ref().map(|b| sddl(b, ALL)).unwrap_or_else(|| WINFSP_DEFAULT.to_string());
    let new = match sd_of_sddl(&with_first(&base, &format!("(D;;FA;;;{group})"))) { Ok(v) => v, Err(e) => { println!("stamp-class: {e}"); return 1 } };
    let rec = serde_json::json!({ "group": group, "previous": cur.as_ref().map(|b| crate::json::b64_encode(b)), "after": crate::json::b64_encode(&new) });
    if std::fs::write(record, rec.to_string()).is_err() {
        println!("stamp-class: the record couldn't be written; nothing changed");
        return 1;
    }
    let r = set_class(Some(&new));
    if r != 0 {
        println!("stamp-class: writing it (error {r})");
        return 1;
    }
    let back = class_sd();
    println!("stamp-class: now {} {}", class_kind(&back, group), show(&back));
    if back.as_deref() == Some(&new[..]) { 0 } else { 1 }
}

/// `--unstamp-class --record <file>` (SYSTEM, `sandbox remove`): the value put back exactly as it was before setup,
/// when it is still exactly what setup wrote; anything else is left as it is.
pub fn unstamp_class(record: &str) -> i32 {
    let Some(rec) = std::fs::read_to_string(record).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()) else {
        println!("unstamp-class: no record; nothing changed");
        return 1;
    };
    let dec = |k: &str| rec.get(k).and_then(|v| v.as_str()).and_then(|t| crate::json::b64_decode(t).ok());
    let previous = dec("previous");
    let after = dec("after");
    let cur = match class_read() {
        Ok(v) => v,
        Err(e) => {
            println!("unstamp-class: the value can't be read by this account (error {e}); nothing changed");
            return 7;
        }
    };
    if cur == previous {
        println!("unstamp-class: already as it was before setup: {}", show(&cur));
        return 0;
    }
    if after.is_none() || cur != after {
        println!("unstamp-class: changed since setup ({}); left as it is", show(&cur));
        return 5;
    }
    let r = set_class(previous.as_deref());
    if r != 0 {
        println!("unstamp-class: putting it back (error {r})");
        return 1;
    }
    let back = class_sd();
    println!("unstamp-class: back byte for byte: {} ({})", back == previous, show(&back));
    if back == previous { 0 } else { 1 }
}

// ---- the driver's service -----------------------------------------------------------------------------------------

struct Sc(HANDLE);
impl Drop for Sc {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CloseServiceHandle(self.0) };
        }
    }
}

fn open_service(name: &str, access: u32) -> Result<Sc, u32> {
    let scm = Sc(unsafe { OpenSCManagerW(std::ptr::null(), std::ptr::null(), SC_MANAGER_CONNECT) });
    if scm.0.is_null() {
        return Err(unsafe { GetLastError() });
    }
    let s = unsafe { OpenServiceW(scm.0, wide(name).as_ptr(), access) };
    if s.is_null() {
        return Err(unsafe { GetLastError() });
    }
    Ok(Sc(s))
}

fn service_sd_full(svc: &Sc) -> Option<Vec<u8>> {
    let info = OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
    let mut need = 0u32;
    unsafe { QueryServiceObjectSecurity(svc.0, info, std::ptr::null_mut(), 0, &mut need) };
    let mut buf = vec![0u8; need.max(64) as usize];
    if unsafe { QueryServiceObjectSecurity(svc.0, info, buf.as_mut_ptr() as PVOID, buf.len() as u32, &mut need) } == 0 {
        return None;
    }
    Some(buf)
}

fn service_sd(svc: &Sc) -> Result<Vec<u8>, String> {
    let mut need = 0u32;
    unsafe { QueryServiceObjectSecurity(svc.0, DACL_SECURITY_INFORMATION, std::ptr::null_mut(), 0, &mut need) };
    let mut buf = vec![0u8; need.max(64) as usize];
    if unsafe { QueryServiceObjectSecurity(svc.0, DACL_SECURITY_INFORMATION, buf.as_mut_ptr() as PVOID, buf.len() as u32, &mut need) } == 0 {
        return Err(format!("reading its descriptor (error {})", unsafe { GetLastError() }));
    }
    Ok(buf)
}

pub fn stamp_service(group: &str) -> i32 {
    let mut code = 0;
    let mut seen = 0;
    for n in service_names() {
        let svc = match open_service(&n, READ_CONTROL | WRITE_DAC) {
            Ok(s) => s,
            Err(ERROR_SERVICE_DOES_NOT_EXIST) => continue,
            Err(e) => { println!("stamp-service: {n}: not open (error {e})"); code = 1; continue }
        };
        seen += 1;
        let before = match service_sd(&svc) { Ok(v) => v, Err(e) => { println!("stamp-service: {n}: {e}"); code = 1; continue } };
        let text = sddl(&before, DACL_SECURITY_INFORMATION);
        if denies_first(&before, group, SERVICE_ALL) {
            println!("stamp-service: {n}: already {text}");
            continue;
        }
        // Every right a service has, START and CHANGE_CONFIG and WRITE_DAC among them.
        let sd = match sd_of_sddl(&with_first(&text, &format!("(D;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;{group})"))) { Ok(v) => v, Err(e) => { println!("stamp-service: {n}: {e}"); code = 1; continue } };
        if unsafe { SetServiceObjectSecurity(svc.0, DACL_SECURITY_INFORMATION, sd.as_ptr() as PVOID) } == 0 {
            println!("stamp-service: {n}: setting it (error {})", unsafe { GetLastError() });
            code = 1;
            continue;
        }
        println!("stamp-service: {n}: {text} -> {}", service_sd(&svc).map(|v| sddl(&v, DACL_SECURITY_INFORMATION)).unwrap_or_default());
    }
    if seen == 0 {
        println!("stamp-service: no WinFsp driver service");
        code = 1;
    }
    code
}

/// The repair task's job (SYSTEM): the driver loaded if it isn't, then the devices stamped, then the check.
pub fn load_stamp(group: &str) -> i32 {
    for n in service_names() {
        match open_service(&n, SERVICE_START | SERVICE_QUERY_STATUS) {
            Ok(svc) => {
                let ok = unsafe { StartServiceW(svc.0, 0, std::ptr::null()) } != 0;
                let e = if ok { 0 } else { unsafe { GetLastError() } };
                println!("load-stamp: {n}: {}", if ok { "loaded".to_string() } else if e == ERROR_SERVICE_ALREADY_RUNNING { "already loaded".to_string() } else { format!("not loaded (error {e})") });
            }
            Err(ERROR_SERVICE_DOES_NOT_EXIST) => {}
            Err(e) => println!("load-stamp: {n}: not open (error {e})"),
        }
    }
    let t = std::time::Instant::now();
    for _ in 0..50 {
        if raw_open("\\Device\\WinFsp.Disk", READ_CONTROL).0 >= 0 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let s = stamp(group);
    println!("load-stamp: the devices stamped {} ms after the load returned", t.elapsed().as_millis());
    let c = check(group, false, &[]);
    if s != 0 { s } else { c }
}

// ---- the check ----------------------------------------------------------------------------------------------------

/// Loads the driver as this account (the person may: WinFsp's service admits Everyone to START but for the group).
fn load_as_me() -> String {
    let mut said = Vec::new();
    for n in service_names() {
        match open_service(&n, SERVICE_START) {
            Ok(svc) => {
                let ok = unsafe { StartServiceW(svc.0, 0, std::ptr::null()) } != 0;
                let e = if ok { 0 } else { unsafe { GetLastError() } };
                said.push(format!("{n}: {}", if ok { "loaded".into() } else if e == ERROR_SERVICE_ALREADY_RUNNING { "already loaded".into() } else { format!("error {e}") }));
            }
            Err(ERROR_SERVICE_DOES_NOT_EXIST) => {}
            Err(e) => said.push(format!("{n}: open (error {e})")),
        }
    }
    for _ in 0..50 {
        if raw_open("\\Device\\WinFsp.Disk", READ_CONTROL).0 != STATUS_OBJECT_NAME_NOT_FOUND {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    said.join("; ")
}

// ---- what a pool account's token may do ----------------------------------------------------------------------------
// The check is EFFECTIVE: not whose value is set, but whether a token a sandbox account holds is granted a right. Such a
// token holds the account's own SID and logon SID (named nowhere else), the sandbox group, and the well-known groups any
// local standard logon may carry; every one of those is in `pool_sids`. Entries are taken in order, as Windows does: a
// right a deny reaches first is denied, a right an allow reaches first is granted.

fn pool_sids(group: &str) -> Vec<String> {
    let mut v: Vec<String> = ["S-1-1-0", "S-1-2-0", "S-1-2-1", "S-1-5-1", "S-1-5-2", "S-1-5-3", "S-1-5-4", "S-1-5-6", "S-1-5-11", "S-1-5-13", "S-1-5-14", "S-1-5-15", "S-1-5-113", "S-1-5-32-545", "S-1-5-32-546", "S-1-5-32-555", "S-1-5-32-559"]
        .iter()
        .map(|x| x.to_string())
        .collect();
    v.push(group.to_string());
    v
}

/// Every allow and deny entry of a self-relative descriptor's DACL, in order: (deny, inherit-only, mask, SID). None: no
/// DACL (everyone is granted everything) or it doesn't parse.
fn aces(sd: &[u8]) -> Option<Vec<(bool, bool, u32, String)>> {
    let u16at = |o: usize| sd.get(o..o + 2).map(|b| u16::from_le_bytes([b[0], b[1]]));
    let u32at = |o: usize| sd.get(o..o + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    if sd.first() != Some(&1) {
        return None;
    }
    let control = u16at(2)?;
    if control & 0x8000 == 0 || control & 0x4 == 0 {
        return None;
    }
    let acl = u32at(16)? as usize;
    if acl == 0 {
        return None;
    }
    let count = u16at(acl + 4)? as usize;
    let mut out = Vec::new();
    let mut a = acl + 8;
    for _ in 0..count {
        let ty = *sd.get(a)?;
        let flags = *sd.get(a + 1)?;
        let size = u16at(a + 2)? as usize;
        if size < 8 || a + size > sd.len() {
            return None;
        }
        if ty <= 1 {
            let mask = u32at(a + 4)?;
            let s = a + 8;
            let n = *sd.get(s + 1)? as usize;
            if *sd.get(s)? != 1 || s + 8 + 4 * n > a + size {
                return None;
            }
            let ia = sd[s + 2..s + 8].iter().fold(0u64, |x, b| x * 256 + *b as u64);
            let subs: String = (0..n).map(|i| format!("-{}", u32at(s + 8 + 4 * i).unwrap_or(0))).collect();
            out.push((ty == 1, flags & 0x08 != 0, mask, format!("S-1-{ia}{subs}")));
        } else {
            // A callback, conditional, object or any other entry: Windows may grant by it; it isn't judged here, so the
            // whole list is unknown and the caller fails closed.
            return None;
        }
        a += size;
    }
    Some(out)
}

/// The generic rights in a mask, in specific terms (`files`: a file or device; else a service or a launcher class).
fn mapped(mask: u32, files: bool) -> u32 {
    let (r, w, x, a) = if files { (0x120089, 0x120116, 0x1200a0, 0x1F01FF) } else { (0x2008D, 0x20002, 0x20170, 0xF01FF) };
    let mut m = mask & 0x0FFF_FFFF;
    if mask & 0x8000_0000 != 0 { m |= r; }
    if mask & 0x4000_0000 != 0 { m |= w; }
    if mask & 0x2000_0000 != 0 { m |= x; }
    if mask & 0x1000_0000 != 0 { m |= a; }
    m
}

/// The rights a token holding `sids` is granted (None: unknown: no DACL, or one that doesn't parse).
fn granted(sd: &[u8], sids: &[String], files: bool) -> Option<u32> {
    let list = aces(sd)?;
    let (mut allowed, mut denied) = (0u32, 0u32);
    for (deny, inherit_only, mask, sid) in list {
        if inherit_only || !sids.iter().any(|x| x.eq_ignore_ascii_case(&sid)) {
            continue;
        }
        let m = mapped(mask, files);
        if deny { denied |= m & !allowed; } else { allowed |= m & !denied; }
    }
    Some(allowed)
}

/// The rights a REAL access check gives the account `sid` on a full self-relative descriptor (owner, group, DACL):
/// Authz builds the account's context from its SID (every group it is in, whether or not it is logged on), so an allow
/// for any of its groups counts. None: the check couldn't be made (the caller fails closed).
fn authz_granted(sd: &[u8], sid: &str) -> Option<u32> {
    let mut psid: PVOID = std::ptr::null_mut();
    if unsafe { ConvertStringSidToSidW(wide(sid).as_ptr(), &mut psid) } == 0 {
        return None;
    }
    let mut rm: HANDLE = std::ptr::null_mut();
    let mut ctx: HANDLE = std::ptr::null_mut();
    let mut out = None;
    unsafe {
        if AuthzInitializeResourceManager(AUTHZ_RM_FLAG_NO_AUDIT, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null(), &mut rm) != 0 {
            if AuthzInitializeContextFromSid(0, psid, rm, std::ptr::null_mut(), 0, std::ptr::null_mut(), &mut ctx) != 0 {
                let mut req = AuthzRequest { desired: MAXIMUM_ALLOWED, principal_self: std::ptr::null_mut(), object_types: std::ptr::null_mut(), object_types_len: 0, optional: std::ptr::null_mut() };
                let (mut granted, mut sacl, mut err) = (0u32, 0u32, 0u32);
                let mut reply = AuthzReply { results: 1, granted: &mut granted, sacl: &mut sacl, error: &mut err };
                let mut copy = sd.to_vec();
                if AuthzAccessCheck(0, ctx, &mut req, std::ptr::null_mut(), copy.as_mut_ptr() as PVOID, std::ptr::null_mut(), 0, &mut reply, std::ptr::null_mut()) != 0 {
                    out = Some(if err == 0 { granted } else { 0 });
                }
                AuthzFreeContext(ctx);
            }
            AuthzFreeResourceManager(rm);
        }
        LocalFree(psid);
    }
    out
}

/// A descriptor with an owner and a group (Authz needs both): an SDDL without them gets SYSTEM's.
fn with_owner(text: &str) -> String {
    let mut t = text.to_string();
    if !t.contains("G:") {
        t = format!("G:SY{t}");
    }
    if !t.starts_with("O:") {
        t = format!("O:SY{t}");
    }
    t
}

/// WinFsp's launcher services: (name, who it runs as, its access list as text, the start right granted to a sandbox
/// account). A service that runs as its CALLER (`RunAs` "."): its volume is made with the caller's token, which the
/// devices refuse; one that runs as SYSTEM or another account would make it with that account's.
fn launcher_classes(sids: &[String], members: &[String]) -> Vec<(String, String, String, bool)> {
    let mut out = Vec::new();
    let mut key: HANDLE = std::ptr::null_mut();
    if unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, wide("SOFTWARE\\WinFsp\\Services").as_ptr(), 0, KEY_READ | KEY_WOW64_32KEY, &mut key) } != 0 {
        return out;
    }
    for i in 0..1024u32 {
        let mut name = vec![0u16; 256];
        let mut len = name.len() as u32;
        if unsafe { RegEnumKeyExW(key, i, name.as_mut_ptr(), &mut len, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) } != 0 {
            break;
        }
        let n = String::from_utf16_lossy(&name[..len as usize]);
        let sub = format!("SOFTWARE\\WinFsp\\Services\\{n}");
        let get = |v: &str| -> Option<String> {
            let mut buf = vec![0u16; 4096];
            let mut l = (buf.len() * 2) as u32;
            let r = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, wide(&sub).as_ptr(), wide(v).as_ptr(), RRF_RT_REG_SZ | RRF_SUBKEY_WOW6432KEY, std::ptr::null_mut(), buf.as_mut_ptr() as PVOID, &mut l) };
            if r == 0 { Some(from_wide(buf.as_ptr())) } else { None }
        };
        let run_as = get("RunAs").unwrap_or_default();
        let security = get("Security");
        // No Security value: the launcher's own default admits everyone (judged as such).
        let start = match &security {
            None => true,
            Some(t) => match (sd_of_sddl(t), sd_of_sddl(&with_owner(t))) {
                (Ok(b), Ok(full)) => {
                    let walk = granted(&b, sids, false).map(|g| g & 0x10 != 0).unwrap_or(true);
                    // And each sandbox account's real access check (every group it is in).
                    walk || members.iter().any(|m| authz_granted(&full, m).map(|g| g & 0x10 != 0).unwrap_or(true))
                }
                _ => true,
            },
        };
        out.push((n, if run_as.is_empty() { "SYSTEM".into() } else { run_as }, security.unwrap_or_else(|| "(none)".into()), start));
    }
    unsafe { RegCloseKey(key) };
    out
}

/// The local groups an account is in (names, nested ones included); None when they can't be read.
fn local_groups(account: &str) -> Option<Vec<String>> {
    let mut buf: *mut u8 = std::ptr::null_mut();
    let (mut read, mut total) = (0u32, 0u32);
    let r = unsafe { NetUserGetLocalGroups(std::ptr::null(), wide(account).as_ptr(), 0, LG_INCLUDE_INDIRECT, &mut buf, u32::MAX, &mut read, &mut total) };
    if r != 0 || buf.is_null() {
        return None;
    }
    let names = (0..read as usize).map(|i| from_wide(unsafe { std::ptr::read_unaligned((buf as *const *const u16).add(i)) })).collect();
    unsafe { NetApiBufferFree(buf as PVOID) };
    Some(names)
}

/// `--check-devices <group SID> [--load] [--member <account>:<SID> ...]`: the engine's check (the person, unelevated).
/// SAFE when, for the token of every sandbox account (`--member`: each one's own SID, the sandbox group, and the
/// well-known groups a local standard logon may carry; with no member named, the group and those groups): no right is
/// granted on either loaded control device, WinFsp's driver service may not be started, reconfigured or re-permissioned,
/// and WinFsp's launcher may not be asked to start a file system that runs as anyone but its caller. Every member must
/// also really be in the sandbox group (the denies name the group: an account outside it is denied nothing). Any access
/// entry that isn't a plain allow or deny makes the list unjudged, and that fails closed. WinFsp is present when a WinFsp
/// driver service is registered or a control device is loaded (not by its install folder or its install record). With
/// `--load` the driver is loaded first (as the person) when it isn't, so what is judged is the devices as a load makes
/// them now. A second line says whether live folders can work: whether the person may make a volume.
pub fn check(group: &str, load: bool, members: &[(String, String)]) -> i32 {
    if !valid_group(group) {
        println!("check: {group} isn't a SID: FAILS CLOSED");
        return 3;
    }
    let absent = || names().iter().all(|n| raw_open(&format!("\\Device\\{n}"), READ_CONTROL).0 == STATUS_OBJECT_NAME_NOT_FOUND);
    let services_here = service_names().into_iter().filter(|n| open_service(n, READ_CONTROL).is_ok() || matches!(open_service(n, READ_CONTROL), Err(e) if e != ERROR_SERVICE_DOES_NOT_EXIST)).count();
    if services_here == 0 && absent() {
        println!("check: live folders: not possible (WinFsp isn't installed)");
        println!("check: SAFE (WinFsp isn't on this computer: no driver service, no control device)");
        return 0;
    }
    let mut why: Vec<String> = Vec::new();
    // The tokens judged: one per sandbox account.
    let mut tokens: Vec<(String, Vec<String>)> = Vec::new();
    if members.is_empty() {
        tokens.push(("the sandbox group".into(), pool_sids(group)));
    }
    for (name, sid) in members {
        let mut t = pool_sids(group);
        t.push(sid.clone());
        match local_groups(name) {
            Some(g) if g.iter().any(|x| x.eq_ignore_ascii_case(SANDBOX_GROUP)) => println!("check: member {name}: in the sandbox group"),
            Some(g) => { println!("check: member {name}: NOT IN THE SANDBOX GROUP (its groups: {})", g.join(", ")); why.push(format!("the sandbox account {name} isn't in the sandbox group, so nothing denies it")); }
            None => { println!("check: member {name}: its groups can't be read"); why.push(format!("the sandbox account {name}'s groups can't be read")); }
        }
        tokens.push((name.clone(), t));
    }
    let member_sids: Vec<String> = members.iter().map(|(_, s)| s.clone()).collect();
    // The most any of them is granted (None: a list that can't be judged): the walk over each token's SIDs, and each
    // account's REAL access check on the whole descriptor (`full`: owner, group, DACL), which counts every group it is in.
    let worst = |sd: &[u8], full: Option<&[u8]>, files: bool| -> Option<u32> {
        let mut g = tokens.iter().map(|(_, t)| granted(sd, t, files)).try_fold(0u32, |acc, g| g.map(|g| acc | g))?;
        for m in &member_sids {
            g |= authz_granted(full?, m)?;
        }
        Some(g)
    };
    // The driver's service.
    let mut services = 0;
    for n in service_names() {
        match open_service(&n, READ_CONTROL) {
            Ok(svc) => {
                services += 1;
                let full = service_sd_full(&svc);
                match service_sd(&svc).ok().and_then(|v| worst(&v, full.as_deref(), false).map(|g| (g, v))) {
                    Some((g, v)) => {
                        let bad = g & (SERVICE_START | 0x2 | 0x10000 | 0x40000 | 0x80000);
                        println!("check: service {n}: {} {}", if bad == 0 { "the sandbox accounts may not start or change it" } else { "THE SANDBOX ACCOUNTS MAY START OR CHANGE IT" }, sddl(&v, DACL_SECURITY_INFORMATION));
                        if bad != 0 { why.push(format!("the sandbox accounts may start or change WinFsp's driver ({n})")); }
                    }
                    None => { println!("check: service {n}: its descriptor can't be judged"); why.push(format!("WinFsp's driver service {n} can't be judged")); }
                }
            }
            Err(ERROR_SERVICE_DOES_NOT_EXIST) => {}
            Err(e) => { println!("check: service {n}: can't be read (error {e})"); why.push(format!("WinFsp's driver service {n} can't be read")); }
        }
    }
    if services == 0 {
        println!("check: no WinFsp driver service is registered, but a control device is loaded");
    }
    // The devices, loaded first when asked.
    if load && absent() {
        println!("check: not loaded: {}", load_as_me());
    }
    let mut loaded = 0;
    for n in names() {
        let (st, h) = raw_open(&format!("\\Device\\{n}"), READ_CONTROL);
        if st == STATUS_OBJECT_NAME_NOT_FOUND || st == STATUS_OBJECT_PATH_NOT_FOUND {
            continue;
        }
        loaded += 1;
        if st < 0 {
            println!("check: device {n}: can't be read (NTSTATUS 0x{:08x})", st as u32);
            why.push(format!("WinFsp's device {n} can't be read"));
            continue;
        }
        let full = kernel_sd_full(&h);
        match kernel_sd(&h).ok().and_then(|v| worst(&v, full.as_deref(), true).map(|g| (g, v))) {
            Some((0, v)) => println!("check: device {n}: the sandbox accounts are granted nothing {}", sddl(&v, DACL_SECURITY_INFORMATION)),
            Some((g, v)) => { println!("check: device {n}: THE SANDBOX ACCOUNTS ARE GRANTED 0x{g:x} {}", sddl(&v, DACL_SECURITY_INFORMATION)); why.push(format!("the sandbox accounts may open WinFsp's device {n}")); }
            None => { println!("check: device {n}: its descriptor can't be judged (an entry that isn't a plain allow or deny) {}", kernel_sd(&h).map(|v| sddl(&v, DACL_SECURITY_INFORMATION)).unwrap_or_default()); why.push(format!("WinFsp's device {n} has an access list that can't be judged")); }
        }
    }
    if loaded == 0 {
        println!("check: the control devices aren't loaded (and the sandbox accounts may not load them: judged above)");
    }
    // WinFsp's launcher, for every token.
    let mut seen: Vec<String> = Vec::new();
    for (_, t) in &tokens {
        for (n, run_as, sec, start) in launcher_classes(t, &member_sids) {
            if seen.contains(&n) && !start {
                continue;
            }
            let bad = start && run_as != ".";
            if !seen.contains(&n) {
                println!("check: launcher service {n}: runs as {run_as}; {} {sec}", if bad { "THE SANDBOX ACCOUNTS MAY START IT" } else if start { "the sandbox accounts may start it, as themselves" } else { "the sandbox accounts may not start it" });
                seen.push(n.clone());
            }
            if bad && !why.iter().any(|w| w.contains(&format!("\"{n}\""))) { why.push(format!("the sandbox accounts may have WinFsp's launcher start \"{n}\", which runs as {run_as}")); }
        }
    }
    // Live folders: whether the person may make a volume.
    let person = names().iter().take(1).map(|n| raw_open(&format!("\\Device\\{n}"), SYNCHRONIZE | FILE_READ_ATTRIBUTES).0).next().unwrap_or(STATUS_OBJECT_NAME_NOT_FOUND);
    println!("check: live folders: {}", match person {
        s if s >= 0 => "possible (this account may make a WinFsp volume)".to_string(),
        s if s == STATUS_OBJECT_NAME_NOT_FOUND => "not possible now (WinFsp's driver isn't loaded and this account couldn't load it)".to_string(),
        s => format!("not possible (this account may not make a WinFsp volume: NTSTATUS 0x{:08x})", s as u32),
    });
    if why.is_empty() {
        println!("check: SAFE (the sandbox accounts can't make a WinFsp volume or load WinFsp's driver)");
        0
    } else {
        println!("check: FAILS CLOSED: {}", why.join("; "));
        3
    }
}

/// `--race <seconds>`: a pool command's raw opens for a new volume, as fast as it can, while something else loads the
/// driver: whether ANY open made a volume, and how long after the devices first appeared the first refusal came.
/// Times are wall-clock milliseconds, so a row can set them against the load's own.
pub fn race(secs: u64) -> i32 {
    let now = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let mut paths = Vec::new();
    for n in ["WinFsp.Disk", "WinFsp.Net"] {
        let mut p = volume_params(super::irp_timeout_ms(super::HELPER_MS));
        if n == "WinFsp.Net" {
            p.wstr(VP_PREFIX, 192, "\\wmrace\\share");
        }
        let mut path = format!("\\Device\\{n}\\VolumeParams=");
        for b in p.0.iter() {
            path.push(char::from_u32(0xF000 | *b as u32).unwrap());
        }
        paths.push(path);
    }
    let start = now();
    let (mut absent, mut refused, mut made, mut other) = (0u64, 0u64, 0u64, 0u64);
    let (mut seen, mut first_refused, mut last_made): (Option<u128>, Option<u128>, Option<u128>) = (None, None, None);
    println!("race: start {start}");
    while now() < start + secs as u128 * 1000 {
        for p in &paths {
            let (st, h) = raw_open(p, SYNCHRONIZE | FILE_READ_ATTRIBUTES);
            let t = now();
            if st == STATUS_OBJECT_NAME_NOT_FOUND || st == STATUS_OBJECT_PATH_NOT_FOUND {
                absent += 1;
                continue;
            }
            seen.get_or_insert(t);
            if st == STATUS_ACCESS_DENIED {
                refused += 1;
                first_refused.get_or_insert(t);
            } else if st >= 0 {
                // One volume made is the answer: stop at once (making and dropping volumes without end, network ones
                // above all, starves the machine: run 46934865814's runner stopped answering).
                made += 1;
                last_made = Some(t);
                drop(h);
                break;
            } else {
                other += 1;
            }
            drop(h);
        }
        if made > 0 {
            break;
        }
        std::thread::yield_now();
    }
    println!("race: opens absent={absent} refused={refused} made={made} other={other}; devices first seen {}; first refused {}",
        seen.map(|t| t.to_string()).unwrap_or("never".into()), first_refused.map(|t| t.to_string()).unwrap_or("never".into()));
    match (seen, made) {
        (None, _) => println!("race: the devices never appeared"),
        (Some(_), 0) => println!("race: WINDOW NONE: no open made a volume; stamped from the first moment (the first open after the load was refused: {})", first_refused == seen),
        (Some(s), _) => println!("race: WINDOW: an open made a volume {} ms after the devices first appeared (the racer stopped there)", last_made.unwrap_or(s).saturating_sub(s)),
    }
    0
}

/// What WinFsp's DLL does (an open of `\Device\<control>\VolumeParams=<params>` makes a volume), with no access asked,
/// and with what CreateFileW asks for an overlapped open with access 0 (SYNCHRONIZE and FILE_READ_ATTRIBUTES).
pub fn probe_raw() -> i32 {
    for n in names() {
        let mut p = volume_params(super::irp_timeout_ms(super::HELPER_MS));
        if n.to_ascii_lowercase().starts_with("winfsp.net") {
            p.wstr(VP_PREFIX, 192, "\\wmraw\\share");
        }
        let mut path = format!("\\Device\\{n}\\VolumeParams=");
        for b in p.0.iter() {
            path.push(char::from_u32(0xF000 | *b as u32).unwrap());
        }
        for (label, access) in [("access 0", 0u32), ("SYNCHRONIZE|FILE_READ_ATTRIBUTES", SYNCHRONIZE | FILE_READ_ATTRIBUTES)] {
            let (st, h) = raw_open(&path, access);
            println!("probe-raw: {n} ({label}): NTSTATUS 0x{:08x}{}", st as u32, if st >= 0 { " (a volume was made)" } else { "" });
            drop(h);
        }
    }
    0
}

/// `--start-service`: whether this account may load the driver itself (StartService on each WinFsp driver service).
pub fn probe_start() -> i32 {
    for n in service_names() {
        match open_service(&n, SERVICE_START) {
            Ok(svc) => {
                let ok = unsafe { StartServiceW(svc.0, 0, std::ptr::null()) } != 0;
                let e = if ok { 0 } else { unsafe { GetLastError() } };
                println!("probe-start: {n}: {}", if ok { "STARTED".to_string() } else { format!("error {e}") });
            }
            Err(ERROR_SERVICE_DOES_NOT_EXIST) => {}
            Err(e) => println!("probe-start: {n}: open refused (error {e})"),
        }
    }
    0
}
