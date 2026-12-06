//! The Linux launcher (mechanism A of docs/research/cross-computer-mount-facts.md, settled on stock Ubuntu 24.04 and
//! 26.04 on 2026-12-01):
//!
//!   moss-mount --socket <engine's mount socket> --mount <dir> [--threads N] -- /usr/bin/bwrap <the fence's arguments>
//!
//! The engine spawns it with the mount's 32-byte token (64 hex characters and a newline) on stdin. In order, while the
//! process is still single-threaded (a user namespace can't be made otherwise):
//!   1. read the token; connect to the engine's socket; `mount.hello` (the engine checks the token and this pid);
//!   2. unshare a user + mount namespace that maps the user to ITSELF (never to 0: a fence run as the namespace's root
//!      would keep every capability), and make every mount in it private;
//!   3. open the mount point without following any link (a folder the bot can write may hold a planted one), and mount
//!      FUSE there: nosuid, nodev, noexec, read-only when the hello says no write is granted;
//! then it serves the mount on its own threads, stats the mount root (the kernel's root inode starts with owner 0,
//! which a self-mapped namespace can't name, until a GETATTR replaces it), and runs the command. The command must be
//! bubblewrap at one of the runtime's fixed paths, checked before the namespace (bwrap.rs: the rule, and the file that
//! passed it is the file exec'd): the launcher's AppArmor entry lets it make a user namespace, and anything it started
//! directly would inherit that (the settle run's `leak.directChildUserns`); bubblewrap's own profile takes over at its
//! exec. The command starts with no capability (the user isn't root in the namespace, so execve drops them all), and
//! with none of the launcher's descriptors (the FUSE device, the engine's socket and bubblewrap's own are close-on-exec).
//! When the command ends, or the engine ends the mount, the launcher unmounts and exits with the command's code.
mod bwrap;
mod fuse;
mod link;
mod nodes;

