//! Which desktop this process was started for, from the session variables the engine hands it.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Session {
    /// An X11 session: `DISPLAY` is set and the session is not Wayland.
    X11,
    /// A Wayland desktop (or XWayland of one): refused in this version, never captured through XWayland.
    Wayland,
    /// No display at all.
    NoDesktop,
}

pub const WAYLAND_LINE: &str = "watching a Wayland desktop isn't in this version yet";
pub const NO_DESKTOP_LINE: &str = "no one is signed in to a desktop on this computer";

/// `get` reads one environment variable (an empty value counts as unset).
pub fn detect(get: impl Fn(&str) -> Option<String>) -> Session {
    let set = |k: &str| get(k).filter(|v| !v.is_empty());
    if set("XDG_SESSION_TYPE").is_some_and(|t| t.eq_ignore_ascii_case("wayland")) {
        return Session::Wayland;
    }
    if set("DISPLAY").is_some() {
        Session::X11
    } else if set("WAYLAND_DISPLAY").is_some() {
        Session::Wayland
    } else {
        Session::NoDesktop
    }
}

impl Session {
    /// The plain line a watch is refused with, when it is refused.
    pub fn refusal(self) -> Option<&'static str> {
        match self {
            Session::X11 => None,
            Session::Wayland => Some(WAYLAND_LINE),
            Session::NoDesktop => Some(NO_DESKTOP_LINE),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let v: Vec<(String, String)> = pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        move |k| v.iter().find(|(a, _)| a == k).map(|(_, b)| b.clone())
    }

    #[test]
    fn an_x11_session() {
        assert_eq!(detect(env(&[("DISPLAY", ":0"), ("XDG_SESSION_TYPE", "x11")])), Session::X11);
        assert_eq!(detect(env(&[("DISPLAY", ":99")])), Session::X11);
    }

    #[test]
    fn wayland_is_refused_even_with_xwayland() {
        assert_eq!(detect(env(&[("XDG_SESSION_TYPE", "wayland")])), Session::Wayland);
        assert_eq!(detect(env(&[("XDG_SESSION_TYPE", "Wayland"), ("DISPLAY", ":0")])), Session::Wayland);
        assert_eq!(detect(env(&[("WAYLAND_DISPLAY", "wayland-0")])), Session::Wayland);
    }

    #[test]
    fn wayland_display_with_an_x_session_is_x11() {
        assert_eq!(detect(env(&[("WAYLAND_DISPLAY", "wayland-0"), ("DISPLAY", ":0"), ("XDG_SESSION_TYPE", "x11")])), Session::X11);
    }

    #[test]
    fn no_display_at_all() {
        assert_eq!(detect(env(&[])), Session::NoDesktop);
        assert_eq!(detect(env(&[("DISPLAY", ""), ("XDG_SESSION_TYPE", "tty")])), Session::NoDesktop);
        assert_eq!(Session::NoDesktop.refusal(), Some(NO_DESKTOP_LINE));
        assert_eq!(Session::X11.refusal(), None);
    }
}
