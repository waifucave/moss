//! Which bubblewrap the launcher may start (the rule the security review approved on 2026-12-02).
//!
//! The launcher's AppArmor entry is `flags=(unconfined)` with `userns`, and whatever the launcher execs keeps that
//! profile: the FIXED list below is what keeps that program bubblewrap. A path is accepted only when, resolved one name
//! at a time as the kernel would:
//!   - it is one of the agent runtime's own bubblewrap paths, spelled as the runtime spells it;
//!   - every folder the resolution passes through (the candidate's own folders, any a link leads through, and so every
//!     folder above the real path) is root's and writable by no group or other, and every link on the way is root's;
//!   - the file it ends at is a plain file, root's, writable by no group or other, neither setuid nor setgid (a guard
//!     against mistakes: root isn't mapped in the launcher's namespace, so the kernel ignores the bits there today);
//!   - the file's real name is `bwrap` (a guard against a root-placed link from a listed name to another program).
//! A group-writable folder on the way (Debian's `staff` /usr/local/bin) refuses the path: no live folder, never a weaker
//! one. The launcher then execs THE FILE IT CHECKED: an `O_PATH` descriptor opened at the end of the walk and checked
//! with `fstat`, run with `execveat(fd, "", …, AT_EMPTY_PATH)`, so a swap after the check can't change what runs (only
//! root could make one anyway).
//!
//! Each candidate is checked on its own, so two spellings of one file (/bin/bwrap and /usr/bin/bwrap on merged-usr)
//! are each checked and each printed: the engine compares the runtime's spelling with these lines.
//!
//! Not done, and why: naming the bubblewrap paths in the AppArmor entry (the entry is unconfined, so exec rules in it
//! aren't enforced; this check is the boundary); `PR_SET_NO_NEW_PRIVS` before the exec (to be measured on Ubuntu
//! first: AppArmor restricts profile changes at exec under it, and bubblewrap's own profile attaches at that exec).
use std::ffi::OsString;
use std::fs::Metadata;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

/// The agent runtime's bubblewrap paths, in its order (`BWRAP_SYSTEM_PATHS`, packages/runtime/src/sandbox/linux-bwrap.ts:
/// its `findBwrap` takes the first that exists). Never a PATH search.
pub const CANDIDATES: &[&str] = &["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"];
/// As the kernel's own limit on links followed in one lookup.
const MAX_LINKS: usize = 40;

pub enum Check {
    /// Some name on the way doesn't exist.
    Absent,
    /// It exists and fails the rule; the reason, for stderr.
    Refused(String),
    /// It passes: the file itself, open with `O_PATH`, and its real path.
    Passed(OwnedFd, PathBuf),
}

/// The owner id root's files show here. In the system's own user namespace, 0. In a user namespace that maps no id to
/// root (a session's network namespace, which the engine hands a command ahead of this launcher when the session keeps
/// its local ports), root's files show as the overflow id instead, and only that id is taken for root's: the engine
/// checked the same path from outside the namespace (`--bwrap-paths`, run in the system's namespace) before it handed
/// the stage over. Root's own id still counts; nothing else does.
///
/// Read once, at the first check, which is before the launcher makes its own namespace (`args`, `namespace`).
pub fn is_roots(uid: u32) -> bool {
    static ROOT_SHOWS_AS: std::sync::OnceLock<Option<u32>> = std::sync::OnceLock::new();
    uid == 0 || *ROOT_SHOWS_AS.get_or_init(root_unmapped_shows_as) == Some(uid)
}

/// The overflow id when this process's user namespace maps no id to root's (`/proc/self/uid_map` has no range whose
/// outside ids hold 0); None in the system's namespace, or when either file can't be read (the strict check).
fn root_unmapped_shows_as() -> Option<u32> {
    let map = std::fs::read_to_string("/proc/self/uid_map").ok()?;
    if root_mapped(&map) {
        return None;
    }
    std::fs::read_to_string("/proc/sys/kernel/overflowuid").ok()?.trim().parse().ok()
}

