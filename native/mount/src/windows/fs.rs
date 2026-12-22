//! The file system WinFsp calls: each operation becomes one request on the mount link (packages/protocol/src/mount.ts),
//! tagged with the LEASE that opened the file (`as`: the account's SID and its logon session's SID, read from the
//! opener's token at Create or Open). The helper holds no policy but who may open, which it checks itself, first:
//!   * A LEASE is a pool account's SID together with the logon SID of the command it runs (the security review's
//!     change 1): the engine names the live leases with `mount.callers`; an opener outside them is refused at the first
//!     callback (GetSecurityByName), before any lookup or traffic to the other computer, whatever its privileges.
//!   * Every handle remembers its lease; once the lease is dropped, every later request on the handle is refused.
//!   * Every file shows one descriptor, made here and never stored: owner SYSTEM, a deny of WRITE_DAC and WRITE_OWNER to
//!     OWNER RIGHTS, and an entry per leased account, read (0x1200a9) or modify (0x1301ff). A change of it is refused.
//!   * Names the peer sends that Windows would read otherwise are hidden (the name filter below).
use super::ffi::*;
use super::iotrace::{self, Io};
use super::kept::{self, First, Kept};
use super::link::Link;
use super::readahead::{self, Fetch, Fetched, ReadAhead};
use crate::json::{b64_decode, b64_encode, obj, s, u, Get, J};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};

pub struct State {
    pub link: Arc<Link>,
    pub wf: WinFsp,
    /// The descriptor every file shows now (self-relative bytes).
    pub sd: RwLock<Vec<u8>>,
    /// The live leases: `<account SID>/<logon SID>` → read-write.
    pub leases: RwLock<std::collections::HashMap<String, bool>>,
    pub set_security_refused: AtomicU64,
    /// Open handles per lease (the review's change 6: a cap, `OPEN_MAX`).
    pub opens: Mutex<std::collections::HashMap<String, usize>>,
    /// Every open handle's context, so a folder's rename carries the paths of the handles open inside it.
    pub handles: Mutex<std::collections::HashSet<usize>>,
    /// The paths opened in this mount (at most `KNOWN_MAX`, oldest dropped first): what `mount.invalidate {all}` and
    /// the backstop name to WinFsp, whose driver then purges each one's cached data and drops its kept information.
    pub known: Mutex<Known>,
    /// Invalidations under way (renames are refused while one is: it never waits behind a flood of them).
    pub invalidating: std::sync::atomic::AtomicUsize,
    /// Invalidations that found WinFsp's lock taken at least once: while any is, new opens are refused too (try again),
    /// so no flood of opens holds one off either.
    pub held_off: std::sync::atomic::AtomicUsize,
    /// The volume (for WinFsp's notify), once made.
    pub fsp: std::sync::atomic::AtomicUsize,
    /// How long anything kept may be used (the contract's `cache.watchedMaxMs`, from the hello).
    pub watched_max_ms: AtomicU64,
    /// Listing entries kept across every open folder (at most `LISTED_MAX`).
    pub listed: std::sync::atomic::AtomicUsize,
    /// Set when the mount ends: answers still on their way are dropped.
    pub stopping: std::sync::atomic::AtomicBool,
}

/// The most listing entries the helper keeps across all open folders at once: past it a listing is refused (a clean
/// error for that folder), well inside the job's memory cap.
pub const LISTED_MAX: usize = 262_144;

pub const KNOWN_MAX: usize = 65_536;

/// The paths opened, least recently opened first: a path opened again goes back to the end, so a file still in use
/// is never pushed out by others.
#[derive(Default)]
pub struct Known {
    by_seq: std::collections::BTreeMap<u64, String>,
    seq_of: std::collections::HashMap<String, u64>,
    next: u64,
}

/// A path opened: remembered for invalidation (moved to the most recent end when it is known already).
fn remember(path: &str) {
    let mut k = st().known.lock().unwrap();
    if let Some(old) = k.seq_of.get(path).copied() {
        k.by_seq.remove(&old);
    }
    k.next += 1;
    let n = k.next;
    k.by_seq.insert(n, path.to_string());
    k.seq_of.insert(path.to_string(), n);
    while k.seq_of.len() > KNOWN_MAX {
        let Some((&first, _)) = k.by_seq.iter().next() else { break };
        if let Some(p) = k.by_seq.remove(&first) {
            k.seq_of.remove(&p);
        }
    }
}

/// The helper's own kept listings dropped: every open folder's (`paths` None), or those of the folders named and of
/// the folders that hold them.
fn drop_listings(paths: &Option<Vec<String>>) {
    let parent = |p: &str| p.rsplit_once('/').map(|(a, _)| a.to_string()).unwrap_or_default();
    for h in st().handles.lock().unwrap().iter() {
        let c = unsafe { &*(*h as *const Ctx) };
        let here = c.path.lock().unwrap().clone();
        let hit = match paths {
            None => true,
            Some(ps) => ps.iter().any(|p| *p == here || parent(p) == here),
        };
        if hit {
            if let Some((_, l)) = c.listing.lock().unwrap().take() {
                st().listed.fetch_sub(l.len(), Ordering::SeqCst);
            }
        }
    }
}

/// Tells WinFsp's driver these paths changed (all the remembered ones when `paths` is None): it purges each one's
/// cached data section and drops its kept file information, so the next read of it reaches the helper and the engine.
/// Returns how many were named and the last status.
pub fn invalidate(paths: Option<Vec<String>>) -> (usize, NTSTATUS) {
    let fsp = st().fsp.load(Ordering::SeqCst) as *mut FileSystem;
    if fsp.is_null() {
        return (0, STATUS_SUCCESS);
    }
    // The helper's own listings and attributes first: the next page of an enumeration already started is read afresh.
    drop_listings(&paths);
    forget_attrs();
    forget_data(paths.as_deref());
    let list: Vec<String> = match paths {
        Some(p) => p,
        None => {
            // Every remembered path, and every path that has a handle open now.
            let mut all: Vec<String> = st().known.lock().unwrap().by_seq.values().cloned().collect();
            let remembered = all.len();
            let seen: std::collections::HashSet<String> = all.iter().cloned().collect();
            for h in st().handles.lock().unwrap().iter() {
                let p = unsafe { &*(*h as *const Ctx) }.path.lock().unwrap().clone();
                if !seen.contains(&p) {
                    all.push(p);
                }
            }
            eprintln!("moss-mount: invalidating all: {remembered} remembered path(s), {} more with a handle open ({} handles made)", all.len() - remembered, OPENS_SEEN.load(Ordering::Relaxed));
            inject::note(|| format!("remembered: {}", all.iter().take(12).cloned().collect::<Vec<_>>().join(" | ")));
            all
        }
    };
    let wf = &st().wf;
    // Pending until done: WinFsp's rename lock is waited out for as long as it takes (renames are refused meanwhile,
    // so it is never held off for long); only the mount's end gives up.
    st().invalidating.fetch_add(1, Ordering::SeqCst);
    struct Done(bool);
    impl Drop for Done {
        fn drop(&mut self) {
            if self.0 {
                st().held_off.fetch_sub(1, Ordering::SeqCst);
            }
            st().invalidating.fetch_sub(1, Ordering::SeqCst);
        }
    }
    let mut done = Done(false);
    inject::hold(&list);
    let began = loop {
        if st().stopping.load(Ordering::SeqCst) {
            return (0, STATUS_CANT_WAIT);
        }
        let b = unsafe { (wf.notify_begin)(fsp, 1000) };
        if b != STATUS_CANT_WAIT {
            break b;
        }
        // Held off once: from now until it is done, new opens wait too (they are refused, try again).
        if !done.0 {
            done.0 = true;
            st().held_off.fetch_add(1, Ordering::SeqCst);
            eprintln!("moss-mount: an invalidation waits for WinFsp's lock: new opens are refused until it is done");
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    };
    if began < 0 {
        return (0, began);
    }
    let mut last = STATUS_SUCCESS;
    let mut n = 0;
    for path in &list {
        // A case-insensitive file system that doesn't normalize names: the name in upper case (WinFsp's rule).
        let name: Vec<u16> = format!("\\{}", path.replace('/', "\\")).to_uppercase().encode_utf16().collect();
        let size = NOTIFY_HEADER + name.len() * 2;
        if size > u16::MAX as usize {
            continue;
        }
        let mut b = vec![0u8; size];
        b[0..2].copy_from_slice(&(size as u16).to_le_bytes());
        b[4..8].copy_from_slice(&(FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_LAST_WRITE).to_le_bytes());
        b[8..12].copy_from_slice(&FILE_ACTION_MODIFIED.to_le_bytes());
        for (i, c) in name.iter().enumerate() {
            b[NOTIFY_HEADER + i * 2..NOTIFY_HEADER + i * 2 + 2].copy_from_slice(&c.to_le_bytes());
        }
        last = unsafe { (wf.notify)(fsp, b.as_mut_ptr(), size) };
        n += 1;
    }
    unsafe { (wf.notify_end)(fsp) };
    (n, last)
}

/// The most handles one lease may hold open at once; past it an open is refused.
pub const OPEN_MAX: usize = 4096;
pub static STATE: OnceLock<State> = OnceLock::new();
fn st() -> &'static State {
    STATE.get().expect("the file system's state")
}

fn is_sid(v: &str) -> bool {
    v.starts_with("S-1-") && v[4..].bytes().all(|c| c.is_ascii_digit() || c == b'-')
}

/// An account's own SID: `S-1-5-21-<a>-<b>-<c>-<rid>` (never a well-known or built-in one: Everyone, Users, …).
fn is_account_sid(v: &str) -> bool {
    let parts: Vec<&str> = v.split('-').collect();
    v.starts_with("S-1-5-21-") && parts.len() == 8 && parts[4..].iter().all(|p| !p.is_empty() && p.len() <= 10 && p.bytes().all(|c| c.is_ascii_digit()))
}

