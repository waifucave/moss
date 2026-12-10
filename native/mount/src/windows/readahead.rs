//! The Windows helper's read-ahead: one small buffer per open file, the helper's own and short-lived.
//!
//! The helper opens every file with WinFsp's cache off, so Windows hands it each of the program's reads as it is (`cat`
//! asks for 128 KiB at a time, one after another) and each one is a `mount.read` round trip to the other computer, most
//! of whose time is per call, not per byte. When a file is read in order, this buffer asks the other computer for the
//! next bytes ahead of the program, in 1 MiB `mount.read` calls with up to four in flight, and the program's next reads
//! are answered from what has come.
//!
//! What it is and is not:
//!   * Per OPEN FILE (a handle), never shared across handles: the bytes were asked for as that handle's lease.
//!   * It starts on the SECOND read that begins where the last one ended, and never asks for bytes past the file's size
//!     as the last reply gave it, so a small file costs no extra call. The first read, and every read that does not
//!     begin where the last ended, is a direct `mount.read` as before (and drops the buffer).
//!   * At most `WINDOW` chunks (4 MiB) per file, and at most `BUDGET_MAX` across every open file: a chunk's bytes are
//!     reserved when its call is sent and held until the call has returned and the bytes have been used or dropped.
//!   * Dropped (and any answer still on its way thrown away on arrival, by a generation) on a write or size change to
//!     the file through this mount, on the helper's own invalidation of its path, on a non-sequential read, at close,
//!     and once a chunk is older than `max_age`.
//!   * It supplies BYTES only. The end of the file always comes from a direct read, never from a buffered answer.
//!   * A failed read-ahead call is no error by itself: the read that needs those bytes asks again directly, and only
//!     that direct call's failure reaches the program, as before. After one fails, the file reads on directly.
//!   * The lease is checked before every copy out of the buffer (`alive`), as before a direct read.
//!   * Writes are not touched here: the cache stays off.
use super::ffi::STATUS_ACCESS_DENIED;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub type Status = i32;

/// What one `mount.read` asks for (the contract's `MOUNT_IO_MAX`), and so one chunk's size.
pub const CHUNK: usize = 1 << 20;
/// Chunks per file at once (asked, in flight or arrived): 4 MiB, the contract's `MOUNT_READAHEAD`.
pub const WINDOW: usize = 4;
/// Bytes across every open file: 8 MiB. The link takes 32 requests at once with one kept for the helper's own answers,
/// and the other computer's engine runs 4 bulk calls at once per computer and queues the rest, so more than a couple of
/// files' windows only lengthens the queue a direct read, an open or a write waits in; and the helper's memory stays
/// small next to its job's cap. A file that finds the budget used reads on directly.
pub const BUDGET_MAX: usize = 8 << 20;
/// A chunk older than this is not served (the helper's own backstop is `watchedMaxMs`, 5 minutes, far longer than a
/// buffer should live).
pub const AGE_MAX_MS: u64 = 15_000;

/// One `mount.read` answer: the bytes, whether the engine said the file ended there, and the file's size as the
/// answer's attributes give it.
pub struct Fetched {
    pub data: Vec<u8>,
    pub eof: bool,
    pub size: Option<u64>,
}

/// Asks the other computer for `length` bytes at `offset`. The `Instant` is the kernel request's own budget (a direct
/// read), `None` for a read-ahead call, which has the link's deadline alone.
pub type Fetch = Arc<dyn Fn(u64, usize, Option<Instant>) -> Result<Fetched, Status> + Send + Sync>;

/// The bytes all buffers hold or have asked for, against a maximum.
pub struct Budget {
    held: AtomicUsize,
    max: usize,
    peak: AtomicUsize,
}

impl Budget {
    pub fn new(max: usize) -> Budget {
        Budget { held: AtomicUsize::new(0), max, peak: AtomicUsize::new(0) }
    }

    fn reserve(&self, n: usize) -> bool {
        let mut cur = self.held.load(Ordering::SeqCst);
        loop {
            if cur + n > self.max {
                return false;
            }
            match self.held.compare_exchange(cur, cur + n, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => {
                    self.peak.fetch_max(cur + n, Ordering::SeqCst);
                    return true;
                }
                Err(now) => cur = now,
            }
        }
    }

    fn release(&self, n: usize) {
        self.held.fetch_sub(n, Ordering::SeqCst);
    }

