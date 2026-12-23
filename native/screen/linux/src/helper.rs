//! The control side: reads the engine's ops from stdin, answers on stdout, and runs at most one watch at a time (X11, or Wayland
//! through `wayland`). Everything
//! the helper reads or sends is for a watch the engine asked for; with none running it takes no input.

use crate::clipboard::Clipboard;
use crate::encoder;
use crate::input::SharedInput;
use crate::out;
use crate::session::Session;
use crate::stream::{self, StreamHandle};
use crate::wayland::Wayland;
use crate::x11;
use moss_screen_core::clip;
use moss_screen_core::control::{parse_op, restore_token, Op};
use moss_screen_core::events::{DisplayList, ErrorMessage, Event, EncoderList, Permissions, Ready, StopReason};
use moss_screen_core::input::Injector;
use moss_screen_core::wire::{WireReader, TYPE_CONTROL};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

static TERM: AtomicBool = AtomicBool::new(false);

extern "C" fn on_term(_: libc::c_int) {
    TERM.store(true, Ordering::SeqCst);
}

struct Helper {
    session: Session,
    injector: Option<Injector<SharedInput>>,
    stream: Option<StreamHandle>,
    /// The Wayland path (a portal session and PipeWire), used when the session is Wayland.
    wayland: Wayland,
    /// X11's; a Wayland desktop lets no program without a window at it.
    clipboard: Option<Clipboard>,
    clipboard_looked: Instant,
}

/// Runs until the engine closes stdin, sends `shutdown`, or the process is told to end. Never returns.
pub fn run(session: Session) -> ! {
    unsafe {
        let mut sa: libc::sigaction = std::mem::zeroed();
        sa.sa_sigaction = on_term as extern "C" fn(libc::c_int) as usize;
        libc::sigemptyset(&mut sa.sa_mask);
        libc::sigaction(libc::SIGTERM, &sa, std::ptr::null_mut());
        libc::sigaction(libc::SIGINT, &sa, std::ptr::null_mut());
    }
    // No `responsible`: that field is macOS's, and the engine takes a `ready` without it as a helper that has no grants to report.
    out::event(&Ready::event_video(std::process::id(), encoder::ready_video(), session == Session::X11));
    let mut h = Helper { session, injector: None, stream: None, wayland: Wayland::new(), clipboard: (session == Session::X11).then(Clipboard::new), clipboard_looked: Instant::now() };
    let mut reader = WireReader::new();
    let mut buf = vec![0u8; 65536];
    loop {
        if TERM.load(Ordering::SeqCst) {
            h.shutdown();
        }
        h.look_at_clipboard();
        let mut pfd = libc::pollfd { fd: 0, events: libc::POLLIN, revents: 0 };
        let r = unsafe { libc::poll(&mut pfd, 1, 200) };
        if r < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            h.shutdown();
        }
        if r == 0 {
            continue;
        }
        let n = unsafe { libc::read(0, buf.as_mut_ptr() as *mut libc::c_void, buf.len()) };
        if n == 0 {
            h.shutdown();
        }
        if n < 0 {
            let kind = std::io::Error::last_os_error().kind();
            if kind == std::io::ErrorKind::Interrupted || kind == std::io::ErrorKind::WouldBlock {
                continue;
            }
            h.shutdown();
        }
        for m in reader.feed(&buf[..n as usize]) {
            if m.kind == TYPE_CONTROL {
                h.handle(&m.payload);
            }
        }
        if reader.failed() {
            out::event(&ErrorMessage::event("the control wire is broken"));
            h.shutdown();
        }
    }
}

