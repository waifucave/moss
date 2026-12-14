//! Screen capture: DXGI Desktop Duplication on the adapter that owns the output, with a GDI `BitBlt` fallback where duplication
//! is refused. The pointer is never in the picture: DXGI hands over its shape and position, and the GDI path reads them from the
//! cursor handle. Dirty rectangles say whether a frame changed, so a still screen costs nothing.

use crate::convert::Bgra;
use crate::cursor::{self, CursorImage};
use crate::display::{self, Monitor};
use std::ffi::c_void;
use std::mem::size_of;
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Win32::Foundation::{E_ACCESSDENIED, E_FAIL, HMODULE, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, DIB_RGB_COLORS, HGDIOBJ, ROP_CODE,
};

/// What one wait for the screen came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    /// The picture changed.
    Changed,
    /// Nothing changed in the time given.
    Idle,
    /// The screen can't be read now (the secure desktop, a mode change): the capture is being re-made.
    Lost,
    /// It is back.
    Restored,
    /// The capture cannot go on.
    Failed(String),
}

/// What the pointer did since it was last asked about: where it is (pixels of this monitor) and its new shape, if it changed.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PointerUpdate {
    pub pos: Option<(i32, i32)>,
    pub shape: Option<CursorImage>,
    /// For the CI diagnostics: `real`, or `fallback: <step, code>` when the shape is the plain arrow (the GDI path only).
    pub image_note: Option<String>,
}

/// SRCCOPY with CAPTUREBLT, so layered windows are in the picture.
const GDI_COPY: ROP_CODE = ROP_CODE(0x00CC_0020 | 0x4000_0000);

fn code(e: &windows::core::Error) -> String {
    format!("{:#010x}", e.code().0 as u32)
}

struct Dxgi {
    _device: ID3D11Device,
    context: ID3D11DeviceContext,
    dup: IDXGIOutputDuplication,
    staging: Option<(ID3D11Texture2D, u32, u32)>,
    size: (u32, u32),
    pointer: PointerUpdate,
    shape_serial: u32,
}