    #[cfg(test)]
    fn held(&self) -> usize {
        self.held.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    fn peak(&self) -> usize {
        self.peak.load(Ordering::SeqCst)
    }
}

/// The helper's one budget.
pub fn global_budget() -> Arc<Budget> {
    static B: OnceLock<Arc<Budget>> = OnceLock::new();
    B.get_or_init(|| Arc::new(Budget::new(BUDGET_MAX))).clone()
}

enum St {
    /// Asked for; the call is on its way (its bytes are reserved: `CHUNK`).
    Pending,
    /// Arrived (its bytes are held: `data.len()`).
    Ready { data: Vec<u8>, eof: bool, at: Instant },
    /// The call failed: the read that needs these bytes asks again directly.
    Failed,
}

/// Where a chunk ends: what arrived, else what was asked for.
fn end_of(start: u64, st: &St) -> u64 {
    match st {
        St::Ready { data, .. } => start + data.len() as u64,
        _ => start + CHUNK as u64,
    }
}

struct Inner {
    /// Bumped whenever the buffer is dropped: an answer asked for before is thrown away on arrival.
    gen: u64,
    closed: bool,
    /// Where the last read ended: the next read is in order when it begins here.
    expect: Option<u64>,
    /// The file's size as the last reply said.
    size: Option<u64>,
    /// A read-ahead call failed: no more are made until the buffer is dropped.
    stopped: bool,
    /// Read-ahead calls on their way now (also those of a dropped generation).
    running: usize,
    /// Chunks by the offset they start at.
    slots: BTreeMap<u64, St>,
}

pub struct ReadAhead {
    inner: Mutex<Inner>,
    cv: Condvar,
    budget: Arc<Budget>,
}

impl Drop for ReadAhead {
    fn drop(&mut self) {
        if let Ok(g) = self.inner.get_mut() {
            for st in g.slots.values() {
                if let St::Ready { data, .. } = st {
                    self.budget.release(data.len());
                }
            }
        }
    }
}

impl ReadAhead {
    pub fn new(budget: Arc<Budget>) -> Arc<ReadAhead> {
        Arc::new(ReadAhead {
            inner: Mutex::new(Inner { gen: 0, closed: false, expect: None, size: None, stopped: false, running: 0, slots: BTreeMap::new() }),
            cv: Condvar::new(),
            budget,
        })
    }

    /// Everything held dropped (a write, a size change, an invalidation of the file's path): what is on its way is
    /// thrown away when it arrives.
    pub fn drop_all(&self) {
        let mut g = self.inner.lock().unwrap();
        self.clear(&mut g);
    }

    /// The handle closed: nothing is kept, nothing more is asked.
    pub fn close(&self) {
        let mut g = self.inner.lock().unwrap();
        g.closed = true;
        self.clear(&mut g);
    }

    fn clear(&self, g: &mut Inner) {
        g.gen += 1;
        g.stopped = false;
        for (_, st) in std::mem::take(&mut g.slots) {
            if let St::Ready { data, .. } = st {
                self.budget.release(data.len());
            }
        }
        self.cv.notify_all();
    }

    /// The chunks wholly behind `upto` let go (their bytes are used).
    fn prune(&self, g: &mut Inner, upto: u64) {
        let dead: Vec<u64> = g.slots.iter().filter(|(s, st)| end_of(**s, st) <= upto).map(|(s, _)| *s).collect();
        for s in dead {
            if let Some(St::Ready { data, .. }) = g.slots.remove(&s) {
                self.budget.release(data.len());
            }
        }
    }

    /// More chunks asked for, up to the window, the file's size and the budget.
    fn refill(self: &Arc<Self>, g: &mut Inner, fetch: &Fetch, from: u64) {
        loop {
            if g.closed || g.stopped || g.slots.len() >= WINDOW || g.running >= WINDOW {
                return;
            }
            let next = match g.slots.iter().next_back() {
                Some((s, St::Ready { data, eof, .. })) => {
                    if *eof || data.is_empty() {
                        return;
                    }
                    *s + data.len() as u64
                }
                Some((s, St::Pending)) => *s + CHUNK as u64,
                Some((_, St::Failed)) => return,
                None => from,
            };
            if let Some(size) = g.size {
                if next >= size {
                    return;
                }
            }
            if !self.budget.reserve(CHUNK) {
                return;
            }
            let gen = g.gen;
            g.slots.insert(next, St::Pending);
            g.running += 1;
            let me = self.clone();
            let f = fetch.clone();
            if std::thread::Builder::new().name("mount-ahead".into()).spawn(move || me.arrived(next, gen, f)).is_err() {
                g.slots.remove(&next);
                g.running -= 1;
                g.stopped = true;
                self.budget.release(CHUNK);
                return;
            }
        }
    }

