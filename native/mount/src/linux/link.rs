//! The mount link to the engine: NDJSON JSON-RPC 2.0 over the mount's Unix socket (packages/protocol/src/mount.ts).
//! One connection; requests go out from any FUSE thread at once (never one at a time), and a reader thread hands each
//! answer to the thread waiting for it. Every call is bounded: an answer that doesn't come within the helper's
//! deadline is EIO, as the contract says.
use crate::json::{n, obj, s, Get, J};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// A line the engine may send at most (a 1 MiB read is about 1.4 MB of base64).
const LINE_MAX: usize = 8 * 1024 * 1024;

/// The engine's notifications. They are applied on the reader thread, in the order they came, before any answer read
/// after them is handed out: a `mount.unwatched` drops what was kept BEFORE anything else is answered (the contract).
pub enum Note {
    Invalidate { paths: Vec<String>, all: bool },
    Unwatched(String),
    Watching,
    Writable(bool),
    End(String),
}

type Answer = Result<J, i32>;
type Handler = Box<dyn Fn(Note) + Send + Sync>;

pub struct Link {
    /// Where notes go; until it is set they wait in `early`.
    handler: Mutex<Option<Handler>>,
    early: Mutex<Vec<Note>>,
    w: Mutex<UnixStream>,
    pending: Mutex<HashMap<u64, mpsc::Sender<Answer>>>,
    next: AtomicU64,
    closed: AtomicBool,
    /// Set when a call went unanswered for the whole deadline; while set, calls fail at once, but one call per second
    /// still goes out to find out whether the engine answers again. Any answer clears it.
    stuck: AtomicBool,
    last_try_ms: AtomicU64,
    started: Instant,
    pub deadline: Duration,
    /// Requests in flight, at most `inflight_max` (the hello's `inflight`, MOUNT_INFLIGHT).
    inflight: Mutex<usize>,
    inflight_free: Condvar,
    inflight_max: usize,
    /// `--trace` (the acceptance's measurement): one line per request on stderr, its times and its outcome; never a path
    /// or a payload.
    pub trace: AtomicBool,
}

/// Milliseconds since the epoch, for trace lines set beside the engines' own.
pub fn epoch_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn errno_of(name: &str) -> i32 {
    match name {
        "ENOENT" => libc::ENOENT,
        "EEXIST" => libc::EEXIST,
        "EACCES" => libc::EACCES,
        "EPERM" => libc::EPERM,
        "EROFS" => libc::EROFS,
        "ENOTDIR" => libc::ENOTDIR,
        "EISDIR" => libc::EISDIR,
        "ENOTEMPTY" => libc::ENOTEMPTY,
        "EINVAL" => libc::EINVAL,
        "EFBIG" => libc::EFBIG,
        "EXDEV" => libc::EXDEV,
        "ENOSPC" => libc::ENOSPC,
        "ETIMEDOUT" => libc::ETIMEDOUT,
        "ENOTSUP" => libc::EOPNOTSUPP,
        "ESTALE" => libc::ESTALE,
        "ENAMETOOLONG" => libc::ENAMETOOLONG,
        "ELOOP" => libc::ELOOP,
        _ => libc::EIO,
    }
}

fn line_of(id: u64, method: &str, params: J) -> String {
    let mut out = serde_json::to_string(&obj(vec![("jsonrpc", s("2.0")), ("id", n(id as f64)), ("method", s(method)), ("params", params)])).unwrap_or_default();
    out.push('\n');
    out
}

fn answer_of(msg: &J) -> Answer {
    if let Some(r) = msg.get("result") {
        return Ok(r.clone());
    }
    let errno = msg.get("error").and_then(|e| e.get("data")).and_then(|d| d.get("errno")).and_then(|e| e.str()).map(errno_of);
    Err(errno.unwrap_or(libc::EIO))
}

fn read_line(r: &mut impl BufRead, buf: &mut Vec<u8>) -> std::io::Result<usize> {
    buf.clear();
    let n = r.take(LINE_MAX as u64 + 1).read_until(b'\n', buf)?;
    if n > LINE_MAX {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "a line past the limit"));
    }
    Ok(n)
}