/// The descriptor for these leases: one entry per account (modify when any of its leases may write).
pub fn build_sd(leases: &std::collections::HashMap<String, bool>) -> Result<Vec<u8>, String> {
    let mut accounts: std::collections::BTreeMap<String, bool> = Default::default();
    for (k, rw) in leases {
        let sid = k.split('/').next().unwrap_or("").to_string();
        let e = accounts.entry(sid).or_insert(false);
        *e = *e || *rw;
    }
    let mut sddl = String::from("O:SYG:SYD:P(D;OICI;WDWO;;;S-1-3-4)");
    for (sid, rw) in &accounts {
        if !is_sid(sid) {
            return Err(format!("{sid} isn't a SID"));
        }
        sddl.push_str(&format!("(A;OICI;{};;;{sid})", if *rw { "0x1301ff" } else { "0x1200a9" }));
    }
    let mut p: PVOID = std::ptr::null_mut();
    let mut len = 0u32;
    if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(&sddl).as_ptr(), 1, &mut p, &mut len) } == 0 {
        return Err(format!("the descriptor {sddl} (error {})", unsafe { GetLastError() }));
    }
    let bytes = unsafe { std::slice::from_raw_parts(p as *const u8, len as usize) }.to_vec();
    unsafe { LocalFree(p) };
    Ok(bytes)
}

/// The point's own DACL (the junction object, on NTFS): protected, SYSTEM and the person full, Users may traverse and
/// read it (what a pool command needs to follow it); no write-root entry is inherited.
pub fn build_point_sd(person: &str) -> Result<Vec<u8>, String> {
    if !is_sid(person) {
        return Err(format!("{person} isn't a SID"));
    }
    let sddl = format!("O:{person}D:P(A;;FA;;;SY)(A;;FA;;;{person})(A;;0x1200a9;;;BU)");
    let mut p: PVOID = std::ptr::null_mut();
    let mut len = 0u32;
    if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(&sddl).as_ptr(), 1, &mut p, &mut len) } == 0 {
        return Err(format!("the point's descriptor (error {})", unsafe { GetLastError() }));
    }
    let bytes = unsafe { std::slice::from_raw_parts(p as *const u8, len as usize) }.to_vec();
    unsafe { LocalFree(p) };
    Ok(bytes)
}

struct Ctx {
    path: Mutex<String>,
    dir: bool,
    /// A folder's listing, read once per enumeration (from its first call), capped (`LISTING_MAX`), and read again once
    /// older than `watchedMaxMs`.
    listing: Mutex<Option<(std::time::Instant, Vec<(String, J)>)>>,
    /// The lease whose open made this handle (`<account SID>/<logon SID>`).
    sid: String,
    /// This handle's read-ahead (readahead.rs): the helper's own short-lived buffer for a file read in order.
    ra: Arc<ReadAhead>,
    /// This handle's counts of its requests' sizes and times (iotrace.rs).
    io: Arc<Io>,
    /// The bytes its open was given (kept.rs's `First`), served to its first reads while they last.
    first: Arc<Mutex<Option<First>>>,
    /// The file's size as the open saw it (what counts as a small file's read for data mode).
    size0: u64,
}

/// A lease key as the engine must send it: `<account SID>/<logon SID>`, the logon SID being `S-1-5-5-<x>-<y>`
/// (six parts: S, 1, 5, 5, x, y), or `<account SID>/*`: every logon of that account (what the engine leases a sandbox
/// account's commands by).
pub fn valid_lease(key: &str) -> bool {
    let Some((account, logon)) = key.split_once('/') else { return false };
    if logon == "*" {
        return is_account_sid(account);
    }
    let parts: Vec<&str> = logon.split('-').collect();
    is_account_sid(account) && parts.len() == 6 && logon.starts_with("S-1-5-5-") && parts[4..].iter().all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit()))
}

#[cfg(test)]
mod lease_tests {
    #[test]
    fn lease_keys() {
        assert!(super::valid_lease("S-1-5-21-1-2-3-1007/S-1-5-5-0-837441"));
        assert!(super::valid_lease("S-1-5-21-3623811015-3361044348-30300820-1013/S-1-5-5-0-1"));
        assert!(super::valid_lease("S-1-5-21-3623811015-3361044348-30300820-1013/*"));
        for bad in ["S-1-5-32-545/*", "S-1-5-18/*", "S-1-5-21-1-2-3/*", "*/*", "S-1-5-21-1-2-3-4/**", "S-1-5-21-1-2-3-4/ *"] {
            assert!(!super::valid_lease(bad), "{bad}");
        }
        for bad in ["S-1-5-21-1-2-3-1007", "S-1-5-21-1-2-3-1007/S-1-5-5-0", "S-1-5-21-1-2-3-1007/S-1-5-21-9-9", "x/S-1-5-5-0-1", "S-1-5-21-1/S-1-5-5-0-1-2", "S-1-5-21-1/S-1-5-5-a-1",
            "S-1-/S-1-5-5-0-1", "S-1-1-0/S-1-5-5-0-1", "S-1-5-32-545/S-1-5-5-0-1", "S-1-5-18/S-1-5-5-0-1", "S-1-5-21-1-2-3/S-1-5-5-0-1", "S-1-5-21-1-2-3-4-5/S-1-5-5-0-1", "S-1-5-21-1--3-4/S-1-5-5-0-1"] {
            assert!(!super::valid_lease(bad), "{bad}");
        }
    }
}

/// This helper's own account (the person's, the engine's): set once the mount starts.
static ME: OnceLock<String> = OnceLock::new();
pub fn set_me(sid: &str) {
    let _ = ME.set(sid.to_string());
}

/// What an opener outside the leases is answered, at once and here (never a lookup, never the link). The helper's own
/// account (the engine's) is told the path isn't there: the engine's own checks of a path that names the live folder
/// (the runtime's permission check resolves each path a call names) then go by the path's text, as on a computer where
/// the folder isn't mounted, and nothing of it is shown to that account. Every other account is refused.
fn refusal(who: &str) -> NTSTATUS {
    match ME.get() {
        Some(me) if who.split('/').next() == Some(me.as_str()) => STATUS_OBJECT_NAME_NOT_FOUND,
        _ => STATUS_ACCESS_DENIED,
    }
}

/// Whether the lease is live now: the opener's own key, or its account's `<account SID>/*`.
fn live(key: &str) -> bool {
    let leases = st().leases.read().unwrap();
    leases.contains_key(key) || key.split_once('/').is_some_and(|(account, _)| leases.contains_key(&format!("{account}/*")))
}

/// Every request on a handle: refused once its lease is dropped.
fn check(c: &Ctx) -> Result<(), NTSTATUS> {
    if live(&c.sid) { Ok(()) } else { Err(STATUS_ACCESS_DENIED) }
}

/// A name the peer sent that this computer may show: not empty, at most 255 UTF-16 units, none of `\ / : * ? " < > |`
/// or a control character, no trailing dot or space, not a reserved device name (with or without an extension).
pub fn valid_name(n: &str) -> bool {
    if n.is_empty() || n == "." || n == ".." || n.encode_utf16().count() > 255 {
        return false;
    }
    if n.chars().any(|c| (c as u32) < 0x20 || "\\/:*?\"<>|".contains(c)) || n.ends_with('.') || n.ends_with(' ') {
        return false;
    }
    let base = n.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"];
    if reserved.contains(&base.as_str()) {
        return false;
    }
    let b: Vec<char> = n.split('.').next().unwrap_or("").chars().collect();
    if b.len() == 4 {
        let head: String = b[..3].iter().collect::<String>().to_ascii_uppercase();
        if (head == "COM" || head == "LPT") && (b[3].is_ascii_digit() || "\u{b9}\u{b2}\u{b3}".contains(b[3])) {
            return false;
        }
    }
    true
}

fn ctx<'a>(fc: PVOID) -> &'a Ctx {
    unsafe { &*(fc as *const Ctx) }
}

/// The path WinFsp gives (`\a\b`) as the contract's (`a/b`, `""` the root); a stream or a dot part is refused.
fn rel(name: PWSTR) -> Result<String, NTSTATUS> {
    let w = from_wide(name);
    let t = w.trim_start_matches('\\');
    if t.contains(':') {
        return Err(STATUS_OBJECT_NAME_INVALID);
    }
    let parts: Vec<&str> = t.split('\\').filter(|p| !p.is_empty()).collect();
    if parts.iter().any(|p| !valid_name(p)) {
        return Err(STATUS_OBJECT_NAME_INVALID);
    }
    Ok(parts.join("/"))
}

fn sid_str(sid: PVOID) -> String {
    let mut out: *mut u16 = std::ptr::null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut out) } == 0 {
        return String::new();
    }
    let v = from_wide(out);
    unsafe { LocalFree(out as PVOID) };
    v
}

