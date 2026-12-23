//! X11's clipboard for a person who controls this computer from elsewhere: what he pastes is put on it, and what he copies is read from it when the engine
//! asks. Between the two only the X server's word that it has a new owner is looked at, which says nothing of the content.
//!
//! X keeps no copy of its own: whoever copied something gives it to each program that pastes. So what is put on the clipboard is given by a small process of
//! this program (`--copy`), which stays until someone else copies.

use crate::x11;
use moss_screen_core::clip::{Clip, NoClip, CLIP_MAX};
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc::{channel, Receiver, TryRecvError};
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::xfixes::{self, SelectionEventMask};
use x11rb::protocol::xproto::{self, Atom, AtomEnum, ChangeWindowAttributesAux, ConnectionExt as _, CreateWindowAux, EventMask, PropMode, SelectionNotifyEvent, SelectionRequestEvent, WindowClass};
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

x11rb::atom_manager! {
    Atoms: AtomsCookie {
        CLIPBOARD,
        TARGETS,
        TIMESTAMP,
        INCR,
        UTF8_STRING,
        TEXT_UTF8: b"text/plain;charset=utf-8",
        TEXT_PLAIN: b"text/plain",
        URI_LIST: b"text/uri-list",
        PNG: b"image/png",
        MOSS_CLIPBOARD,
    }
}

/// How long the program that copied has to give it.
const READ_WAIT: Duration = Duration::from_secs(3);
/// How long the process that gives a paste has to have it.
const WRITE_WAIT: Duration = Duration::from_secs(2);
/// The most given in one piece; more goes piece by piece (`INCR`).
const PIECE: usize = 256 * 1024;

/// A window of ours that is never shown: X gives and takes the clipboard only through one.
struct Board {
    conn: RustConnection,
    window: u32,
    atoms: Atoms,
}

impl Board {
    fn open() -> Option<Board> {
        let (conn, num) = x11::connect().ok()?;
        let root = conn.setup().roots[num].root;
        let atoms = Atoms::new(&conn).ok()?.reply().ok()?;
        let window = conn.generate_id().ok()?;
        conn.create_window(0, window, root, 0, 0, 1, 1, 0, WindowClass::INPUT_OUTPUT, 0, &CreateWindowAux::new().event_mask(EventMask::PROPERTY_CHANGE)).ok()?.check().ok()?;
        Some(Board { conn, window, atoms })
    }

    fn event_until(&self, until: Instant) -> Option<Event> {
        loop {
            match self.conn.poll_for_event() {
                Ok(Some(e)) => return Some(e),
                Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(4)),
                _ => return None,
            }
        }
    }

    /// Our property's type and bytes, taken away with the reading.
    fn take_property(&self) -> Result<(Atom, Vec<u8>), NoClip> {
        let r = self.conn.get_property(true, self.window, self.atoms.MOSS_CLIPBOARD, AtomEnum::ANY, 0, (CLIP_MAX / 4 + 1) as u32).ok().and_then(|c| c.reply().ok()).ok_or(NoClip::Empty)?;
        if r.bytes_after > 0 || r.value.len() > CLIP_MAX {
            return Err(NoClip::Large);
        }
        Ok((r.type_, r.value))
    }

    /// What was copied, as `target`.
    fn convert(&self, target: Atom, until: Instant) -> Result<Vec<u8>, NoClip> {
        let a = &self.atoms;
        self.conn.delete_property(self.window, a.MOSS_CLIPBOARD).map_err(|_| NoClip::Empty)?;
        self.conn.convert_selection(self.window, a.CLIPBOARD, target, a.MOSS_CLIPBOARD, x11rb::CURRENT_TIME).map_err(|_| NoClip::Empty)?;
        self.conn.flush().map_err(|_| NoClip::Empty)?;
        loop {
            match self.event_until(until).ok_or(NoClip::Empty)? {
                Event::SelectionNotify(e) if e.target == target => {
                    if e.property == x11rb::NONE {
                        return Err(NoClip::Empty);
                    }
                    break;
                }
                _ => {}
            }
        }
        let (kind, value) = self.take_property()?;
        if kind != a.INCR {
            return Ok(value);
        }
        // Piece by piece: each comes once the one before was taken, and an empty one is the end.
        let mut all = Vec::new();
        self.conn.flush().map_err(|_| NoClip::Empty)?;
        loop {
            match self.event_until(until).ok_or(NoClip::Empty)? {
                Event::PropertyNotify(e) if e.atom == a.MOSS_CLIPBOARD && e.state == xproto::Property::NEW_VALUE => {
                    let (_, piece) = self.take_property()?;
                    self.conn.flush().map_err(|_| NoClip::Empty)?;
                    if piece.is_empty() {
                        return Ok(all);
                    }
                    all.extend_from_slice(&piece);
                    if all.len() > CLIP_MAX {
                        return Err(NoClip::Large);
                    }
                }
                _ => {}
            }
        }
    }
}

