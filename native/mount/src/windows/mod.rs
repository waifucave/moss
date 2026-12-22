//! The Windows helper (lane WM's prototype; not wired into the engine): another computer's folder as a WinFsp volume
//! at `<scratch>\home\<Computer>`, served by this process, which runs as the PERSON's account (the engine's), never as
//! a pool account.
//!
//!   moss-mount --mount <scratch>\home\<Computer> --expect <serial>:<file id>,<serial>:<file id> [--trace]   (token on stdin)
//!   moss-mount --probe-create                    (prints whether this account may create a WinFsp volume; CI rows)
//!
//! THE POINT, by handle (the security review's change 3): the scratch folder is opened with no link followed, then
//! `home` RELATIVE to it, likewise; each must be a plain folder (no reparse point), owned by this account, and the very
//! one `--expect` names (volume serial and file id). `home` stays open with no delete sharing for the mount's life, so
//! it can't be renamed or removed under the mount. The point is then CREATED relative to `home` (it must not exist),
//! with a protected DACL of its own and delete-on-close, and made a junction to this helper's volume by the helper
//! itself; the junction is read back before the mount counts. When the helper ends, for any reason, the handle closes
//! and the junction goes.
//!
//! THE LINK: stdin and stdout (link.rs). The engine says which leases may open (`mount.callers`); the helper answers
//! `mount.callersApplied` once the new set and descriptor are in force.
mod devices;
mod ffi;
mod fs;
mod iotrace;
mod kept;
mod link;
mod readahead;

use crate::json::{n, obj, s, Get};
use ffi::*;
use fs::{State, STATE};
use std::sync::atomic::AtomicU64;
use std::sync::{mpsc, RwLock};
use std::time::Duration;

/// The deadline until the hello names one (and when it names none).
const HELPER_MS: u64 = 2000;
/// Added to the hello's `deadlineMs`: the engine answers within its deadline, and its answer still has the way back.
const DEADLINE_SLACK_MS: u64 = 500;

/// The volume's IrpTimeout for a deadline (ms): long enough for a read or write of several pieces, each up to the
/// deadline, within WinFsp's range (1 to 10 minutes).
fn irp_timeout_ms(deadline_ms: u64) -> u64 {
    deadline_ms.saturating_mul(10).saturating_add(60_000).clamp(60_000, 600_000)
}

struct Args {
    mount: String,
    expect: Vec<(u32, u64)>,
    /// `--clear-leftover`: remove a point a helper that died left, instead of mounting.
    clear: bool,
    /// `--trace` (the acceptance's measurement, as the Linux helper takes it): a line per kernel request of a file's
    /// first few and one per file handle as it closes, sizes and times only (iotrace.rs).
    trace: bool,
}

fn args() -> Result<Option<Args>, String> {
    let mut a = std::env::args().skip(1);
    let (mut mount, mut expect, mut clear, mut trace) = (None, None, false, false);
    while let Some(x) = a.next() {
        match x.as_str() {
            "--mount" => mount = a.next(),
            "--expect" => expect = a.next(),
            "--probe-create" => return Ok(None),
            "--probe-hold" => {}
            "--clear-leftover" => clear = true,
            "--trace" => trace = true,
            _ => return Err(format!("unknown argument {x}")),
        }
    }
    let mount = mount.ok_or("--mount is required")?;
    let expect = expect
        .ok_or("--expect is required")?
        .split(',')
        .map(|p| {
            let (v, i) = p.split_once(':').ok_or("--expect is <serial>:<file id>,<serial>:<file id>")?;
            Ok((v.parse::<u32>().map_err(|_| "a serial")?, i.parse::<u64>().map_err(|_| "a file id")?))
        })
        .collect::<Result<Vec<_>, &str>>()?;
    if expect.len() != 2 {
        return Err("--expect names the scratch folder and home".into());
    }
    Ok(Some(Args { mount, expect, clear, trace }))
}

struct H(HANDLE);
impl Drop for H {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
            unsafe { CloseHandle(self.0) };
        }
    }
}

