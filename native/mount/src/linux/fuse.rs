//! The FUSE side: the kernel's requests on /dev/fuse (protocol 7.31, the subset a folder of plain files needs), each
//! answered from the helper's mirror when the contract lets it be kept, and otherwise by mount-link requests to the
//! engine. Requests are served by several threads at once, and the link carries many requests in flight, so one slow
//! answer never holds up the others.
//!
//! Speed (mount contract 1.2): a folder's first lookup fetches its whole subtree's attributes in one `mount.tree`
//! (the engine may watch it: then everything there is kept until the engine says it changed); a listing the helper asks
//! for brings small files' data inline (`mount.readdir` with `inlineMax`), and a listing it already has (from that
//! walk) serves a folder's opening as it is, its small files' data asked for with the folder's next page when one of
//! them is read (`siblings`), so reading them costs nothing more; an open brings the attributes and the first 128 KiB
//! (`mount.open`); a file read in order is read ahead up to 4 MiB.
use super::link::{Link, Note};
use super::nodes::{join, split, under, Attr, Kind, Mirror, Nodes, Stamp};
use crate::json::{b64_decode, b64_encode, n, obj, s, Get, J};
use std::collections::{HashMap, HashSet, VecDeque};
use std::os::fd::RawFd;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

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
const FOPEN_CACHE_DIR: u32 = 1 << 3;

// SETATTR's valid bits.
const FATTR_MODE: u32 = 1 << 0;
const FATTR_UID: u32 = 1 << 1;
const FATTR_GID: u32 = 1 << 2;
const FATTR_SIZE: u32 = 1 << 3;
const FATTR_ATIME: u32 = 1 << 4;
const FATTR_MTIME: u32 = 1 << 5;
const FATTR_ATIME_NOW: u32 = 1 << 7;
const FATTR_MTIME_NOW: u32 = 1 << 8;
const FATTR_CHANGES: u32 = FATTR_MODE | FATTR_SIZE | FATTR_ATIME | FATTR_MTIME | FATTR_ATIME_NOW | FATTR_MTIME_NOW;

const NOTIFY_INVAL_INODE: i32 = 2;
const NOTIFY_INVAL_ENTRY: i32 = 3;

const RENAME_NOREPLACE: u32 = 1;

const MINOR: u32 = 31;
/// The most one kernel write carries (FUSE_MAX_PAGES: 256 pages), and so the most one read asks for.
pub const MAX_IO: u32 = 1024 * 1024;
/// The kernel's buffer must hold MAX_IO plus a page of header.
const BUF: usize = MAX_IO as usize + 64 * 1024;
/// Small files come with their listing up to this size (MOUNT_READDIR_INLINE_MAX).
const INLINE_MAX: u64 = 64 * 1024;
/// How long the listing pages a small file's read asked for (`siblings`) serve their folder before they are asked again.
const DATA_WINDOW: Duration = Duration::from_secs(5);
/// The most listing pages one small file's read asks for: one, the next not yet asked for in this window. A program
/// reading a folder in order reaches each page in turn; a late file read first costs that one page and then its own
/// read, never a walk of the whole folder.
const DATA_PAGES_MAX: usize = 1;

/// A folder's listing pages asked for with small files' data in one window: the next page's cookie, whether none is
/// left, the names those pages brought, and whether a fetch is under way.
struct DataWalk {
    at: Instant,
    next: Option<String>,
    done: bool,
    busy: bool,
    names: HashSet<String>,
}

impl DataWalk {
    fn new() -> DataWalk {
        DataWalk { at: Instant::now(), next: None, done: false, busy: false, names: HashSet::new() }
    }
}

/// An open brings this much (MOUNT_OPEN_INLINE).
const OPEN_INLINE: u64 = 128 * 1024;
/// A file read in order is read ahead by this many chunks of `ioMax` (MOUNT_READAHEAD: 4 MiB at 1 MiB a chunk).
const AHEAD: u64 = 4;
/// Chunks of file data kept in memory at most (64 MiB at 1 MiB a chunk; never on disk).
const CHUNKS_MAX: usize = 64;
/// A folder's subtree is fetched whole in at most this many pages of 10,000 (MOUNT_TREE_MAX); a larger one is known
/// one name at a time.
/// A subtree walk slower than this is not repeated soon (`walk_backoff`).
const WALK_SLOW: Duration = Duration::from_millis(300);
const TREE_PAGES: usize = 5;
const TREE_LIMIT: u64 = 10_000;
const TREE_DEPTH: u64 = 64;

type Res = Result<Vec<u8>, i32>;

/// One chunk of a file's data: fetched once, waited on by every reader that wants it meanwhile.
struct Chunk {
    done: Mutex<Option<Result<(Arc<Vec<u8>>, bool), i32>>>,
    cv: Condvar,
}

struct Chunks {
    map: HashMap<(String, u64), (Stamp, Arc<Chunk>)>,
    order: VecDeque<(String, u64)>,
}

struct OpenFile {
    stamp: Stamp,
    /// Where the last read ended, to tell a file read in order.
    next: u64,
}

struct Listing {
    path: String,
    entries: Arc<Vec<(String, Attr)>>,
}