impl Dxgi {
    fn open(hmon: usize) -> Result<Dxgi, windows::core::Error> {
        // SAFETY: plain DXGI and Direct3D calls; every interface is owned and released by its drop.
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
            let mut found: Option<(IDXGIAdapter1, IDXGIOutput)> = None;
            let mut ai = 0;
            'adapters: while let Ok(adapter) = factory.EnumAdapters1(ai) {
                ai += 1;
                let mut oi = 0;
                while let Ok(output) = adapter.EnumOutputs(oi) {
                    oi += 1;
                    if output.GetDesc().is_ok_and(|d| d.Monitor.0 as usize == hmon) {
                        found = Some((adapter.clone(), output));
                        break 'adapters;
                    }
                }
            }
            let Some((adapter, output)) = found else {
                return Err(windows::core::Error::new(DXGI_ERROR_NOT_FOUND, "no output for the monitor"));
            };
            let base: IDXGIAdapter = adapter.cast()?;
            let mut dev: Option<ID3D11Device> = None;
            let mut ctx: Option<ID3D11DeviceContext> = None;
            D3D11CreateDevice(&base, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx))?;
            let (Some(device), Some(context)) = (dev, ctx) else {
                return Err(windows::core::Error::new(E_FAIL, "no Direct3D device"));
            };
            let out1: IDXGIOutput1 = output.cast()?;
            let dup = out1.DuplicateOutput(&device)?;
            let desc = dup.GetDesc();
            Ok(Dxgi {
                _device: device,
                context,
                dup,
                staging: None,
                size: (desc.ModeDesc.Width, desc.ModeDesc.Height),
                pointer: PointerUpdate::default(),
                shape_serial: 0,
            })
        }
    }

    /// Whether the frame just acquired carries any change: dirty or moved rectangles. A frame with no metadata at all counts.
    unsafe fn has_changes(&self, info: &DXGI_OUTDUPL_FRAME_INFO) -> bool {
        if info.TotalMetadataBufferSize == 0 {
            return true;
        }
        let mut rects = [RECT::default(); 64];
        let mut need = 0u32;
        match unsafe { self.dup.GetFrameDirtyRects((rects.len() * size_of::<RECT>()) as u32, rects.as_mut_ptr(), &mut need) } {
            Ok(()) if need > 0 => return true,
            Ok(()) => {}
            Err(_) => return true,
        }
        let mut moves = [DXGI_OUTDUPL_MOVE_RECT::default(); 64];
        match unsafe { self.dup.GetFrameMoveRects((moves.len() * size_of::<DXGI_OUTDUPL_MOVE_RECT>()) as u32, moves.as_mut_ptr(), &mut need) } {
            Ok(()) => need > 0,
            Err(_) => true,
        }
    }

    unsafe fn take_shape(&mut self, size: u32) {
        let mut buf = vec![0u8; size as usize];
        let mut required = 0u32;
        let mut info = DXGI_OUTDUPL_POINTER_SHAPE_INFO::default();
        if unsafe { self.dup.GetFramePointerShape(size, buf.as_mut_ptr() as *mut c_void, &mut required, &mut info) }.is_ok() {
            self.shape_serial += 1;
            self.pointer.shape = cursor::from_dxgi_shape(info.Type, info.Width, info.Height, info.Pitch as usize, (info.HotSpot.x, info.HotSpot.y), &buf);
        }
    }

    fn step(&mut self, timeout_ms: u32, have_picture: bool) -> Step {
        let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut res: Option<IDXGIResource> = None;
        // SAFETY: plain duplication calls; the frame is released before returning.
        unsafe {
            match self.dup.AcquireNextFrame(timeout_ms, &mut info, &mut res) {
                Ok(()) => {}
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => return Step::Idle,
                Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST => return Step::Lost,
                Err(e) => return Step::Failed(format!("the screen could not be read ({})", code(&e))),
            }
            if info.LastMouseUpdateTime != 0 {
                let p = info.PointerPosition.Position;
                self.pointer.pos = Some((p.x, p.y));
            }
            if info.PointerShapeBufferSize > 0 {
                self.take_shape(info.PointerShapeBufferSize);
            }
            let mut result = Step::Idle;
            if info.LastPresentTime != 0 {
                if let Some(r) = &res {
                    if !have_picture || self.has_changes(&info) {
                        match self.copy_out(r) {
                            Ok(()) => result = Step::Changed,
                            Err(why) => result = Step::Failed(why),
                        }
                    }
                }
            }
            drop(res);
            let _ = self.dup.ReleaseFrame();
            result
        }
    }

    unsafe fn copy_out(&mut self, res: &IDXGIResource) -> Result<(), String> {
        let tex: ID3D11Texture2D = res.cast().map_err(|e| format!("the frame is not a texture ({})", code(&e)))?;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { tex.GetDesc(&mut desc) };
        if desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM {
            return Err(format!("the screen is in a format this helper does not read ({})", desc.Format.0));
        }
        let same = self.staging.as_ref().is_some_and(|(_, w, h)| *w == desc.Width && *h == desc.Height);
        if !same {
            let want = D3D11_TEXTURE2D_DESC {
                Width: desc.Width,
                Height: desc.Height,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: desc.SampleDesc,
                Usage: D3D11_USAGE_STAGING,
                BindFlags: 0,
                CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                MiscFlags: 0,
            };
            let mut st: Option<ID3D11Texture2D> = None;
            unsafe { self._device.CreateTexture2D(&want, None, Some(&mut st)) }.map_err(|e| format!("no staging texture ({})", code(&e)))?;
            let Some(st) = st else { return Err("no staging texture".to_string()) };
            self.staging = Some((st, desc.Width, desc.Height));
            self.size = (desc.Width, desc.Height);
        }
        let Some((st, _, _)) = &self.staging else { return Err("no staging texture".to_string()) };
        let dst: ID3D11Resource = st.cast().map_err(|e| code(&e))?;
        let src: ID3D11Resource = tex.cast().map_err(|e| code(&e))?;
        unsafe { self.context.CopyResource(&dst, &src) };
        Ok(())
    }

    fn with_picture<R>(&self, f: impl FnOnce(Bgra) -> R) -> Option<R> {
        let (tex, w, h) = self.staging.as_ref()?;
        let res: ID3D11Resource = tex.cast().ok()?;
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        // SAFETY: the staging texture is mapped for reading, read through a slice that covers its rows, and unmapped.
        unsafe {
            self.context.Map(&res, 0, D3D11_MAP_READ, 0, Some(&mut mapped)).ok()?;
            let stride = mapped.RowPitch as usize;
            let len = stride * (*h as usize - 1) + *w as usize * 4;
            let data = std::slice::from_raw_parts(mapped.pData as *const u8, len);
            let r = f(Bgra { width: *w, height: *h, stride, data });
            self.context.Unmap(&res, 0);
            Some(r)
        }
    }
}

struct Gdi {
    left: i32,
    top: i32,
    width: u32,
    height: u32,
    cur: Vec<u8>,
    prev: Vec<u8>,
    have: bool,
    next_at: Instant,
    interval: Duration,
    last_handle: isize,
    last_pos: Option<(i32, i32)>,
}

