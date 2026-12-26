//! The display kept on while someone watches or a bot works on the screen, and whether the session is locked. X11 alone lets a program do the first; on
//! Wayland a display that went off comes on with the person's own input.

use crate::session::Session;
use crate::x11;
use moss_screen_core::awake::Place;
use std::time::{Duration, Instant};
use x11rb::protocol::dpms::{self, DPMSMode};
use x11rb::rust_connection::RustConnection;

/// The display is turned on, and the X server's own screen saver and power saving wait while this connection (the watch's) is open. A server
/// without the extensions goes on as it is, and a desktop that keeps its own idle clock may still lock.
pub fn keep_awake(conn: &RustConnection) {
    use x11rb::protocol::{dpms, screensaver};
    use x11rb::protocol::xproto::{ConnectionExt as _, ScreenSaver};
    let _ = conn.force_screen_saver(ScreenSaver::RESET).map(|c| c.ignore_error());
    if matches!(dpms::info(conn).map(|c| c.reply()), Ok(Ok(i)) if i.state) {
        let _ = dpms::force_level(conn, dpms::DPMSMode::ON).map(|c| c.ignore_error());
    }
    if let Ok(Ok(_)) = screensaver::query_version(conn, 1, 1).map(|c| c.reply()) {
        let _ = screensaver::suspend(conn, 1).map(|c| c.ignore_error());
    }
}

/// Whether the display is on; one without power saving always is.
fn is_on(conn: &RustConnection) -> bool {
    !matches!(dpms::info(conn).map(|c| c.reply()), Ok(Ok(i)) if i.state && i.power_level != DPMSMode::ON)
}

/// The person's desktop, for `moss-screen --awake`.
pub struct Desktop {
    session: Session,
    /// Held: the X server's own clocks wait while it is open.
    conn: Option<RustConnection>,
}

impl Desktop {
    pub fn new(session: Session) -> Self {
        Desktop { session, conn: None }
    }
}

impl Place for Desktop {
    fn wake(&mut self) -> bool {
        match self.session {
            Session::NoDesktop => return false,
            Session::Wayland => return true,
            Session::X11 => {}
        }
        if self.conn.is_none() {
            self.conn = x11::connect().ok().map(|(c, _)| c);
        }
        let Some(conn) = &self.conn else { return false };
        keep_awake(conn);
        let end = Instant::now() + Duration::from_secs(4);
        while !is_on(conn) {
            if Instant::now() >= end {
                return false;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        true
    }

    fn locked(&mut self) -> bool {
        locked_hint().unwrap_or(false)
    }

    fn hold(&mut self, on: bool) {
        // `wake` took it; closing the connection gives it back.
        if !on {
            self.conn = None;
        }
    }
}

/// What the desktop tells logind of its lock (GNOME, KDE and Cinnamon do; a lock screen that doesn't is not seen as one). The engine is a service of the
/// user and in no session itself, so it is the user's session with the display that is asked.
fn locked_hint() -> Option<bool> {
    let bus = zbus::blocking::Connection::system().ok()?;
    let user = zbus::blocking::Proxy::new(&bus, "org.freedesktop.login1", "/org/freedesktop/login1/user/self", "org.freedesktop.login1.User").ok()?;
    let (_, path): (String, zvariant::OwnedObjectPath) = user.get_property("Display").ok()?;
    let session = zbus::blocking::Proxy::new(&bus, "org.freedesktop.login1", path, "org.freedesktop.login1.Session").ok()?;
    session.get_property("LockedHint").ok()
}