pub struct Server {
    me: Weak<Server>,
    fd: RawFd,
    link: Arc<Link>,
    nodes: Nodes,
    pub mirror: Mirror,
    uid: u32,
    gid: u32,
    io_max: u64,
    writable: AtomicBool,
    dirs: Mutex<HashMap<u64, Listing>>,
    files: Mutex<HashMap<u64, OpenFile>>,
    chunks: Mutex<Chunks>,
    /// What the kernel was last told about each node, to tell at OPEN whether its pages are still the file's.
    seen: Mutex<HashMap<u64, Stamp>>,
    /// When the kernel's pages of a node were last made to start over (an open that did not keep them): a file's pages are kept across
    /// opens only for the mirror's longest lifetime (`Mirror::max_age`), whatever its stamp, so a rule or permission that changed on the
    /// other computer (which changes no stamp) is met again at the next open after that.
    pages_from: Mutex<HashMap<u64, Instant>>,
    next_fh: AtomicU64,
    /// One subtree walk at a time; the others wait and then find it done.
    tree_lock: Mutex<()>,
    /// Roots whose whole-subtree walk took long (the walk costs as much as the folder is big): not walked again until the
    /// instant here, a lookup of a name the mirror lacks asks the other computer for that one name instead (never "not
    /// there" from the mirror). A copy into a growing folder otherwise re-walked everything copied so far, on every new name.
    walk_backoff: Mutex<HashMap<String, Instant>>,
    /// Folders whose listing pages were fetched for their small files' data (`siblings`) in this window.
    data_walks: Mutex<HashMap<String, DataWalk>>,
    /// The kernel's caches are invalidated on their own thread: an invalidation can wait on a page a request holds,
    /// and the request may be waiting on the link's reader.
    kernel_notes: Mutex<mpsc::Sender<(i32, Vec<u8>)>>,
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

fn data_of(j: &J) -> Result<Vec<u8>, i32> {
    b64_decode(j.get("data").and_then(|d| d.str()).ok_or(libc::EIO)?).map_err(|_| libc::EIO)
}

fn is_change(op: u32, body: &[u8]) -> bool {
    match op {
        SYMLINK | MKNOD | MKDIR | UNLINK | RMDIR | RENAME | RENAME2 | WRITE | CREATE => true,
        SETATTR => get32(body, 0).map(|v| v & FATTR_CHANGES != 0).unwrap_or(false),
        _ => false,
    }
}

impl Server {
    #[allow(clippy::too_many_arguments)]
    pub fn new(fd: RawFd, link: Arc<Link>, mirror: Mirror, uid: u32, gid: u32, io_max: u64, writable: bool, debug: bool) -> Arc<Server> {
        let (tx, rx) = mpsc::channel::<(i32, Vec<u8>)>();
        let server = Arc::new_cyclic(|me| Server {
            me: me.clone(),
            fd,
            link,
            nodes: Nodes::new(),
            mirror,
            uid,
            gid,
            io_max: io_max.clamp(64 * 1024, MAX_IO as u64),
            writable: AtomicBool::new(writable),
            dirs: Mutex::new(HashMap::new()),
            files: Mutex::new(HashMap::new()),
            chunks: Mutex::new(Chunks { map: HashMap::new(), order: VecDeque::new() }),
            seen: Mutex::new(HashMap::new()),
            pages_from: Mutex::new(HashMap::new()),
            next_fh: AtomicU64::new(1),
            tree_lock: Mutex::new(()),
            walk_backoff: Mutex::new(HashMap::new()),
            data_walks: Mutex::new(HashMap::new()),
            kernel_notes: Mutex::new(tx),
            debug,
        });
        std::thread::Builder::new()
            .name("kernel-notes".into())
            .spawn(move || {
                for (code, body) in rx {
                    let mut out = Vec::with_capacity(16 + body.len());
                    put32(&mut out, (16 + body.len()) as u32);
                    out.extend_from_slice(&code.to_ne_bytes());
                    put64(&mut out, 0);
                    out.extend_from_slice(&body);
                    unsafe { libc::write(fd, out.as_ptr() as *const libc::c_void, out.len()) };
                }
            })
            .expect("the kernel-notes thread");
        server
    }