use crate::json::{obj, s, Get, J};
use std::io::{BufRead, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::net::UnixStream;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::Command;
use std::sync::atomic::{AtomicI32, Ordering};
use std::time::Duration;

/// The contract's helper deadline (MOUNT_DEADLINE.helperMs); the engine's own is 500 ms shorter.
const HELPER_MS: u64 = 2000;

const SYS_OPENAT2: libc::c_long = 437;
const RESOLVE_NO_MAGICLINKS: u64 = 0x02;
const RESOLVE_NO_SYMLINKS: u64 = 0x04;

#[repr(C)]
struct OpenHow {
    flags: u64,
    mode: u64,
    resolve: u64,
}

/// How the launcher reaches the engine: a socket it connects to once (the engine spawned it), or a socket the engine
/// connected beforehand and handed down as a descriptor (the runtime's hook spawned it).
enum To {
    Socket(String),
    Fd(i32),
}

struct Args {
    to: To,
    token_fd: Option<i32>,
    /// The runtime hook's `ready` pipe: one byte written just before bubblewrap is exec'd. Without the byte, exit 125
    /// means the sandbox couldn't start; with it, 125 is the command's own.
    ready_fd: Option<i32>,
    /// The scratch folder's, `home`'s and the point's dev:ino, as the engine made them.
    expect: Option<Vec<(u64, u64)>>,
    mount: String,
    threads: usize,
    debug: bool,
    trace: bool,
    command: Vec<String>,
    /// The command's program, checked (bwrap.rs) before the namespace and open with `O_PATH`: what is exec'd.
    program: OwnedFd,
}

fn usage() -> String {
    "usage: moss-mount (--socket <path> | --link-fd N) [--token-fd N] [--ready-fd N] [--expect D:I,D:I,D:I] --mount <dir> [--threads N] [--debug] [--trace] -- <bubblewrap: a line of --bwrap-paths> <args…>  (the token on stdin unless --token-fd); moss-mount --bwrap-paths".into()
}

fn fd_arg(v: Option<String>) -> Result<i32, String> {
    v.and_then(|v| v.parse::<i32>().ok()).filter(|n| *n > 2).ok_or_else(usage)
}

fn args() -> Result<Args, String> {
    let mut a = std::env::args().skip(1);
    let (mut socket, mut link_fd, mut token_fd, mut ready_fd, mut mount, mut threads, mut debug, mut trace) = (None, None, None, None, None, 16usize, false, false);
    let mut expect: Option<Vec<(u64, u64)>> = None;
    let mut command = Vec::new();
    while let Some(x) = a.next() {
        match x.as_str() {
            "--socket" => socket = a.next(),
            "--link-fd" => link_fd = Some(fd_arg(a.next())?),
            "--token-fd" => token_fd = Some(fd_arg(a.next())?),
            "--ready-fd" => ready_fd = Some(fd_arg(a.next())?),
            "--expect" => expect = Some(parse_expect(&a.next().ok_or_else(usage)?)?),
            "--mount" => mount = a.next(),
            "--threads" => threads = a.next().and_then(|v| v.parse().ok()).filter(|n| (1..=64).contains(n)).ok_or_else(usage)?,
            "--debug" => debug = true,
            "--trace" => trace = true,
            // The one place the accepted list is published (the engine compares the runtime's bubblewrap with it).
            "--bwrap-paths" => std::process::exit(bwrap::print_paths()),
            "--" => {
                command = a.collect();
                break;
            }
            _ => return Err(usage()),
        }
    }
    let to = match (socket, link_fd) {
        (Some(s), None) => To::Socket(s),
        (None, Some(fd)) => To::Fd(fd),
        _ => return Err(usage()),
    };
    let Some(mount) = mount else { return Err(usage()) };
    if !mount.starts_with('/') {
        return Err("the mount point must be an absolute path".into());
    }
    // Before the launcher's own namespace: inside it root isn't mapped, so root's files would show as the overflow user's.
    // (When the launcher starts already inside one, the session's network namespace, `bwrap::is_roots` says so.)
    let program = bwrap::checked(command.first().map(|p| p.as_str()).unwrap_or(""))?;
    Ok(Args { to, token_fd, ready_fd, expect, mount, threads, debug, trace, command, program })
}

fn os_err(what: &str) -> String {
    format!("{what}: {}", std::io::Error::last_os_error())
}

fn cstr(s: &str) -> std::ffi::CString {
    std::ffi::CString::new(s).expect("no NUL in a path")
}

/// A NULL-ended array of C strings for an exec, made before the fork and only read after it.
struct CStrings {
    _owned: Vec<std::ffi::CString>,
    ptrs: Vec<*const libc::c_char>,
}

// The pointers point into `_owned`, which moves with them and is never changed: reading them from the forked child
// (all `pre_exec` does) is safe.
unsafe impl Send for CStrings {}
unsafe impl Sync for CStrings {}

impl CStrings {
    fn new(items: impl Iterator<Item = Vec<u8>>) -> Result<Self, String> {
        let owned = items.map(std::ffi::CString::new).collect::<Result<Vec<_>, _>>().map_err(|_| "a NUL in the command or its environment".to_string())?;
        let ptrs = owned.iter().map(|c| c.as_ptr()).chain(std::iter::once(std::ptr::null())).collect();
        Ok(CStrings { _owned: owned, ptrs })
    }
    fn ptrs(&self) -> *const *const libc::c_char {
        self.ptrs.as_ptr()
    }
}

/// The system's refusal of the private view, said in words the engine can show, with the system's own error in brackets.
/// Ubuntu (its restriction on) refuses a program its AppArmor entry doesn't name in one of two ways: `unshare` itself
/// fails (EPERM/EACCES), or the namespace is made but stripped of every capability (AppArmor's `unprivileged_userns`
/// profile), so writing its maps is refused. The same errors come to the INSTALLED launcher when its entry isn't loaded,
/// or when user namespaces are off (Debian's `kernel.unprivileged_userns_clone=0`: EPERM; `user.max_user_namespaces=0`
/// or a container without them: ENOSPC). So "not the installed one" is said only of a file that isn't on a path root
/// alone can change (what native/mount/ci/root-path.sh checks from outside); anything else names the system causes.
fn refused(detail: String, copy_at: Option<&str>) -> String {
    if let Some(at) = copy_at {
        return format!(
            "this copy of the mount launcher isn't the installed one (it runs from {at}), so the system won't let it make its private view ({detail})"
        );
    }
    format!(
        "the system won't let the mount launcher make its private view ({detail}): where AppArmor restricts user namespaces (Ubuntu 24.04 and later) the AppArmor entry for moss-mount is not loaded; or user namespaces are turned off on this system"
    )
}

/// This program's own file, when it or a folder above it is not root's alone (not root's, or writable by group or others);
/// None when every one is, or when that can't be read (then nothing is claimed about the file).
fn not_roots_alone() -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let exe = std::fs::read_link("/proc/self/exe").ok()?;
    let mut at: Option<&std::path::Path> = Some(exe.as_path());
    while let Some(p) = at {
        let m = std::fs::symlink_metadata(p).ok()?;
        if m.file_type().is_symlink() || !bwrap::is_roots(m.uid()) || m.mode() & 0o022 != 0 {
            return Some(exe.display().to_string());
        }
        at = p.parent();
    }
    None
}

