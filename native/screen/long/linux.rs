//! `screen-harness <moss-screen> long` on Linux (included by `native/screen/linux/src/bin/screen-harness.rs` with `#[path]`): one
//! stream of an Xvfb whose root has a smooth patch redrawn five times a second, for `SCREEN_LONG_MINUTES` minutes (30 by default), with
//! a click on a window of ours every 2 s and a key every 10 s, read back as X events the way the harness's input rows read them. What
//! is measured is printed by `long_stats::Long`.
//!
//! Click latency here: from sending the `down` to the helper until our window gets the ButtonPress (the input path, not the video).
//! Queued bytes: the bytes still unread in the pipe from the helper to this harness (FIONREAD on a second read end of that pipe,
//! opened through /proc), sampled every 25 ms or so; the largest in each 100 ms and the latest are kept. In-flight frames and drops:
//! the helper's own `stats` counts.
use super::*;
use crate::long_stats::Long;
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;

/// (resident MB, CPU seconds so far) of the helper, from /proc.
fn proc_stats(pid: u32) -> Option<(f64, f64)> {
    let statm = std::fs::read_to_string(format!("/proc/{pid}/statm")).ok()?;
    let pages: f64 = statm.split_whitespace().nth(1)?.parse().ok()?;
    // SAFETY: plain sysconf queries.
    let (page, hz) = unsafe { (libc::sysconf(libc::_SC_PAGESIZE) as f64, libc::sysconf(libc::_SC_CLK_TCK) as f64) };
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let after = &stat[stat.rfind(')')? + 2..];
    let f: Vec<&str> = after.split_whitespace().collect();
    // After the `)` the first field is the state (field 3 of the file); utime and stime are fields 14 and 15.
    let (ut, st): (f64, f64) = (f.get(11)?.parse().ok()?, f.get(12)?.parse().ok()?);
    Some((pages * page / 1_048_576.0, (ut + st) / hz))
}

/// A second read end of the helper's output pipe, only to ask how many bytes wait in it.
fn open_probe(pid: u32) -> Option<std::fs::File> {
    std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(format!("/proc/{pid}/fd/1")).ok()
}

fn unread(f: &std::fs::File) -> Option<u64> {
    let mut n: libc::c_int = 0;
    // SAFETY: FIONREAD on a pipe fd of ours writes one int.
    let r = unsafe { libc::ioctl(f.as_raw_fd(), libc::FIONREAD, &mut n) };
    (r == 0).then_some(n.max(0) as u64)
}

struct Run<'a> {
    h: &'a mut Helper,
    screen: &'a Screen,
    long: Long,
    t0: Instant,
    pid: u32,
    probe: Option<std::fs::File>,
    slot_idx: u32,
    total_slots: u32,
    pending: u32,
    patch_n: u32,
    buf: Vec<u8>,
    next_paint: f64,
    next_queue: f64,
    q_max: u64,
    q_last: u64,
    presses: u32,
    keys: u32,
    outstanding: u32,
    dropped: u64,
    errors: Vec<String>,
}