    /// A read-ahead call's end (on its own thread): its answer kept if the buffer is still the one that asked.
    fn arrived(&self, start: u64, gen: u64, fetch: Fetch) {
        let res = (*fetch)(start, CHUNK, None);
        let mut g = self.inner.lock().unwrap();
        g.running -= 1;
        let wanted = g.gen == gen && matches!(g.slots.get(&start), Some(St::Pending));
        match res {
            Ok(f) if wanted => {
                let mut data = f.data;
                data.truncate(CHUNK);
                // The reservation is now what arrived.
                self.budget.release(CHUNK - data.len());
                if let Some(sz) = f.size {
                    g.size = Some(sz);
                }
                let full = data.len() == CHUNK && !f.eof;
                g.slots.insert(start, St::Ready { data, eof: f.eof, at: Instant::now() });
                if !full {
                    // The chunks asked for after this one no longer start where this one ends.
                    let later = g.slots.split_off(&(start + 1));
                    for (_, st) in later {
                        if let St::Ready { data, .. } = st {
                            self.budget.release(data.len());
                        }
                    }
                }
            }
            Err(_) if wanted => {
                self.budget.release(CHUNK);
                g.slots.insert(start, St::Failed);
                g.stopped = true;
            }
            _ => self.budget.release(CHUNK),
        }
        drop(g);
        self.cv.notify_all();
    }

    /// One kernel read of `out.len()` bytes at `off`. Ok(n): n bytes, 0 for the end of the file (or nothing asked);
    /// Err: the direct read's own failure when no byte was had (the same answer a read without this buffer gives); a
    /// failure after some bytes ends the read there with those bytes. `fetch` is the other computer; `alive` says
    /// whether the handle's lease still stands; `until` is the kernel request's budget.
    pub fn read(self: &Arc<Self>, off: u64, out: &mut [u8], fetch: &Fetch, alive: &dyn Fn() -> bool, max_age: Duration, until: Instant) -> Result<usize, Status> {
        enum Look {
            Ready(u64),
            Pending,
            Failed(u64),
            Nothing,
        }
        let len = out.len();
        let mut g = self.inner.lock().unwrap();
        let sequential = !g.closed && g.expect == Some(off);
        if sequential {
            // Nothing is asked ahead for a handle whose lease is gone.
            if alive() {
                self.refill(&mut g, fetch, off);
            }
        } else {
            self.clear(&mut g);
        }
        let mut done = 0usize;
        while done < len {
            let pos = off + done as u64;
            let look = match g.slots.range(..=pos).next_back() {
                Some((s, St::Ready { data, .. })) if pos < *s + data.len() as u64 => Look::Ready(*s),
                Some((s, St::Pending)) if pos < *s + CHUNK as u64 => Look::Pending,
                Some((s, St::Failed)) if pos < *s + CHUNK as u64 => Look::Failed(*s),
                _ => Look::Nothing,
            };
            match look {
                Look::Ready(s) => {
                    if matches!(g.slots.get(&s), Some(St::Ready { at, .. }) if at.elapsed() > max_age) {
                        self.clear(&mut g);
                        continue;
                    }
                    // The lease first, from the buffer as before a direct read.
                    if !alive() {
                        return Err(STATUS_ACCESS_DENIED);
                    }
                    if let Some(St::Ready { data, .. }) = g.slots.get(&s) {
                        let from = (pos - s) as usize;
                        let n = (data.len() - from).min(len - done);
                        out[done..done + n].copy_from_slice(&data[from..from + n]);
                        done += n;
                    }
                    continue;
                }
                Look::Pending => {
                    let now = Instant::now();
                    if now < until {
                        let (ng, res) = self.cv.wait_timeout(g, until - now).unwrap();
                        g = ng;
                        if !res.timed_out() {
                            continue;
                        }
                    }
                    // Not in time: these bytes are asked for directly.
                }
                Look::Failed(s) => {
                    g.slots.remove(&s);
                }
                Look::Nothing => {}
            }
            drop(g);
            let want = (len - done).min(CHUNK);
            let r = (**fetch)(pos, want, Some(until));
            g = self.inner.lock().unwrap();
            match r {
                Ok(f) => {
                    if let Some(sz) = f.size {
                        g.size = Some(sz);
                    }
                    let n = f.data.len().min(want);
                    out[done..done + n].copy_from_slice(&f.data[..n]);
                    done += n;
                    if n == 0 || f.eof {
                        break;
                    }
                }
                Err(e) if done == 0 => return Err(e),
                Err(_) => break,
            }
        }
        let end = off + done as u64;
        g.expect = Some(end);
        self.prune(&mut g, end);
        if sequential && alive() {
            self.refill(&mut g, fetch, end);
        }
        Ok(done)
    }