/// Whether a `uid_map` maps some id here to root's id outside (a range whose outside ids start at 0, the only way one holds 0).
/// An unreadable line, or no range at all (a namespace whose map isn't written yet, where every file shows as the
/// overflow id's, the user's own too), counts as mapping root: the strict check stays.
pub fn root_mapped(uid_map: &str) -> bool {
    let mut ranges = 0;
    for line in uid_map.lines() {
        let f: Vec<&str> = line.split_whitespace().collect();
        if f.is_empty() {
            continue;
        }
        let (Some(Ok(outside)), Some(Ok(len))) = (f.get(1).map(|v| v.parse::<u64>()), f.get(2).map(|v| v.parse::<u64>())) else {
            return true;
        };
        if outside == 0 && len > 0 {
            return true;
        }
        ranges += 1;
    }
    ranges == 0
}

fn roots_alone(m: &Metadata) -> bool {
    is_roots(m.uid()) && m.mode() & 0o022 == 0
}

fn folder(p: &Path, m: &Metadata) -> Result<(), String> {
    if !m.is_dir() {
        return Err(format!("{} is not a folder", p.display()));
    }
    if !roots_alone(m) {
        return Err(format!("the folder {} is not root's alone (owner {}, mode {:o})", p.display(), m.uid(), m.mode() & 0o7777));
    }
    Ok(())
}

/// The last name's file: a plain file, root's alone, no setuid or setgid bit.
fn file(p: &Path, m: &Metadata) -> Result<(), String> {
    if !m.file_type().is_file() {
        return Err(format!("{} is not a plain file", p.display()));
    }
    if !roots_alone(m) {
        return Err(format!("{} is not root's alone (owner {}, mode {:o})", p.display(), m.uid(), m.mode() & 0o7777));
    }
    if m.mode() & (libc::S_ISUID | libc::S_ISGID) as u32 != 0 {
        return Err(format!("{} is setuid or setgid (mode {:o})", p.display(), m.mode() & 0o7777));
    }
    Ok(())
}

fn lstat(p: &Path) -> Result<Option<Metadata>, String> {
    match std::fs::symlink_metadata(p) {
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", p.display())),
    }
}

/// Pushes a path's names onto the stack of names still to resolve, so the first name is popped first.
fn push_names(stack: &mut Vec<OsString>, p: &Path) {
    let names: Vec<OsString> = p
        .components()
        .filter_map(|c| match c {
            Component::Normal(n) => Some(n.to_os_string()),
            Component::ParentDir => Some(OsString::from("..")),
            _ => None,
        })
        .collect();
    stack.extend(names.into_iter().rev());
}