impl Run<'_> {
    fn paint_patch(&mut self) {
        let k = self.patch_n;
        self.patch_n += 1;
        let (w, h) = (160usize, 120usize);
        for y in 0..h {
            for x in 0..w {
                let i = (y * w + x) * 4;
                self.buf[i] = (x as u32 * 2 + k * 9) as u8;
                self.buf[i + 1] = (y as u32 * 2 + k * 5) as u8;
                self.buf[i + 2] = (k * 17) as u8;
                self.buf[i + 3] = 0;
            }
        }
        let (x, y) = (((k * 37) % 1500) as i16, ((k * 53) % 800) as i16);
        let _ = self.screen.conn.put_image(ImageFormat::Z_PIXMAP, self.screen.root, self.screen.gc, w as u16, h as u16, x, y, 0, 24, &self.buf);
        let _ = self.screen.conn.flush();
    }

    fn service(&mut self) {
        let el = self.t0.elapsed().as_secs_f64();
        self.pending += self.h.frames.iter().filter(|f| f.kind == KIND_FRAME).count() as u32;
        self.h.frames.clear();
        for e in self.h.events.drain(..) {
            match e["ev"].as_str().unwrap_or("") {
                "stats" => {
                    self.outstanding = e["outstanding"].as_u64().unwrap_or(0) as u32;
                    self.dropped = e["dropped"].as_u64().unwrap_or(0);
                }
                "error" => self.errors.push(e["message"].as_str().unwrap_or("").to_string()),
                _ => {}
            }
        }
        while let Ok(Some(e)) = self.screen.conn.poll_for_event() {
            match e {
                Event::ButtonPress(_) => self.presses += 1,
                Event::KeyPress(k) if k.detail == 38 => self.keys += 1,
                _ => {}
            }
        }
        if let Some(n) = self.probe.as_ref().and_then(unread) {
            self.q_max = self.q_max.max(n);
            self.q_last = n;
        }
        if el >= self.next_paint {
            self.paint_patch();
            self.next_paint = (self.next_paint + 0.2).max(el);
        }
        if el >= self.next_queue {
            self.next_queue = (self.next_queue + 0.1).max(el);
            self.long.queued(el, self.q_max, self.q_last);
            self.q_max = 0;
        }
        if self.slot_idx < self.total_slots && el >= f64::from(self.slot_idx + 1) {
            self.long.slot(self.pending);
            self.pending = 0;
            self.slot_idx += 1;
            self.long.outstanding(el, self.outstanding);
            self.h.send(json!({"op": "stats"}));
            if self.slot_idx.is_multiple_of(60) {
                let (rss, cpu) = proc_stats(self.pid).unwrap_or((0.0, 0.0));
                self.long.minute_end(self.slot_idx / 60, rss, cpu, el, self.dropped);
            }
        }
    }

    fn step(&mut self, d: Duration) {
        self.h.pump(d);
        self.service();
    }

    fn wait(&mut self, ms: u64) {
        let end = Instant::now() + Duration::from_millis(ms);
        while Instant::now() < end {
            self.step(Duration::from_millis(2));
        }
    }

    /// A click inside our window at global 200,150: the move, the down (timed until the window gets it), the up.
    fn click(&mut self) {
        let el = self.t0.elapsed().as_secs_f64();
        let before = self.presses;
        self.h.send(json!({"op": "input", "kind": "move", "x": 200, "y": 150}));
        self.wait(40);
        let t = Instant::now();
        self.h.send(json!({"op": "input", "kind": "down", "button": "left", "x": 200, "y": 150, "clicks": 1}));
        let mut ms = None;
        while t.elapsed() < Duration::from_millis(1500) {
            self.step(Duration::from_millis(1));
            if self.presses > before {
                ms = Some(t.elapsed().as_secs_f64() * 1000.0);
                break;
            }
        }
        self.h.send(json!({"op": "input", "kind": "up", "button": "left", "x": 200, "y": 150, "clicks": 1}));
        self.long.click(el, ms);
        self.wait(40);
    }
}

