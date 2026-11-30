// The wire between moss-core and moss-conpty, both ways over the helper's stdin and stdout (README.md, "The wire"):
// a big-endian u32 length, then that many bytes, the first of which says what follows. The same shape as moss-link's.
//
// From the engine (stdin):
//   `d` + bytes            what the user typed or pasted, for the console's input, as is (UTF-8, VT sequences untouched)
//   `r` + u16 cols, u16 rows (big-endian)   resize the console
// To the engine (stdout):
//   `R` + u32 pid          the shell started (its process id)
//   `D` + bytes            the console's output, as is (UTF-8 with VT sequences)
//   `X` + u32 code         the shell exited with this code; nothing follows
//   `E` + UTF-8 text       the helper refused to start a shell, and why; nothing follows
use std::io::{self, Read};

/// The most one frame carries after its kind byte.
pub const MAX_PAYLOAD: usize = 1 << 20;
/// The largest size a console may be given (a `COORD` holds an i16).
pub const MAX_DIMENSION: u16 = i16::MAX as u16;

pub const IN_DATA: u8 = b'd';
pub const IN_RESIZE: u8 = b'r';
pub const OUT_READY: u8 = b'R';
pub const OUT_DATA: u8 = b'D';
pub const OUT_EXIT: u8 = b'X';
pub const OUT_REFUSED: u8 = b'E';

#[derive(Debug, PartialEq, Eq)]
pub enum Input {
    Data(Vec<u8>),
    Resize { cols: u16, rows: u16 },
}

#[derive(Debug, PartialEq, Eq)]
pub enum FrameError {
    /// The stream ended inside a frame.
    Truncated,
    /// A length of zero or past `MAX_PAYLOAD`.
    BadLength(u32),
    /// A kind the engine never sends.
    UnknownKind(u8),
    /// A resize that isn't two sizes between 1 and `MAX_DIMENSION`.
    BadResize,
    Io(io::ErrorKind),
}

/// One frame: the length, the kind, the payload.
pub fn encode(kind: u8, payload: &[u8]) -> Vec<u8> {
    let len = (payload.len() + 1) as u32;
    let mut out = Vec::with_capacity(payload.len() + 5);
    out.extend_from_slice(&len.to_be_bytes());
    out.push(kind);
    out.extend_from_slice(payload);
    out
}

/// Fills `buf` from `r`. Ok(false) when the stream ended before the first byte, Truncated when it ended after it.
fn fill<R: Read>(r: &mut R, buf: &mut [u8]) -> Result<bool, FrameError> {
    let mut got = 0;
    while got < buf.len() {
        match r.read(&mut buf[got..]) {
            Ok(0) => return if got == 0 { Ok(false) } else { Err(FrameError::Truncated) },
            Ok(n) => got += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(FrameError::Io(e.kind())),
        }
    }
    Ok(true)
}