/// NtCreateFile relative to `root` (or a full `\??\` path with no root), never following a reparse point.
fn nt_open(root: HANDLE, name: &str, access: u32, share: u32, disposition: u32, options: u32, sd: PVOID) -> Result<H, String> {
    let mut w: Vec<u16> = name.encode_utf16().collect();
    let mut us = UnicodeString { Length: (w.len() * 2) as u16, MaximumLength: (w.len() * 2) as u16, Buffer: w.as_mut_ptr() };
    let mut oa = ObjectAttributes { Length: std::mem::size_of::<ObjectAttributes>() as u32, RootDirectory: root, ObjectName: &mut us, Attributes: OBJ_CASE_INSENSITIVE, SecurityDescriptor: sd, SecurityQualityOfService: std::ptr::null_mut() };
    let mut h: HANDLE = std::ptr::null_mut();
    let mut iosb = [0usize; 2];
    let st = unsafe { NtCreateFile(&mut h, access | SYNCHRONIZE, &mut oa, &mut iosb, std::ptr::null_mut(), 0, share, disposition, options | FILE_SYNCHRONOUS_IO_NONALERT | FILE_OPEN_REPARSE_POINT_OPT, std::ptr::null_mut(), 0) };
    if st < 0 {
        return Err(format!("{name}: NTSTATUS 0x{:08x}", st as u32));
    }
    Ok(H(h))
}

fn info(h: &H) -> Result<ByHandleFileInformation, String> {
    let mut i = ByHandleFileInformation::default();
    if unsafe { GetFileInformationByHandle(h.0, &mut i) } == 0 {
        return Err(format!("its identity (error {})", unsafe { GetLastError() }));
    }
    Ok(i)
}

/// This process's own account SID (as a string).
fn me() -> Result<String, String> {
    let mut tok: HANDLE = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok) } == 0 {
        return Err("this process's token".into());
    }
    let t = H(tok);
    let mut buf = vec![0u8; 512];
    let mut len = 0u32;
    if unsafe { GetTokenInformation(t.0, TOKEN_USER_CLASS, buf.as_mut_ptr() as PVOID, buf.len() as u32, &mut len) } == 0 {
        return Err("this process's account".into());
    }
    Ok(sid_of(unsafe { std::ptr::read_unaligned(buf.as_ptr() as *const PVOID) }))
}

fn sid_of(sid: PVOID) -> String {
    let mut out: *mut u16 = std::ptr::null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut out) } == 0 {
        return String::new();
    }
    let v = from_wide(out);
    unsafe { LocalFree(out as PVOID) };
    v
}

fn owner_of(h: &H) -> Result<String, String> {
    let mut owner: PVOID = std::ptr::null_mut();
    let mut sd: PVOID = std::ptr::null_mut();
    let r = unsafe { GetSecurityInfo(h.0, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION, &mut owner, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), &mut sd) };
    if r != 0 {
        return Err(format!("its owner (error {r})"));
    }
    let v = sid_of(owner);
    unsafe { LocalFree(sd) };
    Ok(v)
}

/// A plain folder of this account's, the one `--expect` names.
fn check_dir(h: &H, what: &str, me: &str, expect: (u32, u64)) -> Result<(), String> {
    let i = info(h).map_err(|e| format!("{what}: {e}"))?;
    if i.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(format!("{what} is a link or junction"));
    }
    if i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0 {
        return Err(format!("{what} isn't a folder"));
    }
    let owner = owner_of(h).map_err(|e| format!("{what}: {e}"))?;
    if owner != me {
        return Err(format!("{what} isn't this account's own (owner {owner})"));
    }
    let id = ((i.nFileIndexHigh as u64) << 32) | i.nFileIndexLow as u64;
    if (i.dwVolumeSerialNumber, id) != expect {
        return Err(format!("{what} isn't the folder the engine made ({}:{id})", i.dwVolumeSerialNumber));
    }
    Ok(())
}

/// The junction's substitute name, read back through the handle.
fn junction_target(h: &H) -> Result<String, String> {
    let mut buf = vec![0u8; 16 * 1024];
    let mut got = 0u32;
    if unsafe { DeviceIoControl(h.0, FSCTL_GET_REPARSE_POINT, std::ptr::null_mut(), 0, buf.as_mut_ptr() as PVOID, buf.len() as u32, &mut got, std::ptr::null_mut()) } == 0 {
        return Err(format!("reading the junction back (error {})", unsafe { GetLastError() }));
    }
    let tag = u32::from_le_bytes(buf[0..4].try_into().unwrap());
    if tag != IO_REPARSE_TAG_MOUNT_POINT {
        return Err(format!("the point carries reparse tag 0x{tag:08x}"));
    }
    let off = u16::from_le_bytes(buf[8..10].try_into().unwrap()) as usize;
    let len = u16::from_le_bytes(buf[10..12].try_into().unwrap()) as usize;
    let w: Vec<u16> = buf[16 + off..16 + off + len].chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    Ok(String::from_utf16_lossy(&w))
}