/// The hello, before any thread exists (the launcher must still be single-threaded to make its user namespace): one
/// request written, one answer read, both bounded by `deadline`.
pub fn hello(stream: &mut UnixStream, token: &str, deadline: Duration) -> Result<J, String> {
    let params = obj(vec![
        ("protocol", obj(vec![("major", n(1.0)), ("minor", n(3.0))])),
        ("token", s(token)),
        ("os", s("linux")),
        ("mechanism", s("fuse")),
    ]);
    stream.set_write_timeout(Some(deadline)).map_err(|e| e.to_string())?;
    stream.set_read_timeout(Some(deadline)).map_err(|e| e.to_string())?;
    stream.write_all(line_of(0, "mount.hello", params).as_bytes()).map_err(|e| format!("the hello: {e}"))?;
    let mut r = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
    let mut buf = Vec::new();
    let n = read_line(&mut r, &mut buf).map_err(|e| format!("the hello's answer: {e}"))?;
    if n == 0 {
        return Err("the engine closed the link at the hello".into());
    }
    let msg: J = serde_json::from_slice(&buf).map_err(|e| format!("the hello's answer: {e}"))?;
    stream.set_read_timeout(None).map_err(|e| e.to_string())?;
    match answer_of(&msg) {
        Ok(r) => Ok(r),
        Err(e) => Err(format!("the engine refused the hello (errno {e})")),
    }
}

impl Link {
    /// Starts the reader thread. Notes wait until `on_note` names where they go.
    pub fn start(stream: UnixStream, deadline: Duration, inflight_max: usize) -> Arc<Link> {
        let reader = stream.try_clone().expect("the mount link's socket");
        let link = Arc::new(Link {
            handler: Mutex::new(None),
            early: Mutex::new(Vec::new()),
            w: Mutex::new(stream),
            pending: Mutex::new(HashMap::new()),
            next: AtomicU64::new(1),
            closed: AtomicBool::new(false),
            stuck: AtomicBool::new(false),
            last_try_ms: AtomicU64::new(0),
            started: Instant::now(),
            deadline,
            inflight: Mutex::new(0),
            inflight_free: Condvar::new(),
            inflight_max: inflight_max.clamp(1, 256),
            trace: AtomicBool::new(false),
        });
        let l = link.clone();
        std::thread::Builder::new()
            .name("mount-link".into())
            .spawn(move || l.read_loop(reader))
            .expect("the mount link's reader");
        link
    }

    /// Where the engine's notes go from now on (the ones that came before go there first).
    pub fn on_note(&self, h: impl Fn(Note) + Send + Sync + 'static) {
        let mut g = self.handler.lock().unwrap();
        for note in self.early.lock().unwrap().drain(..) {
            h(note);
        }
        *g = Some(Box::new(h));
    }

    fn note(&self, n: Note) {
        let g = self.handler.lock().unwrap();
        match g.as_ref() {
            Some(h) => h(n),
            None => self.early.lock().unwrap().push(n),
        }
    }

    fn read_loop(&self, stream: UnixStream) {
        let mut r = BufReader::with_capacity(1 << 20, stream);
        let mut buf = Vec::new();
        let why = loop {
            match read_line(&mut r, &mut buf) {
                Ok(0) => break "the engine closed the mount link".to_string(),
                Ok(_) => {}
                Err(e) => break format!("the mount link failed: {e}"),
            }
            let Ok(msg) = serde_json::from_slice::<J>(&buf) else { continue };
            if self.stuck.swap(false, Ordering::SeqCst) {
                eprintln!("moss-mount: the engine answers again");
            }
            if let Some(id) = msg.get("id").and_then(|v| v.num()) {
                if let Some(tx) = self.pending.lock().unwrap().remove(&(id as u64)) {
                    let _ = tx.send(answer_of(&msg));
                }
                continue;
            }
            let params = msg.get("params");
            let path_of = |p: Option<&J>| p.and_then(|p| p.get("path")).and_then(|v| v.str()).map(String::from);
            match msg.get("method").and_then(|m| m.str()) {
                Some("mount.invalidate") => {
                    let paths = params.and_then(|p| p.get("paths")).and_then(|a| a.arr()).unwrap_or(&[]).iter().filter_map(|p| p.str().map(String::from)).collect();
                    let all = params.and_then(|p| p.get("all")).and_then(|a| a.boolean()).unwrap_or(false);
                    self.note(Note::Invalidate { paths, all });
                }
                // A note the helper can't read is treated as the safest thing it could have said.
                Some("mount.unwatched") => self.note(Note::Unwatched(path_of(params).unwrap_or_default())),
                Some("mount.watching") => self.note(Note::Watching),
                Some("mount.writable") => self.note(Note::Writable(params.and_then(|p| p.get("writable")).and_then(|w| w.boolean()).unwrap_or(false))),
                Some("mount.end") => {
                    let reason = params.and_then(|p| p.get("reason")).and_then(|r| r.str()).unwrap_or("the engine ended the mount").to_string();
                    self.note(Note::End(reason));
                }
                _ => {}
            }
        };
        self.closed.store(true, Ordering::SeqCst);
        // Every waiting call fails now (its sender dropped), and so does every later one.
        self.pending.lock().unwrap().clear();
        self.note(Note::End(why));
    }