/// The engine's next frame: None when its stream ended cleanly between frames (the engine went away).
pub fn read_input<R: Read>(r: &mut R) -> Result<Option<Input>, FrameError> {
    let mut len = [0u8; 4];
    if !fill(r, &mut len)? {
        return Ok(None);
    }
    let len = u32::from_be_bytes(len);
    if len == 0 || len as usize > MAX_PAYLOAD + 1 {
        return Err(FrameError::BadLength(len));
    }
    let mut body = vec![0u8; len as usize];
    if !fill(r, &mut body)? {
        return Err(FrameError::Truncated);
    }
    match body[0] {
        IN_DATA => Ok(Some(Input::Data(body.split_off(1)))),
        IN_RESIZE => {
            if body.len() != 5 {
                return Err(FrameError::BadResize);
            }
            let cols = u16::from_be_bytes([body[1], body[2]]);
            let rows = u16::from_be_bytes([body[3], body[4]]);
            if cols == 0 || rows == 0 || cols > MAX_DIMENSION || rows > MAX_DIMENSION {
                return Err(FrameError::BadResize);
            }
            Ok(Some(Input::Resize { cols, rows }))
        }
        k => Err(FrameError::UnknownKind(k)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frames(bytes: &[u8]) -> Vec<Result<Option<Input>, FrameError>> {
        let mut r = bytes;
        let mut out = Vec::new();
        loop {
            let f = read_input(&mut r);
            let end = !matches!(f, Ok(Some(_)));
            out.push(f);
            if end {
                return out;
            }
        }
    }

    #[test]
    fn encodes_length_kind_payload() {
        assert_eq!(encode(OUT_DATA, b"hi"), vec![0, 0, 0, 3, b'D', b'h', b'i']);
        assert_eq!(encode(OUT_EXIT, &7u32.to_be_bytes()), vec![0, 0, 0, 5, b'X', 0, 0, 0, 7]);
        assert_eq!(encode(OUT_READY, &[]), vec![0, 0, 0, 1, b'R']);
    }

    #[test]
    fn reads_data_and_resize_then_a_clean_end() {
        let mut wire = encode(IN_DATA, "é日\u{1b}[A\r".as_bytes());
        wire.extend(encode(IN_RESIZE, &[0, 120, 0, 40]));
        wire.extend(encode(IN_DATA, &[]));
        assert_eq!(
            frames(&wire),
            vec![
                Ok(Some(Input::Data("é日\u{1b}[A\r".as_bytes().to_vec()))),
                Ok(Some(Input::Resize { cols: 120, rows: 40 })),
                Ok(Some(Input::Data(vec![]))),
                Ok(None),
            ]
        );
    }

    #[test]
    fn data_passes_every_byte_untouched() {
        let all: Vec<u8> = (0..=255u8).collect();
        assert_eq!(frames(&encode(IN_DATA, &all))[0], Ok(Some(Input::Data(all))));
    }

    #[test]
    fn an_end_inside_a_frame_is_truncated() {
        let wire = encode(IN_DATA, b"hello");
        for cut in 1..wire.len() {
            assert_eq!(read_input(&mut &wire[..cut]), Err(FrameError::Truncated), "cut at {cut}");
        }
    }

    #[test]
    fn lengths_out_of_bounds_are_refused() {
        assert_eq!(read_input(&mut &[0u8, 0, 0, 0][..]), Err(FrameError::BadLength(0)));
        let big = (MAX_PAYLOAD as u32 + 2).to_be_bytes();
        assert_eq!(read_input(&mut &big[..]), Err(FrameError::BadLength(MAX_PAYLOAD as u32 + 2)));
        // The largest allowed is read whole.
        let max = encode(IN_DATA, &vec![b'x'; MAX_PAYLOAD]);
        assert!(matches!(read_input(&mut &max[..]), Ok(Some(Input::Data(d))) if d.len() == MAX_PAYLOAD));
    }

    #[test]
    fn unknown_kinds_and_the_helpers_own_kinds_are_refused() {
        for k in [OUT_DATA, OUT_READY, OUT_EXIT, OUT_REFUSED, 0u8, b'k'] {
            assert_eq!(read_input(&mut &encode(k, b"x")[..]), Err(FrameError::UnknownKind(k)));
        }
    }

    #[test]
    fn a_resize_must_be_two_sizes_in_range() {
        assert_eq!(read_input(&mut &encode(IN_RESIZE, &[0, 1, 0])[..]), Err(FrameError::BadResize));
        assert_eq!(read_input(&mut &encode(IN_RESIZE, &[0, 1, 0, 1, 0])[..]), Err(FrameError::BadResize));
        assert_eq!(read_input(&mut &encode(IN_RESIZE, &[0, 0, 0, 30])[..]), Err(FrameError::BadResize));
        assert_eq!(read_input(&mut &encode(IN_RESIZE, &[0, 80, 0, 0])[..]), Err(FrameError::BadResize));
        assert_eq!(read_input(&mut &encode(IN_RESIZE, &[0x80, 0, 0, 30])[..]), Err(FrameError::BadResize));
        assert_eq!(read_input(&mut &encode(IN_RESIZE, &[0x7f, 0xff, 0x7f, 0xff])[..]), Ok(Some(Input::Resize { cols: 32767, rows: 32767 })));
    }
}