    #[cfg(test)]
    fn ready_bytes(&self) -> usize {
        let g = self.inner.lock().unwrap();
        g.slots.values().map(|st| if let St::Ready { data, .. } = st { data.len() } else { 0 }).sum()
    }
}

// Run on the Windows runner by rows.ps1's `readahead.unit` section (`cargo test … readahead::`).
#[cfg(test)]
mod tests {
    use super::super::ffi::STATUS_IO_TIMEOUT;
    use super::*;
    use std::sync::atomic::AtomicBool;

    const MIB: usize = 1 << 20;
    const KIB: usize = 1 << 10;

    fn pattern(n: usize, salt: u8) -> Vec<u8> {
        (0..n).map(|i| ((i % 251) as u8) ^ ((i / 251) as u8) ^ salt).collect()
    }

    /// A stand-in for the other computer: a file, a log of the calls asked, and switches for the failures.
    struct Fake {
        data: Mutex<Vec<u8>>,
        /// (offset, length, direct) of every call, in the order they were made.
        calls: Mutex<Vec<(u64, usize, bool)>>,
        ahead_running: AtomicUsize,
        ahead_peak: AtomicUsize,
        fail_ahead: AtomicBool,
        fail_direct: AtomicBool,
        short_ahead: AtomicBool,
        gated: AtomicBool,
        gate: Mutex<bool>,
        open: Condvar,
    }

    impl Fake {
        fn new(data: Vec<u8>) -> Arc<Fake> {
            Arc::new(Fake {
                data: Mutex::new(data),
                calls: Mutex::new(Vec::new()),
                ahead_running: AtomicUsize::new(0),
                ahead_peak: AtomicUsize::new(0),
                fail_ahead: AtomicBool::new(false),
                fail_direct: AtomicBool::new(false),
                short_ahead: AtomicBool::new(false),
                gated: AtomicBool::new(false),
                gate: Mutex::new(false),
                open: Condvar::new(),
            })
        }

        fn get(&self, off: u64, want: usize, until: Option<Instant>) -> Result<Fetched, Status> {
            let direct = until.is_some();
            self.calls.lock().unwrap().push((off, want, direct));
            if !direct {
                let now = self.ahead_running.fetch_add(1, Ordering::SeqCst) + 1;
                self.ahead_peak.fetch_max(now, Ordering::SeqCst);
                if self.gated.load(Ordering::SeqCst) {
                    let mut open = self.gate.lock().unwrap();
                    while !*open {
                        open = self.open.wait(open).unwrap();
                    }
                }
            }
            let r = if (direct && self.fail_direct.load(Ordering::SeqCst)) || (!direct && self.fail_ahead.load(Ordering::SeqCst)) {
                Err(STATUS_IO_TIMEOUT)
            } else {
                let data = self.data.lock().unwrap();
                let start = (off as usize).min(data.len());
                let mut end = (start + want).min(data.len());
                if !direct && self.short_ahead.load(Ordering::SeqCst) {
                    end = start + (end - start) / 2;
                }
                Ok(Fetched { data: data[start..end].to_vec(), eof: end >= data.len(), size: Some(data.len() as u64) })
            };
            if !direct {
                self.ahead_running.fetch_sub(1, Ordering::SeqCst);
            }
            r
        }

        fn open_gate(&self) {
            *self.gate.lock().unwrap() = true;
            self.open.notify_all();
        }

        fn ahead_calls(&self) -> usize {
            self.calls.lock().unwrap().iter().filter(|c| !c.2).count()
        }