    /// One request; its answer, or the errno the kernel gets. Never longer than the deadline, waiting for a free slot
    /// included. Never retried here: a request that timed out may still have been carried out on the holder.
    pub fn call(&self, method: &str, params: J) -> Answer {
        if self.closed.load(Ordering::SeqCst) {
            return Err(libc::EIO);
        }
        let until = Instant::now() + self.deadline;
        let asked = epoch_ms();
        let now_ms = self.started.elapsed().as_millis() as u64;
        if self.stuck.load(Ordering::SeqCst) {
            let last = self.last_try_ms.load(Ordering::SeqCst);
            if now_ms.saturating_sub(last) < 1000 || self.last_try_ms.compare_exchange(last, now_ms, Ordering::SeqCst, Ordering::SeqCst).is_err() {
                if self.trace.load(Ordering::Relaxed) {
                    eprintln!("moss-mount trace: {method} asked {asked} failed at once (stuck)");
                }
                return Err(libc::EIO);
            }
        }
        {
            let mut n = self.inflight.lock().unwrap();
            while *n >= self.inflight_max {
                let left = until.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    if self.trace.load(Ordering::Relaxed) {
                        eprintln!("moss-mount trace: {method} asked {asked} no free slot of {} within the deadline", self.inflight_max);
                    }
                    return Err(libc::EIO);
                }
                n = self.inflight_free.wait_timeout(n, left).unwrap().0;
            }
            *n += 1;
        }
        let r = self.send_and_wait(method, params, until, now_ms, asked);
        *self.inflight.lock().unwrap() -= 1;
        self.inflight_free.notify_one();
        r
    }

    fn send_and_wait(&self, method: &str, params: J, until: Instant, now_ms: u64, asked: u64) -> Answer {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let r = self.send_and_wait_id(id, method, params, until, now_ms);
        if self.trace.load(Ordering::Relaxed) {
            let end = epoch_ms();
            let how = match &r {
                Ok(_) => "ok".to_string(),
                Err(e) => format!("errno {e}"),
            };
            eprintln!("moss-mount trace: #{id} {method} asked {asked} answered after {} ms: {how}", end.saturating_sub(asked));
        }
        r
    }

    fn send_and_wait_id(&self, id: u64, method: &str, params: J, until: Instant, now_ms: u64) -> Answer {
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let line = line_of(id, method, params);
        let sent = {
            let mut w = self.w.lock().unwrap();
            let left = until.saturating_duration_since(Instant::now()).max(Duration::from_millis(1));
            let _ = w.set_write_timeout(Some(left));
            w.write_all(line.as_bytes())
        };
        if sent.is_err() {
            // Part of a line may have gone: the link can't be trusted to frame anything after it. It ends here, and
            // the mount with it (the reader sees the shutdown).
            self.pending.lock().unwrap().remove(&id);
            self.closed.store(true, Ordering::SeqCst);
            let _ = self.w.lock().unwrap().shutdown(std::net::Shutdown::Both);
            return Err(libc::EIO);
        }
        match rx.recv_timeout(until.saturating_duration_since(Instant::now())) {
            Ok(a) => a,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.pending.lock().unwrap().remove(&id);
                if !self.stuck.swap(true, Ordering::SeqCst) {
                    self.last_try_ms.store(now_ms, Ordering::SeqCst);
                    eprintln!("moss-mount: the other computer's files aren't answering: what touches them fails (Input/output error) until they answer again");
                }
                Err(libc::EIO)
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(libc::EIO),
        }
    }
}