/// The lease of the request being served: `<account SID>/<logon SID>` from its access token, which a Create carries
/// and so does a rename (WinFsp asks the security of a rename's target by name when the rename replaces a file, inside
/// the SetInformation request: its token is the renamer's). Any other request carries none: no lease.
fn opener() -> String {
    unsafe {
        let oc = (st().wf.get_operation_context)();
        if oc.is_null() || (*oc).Request.is_null() {
            return String::new();
        }
        let rq = (*oc).Request;
        let at = match std::ptr::read_unaligned(rq.add(REQ_KIND) as *const u32) {
            KIND_CREATE => REQ_CREATE_ACCESS_TOKEN,
            KIND_SET_INFORMATION if matches!(std::ptr::read_unaligned(rq.add(REQ_SET_INFORMATION_CLASS) as *const u32), FILE_RENAME_INFORMATION_CLASS | FILE_RENAME_INFORMATION_EX_CLASS) => REQ_RENAME_ACCESS_TOKEN,
            _ => return String::new(),
        };
        let tok = std::ptr::read_unaligned(rq.add(at) as *const u64);
        let h = (tok & 0xffff_ffff) as usize as HANDLE;
        let mut buf = vec![0u8; 4096];
        let mut len = 0u32;
        if GetTokenInformation(h, TOKEN_USER_CLASS, buf.as_mut_ptr() as PVOID, buf.len() as u32, &mut len) == 0 {
            return String::new();
        }
        let user = sid_str(std::ptr::read_unaligned(buf.as_ptr() as *const PVOID));
        if GetTokenInformation(h, TOKEN_GROUPS_CLASS, buf.as_mut_ptr() as PVOID, buf.len() as u32, &mut len) == 0 {
            return String::new();
        }
        let count = std::ptr::read_unaligned(buf.as_ptr() as *const u32) as usize;
        let mut logon = String::new();
        for i in 0..count.min(250) {
            let at = 8 + i * 16;
            let sid = std::ptr::read_unaligned(buf.as_ptr().add(at) as *const PVOID);
            let attrs = std::ptr::read_unaligned(buf.as_ptr().add(at + 8) as *const u32);
            if attrs & SE_GROUP_LOGON_ID == SE_GROUP_LOGON_ID {
                logon = sid_str(sid);
                break;
            }
        }
        format!("{user}/{logon}")
    }
}

/// WinFsp's dispatcher threads (mod.rs starts this many). Opens, attributes, renames and deletes must be answered on
/// the thread that took them (only reads, writes and listings may be answered later), so each one waiting on a slow
/// other computer holds its thread until the engine answers.
pub const DISPATCHER_THREADS: u32 = 64;
/// How many of those may wait on the link at once: the rest stay free, so a local answer or refusal (an opener outside
/// the leases, above all) is always immediate.
const DISPATCH_WAITING_MAX: u64 = DISPATCHER_THREADS as u64 - 8;
static DISPATCH_WAITING: AtomicU64 = AtomicU64::new(0);
/// Refusals for that cap since the last log line (one line a second at most).
static BUSY_REFUSED: AtomicU64 = AtomicU64::new(0);
static BUSY_LOGGED_AT: Mutex<Option<std::time::Instant>> = Mutex::new(None);

/// How long one kernel read or write may take in all (ms): the volume's IrpTimeout less a margin, set from the hello.
/// Its later pieces aren't started past it, so the helper never answers a request the kernel may already have given
/// up on (and whose buffer it may have released).
pub static IO_BUDGET_MS: AtomicU64 = AtomicU64::new(50_000);

fn call(method: &str, params: J, sid: &str) -> Result<J, NTSTATUS> {
    call_by(method, params, sid, None)
}

fn call_by(method: &str, params: J, sid: &str, until: Option<std::time::Instant>) -> Result<J, NTSTATUS> {
    if reads_only(method) {
        return call_link(method, params, sid, until);
    }
    // A change: what was kept of the other computer's files is dropped before it is sent and again once it is answered,
    // and so are the read-ahead buffers of the files it names (a write, a size change, a rename, a delete).
    // Measured only under `--trace`: the time dropping what was kept, before and after the call.
    let traced = iotrace::TRACE.load(Ordering::Relaxed);
    let f0 = traced.then(std::time::Instant::now);
    let touched = if method == "mount.fsync" { Vec::new() } else { touched_paths(&params) };
    forget_attrs();
    forget_data(Some(&touched));
    let f1 = f0.map(|t| t.elapsed());
    let r = call_link(method, params, sid, until);
    let f2 = traced.then(std::time::Instant::now);
    forget_attrs();
    forget_data(Some(&touched));
    if let (Some(a), Some(b)) = (f1, f2) {
        FORGET.with(|c| c.set(a + b.elapsed()));
    }
    r
}

thread_local! {
    /// The measurement's (`--trace`): this thread's last change call's time dropping what was kept, before and after it.
    static FORGET: std::cell::Cell<std::time::Duration> = const { std::cell::Cell::new(std::time::Duration::ZERO) };
}

/// After a change of leases: the read-ahead buffers of every handle whose lease is no longer live dropped, and the calls
/// they have on their way thrown away when they arrive, never waited for (readahead.rs). Nothing is served from a buffer
/// of an unleased handle in any case (each copy out checks the lease); this lets go of its bytes and its budget at once.
pub fn drop_unleased_data() {
    for h in st().handles.lock().unwrap().iter() {
        let c = unsafe { &*(*h as *const Ctx) };
        if !c.dir && !live(&c.sid) {
            c.ra.drop_all();
            *c.first.lock().unwrap() = None;
        }
    }
}

/// The paths a request names (`path`, and a rename's `from` and `to`).
fn touched_paths(params: &J) -> Vec<String> {
    let mut out = Vec::new();
    for k in ["path", "from", "to"] {
        if let Some(p) = params.get(k).and_then(|v| v.str()) {
            out.push(p.to_string());
        }
    }
    out
}

/// The read-ahead buffers and the first bytes (kept.rs) of these paths dropped (all of them when `paths` is None): each file open at or inside a
/// named path, whatever the spelling's case. Never held while a buffer's own lock is waited on.
fn forget_data(paths: Option<&[String]>) {
    let low: Option<Vec<String>> = paths.map(|ps| ps.iter().map(|p| p.to_lowercase()).collect());
    if low.as_ref().is_some_and(|l| l.is_empty()) {
        return;
    }
    for h in st().handles.lock().unwrap().iter() {
        let c = unsafe { &*(*h as *const Ctx) };
        if c.dir {
            continue;
        }
        let hit = match &low {
            None => true,
            Some(ps) => {
                let here = c.path.lock().unwrap().to_lowercase();
                ps.iter().any(|p| here == *p || here.starts_with(&format!("{p}/")))
            }
        };
        if hit {
            c.ra.drop_all();
            *c.first.lock().unwrap() = None;
        }
    }
}

fn call_link(method: &str, mut params: J, sid: &str, until: Option<std::time::Instant>) -> Result<J, NTSTATUS> {
    if let J::Object(m) = &mut params {
        m.insert("as".into(), s(sid));
    }
    if pending_of().is_none() {
        return st().link.call_by(method, params, until);
    }
    // On a dispatcher thread: at most DISPATCH_WAITING_MAX of them wait on the link at once.
    let n = DISPATCH_WAITING.fetch_add(1, Ordering::SeqCst);
    struct Waiting;
    impl Drop for Waiting {
        fn drop(&mut self) {
            DISPATCH_WAITING.fetch_sub(1, Ordering::SeqCst);
        }
    }
    let _w = Waiting;
    if n >= DISPATCH_WAITING_MAX {
        busy_refused();
        return Err(STATUS_NETWORK_BUSY);
    }
    st().link.call_by(method, params, until)
}

/// One refusal for the cap above: the caller sees "the network is busy" (STATUS_NETWORK_BUSY), and the log says why.
fn busy_refused() {
    let n = BUSY_REFUSED.fetch_add(1, Ordering::SeqCst) + 1;
    let mut at = BUSY_LOGGED_AT.lock().unwrap();
    if at.map(|t| t.elapsed() >= std::time::Duration::from_secs(1)).unwrap_or(true) {
        *at = Some(std::time::Instant::now());
        BUSY_REFUSED.store(0, Ordering::SeqCst);
        eprintln!("moss-mount: the other computer is answering slowly and {DISPATCH_WAITING_MAX} requests are already waiting on it: {n} more refused as \"the network is busy\" (try again shortly)");
    }
}

const EPOCH_100NS: u64 = 116_444_736_000_000_000;
fn ft(ms: f64) -> u64 {
    EPOCH_100NS + (ms.max(0.0) * 10_000.0) as u64
}

fn fill(attr: &J, fi: *mut FileInfo) -> bool {
    let dir = attr.get("type").and_then(|t| t.str()) == Some("dir");
    let size = attr.get("size").and_then(|v| v.num()).unwrap_or(0.0) as u64;
    let m = attr.get("mtimeMs").and_then(|v| v.num()).unwrap_or(0.0);
    let c = attr.get("ctimeMs").and_then(|v| v.num()).unwrap_or(m);
    let id = attr.get("id").and_then(|v| v.str()).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    if !fi.is_null() {
        unsafe {
            *fi = FileInfo {
                FileAttributes: if dir { FILE_ATTRIBUTE_DIRECTORY } else { FILE_ATTRIBUTE_ARCHIVE },
                ReparseTag: 0,
                AllocationSize: (size + 4095) / 4096 * 4096,
                FileSize: size,
                CreationTime: ft(c),
                LastAccessTime: ft(m),
                LastWriteTime: ft(m),
                ChangeTime: ft(c),
                IndexNumber: id,
                HardLinks: 0,
                EaSize: 0,
            };
        }
    }
    dir
}

/// What the helper keeps of the other computer's files (kept.rs): attributes by lease and path for the hello's
/// `cache.attrTtlMs`/`entryTtlMs` (the contract's short lifetimes, as the Linux helper keeps them; 0 keeps nothing),
/// small files' data from listings in data mode, and each handle's first bytes. An open's security lookup, its open and
/// the file information asked after it then cost one round trip, not one each; after a listing, none.
fn kept() -> &'static Kept {
    static K: OnceLock<Kept> = OnceLock::new();
    K.get_or_init(|| Kept::new(0))
}

pub fn set_keep(ms: u64) {
    kept().set_keep(ms);
}

/// Every kept attribute and listing's data dropped: on any change this helper sends, and on the engine's invalidation.
pub fn forget_attrs() {
    kept().forget();
}

/// The calls that change nothing on the other computer: the rest drop what is kept.
fn reads_only(method: &str) -> bool {
    matches!(method, "mount.getattr" | "mount.read" | "mount.readdir" | "mount.statfs" | "mount.open")
}

