//! What the Windows helper keeps of the other computer's files between requests, and for how long: the bulk answers
//! of the contract (packages/protocol/src/mount.ts, CACHING and CONCURRENCY) put to use, so a program that lists a
//! folder and then opens and reads its small files costs a call per folder, or one per file, not three or four.
//!
//!   * ATTRIBUTES, by lease and path, for the hello's short lifetime (`attrTtlMs`, 1 s where nothing is watched): from
//!     `mount.getattr`, from `mount.open` (asked in its place for an open to read), from a read's answer, and from every entry of a `mount.readdir` page (its attributes come with
//!     it). An open they answer asks nothing. Only what is there is kept ("not there" never is: `negativeTtlMs` 0), under
//!     the exact spelling the answer gave: a lookup in any other spelling (another case, another normalization) is a
//!     miss and is asked for, so a kept listing never answers for a name it doesn't hold exactly (a case-insensitive
//!     holder decides those itself).
//!   * SMALL FILES' DATA, by lease and path and the file's stamp (id, size, mtime), for the same lifetime: the whole of
//!     a file a `mount.readdir` page brought inline (only in DATA MODE: after `DATA_MODE_READS` small-file reads through
//!     the mount within `DATA_MODE_WINDOW`), or that a small file's first read brought (fs.rs asks it whole), served to
//!     an open whose attributes carry the same stamp.
//!   * A HANDLE'S FIRST BYTES (`First`): what an open or its first read was given, served to that handle's reads (the
//!     read of the end included) for the same lifetime from when they were asked for, then dropped. Whole files only,
//!     or the leading bytes of a larger file for the reads inside them.
//!
//! What drops it: any change this mount sends and the engine's `mount.invalidate` and `mount.unwatched` drop every kept
//! attribute and file's data (`forget`, which also bumps a generation, so an answer asked for before is not kept
//! after: the engine sends its notes at once and its answers when they are done); the handles' first bytes go with
//! their path's read-ahead (fs.rs's `forget_data`) and with a lease dropped. The lease is checked before every copy out
//! (`alive`), as before a read. Nothing kept for one lease is served to another: every key carries it. Bytes are
//! bounded: `DATA_BYTES_MAX` in the table, `FIRST_BYTES_MAX` across handles. Lifetimes of 0 keep nothing.
use crate::json::{Get, J};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub type Status = i32;
const STATUS_ACCESS_DENIED: Status = 0xC000_0022u32 as i32;

/// A small file: its whole data may come inline in a listing (the contract's `MOUNT_READDIR_INLINE_MAX`).
pub const SMALL: u64 = 64 * 1024;
/// The most bytes `mount.open` brings (`MOUNT_OPEN_INLINE`).
pub const OPEN_INLINE: u64 = 128 * 1024;
/// Data mode: listings bring small files' data once this many small-file reads went through the mount ...
pub const DATA_MODE_READS: usize = 16;
/// ... within this long.
pub const DATA_MODE_WINDOW: Duration = Duration::from_secs(2);
/// The most attributes kept at once (past it, the ones out of date go, then all).
pub const ATTRS_MAX: usize = 16_384;
/// The most bytes of listings' data kept at once.
pub const DATA_BYTES_MAX: usize = 32 << 20;
/// The most bytes all handles' first bytes hold at once (past it, an open is given none and reads as before).
pub const FIRST_BYTES_MAX: usize = 32 << 20;

type Key = (String, String);

/// What a kept file's data is good for: the same file (id), unchanged (size and mtime).
#[derive(Clone, Debug, PartialEq)]
pub struct Stamp {
    id: String,
    size: u64,
    mtime: f64,
}

impl Stamp {
    pub fn size(&self) -> u64 {
        self.size
    }
}

/// A regular file's stamp from its attributes (None for anything else).
pub fn stamp(attr: &J) -> Option<Stamp> {
    if attr.get("type").and_then(|t| t.str()) != Some("file") {
        return None;
    }
    Some(Stamp { id: attr.get("id")?.str()?.to_string(), size: attr.get("size")?.num()? as u64, mtime: attr.get("mtimeMs")?.num()? })
}

struct Data {
    stamp: Stamp,
    bytes: Arc<Vec<u8>>,
    at: Instant,
}

