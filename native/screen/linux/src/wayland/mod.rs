//! Watching and driving a Wayland desktop: the xdg-desktop-portal (ScreenCast, and RemoteDesktop where the desktop has it) and
//! PipeWire. The desktop's own dialog is the person's click at that computer; the engine keeps the portal's restore token so that,
//! where the desktop keeps the choice, it is asked once.

pub mod input;
pub mod lines;
pub mod pipewire;
pub mod pod;
pub mod portal;
pub mod stream;

use crate::out;
use input::PortalInput;
use moss_screen_core::control::StartOp;
use moss_screen_core::events::{DisplayInfo, DisplayList, ErrorMessage, Event, Permissions, RestoreToken, StopReason};
use moss_screen_core::input::{Injector, Input};
use portal::{Fail, Portal};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use stream::WlHandle;

/// The size the one display is listed at before any stream said its own.
pub const DEFAULT_SIZE: (u32, u32) = (1920, 1080);

/// The grants as a Wayland desktop has them: watching needs a kept choice (a restore token the engine holds) and a ScreenCast portal;
/// control needs that and the RemoteDesktop portal.
pub fn grants(token_held: bool, screencast: bool, remote: bool) -> (bool, bool) {
    (token_held && screencast, token_held && screencast && remote)
}

/// The one display a Wayland desktop lists: the portal's dialog picks the monitor, so the helper lists the stream it watches (its size
/// once a stream said it, else `DEFAULT_SIZE`), at the origin.
pub fn display(size: Option<(u32, u32)>) -> DisplayInfo {
    let (w, h) = size.unwrap_or(DEFAULT_SIZE);
    DisplayInfo { id: 0, x: 0.0, y: 0.0, width: f64::from(w), height: f64::from(h), pixel_width: w, pixel_height: h, scale: 1.0, main: true }
}

#[derive(Default)]
pub struct Wayland {
    stream: Option<WlHandle>,
    injector: Option<Injector<PortalInput>>,
    last_size: Arc<Mutex<Option<(u32, u32)>>>,
    /// The size the last `displays` listed, which a watch's input and cursor are scaled to.
    announced: (u32, u32),
    said_no_control: bool,
    asking: Arc<AtomicBool>,
}

impl Wayland {
    pub fn new() -> Wayland {
        Wayland { announced: DEFAULT_SIZE, ..Wayland::default() }
    }

    pub fn displays(&mut self) {
        let size = *self.last_size.lock().unwrap_or_else(|e| e.into_inner());
        let d = display(size);
        self.announced = (d.pixel_width, d.pixel_height);
        out::event(&Event::Displays(DisplayList { displays: vec![d] }));
    }

    /// Reads only: which portals there are, and whether the engine holds a token. Never raises the dialog.
    pub fn permissions(&self, token: Option<&str>) {
        let (sc, rd) = match Portal::connect() {
            Ok(p) => (p.version(portal::SCREENCAST).is_some(), p.version(portal::REMOTE).is_some()),
            Err(_) => (false, false),
        };
        let (s, a) = grants(token.is_some(), sc, rd);
        out::event(&Permissions::event(s, a));
    }

    /// Raises the desktop's own dialog ahead of a watch (only ever for a person's press of Allow… in Settings): a session is started and
    /// closed again; the new restore token goes to the engine, then the answer. Runs on its own thread; one at a time.
    pub fn ask(&self, token: Option<String>) {
        if self.asking.swap(true, Ordering::SeqCst) {
            return;
        }
        let asking = self.asking.clone();
        let held = token.is_some();
        let spawned = std::thread::Builder::new().name("moss-screen-ask".into()).spawn(move || {
            let cancel = AtomicBool::new(false);
            let answer = match Portal::connect() {
                Err(why) => {
                    out::event(&ErrorMessage::event(why));
                    (false, false)
                }
                Ok(mut p) => {
                    let mut quiet = || {};
                    match p.open(token.as_deref(), &cancel, &mut quiet) {
                        Ok(o) => {
                            stream::diag(&format!("ask app_id_route={} remote={} restore_token_new={}", o.route.name(), o.remote, o.restore_token.is_some()));
                            let held = o.restore_token.is_some() || token.is_some();
                            if let Some(t) = &o.restore_token {
                                out::event(&RestoreToken::event(t.clone()));
                            }
                            p.close(&o.session);
                            drop(o.fd);
                            grants(held, true, o.remote)
                        }
                        Err(f) => {
                            if f != Fail::Cancelled {
                                out::event(&ErrorMessage::event(f.line()));
                            }
                            grants(token.is_some(), p.version(portal::SCREENCAST).is_some(), p.version(portal::REMOTE).is_some())
                        }
                    }
                }
            };
            out::event(&Permissions::event(answer.0, answer.1));
            asking.store(false, Ordering::SeqCst);
        });
        if spawned.is_err() {
            self.asking.store(false, Ordering::SeqCst);
            out::event(&Permissions::event(held, false));
        }
    }