fn getattr(path: &str, sid: &str) -> Result<J, NTSTATUS> {
    let r = kept().getattr(sid, path, || {
        let at = std::time::Instant::now();
        let r = call("mount.getattr", obj(vec![("path", s(path))]), sid);
        iotrace::add_mount("getattr", at.elapsed());
        let a = r?.get("attr").filter(|a| !a.is_null()).cloned();
        if a.as_ref().is_some_and(|a| a.get("type").and_then(|t| t.str()) == Some("dir")) {
            kept::note_folder(sid, path);
        }
        Ok(a)
    })?;
    // "Not there" is never kept (the contract's negativeTtlMs is 0).
    r.ok_or(STATUS_OBJECT_NAME_NOT_FOUND)
}

/// What an open's security lookup brought for the open after it, on the same dispatcher thread (WinFsp asks the
/// security of the name and then opens it within one Create): the file's attributes and its first bytes.
struct Ahead {
    sid: String,
    path: String,
    gen: u64,
    attr: J,
    first: Option<First>,
}
thread_local! {
    static AHEAD: std::cell::RefCell<Option<Ahead>> = const { std::cell::RefCell::new(None) };
}

/// Whether the Create being served opens an existing file to read its data (never a folder, a new file or a rename's
/// target folder): then its lookup asks `mount.open`, which brings the attributes and the first bytes together.
fn opens_to_read() -> bool {
    unsafe {
        let oc = (st().wf.get_operation_context)();
        if oc.is_null() || (*oc).Request.is_null() {
            return false;
        }
        let rq = (*oc).Request;
        let kind = std::ptr::read_unaligned(rq.add(REQ_KIND) as *const u32);
        let options = std::ptr::read_unaligned(rq.add(REQ_CREATE_OPTIONS) as *const u32);
        let desired = std::ptr::read_unaligned(rq.add(REQ_CREATE_DESIRED_ACCESS) as *const u32);
        let flags = std::ptr::read_unaligned(rq.add(REQ_CREATE_FLAGS) as *const u32);
        kind == KIND_CREATE
            && options >> 24 == FILE_OPEN
            && options & FILE_DIRECTORY_FILE == 0
            && flags & REQ_CREATE_OPEN_TARGET_DIRECTORY == 0
            && desired & (FILE_READ_DATA | GENERIC_READ | GENERIC_ALL | MAXIMUM_ALLOWED) != 0
    }
}

/// The lookup of a file opened to be read whose attributes aren't kept: one `mount.open` in place of the getattr it would
/// send (attributes and the first `OPEN_INLINE` bytes: a small file's reads, its end included, then cost nothing more),
/// its bytes left for the open that follows. None: not asked, or not answered in a way that stands for a getattr (a
/// folder, a read refused, an engine without it): the caller asks `mount.getattr` as before (or has it kept).
fn look_ahead(path: &str, sid: &str) -> Option<Result<J, NTSTATUS>> {
    // Kept attributes answer the lookup with no call at all (the open then takes kept bytes, or its first read fetches
    // them): `mount.open` only stands in for the getattr an open would send anyway; never for a path seen as a folder.
    if kept().keep().is_zero() || kept().attr(sid, path).is_some() || !opens_to_read() || kept::folder_hint(sid, path) {
        return None;
    }
    let gen = kept().gen();
    let at = std::time::Instant::now();
    let r = call("mount.open", obj(vec![("path", s(path)), ("length", u(kept::OPEN_INLINE))]), sid);
    iotrace::add_mount("open", at.elapsed());
    let r = match r {
        Ok(r) => r,
        // What a getattr would have answered too, or a wait it would only repeat.
        Err(e) if e == STATUS_OBJECT_NAME_NOT_FOUND || e == STATUS_IO_TIMEOUT || e == STATUS_NETWORK_BUSY => return Some(Err(e)),
        Err(e) => {
            if e == STATUS_FILE_IS_A_DIRECTORY {
                kept::note_folder(sid, path);
                iotrace::add_mount("openDir", std::time::Duration::ZERO);
            }
            return None;
        }
    };
    let attr = r.get("attr").filter(|a| !a.is_null())?.clone();
    kept().put_attr(gen, at, sid, path, &attr);
    let data = b64_decode(r.get("data").and_then(|d| d.str()).unwrap_or("")).unwrap_or_default();
    let eof = r.get("eof").and_then(|e| e.boolean()).unwrap_or(false);
    // A small file's whole bytes kept by their stamp too: the program's next open of it (a stat and then a read, a file
    // read twice) takes them instead of asking again, while they last.
    if eof && kept::stamp(&attr).is_some_and(|st| st.size() <= kept::SMALL && st.size() == data.len() as u64) {
        kept().put_data(gen, at, sid, path, &attr, data.clone());
    }
    let first = kept().first_of_read(gen, at, &attr, data, eof);
    AHEAD.with(|a| *a.borrow_mut() = Some(Ahead { sid: sid.to_string(), path: path.to_string(), gen, attr: attr.clone(), first }));
    Some(Ok(attr))
}

/// What this thread's lookup left for an open of `path` by `sid`: nothing once anything kept was dropped after it was
/// asked for (`gen`, the open's own snapshot).
fn take_ahead(path: &str, sid: &str, gen: u64) -> Option<Ahead> {
    let a = AHEAD.with(|a| a.borrow_mut().take())?;
    (a.sid == sid && a.path == path && a.gen == gen).then_some(a)
}

fn put_sd(sd: PVOID, psize: *mut usize) -> NTSTATUS {
    if psize.is_null() {
        return STATUS_SUCCESS;
    }
    let cur = st().sd.read().unwrap();
    let have = unsafe { *psize };
    unsafe { *psize = cur.len() };
    if sd.is_null() {
        return STATUS_SUCCESS;
    }
    if have < cur.len() {
        return STATUS_BUFFER_OVERFLOW;
    }
    unsafe { std::ptr::copy_nonoverlapping(cur.as_ptr(), sd as *mut u8, cur.len()) };
    STATUS_SUCCESS
}

macro_rules! tri {
    ($e:expr) => {
        match $e {
            Ok(v) => v,
            Err(st) => return st,
        }
    };
}

unsafe extern "C" fn get_volume_info(_fs: *mut FileSystem, vi: *mut VolumeInfo) -> NTSTATUS {
    let label: Vec<u16> = "MOSS".encode_utf16().collect();
    let mut v = VolumeInfo { TotalSize: 1 << 40, FreeSize: 1 << 39, VolumeLabelLength: (label.len() * 2) as u16, VolumeLabel: [0; 32] };
    v.VolumeLabel[..label.len()].copy_from_slice(&label);
    std::ptr::write(vi, v);
    STATUS_SUCCESS
}

unsafe extern "C" fn get_security_by_name(_fs: *mut FileSystem, name: PWSTR, pattr: *mut u32, sd: PVOID, psize: *mut usize) -> NTSTATUS {
    let _t = iotrace::timed_mount("secByName");
    // Refused first, locally: an opener outside the live leases never reaches a lookup or the link.
    let who = opener();
    if !live(&who) {
        eprintln!("moss-mount: refused opener {who}");
        return refusal(&who);
    }
    let path = tri!(rel(name));
    AHEAD.with(|a| *a.borrow_mut() = None);
    let a = match look_ahead(&path, &who) {
        Some(r) => tri!(r),
        None => tri!(getattr(&path, &who)),
    };
    if !pattr.is_null() {
        *pattr = if a.get("type").and_then(|t| t.str()) == Some("dir") { FILE_ATTRIBUTE_DIRECTORY } else { FILE_ATTRIBUTE_ARCHIVE };
    }
    put_sd(sd, psize)
}

/// Whether the lease may open one more handle (counted when it does: `new_ctx`).
fn room(sid: &str) -> Result<(), NTSTATUS> {
    let n = st().opens.lock().unwrap().get(sid).copied().unwrap_or(0);
    if n >= OPEN_MAX {
        eprintln!("moss-mount: an open refused: {sid} holds {n} handles (the cap)");
        return Err(STATUS_TOO_MANY_OPENED_FILES);
    }
    Ok(())
}

/// Handles made since the mount began (for the invalidation's log line).
static OPENS_SEEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// `gen`: what is kept as of when the open began (kept.rs). First bytes given to an open that a drop came after are let
/// go once the handle is in the set the drops walk: a drop's generation is bumped before it walks the handles, so either
/// the check below sees it or the walk sees the handle.
fn new_ctx(path: String, dir: bool, sid: String, size0: u64, first: Option<First>, gen: u64, pfc: *mut PVOID) {
    OPENS_SEEN.fetch_add(1, Ordering::Relaxed);
    *st().opens.lock().unwrap().entry(sid.clone()).or_insert(0) += 1;
    remember(&path);
    let b = Box::new(Ctx { path: Mutex::new(path), dir, sid, listing: Mutex::new(None), ra: ReadAhead::new(readahead::global_budget()), io: Arc::new(Io::new()), first: Arc::new(Mutex::new(first)), size0 });
    let p = Box::into_raw(b);
    st().handles.lock().unwrap().insert(p as usize);
    if kept().gen() != gen {
        if let Ok(mut f) = unsafe { &*p }.first.lock() {
            *f = None;
        }
    }
    unsafe { *pfc = p as PVOID };
    // No data cached in the kernel for this handle (the Create response's DisableCache bit, offset 124: Version, Size,
    // Kind, Hint, IoStatus, then UserContext, UserContext2, GrantedAccess, the descriptor's buffer, FileInfo, FileName):
    // every read and write of every handle reaches the helper, so a dropped lease reaches it too.
    unsafe {
        let oc = (st().wf.get_operation_context)();
        if !oc.is_null() && !(*oc).Response.is_null() {
            let flags = (*oc).Response.add(RSP_CREATE_FLAGS) as *mut u32;
            std::ptr::write_unaligned(flags, std::ptr::read_unaligned(flags) | 1);
        }
    }
}

