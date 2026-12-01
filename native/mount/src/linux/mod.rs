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
//! bubblewrap at its fixed path: the launcher's AppArmor entry lets it make a user namespace, and anything it started
//! directly would inherit that (the settle run's `leak.directChildUserns`); bubblewrap's own profile takes over at its
//! exec. The command starts with no capability (the user isn't root in the namespace, so execve drops them all), and
//! with none of the launcher's descriptors (the FUSE device and the engine's socket are close-on-exec).
//! When the command ends, or the engine ends the mount, the launcher unmounts and exits with the command's code.
mod fuse;
mod link;
mod nodes;

use crate::json::{Get, J};
use std::io::{BufRead, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::Command;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

/// The only program the launcher starts.
const ALLOWED: &[&str] = &["/usr/bin/bwrap"];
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

struct Args {
    socket: String,
    mount: String,
    threads: usize,
    debug: bool,
    command: Vec<String>,
}

fn usage() -> String {
    "usage: moss-mount --socket <path> --mount <dir> [--threads N] [--debug] -- /usr/bin/bwrap <args…>  (the token on stdin)".into()
}

fn args() -> Result<Args, String> {
    let mut a = std::env::args().skip(1);
    let (mut socket, mut mount, mut threads, mut debug) = (None, None, 8usize, false);
    let mut command = Vec::new();
    while let Some(x) = a.next() {
        match x.as_str() {
            "--socket" => socket = a.next(),
            "--mount" => mount = a.next(),
            "--threads" => threads = a.next().and_then(|v| v.parse().ok()).filter(|n| (1..=64).contains(n)).ok_or_else(usage)?,
            "--debug" => debug = true,
            "--" => {
                command = a.collect();
                break;
            }
            _ => return Err(usage()),
        }
    }
    let (Some(socket), Some(mount)) = (socket, mount) else { return Err(usage()) };
    match command.first() {
        Some(p) if ALLOWED.contains(&p.as_str()) => {}
        _ => return Err(format!("the command must be one of {ALLOWED:?}: nothing else may run inside the launcher")),
    }
    Ok(Args { socket, mount, threads, debug, command })
}

fn os_err(what: &str) -> String {
    format!("{what}: {}", std::io::Error::last_os_error())
}

fn cstr(s: &str) -> std::ffi::CString {
    std::ffi::CString::new(s).expect("no NUL in a path")
}

fn write_file(path: &str, text: &str) -> Result<(), String> {
    std::fs::OpenOptions::new().write(true).open(path).and_then(|mut f| f.write_all(text.as_bytes())).map_err(|e| format!("{path}: {e}"))
}

/// The user + mount namespace, the user mapped to itself.
fn namespace(uid: u32, gid: u32) -> Result<(), String> {
    if unsafe { libc::unshare(libc::CLONE_NEWUSER | libc::CLONE_NEWNS) } != 0 {
        return Err(os_err("making the namespace (on Ubuntu: is the AppArmor entry for moss-mount loaded?)"));
    }
    write_file("/proc/self/setgroups", "deny")?;
    write_file("/proc/self/uid_map", &format!("{uid} {uid} 1\n"))?;
    write_file("/proc/self/gid_map", &format!("{gid} {gid} 1\n"))?;
    let root = cstr("/");
    if unsafe { libc::mount(std::ptr::null(), root.as_ptr(), std::ptr::null(), libc::MS_REC | libc::MS_PRIVATE, std::ptr::null()) } != 0 {
        return Err(os_err("making the mounts private"));
    }
    Ok(())
}

/// The mount point, opened without following any link on the way, a folder the user owns.
fn mount_point(path: &str, uid: u32) -> Result<OwnedFd, String> {
    let p = cstr(path);
    let how = OpenHow { flags: (libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC) as u64, mode: 0, resolve: RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS };
    let fd = unsafe { libc::syscall(SYS_OPENAT2, libc::AT_FDCWD, p.as_ptr(), &how as *const OpenHow, std::mem::size_of::<OpenHow>()) };
    if fd < 0 {
        return Err(os_err(&format!("the mount point {path} (it must be a folder reached through no link)")));
    }
    let fd = unsafe { OwnedFd::from_raw_fd(fd as i32) };
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(fd.as_raw_fd(), &mut st) } != 0 {
        return Err(os_err("the mount point's owner"));
    }
    if st.st_uid != uid {
        return Err(format!("the mount point {path} isn't the user's own"));
    }
    Ok(fd)
}

