//! What the kernel knows the mount's files by: a FUSE node id per path it has looked up, counted as the kernel counts
//! them (FORGET), and the helper's mirror of attributes and listings.
use std::collections::HashMap;
use std::sync::Mutex;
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
        self.detach(to);
        let mut g = self.inner.lock().unwrap();
        let prefix = format!("{from}/");
        let moved: Vec<(String, u64)> = g.by_path.iter().filter(|(p, _)| p.as_str() == from || p.starts_with(&prefix)).map(|(p, id)| (p.clone(), *id)).collect();
        for (old, id) in moved {
            let new = format!("{to}{}", &old[from.len()..]);
            g.by_path.remove(&old);
            g.by_path.insert(new.clone(), id);
            if let Some(n) = g.by_id.get_mut(&id) {
                n.path = Some(new);
            }
        }
    }

    /// Every live node with its path (for an invalidation of everything).
    pub fn all(&self) -> Vec<(u64, String)> {
        self.inner.lock().unwrap().by_path.iter().map(|(p, id)| (*id, p.clone())).collect()
    }
}

/// The helper's mirror of the engine's answers: attributes and whole listings, each valid for the TTL the hello gave
/// (and dropped at once by `mount.invalidate` or by this mount's own change). Only what was FOUND is kept: a name that
/// wasn't there is asked for again every time (the contract's `negativeTtlMs: 0`).
pub struct Mirror {
    attr_ttl: Duration,
    entry_ttl: Duration,
    attrs: Mutex<HashMap<String, (Attr, Instant)>>,
    dirs: Mutex<HashMap<String, (Vec<(String, Attr)>, Instant)>>,
}

impl Mirror {
    pub fn new(attr_ttl: Duration, entry_ttl: Duration) -> Mirror {
        Mirror { attr_ttl, entry_ttl, attrs: Mutex::new(HashMap::new()), dirs: Mutex::new(HashMap::new()) }
    }

    pub fn attr(&self, path: &str) -> Option<Attr> {
        let g = self.attrs.lock().unwrap();
        g.get(path).filter(|(_, at)| at.elapsed() < self.attr_ttl).map(|(a, _)| *a)
    }

    pub fn put_attr(&self, path: &str, a: Attr) {
        if self.attr_ttl.is_zero() {
            return;
        }
        self.attrs.lock().unwrap().insert(path.to_string(), (a, Instant::now()));
    }

    pub fn listing(&self, path: &str) -> Option<Vec<(String, Attr)>> {
        let g = self.dirs.lock().unwrap();
        g.get(path).filter(|(_, at)| at.elapsed() < self.entry_ttl).map(|(l, _)| l.clone())
    }

    pub fn put_listing(&self, path: &str, entries: &[(String, Attr)]) {
        if self.entry_ttl.is_zero() {
            return;
        }
        let now = Instant::now();
        if !self.attr_ttl.is_zero() {
            let mut a = self.attrs.lock().unwrap();
            for (name, attr) in entries {
                a.insert(join(path, name), (*attr, now));
            }
        }
        self.dirs.lock().unwrap().insert(path.to_string(), (entries.to_vec(), now));
    }

    /// A path changed: its own attributes, its listing if a folder, and its folder's listing go.
    pub fn drop_path(&self, path: &str) {
        self.attrs.lock().unwrap().remove(path);
        let mut d = self.dirs.lock().unwrap();
        d.remove(path);
        d.remove(split(path).0);
    }

    /// A folder changed in a way that may touch everything under it (a rename of the folder, a removal).
    pub fn drop_tree(&self, path: &str) {
        let prefix = format!("{path}/");
        self.attrs.lock().unwrap().retain(|p, _| p != path && !p.starts_with(&prefix));
        let mut d = self.dirs.lock().unwrap();
        d.retain(|p, _| p != path && !p.starts_with(&prefix));
        d.remove(split(path).0);
    }

    pub fn clear(&self) {
        self.attrs.lock().unwrap().clear();
        self.dirs.lock().unwrap().clear();
    }
}