impl Gdi {
    fn new(m: &Monitor, fps: u32) -> Gdi {
        Gdi {
            left: m.left,
            top: m.top,
            width: m.width_px,
            height: m.height_px,
            cur: Vec::new(),
            prev: Vec::new(),
            have: false,
            next_at: Instant::now(),
            interval: Duration::from_millis((1000 / u64::from(fps.clamp(1, 30))).max(33)),
            last_handle: 0,
            last_pos: None,
        }
    }

    /// One copy of the monitor into `cur`.
    fn grab(&mut self) -> bool {
        let (w, h) = (self.width as i32, self.height as i32);
        if w <= 0 || h <= 0 {
            return false;
        }
        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        self.cur.resize(w as usize * h as usize * 4, 0);
        // SAFETY: a screen DC, a memory DC and a bitmap made and freed here; `cur` holds w*h 32-bit pixels.
        unsafe {
            let screen = GetDC(None);
            let mem = CreateCompatibleDC(Some(screen));
            let bmp = CreateCompatibleBitmap(screen, w, h);
            let old = SelectObject(mem, HGDIOBJ::from(bmp));
            let copied = BitBlt(mem, 0, 0, w, h, Some(screen), self.left, self.top, GDI_COPY).is_ok();
            SelectObject(mem, old);
            let lines = if copied { GetDIBits(mem, bmp, 0, h as u32, Some(self.cur.as_mut_ptr() as *mut c_void), &mut bmi, DIB_RGB_COLORS) } else { 0 };
            let _ = DeleteObject(HGDIOBJ::from(bmp));
            let _ = DeleteDC(mem);
            ReleaseDC(None, screen);
            lines > 0
        }
    }

    /// One picture read now, into `prev`.
    fn once(&mut self) -> bool {
        if !self.grab() {
            return false;
        }
        std::mem::swap(&mut self.cur, &mut self.prev);
        self.have = true;
        true
    }

    fn step(&mut self, timeout_ms: u32) -> Step {
        let now = Instant::now();
        if now < self.next_at {
            std::thread::sleep(self.next_at.saturating_duration_since(now).min(Duration::from_millis(u64::from(timeout_ms))));
            if Instant::now() < self.next_at {
                return Step::Idle;
            }
        }
        self.next_at = Instant::now() + self.interval;
        if !self.grab() {
            return Step::Lost;
        }
        if self.have && self.cur == self.prev {
            return Step::Idle;
        }
        std::mem::swap(&mut self.cur, &mut self.prev);
        self.have = true;
        Step::Changed
    }

    fn pointer(&mut self) -> PointerUpdate {
        let mut up = PointerUpdate::default();
        let Some(s) = cursor::sample() else { return up };
        let pos = (s.x - self.left, s.y - self.top);
        if self.last_pos != Some(pos) {
            self.last_pos = Some(pos);
            up.pos = Some(pos);
        }
        if s.handle != self.last_handle {
            self.last_handle = s.handle;
            match cursor::image_of_why(s.handle) {
                Ok(img) => {
                    up.shape = Some(img);
                    up.image_note = Some("real".to_string());
                }
                Err(why) => {
                    up.shape = Some(cursor::fallback_arrow());
                    up.image_note = Some(format!("fallback: {why}"));
                }
            }
        }
        up
    }
}

enum Kind {
    Dxgi(Dxgi),
    Gdi(Gdi),
    /// DXGI lost the screen and is being asked again.
    Waiting { retry_at: Instant, tries: u32 },
}

/// A running capture of one monitor.
pub struct Capture {
    monitor: Monitor,
    fps: u32,
    kind: Kind,
    lost: bool,
    have_picture: bool,
    /// A screen that has not changed since the duplication started gives it no frame: one GDI read is the first picture.
    seed: Option<Gdi>,
    opened: Instant,
    pub captured: u64,
    pub skipped_empty: u64,
    pub method: &'static str,
}

impl Capture {
    /// Starts capturing a monitor: DXGI first, GDI where duplication is refused (or `force_gdi`).
    pub fn open(monitor: &Monitor, fps: u32, force_gdi: bool) -> Capture {
        let (kind, method) = if force_gdi {
            (Kind::Gdi(Gdi::new(monitor, fps)), "gdi")
        } else {
            match Dxgi::open(monitor.hmon) {
                Ok(d) => (Kind::Dxgi(d), "dxgi"),
                Err(_) => (Kind::Gdi(Gdi::new(monitor, fps)), "gdi"),
            }
        };
        Capture { monitor: monitor.clone(), fps, kind, lost: false, have_picture: false, seed: None, opened: Instant::now(), captured: 0, skipped_empty: 0, method }
    }

    pub fn monitor(&self) -> &Monitor {
        &self.monitor
    }

