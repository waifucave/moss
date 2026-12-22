//! What the kernel knows the mount's files by: a FUSE node id per path it has looked up, counted as the kernel counts
//! them (FORGET), and the helper's mirror of what the engine answered (attributes, listings, small files' data).
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const ROOT: u64 = 1;

/// A file's attributes as the engine reports them (`MountAttr`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Attr {
    pub id: u64,
    pub kind: Kind,
    pub size: u64,
    pub mode: u32,
    pub mtime_ms: f64,
    pub ctime_ms: f64,
}

/// What identifies one version of a file's content: the file, its size and its mtime.
pub type Stamp = (u64, u64, u64);

impl Attr {
    pub fn stamp(&self) -> Stamp {
        (self.id, self.size, self.mtime_ms.to_bits())
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    File,
    Dir,
    Link,
}

struct Node {
    /// None once the file was removed or replaced under this name: the kernel may still hold the id.
    path: Option<String>,
    nlookup: u64,
}

struct Inner {
    by_id: HashMap<u64, Node>,
    by_path: HashMap<String, u64>,
    next: u64,
}

pub struct Nodes {
    inner: Mutex<Inner>,
}

pub fn join(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{parent}/{name}")
    }
}

pub fn split(path: &str) -> (&str, &str) {
    match path.rfind('/') {
        Some(i) => (&path[..i], &path[i + 1..]),
        None => ("", path),
    }
}

/// `path` is `root` or inside it.
pub fn under(path: &str, root: &str) -> bool {
    root.is_empty() || path == root || (path.len() > root.len() && path.starts_with(root) && path.as_bytes()[root.len()] == b'/')
}

impl Nodes {
    pub fn new() -> Nodes {
        let mut by_id = HashMap::new();
        by_id.insert(ROOT, Node { path: Some(String::new()), nlookup: 1 });
        let mut by_path = HashMap::new();
        by_path.insert(String::new(), ROOT);
        Nodes { inner: Mutex::new(Inner { by_id, by_path, next: 2 }) }
    }

    pub fn path(&self, id: u64) -> Option<String> {
        self.inner.lock().unwrap().by_id.get(&id).and_then(|n| n.path.clone())
    }

    pub fn id_of(&self, path: &str) -> Option<u64> {
        self.inner.lock().unwrap().by_path.get(path).copied()
    }

    /// The node for `path`, counted once more (a LOOKUP's or a READDIRPLUS entry's reference).
    pub fn remember(&self, path: &str) -> u64 {
        let mut g = self.inner.lock().unwrap();
        if let Some(&id) = g.by_path.get(path) {
            g.by_id.get_mut(&id).unwrap().nlookup += 1;
            return id;
        }
        let id = g.next;
        g.next += 1;
        g.by_id.insert(id, Node { path: Some(path.to_string()), nlookup: 1 });
        g.by_path.insert(path.to_string(), id);
        id
    }

    pub fn forget(&self, id: u64, n: u64) {
        if id == ROOT {
            return;
        }
        let mut g = self.inner.lock().unwrap();
        let gone = match g.by_id.get_mut(&id) {
            Some(node) => {
                node.nlookup = node.nlookup.saturating_sub(n);
                node.nlookup == 0
            }
            None => false,
        };
        if gone {
            if let Some(Node { path: Some(p), .. }) = g.by_id.remove(&id) {
                if g.by_path.get(&p) == Some(&id) {
                    g.by_path.remove(&p);
                }
            }
        }
    }

    /// The name no longer names this node (removed, or replaced by a rename onto it).
    pub fn detach(&self, path: &str) {
        let mut g = self.inner.lock().unwrap();
        if let Some(id) = g.by_path.remove(path) {
            if let Some(n) = g.by_id.get_mut(&id) {
                n.path = None;
            }
        }
    }