unsafe extern "C" fn create(_fs: *mut FileSystem, name: PWSTR, options: u32, _granted: u32, _attrs: u32, _sd: PVOID, _alloc: u64, pfc: *mut PVOID, fi: *mut FileInfo) -> NTSTATUS {
    let _t = iotrace::timed_mount("create");
    AHEAD.with(|a| *a.borrow_mut() = None);
    let path = tri!(rel(name));
    let sid = opener();
    if !live(&sid) {
        eprintln!("moss-mount: refused opener {sid}");
        return refusal(&sid);
    }
    if st().held_off.load(Ordering::SeqCst) > 0 {
        return STATUS_CANT_WAIT;
    }
    tri!(room(&sid));
    let dir = options & FILE_DIRECTORY_FILE != 0;
    // The descriptor WinFsp computed for the new file (from the parent's, with the creator as owner) is ignored:
    // every file shows the one descriptor of the mount, owned by SYSTEM.
    let r = if dir { call("mount.mkdir", obj(vec![("path", s(&path))]), &sid) } else { call("mount.create", obj(vec![("path", s(&path)), ("exclusive", J::Bool(true))]), &sid) };
    let r = tri!(r);
    let attr = r.get("attr").cloned().unwrap_or(J::Null);
    fill(&attr, fi);
    new_ctx(path, dir, sid, 0, None, kept().gen(), pfc);
    STATUS_SUCCESS
}

unsafe extern "C" fn open(_fs: *mut FileSystem, name: PWSTR, _options: u32, granted: u32, pfc: *mut PVOID, fi: *mut FileInfo) -> NTSTATUS {
    let _t = iotrace::timed_mount("open");
    let path = tri!(rel(name));
    let sid = opener();
    let gen = kept().gen();
    // What this Create's security lookup brought (taken in any case: it is for this open or none).
    let ahead = take_ahead(&path, &sid, gen);
    if !live(&sid) {
        eprintln!("moss-mount: refused opener {sid}");
        return refusal(&sid);
    }
    if st().held_off.load(Ordering::SeqCst) > 0 {
        return STATUS_CANT_WAIT;
    }
    tri!(room(&sid));
    // The lookup's `mount.open` answer, else kept attributes (no call), else the getattr: an open never asks more than
    // the baseline's one getattr, and nothing when kept attributes answer it.
    let (a, first) = match ahead {
        Some(x) => (x.attr, x.first),
        None => (tri!(getattr(&path, &sid)), None),
    };
    let dir = fill(&a, fi);
    let size0 = a.get("size").and_then(|v| v.num()).unwrap_or(0.0) as u64;
    // A file opened to read its data takes kept bytes of the same stamp (a listing's in data mode, an earlier read's).
    let first = if dir || granted & (FILE_READ_DATA | GENERIC_READ | GENERIC_ALL) == 0 {
        None
    } else {
        first.or_else(|| {
            let f = kept().first_for(&sid, &path, &a);
            if f.is_some() {
                iotrace::add_mount("openKept", std::time::Duration::ZERO);
            }
            f
        })
    };
    new_ctx(path, dir, sid, size0, first, gen, pfc);
    STATUS_SUCCESS
}

unsafe extern "C" fn overwrite(_fs: *mut FileSystem, fc: PVOID, _attrs: u32, _replace: u8, _alloc: u64, fi: *mut FileInfo) -> NTSTATUS {
    let c = ctx(fc);
    let _t = iotrace::timed(&c.io, "overwrite");
    tri!(check(c));
    let path = c.path.lock().unwrap().clone();
    let r = tri!(call("mount.setattr", obj(vec![("path", s(&path)), ("size", u(0))]), &c.sid));
    fill(r.get("attr").unwrap_or(&J::Null), fi);
    STATUS_SUCCESS
}

unsafe extern "C" fn cleanup(_fs: *mut FileSystem, fc: PVOID, _name: PWSTR, flags: u32) {
    let _t = iotrace::timed_mount("cleanup");
    let c = ctx(fc);
    inject::note(|| format!("cleanup {} flags={flags:#x} leased={}", c.path.lock().unwrap(), check(c).is_ok()));
    // A delete-on-close is a request like any other: refused here once the handle's lease is dropped.
    if flags & FSP_CLEANUP_DELETE != 0 && check(c).is_ok() {
        let path = c.path.lock().unwrap().clone();
        let _ = call(if c.dir { "mount.rmdir" } else { "mount.unlink" }, obj(vec![("path", s(&path))]), &c.sid);
    }
}

unsafe extern "C" fn close(_fs: *mut FileSystem, fc: PVOID) {
    let _t = iotrace::timed_mount("close");
    st().handles.lock().unwrap().remove(&(fc as usize));
    let b = Box::from_raw(fc as *mut Ctx);
    // Nothing is kept after close; a call still on its way is thrown away when it comes.
    b.ra.close();
    if let Some((_, l)) = b.listing.lock().unwrap().as_ref() {
        st().listed.fetch_sub(l.len(), Ordering::SeqCst);
    }
    if let Some(n) = st().opens.lock().unwrap().get_mut(&b.sid) {
        *n = n.saturating_sub(1);
    }
    iotrace::closed(&b.io);
    drop(b);
}

/// The request being served, for an answer sent later: its Hint and Kind (None outside a WinFsp callback).
fn pending_of() -> Option<(u64, u32)> {
    unsafe {
        let oc = (st().wf.get_operation_context)();
        if oc.is_null() || (*oc).Request.is_null() {
            return None;
        }
        Some((std::ptr::read_unaligned((*oc).Request.add(REQ_HINT) as *const u64), std::ptr::read_unaligned((*oc).Request.add(REQ_KIND) as *const u32)))
    }
}

/// A pending request answered: status, bytes, and (a write) the file's information.
fn answer(fs: usize, hint: u64, kind: u32, status: NTSTATUS, n: u32, fi: Option<&FileInfo>) {
    let mut r = [0u8; RSP_SIZE];
    r[2..4].copy_from_slice(&(RSP_SIZE as u16).to_le_bytes());
    r[4..8].copy_from_slice(&kind.to_le_bytes());
    r[8..16].copy_from_slice(&hint.to_le_bytes());
    r[16..20].copy_from_slice(&n.to_le_bytes());
    r[20..24].copy_from_slice(&(status as u32).to_le_bytes());
    if let Some(f) = fi {
        unsafe { std::ptr::copy_nonoverlapping(f as *const FileInfo as *const u8, r.as_mut_ptr().add(RSP_WRITE_FILE_INFO), std::mem::size_of::<FileInfo>()) };
    }
    // After the mount's end the file system is being taken down: an answer late for it is dropped, never sent.
    if st().stopping.load(Ordering::SeqCst) {
        return;
    }
    unsafe { (st().wf.send_response)(fs as *mut FileSystem, r.as_mut_ptr()) };
}

/// One `mount.read` for the read-ahead's use (a direct read when it has a budget, a call ahead when it has none): the
/// lease is checked first, the answer's bytes, its end-of-file mark and the file's size as its attributes give it.
fn fetcher(path: String, sid: String, io: Arc<Io>) -> Fetch {
    Arc::new(move |offset: u64, want: usize, until: Option<std::time::Instant>| -> Result<Fetched, NTSTATUS> {
        if !live(&sid) {
            return Err(STATUS_ACCESS_DENIED);
        }
        let t0 = std::time::Instant::now();
        let r = call_by("mount.read", obj(vec![("path", s(&path)), ("offset", u(offset)), ("length", u(want as u64))]), &sid, until);
        let r = match r {
            Ok(r) => r,
            Err(e) => {
                iotrace::add(&io, "readCall", t0.elapsed(), 0);
                return Err(e);
            }
        };
        let data = b64_decode(r.get("data").and_then(|d| d.str()).unwrap_or("")).unwrap_or_default();
        iotrace::add(&io, "readCall", t0.elapsed(), data.len() as u64);
        let eof = r.get("eof").and_then(|e| e.boolean()).unwrap_or(false);
        let size = r.get("attr").and_then(|a| a.get("size")).and_then(|v| v.num()).map(|v| v as u64);
        Ok(Fetched { data, eof, size })
    })
}

/// A read, carried to the engine, through the handle's read-ahead (readahead.rs): a file read in order is asked for
/// ahead in 1 MiB calls; any other read is one direct request per megabyte, as it always was. The lease is checked
/// again first (it may have been dropped while this waited), and again before anything is served from the buffer.
#[allow(clippy::too_many_arguments)]
fn do_read(ra: &Arc<ReadAhead>, io: &Arc<Io>, first: &Arc<Mutex<Option<First>>>, size0: u64, path: &str, sid: &str, buf: *mut u8, offset: u64, len: u32, until: std::time::Instant) -> (NTSTATUS, u32) {
    if !live(sid) {
        return (STATUS_ACCESS_DENIED, 0);
    }
    if len == 0 {
        return (STATUS_SUCCESS, 0);
    }
    // A small file's read (its first): what turns data mode on (kept.rs).
    if offset == 0 && size0 <= kept::SMALL {
        kept().note_small_read(std::time::Instant::now());
    }
    let out = unsafe { std::slice::from_raw_parts_mut(buf, len as usize) };
    // The bytes the open was given, while they last; the lease checked before the copy out.
    {
        let mut f = first.lock().unwrap();
        let t0 = std::time::Instant::now();
        let served = f.as_ref().map(|k| k.serve(offset, &mut *out, kept().keep(), &|| live(sid)));
        match served {
            Some(Some(Ok(0))) => return (STATUS_END_OF_FILE, 0),
            Some(Some(Ok(n))) => {
                iotrace::add(io, "readKept", t0.elapsed(), n as u64);
                return (STATUS_SUCCESS, n as u32);
            }
            Some(Some(Err(e))) => return (e, 0),
            // Out of date, or a read they can't answer: dropped, and read as before.
            Some(None) => *f = None,
            None => {}
        }
    }
    // A small file's first read: the whole file in the one call the read costs anyway, kept by its stamp, so the read of
    // its end and the program's next open of it ask nothing more.
    if offset == 0 && size0 <= kept::SMALL && !kept().keep().is_zero() {
        return read_whole(io, first, size0, path, sid, out, until);
    }
    let fetch = fetcher(path.to_string(), sid.to_string(), io.clone());
    let max_age = std::time::Duration::from_millis(st().watched_max_ms.load(Ordering::SeqCst).min(readahead::AGE_MAX_MS));
    let alive = || live(sid);
    match ra.read(offset, out, &fetch, &alive, max_age, until) {
        Ok(0) => (STATUS_END_OF_FILE, 0),
        Ok(n) => (STATUS_SUCCESS, n as u32),
        Err(e) => (e, 0),
    }
}