pub struct Kept {
    keep_ms: AtomicU64,
    gen: AtomicU64,
    attrs: Mutex<HashMap<Key, (J, Instant)>>,
    data: Mutex<(HashMap<Key, Data>, usize)>,
    reads: Mutex<VecDeque<Instant>>,
    first_bytes: Arc<AtomicUsize>,
    first_max: usize,
}

/// A handle's first bytes (see the module's comment). `whole`: the bytes are the file entire (`size` of them).
pub struct First {
    bytes: Arc<Vec<u8>>,
    size: u64,
    whole: bool,
    at: Instant,
    held: Arc<AtomicUsize>,
}

impl Drop for First {
    fn drop(&mut self) {
        self.held.fetch_sub(self.bytes.len(), Ordering::SeqCst);
    }
}

impl First {
    /// One kernel read from these bytes: `Some(Ok(n))` (0: the end of the file), `Some(Err)` when the handle's lease is
    /// gone, `None` when they can't answer it (out of date, or a read past the leading bytes of a larger file): the
    /// caller drops them and reads as before.
    pub fn serve(&self, off: u64, out: &mut [u8], keep: Duration, alive: &dyn Fn() -> bool) -> Option<Result<usize, Status>> {
        if self.at.elapsed() >= keep {
            return None;
        }
        let have = self.bytes.len() as u64;
        let end = off.checked_add(out.len() as u64)?;
        if !self.whole && (end > have || off >= have) {
            return None;
        }
        if !alive() {
            return Some(Err(STATUS_ACCESS_DENIED));
        }
        if off >= self.size.min(have) {
            return Some(Ok(0));
        }
        let n = (self.size.min(have) - off).min(out.len() as u64) as usize;
        out[..n].copy_from_slice(&self.bytes[off as usize..off as usize + n]);
        Some(Ok(n))
    }
}

impl Kept {
    pub fn new(keep_ms: u64) -> Kept {
        Kept::with_first_max(keep_ms, FIRST_BYTES_MAX)
    }

    fn with_first_max(keep_ms: u64, first_max: usize) -> Kept {
        Kept {
            keep_ms: AtomicU64::new(keep_ms),
            gen: AtomicU64::new(0),
            attrs: Mutex::new(HashMap::new()),
            data: Mutex::new((HashMap::new(), 0)),
            reads: Mutex::new(VecDeque::new()),
            first_bytes: Arc::new(AtomicUsize::new(0)),
            first_max,
        }
    }

    pub fn set_keep(&self, ms: u64) {
        self.keep_ms.store(ms, Ordering::SeqCst);
    }

    pub fn keep(&self) -> Duration {
        Duration::from_millis(self.keep_ms.load(Ordering::SeqCst))
    }

    /// The generation now: an answer asked for under it is kept only if nothing was dropped since.
    pub fn gen(&self) -> u64 {
        self.gen.load(Ordering::SeqCst)
    }

    /// Everything kept dropped (a change this mount sent, an invalidation): the handles' first bytes go by their path.
    pub fn forget(&self) {
        // Bumped under both locks: a keep that checked the generation before the bump can't land after the clear.
        let mut a = self.attrs.lock().unwrap();
        let mut d = self.data.lock().unwrap();
        self.gen.fetch_add(1, Ordering::SeqCst);
        a.clear();
        d.0.clear();
        d.1 = 0;
    }

    /// The kept attributes of `path` for this lease, while they last.
    pub fn attr(&self, sid: &str, path: &str) -> Option<J> {
        let keep = self.keep();
        if keep.is_zero() {
            return None;
        }
        let a = self.attrs.lock().unwrap();
        let (j, at) = a.get(&(sid.to_string(), path.to_string()))?;
        (at.elapsed() < keep).then(|| j.clone())
    }

    /// An answer's attributes kept, as of `at` (when it was asked for), if nothing was dropped since `gen`.
    pub fn put_attr(&self, gen: u64, at: Instant, sid: &str, path: &str, attr: &J) {
        let keep = self.keep();
        if keep.is_zero() || attr.is_null() {
            return;
        }
        let mut a = self.attrs.lock().unwrap();
        if self.gen() != gen {
            return;
        }
        if a.len() >= ATTRS_MAX {
            a.retain(|_, (_, t)| t.elapsed() < keep);
            if a.len() >= ATTRS_MAX {
                a.clear();
            }
        }
        a.insert((sid.to_string(), path.to_string()), (attr.clone(), at));
    }

