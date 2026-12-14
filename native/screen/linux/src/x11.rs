//! X11 over the protocol (x11rb's pure Rust connection): the displays (XRandR), the picture (MIT-SHM, or a plain GetImage
//! where the server has none) and the cursor (XFixes). Damage is watched by the stream. Nothing here draws into the picture.

use moss_screen_core::events::DisplayInfo;
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{self, ConnectionExt as _};
use x11rb::protocol::{randr, shm};
use x11rb::rust_connection::RustConnection;

/// Connects to the display the engine handed this process.
pub fn connect() -> Result<(RustConnection, usize), String> {
    x11rb::connect(None).map_err(|e| {
        eprintln!("moss-screen: connecting to the display failed: {e}");
        crate::session::NO_DESKTOP_LINE.to_string()
    })
}

/// One monitor in global points (X pixels), top-left origin.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Monitor {
    pub id: u32,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

impl Monitor {
    pub fn info(&self) -> DisplayInfo {
        DisplayInfo {
            id: self.id,
            x: f64::from(self.x),
            y: f64::from(self.y),
            width: f64::from(self.width),
            height: f64::from(self.height),
            pixel_width: self.width,
            pixel_height: self.height,
            scale: 1.0,
            main: self.primary,
        }
    }
}

/// The monitors XRandR reports; the root window's size when it reports none.
pub fn monitors(conn: &RustConnection, screen_num: usize) -> Vec<Monitor> {
    let screen = &conn.setup().roots[screen_num];
    let mut out = Vec::new();
    if randr::query_version(conn, 1, 5).ok().and_then(|c| c.reply().ok()).is_some() {
        if let Some(r) = randr::get_monitors(conn, screen.root, true).ok().and_then(|c| c.reply().ok()) {
            for (i, m) in r.monitors.iter().enumerate() {
                if m.width > 0 && m.height > 0 {
                    out.push(Monitor { id: i as u32, x: i32::from(m.x), y: i32::from(m.y), width: u32::from(m.width), height: u32::from(m.height), primary: m.primary });
                }
            }
        }
    }
    if out.is_empty() {
        out.push(Monitor { id: 0, x: 0, y: 0, width: u32::from(screen.width_in_pixels), height: u32::from(screen.height_in_pixels), primary: true });
    }
    if !out.iter().any(|m| m.primary) {
        out[0].primary = true;
    }
    out
}

struct ShmBuf {
    seg: u32,
    ptr: *mut u8,
    size: usize,
}

/// Takes the picture of a monitor: through a shared memory segment when the server has MIT-SHM, otherwise by GetImage.
pub struct Capturer {
    root: u32,
    shm: Option<ShmBuf>,
    use_shm: bool,
    plain: Vec<u8>,
}

// The segment is touched only by the thread that owns the capturer.
unsafe impl Send for Capturer {}

impl Capturer {
    pub fn new(conn: &RustConnection, screen_num: usize, first: &Monitor) -> Result<Self, String> {
        let screen = &conn.setup().roots[screen_num];
        let bpp = conn.setup().pixmap_formats.iter().find(|f| f.depth == screen.root_depth).map(|f| f.bits_per_pixel);
        if bpp != Some(32) {
            return Err("this display's pixel format is not one the helper can read (it needs 32 bits a pixel)".to_string());
        }
        let use_shm = shm::query_version(conn).ok().and_then(|c| c.reply().ok()).is_some();
        let mut c = Capturer { root: screen.root, shm: None, use_shm, plain: Vec::new() };
        if use_shm {
            c.shm = alloc(conn, first.width as usize * first.height as usize * 4).ok();
        }
        Ok(c)
    }

    /// The monitor's picture, tight BGRA (`width * height * 4` bytes).
    pub fn capture(&mut self, conn: &RustConnection, m: &Monitor) -> Result<&[u8], String> {
        let need = m.width as usize * m.height as usize * 4;
        if self.use_shm && self.shm.as_ref().is_none_or(|b| b.size < need) {
            self.release(conn);
            match alloc(conn, need) {
                Ok(b) => self.shm = Some(b),
                Err(_) => self.use_shm = false,
            }
        }
        let (x, y, w, h) = (m.x as i16, m.y as i16, m.width as u16, m.height as u16);
        if let Some(buf) = &self.shm {
            let r = shm::get_image(conn, self.root, x, y, w, h, !0, xproto::ImageFormat::Z_PIXMAP.into(), buf.seg, 0)
                .map_err(|e| format!("the screen could not be read: {e}"))?
                .reply()
                .map_err(|e| format!("the screen could not be read: {e}"))?;
            if (r.size as usize).min(buf.size) < need {
                return Err("the screen read came back short".to_string());
            }
            return Ok(unsafe { std::slice::from_raw_parts(buf.ptr, need) });
        }
        let r = conn
            .get_image(xproto::ImageFormat::Z_PIXMAP, self.root, x, y, w, h, !0)
            .map_err(|e| format!("the screen could not be read: {e}"))?
            .reply()
            .map_err(|e| format!("the screen could not be read: {e}"))?;
        if r.data.len() < need {
            return Err("the screen read came back short".to_string());
        }
        self.plain = r.data;
        Ok(&self.plain[..need])
    }

    /// Detaches the segment from the server and from this process.
    pub fn release(&mut self, conn: &RustConnection) {
        if let Some(b) = self.shm.take() {
            let _ = shm::detach(conn, b.seg);
            let _ = conn.flush();
            unsafe { libc::shmdt(b.ptr as *const libc::c_void) };
        }
    }
}

impl Drop for Capturer {
    fn drop(&mut self) {
        if let Some(b) = self.shm.take() {
            unsafe { libc::shmdt(b.ptr as *const libc::c_void) };
        }
    }
}

fn alloc(conn: &RustConnection, size: usize) -> Result<ShmBuf, String> {
    unsafe {
        let id = libc::shmget(libc::IPC_PRIVATE, size, libc::IPC_CREAT | 0o600);
        if id < 0 {
            return Err("no shared memory".to_string());
        }
        let ptr = libc::shmat(id, std::ptr::null(), 0);
        if ptr as isize == -1 {
            libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut());
            return Err("no shared memory".to_string());
        }
        let seg = conn.generate_id().map_err(|e| e.to_string())?;
        let ok = shm::attach(conn, seg, id as u32, false).map(|c| c.check().is_ok()).unwrap_or(false);
        // Marked for removal now; it lives until the server and this process let go of it.
        libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut());
        if !ok {
            libc::shmdt(ptr);
            return Err("the X server would not attach the segment".to_string());
        }
        Ok(ShmBuf { seg, ptr: ptr as *mut u8, size })
    }
}
