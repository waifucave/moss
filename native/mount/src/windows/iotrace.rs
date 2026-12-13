//! Where a kernel read's or write's time goes (the speed question for the live folder): counts, sizes and milliseconds
//! only, never a path, a name or a byte of a file.
//!
//! Always counted (a few additions under one short lock per request), and said once as the mount ends: one
//! `moss-mount: served:` line on stderr in the macOS helper's form (`<kind> <count> x <mean> ms`). With `--trace` (the
//! acceptance's measurement, as the Linux helper takes it) also that line at most every 30 s while the counts change
//! (checked as a file closes), a line for each of a file handle's first `DETAIL_MAX` kernel writes and reads, and one for
//! each file handle as it closes.
//!
//! The kinds: `write` / `read`, a kernel request whole (its bytes as the kernel asked); `writePiece`, one `mount.write`
//! it became; `getattrFirst`, the size asked before a write to the end or a constrained one; `readCall`, one `mount.read`
//! the read-ahead or a direct read sent; `getattr`, any `mount.getattr` round trip (kept answers aren't counted);
//! `flush`, `fileInfo`, `setSize`, `setAlloc`, `setBasic`, `overwrite`, the kernel's other requests on an open file.
//! For the mount: `secByName` (an open's security lookup), `open`, `create`, `cleanup`, `close`; `readDirFetch`, a
//! listing's page answered later from a thread of its own (a new enumeration, which asks the other computer), and
//! `readDirHeld`, one answered at once from what the handle already read; `readKept`, a read the open's first bytes
//! answered (kept.rs); `openKept`, an open given a kept small file's bytes with no call; `inline`, a listing entry
//! that came with its data.
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// `--trace`: the per-request and per-handle lines.
pub static TRACE: AtomicBool = AtomicBool::new(false);

/// When the helper's trace began (the first `stage`), and how many request lines `--trace` has said: the first
/// `MARK_MAX` requests of the mount are each told with the time they ended since then (a measurement of where a first
/// listing's time goes; sizes, kinds and times only).
static BEGAN: OnceLock<Instant> = OnceLock::new();
static MARKS: AtomicU64 = AtomicU64::new(0);
const MARK_MAX: u64 = 400;

/// The kernel requests of one handle told one by one under `--trace` (writes and reads each).
const DETAIL_MAX: u64 = 8;

/// How often the `served:` line may be said while the counts change.
const SAY_EVERY: Duration = Duration::from_secs(30);

#[derive(Default, Clone, Copy)]
struct Stat {
    n: u64,
    us: u64,
    max_us: u64,
    bytes: u64,
}

impl Stat {
    fn add(&mut self, d: Duration, bytes: u64) {
        let us = d.as_micros().min(u64::MAX as u128) as u64;
        self.n += 1;
        self.us = self.us.saturating_add(us);
        self.max_us = self.max_us.max(us);
        self.bytes = self.bytes.saturating_add(bytes);
    }
}

#[derive(Default)]
struct Tally {
    stats: BTreeMap<&'static str, Stat>,
    /// The kernel's request sizes: bytes asked → how many.
    write_sizes: BTreeMap<u32, u64>,
    read_sizes: BTreeMap<u32, u64>,
}

impl Tally {
    fn add(&mut self, kind: &'static str, d: Duration, bytes: u64) {
        self.stats.entry(kind).or_default().add(d, bytes);
    }
    fn count(&self, kind: &str) -> u64 {
        self.stats.get(kind).map(|s| s.n).unwrap_or(0)
    }
    fn is_empty(&self) -> bool {
        self.stats.is_empty()
    }
}

/// One file handle's own counts (kept only under `--trace`).
pub struct Io(Mutex<Tally>);

impl Io {
    pub fn new() -> Io {
        Io(Mutex::new(Tally::default()))
    }
}

/// The whole mount's counts.
static ALL: Mutex<Option<Tally>> = Mutex::new(None);
/// When the `served:` line was last said, and what it said.
static SAID: Mutex<Option<(Instant, String)>> = Mutex::new(None);

fn trace() -> bool {
    TRACE.load(Ordering::Relaxed)
}

fn all(f: impl FnOnce(&mut Tally)) {
    let mut g = ALL.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(Tally::default));
}

fn mine(io: &Io, f: impl FnOnce(&mut Tally)) {
    if trace() {
        f(&mut io.0.lock().unwrap_or_else(|e| e.into_inner()));
    }
}

fn ms(d: Duration) -> String {
    format!("{:.1}", d.as_secs_f64() * 1000.0)
}