    /// The attributes of `path`: kept, else asked for (`call`: Some, the file's attributes; None, not there), and kept.
    pub fn getattr(&self, sid: &str, path: &str, call: impl FnOnce() -> Result<Option<J>, Status>) -> Result<Option<J>, Status> {
        if let Some(a) = self.attr(sid, path) {
            return Ok(Some(a));
        }
        let gen = self.gen();
        let at = Instant::now();
        let r = call()?;
        if let Some(a) = &r {
            self.put_attr(gen, at, sid, path, a);
        }
        Ok(r)
    }

    /// A listing page's entries (name, attributes, inline data) in folder `dir`, asked for at `at` under `gen`: each
    /// one's attributes kept, and the data of each small file that came whole.
    pub fn seed(&self, gen: u64, at: Instant, sid: &str, dir: &str, entries: &[(String, J, Option<Vec<u8>>)]) {
        for (name, attr, data) in entries {
            let path = if dir.is_empty() { name.clone() } else { format!("{dir}/{name}") };
            if attr.get("type").and_then(|t| t.str()) == Some("dir") {
                note_folder(sid, &path);
            }
            self.put_attr(gen, at, sid, &path, attr);
            if let Some(bytes) = data {
                self.put_data(gen, at, sid, &path, attr, bytes.clone());
            }
        }
    }

    /// A small file's whole data kept (none when it isn't the whole file its attributes describe).
    pub fn put_data(&self, gen: u64, at: Instant, sid: &str, path: &str, attr: &J, bytes: Vec<u8>) {
        let keep = self.keep();
        let Some(st) = stamp(attr) else { return };
        if keep.is_zero() || st.size > SMALL || bytes.len() as u64 != st.size {
            return;
        }
        let mut d = self.data.lock().unwrap();
        if self.gen() != gen {
            return;
        }
        if d.1 + bytes.len() > DATA_BYTES_MAX {
            d.0.retain(|_, v| v.at.elapsed() < keep);
            d.1 = d.0.values().map(|v| v.bytes.len()).sum();
            if d.1 + bytes.len() > DATA_BYTES_MAX {
                d.0.clear();
                d.1 = 0;
            }
        }
        d.1 += bytes.len();
        if let Some(old) = d.0.insert((sid.to_string(), path.to_string()), Data { stamp: st, bytes: Arc::new(bytes), at }) {
            d.1 -= old.bytes.len();
        }
    }

    /// The first bytes for an open of `path` by this lease whose attributes are `attr`: the kept data of the same stamp,
    /// while it lasts.
    pub fn first_for(&self, sid: &str, path: &str, attr: &J) -> Option<First> {
        let keep = self.keep();
        let st = stamp(attr)?;
        if keep.is_zero() {
            return None;
        }
        let (bytes, at) = {
            let d = self.data.lock().unwrap();
            let v = d.0.get(&(sid.to_string(), path.to_string()))?;
            if v.stamp != st || v.at.elapsed() >= keep {
                return None;
            }
            (v.bytes.clone(), v.at)
        };
        self.first(bytes, st.size, true, at)
    }

    /// The first bytes of a read's answer from offset 0 (asked for at `at` under `gen`): its attributes, its data, its
    /// `eof`.
    pub fn first_of_read(&self, gen: u64, at: Instant, attr: &J, bytes: Vec<u8>, eof: bool) -> Option<First> {
        let st = stamp(attr)?;
        if self.keep().is_zero() || self.gen() != gen || bytes.len() as u64 > st.size {
            return None;
        }
        let whole = eof && bytes.len() as u64 == st.size;
        if !whole && bytes.is_empty() {
            return None;
        }
        self.first(Arc::new(bytes), st.size, whole, at)
    }

    fn first(&self, bytes: Arc<Vec<u8>>, size: u64, whole: bool, at: Instant) -> Option<First> {
        let n = bytes.len();
        let mut cur = self.first_bytes.load(Ordering::SeqCst);
        loop {
            if cur + n > self.first_max {
                return None;
            }
            match self.first_bytes.compare_exchange(cur, cur + n, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => break,
                Err(now) => cur = now,
            }
        }
        Some(First { bytes, size, whole, at, held: self.first_bytes.clone() })
    }