/// The user + mount namespace, the user mapped to itself.
fn namespace(uid: u32, gid: u32) -> Result<(), String> {
    // Read before the namespace: inside one whose maps aren't written yet, every file shows as the overflow user's.
    let copy_at = not_roots_alone();
    if unsafe { libc::unshare(libc::CLONE_NEWUSER | libc::CLONE_NEWNS) } != 0 {
        let e = std::io::Error::last_os_error();
        return Err(match e.raw_os_error() {
            Some(libc::EPERM) | Some(libc::EACCES) => refused(format!("making the namespace: {e}"), copy_at.as_deref()),
            Some(libc::ENOSPC) => refused(format!("making the namespace: {e}"), None),
            _ => format!("making the namespace: {e}"),
        });
    }
    let map = |path: &str, text: &str| -> Result<(), String> {
        std::fs::OpenOptions::new().write(true).open(path).and_then(|mut f| f.write_all(text.as_bytes())).map_err(|e| {
            if e.kind() == std::io::ErrorKind::PermissionDenied {
                refused(format!("{path}: {e}"), copy_at.as_deref())
            } else {
                format!("{path}: {e}")
            }
        })
    };
    map("/proc/self/setgroups", "deny")?;
    map("/proc/self/uid_map", &format!("{uid} {uid} 1\n"))?;
    map("/proc/self/gid_map", &format!("{gid} {gid} 1\n"))?;
    let root = cstr("/");
    if unsafe { libc::mount(std::ptr::null(), root.as_ptr(), std::ptr::null(), libc::MS_REC | libc::MS_PRIVATE, std::ptr::null()) } != 0 {
        return Err(os_err("making the mounts private"));
    }
    Ok(())
}

/// The mount point, opened without following any link on the way, a folder the user owns.
fn open_dir(at: libc::c_int, name: &str) -> Result<OwnedFd, String> {
    let p = cstr(name);
    let how = OpenHow { flags: (libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC) as u64, mode: 0, resolve: RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS };
    let fd = unsafe { libc::syscall(SYS_OPENAT2, at, p.as_ptr(), &how as *const OpenHow, std::mem::size_of::<OpenHow>()) };
    if fd < 0 {
        return Err(os_err(&format!("{name} (it must be a folder reached through no link)")));
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd as i32) })
}

fn check_dir(fd: &OwnedFd, what: &str, uid: u32, expect: Option<(u64, u64)>) -> Result<(), String> {
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(fd.as_raw_fd(), &mut st) } != 0 {
        return Err(os_err(what));
    }
    if st.st_uid != uid {
        return Err(format!("{what} isn't the user's own"));
    }
    if let Some((dev, ino)) = expect {
        if (st.st_dev as u64, st.st_ino as u64) != (dev, ino) {
            return Err(format!("{what} isn't the folder the engine made"));
        }
    }
    Ok(())
}

