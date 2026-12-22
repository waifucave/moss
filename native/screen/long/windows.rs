//! `screen-harness long` on Windows (included by `native/screen/windows/src/bin/harness.rs` with `#[path]`): one stream of a window of
//! ours that changes colour five times a second, for `SCREEN_LONG_MINUTES` minutes (30 by default), with a click on a second window of
//! ours every 2 s and a key every 10 s, read back the way the harness's input rows read them. What is measured is printed by
//! `long_stats::Long`.
//!
//! Click latency here: from sending the `down` to the helper until our window gets its WM_LBUTTONDOWN (the input path, not the video).
//! Queued bytes: after every read of the helper's output pipe, the reader thread asks the pipe how many bytes are still unread
//! (PeekNamedPipe); the most in each 100 ms and the latest are kept. In-flight frames and drops: the helper's own `stats` counts.
use super::*;
use crate::long_stats::Long;
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use windows::core::w;
use windows::Win32::Foundation::{FILETIME, HANDLE};
use windows::Win32::System::Pipes::PeekNamedPipe;
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows::Win32::System::Threading::GetProcessTimes;

static LONG_DOWN: AtomicU32 = AtomicU32::new(0);
static LONG_KEYS: AtomicU32 = AtomicU32::new(0);

const COLOURS: [(u8, u8, u8); 6] = [(255, 255, 255), (0, 0, 0), (200, 40, 40), (40, 160, 60), (50, 80, 210), (230, 200, 40)];

unsafe extern "system" fn long_proc(h: HWND, m: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match m {
        WM_LBUTTONDOWN => {
            LONG_DOWN.fetch_add(1, SeqCst);
            LRESULT(0)
        }
        WM_KEYDOWN => {
            LONG_KEYS.fetch_add(1, SeqCst);
            LRESULT(0)
        }
        // SAFETY: the default handling of a window of ours.
        _ => unsafe { DefWindowProcW(h, m, wp, lp) },
    }
}

/// Bytes still unread in the pipe behind `raw` (a read handle of ours), asked by the thread that reads it.
pub fn backlog(raw: isize) -> u64 {
    let mut avail = 0u32;
    // SAFETY: a plain query on the read end of the helper's output pipe, which the calling (reader) thread owns for the whole run.
    let ok = unsafe { PeekNamedPipe(HANDLE(raw as *mut c_void), None, 0, None, Some(&mut avail as *mut u32), None) };
    if ok.is_ok() {
        u64::from(avail)
    } else {
        0
    }
}

fn ft(t: FILETIME) -> f64 {
    ((u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime)) as f64 / 1e7
}

/// (working set in MB, CPU seconds so far) of the helper.
fn proc_stats(c: &Child) -> Option<(f64, f64)> {
    let h = HANDLE(c.proc.as_raw_handle());
    let mut mc = PROCESS_MEMORY_COUNTERS::default();
    let (mut created, mut exited, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    // SAFETY: plain queries on the helper's process handle, which the Child keeps open; the buffers are ours.
    unsafe {
        GetProcessMemoryInfo(h, &mut mc, std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32).ok()?;
        GetProcessTimes(h, &mut created, &mut exited, &mut kernel, &mut user).ok()?;
    }
    Some((mc.WorkingSetSize as f64 / 1_048_576.0, ft(kernel) + ft(user)))
}

struct Run<'a> {
    c: &'a Child,
    long: Long,
    t0: Instant,
    colour: HWND,
    slot_idx: u32,
    total_slots: u32,
    paint_n: u32,
    next_paint: f64,
    next_queue: f64,
}