impl Helper {
    fn handle(&mut self, payload: &[u8]) {
        let op = match parse_op(payload) {
            Ok(op) => op,
            Err(why) => {
                out::event(&ErrorMessage::event(why));
                return;
            }
        };
        if self.session == Session::Wayland {
            self.handle_wayland(op, restore_token(payload));
            return;
        }
        match op {
            Op::Displays => self.displays(),
            Op::Encoders => out::event(&Event::Encoders(EncoderList::new(encoder::list()))),
            // X11 has no grants to ask for: both answers are true, and `ask` is the same.
            Op::Permissions | Op::Ask => out::event(&Permissions::event(true, true)),
            Op::Start(sop) => {
                if let Some(line) = self.session.refusal() {
                    out::event(&ErrorMessage::event(line));
                    return;
                }
                self.end_stream(StopReason::Restarted);
                // What is there from now on is not a change.
                if let Some(c) = &mut self.clipboard {
                    c.changed();
                }
                match stream::start(&sop) {
                    Ok(handle) => self.stream = Some(handle),
                    Err(why) => {
                        out::event(&ErrorMessage::event(why));
                        out::event(&Event::Stopped(moss_screen_core::events::Stopped { reason: StopReason::Failed }));
                    }
                }
            }
            Op::Stop => {
                self.end_stream(StopReason::Requested);
                // What a viewer held down is let go of when the watch ends.
                self.release_input();
            }
            Op::Keyframe => {
                if let Some(s) = &self.stream {
                    s.request_key();
                }
            }
            Op::Bitrate { kbps } => {
                if let Some(s) = &self.stream {
                    s.set_max(kbps);
                }
            }
            Op::Ack { timestamp_us, need_keyframe } => {
                if let Some(s) = &self.stream {
                    s.ack(timestamp_us, need_keyframe);
                }
            }
            Op::Stats => {
                if let Some(s) = &self.stream {
                    out::event(&s.stats_event());
                }
            }
            Op::Input(input) => {
                if !self.stream.as_ref().is_some_and(|s| !s.finished()) {
                    out::event(&ErrorMessage::event("input is taken only while a screen is being watched"));
                    return;
                }
                if self.injector.is_none() {
                    match SharedInput::connect() {
                        Ok(b) => self.injector = Some(Injector::new(b)),
                        Err(why) => {
                            out::event(&ErrorMessage::event(why));
                            return;
                        }
                    }
                }
                if let Some(inj) = &mut self.injector {
                    if let Err(why) = inj.handle(&input) {
                        out::event(&ErrorMessage::event(why));
                    }
                }
            }
            Op::Clipboard(clip) => {
                if !self.clipboard.as_mut().is_some_and(|c| c.write(&clip)) {
                    out::event(&ErrorMessage::event("the clipboard couldn't be written"));
                }
            }
            Op::ClipboardRead => {
                if let Some(c) = &mut self.clipboard {
                    c.read();
                }
            }
            Op::Shutdown => self.shutdown(),
        }
    }

    /// What was asked of the clipboard and is there now; and, twice a second while a stream runs, whether someone changed it.
    fn look_at_clipboard(&mut self) {
        let Some(c) = &mut self.clipboard else { return };
        if let Some(read) = c.take() {
            out::event(&clip::event(read));
        }
        if self.stream.as_ref().is_some_and(|s| !s.finished()) && self.clipboard_looked.elapsed() >= Duration::from_millis(500) {
            self.clipboard_looked = Instant::now();
            if c.changed() {
                out::event(&Event::ClipboardChanged);
            }
        }
    }

    /// A Wayland desktop: the portal and PipeWire. The engine's restore token comes beside `start`, `ask` and `permissions`.
    fn handle_wayland(&mut self, op: Op, token: Option<String>) {
        let w = &mut self.wayland;
        match op {
            Op::Displays => w.displays(),
            Op::Encoders => out::event(&Event::Encoders(EncoderList::new(encoder::list()))),
            Op::Permissions => w.permissions(token.as_deref()),
            Op::Ask => w.ask(token),
            Op::Start(sop) => w.start(&sop, token),
            Op::Stop => w.stop(),
            Op::Keyframe => w.keyframe(),
            Op::Bitrate { kbps } => w.bitrate(kbps),
            Op::Ack { timestamp_us, need_keyframe } => w.ack(timestamp_us, need_keyframe),
            Op::Stats => w.stats(),
            Op::Input(input) => w.input(&input),
            // Not offered there (`ready`).
            Op::Clipboard(_) | Op::ClipboardRead => {}
            Op::Shutdown => self.shutdown(),
        }
    }

    fn displays(&self) {
        if let Some(line) = self.session.refusal() {
            out::event(&ErrorMessage::event(line));
            out::event(&Event::Displays(DisplayList { displays: Vec::new() }));
            return;
        }
        match x11::connect() {
            Ok((conn, num)) => {
                let displays = x11::monitors(&conn, num).iter().map(|m| m.info()).collect();
                out::event(&Event::Displays(DisplayList { displays }));
            }
            Err(why) => {
                out::event(&ErrorMessage::event(why));
                out::event(&Event::Displays(DisplayList { displays: Vec::new() }));
            }
        }
    }

    fn end_stream(&mut self, reason: StopReason) {
        if let Some(s) = self.stream.take() {
            s.stop(reason);
        }
    }

    fn release_input(&mut self) {
        if let Some(inj) = &mut self.injector {
            inj.release_all();
            inj.backend().release_everything();
        }
    }

    fn shutdown(&mut self) -> ! {
        // Bounded: the engine may be gone and nothing may be coming to kill this process.
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_secs(3));
            unsafe { libc::_exit(0) };
        });
        self.release_input();
        self.end_stream(StopReason::Shutdown);
        self.wayland.shutdown();
        std::process::exit(0);
    }
}