/// The first read of a small file: one `mount.read` of the whole file (as long as the read asked or the file's size,
/// whichever is more; the contract's `MOUNT_IO_MAX` at most). When the answer is the whole file its bytes become the
/// handle's first bytes and are kept by their stamp (kept.rs); the read is served from them. Otherwise the bytes answer
/// this read as a direct read's would, and a failure is this read's.
#[allow(clippy::too_many_arguments)]
fn read_whole(io: &Arc<Io>, first: &Arc<Mutex<Option<First>>>, size0: u64, path: &str, sid: &str, out: &mut [u8], until: std::time::Instant) -> (NTSTATUS, u32) {
    let want = (out.len() as u64).max(size0).clamp(1, readahead::CHUNK as u64);
    let gen = kept().gen();
    let at = std::time::Instant::now();
    let r = call_by("mount.read", obj(vec![("path", s(path)), ("offset", u(0)), ("length", u(want))]), sid, Some(until));
    iotrace::add(io, "readWhole", at.elapsed(), 0);
    // A failure is this read's, as a direct read's would be (a read rule's refusal, a timeout).
    let r = match r {
        Ok(r) => r,
        Err(e) => return (e, 0),
    };
    let data = b64_decode(r.get("data").and_then(|d| d.str()).unwrap_or("")).unwrap_or_default();
    let eof = r.get("eof").and_then(|e| e.boolean()).unwrap_or(false);
    let attr = r.get("attr").filter(|a| !a.is_null()).cloned().unwrap_or(J::Null);
    let whole = eof && kept::stamp(&attr).is_some_and(|st| st.size() == data.len() as u64 && st.size() <= kept::SMALL);
    if whole {
        kept().put_data(gen, at, sid, path, &attr, data.clone());
        kept().put_attr(gen, at, sid, path, &attr);
        if let Some(f) = kept().first_of_read(gen, at, &attr, data.clone(), true) {
            let mut g = first.lock().unwrap();
            // Checked under the handle's lock: a drop bumps the generation before it clears the handles' bytes.
            *g = (kept().gen() == gen).then_some(f);
            if let Some(Some(r)) = g.as_ref().map(|k| k.serve(0, &mut *out, kept().keep(), &|| live(sid))) {
                return match r {
                    Ok(0) => (STATUS_END_OF_FILE, 0),
                    Ok(n) => (STATUS_SUCCESS, n as u32),
                    Err(e) => (e, 0),
                };
            }
            *g = None;
        }
    }
    // Not kept: these bytes answer this read as a direct read would have (the lease checked before the copy out).
    if !live(sid) {
        return (STATUS_ACCESS_DENIED, 0);
    }
    let n = data.len().min(out.len());
    out[..n].copy_from_slice(&data[..n]);
    if n == 0 { (STATUS_END_OF_FILE, 0) } else { (STATUS_SUCCESS, n as u32) }
}

/// A write, carried to the engine; the lease checked again first. Its sizes and times counted (iotrace.rs).
fn do_write(io: &Io, path: &str, sid: &str, buf: *const u8, offset: u64, len: u32, to_end: bool, constrained: bool, until: std::time::Instant) -> (NTSTATUS, u32, FileInfo) {
    let t0 = std::time::Instant::now();
    let (mut pieces, mut first) = (0u32, None);
    let out = write_pieces(io, &mut pieces, &mut first, path, sid, buf, offset, len, to_end, constrained, until);
    iotrace::write_done(io, len, pieces, first, t0.elapsed(), out.0);
    out
}

/// `do_write`'s work: the `mount.write` calls it sent counted in `pieces`, the time of a getattr sent first in `first`.
#[allow(clippy::too_many_arguments)]
fn write_pieces(io: &Io, pieces: &mut u32, first: &mut Option<std::time::Duration>, path: &str, sid: &str, buf: *const u8, offset: u64, len: u32, to_end: bool, constrained: bool, until: std::time::Instant) -> (NTSTATUS, u32, FileInfo) {
    let mut fi = FileInfo::default();
    if !live(sid) {
        return (STATUS_ACCESS_DENIED, 0, fi);
    }
    let mut off = offset;
    let mut len = len as u64;
    if to_end || constrained {
        let g0 = std::time::Instant::now();
        let a = getattr(path, sid);
        *first = Some(g0.elapsed());
        let a = match a { Ok(a) => a, Err(e) => return (e, 0, fi) };
        let size = a.get("size").and_then(|v| v.num()).unwrap_or(0.0) as u64;
        if to_end {
            off = size;
        }
        if constrained {
            if off >= size {
                fill(&a, &mut fi);
                return (STATUS_SUCCESS, 0, fi);
            }
            len = len.min(size - off);
        }
    }
    let mut done = 0u64;
    let mut last = J::Null;
    while done < len {
        let n = (len - done).min(1 << 20) as usize;
        let slice = unsafe { std::slice::from_raw_parts(buf.add(done as usize), n) };
        let p0 = std::time::Instant::now();
        *pieces += 1;
        let params = obj(vec![("path", s(path)), ("offset", u(off + done)), ("data", s(&b64_encode(slice)))]);
        let traced = iotrace::TRACE.load(Ordering::Relaxed);
        let e = if traced { p0.elapsed() } else { std::time::Duration::ZERO };
        let r = call_by("mount.write", params, sid, Some(until));
        iotrace::add(io, "writePiece", p0.elapsed(), n as u64);
        if traced {
            let (line, wait) = super::link::LAST_CALL.with(|c| c.get());
            iotrace::add_handle(io, "wEncode", e);
            iotrace::add_handle(io, "wLine", line);
            iotrace::add_handle(io, "wWait", wait);
            iotrace::add_handle(io, "wForget", FORGET.with(|c| c.take()));
        }
        match r {
            Ok(r) => last = r.get("attr").cloned().unwrap_or(J::Null),
            Err(e) => return (e, done as u32, fi),
        }
        done += n as u64;
    }
    if last.is_null() {
        last = match getattr(path, sid) { Ok(a) => a, Err(e) => return (e, done as u32, fi) };
    }
    fill(&last, &mut fi);
    (STATUS_SUCCESS, done as u32, fi)
}

/// When a kernel request taken now must have its answer (its later pieces aren't started past it).
fn io_until() -> std::time::Instant {
    std::time::Instant::now() + std::time::Duration::from_millis(IO_BUDGET_MS.load(Ordering::SeqCst))
}