impl Run<'_> {
    fn service(&mut self) {
        let el = self.t0.elapsed().as_secs_f64();
        if el >= self.next_paint {
            let (r, g, b) = COLOURS[(self.paint_n % 6) as usize];
            paint(self.colour, r, g, b);
            self.paint_n += 1;
            self.next_paint = (self.next_paint + 0.2).max(el);
        }
        if el >= self.next_queue {
            self.next_queue = (self.next_queue + 0.1).max(el);
            let (mx, last) = self.c.st(|s| {
                let r = (s.backlog_max, s.backlog_last);
                s.backlog_max = 0;
                r
            });
            self.long.queued(el, mx, last);
        }
        if self.slot_idx < self.total_slots && el >= f64::from(self.slot_idx + 1) {
            let n = self.c.st(|s| {
                let n = s.frames.len() as u32;
                s.frames.clear();
                n
            });
            self.long.slot(n);
            self.slot_idx += 1;
            let stats = self.c.st(|s| s.last_stats.clone());
            self.c.send(json!({"op": "stats"}));
            if let Some(s) = &stats {
                self.long.outstanding(el, s["outstanding"].as_u64().unwrap_or(0) as u32);
            }
            if self.slot_idx.is_multiple_of(60) {
                let dropped = stats.as_ref().and_then(|s| s["dropped"].as_u64()).unwrap_or(0);
                let (rss, cpu) = proc_stats(self.c).unwrap_or((0.0, 0.0));
                self.long.minute_end(self.slot_idx / 60, rss, cpu, el, dropped);
            }
        }
    }

    fn wait(&mut self, ms: u64) {
        let end = Instant::now() + Duration::from_millis(ms);
        while Instant::now() < end {
            pump_messages();
            self.service();
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    /// A click on our target window: the move, the down (timed until the window gets it), the up.
    fn click(&mut self, x: f64, y: f64) {
        let el = self.t0.elapsed().as_secs_f64();
        let before = LONG_DOWN.load(SeqCst);
        self.c.send(json!({"op": "input", "kind": "move", "button": "left", "x": x, "y": y, "clicks": 1}));
        self.wait(40);
        let t = Instant::now();
        self.c.send(json!({"op": "input", "kind": "down", "button": "left", "x": x, "y": y, "clicks": 1}));
        let mut ms = None;
        while t.elapsed() < Duration::from_millis(1500) {
            pump_messages();
            self.service();
            if LONG_DOWN.load(SeqCst) > before {
                ms = Some(t.elapsed().as_secs_f64() * 1000.0);
                break;
            }
            std::thread::sleep(Duration::from_micros(500));
        }
        self.c.send(json!({"op": "input", "kind": "up", "button": "left", "x": x, "y": y, "clicks": 1}));
        self.long.click(el, ms);
        self.wait(40);
    }
}

/// Runs the long measurement; false only when the harness itself could not run (the job then goes red).
pub fn run(helper: &Path, screen: &Screen, colour: HWND) -> bool {
    let minutes: u32 = std::env::var("SCREEN_LONG_MINUTES").ok().and_then(|v| v.parse().ok()).filter(|m| *m >= 1).unwrap_or(30);
    row("long_minutes", minutes);
    row("long_content", "a window of ours changing colour 5 times a second; a click every 2 s and a key every 10 s into another window of ours");
    let Some(mut c) = Child::spawn(helper, &[]) else {
        row("long", "can't run: the helper did not start");
        return false;
    };
    if c.wait_ev("ready", 15.0).is_none() {
        row("long", "can't run: no ready event");
        return false;
    }
    paint(colour, 255, 255, 255);
    pump(300);
    let Some(st) = start_video(&c, json!({})) else {
        row("long", "can't run: no started event");
        return false;
    };
    row("long_started", format!("{}x{} codec={} encoder={} hardware={}", st["width"], st["height"], st["codec"], st["encoder"], st["hardware"]));
    if !pump_until(15.0, || c.st(|s| !s.frames.is_empty())) {
        row("long", "can't run: no frame arrived");
        return false;
    }
    let target = make_window(w!("MossScreenLong"), Some(long_proc), 620, 100, 380, 300);
    pump(400);
    let (_, _, sx, sy) = client_center_on_screen(target);
    let (px, py) = (f64::from(sx) / screen.scale, f64::from(sy) / screen.scale);

    c.st(|s| {
        s.frames.clear();
        s.backlog_max = 0;
    });
    let mut r = Run { c: &c, long: Long::new(runner(), minutes), t0: Instant::now(), colour, slot_idx: 0, total_slots: minutes * 60, paint_n: 0, next_paint: 0.0, next_queue: 0.0 };
    if let Some((_, cpu)) = proc_stats(&c) {
        r.long.cpu_baseline(cpu, 0.0);
    }
    let total = f64::from(minutes) * 60.0;
    let mut next_click = 1.0;
    let (mut clicks, mut keys_sent, mut keys_seen) = (0u32, 0u32, 0u32);
    while r.t0.elapsed().as_secs_f64() < total {
        r.service();
        let el = r.t0.elapsed().as_secs_f64();
        if el >= next_click {
            next_click = el + 2.0;
            r.click(px, py);
            clicks += 1;
            if clicks % 5 == 0 {
                let k0 = LONG_KEYS.load(SeqCst);
                r.c.send(json!({"op": "input", "kind": "keyDown", "code": 0, "flags": []}));
                r.c.send(json!({"op": "input", "kind": "keyUp", "code": 0, "flags": []}));
                r.wait(300);
                keys_sent += 1;
                keys_seen += u32::from(LONG_KEYS.load(SeqCst) > k0);
            }
        } else {
            pump_messages();
            std::thread::sleep(Duration::from_millis(1));
        }
    }
    r.service();
    let long = r.long;
    long.finish();
    long.row("long_clicks_sent", clicks);
    long.row("long_keys_received", format!("{keys_seen}/{keys_sent}"));
    let errors = c.st(|s| s.errors.clone());
    long.row("long_helper_error_lines", format!("{}{}", errors.len(), errors.first().map_or(String::new(), |e| format!(" first={e}"))));
    c.send(json!({"op": "stop"}));
    let _ = c.wait_ev("stopped", 5.0);
    c.close_stdin();
    long.row("long_helper_exit", format!("{:?}", c.wait_exit(8.0)));
    // SAFETY: our own window.
    unsafe {
        let _ = DestroyWindow(target);
    }
    true
}