    /// The size of the pictures now, in pixels.
    pub fn size(&self) -> (u32, u32) {
        match &self.kind {
            Kind::Dxgi(d) => d.size,
            Kind::Gdi(g) => (g.width, g.height),
            Kind::Waiting { .. } => (self.monitor.width_px, self.monitor.height_px),
        }
    }

    pub fn has_picture(&self) -> bool {
        self.have_picture
    }

    /// Waits up to `timeout_ms` for the screen to change.
    pub fn step(&mut self, timeout_ms: u32) -> Step {
        let step = match &mut self.kind {
            Kind::Dxgi(d) => d.step(timeout_ms, self.have_picture && d.staging.is_some()),
            Kind::Gdi(g) => g.step(timeout_ms),
            Kind::Waiting { retry_at, tries } => {
                std::thread::sleep(Duration::from_millis(u64::from(timeout_ms.min(50))));
                if Instant::now() < *retry_at {
                    return Step::Idle;
                }
                *tries += 1;
                let tries_now = *tries;
                // The monitor may have a new handle after a mode change: find it again by its corner.
                let layout = display::monitors();
                if let Some(m) = layout.monitors.iter().find(|m| m.left == self.monitor.left && m.top == self.monitor.top).or_else(|| layout.main()) {
                    self.monitor = m.clone();
                }
                match Dxgi::open(self.monitor.hmon) {
                    Ok(d) => {
                        self.kind = Kind::Dxgi(d);
                        self.have_picture = false;
                        self.seed = None;
                        self.lost = false;
                        return Step::Restored;
                    }
                    Err(e) if e.code() == E_ACCESSDENIED || tries_now < 6 => {
                        if let Kind::Waiting { retry_at, .. } = &mut self.kind {
                            *retry_at = Instant::now() + Duration::from_millis(500);
                        }
                        return Step::Idle;
                    }
                    Err(_) => {
                        // Duplication is not coming back on this adapter: read the screen with GDI.
                        self.kind = Kind::Gdi(Gdi::new(&self.monitor, self.fps));
                        self.method = "gdi";
                        self.have_picture = false;
                        self.seed = None;
                        self.lost = false;
                        return Step::Restored;
                    }
                }
            }
        };
        match step {
            Step::Changed => {
                self.captured += 1;
                self.have_picture = true;
                if self.lost {
                    self.lost = false;
                    return Step::Restored;
                }
                Step::Changed
            }
            Step::Idle if matches!(self.kind, Kind::Dxgi(_)) && !self.have_picture && self.opened.elapsed() >= Duration::from_millis(300) => {
                let seed = self.seed.get_or_insert_with(|| Gdi::new(&self.monitor, self.fps));
                if seed.once() {
                    self.have_picture = true;
                    self.captured += 1;
                    Step::Changed
                } else {
                    Step::Idle
                }
            }
            Step::Idle => {
                if self.lost && self.have_picture && matches!(self.kind, Kind::Gdi(_)) {
                    // GDI read again after a failed read.
                    self.lost = false;
                    return Step::Restored;
                }
                Step::Idle
            }
            Step::Lost => {
                if matches!(self.kind, Kind::Dxgi(_)) {
                    self.kind = Kind::Waiting { retry_at: Instant::now() + Duration::from_millis(250), tries: 0 };
                }
                if self.lost {
                    Step::Idle
                } else {
                    self.lost = true;
                    Step::Lost
                }
            }
            other => other,
        }
    }

    /// Calls `f` with the latest picture. None when there is none yet.
    pub fn with_picture<R>(&self, f: impl FnOnce(Bgra) -> R) -> Option<R> {
        if !self.have_picture {
            return None;
        }
        match &self.kind {
            Kind::Dxgi(d) if d.staging.is_none() => self.seed.as_ref().map(|g| f(Bgra { width: g.width, height: g.height, stride: g.width as usize * 4, data: &g.prev })),
            Kind::Dxgi(d) => d.with_picture(f),
            Kind::Gdi(g) => Some(f(Bgra { width: g.width, height: g.height, stride: g.width as usize * 4, data: &g.prev })),
            Kind::Waiting { .. } => None,
        }
    }

    /// What the pointer did since the last call, with positions in pixels of this monitor.
    pub fn take_pointer(&mut self) -> PointerUpdate {
        match &mut self.kind {
            Kind::Dxgi(d) => std::mem::take(&mut d.pointer),
            Kind::Gdi(g) => g.pointer(),
            Kind::Waiting { .. } => PointerUpdate::default(),
        }
    }

    /// A number that changes with each new shape DXGI hands over (a GDI shape is told apart by its handle).
    pub fn shape_serial(&self) -> u32 {
        match &self.kind {
            Kind::Dxgi(d) => d.shape_serial,
            Kind::Gdi(g) => g.last_handle as u32,
            Kind::Waiting { .. } => 0,
        }
    }
}