    /// A rename: the node at `from` and everything under it take their new paths.
    pub fn renamed(&self, from: &str, to: &str) {
        if from.is_empty() {
            return;
        }
        self.detach(to);
        let mut g = self.inner.lock().unwrap();
        let moved: Vec<(String, u64)> = g.by_path.iter().filter(|(p, _)| under(p, from)).map(|(p, id)| (p.clone(), *id)).collect();
        for (old, _) in &moved {
            g.by_path.remove(old);
        }
        for (old, id) in moved {
            let new = format!("{to}{}", &old[from.len()..]);
            g.by_path.insert(new.clone(), id);
            if let Some(n) = g.by_id.get_mut(&id) {
                n.path = Some(new);
            }
        }
    }

    /// Every live node at or under `root`, with its path.
    pub fn under(&self, root: &str) -> Vec<(u64, String)> {
        self.inner.lock().unwrap().by_path.iter().filter(|(p, _)| under(p, root)).map(|(p, id)| (*id, p.clone())).collect()
    }
}

/// How far a subtree fetched whole by `mount.tree` is known.
#[derive(Clone, Copy)]
pub struct Cover {
    pub at: Instant,
    /// The walk stopped at its page budget: its attributes are known, its listings and misses are not, and it isn't
    /// walked again (single lookups answer there).
    pub partial: bool,
}

/// The helper's mirror of the engine's answers (the contract's CACHING): attributes, whole listings, small files'
/// data, and which subtrees were fetched whole. How long each is good for depends on where it is:
///   * in a WATCHED place (the hello's `watch: "mount"`, or a subtree `mount.tree` answered `watched: true` for), until
///     `mount.invalidate` names it or `mount.unwatched` drops the place, re-checked at most every `watchedMaxMs`; a
///     name missing from a kept listing is answered "not there" without asking;
///   * anywhere else, for the short lifetimes (1 s), and a miss is always asked again.
/// Everything is in memory; nothing the mount serves is written to the local disk.
pub struct Mirror {
    short: Duration,
    long: Duration,
    watch_all: AtomicBool,
    roots: Mutex<Vec<String>>,
    attrs: Mutex<HashMap<String, (Attr, Instant)>>,
    dirs: Mutex<HashMap<String, (Arc<Vec<(String, Attr)>>, Instant)>>,
    data: Mutex<(HashMap<String, (Stamp, Arc<Vec<u8>>, Instant)>, usize)>,
    covers: Mutex<HashMap<String, Cover>>,
    /// Every drop, numbered: an answer asked for before a drop that covers its path is never kept (`*_since`). The
    /// engine may send `mount.invalidate` while an answer computed before the change is still on its way (it answers
    /// asynchronously, `packages/core/src/mount/link.ts`), and the link hands that answer out after the note.
    log: Mutex<DropLog>,
}

/// The drops since the oldest kept: (number, path); `floor`: every number at or below it is forgotten.
struct DropLog {
    next: u64,
    recs: VecDeque<(u64, String)>,
    floor: u64,
}

/// The most drops remembered; an answer older than all of them is never kept.
const DROPS_KEPT: usize = 4096;

/// The most small files' data the mirror keeps in memory.
const DATA_MAX: usize = 256 * 1024 * 1024;

impl Mirror {
    pub fn new(short: Duration, long: Duration, watch_all: bool) -> Mirror {
        Mirror {
            short,
            long,
            watch_all: AtomicBool::new(watch_all),
            roots: Mutex::new(Vec::new()),
            attrs: Mutex::new(HashMap::new()),
            dirs: Mutex::new(HashMap::new()),
            data: Mutex::new((HashMap::new(), 0)),
            covers: Mutex::new(HashMap::new()),
            log: Mutex::new(DropLog { next: 0, recs: VecDeque::new(), floor: 0 }),
        }
    }

    /// Where the drops stand now: taken before a request, handed to `*_since` with its answer.
    pub fn epoch(&self) -> u64 {
        self.log.lock().unwrap().next
    }

    fn note_drop(&self, path: &str) {
        let mut g = self.log.lock().unwrap();
        g.next += 1;
        let n = g.next;
        g.recs.push_back((n, path.to_string()));
        while g.recs.len() > DROPS_KEPT {
            if let Some((e, _)) = g.recs.pop_front() {
                g.floor = e;
            }
        }
    }