    /// A small file's read went through the mount (its first read, served from anywhere).
    pub fn note_small_read(&self, now: Instant) {
        let mut r = self.reads.lock().unwrap();
        r.push_back(now);
        while r.len() > DATA_MODE_READS {
            r.pop_front();
        }
    }

    /// Whether listings bring small files' data now: `DATA_MODE_READS` small-file reads within `DATA_MODE_WINDOW`.
    pub fn data_mode(&self, now: Instant) -> bool {
        if self.keep().is_zero() {
            return false;
        }
        let r = self.reads.lock().unwrap();
        r.len() >= DATA_MODE_READS && r.front().is_some_and(|t| now.saturating_duration_since(*t) <= DATA_MODE_WINDOW)
    }

    #[cfg(test)]
    fn first_held(&self) -> usize {
        self.first_bytes.load(Ordering::SeqCst)
    }
}

/// Paths seen as folders (by lease): a HINT for which request an open sends (a folder's open asks `mount.getattr`, never
/// `mount.open`, which a folder refuses), never an answer: nothing is served from it, so it outlives the lifetimes and
/// drops. Matched without ASCII case (Windows hands a lookup over in its own case: `REPO/p6` for `repo/p6`), so a hint
/// may only ever pick the getattr the open would have sent anyway. At most `FOLDERS_MAX`, all forgotten past it.
static FOLDERS: Mutex<Option<std::collections::HashSet<Key>>> = Mutex::new(None);
pub const FOLDERS_MAX: usize = 65_536;

/// A path's key for the hint: ASCII case folded; a path with anything else is taken as it is.
fn folded(path: &str) -> String {
    if path.is_ascii() { path.to_ascii_lowercase() } else { path.to_string() }
}

pub fn note_folder(sid: &str, path: &str) {
    let mut f = FOLDERS.lock().unwrap();
    let f = f.get_or_insert_with(Default::default);
    if f.len() >= FOLDERS_MAX {
        f.clear();
    }
    f.insert((sid.to_string(), folded(path)));
}

pub fn folder_hint(sid: &str, path: &str) -> bool {
    FOLDERS.lock().unwrap().as_ref().is_some_and(|f| f.contains(&(sid.to_string(), folded(path))))
}

/// The inline bytes one listing may hold while it is read, `DATA_BYTES_MAX` in all: past it, later entries are listed
/// and their attributes kept, but their data is let go (and no more is asked for).
#[derive(Default)]
pub struct InlineBudget(usize);

impl InlineBudget {
    pub fn new() -> InlineBudget {
        InlineBudget(0)
    }
    /// Whether `n` more bytes may be held.
    pub fn take(&mut self, n: usize) -> bool {
        if self.0.saturating_add(n) > DATA_BYTES_MAX {
            self.0 = DATA_BYTES_MAX;
            return false;
        }
        self.0 += n;
        true
    }
    /// Whether the budget is spent (a later page needn't bring data).
    pub fn spent(&self) -> bool {
        self.0 >= DATA_BYTES_MAX
    }
}

/// Whether a page of a folder's listing is answered from what the handle already read: a later page (the kernel names
/// the entry it ended at) of a listing read within `max`. A new enumeration (no marker) reads the folder afresh.
pub fn from_held(read_at: Option<Instant>, marker: bool, max: Duration) -> bool {
    marker && read_at.is_some_and(|t| t.elapsed() <= max)
}

/// Where a page starts: just after the entry named `marker` (from the first with none); past the end when the marker
/// isn't there (the page is empty: the enumeration ends).
pub fn page_start<'a>(names: impl Iterator<Item = &'a str>, marker: Option<&str>) -> usize {
    let Some(m) = marker else { return 0 };
    let mut n = 0;
    for name in names {
        n += 1;
        if name == m {
            return n;
        }
    }
    usize::MAX
}