/// Checks one candidate. Err: the answer couldn't be read (a name on the way can't be looked at), which the caller
/// treats as "couldn't decide", never as a pass.
pub fn check(candidate: &str) -> Result<Check, String> {
    let mut cur = PathBuf::from("/");
    match lstat(&cur)? {
        Some(m) => {
            if let Err(why) = folder(&cur, &m) {
                return Ok(Check::Refused(why));
            }
        }
        None => return Err("/ can't be read".into()),
    }
    let mut stack = Vec::new();
    push_names(&mut stack, Path::new(candidate));
    let mut links = 0;
    let end = loop {
        let Some(name) = stack.pop() else { return Ok(Check::Refused(format!("{candidate} resolves to a folder"))) };
        if name == ".." {
            // `cur` is real and each folder above it was checked on the way in.
            cur.pop();
            continue;
        }
        let p = cur.join(&name);
        let Some(m) = lstat(&p)? else { return Ok(Check::Absent) };
        if m.file_type().is_symlink() {
            links += 1;
            if links > MAX_LINKS {
                return Ok(Check::Refused(format!("{candidate}: too many links")));
            }
            if !is_roots(m.uid()) {
                return Ok(Check::Refused(format!("the link {} is not root's", p.display())));
            }
            let to = std::fs::read_link(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            if to.is_absolute() {
                cur = PathBuf::from("/");
            }
            push_names(&mut stack, &to);
            continue;
        }
        if stack.is_empty() {
            break (p, m);
        }
        if let Err(why) = folder(&p, &m) {
            return Ok(Check::Refused(why));
        }
        cur = p;
    };
    let (real, m) = end;
    if let Err(why) = file(&real, &m) {
        return Ok(Check::Refused(why));
    }
    // The basename guard: a root-placed link from a listed name to another program is refused.
    if real.file_name().map(|n| n.as_bytes()) != Some(b"bwrap".as_slice()) {
        return Ok(Check::Refused(format!("{candidate} leads to {}, whose name isn't bwrap", real.display())));
    }
    // The file that will run: opened without following a link at its last name, and checked again through the
    // descriptor (the same file the walk ended at, still root's alone).
    let c = std::ffi::CString::new(real.as_os_str().as_bytes()).map_err(|_| "a NUL in a path".to_string())?;
    let fd = unsafe { libc::open(c.as_ptr(), libc::O_PATH | libc::O_NOFOLLOW | libc::O_CLOEXEC) };
    if fd < 0 {
        return Err(format!("{}: {}", real.display(), std::io::Error::last_os_error()));
    }
    let fd = unsafe { OwnedFd::from_raw_fd(fd) };
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(fd.as_raw_fd(), &mut st) } != 0 {
        return Err(format!("{}: {}", real.display(), std::io::Error::last_os_error()));
    }
    if st.st_dev != m.dev() || st.st_ino != m.ino() {
        return Ok(Check::Refused(format!("{} changed while it was checked", real.display())));
    }
    let mode = st.st_mode as u32;
    if mode & libc::S_IFMT as u32 != libc::S_IFREG as u32 || !is_roots(st.st_uid) || mode & 0o022 != 0 || mode & (libc::S_ISUID | libc::S_ISGID) as u32 != 0 {
        return Ok(Check::Refused(format!("{} changed while it was checked", real.display())));
    }
    Ok(Check::Passed(fd, real))
}

/// `--bwrap-paths`: one candidate per line on stdout, spelled as the runtime spells it, each that passes, in the
/// runtime's order; nothing when none passes (exit 0). Diagnostics on stderr only. Exit 2 with nothing on stdout when
/// any candidate's answer couldn't be read ("couldn't decide": the engine counts no live folder).
pub fn print_paths() -> i32 {
    let mut out = Vec::new();
    for c in CANDIDATES {
        match check(c) {
            Ok(Check::Passed(_, real)) => {
                eprintln!("moss-mount: {c}: accepted ({})", real.display());
                out.push(*c);
            }
            Ok(Check::Refused(why)) => eprintln!("moss-mount: {c}: refused: {why}"),
            Ok(Check::Absent) => {}
            Err(e) => {
                eprintln!("moss-mount: {c}: couldn't decide: {e}");
                return 2;
            }
        }
    }
    for c in out {
        println!("{c}");
    }
    0
}

/// The command's program, checked: its spelling must be on the list and it must pass the rule.
pub fn checked(command: &str) -> Result<OwnedFd, String> {
    if !CANDIDATES.contains(&command) {
        return Err(format!("the command must be one of {CANDIDATES:?}: nothing else may run inside the launcher"));
    }
    match check(command) {
        Ok(Check::Passed(fd, _)) => Ok(fd),
        Ok(Check::Refused(why)) => Err(format!("the command {command} is refused: {why}")),
        Ok(Check::Absent) => Err(format!("the command {command} doesn't exist")),
        Err(e) => Err(format!("the command {command} couldn't be checked: {e}")),
    }
}

#[cfg(test)]
mod root_mapped_tests {
    use super::root_mapped;

    #[test]
    fn the_systems_namespace_maps_root() {
        assert!(root_mapped("         0          0 4294967295\n"));
    }

    #[test]
    fn a_namespace_mapping_only_the_user_maps_no_root() {
        assert!(!root_mapped("      1001       1001          1\n"));
    }

    #[test]
    fn a_map_not_written_yet_keeps_the_strict_check() {
        assert!(root_mapped(""));
    }

    #[test]
    fn a_range_starting_at_roots_id_maps_root_and_a_bad_line_keeps_the_strict_check() {
        assert!(root_mapped("0 0 1\n1001 1001 1\n"));
        assert!(root_mapped("1001 1001 1\nnot a line\n"));
    }
}