/// What a clipboard that offers `targets` gives: files are not copied; text comes before a picture of it.
fn wanted(targets: &[Atom], a: &Atoms) -> Result<(&'static str, Atom), NoClip> {
    if targets.contains(&a.URI_LIST) {
        return Err(NoClip::Files);
    }
    [("text", a.UTF8_STRING), ("text", a.TEXT_UTF8), ("png", a.PNG)].into_iter().find(|(_, t)| targets.contains(t)).ok_or(NoClip::Empty)
}

fn read() -> Result<Clip, NoClip> {
    let until = Instant::now() + READ_WAIT;
    let board = Board::open().ok_or(NoClip::Empty)?;
    let targets: Vec<Atom> = board.convert(board.atoms.TARGETS, until)?.as_chunks::<4>().0.iter().map(|b| u32::from_ne_bytes(*b)).collect();
    let (kind, target) = wanted(&targets, &board.atoms)?;
    Clip::of(kind, board.convert(target, until)?).ok_or(NoClip::Empty)
}

pub struct Clipboard {
    /// Hears of each new owner of the clipboard. None where there is no X server to ask.
    watch: Option<Board>,
    /// The one reading under way: it asks the program that copied, which may take its time.
    reading: Option<Receiver<Result<Clip, NoClip>>>,
}

impl Clipboard {
    pub fn new() -> Clipboard {
        Clipboard { watch: Self::watch(), reading: None }
    }

    fn watch() -> Option<Board> {
        let b = Board::open()?;
        xfixes::query_version(&b.conn, 5, 0).ok()?.reply().ok()?;
        xfixes::select_selection_input(&b.conn, b.window, b.atoms.CLIPBOARD, SelectionEventMask::SET_SELECTION_OWNER).ok()?.check().ok()?;
        Some(b)
    }

    /// Whether someone else changed it since the last look.
    pub fn changed(&mut self) -> bool {
        let Some(b) = &self.watch else { return false };
        // The answer comes after whatever the server had to say before it.
        if b.conn.get_input_focus().ok().and_then(|c| c.reply().ok()).is_none() {
            self.watch = None;
            return false;
        }
        let mut changed = false;
        while let Ok(Some(e)) = b.conn.poll_for_event() {
            changed |= matches!(e, Event::XfixesSelectionNotify(n) if n.owner != x11rb::NONE);
        }
        changed
    }

    /// Puts `clip` on it, through a process that gives it. What is there then is not a change of someone else's.
    pub fn write(&mut self, clip: &Clip) -> bool {
        let ok = give(clip);
        self.changed();
        ok
    }

    /// Begins a reading; `take` gives its answer. While one is under way a further one starts nothing.
    pub fn read(&mut self) {
        if self.reading.is_none() {
            let (tx, rx) = channel();
            std::thread::spawn(move || tx.send(read()));
            self.reading = Some(rx);
        }
    }

    pub fn take(&mut self) -> Option<Result<Clip, NoClip>> {
        let answer = match self.reading.as_ref()?.try_recv() {
            Ok(r) => r,
            Err(TryRecvError::Empty) => return None,
            Err(TryRecvError::Disconnected) => Err(NoClip::Empty),
        };
        self.reading = None;
        Some(answer)
    }
}

impl Default for Clipboard {
    fn default() -> Self {
        Self::new()
    }
}