/// Runs the long measurement; the job goes red only when the harness itself could not run.
pub fn run(rows: &mut Rows, bin: &str) {
    let minutes: u32 = std::env::var("SCREEN_LONG_MINUTES").ok().and_then(|v| v.parse().ok()).filter(|m| *m >= 1).unwrap_or(30);
    rows.row("long_minutes", minutes);
    rows.row("long_content", "a patch of the Xvfb root redrawn 5 times a second; a click every 2 s and a key every 10 s into a window of ours");
    let screen = Screen::open();
    let (mut h, _display) = open_helper(rows, bin, "openh264");

    // A window of our own for the input, at 100,100.
    let win = screen.conn.generate_id().unwrap();
    screen
        .conn
        .create_window(
            0,
            win,
            screen.root,
            100,
            100,
            400,
            300,
            0,
            WindowClass::INPUT_OUTPUT,
            0,
            &CreateWindowAux::new().background_pixel(0xffffff).event_mask(EventMask::KEY_PRESS | EventMask::KEY_RELEASE | EventMask::BUTTON_PRESS | EventMask::BUTTON_RELEASE),
        )
        .unwrap();
    screen.conn.map_window(win).unwrap();
    screen.conn.flush().unwrap();
    screen.conn.get_input_focus().unwrap().reply().unwrap();
    screen.conn.set_input_focus(InputFocus::NONE, win, 0u32).unwrap();
    screen.conn.get_input_focus().unwrap().reply().unwrap();

    h.events.clear();
    h.send(json!({"op": "start", "display": 0, "maxKbps": 4000, "fps": 30, "window": 4, "maxWidth": 1280}));
    h.wait_for(Duration::from_secs(10), |h| h.event("started").is_some() && h.config().is_some() && h.frame_count() >= 1);
    let started = h.event("started").cloned().unwrap_or(Value::Null);
    rows.row("long_started", format!("{}x{} codec={} encoder={} hardware={}", started["width"], started["height"], started["codec"], started["encoder"], started["hardware"]));
    if started.is_null() || h.frame_count() == 0 {
        rows.row("long", "can't run: no started event or no frame");
        std::process::exit(1);
    }
    let pid = h.child.id();
    h.events.clear();
    h.frames.clear();
    while let Ok(Some(_)) = screen.conn.poll_for_event() {}
    let probe = open_probe(pid);
    rows.row("long_queue_probe", if probe.is_some() { "pipe read end opened through /proc" } else { "unavailable (queued bytes will read 0)" });

    let total_slots = minutes * 60;
    let mut run = Run {
        h: &mut h,
        screen: &screen,
        long: Long::new(rows.runner.clone(), minutes),
        t0: Instant::now(),
        pid,
        probe,
        slot_idx: 0,
        total_slots,
        pending: 0,
        patch_n: 0,
        buf: vec![0u8; 160 * 120 * 4],
        next_paint: 0.0,
        next_queue: 0.0,
        q_max: 0,
        q_last: 0,
        presses: 0,
        keys: 0,
        outstanding: 0,
        dropped: 0,
        errors: Vec::new(),
    };
    if let Some((_, cpu)) = proc_stats(pid) {
        run.long.cpu_baseline(cpu, 0.0);
    }
    let total = f64::from(total_slots);
    let mut next_click = 1.0;
    let (mut clicks, mut keys_sent, mut keys_seen) = (0u32, 0u32, 0u32);
    while run.t0.elapsed().as_secs_f64() < total {
        run.step(Duration::from_millis(2));
        let el = run.t0.elapsed().as_secs_f64();
        if el >= next_click {
            next_click = el + 2.0;
            run.click();
            clicks += 1;
            if clicks % 5 == 0 {
                let k0 = run.keys;
                run.h.send(json!({"op": "input", "kind": "keyDown", "code": 0, "flags": []}));
                run.h.send(json!({"op": "input", "kind": "keyUp", "code": 0, "flags": []}));
                run.wait(300);
                keys_sent += 1;
                keys_seen += u32::from(run.keys > k0);
            }
        }
    }
    run.step(Duration::from_millis(2));
    let (long, errors) = (run.long, run.errors);
    long.finish();
    long.row("long_clicks_sent", clicks);
    long.row("long_keys_received", format!("{keys_seen}/{keys_sent}"));
    long.row("long_helper_error_lines", format!("{}{}", errors.len(), errors.first().map_or(String::new(), |e| format!(" first={e}"))));
    h.send(json!({"op": "stop"}));
    h.wait_for(Duration::from_secs(5), |h| h.event("stopped").is_some());
    h.send(json!({"op": "shutdown"}));
    long.row("long_helper_exit_clean", wait_exit(&mut h, Duration::from_secs(6)));
}