/// The mount point, opened through no link anywhere on its path. With `--expect`, it is walked as the engine made it:
/// the scratch folder, then `home`, then the point, each opened relative to the one before (never through the path
/// again) and each the very folder the engine made (its dev:ino). The mount then goes onto the last handle.
fn mount_point(path: &str, uid: u32, expect: Option<&[(u64, u64)]>) -> Result<OwnedFd, String> {
    let Some(expect) = expect else {
        let fd = open_dir(libc::AT_FDCWD, path)?;
        check_dir(&fd, &format!("the mount point {path}"), uid, None)?;
        return Ok(fd);
    };
    let (home, computer) = path.rsplit_once('/').ok_or("the mount point must be <scratch>/home/<Computer>")?;
    let (scratch, home_name) = home.rsplit_once('/').ok_or("the mount point must be <scratch>/home/<Computer>")?;
    if home_name != "home" || computer.is_empty() || scratch.is_empty() || expect.len() != 3 {
        return Err("the mount point must be <scratch>/home/<Computer>, with three folders expected".into());
    }
    let s = open_dir(libc::AT_FDCWD, scratch)?;
    check_dir(&s, "the scratch folder", uid, Some(expect[0]))?;
    let h = open_dir(s.as_raw_fd(), "home")?;
    check_dir(&h, "the scratch folder's home", uid, Some(expect[1]))?;
    let p = open_dir(h.as_raw_fd(), computer)?;
    check_dir(&p, "the mount point", uid, Some(expect[2]))?;
    Ok(p)
}

fn parse_expect(v: &str) -> Result<Vec<(u64, u64)>, String> {
    v.split(',')
        .map(|pair| {
            let (d, i) = pair.split_once(':').ok_or_else(usage)?;
            Ok((d.parse().map_err(|_| usage())?, i.parse().map_err(|_| usage())?))
        })
        .collect()
}

/// A path as /proc/self/mountinfo spells it (space, tab, newline and backslash as octal escapes).
fn mountinfo_escape(p: &str) -> String {
    let mut out = String::with_capacity(p.len());
    for c in p.chars() {
        match c {
            ' ' => out.push_str("\\040"),
            '\t' => out.push_str("\\011"),
            '\n' => out.push_str("\\012"),
            '\\' => out.push_str("\\134"),
            c => out.push(c),
        }
    }
    out
}

/// Whether this process's mount table has, as its LAST mount at `point`, type `fuse.host-mount` from `source`.
fn mounted_here(point: &str, source: &str) -> Result<bool, String> {
    let table = std::fs::read_to_string("/proc/self/mountinfo").map_err(|e| format!("the mount table: {e}"))?;
    let want = mountinfo_escape(point);
    let mut last = None;
    for line in table.lines() {
        let fields: Vec<&str> = line.split(' ').collect();
        if fields.get(4) != Some(&want.as_str()) {
            continue;
        }
        let Some(dash) = fields.iter().position(|f| *f == "-") else { continue };
        last = Some((fields.get(dash + 1).copied(), fields.get(dash + 2).copied()));
    }
    Ok(last == Some((Some("fuse.host-mount"), Some(source))))
}

/// The mount's source in the mount table: `host-mount:<mountId>`, so a read-back names this mount and no other.
fn source_of(mount_id: &str) -> Result<String, String> {
    let ok = (8..=64).contains(&mount_id.len()) && mount_id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-');
    if !ok {
        return Err("the engine's mount id isn't one".into());
    }
    Ok(format!("host-mount:{mount_id}"))
}

fn fuse_mount(target: &OwnedFd, source: &str, uid: u32, gid: u32, read_only: bool) -> Result<OwnedFd, String> {
    let dev = cstr("/dev/fuse");
    let fd = unsafe { libc::open(dev.as_ptr(), libc::O_RDWR | libc::O_CLOEXEC) };
    if fd < 0 {
        return Err(os_err("/dev/fuse"));
    }
    let fuse = unsafe { OwnedFd::from_raw_fd(fd) };
    let at = cstr(&format!("/proc/self/fd/{}", target.as_raw_fd()));
    let data = cstr(&format!("fd={},rootmode=40000,user_id={uid},group_id={gid},max_read={}", fuse.as_raw_fd(), fuse::MAX_IO));
    // The type the walkers stop at (`fuse.host-mount` in mountinfo: clover-sdk PR 106, MOSS's own walkers next).
    let (src, kind) = (cstr(source), cstr("fuse.host-mount"));
    let mut flags = libc::MS_NOSUID | libc::MS_NODEV | libc::MS_NOEXEC;
    if read_only {
        flags |= libc::MS_RDONLY;
    }
    if unsafe { libc::mount(src.as_ptr(), at.as_ptr(), kind.as_ptr(), flags, data.as_ptr() as *const libc::c_void) } != 0 {
        return Err(os_err("mounting FUSE"));
    }
    Ok(fuse)
}