        fn direct_calls(&self) -> usize {
            self.calls.lock().unwrap().iter().filter(|c| c.2).count()
        }
    }

    fn fetcher(f: &Arc<Fake>) -> Fetch {
        let f = f.clone();
        Arc::new(move |off, want, until| f.get(off, want, until))
    }

    /// As the helper's own fetch: the lease is checked before every call.
    fn leased_fetcher(f: &Arc<Fake>, lease: &Arc<AtomicBool>) -> Fetch {
        let (f, lease) = (f.clone(), lease.clone());
        Arc::new(move |off, want, until| {
            if !lease.load(Ordering::SeqCst) {
                return Err(STATUS_ACCESS_DENIED);
            }
            f.get(off, want, until)
        })
    }

    fn read_with(ra: &Arc<ReadAhead>, fetch: &Fetch, off: u64, n: usize, alive: bool, wait: Duration) -> Result<Vec<u8>, Status> {
        let mut out = vec![0u8; n];
        let k = ra.read(off, &mut out, fetch, &move || alive, Duration::from_secs(60), Instant::now() + wait)?;
        out.truncate(k);
        Ok(out)
    }

    fn rd(ra: &Arc<ReadAhead>, fetch: &Fetch, off: u64, n: usize) -> Result<Vec<u8>, Status> {
        read_with(ra, fetch, off, n, true, Duration::from_secs(30))
    }

    /// Reads `total` bytes in order, `piece` at a time; each piece must be the file's.
    fn read_in_order(ra: &Arc<ReadAhead>, fetch: &Fetch, want: &[u8], piece: usize, total: usize) {
        let mut off = 0usize;
        while off < total {
            let n = piece.min(total - off);
            let got = rd(ra, fetch, off as u64, n).expect("a read in order");
            assert_eq!(got.len(), n, "the read at {off}");
            assert!(got == want[off..off + n], "the bytes at {off}");
            off += n;
        }
    }

