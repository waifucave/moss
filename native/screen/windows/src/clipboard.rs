//! This computer's clipboard for a person who controls it from elsewhere: what he pastes is put on it, and what he copies is read from it when the engine
//! asks. Between the two only Windows's counter of changes is looked at, which says nothing of the content.

use moss_screen_core::clip::{Clip, NoClip, CLIP_MAX};
use moss_screen_core::pictures::{png_decode, png_encode, Image, PixelFormat};
use std::ffi::c_void;
use std::mem::size_of;
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;
use windows::core::w;
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND};
use windows::Win32::Graphics::Gdi::{GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::{CF_BITMAP, CF_DIBV5, CF_HDROP, CF_UNICODETEXT};
use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, HWND_MESSAGE, WINDOW_EX_STYLE, WINDOW_STYLE};

/// How long a paste may take before the input after it goes on: a program that hangs with the clipboard open would hold it for ever.
const WRITE_WAIT: Duration = Duration::from_secs(1);

pub struct Clipboard {
    seen: u32,
    /// The one reading under way: it asks the program that copied, which may take its time, so it has a thread of its own.
    reading: Option<Receiver<Result<Clip, NoClip>>>,
}

impl Default for Clipboard {
    fn default() -> Self {
        Clipboard { seen: sequence(), reading: None }
    }
}

fn sequence() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

impl Clipboard {
    /// Whether someone else changed it since the last look.
    pub fn changed(&mut self) -> bool {
        let now = sequence();
        let changed = now != self.seen;
        self.seen = now;
        changed
    }

    /// Puts `clip` on it. What is there then is not a change of someone else's.
    pub fn write(&mut self, clip: Clip) -> bool {
        let (tx, rx) = channel();
        std::thread::spawn(move || tx.send(write(&clip)));
        let ok = rx.recv_timeout(WRITE_WAIT).unwrap_or(false);
        self.seen = sequence();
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
            Err(std::sync::mpsc::TryRecvError::Empty) => return None,
            Err(std::sync::mpsc::TryRecvError::Disconnected) => Err(NoClip::Empty),
        };
        self.reading = None;
        Some(answer)
    }
}

/// The clipboard, open until it is dropped. Another program may have it for a moment.
struct Open;

impl Open {
    fn new(owner: Option<HWND>) -> Option<Open> {
        for _ in 0..20 {
            if unsafe { OpenClipboard(owner) }.is_ok() {
                return Some(Open);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        None
    }

    fn has(&self, format: u32) -> bool {
        unsafe { IsClipboardFormatAvailable(format) }.is_ok()
    }

    /// A format's bytes, `most` at most.
    fn bytes(&self, format: u32, most: usize) -> Result<Vec<u8>, NoClip> {
        unsafe {
            let h = HGLOBAL(GetClipboardData(format).map_err(|_| NoClip::Empty)?.0);
            let n = GlobalSize(h);
            if n > most {
                return Err(NoClip::Large);
            }
            let p = GlobalLock(h) as *const u8;
            if p.is_null() {
                return Err(NoClip::Empty);
            }
            let out = std::slice::from_raw_parts(p, n).to_vec();
            let _ = GlobalUnlock(h);
            Ok(out)
        }
    }

    /// Windows makes a bitmap of whatever picture was copied.
    fn picture(&self) -> Option<Vec<u8>> {
        unsafe {
            let bitmap = HBITMAP(GetClipboardData(u32::from(CF_BITMAP.0)).ok()?.0);
            let mut b = BITMAP::default();
            if GetObjectW(HGDIOBJ(bitmap.0), size_of::<BITMAP>() as i32, Some((&raw mut b).cast::<c_void>())) == 0 || b.bmWidth <= 0 || b.bmHeight <= 0 {
                return None;
            }
            let (width, height) = (b.bmWidth, b.bmHeight);
            let mut pixels = vec![0u8; width as usize * height as usize * 4];
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: width, biHeight: -height, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
                ..Default::default()
            };
            let dc = GetDC(None);
            let rows = GetDIBits(dc, bitmap, 0, height as u32, Some(pixels.as_mut_ptr().cast::<c_void>()), &mut info, DIB_RGB_COLORS);
            ReleaseDC(None, dc);
            if rows != height {
                return None;
            }
            // A bitmap has no transparency; what stands in its fourth byte is anything.
            pixels.chunks_exact_mut(4).for_each(|p| p[3] = 255);
            png_encode(&Image::tight(width as u32, height as u32, PixelFormat::Bgra, &pixels)).ok()
        }
    }
}

impl Drop for Open {
    fn drop(&mut self) {
        let _ = unsafe { CloseClipboard() };
    }
}

/// The name programs that keep a picture's transparency use for it.
fn png_format() -> u32 {
    unsafe { RegisterClipboardFormatW(w!("PNG")) }
}

fn read() -> Result<Clip, NoClip> {
    let board = Open::new(None).ok_or(NoClip::Empty)?;
    if board.has(u32::from(CF_HDROP.0)) {
        return Err(NoClip::Files);
    }
    if board.has(u32::from(CF_UNICODETEXT.0)) {
        let t = text_of(&board.bytes(u32::from(CF_UNICODETEXT.0), CLIP_MAX * 2 + 2)?);
        if !t.is_empty() {
            return Ok(Clip::Text(t));
        }
    }
    let png = png_format();
    if board.has(png) {
        if let Some(c) = Clip::of("png", board.bytes(png, CLIP_MAX)?) {
            return Ok(c);
        }
    }
    if board.has(u32::from(CF_BITMAP.0)) {
        return board.picture().map(Clip::Png).ok_or(NoClip::Empty);
    }
    Err(NoClip::Empty)
}

/// UTF-16 up to its end mark, with other systems' line ends.
fn text_of(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).take_while(|u| *u != 0).collect();
    String::from_utf16_lossy(&units).replace("\r\n", "\n")
}