    /// Serves the kernel with `threads` threads.
    pub fn run(self: &Arc<Self>, threads: usize) {
        for i in 0..threads {
            let me = self.clone();
            std::thread::Builder::new().name(format!("fuse-{i}")).spawn(move || me.serve()).expect("a FUSE thread");
        }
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

    fn handle(&self, req: &[u8]) {
        let (Some(len), Some(op), Some(unique), Some(nodeid)) = (get32(req, 0), get32(req, 4), get64(req, 8), get64(req, 16)) else { return };
        let body = &req[40.min(req.len())..(len as usize).min(req.len())];
        if self.debug {
            eprintln!("moss-mount: op {op} node {nodeid}");
        }
        if is_change(op, body) && !self.writable.load(Ordering::SeqCst) {
            self.reply(unique, Err(libc::EROFS));
            return;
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
            RELEASE => {
                if let Some(fh) = get64(body, 0) {
                    self.files.lock().unwrap().remove(&fh);
                }
                Some(Ok(Vec::new()))
            }
            FLUSH | FSYNC | FSYNCDIR | ACCESS => Some(Ok(Vec::new())),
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
        put64(b, a.size.div_ceil(512));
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

    fn ttl_parts(&self, path: &str) -> (u64, u32) {
        let t = self.mirror.ttl(path);
        (t.as_secs(), t.subsec_nanos())
    }

    fn entry_bytes(&self, nodeid: u64, path: &str, a: &Attr, b: &mut Vec<u8>) {
        let (sec, nsec) = self.ttl_parts(path);
        put64(b, nodeid);
        put64(b, 0); // generation
        put64(b, sec); // entry_valid
        put64(b, sec); // attr_valid
        put32(b, nsec);
        put32(b, nsec);
        self.attr_bytes(a, b);
        self.seen.lock().unwrap().insert(nodeid, a.stamp());
    }

    /// "Not there", kept by the kernel only where the engine watches (a miss is never cached anywhere else).
    fn negative(&self, parent: &str) -> Res {
        if !self.mirror.watched(parent) {
            return Err(libc::ENOENT);
        }
        let (sec, nsec) = self.ttl_parts(parent);
        let mut b = Vec::with_capacity(128);
        put64(&mut b, 0);
        put64(&mut b, 0);
        put64(&mut b, sec);
        put64(&mut b, 0);
        put32(&mut b, nsec);
        put32(&mut b, 0);
        b.resize(128, 0);
        Ok(b)
    }

    fn attr_out(&self, nodeid: u64, path: &str, a: &Attr) -> Vec<u8> {
        let (sec, nsec) = self.ttl_parts(path);
        let mut b = Vec::with_capacity(104);
        put64(&mut b, sec);
        put32(&mut b, nsec);
        put32(&mut b, 0);
        self.attr_bytes(a, &mut b);
        self.seen.lock().unwrap().insert(nodeid, a.stamp());
        b
    }

    fn path(&self, nodeid: u64) -> Result<String, i32> {
        self.nodes.path(nodeid).ok_or(libc::ENOENT)
    }

    // ---- engine calls, through the mirror

    fn getattr_call(&self, path: &str) -> Result<Attr, i32> {
        // Every answer is kept only if no note since the ask dropped its path (`Mirror::put_*_since`).
        let since = self.mirror.epoch();
        let r = self.link.call("mount.getattr", obj(vec![("path", s(path))]))?;
        let a = r.get("attr").ok_or(libc::EIO)?;
        if a.is_null() {
            return Err(libc::ENOENT);
        }
        let a = attr_of(a).ok_or(libc::EIO)?;
        self.mirror.put_attr_since(path, a, since);
        Ok(a)
    }

    fn fetch_attr(&self, path: &str) -> Result<Attr, i32> {
        match self.mirror.attr(path) {
            Some(a) => Ok(a),
            None => self.getattr_call(path),
        }
    }

    /// The subtree `folder` is in, fetched whole when it isn't known yet (or no longer). Never the mount's root: that
    /// is a whole home.
    fn ensure_tree(&self, folder: &str) {
        if folder.is_empty() {
            return;
        }
        let root = match self.mirror.cover_of(folder) {
            Some((r, c)) if self.mirror.cover_fresh(&r, &c) => return,
            Some((r, _)) => r,
            None => folder.to_string(),
        };
        if self.walk_backed_off(&root) {
            return;
        }
        let _one = self.tree_lock.lock().unwrap();
        if let Some((r, c)) = self.mirror.cover_of(folder) {
            if self.mirror.cover_fresh(&r, &c) {
                return;
            }
        }
        if self.walk_backed_off(&root) {
            return;
        }
        let began = Instant::now();
        let walked = self.tree(&root);
        self.note_walk(&root, began.elapsed());
        if let Err(e) = walked {
            if self.debug {
                eprintln!("moss-mount: walking {root}: errno {e}");
            }
            // Known one name at a time there from now on; never walked again on every lookup.
            self.mirror.put_cover(&root, true);
        }
    }

    /// Whether `root` was walked lately at a cost that makes another walk worse than asking for single names.
    fn walk_backed_off(&self, root: &str) -> bool {
        self.walk_backoff.lock().unwrap().get(root).is_some_and(|until| Instant::now() < *until)
    }

    /// A walk of `root` that took long isn't repeated for twenty times as long (at least ten seconds).
    fn note_walk(&self, root: &str, took: Duration) {
        if took < WALK_SLOW {
            return;
        }
        let mut b = self.walk_backoff.lock().unwrap();
        if b.len() >= 256 {
            let now = Instant::now();
            b.retain(|_, until| now < *until);
        }
        b.insert(root.to_string(), Instant::now() + (took * 20).max(Duration::from_secs(10)));
    }

    fn tree(&self, root: &str) -> Result<(), i32> {
        let mut entries: Vec<(String, Attr)> = Vec::new();
        let mut cookie: Option<String> = None;
        let mut watched = true;
        let mut partial = false;
        let since = self.mirror.epoch();
        for page in 0..TREE_PAGES {
            let mut p = vec![("path", s(root)), ("depth", n(TREE_DEPTH as f64)), ("limit", n(TREE_LIMIT as f64))];
            if let Some(c) = &cookie {
                p.push(("cookie", s(c)));
            }
            let r = self.link.call("mount.tree", obj(p))?;
            watched &= r.get("watched").and_then(|w| w.boolean()).unwrap_or(false);
            for e in r.get("entries").and_then(|e| e.arr()).ok_or(libc::EIO)? {
                let (Some(path), Some(a)) = (e.get("path").and_then(|v| v.str()), e.get("attr").and_then(attr_of)) else { return Err(libc::EIO) };
                if !under(path, root) || path == root {
                    return Err(libc::EIO);
                }
                entries.push((path.to_string(), a));
            }
            match r.get("cookie").and_then(|c| c.str()) {
                Some(c) => cookie = Some(c.to_string()),
                None => break,
            }
            if page + 1 == TREE_PAGES {
                partial = true;
            }
        }
        // The engine watches it or not: that decides how long what's below is good for, so it is settled first.
        self.mirror.set_watched(root, watched);
        if partial {
            for (p, a) in &entries {
                self.mirror.put_attr_since(p, *a, since);
            }
        } else {
            // Every folder's whole listing (those at the depth limit excepted: their contents weren't walked).
            let depth_of = |p: &str| p[root.len()..].matches('/').count() as u64;
            let mut lists: HashMap<String, Vec<(String, Attr)>> = HashMap::new();
            lists.insert(root.to_string(), Vec::new());
            for (p, a) in &entries {
                if a.kind == Kind::Dir && depth_of(p) < TREE_DEPTH {
                    lists.entry(p.clone()).or_default();
                }
            }
            for (p, a) in &entries {
                let (parent, name) = split(p);
                if let Some(l) = lists.get_mut(parent) {
                    l.push((name.to_string(), *a));
                }
            }
            for (folder, l) in lists {
                self.mirror.put_listing_since(&folder, l, since);
            }
        }
        // Not marked fetched-whole when a note overtook the walk: the next lookup walks again.
        self.mirror.put_cover_since(root, partial, since);
        Ok(())
    }

    fn changed(&self, path: &str, attr: Option<Attr>) {
        self.mirror.drop_path(path);
        self.drop_chunks(path);
        if let Some(a) = attr {
            self.mirror.put_attr(path, a);
        }
    }

    /// A folder's listing, with small files' data (a program that lists a folder often reads its files next, grep -r,
    /// and a call made anyway costs no more with it).
    fn list(&self, path: &str) -> Result<Arc<Vec<(String, Attr)>>, i32> {
        let mut out = Vec::new();
        let mut cookie: Option<String> = None;
        let since = self.mirror.epoch();
        loop {
            let mut params = vec![("path", s(path)), ("limit", n(1024.0)), ("inlineMax", n(INLINE_MAX as f64))];
            if let Some(c) = &cookie {
                params.push(("cookie", s(c)));
            }
            let r = self.link.call("mount.readdir", obj(params))?;
            for e in r.get("entries").and_then(|e| e.arr()).ok_or(libc::EIO)? {
                let (Some(name), Some(a)) = (e.get("name").and_then(|v| v.str()), e.get("attr").and_then(attr_of)) else { return Err(libc::EIO) };
                if name.contains('/') || name == "." || name == ".." {
                    return Err(libc::EIO);
                }
                if e.get("data").is_some() && a.kind == Kind::File {
                    let d = data_of(e)?;
                    if d.len() as u64 == a.size {
                        self.mirror.put_data_since(&join(path, name), a.stamp(), d, since);
                    }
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
        // Served as it came, whether or not it is kept.
        self.mirror.put_listing_since(path, out.clone(), since);
        Ok(Arc::new(out))
    }

    /// A small file about to be read whose data the mirror lacks: its folder's next listing page with small files' data
    /// inline (at most 1,024 entries a page, `DATA_PAGES_MAX`), from the first, so the files beside it are
    /// read without a call each. A program reading every file of a tree (grep -r, a first `git status` re-hashing what
    /// the index's stat data, taken on the other computer, can't vouch for) costs a call per folder (per page of a
    /// large folder) instead of per file. A later read in the same 5 s goes on from the page after the last one asked
    /// for; a name those pages already brought (its data refused, too large, or changed since) is never asked for
    /// again: it is read by itself. The data is kept by stamp, so a sibling that changed since is never served from it.
    fn siblings(&self, path: &str, a: &Attr) {
        if a.kind != Kind::File || a.size == 0 || a.size > INLINE_MAX || self.mirror.data(path, a.stamp()).is_some() {
            return;
        }
        // A listing the mirror has may have come from `mount.tree` or `list`, which carry no data: asked again regardless.
        let (parent, target) = split(path);
        let (parent, target) = (parent.to_string(), target.to_string());
        let mut cookie = {
            let mut w = self.data_walks.lock().unwrap();
            if w.len() >= 4096 {
                w.retain(|_, d| d.at.elapsed() < DATA_WINDOW);
            }
            let d = w.entry(parent.clone()).or_insert_with(DataWalk::new);
            if d.at.elapsed() >= DATA_WINDOW {
                *d = DataWalk::new();
            }
            if d.done || d.busy || d.names.contains(&target) {
                return;
            }
            d.busy = true;
            d.next.clone()
        };
        for _ in 0..DATA_PAGES_MAX {
            let since = self.mirror.epoch();
            let mut params = vec![("path", s(&parent)), ("limit", n(1024.0)), ("inlineMax", n(INLINE_MAX as f64))];
            if let Some(c) = &cookie {
                params.push(("cookie", s(c)));
            }
            let Ok(r) = self.link.call("mount.readdir", obj(params)) else { break };
            let Some(entries) = r.get("entries").and_then(|e| e.arr()) else { break };
            let mut all = Vec::new();
            let mut bad = false;
            for e in entries {
                let (Some(name), Some(a)) = (e.get("name").and_then(|v| v.str()), e.get("attr").and_then(attr_of)) else {
                    bad = true;
                    break;
                };
                if name.contains('/') || name == "." || name == ".." {
                    bad = true;
                    break;
                }
                if e.get("data").is_some() && a.kind == Kind::File {
                    if let Ok(d) = data_of(e) {
                        if d.len() as u64 == a.size {
                            self.mirror.put_data_since(&join(&parent, name), a.stamp(), d, since);
                        }
                    }
                }
                all.push((name.to_string(), a));
            }
            if bad {
                break;
            }
            let next = r.get("cookie").and_then(|c| c.str()).map(String::from);
            let found = all.iter().any(|(nm, _)| *nm == target);
            {
                let mut w = self.data_walks.lock().unwrap();
                if let Some(d) = w.get_mut(&parent) {
                    d.names.extend(all.iter().map(|(nm, _)| nm.clone()));
                    d.next = next.clone();
                    d.done = next.is_none();
                }
            }
            // The whole folder in one page: it is the folder's listing too.
            if cookie.is_none() && next.is_none() {
                self.mirror.put_listing_since(&parent, all, since);
            }
            if found || next.is_none() {
                break;
            }
            cookie = next;
        }
        if let Some(d) = self.data_walks.lock().unwrap().get_mut(&parent) {
            d.busy = false;
        }
    }

    // ---- file data

    fn drop_chunks(&self, path: &str) {
        let mut c = self.chunks.lock().unwrap();
        c.map.retain(|(p, _), _| p != path);
        c.order.retain(|(p, _)| p != path);
    }

    fn drop_chunks_under(&self, root: &str) {
        let mut c = self.chunks.lock().unwrap();
        c.map.retain(|(p, _), _| !under(p, root));
        c.order.retain(|(p, _)| !under(p, root));
    }

    /// Chunk `k` of `path` (as of `stamp`), fetched now or by the read-ahead; `wait`: the caller needs it.
    fn chunk(self: &Arc<Self>, path: &str, stamp: Stamp, k: u64, wait: bool) -> Option<Result<(Arc<Vec<u8>>, bool), i32>> {
        let (c, fetch) = {
            let mut g = self.chunks.lock().unwrap();
            let key = (path.to_string(), k);
            match g.map.get(&key) {
                Some((st, c)) if *st == stamp => (c.clone(), false),
                _ => {
                    let c = Arc::new(Chunk { done: Mutex::new(None), cv: Condvar::new() });
                    g.map.insert(key.clone(), (stamp, c.clone()));
                    g.order.push_back(key);
                    while g.order.len() > CHUNKS_MAX {
                        if let Some(old) = g.order.pop_front() {
                            g.map.remove(&old);
                        }
                    }
                    (c, true)
                }
            }
        };
        if fetch {
            let (me, p, c2) = (self.clone(), path.to_string(), c.clone());
            let run = move || {
                let r = me.read_call(&p, k * me.io_max, me.io_max);
                if r.is_err() {
                    // A failed chunk isn't kept: the next read asks again.
                    let mut g = me.chunks.lock().unwrap();
                    if g.map.get(&(p.clone(), k)).map(|(_, x)| Arc::ptr_eq(x, &c2)).unwrap_or(false) {
                        g.map.remove(&(p.clone(), k));
                    }
                }
                *c2.done.lock().unwrap() = Some(r);
                c2.cv.notify_all();
            };
            if wait {
                run();
            } else {
                std::thread::spawn(run);
                return None;
            }
        }
        if !wait {
            return None;
        }
        let until = Instant::now() + self.link.deadline + Duration::from_millis(100);
        let mut g = c.done.lock().unwrap();
        while g.is_none() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Some(Err(libc::EIO));
            }
            g = c.cv.wait_timeout(g, left).unwrap().0;
        }
        g.clone()
    }

    fn read_call(&self, path: &str, off: u64, len: u64) -> Result<(Arc<Vec<u8>>, bool), i32> {
        let since = self.mirror.epoch();
        let r = self.link.call("mount.read", obj(vec![("path", s(path)), ("offset", n(off as f64)), ("length", n(len as f64))]))?;
        let data = data_of(&r)?;
        let eof = r.get("eof").and_then(|e| e.boolean()).unwrap_or(true);
        if let Some(a) = r.get("attr").and_then(attr_of) {
            self.mirror.put_attr_since(path, a, since);
        }
        Ok((Arc::new(data), eof))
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
        put32(&mut b, MAX_IO); // max_write
        put32(&mut b, 1); // time_gran
        b.extend_from_slice(&((MAX_IO / 4096) as u16).to_ne_bytes()); // max_pages
        b.extend_from_slice(&0u16.to_ne_bytes()); // map_alignment
        b.resize(if minor < 23 { 24 } else { 64 }, 0);
        Ok(b)
    }

    fn lookup(&self, parent: u64, body: &[u8]) -> Res {
        let (name, _) = cname(body).ok_or(libc::ENOENT)?;
        // CI's panic row only (the `test-panic` feature, never in a package): a panic in a FUSE thread must end the
        // launcher (panic = "abort"), so the command ends and no mount is left serving nobody.
        #[cfg(feature = "test-panic")]
        if name == ".moss-test-panic" {
            panic!("the panic row");
        }
        let pp = self.path(parent)?;
        let path = join(&pp, name);
        let a = match self.mirror.attr(&path) {
            Some(a) => a,
            None => {
                if self.mirror.known_missing(&pp, name) {
                    return self.negative(&pp);
                }
                self.ensure_tree(&pp);
                match self.mirror.attr(&path) {
                    Some(a) => a,
                    None if self.mirror.known_missing(&pp, name) => return self.negative(&pp),
                    None => match self.getattr_call(&path) {
                        Ok(a) => a,
                        Err(libc::ENOENT) => return self.negative(&pp),
                        Err(e) => return Err(e),
                    },
                }
            }
        };
        let id = self.nodes.remember(&path);
        let mut b = Vec::with_capacity(128);
        self.entry_bytes(id, &path, &a, &mut b);
        Ok(b)
    }

    fn getattr(&self, nodeid: u64) -> Res {
        let path = self.path(nodeid)?;
        let a = self.fetch_attr(&path)?;
        Ok(self.attr_out(nodeid, &path, &a))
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
        Ok(self.attr_out(nodeid, &path, &a))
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
        self.entry_bytes(id, path, &a, &mut b);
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
        self.drop_chunks_under(&path);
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
        self.drop_chunks_under(&from);
        self.drop_chunks_under(&to);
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

    /// Close-to-open: the file's attributes now (the mirror's, while they are good) against what the kernel last saw.
    /// The kernel keeps its pages only when they match. A file not known now costs one `mount.open`, which brings its
    /// first 128 KiB too (most small files whole).
    fn open(&self, nodeid: u64) -> Res {
        let path = self.path(nodeid)?;
        let a = match self.mirror.attr(&path) {
            Some(a) => a,
            None => {
                let since = self.mirror.epoch();
                let r = self.link.call("mount.open", obj(vec![("path", s(&path)), ("length", n(OPEN_INLINE as f64))]))?;
                let a = r.get("attr").and_then(attr_of).ok_or(libc::EIO)?;
                self.mirror.put_attr_since(&path, a, since);
                let d = data_of(&r)?;
                if r.get("eof").and_then(|e| e.boolean()).unwrap_or(false) && d.len() as u64 == a.size {
                    self.mirror.put_data_since(&path, a.stamp(), d, since);
                }
                a
            }
        };
        if a.kind == Kind::Dir {
            return Err(libc::EISDIR);
        }
        self.siblings(&path, &a);
        let same_stamp = self.seen.lock().unwrap().insert(nodeid, a.stamp()) == Some(a.stamp());
        // Kept across opens only while the pages are younger than the longest lifetime; an open that doesn't keep them makes them start over.
        let young = {
            let mut from = self.pages_from.lock().unwrap();
            let young = same_stamp && from.get(&nodeid).map_or(false, |t| t.elapsed() < self.mirror.max_age());
            if !young {
                from.insert(nodeid, Instant::now());
            }
            young
        };
        let fh = self.next_fh.fetch_add(1, Ordering::SeqCst);
        self.files.lock().unwrap().insert(fh, OpenFile { stamp: a.stamp(), next: 0 });
        Ok(Self::open_out(fh, if young { FOPEN_KEEP_CACHE } else { 0 }))
    }

    fn read(&self, nodeid: u64, body: &[u8]) -> Res {
        let me = self.arc();
        let path = self.path(nodeid)?;
        let (fh, off, size) = (get64(body, 0).ok_or(libc::EIO)?, get64(body, 8).ok_or(libc::EIO)?, get32(body, 16).ok_or(libc::EIO)? as u64);
        let (stamp, in_order) = {
            let mut f = self.files.lock().unwrap();
            match f.get_mut(&fh) {
                Some(o) => {
                    let in_order = o.next == off;
                    o.next = off + size;
                    (o.stamp, in_order)
                }
                None => return Err(libc::EBADF),
            }
        };
        if let Some(d) = self.mirror.data(&path, stamp) {
            let start = (off as usize).min(d.len());
            let end = (start + size as usize).min(d.len());
            return Ok(d[start..end].to_vec());
        }
        let ch = self.io_max;
        let mut out = Vec::with_capacity(size as usize);
        let mut at = off;
        while (out.len() as u64) < size {
            let k = at / ch;
            let (d, eof) = me.chunk(&path, stamp, k, true).unwrap_or(Err(libc::EIO))?;
            let start = (at - k * ch) as usize;
            if start >= d.len() {
                break;
            }
            let take = (d.len() - start).min(size as usize - out.len());
            out.extend_from_slice(&d[start..start + take]);
            at += take as u64;
            if eof || (d.len() as u64) < ch {
                break;
            }
        }
        if in_order {
            let k = off / ch;
            // Never past the end the file had when opened (stamp.1 is its size): a small file costs one call, not five.
            for j in k + 1..=k + AHEAD {
                if j * ch >= stamp.1 {
                    break;
                }
                me.chunk(&path, stamp, j, false);
            }
        }
        Ok(out)
    }

    fn write(&self, nodeid: u64, body: &[u8]) -> Res {
        let path = self.path(nodeid)?;
        let (fh, off, size) = (get64(body, 0).ok_or(libc::EIO)?, get64(body, 8).ok_or(libc::EIO)?, get32(body, 16).ok_or(libc::EIO)? as usize);
        let data = body.get(40..40 + size).ok_or(libc::EIO)?;
        let mut done = 0usize;
        let mut last = None;
        while done < data.len() {
            let part = &data[done..(done + self.io_max as usize).min(data.len())];
            let r = self.link.call("mount.write", obj(vec![("path", s(&path)), ("offset", n((off + done as u64) as f64)), ("data", s(&b64_encode(part)))]))?;
            last = r.get("attr").and_then(attr_of);
            done += part.len();
        }
        self.changed(&path, last);
        if let Some(a) = last {
            self.seen.lock().unwrap().insert(nodeid, a.stamp());
            if let Some(o) = self.files.lock().unwrap().get_mut(&fh) {
                o.stamp = a.stamp();
            }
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
        let fh = self.next_fh.fetch_add(1, Ordering::SeqCst);
        self.files.lock().unwrap().insert(fh, OpenFile { stamp: a.stamp(), next: 0 });
        let mut b = Vec::with_capacity(144);
        self.entry_bytes(id, &path, &a, &mut b);
        b.extend_from_slice(&Self::open_out(fh, 0));
        Ok(b)
    }

    fn opendir(&self, nodeid: u64) -> Res {
        let path = self.path(nodeid)?;
        // A listing the mirror has (from `list`, `mount.tree` or `siblings`) while it is good, as it is: a listing that
        // came without data (`mount.tree`) is never asked for again for it; a small file read there brings the folder's
        // next page with data (`siblings`), one call as the listing again would have been, none if nothing is read.
        let entries = match self.mirror.listing(&path) {
            Some(l) => l,
            None => self.list(&path)?,
        };
        let fh = self.next_fh.fetch_add(1, Ordering::SeqCst);
        self.dirs.lock().unwrap().insert(fh, Listing { path: path.clone(), entries });
        // Where the engine watches, the kernel may keep the listing itself until it is told the folder changed.
        Ok(Self::open_out(fh, if self.mirror.watched(&path) { FOPEN_KEEP_CACHE | FOPEN_CACHE_DIR } else { 0 }))
    }

    fn readdir(&self, nodeid: u64, body: &[u8], plus: bool) -> Res {
        let (fh, off, size) = (get64(body, 0).ok_or(libc::EIO)?, get64(body, 8).ok_or(libc::EIO)? as usize, get32(body, 16).ok_or(libc::EIO)? as usize);
        let (path, entries) = {
            let dirs = self.dirs.lock().unwrap();
            let l = dirs.get(&fh).ok_or(libc::EBADF)?;
            (l.path.clone(), l.entries.clone())
        };
        let mut b = Vec::with_capacity(size);
        // Offsets: 0 and 1 are `.` and `..`, then the entries in order.
        for i in off..entries.len() + 2 {
            let (name, attr): (&str, Option<&Attr>) = match i {
                0 => (".", None),
                1 => ("..", None),
                _ => {
                    let (nm, a) = &entries[i - 2];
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
                        let p = join(&path, name);
                        let id = self.nodes.remember(&p);
                        self.entry_bytes(id, &p, a, &mut b);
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

    // ---- the engine's notifications (on the link's reader thread, before any later answer is handed out)

    pub fn note(&self, n: Note) {
        match n {
            Note::Invalidate { paths, all } => {
                if all {
                    self.mirror.clear();
                    self.drop_chunks_under("");
                    self.kernel_forget_under("");
                    return;
                }
                for p in &paths {
                    self.mirror.drop_path(p);
                    self.drop_chunks(p);
                    self.kernel_forget(p);
                    self.kernel_forget(split(p).0);
                }
            }
            Note::Unwatched(path) => {
                for p in self.mirror.unwatched(&path) {
                    self.drop_chunks_under(&p);
                    self.kernel_forget_under(&p);
                }
                eprintln!("moss-mount: the other computer's changes under /{path} are no longer watched: what is read there is re-checked every second");
            }
            Note::Watching => self.mirror.watching(),
            Note::Writable(w) => self.writable.store(w, Ordering::SeqCst),
            Note::End(_) => {}
        }
    }

    fn kernel_note(&self, code: i32, body: Vec<u8>) {
        let _ = self.kernel_notes.lock().unwrap().send((code, body));
    }

    /// The kernel drops what it kept of `path`: its attributes and pages, and its name in its folder.
    fn kernel_forget(&self, path: &str) {
        if let Some(id) = self.nodes.id_of(path) {
            let mut b = Vec::with_capacity(24);
            put64(&mut b, id);
            b.extend_from_slice(&0i64.to_ne_bytes());
            b.extend_from_slice(&0i64.to_ne_bytes());
            self.kernel_note(NOTIFY_INVAL_INODE, b);
        }
        if path.is_empty() {
            return;
        }
        let (parent, name) = split(path);
        if let Some(pid) = self.nodes.id_of(parent) {
            let mut e = Vec::with_capacity(16 + name.len() + 1);
            put64(&mut e, pid);
            put32(&mut e, name.len() as u32);
            put32(&mut e, 0);
            e.extend_from_slice(name.as_bytes());
            e.push(0);
            self.kernel_note(NOTIFY_INVAL_ENTRY, e);
        }
    }

    fn kernel_forget_under(&self, root: &str) {
        for (_, p) in self.nodes.under(root) {
            self.kernel_forget(&p);
        }
        if !root.is_empty() {
            self.kernel_forget(split(root).0);
        }
    }

    /// The Arc this server lives in, for the read-ahead's threads.
    fn arc(&self) -> Arc<Server> {
        self.me.upgrade().expect("the server outlives its requests")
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

#[cfg(test)]
mod tests {
    //! Listings and small files' data against a fake engine on a socket pair (no FUSE device, no mount): a listing asks
    //! for no file's data and is kept while good, and reading a folder's small files costs one listing call with data
    //! per page.
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;

    /// The fake engine's tree: folder → its files' names and sizes (every file's content is `x` repeated).
    struct Fake {
        folders: Mutex<HashMap<String, Vec<(String, u64)>>>,
        calls: Mutex<Vec<(String, String, bool)>>,
        /// A folder whose next listing is answered as it was, after the engine has already sent the note for a name
        /// made there since (`mount.invalidate` before the answer on the link, as the engine may: it answers
        /// asynchronously).
        late_answer: Mutex<Option<String>>,
    }

    impl Fake {
        fn attr(id: u64, dir: bool, size: u64) -> J {
            obj(vec![
                ("id", s(&id.to_string())),
                ("type", s(if dir { "dir" } else { "file" })),
                ("size", n(size as f64)),
                ("mode", n(if dir { 0o755 as f64 } else { 0o644 as f64 })),
                ("mtimeMs", n(1000.0)),
                ("ctimeMs", n(1000.0)),
                ("nlink", n(1.0)),
            ])
        }

        fn answer(&self, method: &str, p: &J) -> J {
            let path = p.get("path").and_then(|v| v.str()).unwrap_or("").to_string();
            let inline = p.get("inlineMax").and_then(|v| v.num());
            self.calls.lock().unwrap().push((method.to_string(), path.clone(), inline.is_some()));
            match method {
                "mount.readdir" => {
                    let files = self.folders.lock().unwrap().get(&path).cloned().unwrap_or_default();
                    let from: usize = p.get("cookie").and_then(|v| v.str()).and_then(|c| c.parse().ok()).unwrap_or(0);
                    let limit = p.get("limit").and_then(|v| v.num()).unwrap_or(1024.0) as usize;
                    let mut entries = Vec::new();
                    let mut i = from;
                    while i < files.len() && entries.len() < limit {
                        let (name, size) = &files[i];
                        let mut e = vec![("name", s(name)), ("attr", Fake::attr(10 + i as u64, false, *size))];
                        if inline.is_some_and(|m| *size as f64 <= m) {
                            e.push(("data", s(&b64_encode(&vec![b'x'; *size as usize]))));
                        }
                        entries.push(obj(e));
                        i += 1;
                    }
                    let mut r = vec![("entries", J::Array(entries))];
                    if i < files.len() {
                        r.push(("cookie", s(&i.to_string())));
                    }
                    obj(r)
                }
                "mount.read" => {
                    let (folder, name) = split(&path);
                    let files = self.folders.lock().unwrap().get(folder).cloned().unwrap_or_default();
                    let i = files.iter().position(|(nm, _)| nm == name).unwrap_or(0);
                    let size = files.get(i).map(|f| f.1).unwrap_or(0);
                    obj(vec![("data", s(&b64_encode(&vec![b'x'; size as usize]))), ("eof", J::Bool(true)), ("attr", Fake::attr(10 + i as u64, false, size))])
                }
                "mount.getattr" => {
                    let (folder, name) = split(&path);
                    let files = self.folders.lock().unwrap().get(folder).cloned().unwrap_or_default();
                    match files.iter().position(|(nm, _)| nm == name) {
                        Some(i) => obj(vec![("attr", Fake::attr(10 + i as u64, false, files[i].1))]),
                        None => obj(vec![("attr", J::Null)]),
                    }
                }
                "mount.tree" => {
                    // The whole subtree in one page (no cookie): every folder at or under the root and its files.
                    let all = self.folders.lock().unwrap().clone();
                    let mut entries = Vec::new();
                    let mut next_id = 10_000u64;
                    let mut folders: Vec<&String> = all.keys().filter(|f| under(f, &path)).collect();
                    folders.sort();
                    for folder in folders {
                        if folder != &path {
                            entries.push(obj(vec![("path", s(folder)), ("attr", Fake::attr(next_id, true, 0))]));
                            next_id += 1;
                        }
                        for (i, (name, size)) in all[folder].iter().enumerate() {
                            entries.push(obj(vec![("path", s(&join(folder, name))), ("attr", Fake::attr(10 + i as u64, false, *size))]));
                        }
                    }
                    obj(vec![("entries", J::Array(entries)), ("watched", J::Bool(false))])
                }
                _ => obj(vec![("ok", J::Bool(true))]),
            }
        }

        /// After an answer for `folder` is made: the name `new` is made there and the note for it is to go first.
        fn note_before(&self, method: &str, p: &J) -> Option<String> {
            let path = p.get("path").and_then(|v| v.str()).unwrap_or("");
            let mut armed = self.late_answer.lock().unwrap();
            if method != "mount.readdir" || armed.as_deref() != Some(path) {
                return None;
            }
            *armed = None;
            self.folders.lock().unwrap().get_mut(path).unwrap().push(("new".into(), 10));
            let note = obj(vec![("jsonrpc", s("2.0")), ("method", s("mount.invalidate")), ("params", obj(vec![("paths", J::Array(vec![s(&join(path, "new"))]))]))]);
            Some(serde_json::to_string(&note).unwrap() + "\n")
        }

        fn count(&self, method: &str, path: &str) -> (usize, usize) {
            let c = self.calls.lock().unwrap();
            let hits: Vec<_> = c.iter().filter(|(m, p, _)| m == method && (path == "*" || p == path)).collect();
            (hits.len(), hits.iter().filter(|(_, _, i)| *i).count())
        }
    }

    fn rig(folders: Vec<(&str, usize, u64)>) -> (Arc<Server>, Arc<Fake>) {
        // Attributes and listings kept 5 s where unwatched, so a slow runner's rows don't cross a lifetime.
        rig_mirror(folders, Duration::from_secs(5))
    }

    fn rig_mirror(folders: Vec<(&str, usize, u64)>, short: Duration) -> (Arc<Server>, Arc<Fake>) {
        let mut map = HashMap::new();
        for (folder, count, size) in folders {
            map.insert(folder.to_string(), (0..count).map(|i| (format!("f{i:04}"), size)).collect::<Vec<_>>());
        }
        let fake = Arc::new(Fake { folders: Mutex::new(map), calls: Mutex::new(Vec::new()), late_answer: Mutex::new(None) });
        let (ours, theirs) = UnixStream::pair().unwrap();
        let f = fake.clone();
        std::thread::spawn(move || {
            let mut w = theirs.try_clone().unwrap();
            for line in BufReader::new(theirs).lines() {
                let Ok(line) = line else { return };
                let Ok(m) = serde_json::from_str::<J>(&line) else { continue };
                let (Some(id), Some(method)) = (m.get("id").cloned(), m.get("method").and_then(|v| v.str())) else { continue };
                let params = m.get("params").cloned().unwrap_or(J::Null);
                let result = f.answer(method, &params);
                if let Some(note) = f.note_before(method, &params) {
                    if w.write_all(note.as_bytes()).is_err() {
                        return;
                    }
                }
                let mut out = serde_json::to_string(&obj(vec![("jsonrpc", s("2.0")), ("id", id), ("result", result)])).unwrap();
                out.push('\n');
                if w.write_all(out.as_bytes()).is_err() {
                    return;
                }
            }
        });
        let link = Link::start(ours, Duration::from_secs(5), 32);
        let mirror = Mirror::new(short, Duration::from_secs(300), false);
        let srv = Server::new(-1, link.clone(), mirror, 1000, 1000, 1 << 20, true, false);
        let notes = srv.clone();
        link.on_note(move |n| notes.note(n));
        (srv, fake)
    }

    /// Opens and reads every file named, as grep does; each read is the file's whole 10 bytes.
    fn read_all(srv: &Server, paths: &[String]) {
        for p in paths {
            let id = srv.nodes.remember(p);
            let out = srv.open(id).unwrap_or_else(|e| panic!("open {p}: errno {e}"));
            let fh = get64(&out, 0).unwrap();
            let mut body = Vec::new();
            put64(&mut body, fh);
            put64(&mut body, 0);
            put32(&mut body, 4096);
            put32(&mut body, 0);
            let d = srv.read(id, &body).unwrap_or_else(|e| panic!("read {p}: errno {e}"));
            assert_eq!(d, vec![b'x'; 10], "{p}");
        }
    }

    #[test]
    fn a_listing_brings_small_files_data_and_is_kept_while_good() {
        let (srv, fake) = rig(vec![("d", 50, 10)]);
        let d = srv.nodes.remember("d");
        srv.opendir(d).unwrap();
        srv.opendir(d).unwrap();
        assert_eq!(fake.count("mount.readdir", "d"), (1, 1), "two listings of one folder: one call, with data");
        let paths: Vec<String> = (0..50).map(|i| format!("d/f{i:04}")).collect();
        read_all(&srv, &paths);
        assert_eq!(fake.count("mount.readdir", "d"), (1, 1), "its files read: no further call");
        assert_eq!(fake.count("mount.read", "*").0, 0, "no small file read by itself");
    }

    #[test]
    fn reading_small_files_costs_one_call_per_folder() {
        let (srv, fake) = rig(vec![("s/d0", 100, 10), ("s/d1", 100, 10), ("s/d2", 100, 10)]);
        for f in 0..3 {
            let dir = format!("s/d{f}");
            srv.opendir(srv.nodes.remember(&dir)).unwrap();
            let paths: Vec<String> = (0..100).map(|i| format!("{dir}/f{i:04}")).collect();
            read_all(&srv, &paths);
        }
        for f in 0..3 {
            assert_eq!(fake.count("mount.readdir", &format!("s/d{f}")), (1, 1), "folder {f}: one listing, with data");
        }
        assert_eq!(fake.count("mount.read", "*").0, 0, "no small file read by itself");
        assert_eq!(fake.count("mount.open", "*").0, 0, "every open answered from the listing's attributes");
    }

    #[test]
    fn a_listing_kept_without_data_costs_no_call_and_one_page_when_read() {
        let (srv, fake) = rig(vec![("t", 100, 10), ("u", 100, 10)]);
        // As a subtree walk leaves them (`mount.tree` carries no data).
        for dir in ["t", "u"] {
            let l = (0..100).map(|i| (format!("f{i:04}"), attr_of(&Fake::attr(10 + i as u64, false, 10)).unwrap())).collect();
            srv.mirror.put_listing(dir, l);
        }
        srv.opendir(srv.nodes.remember("t")).unwrap();
        srv.opendir(srv.nodes.remember("u")).unwrap();
        assert_eq!(fake.count("mount.readdir", "*").0, 0, "folders opened from kept listings: no call");
        let paths: Vec<String> = (0..100).map(|i| format!("u/f{i:04}")).collect();
        read_all(&srv, &paths);
        assert_eq!(fake.count("mount.readdir", "u"), (1, 1), "its files read: one page with data");
        assert_eq!(fake.count("mount.readdir", "t").0, 0, "a folder only opened: still none");
        assert_eq!(fake.count("mount.read", "*").0, 0, "no small file read by itself");
    }

    #[test]
    fn reading_small_files_of_a_large_folder_costs_one_call_per_page() {
        let (srv, fake) = rig(vec![("big", 2500, 10)]);
        srv.opendir(srv.nodes.remember("big")).unwrap();
        assert_eq!(fake.count("mount.readdir", "big"), (3, 3), "the listing: three pages with data");
        let paths: Vec<String> = (0..2500).map(|i| format!("big/f{i:04}")).collect();
        read_all(&srv, &paths);
        assert_eq!(fake.count("mount.readdir", "big"), (3, 3), "its files read: no further call");
        assert_eq!(fake.count("mount.read", "*").0, 0, "no small file read by itself");
    }

    #[test]
    fn a_listing_answered_after_its_note_is_not_kept() {
        let (srv, fake) = rig(vec![("d", 3, 10)]);
        *fake.late_answer.lock().unwrap() = Some("d".into());
        let d = srv.nodes.remember("d");
        srv.opendir(d).unwrap();
        // The note for d/new came before the listing asked for earlier: that listing isn't kept, so the next opening of
        // d asks again and sees the new name.
        assert!(srv.mirror.listing("d").map_or(true, |l| l.iter().any(|(n, _)| n == "new")), "a listing older than its folder's note was kept");
        srv.opendir(d).unwrap();
        let l = srv.mirror.listing("d").expect("the second listing is kept");
        assert!(l.iter().any(|(n, _)| n == "new"), "d/new is listed");
        assert_eq!(fake.count("mount.readdir", "d").0, 2);
    }

    #[test]
    fn a_late_small_file_read_first_costs_one_page_and_its_own_read() {
        let (srv, fake) = rig(vec![("big", 2500, 10)]);
        let l = (0..2500).map(|i| (format!("f{i:04}"), attr_of(&Fake::attr(10 + i as u64, false, 10)).unwrap())).collect();
        srv.mirror.put_listing("big", l);
        read_all(&srv, &["big/f2400".to_string()]);
        assert_eq!(fake.count("mount.readdir", "big"), (1, 1), "one page with data, never the whole folder");
        assert_eq!(fake.count("mount.read", "big/f2400").0, 1, "then the file by itself");
    }

    #[test]
    fn creating_200_files_walks_the_folder_once_not_200_times() {
        // The mirror's short lifetime is zero, so a fetched-whole cover is stale at once: without the walk
        // backoff every new name below re-walks the whole (growing) folder. The backoff is seeded through
        // `note_walk` — the seam for "the walk just taken was slow" — so the row asserts counts, never times.
        let (srv, fake) = rig_mirror(vec![("d", 0, 10)], Duration::from_millis(0));
        let parent = srv.nodes.remember("d");
        let lookup = |name: &str| {
            let mut body = name.as_bytes().to_vec();
            body.push(0);
            srv.lookup(parent, &body)
        };
        // The first new name walks the folder (and is not there yet, as a create's lookup finds it: an
        // unwatched folder answers ENOENT, never a kept "not there").
        assert_eq!(lookup("f0000"), Err(libc::ENOENT), "the first lookup: not there yet");
        assert_eq!(fake.count("mount.tree", "d").0, 1, "the folder walked once");
        srv.note_walk("d", Duration::from_secs(1));
        // Creating 200 small files there: each name is made on the engine, then looked up here. Every lookup
        // asks for that one name on the engine (`mount.getattr`) and finds it; none walks the folder again.
        for i in 0..200 {
            let name = format!("f{i:04}");
            fake.folders.lock().unwrap().get_mut("d").unwrap().push((name.clone(), 10));
            let out = lookup(&name).unwrap_or_else(|e| panic!("lookup {name}: errno {e}"));
            assert!(get64(&out, 0).is_some_and(|id| id > 1), "lookup {name} found the file it just made");
        }
        let trees = fake.count("mount.tree", "d").0;
        let singles = fake.count("mount.getattr", "*").0;
        assert_eq!(trees, 1, "200 creates walked the folder {trees} times, with {singles} single-name asks");
        println!("creating 200 files in one folder: mount.tree walks {trees}, mount.getattr single-name asks {singles}");
        assert_eq!(singles, 201, "every new name asked for by itself (the first lookup included)");
    }
}
