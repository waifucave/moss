//! The mount link on Windows: NDJSON JSON-RPC 2.0 over the helper's own stdin and stdout, which the engine made when
//! it spawned the helper (the prototype's form: possession of the two pipes is the proof; nothing listens, so nothing
//! can be squatted). The first line on stdin is the token, then the engine's answers and notes. Every call is bounded
//! by the helper's deadline: an answer that doesn't come in time is STATUS_IO_TIMEOUT for the caller, and the late
//! answer is dropped.
use super::ffi::*;
use crate::json::{n, obj, s, Get, J};
use std::collections::HashMap;
use std::io::{BufRead, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

const LINE_MAX: usize = 8 * 1024 * 1024;

pub enum Note {
    /// The pool accounts this mount admits now, each read-only or read-write, under a generation the helper
    /// acknowledges once the new descriptor is in force (`mount.callersApplied`).
    Callers { generation: u64, callers: Vec<(String, bool)> },
    End(String),
    /// The engine's `mount.invalidate`: these paths changed (or everything kept, `all`).
    Invalidate { paths: Vec<String>, all: bool },
}

type Answer = Result<J, NTSTATUS>;

pub struct Link {
    /// Lines for the engine, written by a thread of their own: a caller (or the heartbeat's answer) never waits on the
    /// pipe itself, so an engine that stops reading costs each call its deadline, not a block for ever.
    w: Mutex<mpsc::Sender<Vec<u8>>>,
    /// Requests in flight now, and the most the engine takes at once (the hello's `inflight`; MOUNT_INFLIGHT, 32):
    /// past it a request is refused at once, never queued on a thread that serves the file system.
    inflight: AtomicU64,
    pub limit: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Answer>>>,
    next: AtomicU64,
    closed: AtomicBool,
    pub deadline: Duration,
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
        let link = Arc::new(Link { w: Mutex::new(tx), inflight: AtomicU64::new(0), limit: AtomicU64::new(32), pending: Mutex::new(HashMap::new()), next: AtomicU64::new(1), closed: AtomicBool::new(false), deadline, handler: Mutex::new(None) });
        let lw = link.clone();
        std::thread::Builder::new().name("mount-link-out".into()).spawn(move || {
            let mut out = std::io::stdout();
            for b in rx {
                if out.write_all(&b).and_then(|_| out.flush()).is_err() {
                    lw.closed.store(true, Ordering::SeqCst);
                    break;
                }
            }
        }).expect("the link's writer");
        let l = link.clone();
        std::thread::Builder::new().name("mount-link".into()).spawn(move || l.read_loop(input)).expect("the link's reader");
        link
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
                Some("mount.end") => {
                    let r = p.and_then(|p| p.get("reason")).and_then(|r| r.str()).unwrap_or("the engine ended the mount").to_string();
                    self.note(Note::End(r));
                }
                _ => {}
            }
        };
        self.closed.store(true, Ordering::SeqCst);
        self.pending.lock().unwrap().clear();
        self.note(Note::End(why));
    }

    /// One request and its answer within the deadline; STATUS_IO_TIMEOUT past it. Never retried.
    pub fn call(&self, method: &str, params: J) -> Answer {
        if self.closed.load(Ordering::SeqCst) {
            return Err(STATUS_UNEXPECTED_IO_ERROR);
        }
        // At most `limit` in flight: past it, refused at once.
        let n = self.inflight.fetch_add(1, Ordering::SeqCst);
        if n >= self.limit.load(Ordering::SeqCst) {
            self.inflight.fetch_sub(1, Ordering::SeqCst);
            return Err(STATUS_INSUFFICIENT_RESOURCES);
        }
        struct Slot<'a>(&'a AtomicU64);
        impl Drop for Slot<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::SeqCst);
            }
        }
        let _slot = Slot(&self.inflight);
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        if self.w.lock().unwrap().send(line_of(id, method, params).into_bytes()).is_err() {
            self.pending.lock().unwrap().remove(&id);
            return Err(STATUS_UNEXPECTED_IO_ERROR);
        }
        match rx.recv_timeout(self.deadline) {
            Ok(a) => a,
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(STATUS_IO_TIMEOUT)
            }
        }
    }
}