fn set_junction(h: &H, target: &str) -> Result<(), String> {
    let t: Vec<u16> = target.encode_utf16().collect();
    let tb = t.len() * 2;
    // Substitute name, NUL, print name (the same), NUL.
    let path_len = tb + 2 + tb + 2;
    let mut b = vec![0u8; 16 + path_len];
    b[0..4].copy_from_slice(&IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
    b[4..6].copy_from_slice(&((8 + path_len) as u16).to_le_bytes());
    b[8..10].copy_from_slice(&0u16.to_le_bytes());
    b[10..12].copy_from_slice(&(tb as u16).to_le_bytes());
    b[12..14].copy_from_slice(&((tb + 2) as u16).to_le_bytes());
    b[14..16].copy_from_slice(&(tb as u16).to_le_bytes());
    for (i, c) in t.iter().enumerate() {
        b[16 + i * 2..18 + i * 2].copy_from_slice(&c.to_le_bytes());
        b[16 + tb + 2 + i * 2..18 + tb + 2 + i * 2].copy_from_slice(&c.to_le_bytes());
    }
    let mut got = 0u32;
    if unsafe { DeviceIoControl(h.0, FSCTL_SET_REPARSE_POINT, b.as_mut_ptr() as PVOID, b.len() as u32, std::ptr::null_mut(), 0, &mut got, std::ptr::null_mut()) } == 0 {
        return Err(format!("making the junction (error {})", unsafe { GetLastError() }));
    }
    Ok(())
}

fn volume_params(irp_timeout_ms: u64) -> VolumeParams {
    let mut p = VolumeParams::new();
    p.u16(VP_SECTOR_SIZE, 4096);
    p.u16(VP_SECTORS_PER_AU, 1);
    p.u16(VP_MAX_COMPONENT, 255);
    p.u32(VP_SERIAL, 0x4d4f5353);
    p.u32(VP_IRP_TIMEOUT, irp_timeout_ms as u32);
    p.u32(VP_IRP_CAPACITY, 1000);
    // No caching in the kernel here: the mount sets its file information's lifetime from the hello; every open, listing
    // and descriptor comes from the helper (revocation must reach each).
    p.u32(VP_FILE_INFO_TIMEOUT, 0);
    // The disk form; no reparse points, named streams, extended attributes or hard links; names case-preserved,
    // looked up case-insensitively.
    p.u32(VP_FLAGS, F_CASE_PRESERVED_NAMES | F_UNICODE_ON_DISK | F_PERSISTENT_ACLS | F_UM_FILE_CONTEXT_IS_USER_CONTEXT2);
    p.wstr(VP_FS_NAME, 16, "MOSS");
    p.u32(VP_V1_FLAGS, F1_SECURITY_TIMEOUT_VALID | F1_DIR_INFO_TIMEOUT_VALID);
    p.u32(VP_SECURITY_TIMEOUT, 0);
    p.u32(VP_DIR_INFO_TIMEOUT, 0);
    p
}

/// `--probe-create`: whether this account may create a WinFsp disk volume and a network volume (nothing is mounted).
fn probe_create() -> i32 {
    let wf = match load() {
        Ok(w) => w,
        Err(e) => {
            println!("probe-create: load: {e}");
            return 1;
        }
    };
    let iface = fs::interface();
    for (dev, prefix) in [("WinFsp.Disk", ""), ("WinFsp.Net", "\\wmprobe\\share")] {
        let mut p = volume_params(irp_timeout_ms(HELPER_MS));
        p.wstr(VP_PREFIX, 192, prefix);
        let mut fsp: *mut FileSystem = std::ptr::null_mut();
        let st = unsafe { (wf.create)(wide(dev).as_mut_ptr(), &p, &iface, &mut fsp) };
        println!("probe-create: {dev}: NTSTATUS 0x{:08x}{}", st as u32, if st >= 0 { " (created)" } else { "" });
        if st >= 0 {
            // `--probe-hold N`: keep the volumes N seconds (a row looks for them meanwhile).
            let hold = std::env::args().skip_while(|a| a != "--probe-hold").nth(1).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
            if hold > 0 && dev == "WinFsp.Net" {
                // Served with no lease at all: every opener is refused, which still shows whether the name resolves.
                if STATE.get().is_none() {
                    if let Ok(w2) = load() {
                        let l = link::Link::start(std::io::BufReader::new(std::io::stdin()), Duration::from_millis(HELPER_MS));
                        let empty = Default::default();
                        if let Ok(sd) = fs::build_sd(&empty) {
                            let _ = STATE.set(State { link: l, wf: w2, sd: RwLock::new(sd), leases: RwLock::new(empty), set_security_refused: AtomicU64::new(0), opens: Default::default(), handles: Default::default(), known: Default::default(), fsp: std::sync::atomic::AtomicUsize::new(0), watched_max_ms: AtomicU64::new(300_000), listed: std::sync::atomic::AtomicUsize::new(0), stopping: std::sync::atomic::AtomicBool::new(false), invalidating: std::sync::atomic::AtomicUsize::new(0), held_off: std::sync::atomic::AtomicUsize::new(0) });
                        }
                    }
                }
                let _ = unsafe { (wf.start_dispatcher)(fsp, 1) };
                println!("probe-create: holding {dev} {hold} s");
                std::thread::sleep(Duration::from_secs(hold));
            }
            unsafe { (wf.delete)(fsp) };
        }
    }
    0
}

/// The scratch folder and `home`, opened by handle and checked as for a mount (no link followed, this account's own,
/// the very folders `--expect` names). `home` is held with no delete sharing.
fn open_home(a: &Args, me: &str) -> Result<(H, H, String), String> {
    let (home_path, name) = a.mount.rsplit_once('\\').ok_or("--mount is <scratch>\\home\\<Computer>")?;
    let (scratch_path, home_name) = home_path.rsplit_once('\\').ok_or("--mount is <scratch>\\home\\<Computer>")?;
    if !home_name.eq_ignore_ascii_case("home") || !fs::valid_name(name) {
        return Err("--mount is <scratch>\\home\\<Computer>".into());
    }
    let scratch = nt_open(std::ptr::null_mut(), &format!("\\??\\{scratch_path}"), FILE_READ_ATTRIBUTES | READ_CONTROL | FILE_TRAVERSE, FILE_SHARE_READ | FILE_SHARE_WRITE, FILE_OPEN, FILE_DIRECTORY_FILE, std::ptr::null_mut())?;
    check_dir(&scratch, "the scratch folder", me, a.expect[0])?;
    let home = nt_open(scratch.0, "home", FILE_READ_ATTRIBUTES | READ_CONTROL | FILE_TRAVERSE | 0x4 /* FILE_ADD_SUBDIRECTORY */ | 0x40 /* FILE_DELETE_CHILD */, FILE_SHARE_READ | FILE_SHARE_WRITE, FILE_OPEN, FILE_DIRECTORY_FILE, std::ptr::null_mut())?;
    check_dir(&home, "home", me, a.expect[1])?;
    Ok((scratch, home, name.to_string()))
}

/// `Volume{` a GUID (8-4-4-4-12 hex digits) `}\\`.
fn volume_name(v: &str) -> bool {
    let Some(g) = v.strip_prefix("Volume{").and_then(|r| r.strip_suffix("}\\")) else { return false };
    let parts: Vec<&str> = g.split('-').collect();
    parts.len() == 5 && parts.iter().zip([8, 4, 4, 4, 12]).all(|(p, n)| p.len() == n && p.bytes().all(|c| c.is_ascii_hexdigit()))
}

/// `--clear-leftover`: a point a helper that died left behind (a crash, a power cut: a killed helper's point goes with
/// its handle) is removed, opened relative to `home` and never followed, only when it is a mount-point junction owned
/// by this account whose target is a volume (`\Device\Volume{…}\` or `\??\Volume{…}\`) that no longer opens. Anything else
/// is left where it is, and said: exit 0 when nothing is left at the point, 4 when something was left.
fn clear_leftover(a: &Args) -> Result<i32, String> {
    let me = me()?;
    let (_scratch, home, name) = open_home(a, &me)?;
    // ONE handle, with DELETE, for every check and for the removal: what is judged is what is removed (never a second
    // open by name, which could meet something put there between the two).
    let point = match nt_open(home.0, &name, FILE_READ_ATTRIBUTES | READ_CONTROL | DELETE, FILE_SHARE_READ | FILE_SHARE_WRITE, FILE_OPEN, 0, std::ptr::null_mut()) {
        Ok(h) => h,
        Err(e) if e.contains("0xc0000034") => {
            println!("clear-leftover: nothing at the point");
            return Ok(0);
        }
        // Held open with no room for a remover: a live helper's point (it keeps its point open, with DELETE).
        Err(e) if e.contains("0xc0000043") => {
            println!("clear-leftover: LEFT: the point is live (a helper holds it open)");
            return Ok(4);
        }
        Err(e) => return Err(format!("the point: {e}")),
    };
    let i = info(&point)?;
    let left = |why: String| -> Result<i32, String> {
        println!("clear-leftover: LEFT: {why}");
        Ok(4)
    };
    if i.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        return left("the point is a plain file or folder, not a mount's junction".into());
    }
    let target = match junction_target(&point) {
        Ok(t) => t,
        Err(e) => return left(format!("not a junction ({e})")),
    };
    let owner = owner_of(&point)?;
    if owner != me {
        return left(format!("owned by {owner}, not this account"));
    }
    let vol = target.strip_prefix("\\Device\\").or_else(|| target.strip_prefix("\\??\\")).unwrap_or("");
    // `Volume{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}\\`, hex digits only.
    if !volume_name(vol) {
        return left(format!("its target {target} isn't a volume"));
    }
    // Live: the junction's own target still answers in any way (opened, or refused, as a live helper refuses anyone it
    // hasn't leased): left alone. Only a target that is GONE (no such name or device) is stale. (`\\??\\Volume{…}` is not
    // asked: a WinFsp volume of this kind has no such name while it lives.)
    let probe = nt_open(std::ptr::null_mut(), &target, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, FILE_OPEN, 0, std::ptr::null_mut());
    match probe {
        Ok(_) => return left(format!("its volume {vol} is live")),
        Err(e) if !(e.contains("0xc0000034") || e.contains("0xc000003a") || e.contains("0xc000000e")) => return left(format!("its volume {vol} is live (it answers: {e})")),
        Err(_) => {}
    }
    // Removed through the same handle (the junction itself, opened without following it: never what it points to).
    let mut yes: u8 = 1;
    if unsafe { SetFileInformationByHandle(point.0, FILE_DISPOSITION_INFO_CLASS, &mut yes as *mut u8 as PVOID, 1) } == 0 {
        return left(format!("it couldn't be marked for removal (error {})", unsafe { GetLastError() }));
    }
    drop(point);
    match nt_open(home.0, &name, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, FILE_OPEN, 0, std::ptr::null_mut()) {
        Err(e) if e.contains("0xc0000034") => {
            println!("clear-leftover: removed a stale point (its volume {vol} is gone)");
            Ok(0)
        }
        _ => left("it couldn't be removed".into()),
    }
}