    /// Runs `keep` (a put) only if no drop since `since` covers `path` (the path, anything above it, or a name in it),
    /// holding the log so no drop slips between the check and the put.
    fn keep_since(&self, path: &str, since: u64, keep: impl FnOnce()) -> bool {
        let g = self.log.lock().unwrap();
        let stale = since < g.floor || g.recs.iter().rev().take_while(|(e, _)| *e > since).any(|(_, p)| under(path, p) || path == split(p).0);
        if !stale {
            keep();
        }
        !stale
    }

    pub fn put_attr_since(&self, path: &str, a: Attr, since: u64) -> bool {
        self.keep_since(path, since, || self.put_attr(path, a))
    }

    pub fn put_listing_since(&self, path: &str, entries: Vec<(String, Attr)>, since: u64) -> bool {
        self.keep_since(path, since, || self.put_listing(path, entries))
    }

    /// A small file's data, kept only if nothing since `since` dropped it or its folder.
    pub fn put_data_since(&self, path: &str, stamp: Stamp, d: Vec<u8>, since: u64) -> bool {
        self.keep_since(path, since, || self.put_data(path, stamp, d))
    }

    pub fn put_cover_since(&self, root: &str, partial: bool, since: u64) -> bool {
        self.keep_since(root, since, || self.put_cover(root, partial))
    }

    /// The longest anything kept here is good for (the contract's `watchedMaxMs`): kept file data, and the kernel's pages across opens.
    pub fn max_age(&self) -> Duration {
        self.long
    }

    pub fn watched(&self, path: &str) -> bool {
        self.watch_all.load(Ordering::SeqCst) || self.roots.lock().unwrap().iter().any(|r| under(path, r))
    }

    /// How long what's known of `path` is good for.
    pub fn ttl(&self, path: &str) -> Duration {
        if self.watched(path) {
            self.long
        } else {
            self.short
        }
    }

    fn fresh(&self, path: &str, at: Instant) -> bool {
        at.elapsed() < self.ttl(path)
    }

    pub fn set_watched(&self, root: &str, yes: bool) {
        let mut r = self.roots.lock().unwrap();
        r.retain(|x| x != root);
        if yes {
            r.push(root.to_string());
        }
    }

    /// A watch ended (`mount.unwatched`): every watched place at, under or over `path` loses its long lifetimes, and
    /// what was kept there goes. Returns the places dropped, for the kernel's caches.
    pub fn unwatched(&self, path: &str) -> Vec<String> {
        let mut dropped = vec![path.to_string()];
        if path.is_empty() {
            self.watch_all.store(false, Ordering::SeqCst);
            self.roots.lock().unwrap().clear();
            self.clear();
            return dropped;
        }
        {
            let mut r = self.roots.lock().unwrap();
            r.retain(|x| {
                let hit = under(x, path) || under(path, x);
                if hit {
                    dropped.push(x.clone());
                }
                !hit
            });
        }
        for d in &dropped {
            self.drop_tree(d);
        }
        dropped
    }

    /// The whole mount is watched again: the long lifetimes apply to what is asked for from now. What was kept while
    /// unwatched may already be stale (a change no note reported), and a lifetime is checked when read, so it goes.
    pub fn watching(&self) {
        self.clear();
        self.watch_all.store(true, Ordering::SeqCst);
    }

    pub fn attr(&self, path: &str) -> Option<Attr> {
        let hit = self.attrs.lock().unwrap().get(path).copied();
        hit.filter(|(_, at)| self.fresh(path, *at)).map(|(a, _)| a)
    }

    pub fn put_attr(&self, path: &str, a: Attr) {
        self.attrs.lock().unwrap().insert(path.to_string(), (a, Instant::now()));
    }

    pub fn listing(&self, path: &str) -> Option<Arc<Vec<(String, Attr)>>> {
        let hit = self.dirs.lock().unwrap().get(path).cloned();
        hit.filter(|(_, at)| self.fresh(path, *at)).map(|(l, _)| l)
    }