/// Text as Windows keeps it: UTF-16 with its end mark and Windows's line ends.
fn text_to(text: &str) -> Vec<u8> {
    text.replace("\r\n", "\n").replace('\n', "\r\n").encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect()
}

/// A picture as a `CF_DIBV5`: its header (124 bytes, sRGB, with alpha), then the rows from the lowest up. Windows makes the older bitmap formats from it.
fn dib_of(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(124 + rgba.len());
    let long = |out: &mut Vec<u8>, v: u32| out.extend_from_slice(&v.to_le_bytes());
    for v in [124, width, height] {
        long(&mut out, v);
    }
    out.extend_from_slice(&[1, 0, 32, 0]);
    // BI_BITFIELDS, the size, no resolution, no palette, then the masks of red, green, blue and alpha, and "sRGB".
    for v in [3, rgba.len() as u32, 0, 0, 0, 0, 0x00ff_0000, 0x0000_ff00, 0x0000_00ff, 0xff00_0000, 0x7352_4742] {
        long(&mut out, v);
    }
    out.resize(124, 0);
    // The rendering intent: a picture.
    out[108] = 4;
    for row in rgba.chunks_exact(width as usize * 4).rev() {
        for p in row.chunks_exact(4) {
            out.extend_from_slice(&[p[2], p[1], p[0], p[3]]);
        }
    }
    out
}

fn put(format: u32, bytes: &[u8]) -> bool {
    unsafe {
        let Ok(h) = GlobalAlloc(GMEM_MOVEABLE, bytes.len()) else { return false };
        let p = GlobalLock(h) as *mut u8;
        if p.is_null() {
            let _ = GlobalFree(Some(h));
            return false;
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), p, bytes.len());
        let _ = GlobalUnlock(h);
        // Windows has it from here on, unless it refuses it.
        if SetClipboardData(format, Some(HANDLE(h.0))).is_err() {
            let _ = GlobalFree(Some(h));
            return false;
        }
        true
    }
}

/// Puts `clip` on the clipboard; it stays there when this program ends.
pub fn write(clip: &Clip) -> bool {
    let formats: Vec<(u32, Vec<u8>)> = match clip {
        Clip::Text(t) => vec![(u32::from(CF_UNICODETEXT.0), text_to(t))],
        Clip::Png(d) => {
            let Some((w, h, rgba)) = png_decode(d) else { return false };
            vec![(png_format(), d.clone()), (u32::from(CF_DIBV5.0), dib_of(w, h, &rgba))]
        }
    };
    // Windows takes something only from a window: one that is never on a screen, for as long as this takes.
    let Ok(window) = (unsafe { CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!(""), WINDOW_STYLE(0), 0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None) }) else { return false };
    let ok = Open::new(Some(window)).is_some_and(|_open| unsafe { EmptyClipboard() }.is_ok() && formats.iter().filter(|(f, d)| put(*f, d)).count() == formats.len());
    let _ = unsafe { DestroyWindow(window) };
    ok
}

/// `moss-screen --copy text|png`: what comes on the input goes on the clipboard, and the process ends.
pub fn copy_input(kind: &str) -> i32 {
    let mut data = Vec::new();
    let read = std::io::Read::read_to_end(&mut std::io::Read::take(std::io::stdin(), CLIP_MAX as u64 + 1), &mut data).is_ok();
    i32::from(!(read && Clip::of(kind, data).is_some_and(|c| write(&c))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_goes_with_windows_line_ends_and_comes_back_without() {
        assert_eq!(text_to("a\nb\r\n"), [97, 0, 13, 0, 10, 0, 98, 0, 13, 0, 10, 0, 0, 0]);
        assert_eq!(text_of(&text_to("žlutý 🐎\nb")), "žlutý 🐎\nb");
        assert_eq!(text_of(&[97, 0, 0, 0, 98, 0]), "a", "what follows the end mark is not text");
    }

    #[test]
    fn a_picture_is_a_dib_from_the_lowest_row_up() {
        let d = dib_of(1, 2, &[1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(d.len(), 124 + 8);
        assert_eq!(&d[..20], [124, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 1, 0, 32, 0, 3, 0, 0, 0]);
        assert_eq!(&d[40..60], [0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 255, 0x42, 0x47, 0x52, 0x73]);
        assert_eq!(&d[124..], [7, 6, 5, 8, 3, 2, 1, 4]);
    }
}