/// `--trace`: a mount step told with the milliseconds since the helper's trace began (the gap between the volume starting
/// and the first kernel request is the difference between the last stage and the first request line).
pub fn stage(what: &str) {
    if !trace() {
        return;
    }
    let began = *BEGAN.get_or_init(Instant::now);
    eprintln!("moss-mount trace: stage {what} at +{} ms", ms(began.elapsed()));
}

/// `--trace`: one request of the mount's first `MARK_MAX`, said as it ends: its kind, when it ended and how long it took.
fn mark(kind: &'static str, d: Duration) {
    if !trace() {
        return;
    }
    let n = MARKS.fetch_add(1, Ordering::Relaxed);
    if n >= MARK_MAX {
        return;
    }
    let began = *BEGAN.get_or_init(Instant::now);
    eprintln!("moss-mount trace: request #{n} {kind} ended at +{} ms, {} ms in it", ms(began.elapsed()), ms(d));
}

/// A request of a kind on a handle, its time and its bytes.
pub fn add(io: &Io, kind: &'static str, d: Duration, bytes: u64) {
    mark(kind, d);
    all(|t| t.add(kind, d, bytes));
    mine(io, |t| t.add(kind, d, bytes));
}

/// `--trace`: a part of a handle's request (iotrace's `split`), on the handle's own counts only: never in the mount's
/// `served:` line nor a request line.
pub fn add_handle(io: &Io, kind: &'static str, d: Duration) {
    mine(io, |t| t.add(kind, d, 0));
}

/// A request no handle names (a `mount.getattr` round trip).
pub fn add_mount(kind: &'static str, d: Duration) {
    mark(kind, d);
    all(|t| t.add(kind, d, 0));
}

/// As `add_mount`, with a count of bytes (a listing entry's inline data).
pub fn add_count(kind: &'static str, d: Duration, bytes: u64) {
    all(|t| t.add(kind, d, bytes));
}

/// One kernel write done: the bytes it asked, the `mount.write` calls it became (each counted as `writePiece` where it
/// was sent), the size asked first (to the end or constrained) when one was, its whole time and its status.
pub fn write_done(io: &Io, len: u32, pieces: u32, getattr: Option<Duration>, total: Duration, status: i32) {
    all(|t| {
        t.add("write", total, len as u64);
        *t.write_sizes.entry(len).or_insert(0) += 1;
        if let Some(g) = getattr {
            t.add("getattrFirst", g, 0);
        }
    });
    let mut nth = 0;
    mine(io, |t| {
        t.add("write", total, len as u64);
        *t.write_sizes.entry(len).or_insert(0) += 1;
        if let Some(g) = getattr {
            t.add("getattrFirst", g, 0);
        }
        nth = t.count("write");
    });
    if trace() && nth >= 1 && nth <= DETAIL_MAX {
        let first = getattr.map(|g| format!("a getattr first in {} ms", ms(g))).unwrap_or_else(|| "no getattr first".into());
        eprintln!("moss-mount trace: write #{nth} of a handle: {len} bytes, {pieces} mount.write call(s), {first}, {} ms in all, status 0x{:08x}", ms(total), status as u32);
    }
}

/// One kernel read done: the bytes it asked, the bytes it got, its whole time.
pub fn read_done(io: &Io, len: u32, got: u32, total: Duration) {
    all(|t| {
        t.add("read", total, got as u64);
        *t.read_sizes.entry(len).or_insert(0) += 1;
    });
    let mut nth = 0;
    mine(io, |t| {
        t.add("read", total, got as u64);
        *t.read_sizes.entry(len).or_insert(0) += 1;
        nth = t.count("read");
    });
    if trace() && nth >= 1 && nth <= DETAIL_MAX {
        eprintln!("moss-mount trace: read #{nth} of a handle: {len} bytes asked, {got} given, {} ms in all", ms(total));
    }
}

fn line(t: &Tally) -> String {
    let mut parts: Vec<String> = Vec::new();
    for (k, s) in &t.stats {
        let mean = if s.n == 0 { 0 } else { (s.us / s.n + 500) / 1000 };
        let mut p = format!("{k} {} x {mean} ms (max {} ms", s.n, (s.max_us + 500) / 1000);
        if s.bytes > 0 {
            p.push_str(&format!(", {} bytes", s.bytes));
        }
        p.push(')');
        parts.push(p);
    }
    for (name, sizes) in [("writeSizes", &t.write_sizes), ("readSizes", &t.read_sizes)] {
        if sizes.is_empty() {
            continue;
        }
        let mut v: Vec<(u32, u64)> = sizes.iter().map(|(a, b)| (*a, *b)).collect();
        v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        let shown: Vec<String> = v.iter().take(6).map(|(sz, n)| format!("{sz}:{n}")).collect();
        let more = if v.len() > 6 { format!(" and {} more size(s)", v.len() - 6) } else { String::new() };
        parts.push(format!("{name} {}{more}", shown.join(" ")));
    }
    parts.join(", ")
}

