//! The FUSE side: the kernel's requests on /dev/fuse (protocol 7.31, the subset a folder of plain files needs), each
//! turned into one mount-link request, with the helper's mirror in front of attributes and listings and a read window
//! in front of data. Requests are served by several threads at once, so a slow answer never holds up the others.
use super::link::{Link, Note};
use super::nodes::{join, split, Attr, Kind, Mirror, Nodes, ROOT};
use crate::json::{b64_decode, b64_encode, n, obj, s, Get, J};
use std::collections::HashMap;
use std::os::fd::RawFd;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

// Opcodes (include/uapi/linux/fuse.h).
const LOOKUP: u32 = 1;
const FORGET: u32 = 2;
const GETATTR: u32 = 3;
const SETATTR: u32 = 4;
const READLINK: u32 = 5;
const SYMLINK: u32 = 6;
const MKNOD: u32 = 8;
const MKDIR: u32 = 9;
const UNLINK: u32 = 10;
const RMDIR: u32 = 11;
const RENAME: u32 = 12;
const LINK: u32 = 13;
const OPEN: u32 = 14;
const READ: u32 = 15;
const WRITE: u32 = 16;
const STATFS: u32 = 17;
const RELEASE: u32 = 18;
const FSYNC: u32 = 20;
const FLUSH: u32 = 25;
const INIT: u32 = 26;
const OPENDIR: u32 = 27;
const READDIR: u32 = 28;
const RELEASEDIR: u32 = 29;
const FSYNCDIR: u32 = 30;
const ACCESS: u32 = 34;
const CREATE: u32 = 35;
const INTERRUPT: u32 = 36;
const DESTROY: u32 = 38;
const BATCH_FORGET: u32 = 42;
const READDIRPLUS: u32 = 44;
const RENAME2: u32 = 45;

// INIT flags.
const FUSE_ASYNC_READ: u32 = 1 << 0;
const FUSE_BIG_WRITES: u32 = 1 << 5;
const FUSE_AUTO_INVAL_DATA: u32 = 1 << 12;
const FUSE_DO_READDIRPLUS: u32 = 1 << 13;
const FUSE_PARALLEL_DIROPS: u32 = 1 << 18;
const FUSE_MAX_PAGES: u32 = 1 << 22;

const FOPEN_KEEP_CACHE: u32 = 1 << 1;

// SETATTR's valid bits.
const FATTR_MODE: u32 = 1 << 0;
const FATTR_UID: u32 = 1 << 1;
const FATTR_GID: u32 = 1 << 2;
const FATTR_SIZE: u32 = 1 << 3;
const FATTR_ATIME: u32 = 1 << 4;
const FATTR_MTIME: u32 = 1 << 5;
const FATTR_ATIME_NOW: u32 = 1 << 7;
const FATTR_MTIME_NOW: u32 = 1 << 8;

const NOTIFY_INVAL_INODE: i32 = 2;
const NOTIFY_INVAL_ENTRY: i32 = 3;

const RENAME_NOREPLACE: u32 = 1;

const MINOR: u32 = 31;
const MAX_WRITE: u32 = 128 * 1024;
/// The kernel's buffer must hold MAX_WRITE plus a page of header.
const BUF: usize = MAX_WRITE as usize + 64 * 1024;
/// How much a read asks the engine for at once (read-ahead), within the link's `ioMax`.
const WINDOW: usize = 512 * 1024;
const WINDOWS_MAX: usize = 256;

type Res = Result<Vec<u8>, i32>;

struct Window {
    off: u64,
    data: Vec<u8>,
    eof: bool,
}

struct Listing {
    path: String,
    entries: Vec<(String, Attr)>,
}

pub struct Server {
    fd: RawFd,
    link: Arc<Link>,
    nodes: Nodes,
    mirror: Mirror,
    ttl: Duration,
    uid: u32,
    gid: u32,
    io_max: usize,
    keep_cache: bool,
    dirs: Mutex<HashMap<u64, Listing>>,
    windows: Mutex<HashMap<String, Window>>,
    /// What the kernel was last told about each node (size, mtime), for close-to-open at OPEN.
    seen: Mutex<HashMap<u64, (u64, u64)>>,
    next_fh: AtomicU64,
    debug: bool,
}