fn fuse_mount(target: &OwnedFd, uid: u32, gid: u32, read_only: bool) -> Result<OwnedFd, String> {
    let dev = cstr("/dev/fuse");
    let fd = unsafe { libc::open(dev.as_ptr(), libc::O_RDWR | libc::O_CLOEXEC) };
    if fd < 0 {
        return Err(os_err("/dev/fuse"));
    }
    let fuse = unsafe { OwnedFd::from_raw_fd(fd) };
    let at = cstr(&format!("/proc/self/fd/{}", target.as_raw_fd()));
    let data = cstr(&format!("fd={},rootmode=40000,user_id={uid},group_id={gid},max_read=131072", fuse.as_raw_fd()));
    let (src, kind) = (cstr("moss"), cstr("fuse.moss"));
    let mut flags = libc::MS_NOSUID | libc::MS_NODEV | libc::MS_NOEXEC;
    if read_only {
        flags |= libc::MS_RDONLY;
    }
    if unsafe { libc::mount(src.as_ptr(), at.as_ptr(), kind.as_ptr(), flags, data.as_ptr() as *const libc::c_void) } != 0 {
        return Err(os_err("mounting FUSE"));
    }
    Ok(fuse)
}

fn read_token() -> Result<String, String> {
    let mut line = String::new();
    std::io::stdin().lock().read_line(&mut line).map_err(|e| format!("the token: {e}"))?;
    let t = line.trim_end_matches(['\n', '\r']).to_string();
    if t.len() != 64 || !t.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) {
        return Err("the token on stdin must be 64 lowercase hex characters".into());
    }
    Ok(t)
}

static CHILD: AtomicI32 = AtomicI32::new(0);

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
    let token = read_token()?;
    let mut stream = UnixStream::connect(&a.socket).map_err(|e| format!("the engine's socket {}: {e}", a.socket))?;
    let hello = link::hello(&mut stream, &token, Duration::from_millis(HELPER_MS))?;
    let writable = hello.get("writable").and_then(|w| w.boolean()).unwrap_or(false);
    let ttl_of = |key: &str| Duration::from_millis(hello.get("cache").and_then(|c: &J| c.get(key)).and_then(|v| v.num()).unwrap_or(1000.0) as u64);
    let (attr_ttl, entry_ttl) = (ttl_of("attrTtlMs"), ttl_of("entryTtlMs"));
    let deadline = Duration::from_millis(hello.get("deadlineMs").and_then(|v| v.num()).map(|d| d as u64 + 500).unwrap_or(HELPER_MS).max(HELPER_MS));
    let io_max = hello.get("ioMax").and_then(|v| v.num()).unwrap_or(1048576.0) as usize;

    namespace(uid, gid)?;
    let target = mount_point(&a.mount, uid)?;
    let fuse = fuse_mount(&target, uid, gid, !writable)?;

    let (notes_tx, notes_rx) = mpsc::channel();
    let link = link::Link::start(stream, deadline, notes_tx);
    let server = Arc::new(fuse::Server::new(fuse.as_raw_fd(), link, attr_ttl, entry_ttl, uid, gid, io_max, a.debug));
    server.clone().run(a.threads, notes_rx, |why| {
        // The engine ended the mount (or the link broke): the command goes with it.
        eprintln!("moss-mount: {why}");
        let pid = CHILD.load(Ordering::SeqCst);
        if pid > 0 {
            unsafe { libc::kill(pid, libc::SIGKILL) };
        }
    });
    std::fs::metadata(&a.mount).map_err(|e| format!("the mount root: {e}"))?;

    let mut cmd = Command::new(&a.command[0]);
    cmd.args(&a.command[1..]);
    unsafe {
        cmd.pre_exec(|| {
            // The command dies with the launcher; it never outlives its mount.
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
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