/// A file handle closed: under `--trace`, its own line, and the mount's `served:` line when it is due and has changed.
pub fn closed(io: &Io) {
    if !trace() {
        return;
    }
    {
        let t = io.0.lock().unwrap_or_else(|e| e.into_inner());
        if !t.is_empty() {
            eprintln!("moss-mount trace: a file handle closed: {}", line(&t));
        }
        if t.count("writePiece") > 0 {
            eprintln!("moss-mount trace: split helperWrite: {}", split(&t));
        }
    }
    say(false);
}

/// `--trace`: the link writer's time on the pipe for each line it wrote (`write_all` and `flush`), summed since the last
/// `split helperWrite` line (microseconds, lines).
static PIPE_US: AtomicU64 = AtomicU64::new(0);
static PIPE_N: AtomicU64 = AtomicU64::new(0);

/// `--trace`: one line written to the engine, and the time it took on the pipe.
pub fn pipe(d: Duration) {
    if !trace() {
        return;
    }
    PIPE_US.fetch_add(d.as_micros().min(u64::MAX as u128) as u64, Ordering::Relaxed);
    PIPE_N.fetch_add(1, Ordering::Relaxed);
}

/// One handle's writes split end to end (the means, ms): `spawn`, the kernel's callback to the thread that serves it;
/// `forget`, what was kept dropped before and after each `mount.write`; `encode`, the piece's base64 and its params;
/// `line`, the JSON line made of them; `wait`, the line handed to the writer until its answer came; `piece`, one
/// `mount.write` whole; `respond`, the answer given to the kernel; `write`, a kernel write whole; `pipe` and `pipeLines`,
/// the writer's time on the pipe per line since the last such line (every line, writes and others).
fn split(t: &Tally) -> String {
    let mean = |k: &str| t.stats.get(k).filter(|s| s.n > 0).map(|s| format!("{:.3}", s.us as f64 / s.n as f64 / 1000.0)).unwrap_or_else(|| "0".into());
    let (us, n) = (PIPE_US.swap(0, Ordering::Relaxed), PIPE_N.swap(0, Ordering::Relaxed));
    let pipe = if n == 0 { 0.0 } else { us as f64 / n as f64 / 1000.0 };
    format!(
        "spawn {}, forget {}, encode {}, line {}, wait {}, piece {}, respond {}, write {}, pipe {:.3}, pipeLines {}",
        mean("wSpawn"), mean("wForget"), mean("wEncode"), mean("wLine"), mean("wWait"), mean("writePiece"), mean("wRespond"), mean("write"), pipe, n
    )
}

/// The mount's `served:` line: when `now`, at once if anything was counted; otherwise at most every 30 s, and only
/// when it changed.
pub fn say(now: bool) {
    let text = {
        let g = ALL.lock().unwrap_or_else(|e| e.into_inner());
        match g.as_ref() {
            Some(t) if !t.is_empty() => line(t),
            _ => return,
        }
    };
    let mut said = SAID.lock().unwrap_or_else(|e| e.into_inner());
    let due = match said.as_ref() {
        None => true,
        Some((at, last)) => *last != text && (now || at.elapsed() >= SAY_EVERY),
    };
    if due {
        eprintln!("moss-mount: served: {text}");
        *said = Some((Instant::now(), text));
    }
}

/// A request on a handle counted when it ends, however it ends (`let _t = timed(..)` first thing).
pub struct Timed<'a>(&'a Io, &'static str, Instant);

impl Drop for Timed<'_> {
    fn drop(&mut self) {
        add(self.0, self.1, self.2.elapsed(), 0);
    }
}

pub fn timed<'a>(io: &'a Io, kind: &'static str) -> Timed<'a> {
    Timed(io, kind, Instant::now())
}

/// A kernel request no handle's counts take (an open's security lookup, an open, a close, a listing's page), counted
/// for the mount when it ends, however it ends (`let _t = timed_mount(..)` first thing).
pub struct TimedMount(&'static str, Instant);

impl Drop for TimedMount {
    fn drop(&mut self) {
        mark(self.0, self.1.elapsed());
        all(|t| t.add(self.0, self.1.elapsed(), 0));
    }
}

pub fn timed_mount(kind: &'static str) -> TimedMount {
    TimedMount(kind, Instant::now())
}
