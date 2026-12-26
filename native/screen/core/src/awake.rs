//! `moss-screen --awake`: the display on for as long as a bot or an agent works on the screen here. The engine starts it, and it ends with its
//! input. It looks once at its start and at each line on its input, and answers with one line:
//!   {"ev":"screen","awake":true,"locked":false}    awake: there is a display and it is on; it stays on until the end
//!   {"ev":"screen","awake":true,"locked":true}     only the person can unlock it; `{"ev":"unlocked"}` follows once they did
//! It takes no picture and presses nothing in any program.

use std::io::{BufRead, Write};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::time::Duration;

/// How often a locked screen is looked at again.
const LOCK_EVERY: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Look {
    pub awake: bool,
    pub locked: bool,
}

pub trait Place {
    /// Wakes the display when it is off and waits for it. Whether it is on.
    fn wake(&mut self) -> bool;
    fn locked(&mut self) -> bool;
    /// Holds the display on, or lets it go.
    fn hold(&mut self, on: bool);
}

/// The display first, and only then whether the screen is locked.
pub fn look(place: &mut impl Place) -> Look {
    let awake = place.wake();
    let locked = awake && place.locked();
    place.hold(awake && !locked);
    Look { awake, locked }
}

fn line(l: Look) -> String {
    format!("{{\"ev\":\"screen\",\"awake\":{},\"locked\":{}}}\n", l.awake, l.locked)
}

/// Runs until `input` ends, on this thread alone (Windows ties the hold to it).
pub fn run(mut place: impl Place, input: impl BufRead + Send + 'static, mut out: impl Write) {
    let (tx, rx) = channel::<()>();
    std::thread::spawn(move || {
        for l in input.lines() {
            if l.is_err() || tx.send(()).is_err() {
                break;
            }
        }
    });
    let mut say = |s: &str| out.write_all(s.as_bytes()).and_then(|()| out.flush()).is_ok();
    let mut found = look(&mut place);
    if !say(&line(found)) {
        return;
    }
    loop {
        let asked = if found.locked { rx.recv_timeout(LOCK_EVERY) } else { rx.recv().map_err(|_| RecvTimeoutError::Disconnected) };
        match asked {
            Ok(()) => {
                found = look(&mut place);
                if !say(&line(found)) {
                    return;
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if place.locked() {
                    continue;
                }
                found.locked = false;
                if !say("{\"ev\":\"unlocked\"}\n") {
                    return;
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Cursor};
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct Fake {
        said: Arc<Mutex<Vec<&'static str>>>,
        on: bool,
        wakes: bool,
        locked: bool,
    }
    impl Place for Fake {
        fn wake(&mut self) -> bool {
            self.said.lock().unwrap().push("wake");
            self.on = self.on || self.wakes;
            self.on
        }
        fn locked(&mut self) -> bool {
            self.said.lock().unwrap().push("locked?");
            self.locked
        }
        fn hold(&mut self, on: bool) {
            self.said.lock().unwrap().push(if on { "hold" } else { "let go" });
        }
    }

    #[test]
    fn the_display_is_woken_first_and_only_then_asked_whether_it_is_locked() {
        let mut p = Fake { wakes: true, ..Fake::default() };
        assert_eq!(look(&mut p), Look { awake: true, locked: false });
        assert_eq!(*p.said.lock().unwrap(), ["wake", "locked?", "hold"]);
    }

    #[test]
    fn a_locked_screen_is_said_and_its_display_let_go() {
        let mut p = Fake { wakes: true, locked: true, ..Fake::default() };
        assert_eq!(look(&mut p), Look { awake: true, locked: true });
        assert_eq!(p.said.lock().unwrap().last(), Some(&"let go"));
    }

    #[test]
    fn it_looks_at_its_start_and_at_each_line_and_ends_with_its_input() {
        let mut out = Vec::new();
        run(Fake { wakes: true, ..Fake::default() }, BufReader::new(Cursor::new("look\nlook\n")), &mut out);
        assert_eq!(String::from_utf8(out).unwrap(), "{\"ev\":\"screen\",\"awake\":true,\"locked\":false}\n".repeat(3));
    }

    #[test]
    fn a_computer_with_no_display_is_said_so_and_not_locked() {
        let mut p = Fake { locked: true, ..Fake::default() };
        assert_eq!(look(&mut p), Look { awake: false, locked: false });
    }
}