    pub fn start(&mut self, op: &StartOp, token: Option<String>) {
        self.end(StopReason::Restarted);
        self.said_no_control = false;
        self.stream = Some(stream::start(op, token, self.announced, self.last_size.clone()));
    }

    pub fn stop(&mut self) {
        self.end(StopReason::Requested);
        self.release_input();
    }

    fn end(&mut self, reason: StopReason) {
        if let Some(s) = self.stream.take() {
            s.stop(reason);
        }
        // The input backend belongs to the watch it was made for.
        self.injector = None;
    }

    pub fn keyframe(&self) {
        if let Some(s) = &self.stream {
            s.request_key();
        }
    }

    pub fn bitrate(&self, kbps: u32) {
        if let Some(s) = &self.stream {
            s.set_max(kbps);
        }
    }

    pub fn ack(&self, timestamp_us: i64, need_keyframe: bool) {
        if let Some(s) = &self.stream {
            s.ack(timestamp_us, need_keyframe);
        }
    }

    pub fn stats(&self) {
        if let Some(s) = &self.stream {
            out::event(&s.stats_event());
        }
    }

    pub fn input(&mut self, input: &Input) {
        let Some(s) = self.stream.as_ref().filter(|s| !s.finished()) else {
            out::event(&ErrorMessage::event(lines::INPUT_NOT_WATCHING));
            return;
        };
        let (started, has_remote) = {
            let g = s.link.lock().unwrap_or_else(|e| e.into_inner());
            (g.started, g.remote.is_some())
        };
        if !started {
            // The desktop's dialog may still be up: whether control will be offered isn't known yet, and the waiting line was said.
            return;
        }
        if !has_remote {
            // A ScreenCast-only desktop (or one where the person allowed no input device): said once a watch, on the control stream.
            if !self.said_no_control {
                self.said_no_control = true;
                out::event(&moss_screen_core::events::Notice::event(lines::NO_CONTROL));
            }
            return;
        }
        let link = s.link.clone();
        let announced = self.announced;
        let inj = self.injector.get_or_insert_with(|| Injector::new(PortalInput::new(link, announced)));
        if let Err(why) = inj.handle(input) {
            out::event(&ErrorMessage::event(why));
        }
    }

    pub fn release_input(&mut self) {
        if let Some(inj) = &mut self.injector {
            inj.release_all();
            inj.backend_mut().release_everything();
        }
    }

    pub fn shutdown(&mut self) {
        self.release_input();
        self.end(StopReason::Shutdown);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_grants_on_wayland() {
        assert_eq!(grants(false, true, true), (false, false), "no kept choice yet: nothing is allowed, and the first watch asks");
        assert_eq!(grants(true, true, true), (true, true));
        assert_eq!(grants(true, true, false), (true, false), "wlroots: watching only");
        assert_eq!(grants(true, false, true), (false, false), "no ScreenCast portal");
    }

    #[test]
    fn the_one_listed_display() {
        let d = display(None);
        assert_eq!((d.id, d.pixel_width, d.pixel_height, d.main, d.x, d.y), (0, 1920, 1080, true, 0.0, 0.0));
        let e = display(Some((2560, 1440)));
        assert_eq!((e.width, e.height, e.scale), (2560.0, 1440.0, 1.0));
    }
}