// Run on the Windows runner by rows.ps1's `kept.unit` section (`cargo test … windows::kept::`).
#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::{obj, s, u};
    use std::cell::Cell;

    fn file(id: u64, size: u64, mtime: u64) -> J {
        obj(vec![("id", s(&id.to_string())), ("type", s("file")), ("size", u(size)), ("mode", u(0o644)), ("mtimeMs", u(mtime)), ("ctimeMs", u(mtime)), ("nlink", u(1))])
    }
    fn dir(id: u64) -> J {
        obj(vec![("id", s(&id.to_string())), ("type", s("dir")), ("size", u(0)), ("mode", u(0o755)), ("mtimeMs", u(1)), ("ctimeMs", u(1)), ("nlink", u(1))])
    }
    fn read(f: &First, off: u64, n: usize, keep: Duration, alive: bool) -> Option<Result<Vec<u8>, Status>> {
        let mut out = vec![0u8; n];
        f.serve(off, &mut out, keep, &|| alive).map(|r| r.map(|got| out[..got].to_vec()))
    }
    const KEEP: Duration = Duration::from_millis(1000);

    #[test]
    fn a_listing_seeds_attributes_and_the_open_after_it_makes_no_getattr() {
        let k = Kept::new(1000);
        let entries = vec![("a.txt".to_string(), file(11, 3, 5), None), ("sub".to_string(), dir(12), None)];
        k.seed(k.gen(), Instant::now(), "S-A", "src", &entries);
        let calls = Cell::new(0);
        let call = || -> Result<Option<J>, Status> {
            calls.set(calls.get() + 1);
            Ok(Some(file(99, 1, 1)))
        };
        assert_eq!(k.getattr("S-A", "src/a.txt", call).unwrap().unwrap(), file(11, 3, 5));
        assert_eq!(k.getattr("S-A", "src/sub", call).unwrap().unwrap(), dir(12));
        assert_eq!(calls.get(), 0, "the open after a listing asks nothing");
        // Another lease, another spelling, a name the listing didn't hold: each asked for.
        k.getattr("S-B", "src/a.txt", call).unwrap();
        k.getattr("S-A", "SRC/A.TXT", call).unwrap();
        k.getattr("S-A", "src/b.txt", call).unwrap();
        assert_eq!(calls.get(), 3);
        // "Not there" is never kept: asked again each time.
        let none = || -> Result<Option<J>, Status> {
            calls.set(calls.get() + 1);
            Ok(None)
        };
        assert!(k.getattr("S-A", "src/gone", none).unwrap().is_none());
        assert!(k.getattr("S-A", "src/gone", none).unwrap().is_none());
        assert_eq!(calls.get(), 5);
    }

    #[test]
    fn kept_attributes_last_the_hello_lifetime_and_none_with_zero() {
        let k = Kept::new(40);
        k.seed(k.gen(), Instant::now(), "S-A", "", &[("a".to_string(), file(1, 1, 1), None)]);
        assert!(k.attr("S-A", "a").is_some());
        std::thread::sleep(Duration::from_millis(60));
        assert!(k.attr("S-A", "a").is_none(), "out of date");
        let z = Kept::new(0);
        z.seed(z.gen(), Instant::now(), "S-A", "", &[("a".to_string(), file(1, 1, 1), Some(b"x".to_vec()))]);
        assert!(z.attr("S-A", "a").is_none());
        assert!(z.first_for("S-A", "a", &file(1, 1, 1)).is_none());
    }

    #[test]
    fn the_bytes_of_a_first_read_serve_the_reads_after_it() {
        let k = Kept::new(1000);
        let f = k.first_of_read(k.gen(), Instant::now(), &file(7, 5, 9), b"hello".to_vec(), true).unwrap();
        assert_eq!(read(&f, 0, 4096, KEEP, true), Some(Ok(b"hello".to_vec())));
        assert_eq!(read(&f, 2, 2, KEEP, true), Some(Ok(b"ll".to_vec())));
        assert_eq!(read(&f, 5, 4096, KEEP, true), Some(Ok(vec![])), "the end of the file");
        // A larger file's leading bytes: the reads inside them only.
        let big = k.first_of_read(k.gen(), Instant::now(), &file(8, 1000, 9), vec![3u8; 100], false).unwrap();
        assert_eq!(read(&big, 0, 64, KEEP, true), Some(Ok(vec![3u8; 64])));
        assert_eq!(read(&big, 64, 64, KEEP, true), None, "past the leading bytes: asked for as before");
        // Out of date: not served.
        assert_eq!(read(&f, 0, 10, Duration::from_millis(0), true), None);
        // A folder or a bad answer gives none.
        assert!(k.first_of_read(k.gen(), Instant::now(), &dir(1), vec![], true).is_none());
        assert!(k.first_of_read(k.gen(), Instant::now(), &file(9, 2, 9), b"toolong".to_vec(), true).is_none());
    }

    #[test]
    fn an_invalidation_a_write_and_a_dropped_lease_stop_kept_data() {
        let k = Kept::new(1000);
        let a = file(21, 2, 3);
        let page = vec![("x.txt".to_string(), a.clone(), Some(b"hi".to_vec()))];
        k.seed(k.gen(), Instant::now(), "S-A", "d", &page);
        let f = k.first_for("S-A", "d/x.txt", &a).expect("the listing's data, for the same stamp");
        assert_eq!(read(&f, 0, 10, KEEP, true), Some(Ok(b"hi".to_vec())));
        // Not for another lease, nor for another stamp.
        assert!(k.first_for("S-B", "d/x.txt", &a).is_none());
        assert!(k.first_for("S-A", "d/x.txt", &file(21, 2, 4)).is_none());
        assert!(k.first_for("S-A", "D/X.TXT", &a).is_none());
        // A dropped lease: nothing more from the handle's bytes.
        assert_eq!(read(&f, 0, 10, KEEP, false), Some(Err(STATUS_ACCESS_DENIED)));
        // An invalidation (and every change this mount sends: the same drop): nothing kept is given out after it.
        k.forget();
        assert!(k.first_for("S-A", "d/x.txt", &a).is_none());
        assert!(k.attr("S-A", "d/x.txt").is_none());
        // An answer asked for before the drop is not kept after it (a write raced by a listing on its way).
        let before = k.gen();
        k.forget();
        k.seed(before, Instant::now(), "S-A", "d", &page);
        assert!(k.attr("S-A", "d/x.txt").is_none());
        assert!(k.first_for("S-A", "d/x.txt", &a).is_none());
        assert!(k.first_of_read(before, Instant::now(), &a, b"hi".to_vec(), true).is_none());
    }

    #[test]
    fn an_answer_asked_before_a_note_is_not_kept() {
        // The engine sends its notes at once and answers requests when they are done: a `mount.invalidate` may arrive
        // while a request asked before it is still on its way. Each keep is checked, under its lock, against the drops
        // that came after its ask.
        let k = Kept::new(1000);
        let a = file(31, 2, 7);
        // A getattr whose answer comes after the note.
        let got = k.getattr("S-A", "f", || -> Result<Option<J>, Status> {
            k.forget();
            Ok(Some(a.clone()))
        });
        assert_eq!(got.unwrap(), Some(a.clone()), "the answer is still the answer to the request");
        assert!(k.attr("S-A", "f").is_none(), "but it isn't kept");
        // A listing page and its inline data, a first read's bytes: asked under the old generation, none kept.
        let asked = k.gen();
        let at = Instant::now();
        k.forget();
        k.seed(asked, at, "S-A", "", &[("f".to_string(), a.clone(), Some(b"hi".to_vec()))]);
        assert!(k.attr("S-A", "f").is_none());
        assert!(k.first_for("S-A", "f", &a).is_none());
        k.put_attr(asked, at, "S-A", "f", &a);
        k.put_data(asked, at, "S-A", "f", &a, b"hi".to_vec());
        assert!(k.attr("S-A", "f").is_none());
        assert!(k.first_for("S-A", "f", &a).is_none());
        assert!(k.first_of_read(asked, at, &a, b"hi".to_vec(), true).is_none());
        // Asked after the note: kept as ever.
        k.seed(k.gen(), Instant::now(), "S-A", "", &[("f".to_string(), a.clone(), Some(b"hi".to_vec()))]);
        assert!(k.attr("S-A", "f").is_some());
        assert!(k.first_for("S-A", "f", &a).is_some());
    }

    #[test]
    fn a_later_page_comes_from_the_listing_held_and_a_new_enumeration_reads_afresh() {
        let max = Duration::from_millis(1000);
        let now = Some(Instant::now());
        assert!(from_held(now, true, max), "a later page of a listing just read");
        assert!(!from_held(now, false, max), "a new enumeration reads the folder afresh");
        assert!(!from_held(None, true, max), "nothing held");
        assert!(!from_held(Instant::now().checked_sub(Duration::from_millis(1500)), true, max), "held too long");
        let names = ["a", "b", "c"];
        assert_eq!(page_start(names.iter().copied(), None), 0);
        assert_eq!(page_start(names.iter().copied(), Some("a")), 1);
        assert_eq!(page_start(names.iter().copied(), Some("c")), 3, "after the last: an empty page");
        assert_eq!(page_start(names.iter().copied(), Some("B")), usize::MAX, "a marker not held: nothing more");
    }

    #[test]
    fn a_folder_seen_is_a_hint_for_the_lease_that_saw_it() {
        let k = Kept::new(1000);
        assert!(!folder_hint("S-A", "hint/sub"));
        k.seed(k.gen(), Instant::now(), "S-A", "hint", &[("sub".to_string(), dir(41), None), ("f".to_string(), file(42, 1, 1), None)]);
        assert!(folder_hint("S-A", "hint/sub"), "a listing's folder");
        assert!(folder_hint("S-A", "HINT/SUB"), "in Windows' own case too");
        assert!(!folder_hint("S-A", "hint/f"), "not a file");
        assert!(!folder_hint("S-B", "hint/sub"), "not for another lease");
        k.forget();
        assert!(folder_hint("S-A", "hint/sub"), "a hint, not an answer: it outlives a drop");
        note_folder("S-B", "hint/other");
        assert!(folder_hint("S-B", "hint/other"));
        note_folder("S-A", "hint/Ärger");
        assert!(folder_hint("S-A", "hint/Ärger"));
        assert!(!folder_hint("S-A", "hint/ärger"), "beyond ASCII: exactly as given");
    }

    #[test]
    fn a_listing_holds_inline_bytes_up_to_the_bound_and_lists_on_past_it() {
        let mut b = InlineBudget::new();
        let chunk = 64 * 1024;
        let fits = DATA_BYTES_MAX / chunk;
        for _ in 0..fits {
            assert!(b.take(chunk));
        }
        assert!(!b.take(chunk), "past the bound: the entry is listed, its data let go");
        assert!(b.spent(), "and no more data is asked for");
        assert!(!b.take(1));
    }

    #[test]
    fn only_whole_small_files_are_kept_and_bytes_are_bounded() {
        let k = Kept::with_first_max(1000, 8);
        let g = k.gen();
        k.put_data(g, Instant::now(), "S-A", "part", &file(1, 10, 1), b"abc".to_vec());
        k.put_data(g, Instant::now(), "S-A", "big", &file(2, SMALL + 1, 1), vec![0u8; SMALL as usize + 1]);
        assert!(k.first_for("S-A", "part", &file(1, 10, 1)).is_none());
        assert!(k.first_for("S-A", "big", &file(2, SMALL + 1, 1)).is_none());
        k.put_data(g, Instant::now(), "S-A", "a", &file(3, 5, 1), b"12345".to_vec());
        let one = k.first_for("S-A", "a", &file(3, 5, 1)).unwrap();
        assert_eq!(k.first_held(), 5);
        assert!(k.first_for("S-A", "a", &file(3, 5, 1)).is_none(), "past the handles' bound: none");
        drop(one);
        assert_eq!(k.first_held(), 0);
        assert!(k.first_for("S-A", "a", &file(3, 5, 1)).is_some());
    }

    #[test]
    fn data_mode_on_after_sixteen_small_reads_in_two_seconds_and_off_after() {
        let k = Kept::new(1000);
        let t0 = Instant::now();
        for i in 0..15 {
            k.note_small_read(t0 + Duration::from_millis(i * 10));
        }
        assert!(!k.data_mode(t0 + Duration::from_millis(200)), "fifteen: off");
        k.note_small_read(t0 + Duration::from_millis(300));
        assert!(k.data_mode(t0 + Duration::from_millis(300)), "sixteen within 2 s: on");
        assert!(!k.data_mode(t0 + Duration::from_millis(2500)), "the window passed: off");
        // Sixteen spread over more than 2 s: off.
        let k2 = Kept::new(1000);
        for i in 0..16 {
            k2.note_small_read(t0 + Duration::from_millis(i * 200));
        }
        assert!(!k2.data_mode(t0 + Duration::from_millis(3000)));
        // Nothing kept (a zero lifetime): never on.
        let z = Kept::new(0);
        for _ in 0..20 {
            z.note_small_read(t0);
        }
        assert!(!z.data_mode(t0));
    }
}