// Reads and writes are answered LATER, from a thread of their own (the review's change 2): WinFsp's dispatcher threads
// never wait on the other computer, so an opener outside the leases is refused at once however many of a bot's
// requests are on their way. (Opens stay on the dispatcher's threads, at most DISPATCH_WAITING_MAX of them waiting.)
unsafe extern "C" fn read(fs: *mut FileSystem, fc: PVOID, buf: PVOID, offset: u64, len: u32, pbt: *mut u32) -> NTSTATUS {
    let until = io_until();
    let c = ctx(fc);
    tri!(check(c));
    let path = c.path.lock().unwrap().clone();
    let sid = c.sid.clone();
    let ra = c.ra.clone();
    let io = c.io.clone();
    let first = c.first.clone();
    let size0 = c.size0;
    if let Some((hint, kind)) = pending_of() {
        let (fsu, bufu) = (fs as usize, buf as usize);
        if !inject::no_thread(&path) && std::thread::Builder::new().name("mount-read".into()).spawn(move || {
            let t0 = std::time::Instant::now();
            let (status, n) = do_read(&ra, &io, &first, size0, &path, &sid, bufu as *mut u8, offset, len, until);
            iotrace::read_done(&io, len, n, t0.elapsed());
            answer(fsu, hint, kind, status, n, None);
        }).is_ok() {
            return STATUS_PENDING;
        }
        // No thread to answer it later: refused, never served on the dispatcher's own thread.
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    let t0 = std::time::Instant::now();
    let (status, n) = do_read(&ra, &c.io, &c.first, c.size0, &path, &sid, buf as *mut u8, offset, len, until);
    iotrace::read_done(&c.io, len, n, t0.elapsed());
    *pbt = n;
    status
}

unsafe extern "C" fn write(fs: *mut FileSystem, fc: PVOID, buf: PVOID, offset: u64, len: u32, to_end: u8, constrained: u8, pbt: *mut u32, fi: *mut FileInfo) -> NTSTATUS {
    let until = io_until();
    let c = ctx(fc);
    tri!(check(c));
    let path = c.path.lock().unwrap().clone();
    let sid = c.sid.clone();
    let io = c.io.clone();
    if let Some((hint, kind)) = pending_of() {
        let (fsu, bufu) = (fs as usize, buf as usize);
        let (te, co) = (to_end != 0, constrained != 0);
        // Measured only under `--trace`: the spawn's wait and the answer to the kernel.
        let s0 = iotrace::TRACE.load(Ordering::Relaxed).then(std::time::Instant::now);
        if !inject::no_thread(&path) && std::thread::Builder::new().name("mount-write".into()).spawn(move || {
            if let Some(t) = s0 {
                iotrace::add_handle(&io, "wSpawn", t.elapsed());
            }
            let (status, n, info) = do_write(&io, &path, &sid, bufu as *const u8, offset, len, te, co, until);
            let a0 = s0.map(|_| std::time::Instant::now());
            answer(fsu, hint, kind, status, n, Some(&info));
            if let Some(t) = a0 {
                iotrace::add_handle(&io, "wRespond", t.elapsed());
            }
        }).is_ok() {
            return STATUS_PENDING;
        }
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    let (status, n, info) = do_write(&c.io, &c.path.lock().unwrap().clone(), &c.sid, buf as *const u8, offset, len, to_end != 0, constrained != 0, until);
    *pbt = n;
    if !fi.is_null() {
        *fi = info;
    }
    status
}

unsafe extern "C" fn flush(_fs: *mut FileSystem, fc: PVOID, fi: *mut FileInfo) -> NTSTATUS {
    if fc.is_null() {
        return STATUS_SUCCESS;
    }
    let c = ctx(fc);
    let _t = iotrace::timed(&c.io, "flush");
    tri!(check(c));
    let path = c.path.lock().unwrap().clone();
    let _ = call("mount.fsync", obj(vec![("path", s(&path))]), &c.sid);
    let a = tri!(getattr(&path, &c.sid));
    fill(&a, fi);
    STATUS_SUCCESS
}

unsafe extern "C" fn get_file_info(_fs: *mut FileSystem, fc: PVOID, fi: *mut FileInfo) -> NTSTATUS {
    let c = ctx(fc);
    let _t = iotrace::timed(&c.io, "fileInfo");
    tri!(check(c));
    let path = c.path.lock().unwrap().clone();
    let a = tri!(getattr(&path, &c.sid));
    fill(&a, fi);
    STATUS_SUCCESS
}

unsafe extern "C" fn set_basic_info(_fs: *mut FileSystem, fc: PVOID, _attrs: u32, _ct: u64, _at: u64, wt: u64, _cht: u64, fi: *mut FileInfo) -> NTSTATUS {
    let c = ctx(fc);
    let _t = iotrace::timed(&c.io, "setBasic");
    tri!(check(c));
    let path = c.path.lock().unwrap().clone();
    if wt != 0 && wt != u64::MAX && wt > EPOCH_100NS {
        let ms = ((wt - EPOCH_100NS) / 10_000) as f64;
        let r = tri!(call("mount.setattr", obj(vec![("path", s(&path)), ("mtimeMs", crate::json::f(ms))]), &c.sid));
        fill(r.get("attr").unwrap_or(&J::Null), fi);
        return STATUS_SUCCESS;
    }
    let a = tri!(getattr(&path, &c.sid));
    fill(&a, fi);
    STATUS_SUCCESS
}

unsafe extern "C" fn set_file_size(_fs: *mut FileSystem, fc: PVOID, size: u64, set_alloc: u8, fi: *mut FileInfo) -> NTSTATUS {
    let c = ctx(fc);
    let _t = iotrace::timed(&c.io, if set_alloc != 0 { "setAlloc" } else { "setSize" });
    tri!(check(c));
    let path = c.path.lock().unwrap().clone();
    if set_alloc != 0 {
        let a = tri!(getattr(&path, &c.sid));
        fill(&a, fi);
        return STATUS_SUCCESS;
    }
    let r = tri!(call("mount.setattr", obj(vec![("path", s(&path)), ("size", u(size))]), &c.sid));
    fill(r.get("attr").unwrap_or(&J::Null), fi);
    STATUS_SUCCESS
}

unsafe extern "C" fn can_delete(_fs: *mut FileSystem, fc: PVOID, _name: PWSTR) -> NTSTATUS {
    let c = ctx(fc);
    inject::note(|| format!("can-delete {}", c.path.lock().unwrap()));
    tri!(check(c));
    if c.dir {
        let path = c.path.lock().unwrap().clone();
        let r = tri!(call("mount.readdir", obj(vec![("path", s(&path)), ("limit", u(1))]), &c.sid));
        if r.get("entries").and_then(|e| e.arr()).map(|a| !a.is_empty()).unwrap_or(false) {
            return STATUS_DIRECTORY_NOT_EMPTY;
        }
    }
    STATUS_SUCCESS
}

/// The new name of a rename in the spelling its folders have: Windows hands the new name's folders over in its own case
/// (`PROJECT\b.txt` for `project\b.txt`), and the other computer's paths keep theirs. Each folder of it takes the
/// spelling of the same folder in the old name, else in a path opened here; one met nowhere stays as given.
pub fn spelled_like(to: &str, from: &str, known: &[String]) -> String {
    let mut t: Vec<String> = to.split('/').map(|x| x.to_string()).collect();
    let f: Vec<&str> = from.split('/').collect();
    let folders = t.len().saturating_sub(1);
    for i in 0..folders {
        if i < f.len().saturating_sub(1) && t[i].to_lowercase() == f[i].to_lowercase() {
            t[i] = f[i].to_string();
            continue;
        }
        let want = t[..=i].join("/").to_lowercase();
        let found = known.iter().find_map(|k| {
            let ks: Vec<&str> = k.split('/').collect();
            (ks.len() > i && ks[..=i].join("/").to_lowercase() == want).then(|| ks[i].to_string())
        });
        if let Some(x) = found {
            t[i] = x;
        }
    }
    t.join("/")
}

#[cfg(test)]
mod spelled_tests {
    #[test]
    fn folders_keep_their_spelling() {
        let none: Vec<String> = vec![];
        assert_eq!(super::spelled_like("PROJECT/mnt-b.txt", "project/mnt-a.txt", &none), "project/mnt-b.txt");
        assert_eq!(super::spelled_like("PROJECT/SUB/x", "project/a", &["project/Sub/y".to_string()]), "project/Sub/x");
        assert_eq!(super::spelled_like("OTHER/x", "project/a", &none), "OTHER/x");
        assert_eq!(super::spelled_like("b.txt", "a.txt", &none), "b.txt");
        assert_eq!(super::spelled_like("Project/B.TXT", "project/a", &none), "project/B.TXT");
    }
}

unsafe extern "C" fn rename(_fs: *mut FileSystem, fc: PVOID, _name: PWSTR, new_name: PWSTR, replace: u8) -> NTSTATUS {
    let c = ctx(fc);
    tri!(check(c));
    // An invalidation under way goes first: a rename now is refused (try again), never let to hold it off.
    if st().invalidating.load(Ordering::SeqCst) > 0 {
        return STATUS_CANT_WAIT;
    }
    let from = c.path.lock().unwrap().clone();
    let to = {
        let given = tri!(rel(new_name));
        let known: Vec<String> = st().known.lock().unwrap().by_seq.values().rev().take(4096).cloned().collect();
        spelled_like(&given, &from, &known)
    };
    // A folder into its own descendant: refused here (Windows' own file systems refuse it too).
    if to.to_lowercase().starts_with(&format!("{}/", from.to_lowercase())) {
        return STATUS_INVALID_PARAMETER;
    }
    tri!(call("mount.rename", obj(vec![("from", s(&from)), ("to", s(&to)), ("noReplace", J::Bool(replace == 0))]), &c.sid));
    // Every handle open at or inside the renamed path now names its new place (a handle keeps meaning what it opened).
    let prefix = format!("{from}/");
    for h in st().handles.lock().unwrap().iter() {
        let other = &*(*h as *const Ctx);
        let mut p = other.path.lock().unwrap();
        if *p == from {
            *p = to.clone();
        } else if let Some(rest) = p.strip_prefix(&prefix) {
            *p = format!("{to}/{rest}");
        }
    }
    STATUS_SUCCESS
}

unsafe extern "C" fn get_security(_fs: *mut FileSystem, _fc: PVOID, sd: PVOID, psize: *mut usize) -> NTSTATUS {
    put_sd(sd, psize)
}

unsafe extern "C" fn set_security(_fs: *mut FileSystem, fc: PVOID, _info: u32, _sd: PVOID) -> NTSTATUS {
    let n = st().set_security_refused.fetch_add(1, Ordering::SeqCst) + 1;
    eprintln!("moss-mount: a change of a descriptor refused (#{n}, by {})", if fc.is_null() { String::new() } else { ctx(fc).sid.clone() });
    STATUS_ACCESS_DENIED
}

fn dir_info(name: &str, attr: &J) -> Vec<u8> {
    let w: Vec<u16> = name.encode_utf16().collect();
    let size = DIR_INFO_HEADER + w.len() * 2;
    let mut b = vec![0u8; size];
    b[0..2].copy_from_slice(&(size as u16).to_le_bytes());
    let mut fi = FileInfo::default();
    fill(attr, &mut fi);
    unsafe { std::ptr::copy_nonoverlapping(&fi as *const FileInfo as *const u8, b.as_mut_ptr().add(8), 72) };
    for (i, c) in w.iter().enumerate() {
        b[DIR_INFO_HEADER + i * 2..DIR_INFO_HEADER + i * 2 + 2].copy_from_slice(&c.to_le_bytes());
    }
    b
}

/// The most entries of one folder's listing kept for an open handle (the review's change 6): a peer's folder of millions
/// of entries shows its first ones, and the helper's memory stays bounded.
const LISTING_MAX: usize = 65_536;

/// Data mode's changes said once each (kept.rs): when listings start and stop bringing small files' data.
fn note_data_mode(on: bool) {
    static WAS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if WAS.swap(on, Ordering::SeqCst) != on {
        eprintln!("moss-mount: data mode {}", if on { "on: listings bring small files' data" } else { "off" });
    }
}

fn listing_of(c: &Ctx, path: &str) -> Result<Vec<(String, J)>, NTSTATUS> {
    let mut list: Vec<(String, J, Option<Vec<u8>>)> = Vec::new();
    let mut cookie: Option<String> = None;
    // In data mode (kept.rs) small files' whole data comes with their entries, kept for the opens that follow.
    let inline = kept().data_mode(std::time::Instant::now());
    note_data_mode(inline);
    // The inline bytes this listing holds until it is kept, at most `DATA_BYTES_MAX`.
    let mut budget = kept::InlineBudget::new();
    // Every entry's attributes are kept too, as of when the first page was asked for, unless something is dropped meanwhile.
    let (gen, at) = (kept().gen(), std::time::Instant::now());
    loop {
        let mut p = vec![("path", s(&path)), ("limit", u(1024))];
        if let Some(k) = &cookie {
            p.push(("cookie", s(k)));
        }
        if inline && !budget.spent() {
            p.push(("inlineMax", u(kept::SMALL)));
        }
        let r = call("mount.readdir", obj(p), &c.sid)?;
        for e in r.get("entries").and_then(|e| e.arr()).unwrap_or(&[]) {
            if let (Some(n), Some(a)) = (e.get("name").and_then(|n| n.str()), e.get("attr")) {
                let data = e.get("data").and_then(|d| d.str()).and_then(|d| b64_decode(d).ok()).filter(|d| budget.take(d.len()));
                if let Some(d) = &data {
                    iotrace::add_count("inline", std::time::Duration::ZERO, d.len() as u64);
                }
                list.push((n.to_string(), a.clone(), data));
            }
        }
        if list.len() >= LISTING_MAX {
            list.truncate(LISTING_MAX);
            eprintln!("moss-mount: a listing cut at {LISTING_MAX} entries ({path})");
            break;
        }
        match r.get("cookie").and_then(|k| k.str()) {
            Some(k) => cookie = Some(k.to_string()),
            None => break,
        }
    }
    // Hidden: a name this computer would read otherwise, and both of any two names that differ only in case.
    list.retain(|(n, _, _)| valid_name(n));
    let mut seen: std::collections::HashMap<String, usize> = Default::default();
    for (n, _, _) in &list {
        *seen.entry(n.to_lowercase()).or_insert(0) += 1;
    }
    list.retain(|(n, _, _)| seen.get(&n.to_lowercase()) == Some(&1));
    // What is shown is what is kept: each entry under the spelling the other computer gave, for this lease.
    kept().seed(gen, at, &c.sid, path, &list);
    let mut list: Vec<(String, J)> = list.into_iter().map(|(n, a, _)| (n, a)).collect();
    list.sort_by(|a, b| a.0.cmp(&b.0));
    if !path.is_empty() {
        let here = obj(vec![("id", s("1")), ("type", s("dir")), ("size", u(0)), ("mode", u(0o755)), ("mtimeMs", u(0)), ("ctimeMs", u(0)), ("nlink", u(1))]);
        list.insert(0, ("..".into(), here.clone()));
        list.insert(0, (".".into(), here));
    }
    Ok(list)
}

// Listings are answered LATER too, from a thread of their own (WinFsp allows it for ReadDirectory, as for reads and
// writes): a folder on a slow other computer never holds a dispatcher thread while its pages come.
unsafe extern "C" fn read_directory(fs: *mut FileSystem, fc: PVOID, _pattern: PWSTR, marker: PWSTR, buf: PVOID, len: u32, pbt: *mut u32) -> NTSTATUS {
    let c = ctx(fc);
    tri!(check(c));
    // The marker lives in the request, which the dispatcher reuses once this returns: copied now.
    let after = if marker.is_null() { None } else { Some(from_wide(marker)) };
    // A later page of a listing the handle already read is answered at once, here: nothing to wait for.
    if let Some(status) = page_from_held(c, after.as_deref(), buf, len, pbt) {
        return status;
    }
    if let Some((hint, kind)) = pending_of() {
        let (fsu, fcu, bufu) = (fs as usize, fc as usize, buf as usize);
        if std::thread::Builder::new().name("mount-list".into()).spawn(move || {
            let _t = iotrace::timed_mount("readDirFetch");
            let mut n = 0u32;
            // The handle's context outlives the request: WinFsp closes a handle only once its requests are answered.
            let status = unsafe { list_into(ctx(fcu as PVOID), after, bufu as PVOID, len, &mut n) };
            answer(fsu, hint, kind, status, n, None);
        }).is_ok() {
            return STATUS_PENDING;
        }
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    list_into(c, after, buf, len, pbt)
}

/// A later page from the listing the handle holds (kept.rs's `from_held`), the lease checked first; None when it must
/// be read afresh, or while the listing is being read (answered later, from a thread of its own: a dispatcher thread
/// never waits on the other computer).
unsafe fn page_from_held(c: &Ctx, after: Option<&str>, buf: PVOID, len: u32, pbt: *mut u32) -> Option<NTSTATUS> {
    let held = c.listing.try_lock().ok()?;
    let max = std::time::Duration::from_millis(st().watched_max_ms.load(Ordering::SeqCst));
    if !kept::from_held(held.as_ref().map(|(at, _)| *at), after.is_some(), max) {
        return None;
    }
    let _t = iotrace::timed_mount("readDirHeld");
    if let Err(e) = check(c) {
        return Some(e);
    }
    let list = &held.as_ref().unwrap().1;
    fill_page(list, after, buf, len, pbt);
    Some(STATUS_SUCCESS)
}

/// The entries after the marker into WinFsp's buffer, as many as fit; the end marked when all did.
unsafe fn fill_page(list: &[(String, J)], after: Option<&str>, buf: PVOID, len: u32, pbt: *mut u32) {
    let from = kept::page_start(list.iter().map(|(n, _)| n.as_str()), after);
    for (name, attr) in list.iter().skip(from) {
        let mut di = dir_info(name, attr);
        if (st().wf.add_dir_info)(di.as_mut_ptr(), buf, len, pbt) == 0 {
            return;
        }
    }
    (st().wf.add_dir_info)(std::ptr::null_mut(), buf, len, pbt);
}

/// One page of a folder's listing into WinFsp's buffer: the folder read afresh for a new enumeration (no marker).
unsafe fn list_into(c: &Ctx, after: Option<String>, buf: PVOID, len: u32, pbt: *mut u32) -> NTSTATUS {
    tri!(check(c));
    let path = c.path.lock().unwrap().clone();
    // A new enumeration (no marker) reads the folder afresh; its later calls page through what was read.
    let mut held = c.listing.lock().unwrap();
    let max = std::time::Duration::from_millis(st().watched_max_ms.load(Ordering::SeqCst));
    if after.is_none() || held.as_ref().map(|(at, _)| at.elapsed() > max).unwrap_or(true) {
        if let Some((_, old)) = held.take() {
            st().listed.fetch_sub(old.len(), Ordering::SeqCst);
        }
        let fresh = tri!(listing_of(c, &path));
        if st().listed.fetch_add(fresh.len(), Ordering::SeqCst) + fresh.len() > LISTED_MAX {
            st().listed.fetch_sub(fresh.len(), Ordering::SeqCst);
            eprintln!("moss-mount: a listing refused: the helper keeps {LISTED_MAX} entries at most across its open folders");
            return STATUS_INSUFFICIENT_RESOURCES;
        }
        *held = Some((std::time::Instant::now(), fresh));
    }
    let list = &held.as_ref().unwrap().1;
    fill_page(list, after.as_deref(), buf, len, pbt);
    STATUS_SUCCESS
}

pub fn interface() -> Interface {
    let mut i = Interface([0usize; 64]);
    i.0[I_GET_VOLUME_INFO] = get_volume_info as usize;
    i.0[I_GET_SECURITY_BY_NAME] = get_security_by_name as usize;
    i.0[I_CREATE] = create as usize;
    i.0[I_OPEN] = open as usize;
    i.0[I_OVERWRITE] = overwrite as usize;
    i.0[I_CLEANUP] = cleanup as usize;
    i.0[I_CLOSE] = close as usize;
    i.0[I_READ] = read as usize;
    i.0[I_WRITE] = write as usize;
    i.0[I_FLUSH] = flush as usize;
    i.0[I_GET_FILE_INFO] = get_file_info as usize;
    i.0[I_SET_BASIC_INFO] = set_basic_info as usize;
    i.0[I_SET_FILE_SIZE] = set_file_size as usize;
    i.0[I_CAN_DELETE] = can_delete as usize;
    i.0[I_RENAME] = rename as usize;
    i.0[I_GET_SECURITY] = get_security as usize;
    i.0[I_SET_SECURITY] = set_security as usize;
    i.0[I_READ_DIRECTORY] = read_directory as usize;
    i
}


/// CI only (feature `test-inject`, never in a package: the packages are built without features): failures the rows
/// can't cause from outside. A read or write of a file named `.moss-test-nothread` behaves as if no thread could be
/// started for it; an invalidation naming `.moss-test-hold` stays pending for 8 s before it asks WinFsp's lock.
mod inject {
    #[cfg(feature = "test-inject")]
    fn named(path: &str, name: &str) -> bool {
        path.rsplit(['/', '\\']).next().is_some_and(|n| n.eq_ignore_ascii_case(name))
    }
    #[cfg(feature = "test-inject")]
    pub fn no_thread(path: &str) -> bool {
        named(path, ".moss-test-nothread")
    }
    #[cfg(not(feature = "test-inject"))]
    pub fn no_thread(_path: &str) -> bool {
        false
    }
    #[cfg(feature = "test-inject")]
    pub fn hold(list: &[String]) {
        if list.iter().any(|p| named(p, ".moss-test-hold")) {
            std::thread::sleep(std::time::Duration::from_secs(8));
        }
    }
    #[cfg(not(feature = "test-inject"))]
    pub fn hold(_list: &[String]) {}
    /// A line for the rows (the engine's log), in the CI-only build alone.
    #[cfg(feature = "test-inject")]
    pub fn note(f: impl FnOnce() -> String) {
        eprintln!("moss-mount: inject: {}", f());
    }
    #[cfg(not(feature = "test-inject"))]
    pub fn note(_f: impl FnOnce() -> String) {}
}