/// The token: one line on stdin, or on a descriptor handed down (read, then closed). It is never logged.
fn read_token(fd: Option<i32>) -> Result<String, String> {
    let mut line = String::new();
    match fd {
        None => {
            std::io::stdin().lock().read_line(&mut line).map_err(|e| format!("the token: {e}"))?;
        }
        Some(fd) => {
            let f = std::fs::File::from(unsafe { OwnedFd::from_raw_fd(fd) });
            std::io::BufReader::new(f).take(80).read_line(&mut line).map_err(|e| format!("the token: {e}"))?;
        }
    }
    let t = line.trim_end_matches(['\n', '\r']).to_string();
    if t.len() != 64 || !t.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) {
        return Err("the token on stdin must be 64 lowercase hex characters".into());
    }
    Ok(t)
}

static CHILD: AtomicI32 = AtomicI32::new(0);

extern "C" fn pass_on(sig: libc::c_int) {
    let pid = CHILD.load(Ordering::SeqCst);
    if pid > 0 {
        unsafe { libc::kill(pid, sig) };
    }
}

/// A stop the runtime sends the launcher (a timeout, the person's stop) reaches the command, which then ends as it
/// would without the launcher in front; the launcher unmounts after it.
fn forward_signals() {
    for sig in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP, libc::SIGQUIT] {
        unsafe { libc::signal(sig, pass_on as extern "C" fn(libc::c_int) as libc::sighandler_t) };
    }
}

pub fn main() -> i32 {
    match run() {
        Ok(code) => code,
        Err(e) => {
            eprintln!("moss-mount: {e}");
            125
        }
    }
}