fn give(clip: &Clip) -> bool {
    let Ok(exe) = std::env::current_exe() else { return false };
    let Ok(mut p) = Command::new(exe).args(["--copy", clip.kind()]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else { return false };
    let sent = p.stdin.take().is_some_and(|mut i| i.write_all(clip.bytes()).is_ok());
    let until = Instant::now() + WRITE_WAIT;
    while sent && Instant::now() < until {
        match p.try_wait() {
            Ok(Some(s)) => return s.success(),
            Ok(None) => std::thread::sleep(Duration::from_millis(4)),
            Err(_) => break,
        }
    }
    let _ = p.kill();
    let _ = p.wait();
    false
}

/// `moss-screen --copy text|png`: what comes on the input goes on the clipboard. The process that was started ends at once; one it leaves behind gives what
/// was copied until someone else copies.
pub fn copy_input(kind: &str) -> i32 {
    let mut data = Vec::new();
    if std::io::stdin().take(CLIP_MAX as u64 + 1).read_to_end(&mut data).is_err() {
        return 1;
    }
    let Some(clip) = Clip::of(kind, data) else { return 1 };
    let mut pipe = [0 as libc::c_int; 2];
    // One thread runs here, so the copy of this process may go on working.
    match unsafe { if libc::pipe(pipe.as_mut_ptr()) != 0 { -1 } else { libc::fork() } } {
        -1 => 1,
        0 => {
            unsafe {
                libc::setsid();
                libc::close(pipe[0]);
                let null = libc::open(c"/dev/null".as_ptr(), libc::O_RDWR);
                for fd in 0..3 {
                    libc::dup2(null, fd);
                }
            }
            let _ = hold(&clip, || unsafe {
                libc::write(pipe[1], [1u8].as_ptr().cast(), 1);
                libc::close(pipe[1]);
            });
            unsafe { libc::_exit(0) }
        }
        _ => {
            let mut said = [0u8; 1];
            unsafe { libc::close(pipe[1]) };
            i32::from(unsafe { libc::read(pipe[0], said.as_mut_ptr().cast(), 1) } != 1)
        }
    }
}

/// One program taking what is too much for one piece.
struct Going {
    to: u32,
    property: Atom,
    kind: Atom,
    at: usize,
}

/// Has the clipboard and gives `clip` to whoever asks, until someone else has it. `has` is called once it is ours.
fn hold(clip: &Clip, has: impl FnOnce()) -> Option<()> {
    let b = Board::open()?;
    let a = &b.atoms;
    // The server's own time of the taking, which programs may ask for: an empty change of a property carries it.
    b.conn.change_property8(PropMode::APPEND, b.window, a.MOSS_CLIPBOARD, AtomEnum::STRING, &[]).ok()?;
    b.conn.flush().ok()?;
    let until = Instant::now() + WRITE_WAIT;
    let time = loop {
        if let Event::PropertyNotify(e) = b.event_until(until)? {
            break e.time;
        }
    };
    b.conn.set_selection_owner(b.window, a.CLIPBOARD, time).ok()?.check().ok()?;
    if b.conn.get_selection_owner(a.CLIPBOARD).ok()?.reply().ok()?.owner != b.window {
        return None;
    }
    has();
    let kinds: Vec<Atom> = match clip {
        Clip::Text(_) => vec![a.UTF8_STRING, a.TEXT_UTF8, a.TEXT_PLAIN],
        Clip::Png(_) => vec![a.PNG],
    };
    let mut going: Vec<Going> = Vec::new();
    loop {
        match b.conn.wait_for_event().ok()? {
            Event::SelectionRequest(r) => answer(&b, clip, &kinds, time, &r, &mut going)?,
            Event::PropertyNotify(e) if e.state == xproto::Property::DELETE => {
                if let Some(i) = going.iter().position(|g| g.to == e.window && g.property == e.atom) {
                    let g = &mut going[i];
                    let piece = &clip.bytes()[g.at..(g.at + PIECE).min(clip.bytes().len())];
                    b.conn.change_property8(PropMode::REPLACE, g.to, g.property, g.kind, piece).ok()?;
                    g.at += piece.len();
                    if piece.is_empty() {
                        going.remove(i);
                    }
                    b.conn.flush().ok()?;
                }
            }
            Event::SelectionClear(_) => return Some(()),
            _ => {}
        }
    }
}

fn answer(b: &Board, clip: &Clip, kinds: &[Atom], time: u32, r: &SelectionRequestEvent, going: &mut Vec<Going>) -> Option<()> {
    let a = &b.atoms;
    // An old program names no property; the target's name is then the one.
    let property = if r.property == x11rb::NONE { r.target } else { r.property };
    let mut given = property;
    if r.target == a.TARGETS {
        let all: Vec<Atom> = [a.TARGETS, a.TIMESTAMP].into_iter().chain(kinds.iter().copied()).collect();
        b.conn.change_property32(PropMode::REPLACE, r.requestor, property, AtomEnum::ATOM, &all).ok()?;
    } else if r.target == a.TIMESTAMP {
        b.conn.change_property32(PropMode::REPLACE, r.requestor, property, AtomEnum::INTEGER, &[time]).ok()?;
    } else if kinds.contains(&r.target) {
        if clip.bytes().len() <= PIECE {
            b.conn.change_property8(PropMode::REPLACE, r.requestor, property, r.target, clip.bytes()).ok()?;
        } else {
            b.conn.change_window_attributes(r.requestor, &ChangeWindowAttributesAux::new().event_mask(EventMask::PROPERTY_CHANGE)).ok()?;
            b.conn.change_property32(PropMode::REPLACE, r.requestor, property, a.INCR, &[clip.bytes().len() as u32]).ok()?;
            going.retain(|g| g.to != r.requestor || g.property != property);
            going.push(Going { to: r.requestor, property, kind: r.target, at: 0 });
        }
    } else {
        given = x11rb::NONE;
    }
    let notify = SelectionNotifyEvent { response_type: xproto::SELECTION_NOTIFY_EVENT, sequence: 0, time: r.time, requestor: r.requestor, selection: r.selection, target: r.target, property: given };
    b.conn.send_event(false, r.requestor, EventMask::NO_EVENT, notify).ok()?;
    b.conn.flush().ok()
}
