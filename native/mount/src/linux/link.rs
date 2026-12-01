//! The mount link to the engine: NDJSON JSON-RPC 2.0 over the mount's Unix socket (packages/protocol/src/mount.ts).
//! One connection; requests go out from any FUSE thread at once (never one at a time), and a reader thread hands each
//! answer to the thread waiting for it. Every call is bounded: an answer that doesn't come within the helper's
//! deadline is EIO, as the contract says.
use crate::json::{n, obj, s, Get, J};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

/// A line the engine may send at most (a 1 MiB read is about 1.4 MB of base64).
const LINE_MAX: usize = 8 * 1024 * 1024;

pub enum Note {
    Invalidate { paths: Vec<String>, all: bool },
    End(String),
}

type Answer = Result<J, i32>;

pub struct Link {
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
        ("protocol", obj(vec![("major", n(1.0)), ("minor", n(0.0))])),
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
    /// Starts the reader thread. Notifications go to `notes`.
    pub fn start(stream: UnixStream, deadline: Duration, notes: mpsc::Sender<Note>) -> Arc<Link> {
        let reader = stream.try_clone().expect("the mount link's socket");
        let link = Arc::new(Link {
            w: Mutex::new(stream),
            pending: Mutex::new(HashMap::new()),
            next: AtomicU64::new(1),
            closed: AtomicBool::new(false),
            stuck: AtomicBool::new(false),
            last_try_ms: AtomicU64::new(0),
            started: Instant::now(),
            deadline,
        });
        let l = link.clone();
        std::thread::Builder::new()
            .name("mount-link".into())
            .spawn(move || l.read_loop(reader, notes))
            .expect("the mount link's reader");
        link
    }

    fn read_loop(&self, stream: UnixStream, notes: mpsc::Sender<Note>) {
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
            match msg.get("method").and_then(|m| m.str()) {
                Some("mount.invalidate") => {
                    let paths = params.and_then(|p| p.get("paths")).and_then(|a| a.arr()).unwrap_or(&[]).iter().filter_map(|p| p.str().map(String::from)).collect();
                    let all = params.and_then(|p| p.get("all")).and_then(|a| a.boolean()).unwrap_or(false);
                    let _ = notes.send(Note::Invalidate { paths, all });
                }
                Some("mount.end") => {
                    let reason = params.and_then(|p| p.get("reason")).and_then(|r| r.str()).unwrap_or("the engine ended the mount").to_string();
                    let _ = notes.send(Note::End(reason));
                }
                _ => {}
            }
        };
        self.closed.store(true, Ordering::SeqCst);
        // Every waiting call fails now (its sender dropped), and so does every later one.
        self.pending.lock().unwrap().clear();
        let _ = notes.send(Note::End(why));
    }

    /// One request; its answer, or the errno the kernel gets. Never longer than the deadline.
    pub fn call(&self, method: &str, params: J) -> Answer {
        if self.closed.load(Ordering::SeqCst) {
            return Err(libc::EIO);
        }
        let now_ms = self.started.elapsed().as_millis() as u64;
        if self.stuck.load(Ordering::SeqCst) {
            let last = self.last_try_ms.load(Ordering::SeqCst);
            if now_ms.saturating_sub(last) < 1000 || self.last_try_ms.compare_exchange(last, now_ms, Ordering::SeqCst, Ordering::SeqCst).is_err() {
                return Err(libc::EIO);
            }
        }
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let line = line_of(id, method, params);
        let sent = {
            let mut w = self.w.lock().unwrap();
            let _ = w.set_write_timeout(Some(self.deadline));
            w.write_all(line.as_bytes())
        };
        if sent.is_err() {
            self.pending.lock().unwrap().remove(&id);
            return Err(libc::EIO);
        }
        match rx.recv_timeout(self.deadline) {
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