fn run() -> Result<i32, String> {
    let a = args()?;
    let (uid, gid) = unsafe { (libc::getuid(), libc::getgid()) };
    if let Some(fd) = a.ready_fd {
        // Not to be handed on: only this launcher says when the sandbox starts.
        unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) };
    }
    let token = read_token(a.token_fd)?;
    // Once, and never another socket: a failed connect ends the launcher.
    let mut stream = match &a.to {
        To::Socket(p) => UnixStream::connect(p).map_err(|e| format!("the engine's socket {p}: {e}"))?,
        To::Fd(fd) => {
            let s = UnixStream::from(unsafe { OwnedFd::from_raw_fd(*fd) });
            // Handed down open across exec; it must not be handed on to the command.
            unsafe { libc::fcntl(s.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) };
            s
        }
    };
    let hello = link::hello(&mut stream, &token, Duration::from_millis(HELPER_MS))?;
    drop(token);
    let num = |v: Option<&J>, d: f64| v.and_then(|v| v.num()).unwrap_or(d);
    let writable = hello.get("writable").and_then(|w| w.boolean()).unwrap_or(false);
    let source = source_of(hello.get("mountId").and_then(|m| m.str()).unwrap_or(""))?;
    let cache = hello.get("cache");
    let ttl = |key: &str, d: f64| Duration::from_millis(num(cache.and_then(|c: &J| c.get(key)), d) as u64);
    let (short, long) = (ttl("attrTtlMs", 1000.0).min(ttl("entryTtlMs", 1000.0)), ttl("watchedMaxMs", 300_000.0));
    let watch_all = hello.get("watch").and_then(|w| w.str()) == Some("mount");
    let deadline = Duration::from_millis((num(hello.get("deadlineMs"), 1500.0) as u64 + 500).max(HELPER_MS));
    let io_max = num(hello.get("ioMax"), 1048576.0) as u64;
    let inflight = num(hello.get("inflight"), 32.0) as usize;

    namespace(uid, gid)?;
    // From here the command (same user, a pid namespace of its own) can't trace this process or read its memory.
    unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0) };
    let target = mount_point(&a.mount, uid, a.expect.as_deref())?;
    let fuse = fuse_mount(&target, &source, uid, gid, !writable)?;

    let link = link::Link::start(stream, deadline, inflight);
    link.trace.store(a.trace, Ordering::SeqCst);
    let mirror = nodes::Mirror::new(short, long, watch_all);
    let server = fuse::Server::new(fuse.as_raw_fd(), link.clone(), mirror, uid, gid, io_max, writable, a.debug);
    let s2 = server.clone();
    link.on_note(move |n| match n {
        link::Note::End(why) => {
            // The engine ended the mount (or the link broke): the command goes with it.
            eprintln!("moss-mount: {why}");
            let pid = CHILD.load(Ordering::SeqCst);
            if pid > 0 {
                unsafe { libc::kill(pid, libc::SIGKILL) };
            }
        }
        n => s2.note(n),
    });
    server.run(a.threads);
    // The engine can't see this namespace: it counts the mount live on the launcher's word, given only once its own
    // mount table shows exactly this point, type and source (contract 1.3), and serves nothing before it.
    if !mounted_here(&a.mount, &source)? {
        return Err(format!("the mount table doesn't show {} at {}", source, a.mount));
    }
    link.call("mount.mounted", obj(vec![("mountPoint", s(&a.mount)), ("fstype", s("fuse.host-mount")), ("source", s(&source))]))
        .map_err(|e| format!("the engine didn't take the mount (errno {e})"))?;
    std::fs::metadata(&a.mount).map_err(|e| format!("the mount root: {e}"))?;
    forward_signals();

    let mut cmd = Command::new(&a.command[0]);
    cmd.args(&a.command[1..]);
    let ready = a.ready_fd.unwrap_or(-1);
    let launcher = unsafe { libc::getpid() };
    // The exec is the checked file's (bwrap.rs), through its descriptor: argv and the environment (this process's own,
    // which Command passes unchanged) are made here, since nothing may allocate between the fork and the exec.
    let program = a.program.as_raw_fd();
    let argv = CStrings::new(a.command.iter().map(|s| s.as_bytes().to_vec()))?;
    let envp = CStrings::new(std::env::vars_os().map(|(k, v)| [k.as_bytes(), b"=".as_slice(), v.as_bytes()].concat()))?;
    unsafe {
        cmd.pre_exec(move || {
            // The command dies with the launcher; it never outlives its mount.
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            // The launcher died between the fork and the line above: no signal will come, so end here.
            if libc::getppid() != launcher {
                libc::_exit(125);
            }
            // The mount is up: the sandbox starts now (the descriptor closes at the exec that follows).
            if ready >= 0 && libc::write(ready, b"r".as_ptr() as *const libc::c_void, 1) != 1 {
                return Err(std::io::Error::last_os_error());
            }
            // The descriptor is close-on-exec, so this runs an ELF (bubblewrap is one) but not a script: its interpreter
            // would be handed /dev/fd/N, closed by then, and the exec fails with ENOENT (a row shows it). The ready byte
            // above is already written by then, so the runtime sees an exec that fails here as a failed command (exit
            // 125), not a sandbox that failed to start: as it was with the plain exec before.
            libc::syscall(libc::SYS_execveat, program, c"".as_ptr(), argv.ptrs(), envp.ptrs(), libc::AT_EMPTY_PATH);
            Err(std::io::Error::last_os_error())
        });
    }
    let mut child = cmd.spawn().map_err(|e| format!("starting {}: {e}", a.command[0]))?;
    CHILD.store(child.id() as i32, Ordering::SeqCst);
    let status = child.wait().map_err(|e| format!("waiting for the command: {e}"))?;
    let code = status.code().unwrap_or_else(|| 128 + status.signal().unwrap_or(0));
    // The namespace goes with this process anyway; the unmount first lets the engine see a clean end.
    drop(target);
    let at = cstr(&a.mount);
    unsafe { libc::umount2(at.as_ptr(), libc::MNT_DETACH) };
    Ok(code)
}