/// The helper's own process, hardened (the review's change 9): it parses what another computer sends with the person's
/// rights, so what it may do beyond serving the volume is taken away: no code made at run time, no legacy extension
/// points, images only from the system's own disks (never remote, never low-integrity), strict handle checks, system
/// fonts only; and a job of its own that lets it start no process and caps its memory. Each step is said.
fn harden() -> String {
    let mut said = Vec::new();
    let mut set = |name: &str, policy: u32, flags: u32| {
        let mut f = flags;
        let ok = unsafe { SetProcessMitigationPolicy(policy, &mut f as *mut u32 as PVOID, 4) } != 0;
        said.push(format!("{name} {}", if ok { "on".to_string() } else { format!("refused ({})", unsafe { GetLastError() }) }));
    };
    set("dynamic code off", MITIGATION_DYNAMIC_CODE, 1);
    set("extension points off", MITIGATION_EXTENSION_POINT_DISABLE, 1);
    set("images: no remote, no low-integrity, System32 first", MITIGATION_IMAGE_LOAD, 0x7);
    set("strict handle checks", MITIGATION_STRICT_HANDLE_CHECK, 0x3);
    set("system fonts only", MITIGATION_FONT_DISABLE, 1);
    let job = unsafe { CreateJobObjectW(std::ptr::null_mut(), std::ptr::null()) };
    if job.is_null() {
        said.push(format!("job: none ({})", unsafe { GetLastError() }));
    } else {
        let mut info = [0u8; 144];
        info[16..20].copy_from_slice(&(JOB_LIMIT_ACTIVE_PROCESS | JOB_LIMIT_PROCESS_MEMORY | JOB_LIMIT_DIE_ON_UNHANDLED_EXCEPTION).to_le_bytes());
        info[40..44].copy_from_slice(&1u32.to_le_bytes());
        info[112..120].copy_from_slice(&(1024u64 * 1024 * 1024).to_le_bytes());
        let set_ok = unsafe { SetInformationJobObject(job, JOB_EXTENDED_LIMITS, info.as_mut_ptr() as PVOID, 144) } != 0;
        let joined = set_ok && unsafe { AssignProcessToJobObject(job, GetCurrentProcess()) } != 0;
        said.push(if joined { "job: no child process, memory at most 1024 MB".to_string() } else { format!("job: not joined ({})", unsafe { GetLastError() }) });
        // The handle stays open for the helper's life (the job lives as long as it does).
    }
    said.join("; ")
}

