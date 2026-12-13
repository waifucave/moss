//! The mount link on Windows: NDJSON JSON-RPC 2.0 over the helper's own stdin and stdout, which the engine made when
//! it spawned the helper (the prototype's form: possession of the two pipes is the proof; nothing listens, so nothing
//! can be squatted). The first line on stdin is the token, then the engine's answers and notes. Every call is bounded
//! by the helper's deadline (the hello's `deadlineMs` plus 500 ms): an answer that doesn't come in time is
//! STATUS_IO_TIMEOUT for the caller, and the late answer is dropped. A call past the engine's in-flight limit waits its
//! turn (up to its deadline) rather than being refused; once the link closes, every call waiting fails at once.
use super::ffi::*;
use crate::json::{n, obj, s, Get, J};
use std::collections::HashMap;
use std::io::{BufRead, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const LINE_MAX: usize = 8 * 1024 * 1024;

/// What a call gets once the link has closed (or the engine ended the mount): at once, never the timeout status, so a
/// closed link never reads as a slow one.
pub const LINK_CLOSED: NTSTATUS = STATUS_UNEXPECTED_IO_ERROR;

pub enum Note {
    /// The pool accounts this mount admits now, each read-only or read-write, under a generation the helper
    /// acknowledges once the new descriptor is in force (`mount.callersApplied`).
    Callers { generation: u64, callers: Vec<(String, bool)> },
    End(String),
    /// The engine's `mount.invalidate`: these paths changed (or everything kept, `all`).
    Invalidate { paths: Vec<String>, all: bool },
}

type Answer = Result<J, NTSTATUS>;

thread_local! {
    /// The measurement's (`--trace`, iotrace.rs): this thread's last answered call, the time its JSON line took to make and
    /// the time from handing it to the writer until its answer came. Read by the caller right after the call; nothing
    /// is decided by it.
    pub static LAST_CALL: std::cell::Cell<(Duration, Duration)> = const { std::cell::Cell::new((Duration::ZERO, Duration::ZERO)) };
}

pub struct Link {
    /// Lines for the engine, written by a thread of their own: a caller (or the heartbeat's answer) never waits on the
    /// pipe itself, so an engine that stops reading costs each call its deadline, not a block for ever.
    w: Mutex<mpsc::Sender<Vec<u8>>>,
    /// Requests in flight now, and the most the engine takes at once (the hello's `inflight`; MOUNT_INFLIGHT, 32):
    /// past it a request waits for a slot (`freed`), up to its deadline; it is never refused for the limit alone. The
    /// last slot is kept for the helper's own answers to the engine (`call_control`), so a lease is acknowledged at once
    /// however many file requests wait on a slow other computer.
    inflight: Mutex<u64>,
    freed: Condvar,
    pub limit: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Answer>>>,
    next: AtomicU64,
    closed: AtomicBool,
    /// How long one request may wait for its slot, and then for its answer (ms): the hello's `deadlineMs` + 500.
    deadline_ms: AtomicU64,
    handler: Mutex<Option<Box<dyn Fn(Note) + Send + Sync>>>,
}

pub fn status_of(errno: &str) -> NTSTATUS {
    match errno {
        "ENOENT" => STATUS_OBJECT_NAME_NOT_FOUND,
        "EEXIST" => STATUS_OBJECT_NAME_COLLISION,
        "EACCES" | "EPERM" => STATUS_ACCESS_DENIED,
        "EROFS" => STATUS_MEDIA_WRITE_PROTECTED,
        "ENOTDIR" => STATUS_NOT_A_DIRECTORY,
        "EISDIR" => STATUS_FILE_IS_A_DIRECTORY,
        "ENOTEMPTY" => STATUS_DIRECTORY_NOT_EMPTY,
        "EINVAL" => STATUS_INVALID_PARAMETER,
        "ENOSPC" => STATUS_DISK_FULL,
        "ETIMEDOUT" => STATUS_IO_TIMEOUT,
        "EAGAIN" => STATUS_INSUFFICIENT_RESOURCES,
        "ENOTSUP" => STATUS_NOT_SUPPORTED,
        "ENAMETOOLONG" => STATUS_OBJECT_NAME_INVALID,
        _ => STATUS_UNEXPECTED_IO_ERROR,
    }
}

fn answer_of(msg: &J) -> Answer {
    if let Some(r) = msg.get("result") {
        return Ok(r.clone());
    }
    let e = msg.get("error").and_then(|e| e.get("data")).and_then(|d| d.get("errno")).and_then(|e| e.str()).unwrap_or("EIO");
    Err(status_of(e))
}

fn line_of(id: u64, method: &str, params: J) -> String {
    let mut out = serde_json::to_string(&obj(vec![("jsonrpc", s("2.0")), ("id", n(id as f64)), ("method", s(method)), ("params", params)])).unwrap_or_default();
    out.push('\n');
    out
}

/// The `"id":<n>` of a line that isn't valid JSON (an answer of the engine's carries it near its start).
fn bad_answer_id(line: &[u8]) -> Option<u64> {
    let t = String::from_utf8_lossy(&line[..line.len().min(200)]);
    let i = t.find("\"id\":")? + 5;
    let digits: String = t[i..].trim_start().chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

/// The token: the first line of stdin, 64 lowercase hex characters. Read before anything else; never logged.
pub fn read_token(input: &mut impl BufRead) -> Result<String, String> {
    let mut line = String::new();
    input.take(80).read_line(&mut line).map_err(|e| format!("the token: {e}"))?;
    let t = line.trim_end_matches(['\n', '\r']).to_string();
    if t.len() != 64 || !t.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) {
        return Err("the token on stdin must be 64 lowercase hex characters".into());
    }
    Ok(t)
}

impl Link {
    pub fn start(input: std::io::BufReader<std::io::Stdin>, deadline: Duration) -> Arc<Link> {
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let link = Arc::new(Link { w: Mutex::new(tx), inflight: Mutex::new(0), freed: Condvar::new(), limit: AtomicU64::new(32), pending: Mutex::new(HashMap::new()), next: AtomicU64::new(1), closed: AtomicBool::new(false), deadline_ms: AtomicU64::new(deadline.as_millis() as u64), handler: Mutex::new(None) });
        let lw = link.clone();
        std::thread::Builder::new().name("mount-link-out".into()).spawn(move || {
            let mut out = std::io::stdout();
            for b in rx {
                let t0 = super::iotrace::TRACE.load(Ordering::Relaxed).then(Instant::now);
                if out.write_all(&b).and_then(|_| out.flush()).is_err() {
                    lw.close();
                    break;
                }
                if let Some(t) = t0 {
                    super::iotrace::pipe(t.elapsed());
                }
            }
        }).expect("the link's writer");
        let l = link.clone();
        std::thread::Builder::new().name("mount-link".into()).spawn(move || l.read_loop(input)).expect("the link's reader");
        link
    }

    /// The deadline of every call from now on (the hello's `deadlineMs` + 500 ms).
    pub fn set_deadline(&self, d: Duration) {
        self.deadline_ms.store(d.as_millis().max(1) as u64, Ordering::SeqCst);
    }

    pub fn deadline(&self) -> Duration {
        Duration::from_millis(self.deadline_ms.load(Ordering::SeqCst))
    }

    /// The link is closed (the engine's end, a broken pipe, or `mount.end`): every call waiting for its answer or its
    /// slot fails at once (`LINK_CLOSED`), and every later one too.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        // Dropping the senders wakes every caller waiting for an answer.
        self.pending.lock().unwrap().clear();
        let _g = self.inflight.lock().unwrap();
        self.freed.notify_all();
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    pub fn on_note(&self, h: impl Fn(Note) + Send + Sync + 'static) {
        *self.handler.lock().unwrap() = Some(Box::new(h));
    }

    fn note(&self, n: Note) {
        if let Some(h) = self.handler.lock().unwrap().as_ref() {
            h(n);
        }
    }

    fn read_loop(&self, mut input: std::io::BufReader<std::io::Stdin>) {
        let mut buf = Vec::new();
        let why = loop {
            buf.clear();
            match (&mut input).take(LINE_MAX as u64 + 1).read_until(b'\n', &mut buf) {
                Ok(0) => break "the engine closed the mount link".to_string(),
                Ok(_) => {}
                Err(e) => break format!("the mount link failed: {e}"),
            }
            let Ok(msg) = serde_json::from_slice::<J>(&buf) else {
                // An answer that doesn't parse (a name that isn't valid UTF-16, say): its call fails at once, as an
                // I/O error, rather than wait out its deadline.
                if let Some(id) = bad_answer_id(&buf) {
                    if let Some(tx) = self.pending.lock().unwrap().remove(&id) {
                        let _ = tx.send(Err(STATUS_UNEXPECTED_IO_ERROR));
                    }
                }
                continue;
            };
            // The engine's heartbeat: answered here, by the reader, never by a thread that serves the file system, so a
            // helper that answers it is a helper that still reads its link; one that stops is ended by the engine.
            if msg.get("method").and_then(|m| m.str()) == Some("mount.ping") {
                if let Some(id) = msg.get("id").cloned() {
                    let line = format!("{}\n", serde_json::to_string(&obj(vec![("jsonrpc", s("2.0")), ("id", id), ("result", obj(vec![("ok", J::Bool(true))]))])).unwrap_or_default());
                    let _ = self.w.lock().unwrap().send(line.into_bytes());
                }
                continue;
            }
            if let Some(id) = msg.get("id").and_then(|v| v.num()) {
                if let Some(tx) = self.pending.lock().unwrap().remove(&(id as u64)) {
                    let _ = tx.send(answer_of(&msg));
                }
                continue;
            }
            let p = msg.get("params");
            match msg.get("method").and_then(|m| m.str()) {
                Some("mount.callers") => {
                    let generation = p.and_then(|p| p.get("generation")).and_then(|g| g.num()).unwrap_or(0.0) as u64;
                    let callers = p
                        .and_then(|p| p.get("callers"))
                        .and_then(|a| a.arr())
                        .unwrap_or(&[])
                        .iter()
                        .filter_map(|c| Some((c.get("sid")?.str()?.to_string(), c.get("access")?.str()? == "rw")))
                        .collect();
                    self.note(Note::Callers { generation, callers });
                }
                Some("mount.invalidate") => {
                    let all = p.and_then(|p| p.get("all")).and_then(|a| a.boolean()).unwrap_or(false);
                    let paths = p.and_then(|p| p.get("paths")).and_then(|a| a.arr()).unwrap_or(&[]).iter().filter_map(|x| x.str().map(|s| s.to_string())).collect();
                    self.note(Note::Invalidate { paths, all });
                }
                // A watch ended: what was kept under it goes. Everything kept goes, as on `mount.invalidate {all}` (the
                // listings of folders below the path included), whatever path it names.
                Some("mount.unwatched") => self.note(Note::Invalidate { paths: Vec::new(), all: true }),
                Some("mount.end") => {
                    let r = p.and_then(|p| p.get("reason")).and_then(|r| r.str()).unwrap_or("the engine ended the mount").to_string();
                    // The mount is being taken down: nothing still waiting may hold a thread the teardown waits on.
                    self.close();
                    self.note(Note::End(r));
                }
                _ => {}
            }
        };
        self.close();
        self.note(Note::End(why));
    }

    /// One request and its answer within the deadline; STATUS_IO_TIMEOUT past it. Never retried.
    pub fn call(&self, method: &str, params: J) -> Answer {
        self.call_by(method, params, None)
    }

    /// The helper's own word to the engine (`mount.callersApplied`): it may take the slot file requests leave free.
    pub fn call_control(&self, method: &str, params: J) -> Answer {
        self.call_in(method, params, None, 0)
    }

    /// As `call`, and never past `until` either (a kernel request's own budget: its later pieces stop in time).
    /// The wait for a slot is bounded by the deadline (and `until`); once sent, the answer has the deadline again from
    /// the send (the engine's own deadline counts from when it reads the request).
    pub fn call_by(&self, method: &str, params: J, until: Option<Instant>) -> Answer {
        self.call_in(method, params, until, 1)
    }

    fn call_in(&self, method: &str, params: J, until: Option<Instant>, kept: u64) -> Answer {
        let d = self.deadline();
        // A budget already spent: nothing is sent (the engine would act on a request no one waits for).
        if until.is_some_and(|u| Instant::now() >= u) {
            return Err(STATUS_IO_TIMEOUT);
        }
        let cap = |t: Instant| match until { Some(u) if u < t => u, _ => t };
        let queued_by = cap(Instant::now() + d);
        {
            let mut n = self.inflight.lock().unwrap();
            loop {
                if self.closed.load(Ordering::SeqCst) {
                    return Err(LINK_CLOSED);
                }
                if *n + kept < self.limit.load(Ordering::SeqCst).max(kept + 1) {
                    *n += 1;
                    break;
                }
                let now = Instant::now();
                if now >= queued_by {
                    return Err(STATUS_IO_TIMEOUT);
                }
                n = self.freed.wait_timeout(n, queued_by - now).unwrap().0;
            }
        }
        struct Slot<'a>(&'a Link);
        impl Drop for Slot<'_> {
            fn drop(&mut self) {
                let mut n = self.0.inflight.lock().unwrap();
                *n = n.saturating_sub(1);
                // Every waiter looks again (a control call and file requests wait for different counts).
                self.0.freed.notify_all();
            }
        }
        let _slot = Slot(self);
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        // Closed after the check above and before the insert: `close` has already cleared what it found.
        if self.closed.load(Ordering::SeqCst) {
            self.pending.lock().unwrap().remove(&id);
            return Err(LINK_CLOSED);
        }
        // Measured only under `--trace` (iotrace.rs): the line's making, and its wait for the answer.
        let l0 = super::iotrace::TRACE.load(Ordering::Relaxed).then(Instant::now);
        let line = line_of(id, method, params).into_bytes();
        let sent = l0.map(|l| (l, Instant::now()));
        if self.w.lock().unwrap().send(line).is_err() {
            self.pending.lock().unwrap().remove(&id);
            return Err(LINK_CLOSED);
        }
        let answer_by = cap(Instant::now() + d);
        match rx.recv_timeout(answer_by.saturating_duration_since(Instant::now())) {
            Ok(a) => {
                if let Some((l, at)) = sent {
                    LAST_CALL.with(|c| c.set((at - l, at.elapsed())));
                }
                a
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(LINK_CLOSED),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.pending.lock().unwrap().remove(&id);
                Err(if self.closed.load(Ordering::SeqCst) { LINK_CLOSED } else { STATUS_IO_TIMEOUT })
            }
        }
    }
}