    /// A whole listing, and the attributes of everything in it.
    pub fn put_listing(&self, path: &str, entries: Vec<(String, Attr)>) {
        let now = Instant::now();
        {
            let mut a = self.attrs.lock().unwrap();
            for (name, attr) in &entries {
                a.insert(join(path, name), (*attr, now));
            }
        }
        self.dirs.lock().unwrap().insert(path.to_string(), (Arc::new(entries), now));
    }

    /// Whether `name` is known NOT to be in `parent` (only in a watched place, from a kept listing).
    pub fn known_missing(&self, parent: &str, name: &str) -> bool {
        if !self.watched(parent) {
            return false;
        }
        match self.listing(parent) {
            Some(l) => !l.iter().any(|(n, _)| n == name),
            None => false,
        }
    }

    pub fn data(&self, path: &str, stamp: Stamp) -> Option<Arc<Vec<u8>>> {
        // Kept by stamp, and only as long as the longest lifetime anything here has (the contract's `watchedMaxMs`): a rule or a
        // permission that changed on the other computer changes no file's stamp, so the data is asked for again after that.
        let g = self.data.lock().unwrap();
        g.0.get(path).filter(|(s, _, at)| *s == stamp && at.elapsed() < self.long).map(|(_, d, _)| d.clone())
    }

    pub fn put_data(&self, path: &str, stamp: Stamp, d: Vec<u8>) {
        let mut g = self.data.lock().unwrap();
        if g.1 + d.len() > DATA_MAX {
            g.0.clear();
            g.1 = 0;
        }
        g.1 += d.len();
        if let Some((_, old, _)) = g.0.insert(path.to_string(), (stamp, Arc::new(d), Instant::now())) {
            g.1 -= old.len();
        }
    }

    /// The fetched-whole subtree `path` is in, if any (the deepest).
    pub fn cover_of(&self, path: &str) -> Option<(String, Cover)> {
        let g = self.covers.lock().unwrap();
        g.iter().filter(|(r, _)| under(path, r)).max_by_key(|(r, _)| r.len()).map(|(r, c)| (r.clone(), *c))
    }

    pub fn cover_fresh(&self, root: &str, c: &Cover) -> bool {
        c.partial || self.fresh(root, c.at)
    }

    pub fn put_cover(&self, root: &str, partial: bool) {
        let mut g = self.covers.lock().unwrap();
        g.retain(|r, _| !under(r, root));
        g.insert(root.to_string(), Cover { at: Instant::now(), partial });
    }

    fn drop_data(&self, keep: impl Fn(&str) -> bool) {
        let mut g = self.data.lock().unwrap();
        let mut freed = 0;
        g.0.retain(|p, (_, d, _)| {
            let k = keep(p);
            if !k {
                freed += d.len();
            }
            k
        });
        g.1 -= freed;
    }

    /// A path changed: its own attributes, data and listing, and its folder's listing.
    pub fn drop_path(&self, path: &str) {
        self.note_drop(path);
        self.attrs.lock().unwrap().remove(path);
        {
            let mut d = self.dirs.lock().unwrap();
            d.remove(path);
            d.remove(split(path).0);
        }
        self.drop_data(|p| p != path);
    }

    /// Everything at or under `path`, its folder's listing, and the fetched-whole marks over it.
    pub fn drop_tree(&self, path: &str) {
        self.note_drop(path);
        self.attrs.lock().unwrap().retain(|p, _| !under(p, path));
        {
            let mut d = self.dirs.lock().unwrap();
            d.retain(|p, _| !under(p, path));
            d.remove(split(path).0);
        }
        self.drop_data(|p| !under(p, path));
        self.covers.lock().unwrap().retain(|r, _| !under(r, path) && !under(path, r));
    }