    fn until(what: &str, f: impl Fn() -> bool) {
        let t = Instant::now();
        while !f() {
            assert!(t.elapsed() < Duration::from_secs(20), "timed out waiting for: {what}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    fn settled(b: &Budget) {
        until("the budget to be given back", || b.held() == 0);
    }

    #[test]
    fn serves_reads_in_order_from_the_buffer() {
        let data = pattern(6 * MIB, 0);
        let fake = Fake::new(data.clone());
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        read_in_order(&ra, &fetch, &data, 128 * KIB, 6 * MIB);
        // 48 reads of 128 KiB: the first is direct, the rest come from 1 MiB calls.
        assert_eq!(fake.direct_calls(), 1, "only the first read asks directly");
        assert!(fake.ahead_calls() >= 5 && fake.ahead_calls() <= 7, "{} read-ahead calls", fake.ahead_calls());
        assert!(fake.calls.lock().unwrap().iter().filter(|c| !c.2).all(|c| c.1 == CHUNK));
        ra.close();
        settled(&b);
    }

    #[test]
    fn pieces_that_straddle_chunks_are_the_files() {
        let data = pattern(7 * MIB + 12345, 0);
        let fake = Fake::new(data.clone());
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        read_in_order(&ra, &fetch, &data, 300_000, data.len());
        // A piece longer than a chunk.
        let ra2 = ReadAhead::new(b.clone());
        read_in_order(&ra2, &fetch, &data, MIB + 17, data.len());
        ra.close();
        ra2.close();
        settled(&b);
    }

    #[test]
    fn a_small_file_costs_no_extra_call() {
        let data = pattern(300 * KIB, 0);
        let fake = Fake::new(data.clone());
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        read_in_order(&ra, &fetch, &data, 128 * KIB, data.len());
        // The first read is direct; the second asks once for the rest (less than a chunk), the third is served from it:
        // never more calls than reading without the buffer.
        assert_eq!(fake.ahead_calls(), 1);
        assert_eq!(fake.direct_calls(), 1);
        // The end of the file comes from a direct read, and asks nothing ahead.
        assert_eq!(rd(&ra, &fetch, data.len() as u64, 4096).unwrap().len(), 0);
        assert_eq!(fake.ahead_calls(), 1);
        assert_eq!(fake.direct_calls(), 2);
        ra.close();
        assert_eq!(b.held(), 0);
    }

    #[test]
    fn a_read_out_of_order_goes_direct_and_drops_the_buffer() {
        let data = pattern(16 * MIB, 0);
        let fake = Fake::new(data.clone());
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        read_in_order(&ra, &fetch, &data, 128 * KIB, MIB);
        until("a chunk to arrive", || ra.ready_bytes() > 0);
        let before = fake.direct_calls();
        let at = 9 * MIB + 100;
        let got = rd(&ra, &fetch, at as u64, 5000).unwrap();
        assert!(got == data[at..at + 5000]);
        let calls = fake.calls.lock().unwrap().clone();
        assert_eq!(calls.iter().filter(|c| c.2).count(), before + 1);
        assert!(calls.iter().any(|c| *c == (at as u64, 5000, true)), "the read was asked as it was");
        // What was held is gone (what was on its way is thrown away on arrival).
        assert_eq!(ra.ready_bytes(), 0);
        settled(&b);
        ra.close();
    }

    #[test]
    fn a_write_an_invalidation_and_a_close_drop_it() {
        let data = pattern(8 * MIB, 0);
        let fake = Fake::new(data.clone());
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        // Two reads in order, then wait for the chunks.
        read_in_order(&ra, &fetch, &data, 128 * KIB, 256 * KIB);
        until("chunks to arrive", || ra.ready_bytes() >= WINDOW * CHUNK);
        // The file changes on the other computer: what the buffer holds is still the old bytes (it is used)...
        let newer = pattern(8 * MIB, 77);
        *fake.data.lock().unwrap() = newer.clone();
        let got = rd(&ra, &fetch, (256 * KIB) as u64, 128 * KIB).unwrap();
        assert!(got == data[256 * KIB..384 * KIB], "served from the buffer");
        // ...until it is dropped (a write or an invalidation of the file's path): the next read is the file's now.
        ra.drop_all();
        assert_eq!(ra.ready_bytes(), 0);
        let got = rd(&ra, &fetch, (384 * KIB) as u64, 128 * KIB).unwrap();
        assert!(got == newer[384 * KIB..512 * KIB], "not served from the dropped buffer");
        // A close drops what has come since and asks for nothing more.
        until("chunks to arrive again", || ra.ready_bytes() > 0);
        ra.close();
        assert_eq!(ra.ready_bytes(), 0);
        settled(&b);
        let asked = fake.ahead_calls();
        let got = rd(&ra, &fetch, (512 * KIB) as u64, 128 * KIB).unwrap();
        assert!(got == newer[512 * KIB..640 * KIB]);
        assert_eq!(fake.ahead_calls(), asked, "nothing is asked ahead after a close");
    }

    #[test]
    fn an_answer_for_a_dropped_buffer_is_thrown_away() {
        let data = pattern(8 * MIB, 0);
        let fake = Fake::new(data.clone());
        fake.gated.store(true, Ordering::SeqCst);
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        read_in_order(&ra, &fetch, &data, 128 * KIB, 128 * KIB);
        // The second read (in order) asks ahead; the answers are held back, so it goes direct after its wait.
        let got = read_with(&ra, &fetch, (128 * KIB) as u64, 128 * KIB, true, Duration::from_millis(300)).unwrap();
        assert!(got == data[128 * KIB..256 * KIB]);
        until("the calls to be on their way", || fake.ahead_running.load(Ordering::SeqCst) == WINDOW);
        ra.drop_all();
        fake.open_gate();
        settled(&b);
        assert_eq!(ra.ready_bytes(), 0, "the answers of a dropped buffer are not kept");
        ra.close();
    }

    #[test]
    fn a_failed_call_ahead_is_no_error_by_itself() {
        let data = pattern(8 * MIB, 0);
        let fake = Fake::new(data.clone());
        fake.fail_ahead.store(true, Ordering::SeqCst);
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        // Every read-ahead call fails; every direct one works: the program gets the file, exactly.
        read_in_order(&ra, &fetch, &data, 128 * KIB, 2 * MIB);
        // And after one failed, none is asked again until the buffer is dropped.
        assert!(fake.ahead_calls() <= WINDOW, "{} read-ahead calls", fake.ahead_calls());
        ra.close();
        settled(&b);
    }

    #[test]
    fn the_direct_read_after_a_failed_call_answers_as_it_did_before() {
        let data = pattern(8 * MIB, 0);
        let fake = Fake::new(data.clone());
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        read_in_order(&ra, &fetch, &data, 128 * KIB, 128 * KIB);
        // Both fail: the second read gets the direct read's failure, as a read without the buffer does.
        fake.fail_ahead.store(true, Ordering::SeqCst);
        fake.fail_direct.store(true, Ordering::SeqCst);
        assert_eq!(rd(&ra, &fetch, (128 * KIB) as u64, 128 * KIB).err(), Some(STATUS_IO_TIMEOUT));
        // Direct works again: the same read answers.
        fake.fail_ahead.store(false, Ordering::SeqCst);
        fake.fail_direct.store(false, Ordering::SeqCst);
        let got = rd(&ra, &fetch, (128 * KIB) as u64, 128 * KIB).unwrap();
        assert!(got == data[128 * KIB..256 * KIB]);
        // A first read that fails fails the same way.
        let ra2 = ReadAhead::new(b.clone());
        fake.fail_direct.store(true, Ordering::SeqCst);
        assert_eq!(rd(&ra2, &fetch, 0, 4096).err(), Some(STATUS_IO_TIMEOUT));
        ra.close();
        ra2.close();
        settled(&b);
    }

    #[test]
    fn a_short_answer_ends_the_window_there() {
        let data = pattern(6 * MIB, 0);
        let fake = Fake::new(data.clone());
        fake.short_ahead.store(true, Ordering::SeqCst);
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        read_in_order(&ra, &fetch, &data, 100_000, data.len());
        ra.close();
        settled(&b);
    }

    #[test]
    fn a_dropped_lease_serves_nothing_from_the_buffer() {
        let data = pattern(4 * MIB, 0);
        let fake = Fake::new(data.clone());
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        read_in_order(&ra, &fetch, &data, 128 * KIB, 256 * KIB);
        until("a chunk to arrive", || ra.ready_bytes() > 0);
        let mut out = vec![0u8; 128 * KIB];
        let r = ra.read((256 * KIB) as u64, &mut out, &fetch, &|| false, Duration::from_secs(60), Instant::now() + Duration::from_secs(30));
        assert_eq!(r.err(), Some(STATUS_ACCESS_DENIED));
        assert!(out.iter().all(|b| *b == 0), "nothing was copied out");
        ra.close();
        settled(&b);
    }

    #[test]
    fn a_file_has_four_mib_ahead_at_most() {
        let data = pattern(32 * MIB, 0);
        let fake = Fake::new(data.clone());
        fake.gated.store(true, Ordering::SeqCst);
        let b = Arc::new(Budget::new(64 * MIB));
        let ra = ReadAhead::new(b.clone());
        let fetch = fetcher(&fake);
        read_in_order(&ra, &fetch, &data, 128 * KIB, 128 * KIB);
        read_with(&ra, &fetch, (128 * KIB) as u64, 128 * KIB, true, Duration::from_millis(200)).unwrap();
        until("the window to be on its way", || fake.ahead_running.load(Ordering::SeqCst) == WINDOW);
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(fake.ahead_peak.load(Ordering::SeqCst), WINDOW, "up to four in flight, never more");
        assert_eq!(b.held(), WINDOW * CHUNK, "4 MiB reserved");
        fake.open_gate();
        until("all arrived", || ra.ready_bytes() == WINDOW * CHUNK);
        assert_eq!(b.peak(), WINDOW * CHUNK);
        ra.close();
        settled(&b);
    }

    #[test]
    fn the_budget_is_never_exceeded() {
        let data = pattern(32 * MIB, 0);
        let fake = Fake::new(data.clone());
        fake.gated.store(true, Ordering::SeqCst);
        let max = 3 * MIB;
        let b = Arc::new(Budget::new(max));
        let fetch = fetcher(&fake);
        let one = ReadAhead::new(b.clone());
        let two = ReadAhead::new(b.clone());
        for ra in [&one, &two] {
            read_in_order(ra, &fetch, &data, 128 * KIB, 128 * KIB);
            read_with(ra, &fetch, (128 * KIB) as u64, 128 * KIB, true, Duration::from_millis(200)).unwrap();
        }
        until("the budget to be used", || b.held() == max);
        std::thread::sleep(Duration::from_millis(100));
        assert!(b.peak() <= max, "peak {} over {}", b.peak(), max);
        assert!(fake.ahead_peak.load(Ordering::SeqCst) <= 3, "{} in flight", fake.ahead_peak.load(Ordering::SeqCst));
        fake.open_gate();
        until("all arrived", || one.ready_bytes() + two.ready_bytes() == max);
        // Reading on, in order, through both: still never over.
        for ra in [&one, &two] {
            let mut off = 256 * KIB;
            while off < 6 * MIB {
                let got = rd(ra, &fetch, off as u64, 128 * KIB).unwrap();
                assert!(got == data[off..off + 128 * KIB]);
                off += 128 * KIB;
            }
        }
        assert!(b.peak() <= max, "peak {} over {}", b.peak(), max);
        one.close();
        two.close();
        settled(&b);
    }

    #[test]
    fn a_lease_change_during_calls_ahead_is_applied_without_waiting_for_them() {
        let data = pattern(8 * MIB, 0);
        let fake = Fake::new(data.clone());
        fake.gated.store(true, Ordering::SeqCst);
        let lease = Arc::new(AtomicBool::new(true));
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = leased_fetcher(&fake, &lease);
        read_in_order(&ra, &fetch, &data, 128 * KIB, 128 * KIB);
        // The second read asks ahead (the calls are held back at the other computer) and waits for them, on a thread of
        // its own.
        let reader = {
            let (ra, fetch, lease) = (ra.clone(), fetch.clone(), lease.clone());
            std::thread::spawn(move || {
                let mut out = vec![0u8; 128 * KIB];
                ra.read((128 * KIB) as u64, &mut out, &fetch, &move || lease.load(Ordering::SeqCst), Duration::from_secs(60), Instant::now() + Duration::from_secs(30))
            })
        };
        until("the calls to be on their way", || fake.ahead_running.load(Ordering::SeqCst) == WINDOW);
        std::thread::sleep(Duration::from_millis(100));
        // The lease is dropped and the buffer let go: at once, with every call still on its way.
        lease.store(false, Ordering::SeqCst);
        let t = Instant::now();
        ra.drop_all();
        assert!(t.elapsed() < Duration::from_secs(2), "letting go took {:?}", t.elapsed());
        assert_eq!(fake.ahead_running.load(Ordering::SeqCst), WINDOW, "the calls were not waited for");
        // The read that waited for them is refused, not served and not left waiting.
        assert_eq!(reader.join().unwrap().err(), Some(STATUS_ACCESS_DENIED));
        assert_eq!(read_with(&ra, &fetch, (256 * KIB) as u64, 128 * KIB, false, Duration::from_secs(30)).err(), Some(STATUS_ACCESS_DENIED));
        // What comes when the calls end is thrown away, and the budget is given back.
        fake.open_gate();
        settled(&b);
        assert_eq!(ra.ready_bytes(), 0);
        ra.close();
    }

    #[test]
    fn after_a_lease_change_the_buffer_serves_nothing() {
        let data = pattern(8 * MIB, 0);
        let fake = Fake::new(data.clone());
        let lease = Arc::new(AtomicBool::new(true));
        let b = Arc::new(Budget::new(BUDGET_MAX));
        let ra = ReadAhead::new(b.clone());
        let fetch = leased_fetcher(&fake, &lease);
        read_in_order(&ra, &fetch, &data, 128 * KIB, 256 * KIB);
        until("the chunks to arrive", || ra.ready_bytes() >= WINDOW * CHUNK);
        lease.store(false, Ordering::SeqCst);
        // Before the buffer is let go: its bytes are not served to a handle whose lease is gone.
        let mut out = vec![0u8; 128 * KIB];
        let alive = || lease.load(Ordering::SeqCst);
        let r = ra.read((256 * KIB) as u64, &mut out, &fetch, &alive, Duration::from_secs(60), Instant::now() + Duration::from_secs(30));
        assert_eq!(r.err(), Some(STATUS_ACCESS_DENIED));
        assert!(out.iter().all(|x| *x == 0));
        // After: nothing held, nothing served, nothing asked ahead.
        ra.drop_all();
        assert_eq!(ra.ready_bytes(), 0);
        assert_eq!(b.held(), 0);
        let asked = fake.ahead_calls();
        let r = ra.read((256 * KIB) as u64, &mut out, &fetch, &alive, Duration::from_secs(60), Instant::now() + Duration::from_secs(30));
        assert_eq!(r.err(), Some(STATUS_ACCESS_DENIED));
        assert_eq!(fake.ahead_calls(), asked);
        ra.close();
    }
}