pub fn main() -> i32 {
    match run() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("moss-mount: {e}");
            125
        }
    }
}

fn run() -> Result<i32, String> {
    let argv: Vec<String> = std::env::args().collect();
    let after = |k: &str| argv.iter().position(|a| a == k).and_then(|i| argv.get(i + 1)).cloned();
    if let Some(g) = after("--stamp-devices") {
        return Ok(devices::stamp(&g));
    }
    if let Some(g) = after("--check-devices") {
        // `--member <account>:<SID>`, any number: each sandbox account whose token is judged.
        let members: Vec<(String, String)> = argv.iter().enumerate().filter(|(_, a)| *a == "--member").filter_map(|(i, _)| argv.get(i + 1)?.rsplit_once(':').map(|(n, s)| (n.to_string(), s.to_string()))).collect();
        return Ok(devices::check(&g, argv.iter().any(|a| a == "--load"), &members));
    }
    if let Some(g) = after("--stamp-class") {
        return Ok(after("--record").map(|r| devices::stamp_class(&g, &r)).unwrap_or(2));
    }
    if argv.iter().any(|a| a == "--unstamp-class") {
        return Ok(after("--record").map(|r| devices::unstamp_class(&r)).unwrap_or(2));
    }
    if argv.iter().any(|a| a == "--class-get") {
        return Ok(devices::class_get(&after("--group").unwrap_or_default(), after("--status").as_deref()));
    }
    if let Some(n) = after("--race") {
        return Ok(devices::race(n.parse().unwrap_or(10)));
    }
    if let Some(g) = after("--stamp-service") {
        return Ok(devices::stamp_service(&g));
    }
    if let Some(g) = after("--load-stamp") {
        return Ok(devices::load_stamp(&g));
    }
    if argv.iter().any(|a| a == "--probe-raw") {
        return Ok(devices::probe_raw());
    }
    if argv.iter().any(|a| a == "--probe-start") {
        return Ok(devices::probe_start());
    }
    let Some(a) = args()? else { return Ok(probe_create()) };
    if a.clear {
        return clear_leftover(&a);
    }
    iotrace::TRACE.store(a.trace, std::sync::atomic::Ordering::SeqCst);
    iotrace::stage("started");
    let mut input = std::io::BufReader::with_capacity(1 << 20, std::io::stdin());
    let token = link::read_token(&mut input)?;
    let l = link::Link::start(input, Duration::from_millis(HELPER_MS));
    let hello = l
        .call("mount.hello", obj(vec![("protocol", obj(vec![("major", n(1.0)), ("minor", n(3.0))])), ("token", s(&token)), ("os", s("windows")), ("mechanism", s("winfsp"))]))
        .map_err(|e| format!("the engine refused the hello (0x{:08x})", e as u32))?;
    drop(token);
    let _ = hello.get("mountId").and_then(|m| m.str());
    let hello = hello.clone();
    // Every call's deadline from now on: the engine's own (the hello's `deadlineMs`), and the way back.
    if let Some(ms) = hello.get("deadlineMs").and_then(|m| m.num()) {
        if ms >= 1.0 {
            l.set_deadline(Duration::from_millis(ms as u64 + DEADLINE_SLACK_MS));
        }
    }
    iotrace::stage("hello answered");
    let irp_ms = irp_timeout_ms(l.deadline().as_millis() as u64);
    // A kernel read or write stops starting pieces in time to be answered before the kernel's own limit.
    // (Every wait of its pieces ends by then too: a piece cut short is the timeout status, its late answer dropped.)
    fs::IO_BUDGET_MS.store(irp_ms - irp_ms / 10, std::sync::atomic::Ordering::SeqCst);
    eprintln!("moss-mount: deadline {} ms a request, the kernel's limit {} ms a request", l.deadline().as_millis(), irp_ms);

    // The point's place, by handle.
    let me = me()?;
    fs::set_me(&me);
    let (scratch, home, name) = open_home(&a, &me)?;
    let name = name.as_str();

    // The volume. WinFsp's DLL first (by full path), then the process hardened before anything of the other computer's is read.
    iotrace::stage("home opened");
    let wf = load()?;
    iotrace::stage("WinFsp loaded");
    eprintln!("moss-mount: hardened: {}", harden());
    let iface = Box::leak(Box::new(fs::interface()));
    let mut params = volume_params(irp_ms);
    // What is kept, as long as the hello's short lifetimes say (the contract's `attrTtlMs`/`entryTtlMs`, 1 s; the Linux
    // helper keeps the same): the kernel's file information and the helper's attributes. Security is never kept (every
    // open still reaches the helper, which checks the opener), file data is not cached (each open's DisableCache), and
    // listings stay the helper's own, one per open folder under its budget (the kernel's cache would hold any number);
    // the helper's own changes and the engine's invalidations drop what they touch.
    let keep_ms = {
        let ttl = |k: &str| hello.get("cache").and_then(|c| c.get(k)).and_then(|m| m.num()).unwrap_or(0.0);
        // At most a minute whatever the hello says (it says 1 s where nothing is watched; the rows' stand-in says 30 s for
        // the rows that must see only an invalidation change what is served).
        ttl("attrTtlMs").min(ttl("entryTtlMs")).clamp(0.0, 60_000.0) as u32
    };
    params.u32(VP_FILE_INFO_TIMEOUT, keep_ms);
    fs::set_keep(keep_ms as u64);
    eprintln!("moss-mount: kept for {keep_ms} ms: file information and attributes (security and listings never)");
    let mut fsp: *mut FileSystem = std::ptr::null_mut();
    let st = unsafe { (wf.create)(wide("WinFsp.Disk").as_mut_ptr(), &params, iface, &mut fsp) };
    if st < 0 {
        return Err(format!("creating the volume: NTSTATUS 0x{:08x}", st as u32));
    }
    iotrace::stage("FspFileSystemCreate returned");
    let volume = from_wide(unsafe { (fsp as *const u8).add(FS_VOLUME_NAME_OFFSET) } as *const u16);
    let empty = Default::default();
    let sd0 = fs::build_sd(&empty)?;
    let _ = STATE.set(State { link: l.clone(), wf, sd: RwLock::new(sd0), leases: RwLock::new(empty), set_security_refused: AtomicU64::new(0), opens: Default::default(), handles: Default::default(), known: Default::default(), fsp: std::sync::atomic::AtomicUsize::new(0), watched_max_ms: AtomicU64::new(300_000), listed: std::sync::atomic::AtomicUsize::new(0), stopping: std::sync::atomic::AtomicBool::new(false), invalidating: std::sync::atomic::AtomicUsize::new(0), held_off: std::sync::atomic::AtomicUsize::new(0) });
    let wfr = &STATE.get().unwrap().wf;
    STATE.get().unwrap().fsp.store(fsp as usize, std::sync::atomic::Ordering::SeqCst);
    // The most requests in flight the engine takes (the hello's `inflight`).
    if let Some(n) = hello.get("inflight").and_then(|m| m.num()) {
        if n >= 1.0 {
            l.limit.store(n as u64, std::sync::atomic::Ordering::SeqCst);
        }
    }
    if let Some(ms) = hello.get("cache").and_then(|c| c.get("watchedMaxMs")).and_then(|m| m.num()) {
        if ms >= 1000.0 {
            STATE.get().unwrap().watched_max_ms.store(ms as u64, std::sync::atomic::Ordering::SeqCst);
        }
    }

    // The point: created relative to home, protected DACL (SYSTEM and this account full; Users may traverse and read
    // the junction object, nothing more), delete-on-close, made a junction to this volume, read back.
    iotrace::stage("volume made, state set");
    let me_sd = fs::build_point_sd(&me)?;
    let point = nt_open(home.0, name, FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES | DELETE | READ_CONTROL, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, FILE_CREATE, FILE_DIRECTORY_FILE | FILE_DELETE_ON_CLOSE, me_sd.as_ptr() as PVOID)
        .map_err(|e| format!("making the point: {e}"))?;
    let target = if volume.ends_with('\\') { volume.clone() } else { format!("{volume}\\") };
    set_junction(&point, &target)?;
    let back = junction_target(&point)?;
    if back != target {
        return Err(format!("the junction reads back {back}, not {target}"));
    }
    // More dispatcher threads than may wait on the link at once (fs::DISPATCHER_THREADS less 8): an opener to refuse,
    // or anything answered here, always finds one.
    iotrace::stage("point is a junction");
    let st = unsafe { (wfr.start_dispatcher)(fsp, fs::DISPATCHER_THREADS) };
    if st < 0 {
        return Err(format!("starting the dispatcher: NTSTATUS 0x{:08x}", st as u32));
    }
    iotrace::stage("dispatcher started");
    // home is still the folder the engine made (held open with no delete sharing since the check).
    check_dir(&home, "home", &me, a.expect[1])?;
    l.call("mount.mounted", obj(vec![("mountPoint", s(&a.mount)), ("fstype", s("winfsp")), ("source", s(&back))])).map_err(|e| format!("the engine didn't take the mount (0x{:08x})", e as u32))?;
    eprintln!("moss-mount: mounted {} at {}", back, a.mount);
    iotrace::stage("mount.mounted answered");

    let (tx, rx) = mpsc::channel::<String>();
    let l2 = l.clone();
    l.on_note(move |note| match note {
        link::Note::End(why) => {
            let _ = tx.send(why);
        }
        link::Note::Invalidate { paths, all } => {
            // On a thread of its own: WinFsp's notify waits out a rename in progress.
            std::thread::spawn(move || {
                let (n, last) = fs::invalidate(if all { None } else { Some(paths) });
                eprintln!("moss-mount: invalidated {n} path(s){} (last status 0x{:08x})", if all { ", all kept" } else { "" }, last as u32);
            });
        }
        link::Note::Callers { generation, callers } => {
            let st = STATE.get().unwrap();
            // Both halves of every key checked: a set with one bad key is not applied (and not acknowledged).
            if let Some((bad, _)) = callers.iter().find(|(k, _)| !fs::valid_lease(k)) {
                eprintln!("moss-mount: the leases weren't applied: {bad} isn't an account SID and a logon SID");
                return;
            }
            let mut set = std::collections::HashMap::new();
            for (k, rw) in callers {
                set.insert(k, rw);
            }
            match fs::build_sd(&set) {
                Ok(sd) => {
                    // The descriptor and the set change together; then the engine is told (on a thread of its own: the
                    // reader must stay free to read the answer).
                    let mut g = st.sd.write().unwrap();
                    // A dropped lease's open-handle count goes with it.
                    st.opens.lock().unwrap().retain(|k, _| set.contains_key(k));
                    *st.leases.write().unwrap() = set;
                    *g = sd;
                    drop(g);
                    let l3 = l2.clone();
                    std::thread::spawn(move || {
                        let _ = l3.call_control("mount.callersApplied", obj(vec![("generation", n(generation as f64))]));
                        // The change is in force and acknowledged first; the buffers of what it dropped are let go after, and
                        // nothing here waits for a read-ahead call: each is thrown away when it comes.
                        fs::drop_unleased_data();
                    });
                }
                Err(e) => eprintln!("moss-mount: the leases weren't applied: {e}"),
            }
        }
    });
    // The backstop: whatever is kept is good for at most `watchedMaxMs`, invalidation or none.
    std::thread::Builder::new().name("mount-backstop".into()).spawn(|| loop {
        let ms = STATE.get().unwrap().watched_max_ms.load(std::sync::atomic::Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(ms));
        let (n, _) = fs::invalidate(None);
        eprintln!("moss-mount: the backstop invalidated {n} path(s)");
    }).ok();
    let why = rx.recv().unwrap_or_else(|_| "the link ended".into());
    // What was served, once more as the mount ends (sizes and times only), before the reason it ends.
    iotrace::say(true);
    eprintln!("moss-mount: {why}");
    STATE.get().unwrap().stopping.store(true, std::sync::atomic::Ordering::SeqCst);
    unsafe { (wfr.stop_dispatcher)(fsp) };
    drop(point);
    unsafe { (wfr.delete)(fsp) };
    drop(home);
    drop(scratch);
    Ok(0)
}