    pub fn clear(&self) {
        self.note_drop("");
        self.attrs.lock().unwrap().clear();
        self.dirs.lock().unwrap().clear();
        *self.data.lock().unwrap() = (HashMap::new(), 0);
        self.covers.lock().unwrap().clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(id: u64) -> Attr {
        Attr { id, kind: Kind::File, size: 1, mode: 0o644, mtime_ms: 1.0, ctime_ms: 1.0 }
    }

    #[test]
    fn under_is_by_whole_names() {
        assert!(under("a/b", "a"));
        assert!(under("a", "a"));
        assert!(!under("ab", "a"));
        assert!(under("x", ""));
    }

    #[test]
    fn watched_places_keep_and_answer_misses() {
        let m = Mirror::new(Duration::from_millis(0), Duration::from_secs(300), false);
        m.put_listing("p", vec![("f".into(), a(2))]);
        assert!(m.attr("p/f").is_none(), "unwatched with a zero lifetime: nothing kept");
        assert!(!m.known_missing("p", "g"));
        m.set_watched("p", true);
        assert!(m.attr("p/f").is_some());
        assert!(m.known_missing("p", "g"));
        assert!(!m.known_missing("p", "f"));
        let dropped = m.unwatched("p/q");
        assert!(dropped.contains(&"p".to_string()));
        assert!(m.attr("p/f").is_none());
        assert!(!m.watched("p/f"));
    }

    #[test]
    fn data_by_stamp() {
        let m = Mirror::new(Duration::from_secs(1), Duration::from_secs(300), true);
        m.put_data("x", a(3).stamp(), vec![1, 2]);
        assert!(m.data("x", a(3).stamp()).is_some());
        assert!(m.data("x", a(4).stamp()).is_none());
        m.drop_path("x");
        assert!(m.data("x", a(3).stamp()).is_none());
    }

    #[test]
    fn data_has_a_maximum_age() {
        let m = Mirror::new(Duration::from_secs(1), Duration::from_millis(30), true);
        m.put_data("x", a(3).stamp(), vec![1, 2]);
        assert!(m.data("x", a(3).stamp()).is_some());
        std::thread::sleep(Duration::from_millis(60));
        assert!(m.data("x", a(3).stamp()).is_none(), "data older than the longest lifetime is asked for again");
    }

    #[test]
    fn an_answer_asked_before_a_drop_is_not_kept() {
        let m = Mirror::new(Duration::from_secs(5), Duration::from_secs(300), true);
        let since = m.epoch();
        // The engine's note for d/f arrives before the answer it asked for earlier.
        m.drop_path("d/f");
        assert!(!m.put_listing_since("d", vec![("f".into(), a(2))], since), "d's listing from before the note");
        assert!(m.listing("d").is_none());
        assert!(!m.put_attr_since("d/f", a(2), since));
        assert!(!m.put_data_since("d/f", a(2).stamp(), vec![1], since));
        assert!(m.data("d/f", a(2).stamp()).is_none());
        // Elsewhere, and anything asked after the note, is kept.
        assert!(m.put_attr_since("e/g", a(3), since));
        assert!(m.put_listing_since("d", vec![("f".into(), a(2))], m.epoch()));
        // A note for everything covers every path.
        let since = m.epoch();
        m.clear();
        assert!(!m.put_attr_since("x/y", a(4), since));
    }

    #[test]
    fn what_was_kept_unwatched_is_not_served_under_the_long_lifetime() {
        let m = Mirror::new(Duration::from_secs(5), Duration::from_secs(300), false);
        m.put_attr("d/f", a(2));
        m.put_listing("d", vec![("f".into(), a(2))]);
        m.put_data("d/f", a(2).stamp(), vec![1]);
        m.watching();
        assert!(m.attr("d/f").is_none(), "an attribute kept while unwatched, after mount.watching");
        assert!(m.listing("d").is_none());
        assert!(!m.known_missing("d", "g"), "no miss from a listing kept while unwatched");
        assert!(m.data("d/f", a(2).stamp()).is_none());
        m.put_attr("d/f", a(2));
        assert!(m.attr("d/f").is_some(), "kept again from now");
    }

    #[test]
    fn renames_move_the_subtree() {
        let n = Nodes::new();
        let d = n.remember("d");
        let f = n.remember("d/f");
        let other = n.remember("dx");
        n.renamed("d", "e");
        assert_eq!(n.path(d).as_deref(), Some("e"));
        assert_eq!(n.path(f).as_deref(), Some("e/f"));
        assert_eq!(n.path(other).as_deref(), Some("dx"));
    }
}