fn put32(b: &mut Vec<u8>, v: u32) {
    b.extend_from_slice(&v.to_ne_bytes());
}
fn put64(b: &mut Vec<u8>, v: u64) {
    b.extend_from_slice(&v.to_ne_bytes());
}
fn get32(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4).map(|s| u32::from_ne_bytes(s.try_into().unwrap()))
}
fn get64(b: &[u8], at: usize) -> Option<u64> {
    b.get(at..at + 8).map(|s| u64::from_ne_bytes(s.try_into().unwrap()))
}
/// A NUL-ended name at the start of `b`, and the rest after it.
fn cname(b: &[u8]) -> Option<(&str, &[u8])> {
    let end = b.iter().position(|&c| c == 0)?;
    let name = std::str::from_utf8(&b[..end]).ok()?;
    if name.is_empty() || name == "." || name == ".." || name.contains('/') {
        return None;
    }
    Some((name, &b[end + 1..]))
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

pub fn attr_of(j: &J) -> Option<Attr> {
    let kind = match j.get("type")?.str()? {
        "file" => Kind::File,
        "dir" => Kind::Dir,
        "symlink" => Kind::Link,
        _ => return None,
    };
    let id: u64 = j.get("id")?.str()?.parse().ok()?;
    Some(Attr {
        id,
        kind,
        size: j.get("size")?.num()? as u64,
        mode: j.get("mode")?.num()? as u32 & 0o777,
        mtime_ms: j.get("mtimeMs")?.num()?,
        ctime_ms: j.get("ctimeMs").and_then(|v| v.num()).unwrap_or(0.0),
    })
}

fn stamp(a: &Attr) -> (u64, u64) {
    (a.size, a.mtime_ms.to_bits())
}

impl Server {
    pub fn new(fd: RawFd, link: Arc<Link>, ttl: Duration, entry_ttl: Duration, uid: u32, gid: u32, io_max: usize, debug: bool) -> Server {
        Server {
            fd,
            link,
            nodes: Nodes::new(),
            mirror: Mirror::new(ttl, entry_ttl),
            ttl,
            uid,
            gid,
            io_max: io_max.clamp(4096, 1 << 20),
            // Pages kept across opens only when attributes live long enough to be worth it; at OPEN the helper still
            // compares what the kernel last saw with the file now (close-to-open), and drops them on a change.
            keep_cache: true,
            dirs: Mutex::new(HashMap::new()),
            windows: Mutex::new(HashMap::new()),
            seen: Mutex::new(HashMap::new()),
            next_fh: AtomicU64::new(1),
            debug,
        }
    }

    /// Serves the kernel with `threads` threads, and applies the engine's notifications on one more.
    pub fn run(self: Arc<Self>, threads: usize, notes: mpsc::Receiver<Note>, on_end: impl Fn(String) + Send + 'static) {
        for i in 0..threads {
            let me = self.clone();
            std::thread::Builder::new().name(format!("fuse-{i}")).spawn(move || me.serve()).expect("a FUSE thread");
        }
        let me = self.clone();
        std::thread::Builder::new()
            .name("mount-notes".into())
            .spawn(move || {
                for note in notes {
                    match note {
                        Note::Invalidate { paths, all } => me.invalidate(&paths, all),
                        Note::End(why) => {
                            on_end(why);
                            return;
                        }
                    }
                }
            })
            .expect("the notes thread");
    }

    fn serve(&self) {
        let mut buf = vec![0u8; BUF];
        loop {
            let n = unsafe { libc::read(self.fd, buf.as_mut_ptr() as *mut libc::c_void, buf.len()) };
            if n < 0 {
                let e = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
                match e {
                    libc::EINTR | libc::EAGAIN | libc::ENOENT => continue,
                    libc::ENODEV => return, // unmounted
                    _ => {
                        eprintln!("moss-mount: reading the kernel's requests failed: errno {e}");
                        return;
                    }
                }
            }
            if n == 0 {
                return;
            }
            self.handle(&buf[..n as usize]);
        }
    }

    fn reply(&self, unique: u64, r: Res) {
        let (err, body) = match r {
            Ok(b) => (0i32, b),
            Err(e) => (-e, Vec::new()),
        };
        let mut out = Vec::with_capacity(16 + body.len());
        put32(&mut out, (16 + body.len()) as u32);
        out.extend_from_slice(&err.to_ne_bytes());
        put64(&mut out, unique);
        out.extend_from_slice(&body);
        let w = unsafe { libc::write(self.fd, out.as_ptr() as *const libc::c_void, out.len()) };
        if w < 0 && self.debug {
            eprintln!("moss-mount: a reply was refused: {}", std::io::Error::last_os_error());
        }
    }

    fn notify(&self, code: i32, body: &[u8]) {
        let mut out = Vec::with_capacity(16 + body.len());
        put32(&mut out, (16 + body.len()) as u32);
        out.extend_from_slice(&code.to_ne_bytes());
        put64(&mut out, 0);
        out.extend_from_slice(body);
        unsafe { libc::write(self.fd, out.as_ptr() as *const libc::c_void, out.len()) };
    }

    fn handle(&self, req: &[u8]) {
        let (Some(len), Some(op), Some(unique), Some(nodeid)) = (get32(req, 0), get32(req, 4), get64(req, 8), get64(req, 16)) else { return };
        let body = &req[40.min(req.len())..(len as usize).min(req.len())];
        if self.debug {
            eprintln!("moss-mount: op {op} node {nodeid}");
        }
        let r: Option<Res> = match op {
            INIT => Some(self.init(body)),
            LOOKUP => Some(self.lookup(nodeid, body)),
            FORGET => {
                self.nodes.forget(nodeid, get64(body, 0).unwrap_or(0));
                None
            }
            BATCH_FORGET => {
                let count = get32(body, 0).unwrap_or(0) as usize;
                for i in 0..count {
                    if let (Some(id), Some(nl)) = (get64(body, 8 + i * 16), get64(body, 16 + i * 16)) {
                        self.nodes.forget(id, nl);
                    }
                }
                None
            }
            GETATTR => Some(self.getattr(nodeid)),
            SETATTR => Some(self.setattr(nodeid, body)),
            READLINK => Some(self.readlink(nodeid)),
            SYMLINK => Some(self.symlink(nodeid, body)),
            MKNOD => Some(self.mknod(nodeid, body)),
            MKDIR => Some(self.mkdir(nodeid, body)),
            UNLINK => Some(self.remove(nodeid, body, "mount.unlink")),
            RMDIR => Some(self.remove(nodeid, body, "mount.rmdir")),
            RENAME => Some(self.rename(nodeid, get64(body, 0), body.get(8..), 0)),
            RENAME2 => Some(self.rename(nodeid, get64(body, 0), body.get(16..), get32(body, 8).unwrap_or(0))),
            LINK => Some(Err(libc::EPERM)),
            OPEN => Some(self.open(nodeid)),
            READ => Some(self.read(nodeid, body)),
            WRITE => Some(self.write(nodeid, body)),
            STATFS => Some(Ok(statfs())),
            RELEASE | FLUSH | FSYNC | FSYNCDIR | ACCESS => Some(Ok(Vec::new())),
            OPENDIR => Some(self.opendir(nodeid)),
            READDIR => Some(self.readdir(nodeid, body, false)),
            READDIRPLUS => Some(self.readdir(nodeid, body, true)),
            RELEASEDIR => {
                if let Some(fh) = get64(body, 0) {
                    self.dirs.lock().unwrap().remove(&fh);
                }
                Some(Ok(Vec::new()))
            }
            CREATE => Some(self.create(nodeid, body)),
            INTERRUPT => None,
            DESTROY => Some(Ok(Vec::new())),
            // xattrs, locks (local: never forwarded), ioctl, poll, fallocate, lseek, copy_file_range, …
            _ => Some(Err(libc::ENOSYS)),
        };
        if let Some(r) = r {
            self.reply(unique, r);
        }
    }

    // ---- the pieces of an answer

    fn attr_bytes(&self, a: &Attr, b: &mut Vec<u8>) {
        let (ms, cs) = (a.mtime_ms.max(0.0), a.ctime_ms.max(0.0));
        let (msec, mnsec) = ((ms / 1000.0) as u64, ((ms % 1000.0) * 1_000_000.0) as u32);
        let (csec, cnsec) = ((cs / 1000.0) as u64, ((cs % 1000.0) * 1_000_000.0) as u32);
        let fmt = match a.kind {
            Kind::File => libc::S_IFREG,
            Kind::Dir => libc::S_IFDIR,
            Kind::Link => libc::S_IFLNK,
        };
        put64(b, a.id); // ino: the holder's file id, stable for the file's life
        put64(b, a.size);
        put64(b, (a.size + 511) / 512);
        put64(b, msec); // atime: the tree keeps none; mtime stands in
        put64(b, msec);
        put64(b, csec);
        put32(b, mnsec);
        put32(b, mnsec);
        put32(b, cnsec);
        put32(b, fmt | a.mode);
        put32(b, if a.kind == Kind::Dir { 2 } else { 1 });
        // No owner travels: every file is the mounting user's (the namespace's own ids, which it can always name).
        put32(b, self.uid);
        put32(b, self.gid);
        put32(b, 0); // rdev
        put32(b, 4096); // blksize
        put32(b, 0); // flags
    }

    fn ttl_parts(&self) -> (u64, u32) {
        (self.ttl.as_secs(), self.ttl.subsec_nanos())
    }

    fn entry_bytes(&self, nodeid: u64, a: &Attr, b: &mut Vec<u8>) {
        let (sec, nsec) = self.ttl_parts();
        put64(b, nodeid);
        put64(b, 0); // generation
        put64(b, sec); // entry_valid
        put64(b, sec); // attr_valid
        put32(b, nsec);
        put32(b, nsec);
        self.attr_bytes(a, b);
        self.seen.lock().unwrap().insert(nodeid, stamp(a));
    }

    fn attr_out(&self, nodeid: u64, a: &Attr) -> Vec<u8> {
        let (sec, nsec) = self.ttl_parts();
        let mut b = Vec::with_capacity(104);
        put64(&mut b, sec);
        put32(&mut b, nsec);
        put32(&mut b, 0);
        self.attr_bytes(a, &mut b);
        self.seen.lock().unwrap().insert(nodeid, stamp(a));
        b
    }

    fn path(&self, nodeid: u64) -> Result<String, i32> {
        self.nodes.path(nodeid).ok_or(libc::ENOENT)
    }

    // ---- engine calls, through the mirror

    fn fetch_attr(&self, path: &str) -> Result<Attr, i32> {
        if let Some(a) = self.mirror.attr(path) {
            return Ok(a);
        }
        let r = self.link.call("mount.getattr", obj(vec![("path", s(path))]))?;
        let a = r.get("attr").ok_or(libc::EIO)?;
        if a.is_null() {
            return Err(libc::ENOENT);
        }
        let a = attr_of(a).ok_or(libc::EIO)?;
        self.mirror.put_attr(path, a);
        Ok(a)
    }

    fn changed(&self, path: &str, attr: Option<Attr>) {
        self.mirror.drop_path(path);
        self.windows.lock().unwrap().remove(path);
        if let Some(a) = attr {
            self.mirror.put_attr(path, a);
        }
    }

    fn list(&self, path: &str) -> Result<Vec<(String, Attr)>, i32> {
        if let Some(l) = self.mirror.listing(path) {
            return Ok(l);
        }
        let mut out = Vec::new();
        let mut cookie: Option<String> = None;
        loop {
            let mut params = vec![("path", s(path)), ("limit", n(1024.0))];
            if let Some(c) = &cookie {
                params.push(("cookie", s(c)));
            }
            let r = self.link.call("mount.readdir", obj(params))?;
            for e in r.get("entries").and_then(|e| e.arr()).ok_or(libc::EIO)? {
                let (Some(name), Some(a)) = (e.get("name").and_then(|v| v.str()), e.get("attr").and_then(attr_of)) else { return Err(libc::EIO) };
                if name.contains('/') || name == "." || name == ".." {
                    return Err(libc::EIO);
                }
                out.push((name.to_string(), a));
            }
            match r.get("cookie").and_then(|c| c.str()) {
                Some(c) => cookie = Some(c.to_string()),
                None => break,
            }
            if out.len() > 1_000_000 {
                return Err(libc::EIO);
            }
        }
        self.mirror.put_listing(path, &out);
        Ok(out)
    }

    // ---- requests

    fn init(&self, body: &[u8]) -> Res {
        let (major, minor, readahead, flags) = (get32(body, 0).ok_or(libc::EIO)?, get32(body, 4).ok_or(libc::EIO)?, get32(body, 8).unwrap_or(0), get32(body, 12).unwrap_or(0));
        if major != 7 {
            return Err(libc::EPROTO);
        }
        let want = FUSE_ASYNC_READ | FUSE_BIG_WRITES | FUSE_AUTO_INVAL_DATA | FUSE_DO_READDIRPLUS | FUSE_PARALLEL_DIROPS | FUSE_MAX_PAGES;
        let mut b = Vec::with_capacity(64);
        put32(&mut b, 7);
        put32(&mut b, minor.min(MINOR));
        put32(&mut b, readahead);
        put32(&mut b, flags & want);
        b.extend_from_slice(&64u16.to_ne_bytes()); // max_background
        b.extend_from_slice(&48u16.to_ne_bytes()); // congestion_threshold
        put32(&mut b, MAX_WRITE);
        put32(&mut b, 1); // time_gran
        b.extend_from_slice(&((MAX_WRITE / 4096) as u16).to_ne_bytes()); // max_pages
        b.extend_from_slice(&0u16.to_ne_bytes()); // map_alignment
        b.resize(if minor < 23 { 24 } else { 64 }, 0);
        Ok(b)
    }

    fn lookup(&self, parent: u64, body: &[u8]) -> Res {
        let (name, _) = cname(body).ok_or(libc::ENOENT)?;
        let path = join(&self.path(parent)?, name);
        let a = self.fetch_attr(&path)?;
        let id = self.nodes.remember(&path);
        let mut b = Vec::with_capacity(128);
        self.entry_bytes(id, &a, &mut b);
        Ok(b)
    }

    fn getattr(&self, nodeid: u64) -> Res {
        let path = self.path(nodeid)?;
        let a = self.fetch_attr(&path)?;
        Ok(self.attr_out(nodeid, &a))
    }

    fn setattr(&self, nodeid: u64, body: &[u8]) -> Res {
        let path = self.path(nodeid)?;
        let valid = get32(body, 0).ok_or(libc::EIO)?;
        if valid & FATTR_UID != 0 && get32(body, 76) != Some(self.uid) || valid & FATTR_GID != 0 && get32(body, 80) != Some(self.gid) {
            return Err(libc::EPERM);
        }
        let mut p: Vec<(&str, J)> = vec![("path", s(&path))];
        if valid & FATTR_SIZE != 0 {
            p.push(("size", n(get64(body, 16).ok_or(libc::EIO)? as f64)));
        }
        let time = |sec_at: usize, nsec_at: usize| -> Option<f64> { Some(get64(body, sec_at)? as f64 * 1000.0 + get32(body, nsec_at)? as f64 / 1e6) };
        if valid & FATTR_MTIME_NOW != 0 {
            p.push(("mtimeMs", n(now_ms())));
        } else if valid & FATTR_MTIME != 0 {
            p.push(("mtimeMs", n(time(40, 60).ok_or(libc::EIO)?)));
        }
        if valid & FATTR_ATIME_NOW != 0 {
            p.push(("atimeMs", n(now_ms())));
        } else if valid & FATTR_ATIME != 0 {
            p.push(("atimeMs", n(time(32, 56).ok_or(libc::EIO)?)));
        }
        if valid & FATTR_MODE != 0 {
            p.push(("executable", J::Bool(get32(body, 68).ok_or(libc::EIO)? & 0o111 != 0)));
        }
        let a = if p.len() == 1 {
            self.fetch_attr(&path)?
        } else {
            let r = self.link.call("mount.setattr", obj(p))?;
            let a = r.get("attr").and_then(attr_of).ok_or(libc::EIO)?;
            self.changed(&path, Some(a));
            a
        };
        Ok(self.attr_out(nodeid, &a))
    }

    fn readlink(&self, nodeid: u64) -> Res {
        let r = self.link.call("mount.readlink", obj(vec![("path", s(&self.path(nodeid)?))]))?;
        Ok(r.get("target").and_then(|t| t.str()).ok_or(libc::EIO)?.as_bytes().to_vec())
    }

    fn made(&self, path: &str, r: &J) -> Res {
        let a = r.get("attr").and_then(attr_of).ok_or(libc::EIO)?;
        self.changed(path, Some(a));
        let id = self.nodes.remember(path);
        let mut b = Vec::with_capacity(128);
        self.entry_bytes(id, &a, &mut b);
        Ok(b)
    }

    fn symlink(&self, parent: u64, body: &[u8]) -> Res {
        let (name, rest) = cname(body).ok_or(libc::EINVAL)?;
        let end = rest.iter().position(|&c| c == 0).ok_or(libc::EINVAL)?;
        let target = std::str::from_utf8(&rest[..end]).map_err(|_| libc::EINVAL)?;
        let path = join(&self.path(parent)?, name);
        let r = self.link.call("mount.symlink", obj(vec![("path", s(&path)), ("target", s(target))]))?;
        self.made(&path, &r)
    }

    fn mknod(&self, parent: u64, body: &[u8]) -> Res {
        let mode = get32(body, 0).ok_or(libc::EIO)?;
        if mode & libc::S_IFMT != libc::S_IFREG {
            return Err(libc::EPERM); // device nodes, fifos and sockets: refused in the helper
        }
        let (name, _) = cname(body.get(16..).ok_or(libc::EIO)?).ok_or(libc::EINVAL)?;
        let path = join(&self.path(parent)?, name);
        let r = self.link.call("mount.create", obj(vec![("path", s(&path)), ("exclusive", J::Bool(true)), ("executable", J::Bool(mode & 0o111 != 0))]))?;
        self.made(&path, &r)
    }

    fn mkdir(&self, parent: u64, body: &[u8]) -> Res {
        let (name, _) = cname(body.get(8..).ok_or(libc::EIO)?).ok_or(libc::EINVAL)?;
        let path = join(&self.path(parent)?, name);
        let r = self.link.call("mount.mkdir", obj(vec![("path", s(&path))]))?;
        self.made(&path, &r)
    }

    fn remove(&self, parent: u64, body: &[u8], method: &str) -> Res {
        let (name, _) = cname(body).ok_or(libc::ENOENT)?;
        let path = join(&self.path(parent)?, name);
        self.link.call(method, obj(vec![("path", s(&path))]))?;
        self.mirror.drop_tree(&path);
        self.windows.lock().unwrap().remove(&path);
        self.nodes.detach(&path);
        Ok(Vec::new())
    }

    fn rename(&self, parent: u64, newdir: Option<u64>, names: Option<&[u8]>, flags: u32) -> Res {
        if flags & !RENAME_NOREPLACE != 0 {
            return Err(libc::EINVAL); // RENAME_EXCHANGE and RENAME_WHITEOUT: nothing the tree can do
        }
        let (old, rest) = cname(names.ok_or(libc::EIO)?).ok_or(libc::ENOENT)?;
        let (new, _) = cname(rest).ok_or(libc::EINVAL)?;
        let from = join(&self.path(parent)?, old);
        let to = join(&self.path(newdir.ok_or(libc::EIO)?)?, new);
        let mut p = vec![("from", s(&from)), ("to", s(&to))];
        if flags & RENAME_NOREPLACE != 0 {
            p.push(("noReplace", J::Bool(true)));
        }
        self.link.call("mount.rename", obj(p))?;
        self.mirror.drop_tree(&from);
        self.mirror.drop_tree(&to);
        {
            let mut w = self.windows.lock().unwrap();
            w.remove(&from);
            w.remove(&to);
        }
        self.nodes.renamed(&from, &to);
        Ok(Vec::new())
    }

    fn open_out(fh: u64, flags: u32) -> Vec<u8> {
        let mut b = Vec::with_capacity(16);
        put64(&mut b, fh);
        put32(&mut b, flags);
        put32(&mut b, 0);
        b
    }

    /// Close-to-open: the file's attributes now (the mirror's, within its TTL) against what the kernel last saw. The
    /// kernel keeps its pages only when they match; otherwise it drops them, and so does the helper's read window.
    fn open(&self, nodeid: u64) -> Res {
        let path = self.path(nodeid)?;
        let a = self.fetch_attr(&path)?;
        if a.kind == Kind::Dir {
            return Err(libc::EISDIR);
        }
        let same = self.seen.lock().unwrap().get(&nodeid) == Some(&stamp(&a));
        if !same {
            self.windows.lock().unwrap().remove(&path);
        }
        self.seen.lock().unwrap().insert(nodeid, stamp(&a));
        Ok(Self::open_out(0, if same && self.keep_cache { FOPEN_KEEP_CACHE } else { 0 }))
    }

    fn read(&self, nodeid: u64, body: &[u8]) -> Res {
        let path = self.path(nodeid)?;
        let (off, size) = (get64(body, 8).ok_or(libc::EIO)?, get32(body, 16).ok_or(libc::EIO)? as usize);
        if let Some(d) = self.from_window(&path, off, size) {
            return Ok(d);
        }
        let ask = size.max(WINDOW).min(self.io_max);
        let r = self.link.call("mount.read", obj(vec![("path", s(&path)), ("offset", n(off as f64)), ("length", n(ask as f64))]))?;
        let data = b64_decode(r.get("data").and_then(|d| d.str()).ok_or(libc::EIO)?).map_err(|_| libc::EIO)?;
        let eof = r.get("eof").and_then(|e| e.boolean()).unwrap_or(true);
        let out = data[..size.min(data.len())].to_vec();
        if data.len() > out.len() || eof {
            let mut w = self.windows.lock().unwrap();
            if w.len() >= WINDOWS_MAX {
                w.clear();
            }
            w.insert(path, Window { off, data, eof });
        }
        Ok(out)
    }

    fn from_window(&self, path: &str, off: u64, size: usize) -> Option<Vec<u8>> {
        let w = self.windows.lock().unwrap();
        let win = w.get(path)?;
        if off < win.off {
            return None;
        }
        let start = (off - win.off) as usize;
        if start > win.data.len() {
            return None;
        }
        let end = start + size;
        if end <= win.data.len() {
            return Some(win.data[start..end].to_vec());
        }
        if win.eof {
            return Some(win.data[start..].to_vec());
        }
        None
    }

    fn write(&self, nodeid: u64, body: &[u8]) -> Res {
        let path = self.path(nodeid)?;
        let (off, size) = (get64(body, 8).ok_or(libc::EIO)?, get32(body, 16).ok_or(libc::EIO)? as usize);
        let data = body.get(40..40 + size).ok_or(libc::EIO)?;
        let mut done = 0usize;
        let mut last = None;
        while done < data.len() {
            let part = &data[done..(done + self.io_max).min(data.len())];
            let r = self.link.call("mount.write", obj(vec![("path", s(&path)), ("offset", n((off + done as u64) as f64)), ("data", s(&b64_encode(part)))]))?;
            last = r.get("attr").and_then(attr_of);
            done += part.len();
        }
        self.changed(&path, last);
        if let Some(a) = last {
            self.seen.lock().unwrap().insert(nodeid, stamp(&a));
        }
        let mut b = Vec::with_capacity(8);
        put32(&mut b, size as u32);
        put32(&mut b, 0);
        Ok(b)
    }

    fn create(&self, parent: u64, body: &[u8]) -> Res {
        let flags = get32(body, 0).ok_or(libc::EIO)?;
        let mode = get32(body, 4).ok_or(libc::EIO)?;
        let umask = get32(body, 8).unwrap_or(0);
        let (name, _) = cname(body.get(16..).ok_or(libc::EIO)?).ok_or(libc::EINVAL)?;
        let path = join(&self.path(parent)?, name);
        let exclusive = flags as i32 & libc::O_EXCL != 0;
        let r = self.link.call("mount.create", obj(vec![("path", s(&path)), ("exclusive", J::Bool(exclusive)), ("executable", J::Bool(mode & !umask & 0o111 != 0))]))?;
        let mut a = r.get("attr").and_then(attr_of).ok_or(libc::EIO)?;
        // The name was taken after the kernel's lookup missed it: O_TRUNC still applies to the file opened as is.
        if flags as i32 & libc::O_TRUNC != 0 && a.size > 0 {
            let t = self.link.call("mount.setattr", obj(vec![("path", s(&path)), ("size", n(0.0))]))?;
            a = t.get("attr").and_then(attr_of).ok_or(libc::EIO)?;
        }
        self.changed(&path, Some(a));
        let id = self.nodes.remember(&path);
        let mut b = Vec::with_capacity(144);
        self.entry_bytes(id, &a, &mut b);
        b.extend_from_slice(&Self::open_out(0, 0));
        Ok(b)
    }

    fn opendir(&self, nodeid: u64) -> Res {
        let path = self.path(nodeid)?;
        let entries = self.list(&path)?;
        let fh = self.next_fh.fetch_add(1, Ordering::SeqCst);
        self.dirs.lock().unwrap().insert(fh, Listing { path, entries });
        Ok(Self::open_out(fh, 0))
    }

    fn readdir(&self, nodeid: u64, body: &[u8], plus: bool) -> Res {
        let (fh, off, size) = (get64(body, 0).ok_or(libc::EIO)?, get64(body, 8).ok_or(libc::EIO)? as usize, get32(body, 16).ok_or(libc::EIO)? as usize);
        let dirs = self.dirs.lock().unwrap();
        let l = dirs.get(&fh).ok_or(libc::EBADF)?;
        let mut b = Vec::with_capacity(size);
        // Offsets: 0 and 1 are `.` and `..`, then the entries in order.
        for i in off..l.entries.len() + 2 {
            let (name, attr): (&str, Option<&Attr>) = match i {
                0 => (".", None),
                1 => ("..", None),
                _ => {
                    let (nm, a) = &l.entries[i - 2];
                    (nm.as_str(), Some(a))
                }
            };
            let dtype = match attr.map(|a| a.kind) {
                Some(Kind::File) => libc::DT_REG,
                Some(Kind::Link) => libc::DT_LNK,
                _ => libc::DT_DIR,
            } as u32;
            let dirent_len = 24 + name.len();
            let padded = (dirent_len + 7) & !7;
            let rec = padded + if plus { 128 } else { 0 };
            if b.len() + rec > size {
                break;
            }
            let ino = attr.map(|a| a.id).unwrap_or(nodeid);
            if plus {
                match attr {
                    Some(a) => {
                        let id = self.nodes.remember(&join(&l.path, name));
                        self.entry_bytes(id, a, &mut b);
                    }
                    None => b.resize(b.len() + 128, 0), // `.` and `..` carry no entry; the kernel skips them
                }
            }
            put64(&mut b, ino);
            put64(&mut b, (i + 1) as u64);
            put32(&mut b, name.len() as u32);
            put32(&mut b, dtype);
            b.extend_from_slice(name.as_bytes());
            b.resize(b.len() + padded - dirent_len, 0);
        }
        Ok(b)
    }

    // ---- the engine's notifications

    fn invalidate(&self, paths: &[String], all: bool) {
        let targets: Vec<(u64, String)> = if all {
            self.mirror.clear();
            self.windows.lock().unwrap().clear();
            self.nodes.all()
        } else {
            paths
                .iter()
                .filter_map(|p| {
                    self.mirror.drop_path(p);
                    self.windows.lock().unwrap().remove(p);
                    self.nodes.id_of(p).map(|id| (id, p.clone()))
                })
                .collect()
        };
        for (id, path) in targets {
            // The node's attributes and pages…
            let mut b = Vec::with_capacity(24);
            put64(&mut b, id);
            b.extend_from_slice(&0i64.to_ne_bytes());
            b.extend_from_slice(&0i64.to_ne_bytes());
            self.notify(NOTIFY_INVAL_INODE, &b);
            // …and its name in its folder, so the next lookup asks again.
            if id != ROOT {
                let (parent, name) = split(&path);
                if let Some(pid) = self.nodes.id_of(parent) {
                    let mut e = Vec::with_capacity(16 + name.len() + 1);
                    put64(&mut e, pid);
                    put32(&mut e, name.len() as u32);
                    put32(&mut e, 0);
                    e.extend_from_slice(name.as_bytes());
                    e.push(0);
                    self.notify(NOTIFY_INVAL_ENTRY, &e);
                }
            }
        }
        // A name made on the other computer: its folder's listing must be read again.
        for p in paths {
            let parent = split(p).0;
            if let Some(pid) = self.nodes.id_of(parent) {
                let mut b = Vec::with_capacity(24);
                put64(&mut b, pid);
                b.extend_from_slice(&0i64.to_ne_bytes());
                b.extend_from_slice(&0i64.to_ne_bytes());
                self.notify(NOTIFY_INVAL_INODE, &b);
            }
        }
    }
}

fn statfs() -> Vec<u8> {
    // Answered here, never asked (the contract): a large, mostly free disk, so tools don't refuse to write.
    let mut b = Vec::with_capacity(80);
    for v in [1u64 << 32, 1 << 31, 1 << 31, 1 << 24, 1 << 23] {
        put64(&mut b, v);
    }
    put32(&mut b, 4096); // bsize
    put32(&mut b, 255); // namelen
    put32(&mut b, 4096); // frsize
    put32(&mut b, 0);
    b.resize(80, 0);
    b
}
