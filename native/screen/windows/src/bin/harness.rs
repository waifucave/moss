//! The CI harness: it plays the engine. It starts `moss-screen.exe` as a child with pipes and an environment of SystemRoot and MOSS_SCREEN_DIAG only (the engine's
//! way), speaks the wire to it, decodes the video it gets back through Media Foundation's decoder, acknowledges what it decodes,
//! and prints `[screen] <runner> <row>=<value>` rows. It runs only on a GitHub-hosted runner: it draws windows of its own on the
//! screen and has the helper click and type into them.
#![allow(dead_code)]

use moss_screen_core::wire::{self, ConfigJson, EndedJson, StreamFrame, WireReader, KIND_CONFIG, KIND_ENDED, KIND_FRAME, TYPE_CONTROL, TYPE_VIDEO};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::io::{Read, Write};
use std::mem::ManuallyDrop;
use std::process::{Child as Proc, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicI32, AtomicU32, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows::core::{w, Interface, GUID, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::*;

// The long run (`screen-harness long`, the screen-long workflow): its numbers and its stream are in native/screen/long.
#[path = "../../../long/stats.rs"]
mod long_stats;
#[path = "../../../long/windows.rs"]
mod long_run;

const CLSID_MS_H264_DECODER: GUID = GUID::from_u128(0x62CE7E72_4C71_4D20_B15D_452831A87D9D);

static FAILURES: AtomicU32 = AtomicU32::new(0);
static PROBE_X: AtomicI32 = AtomicI32::new(350);
static PROBE_Y: AtomicI32 = AtomicI32::new(300);
static CLICK_DOWN: AtomicI32 = AtomicI32::new(0);
static CLICK_UP: AtomicI32 = AtomicI32::new(0);
static CLICK_X: AtomicI32 = AtomicI32::new(-1);
static CLICK_Y: AtomicI32 = AtomicI32::new(-1);

fn runner() -> String {
    std::env::var("SCREEN_RUNNER").unwrap_or_else(|_| "windows".into())
}

fn row(name: &str, value: impl std::fmt::Display) {
    println!("[screen] {} {}={}", runner(), name, value);
}

/// A row that must be true. A false one is printed with its detail and fails the run at the end.
fn check(name: &str, ok: bool, detail: impl std::fmt::Display) {
    if ok {
        row(name, true);
    } else {
        FAILURES.fetch_add(1, SeqCst);
        row(name, format!("false ({detail})"));
    }
}

fn percentile(v: &mut [f64], p: f64) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|a, b| a.total_cmp(b));
    v[(((v.len() - 1) as f64) * p).round() as usize]
}

// ---------------------------------------------------------------------------------------------------------------------
// Windows of our own
// ---------------------------------------------------------------------------------------------------------------------

unsafe extern "system" fn plain_proc(h: HWND, m: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe { DefWindowProcW(h, m, wp, lp) }
}

unsafe extern "system" fn click_proc(h: HWND, m: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match m {
        WM_LBUTTONDOWN => {
            CLICK_DOWN.store(1, SeqCst);
            CLICK_X.store((lp.0 & 0xffff) as i16 as i32, SeqCst);
            CLICK_Y.store(((lp.0 >> 16) & 0xffff) as i16 as i32, SeqCst);
            LRESULT(0)
        }
        WM_LBUTTONUP => {
            CLICK_UP.store(1, SeqCst);
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(h, m, wp, lp) },
    }
}

fn make_window(class: PCWSTR, proc: WNDPROC, x: i32, y: i32, width: i32, height: i32) -> HWND {
    // SAFETY: plain window creation on this thread, which pumps its messages.
    unsafe {
        let inst = HINSTANCE(GetModuleHandleW(PCWSTR(std::ptr::null())).map(|m| m.0).unwrap_or(std::ptr::null_mut()));
        let wc = WNDCLASSW { lpfnWndProc: proc, hInstance: inst, lpszClassName: class, ..Default::default() };
        RegisterClassW(&wc);
        CreateWindowExW(WS_EX_TOPMOST, class, w!("screen harness"), WS_OVERLAPPEDWINDOW | WS_VISIBLE, x, y, width, height, None, None, Some(inst), None).unwrap_or_default()
    }
}

fn make_edit(parent: HWND) -> HWND {
    // SAFETY: as above.
    unsafe {
        let inst = HINSTANCE(GetModuleHandleW(PCWSTR(std::ptr::null())).map(|m| m.0).unwrap_or(std::ptr::null_mut()));
        CreateWindowExW(WINDOW_EX_STYLE(0), w!("EDIT"), w!(""), WS_CHILD | WS_VISIBLE | WS_BORDER, 5, 5, 380, 30, Some(parent), None, Some(inst), None).unwrap_or_default()
    }
}

fn pump_messages() {
    // SAFETY: drains this thread's message queue.
    unsafe {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

/// Pumps the windows' messages for `ms`.
fn pump(ms: u64) {
    let end = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < end {
        pump_messages();
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// Pumps until `pred` is true or `secs` have passed.
fn pump_until(secs: f64, mut pred: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + Duration::from_secs_f64(secs);
    loop {
        pump_messages();
        if pred() {
            return true;
        }
        if Instant::now() > end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(1));
    }
}

/// What the desktop shows now, a number for each pixel (the pointer isn't in it). None where it can't be read.
fn desktop(w: u32, h: u32) -> Option<Vec<u32>> {
    let mut out = vec![0u32; (w * h) as usize];
    // SAFETY: the screen's DC and a bitmap of our own, all released again; the buffer holds w*h 32-bit pixels, as the header says.
    unsafe {
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let bmp = CreateCompatibleBitmap(screen, w as i32, h as i32);
        let old = SelectObject(mem, HGDIOBJ(bmp.0));
        let copied = BitBlt(mem, 0, 0, w as i32, h as i32, Some(screen), 0, 0, SRCCOPY).is_ok();
        SelectObject(mem, old);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w as i32, biHeight: -(h as i32), biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
            ..Default::default()
        };
        let lines = if copied { GetDIBits(mem, bmp, 0, h, Some(out.as_mut_ptr().cast::<c_void>()), &mut info, DIB_RGB_COLORS) } else { 0 };
        let _ = DeleteObject(HGDIOBJ(bmp.0));
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        if lines != h as i32 {
            return None;
        }
    }
    for p in &mut out {
        *p &= 0x00ff_ffff;
    }
    Some(out)
}

/// The rectangle in which two looks at the desktop differ.
fn moved(a: &[u32], b: &[u32], w: u32) -> Option<String> {
    let w = w as usize;
    let (mut x0, mut y0, mut x1, mut y1) = (usize::MAX, usize::MAX, 0, 0);
    for (i, _) in a.iter().zip(b).enumerate().filter(|(_, (p, q))| p != q) {
        (x0, y0, x1, y1) = (x0.min(i % w), y0.min(i / w), x1.max(i % w), y1.max(i / w));
    }
    (x0 != usize::MAX).then(|| format!("{}x{} at {x0},{y0}", x1 - x0 + 1, y1 - y0 + 1))
}

/// How many of `count` come in three seconds in which nothing on the desktop changes. The runner's own desktop isn't ours to hold still (its taskbar's clock
/// goes on at each full minute): where it moved, the row says what did, and it is counted anew after `settle`. None where it never stood still.
fn while_still(name: &str, screen: &Screen, mut settle: impl FnMut(u32), count: impl Fn() -> usize) -> Option<usize> {
    for round in 0..5 {
        // For one look: the count runs over a full minute.
        while round == 0 && std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() % 60 != 57 {
            pump(50);
        }
        settle(round);
        let before = desktop(screen.px_w, screen.px_h)?;
        pump(200);
        let n = count();
        let end = Instant::now() + Duration::from_secs(3);
        let mut change = None;
        while change.is_none() && Instant::now() < end {
            pump(100);
            change = moved(&before, &desktop(screen.px_w, screen.px_h)?, screen.px_w);
        }
        let Some(change) = change else { return Some(count() - n) };
        row(&format!("{name}_desktop_moved_by_itself"), change);
    }
    None
}

/// What `while_still` counted, for a row's detail.
fn said(n: Option<usize>, what: &str) -> String {
    n.map_or("the desktop never stood still, or can't be read".into(), |n| format!("{n} {what} while nothing changed"))
}

fn paint(hwnd: HWND, r: u8, g: u8, b: u8) {
    // SAFETY: a window DC of our own window, released again.
    unsafe {
        let dc = GetDC(Some(hwnd));
        let br = CreateSolidBrush(COLORREF(u32::from(r) | (u32::from(g) << 8) | (u32::from(b) << 16)));
        let mut rc = RECT::default();
        let _ = GetClientRect(hwnd, &mut rc);
        FillRect(dc, &rc, br);
        let _ = DeleteObject(HGDIOBJ(br.0));
        ReleaseDC(Some(hwnd), dc);
    }
}

/// Fills the window with noise (a picture an encoder has to work on).
fn paint_noise(hwnd: HWND, seed: &mut u32) {
    let mut rc = RECT::default();
    // SAFETY: a window DC of our own window; the buffer holds width*height 32-bit pixels, as the header says.
    unsafe {
        let _ = GetClientRect(hwnd, &mut rc);
        let (w, h) = ((rc.right - rc.left).max(1), (rc.bottom - rc.top).max(1));
        let mut px = vec![0u32; (w * h) as usize];
        for p in px.iter_mut() {
            *seed ^= *seed << 13;
            *seed ^= *seed >> 17;
            *seed ^= *seed << 5;
            *p = *seed;
        }
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
            ..Default::default()
        };
        let dc = GetDC(Some(hwnd));
        SetDIBitsToDevice(dc, 0, 0, w as u32, h as u32, 0, 0, 0, h as u32, px.as_ptr() as *const c_void, &bmi, DIB_RGB_COLORS);
        ReleaseDC(Some(hwnd), dc);
    }
}

fn client_center_on_screen(hwnd: HWND) -> (i32, i32, i32, i32) {
    let mut rc = RECT::default();
    // SAFETY: plain queries on our own window.
    unsafe {
        let _ = GetClientRect(hwnd, &mut rc);
        let (cx, cy) = ((rc.right - rc.left) / 2, (rc.bottom - rc.top) / 2);
        let mut pt = POINT { x: cx, y: cy };
        let _ = ClientToScreen(hwnd, &mut pt);
        (cx, cy, pt.x, pt.y)
    }
}

fn window_center_on_screen(hwnd: HWND) -> (i32, i32) {
    let mut rc = RECT::default();
    // SAFETY: a plain query on our own window.
    unsafe {
        let _ = GetWindowRect(hwnd, &mut rc);
    }
    ((rc.left + rc.right) / 2, (rc.top + rc.bottom) / 2)
}

fn window_text(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    // SAFETY: a plain query on our own window; the window's thread (this one) is not blocked.
    let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

fn key_down(vk: i32) -> bool {
    // SAFETY: a plain query.
    (unsafe { GetAsyncKeyState(vk) } as u16) & 0x8000 != 0
}

// ---------------------------------------------------------------------------------------------------------------------
// The decoder
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct Dec {
    at: Instant,
    width: u32,
    height: u32,
    /// The luma around the probe point.
    probe: f64,
    mean: f64,
}

struct Decoder {
    xform: IMFTransform,
    width: u32,
    height: u32,
}

fn e2s(what: &str, e: windows::core::Error) -> String {
    format!("{what} ({:#010x})", e.code().0 as u32)
}

unsafe fn nv12_output(t: &IMFTransform) -> Result<(), String> {
    for i in 0.. {
        match unsafe { t.GetOutputAvailableType(0, i) } {
            Ok(ty) => {
                if unsafe { ty.GetGUID(&MF_MT_SUBTYPE) }.ok() == Some(MFVideoFormat_NV12) {
                    return unsafe { t.SetOutputType(0, &ty, 0) }.map_err(|e| e2s("decoder output type", e));
                }
            }
            Err(_) => break,
        }
    }
    Err("the decoder offers no NV12 output".to_string())
}

impl Decoder {
    fn new(width: u32, height: u32) -> Result<Decoder, String> {
        // SAFETY: plain Media Foundation calls on a decoder this value owns.
        unsafe {
            let xform: IMFTransform = CoCreateInstance(&CLSID_MS_H264_DECODER, None, CLSCTX_INPROC_SERVER).map_err(|e| e2s("make the decoder", e))?;
            let ty = MFCreateMediaType().map_err(|e| e2s("media type", e))?;
            ty.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(|e| e2s("media type", e))?;
            ty.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264).map_err(|e| e2s("media type", e))?;
            ty.SetUINT64(&MF_MT_FRAME_SIZE, (u64::from(width) << 32) | u64::from(height)).map_err(|e| e2s("media type", e))?;
            ty.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32).map_err(|e| e2s("media type", e))?;
            // The decoder holds pictures back to reorder them unless it is told this is a low-latency stream.
            if let Ok(attrs) = xform.GetAttributes() {
                let _ = attrs.SetUINT32(&MF_LOW_LATENCY, 1);
            }
            xform.SetInputType(0, &ty, 0).map_err(|e| e2s("decoder input type", e))?;
            nv12_output(&xform)?;
            if let Ok(api) = xform.cast::<ICodecAPI>() {
                let _ = api.SetValue(&CODECAPI_AVLowLatencyMode, &windows::Win32::System::Variant::VARIANT::from(true));
            }
            xform.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0).map_err(|e| e2s("decoder start", e))?;
            xform.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0).map_err(|e| e2s("decoder start", e))?;
            Ok(Decoder { xform, width, height })
        }
    }

    /// Feeds one Annex B frame; returns the pictures that came out.
    fn feed(&mut self, annexb: &[u8], ts_us: i64) -> Result<Vec<Dec>, String> {
        // SAFETY: plain Media Foundation calls on the decoder this value owns.
        unsafe {
            let buf = MFCreateMemoryBuffer(annexb.len() as u32).map_err(|e| e2s("buffer", e))?;
            let mut p: *mut u8 = std::ptr::null_mut();
            buf.Lock(&mut p, None, None).map_err(|e| e2s("lock", e))?;
            std::ptr::copy_nonoverlapping(annexb.as_ptr(), p, annexb.len());
            buf.Unlock().map_err(|e| e2s("unlock", e))?;
            buf.SetCurrentLength(annexb.len() as u32).map_err(|e| e2s("length", e))?;
            let s = MFCreateSample().map_err(|e| e2s("sample", e))?;
            s.AddBuffer(&buf).map_err(|e| e2s("add", e))?;
            s.SetSampleTime(ts_us * 10).map_err(|e| e2s("time", e))?;
            self.xform.ProcessInput(0, &s, 0).map_err(|e| e2s("decoder input", e))?;
            self.collect()
        }
    }

    /// The end of a phase: one drain, and the pictures the decoder still held.
    fn finish(&mut self) -> Result<Vec<Dec>, String> {
        // SAFETY: plain Media Foundation calls on the decoder this value owns.
        unsafe {
            self.xform.ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0).map_err(|e| e2s("decoder drain", e))?;
            self.collect()
        }
    }

    unsafe fn collect(&mut self) -> Result<Vec<Dec>, String> {
        unsafe {
            let mut out = Vec::new();
            loop {
                let info = self.xform.GetOutputStreamInfo(0).map_err(|e| e2s("stream info", e))?;
                let provides = info.dwFlags & 0x300 != 0;
                let mut odb = MFT_OUTPUT_DATA_BUFFER::default();
                if !provides {
                    let size = if info.cbSize == 0 { 4_000_000 } else { info.cbSize };
                    let smp = MFCreateSample().map_err(|e| e2s("sample", e))?;
                    let b = MFCreateMemoryBuffer(size).map_err(|e| e2s("buffer", e))?;
                    smp.AddBuffer(&b).map_err(|e| e2s("add", e))?;
                    odb.pSample = ManuallyDrop::new(Some(smp));
                }
                let mut status = 0u32;
                let mut arr = [odb];
                let r = self.xform.ProcessOutput(0, &mut arr, &mut status);
                let sample = ManuallyDrop::take(&mut arr[0].pSample);
                let _ = ManuallyDrop::take(&mut arr[0].pEvents);
                match r {
                    Ok(()) => {
                        if let Some(smp) = sample {
                            out.push(self.measure(&smp)?);
                        }
                    }
                    Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(out),
                    Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE => nv12_output(&self.xform)?,
                    Err(e) => return Err(e2s("decoder output", e)),
                }
            }
        }
    }

    unsafe fn measure(&mut self, smp: &IMFSample) -> Result<Dec, String> {
        let (mut w, mut h, mut stride) = (self.width, self.height, self.width as usize);
        if let Ok(ty) = unsafe { self.xform.GetOutputCurrentType(0) } {
            if let Ok(sz) = unsafe { ty.GetUINT64(&MF_MT_FRAME_SIZE) } {
                w = (sz >> 32) as u32;
                h = (sz & 0xffff_ffff) as u32;
                stride = w as usize;
            }
            if let Ok(s) = unsafe { ty.GetUINT32(&MF_MT_DEFAULT_STRIDE) } {
                if (s as i32) > 0 {
                    stride = s as usize;
                }
            }
        }
        let b = unsafe { smp.ConvertToContiguousBuffer() }.map_err(|e| e2s("read", e))?;
        let mut p: *mut u8 = std::ptr::null_mut();
        let mut len = 0u32;
        unsafe { b.Lock(&mut p, None, Some(&mut len)) }.map_err(|e| e2s("lock", e))?;
        let data = unsafe { std::slice::from_raw_parts(p, len as usize) };
        let luma = |x: usize, y: usize| -> f64 { data.get(y * stride + x).map_or(0.0, |v| f64::from(*v)) };
        let (px, py) = (PROBE_X.load(SeqCst).max(2) as usize, PROBE_Y.load(SeqCst).max(2) as usize);
        let mut probe = 0.0;
        for dy in 0..5 {
            for dx in 0..5 {
                probe += luma(px + dx - 2, py + dy - 2);
            }
        }
        probe /= 25.0;
        let (mut sum, mut n) = (0.0, 0.0);
        for y in (0..h as usize).step_by(8) {
            for x in (0..w as usize).step_by(8) {
                sum += luma(x, y);
                n += 1.0;
            }
        }
        let _ = unsafe { b.Unlock() };
        Ok(Dec { at: Instant::now(), width: w, height: h, probe, mean: if n > 0.0 { sum / n } else { 0.0 } })
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The child
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct FrameSeen {
    at: Instant,
    key: bool,
    len: usize,
    /// The Annex B frame as it came on the wire, decoded after the phase.
    data: Vec<u8>,
}

#[derive(Debug, Clone)]
struct Picture {
    at: Instant,
    len: usize,
    dims: Option<(u32, u32)>,
    whole: bool,
}

#[derive(Default)]
struct State {
    events: Vec<Value>,
    errors: Vec<String>,
    cursor_events: u32,
    cursor_shapes: u32,
    last_stats: Option<Value>,
    config: Option<ConfigJson>,
    configs: u32,
    frames: Vec<FrameSeen>,
    pictures: Vec<Picture>,
    ended: Option<String>,
    wire_bytes: u64,
    closed: bool,
    /// The helper's `diag` lines on stderr (CI only), without the word `diag`.
    diag: Vec<String>,
    started_at: Option<Instant>,
    first_config_at: Option<Instant>,
    /// Bytes still unread in the helper's pipe after a read: the most since last taken, and the latest (the long run).
    backlog_max: u64,
    backlog_last: u64,
}

struct Child {
    proc: Proc,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    state: Arc<Mutex<State>>,
}

fn jpeg_dims(b: &[u8]) -> (Option<(u32, u32)>, bool) {
    let whole = b.len() > 4 && b[0] == 0xFF && b[1] == 0xD8 && b[b.len() - 2] == 0xFF && b[b.len() - 1] == 0xD9;
    let mut i = 2;
    while i + 9 < b.len() {
        if b[i] != 0xFF {
            i += 1;
            continue;
        }
        let marker = b[i + 1];
        if (0xC0..=0xC2).contains(&marker) {
            let h = u32::from(b[i + 5]) << 8 | u32::from(b[i + 6]);
            let w = u32::from(b[i + 7]) << 8 | u32::from(b[i + 8]);
            return (Some((w, h)), whole);
        }
        let len = (usize::from(b[i + 2]) << 8) | usize::from(b[i + 3]);
        i += 2 + len;
    }
    (None, whole)
}

fn reader(mut out: std::process::ChildStdout, state: Arc<Mutex<State>>, stdin: Arc<Mutex<Option<ChildStdin>>>) {
    // SAFETY: COM for this thread.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let _ = MFStartup(MF_VERSION, MFSTARTUP_FULL);
    }
    let mut wr = WireReader::new();
    let mut buf = vec![0u8; 1 << 16];
    let raw = std::os::windows::io::AsRawHandle::as_raw_handle(&out) as isize;
    loop {
        let n = match out.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let backlog = long_run::backlog(raw);
        {
            let mut st = state.lock().unwrap();
            st.backlog_max = st.backlog_max.max(backlog);
            st.backlog_last = backlog;
        }
        for m in wr.feed(&buf[..n]) {
            if m.kind == TYPE_CONTROL {
                let Ok(v) = serde_json::from_slice::<Value>(&m.payload) else { continue };
                let mut st = state.lock().unwrap();
                match v["ev"].as_str().unwrap_or("") {
                    "cursor" => st.cursor_events += 1,
                    "cursorShape" => st.cursor_shapes += 1,
                    "stats" => st.last_stats = Some(v),
                    "error" => st.errors.push(v["message"].as_str().unwrap_or("").to_string()),
                    _ => st.events.push(v),
                }
            } else if m.kind == TYPE_VIDEO {
                let Some(f) = StreamFrame::parse(&m.payload) else { continue };
                let mut ack: Option<i64> = None;
                match f.kind {
                    KIND_CONFIG => {
                        let cfg = ConfigJson::parse(&f.payload);
                        let mut st = state.lock().unwrap();
                        st.configs += 1;
                        st.first_config_at.get_or_insert_with(Instant::now);
                        st.config = cfg;
                    }
                    KIND_FRAME => {
                        let h264 = state.lock().unwrap().config.as_ref().is_some_and(|c| c.codec == wire::StreamCodec::H264);
                        let at = Instant::now();
                        if h264 {
                            let mut st = state.lock().unwrap();
                            st.wire_bytes += f.payload.len() as u64;
                            st.frames.push(FrameSeen { at, key: f.key, len: f.payload.len(), data: f.payload });
                        } else {
                            let (dims, whole) = jpeg_dims(&f.payload);
                            let mut st = state.lock().unwrap();
                            st.pictures.push(Picture { at, len: f.payload.len(), dims, whole });
                            st.wire_bytes += f.payload.len() as u64;
                        }
                        ack = Some(f.timestamp_us);
                    }
                    KIND_ENDED => {
                        let r = EndedJson::parse(&f.payload).map(|e| format!("{:?}", e.reason).to_lowercase());
                        state.lock().unwrap().ended = r;
                    }
                    _ => {}
                }
                if let Some(ts) = ack {
                    let _ = send_raw(&stdin, &json!({"op": "ack", "timestamp": ts, "needKeyframe": false}));
                }
            }
        }
    }
    state.lock().unwrap().closed = true;
}

fn send_raw(stdin: &Arc<Mutex<Option<ChildStdin>>>, v: &Value) -> bool {
    let Some(bytes) = wire::control(v) else { return false };
    let mut g = stdin.lock().unwrap();
    match g.as_mut() {
        Some(s) => s.write_all(&bytes).and_then(|()| s.flush()).is_ok(),
        None => false,
    }
}

impl Child {
    fn spawn(helper: &std::path::Path, args: &[&str]) -> Option<Child> {
        let mut cmd = Command::new(helper);
        cmd.args(args).env_clear();
        // Only the CI harness asks the helper for its diagnostic lines on stderr.
        cmd.env("MOSS_SCREEN_DIAG", "1");
        // The engine starts the helper with nothing in its environment but what Windows itself needs (SystemRoot); the harness adds
        // MOSS_SCREEN_DIAG, which the engine never sets.
        if let Ok(root) = std::env::var("SystemRoot") {
            cmd.env("SystemRoot", root);
        }
        let mut proc = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
        let stdin = Arc::new(Mutex::new(proc.stdin.take()));
        let out = proc.stdout.take()?;
        let err = proc.stderr.take()?;
        let state = Arc::new(Mutex::new(State::default()));
        let s3 = state.clone();
        std::thread::spawn(move || {
            use std::io::BufRead;
            for line in std::io::BufReader::new(err).lines().map_while(Result::ok) {
                if let Some(rest) = line.strip_prefix("diag ") {
                    s3.lock().unwrap().diag.push(rest.to_string());
                }
            }
        });
        let (s2, i2) = (state.clone(), stdin.clone());
        std::thread::spawn(move || reader(out, s2, i2));
        Some(Child { proc, stdin, state })
    }

    fn send(&self, v: Value) {
        let _ = send_raw(&self.stdin, &v);
    }

    /// Waits (pumping our windows) for the first event named `name`, and takes it.
    fn wait_ev(&self, name: &str, secs: f64) -> Option<Value> {
        let mut found = None;
        pump_until(secs, || {
            let mut st = self.state.lock().unwrap();
            if let Some(i) = st.events.iter().position(|e| e["ev"] == name) {
                found = Some(st.events.remove(i));
                return true;
            }
            false
        });
        found
    }

    fn st<R>(&self, f: impl FnOnce(&mut State) -> R) -> R {
        f(&mut self.state.lock().unwrap())
    }

    fn close_stdin(&self) {
        *self.stdin.lock().unwrap() = None;
    }

    fn wait_exit(&mut self, secs: f64) -> Option<i32> {
        let end = Instant::now() + Duration::from_secs_f64(secs);
        while Instant::now() < end {
            if let Ok(Some(status)) = self.proc.try_wait() {
                return status.code();
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        None
    }
}

fn find_helper() -> Option<std::path::PathBuf> {
    let me = std::env::current_exe().ok()?;
    let p = me.parent()?.join("moss-screen.exe");
    p.exists().then_some(p)
}

fn require_ci() {
    if std::env::var("RUNNER_ENVIRONMENT").ok().as_deref() != Some("github-hosted") {
        eprintln!("refusing: this harness runs only on a github-hosted runner");
        std::process::exit(2);
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------------------------------------------------

struct Screen {
    px_w: u32,
    px_h: u32,
    scale: f64,
}

fn start_video(c: &Child, extra: Value) -> Option<Value> {
    let mut op = json!({"op": "start", "maxKbps": 6000, "fps": 30, "window": 2});
    if let (Some(o), Some(e)) = (op.as_object_mut(), extra.as_object()) {
        for (k, v) in e {
            o.insert(k.clone(), v.clone());
        }
    }
    c.st(|s| {
        s.started_at = Some(Instant::now());
        s.first_config_at = None;
        s.diag.clear();
    });
    c.send(op);
    let started = c.wait_ev("started", 15.0);
    c.st(|s| s.started_at = Some(Instant::now()));
    started
}

/// The value of `key=` in the helper's latest diagnostic line that starts with `line`.
fn diag_value(c: &Child, line: &str, key: &str) -> String {
    c.st(|s| {
        s.diag
            .iter()
            .rev()
            .find(|d| d.starts_with(line))
            .and_then(|d| d.split_whitespace().find_map(|t| t.strip_prefix(&format!("{key}="))).map(str::to_string))
            .unwrap_or_else(|| "none".to_string())
    })
}

fn ms_since_start(c: &Child, at: Option<Instant>) -> String {
    let started = c.st(|s| s.started_at);
    match (started, at) {
        (Some(s), Some(a)) => format!("{}", a.saturating_duration_since(s).as_millis()),
        _ => "none".to_string(),
    }
}

/// What a phase's wire frames decode to, after the fact: every frame of the phase, in order, goes into a fresh decoder, then one
/// drain. Picture i belongs to wire frame i (baseline: no reordering).
struct Phase {
    wire: usize,
    pics: Vec<Dec>,
    /// When each wire frame arrived.
    at: Vec<Instant>,
    err: Option<String>,
}

fn decode_phase(c: &Child) -> Phase {
    let (cfg, frames) = c.st(|s| (s.config.clone(), s.frames.clone()));
    let at = frames.iter().map(|f| f.at).collect();
    let mut ph = Phase { wire: frames.len(), pics: Vec::new(), at, err: None };
    let Some(cfg) = cfg else {
        ph.err = Some("no config arrived".to_string());
        return ph;
    };
    let run = || -> Result<Vec<Dec>, String> {
        let mut d = Decoder::new(cfg.width, cfg.height)?;
        let mut all = Vec::new();
        for (i, f) in frames.iter().enumerate() {
            all.extend(d.feed(&f.data, i as i64 * 33_333)?);
        }
        all.extend(d.finish()?);
        Ok(all)
    };
    match run() {
        Ok(p) => ph.pics = p,
        Err(e) => ph.err = Some(e),
    }
    ph
}

/// The wire arrival, in ms after `t0`, of the first picture at or after `t0` that shows the colour the window was painted.
fn seen_after(ph: &Phase, t0: Instant, to_white: bool) -> Option<f64> {
    ph.pics.iter().enumerate().find(|(i, d)| ph.at.get(*i).is_some_and(|a| *a >= t0) && if to_white { d.probe > 180.0 } else { d.probe < 60.0 }).map(|(i, _)| ph.at[i].duration_since(t0).as_secs_f64() * 1000.0)
}

/// The rows every phase prints: how many frames went over the wire and how many pictures came out (equal, in a baseline stream).
fn phase_rows(name: &str, ph: &Phase) {
    row(&format!("{name}_wire_frames"), ph.wire);
    row(&format!("{name}_decoded_pictures"), ph.pics.len());
    check(&format!("{name}_one_picture_per_wire_frame"), ph.err.is_none() && ph.pics.len() == ph.wire, format!("{} pictures for {} frames, {:?}", ph.pics.len(), ph.wire, ph.err));
}

fn repeats_now(c: &Child) -> String {
    diag_value(c, "counts", "repeats")
}

/// Another program: Windows PowerShell, with what it says.
fn powershell(script: &str) -> String {
    let script = format!("[Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms, System.Drawing; {script}");
    let out = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Sta", "-Command", &script]).stdin(Stdio::null()).output();
    out.map(|o| String::from_utf8_lossy(&o.stdout).trim_end().to_string()).unwrap_or_default()
}

/// The clipboard both ways while a stream runs, with another program at the other end.
fn clipboard_rows(c: &Child) {
    use moss_screen_core::clip::base64_decode;
    use moss_screen_core::pictures::{base64_encode, png_decode, png_encode, Image, PixelFormat};
    let read = || {
        c.send(json!({"op": "clipboardRead"}));
        c.wait_ev("clipboard", 5.0).unwrap_or(Value::Null)
    };
    let data = |v: &Value| v["data"].as_str().and_then(base64_decode).unwrap_or_default();
    // A change before now is not one of these rows'.
    let _ = c.wait_ev("clipboardChanged", 1.0);

    powershell("Set-Clipboard -Value ('copied here, ' + [char]0x17E + 'lut' + [char]0xFD + [char]10 + 'b')");
    let changed = c.wait_ev("clipboardChanged", 3.0).is_some();
    let v = read();
    let got = String::from_utf8_lossy(&data(&v)).to_string();
    check("child_clipboard_a_copied_text_is_read", changed && v["type"] == "text" && got == "copied here, žlutý\nb", format!("changed={changed} type={} none={} {got:?}", v["type"], v["none"]));

    powershell("$b = New-Object Drawing.Bitmap 5, 4; $b.SetPixel(1, 2, [Drawing.Color]::FromArgb(255, 10, 20, 30)); [Windows.Forms.Clipboard]::SetImage($b)");
    let changed = c.wait_ev("clipboardChanged", 3.0).is_some();
    let v = read();
    let picture = png_decode(&data(&v));
    let dot = picture.as_ref().filter(|p| (p.0, p.1) == (5, 4)).map(|p| p.2[(2 * 5 + 1) * 4..(2 * 5 + 2) * 4].to_vec());
    check("child_clipboard_a_copied_picture_is_read", changed && v["type"] == "png" && dot.as_deref() == Some(&[10, 20, 30, 255][..]), format!("changed={changed} type={} none={} {:?} {dot:?}", v["type"], v["none"], picture.map(|p| (p.0, p.1))));

    powershell("Set-Clipboard -Path $env:SystemRoot\\win.ini");
    let _ = c.wait_ev("clipboardChanged", 3.0);
    let v = read();
    check("child_clipboard_files_are_not_read", v["none"] == "files" && v.get("data").is_none(), format!("{v}"));

    c.send(json!({"op": "clipboard", "type": "text", "data": base64_encode("pasted from there, žlutý 🐎\nb".as_bytes())}));
    let own = c.wait_ev("clipboardChanged", 1.5).is_none();
    let there = powershell("Get-Clipboard -Raw");
    check("child_clipboard_a_pasted_text_is_there", there == "pasted from there, žlutý 🐎\r\nb", format!("{there:?}"));
    check("child_clipboard_a_paste_is_no_change", own, "its own paste was said to be a change");

    let png = png_encode(&Image::tight(2, 3, PixelFormat::Rgba, &[[1, 2, 3, 255]; 6].concat())).unwrap_or_default();
    c.send(json!({"op": "clipboard", "type": "png", "data": base64_encode(&png)}));
    pump(500);
    let there = powershell("$i = [Windows.Forms.Clipboard]::GetImage(); $p = $i.GetPixel(1, 2); \"$($i.Width)x$($i.Height) $($p.R),$($p.G),$($p.B)\"");
    check("child_clipboard_a_pasted_picture_is_there", there == "2x3 1,2,3", format!("{there:?}"));

    // What he copied on another computer, for this one: a process of its own, with no more than the engine gives it.
    let copy = |kind: &str, bytes: &[u8]| {
        let helper = find_helper()?;
        let mut p = Command::new(helper).args(["--copy", kind]).env_clear().env("SystemRoot", std::env::var_os("SystemRoot")?).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok()?;
        p.stdin.take()?.write_all(bytes).ok()?;
        p.wait().ok()?.code()
    };
    let code = copy("text", "copied elsewhere, žlutý".as_bytes());
    let there = powershell("Get-Clipboard -Raw");
    check("copy_process_puts_a_text_on_the_clipboard", code == Some(0) && there == "copied elsewhere, žlutý", format!("exit {code:?}, {there:?}"));
    let code = copy("png", &png);
    let there = powershell("$i = [Windows.Forms.Clipboard]::GetImage(); \"$($i.Width)x$($i.Height)\"");
    check("copy_process_puts_a_picture_on_the_clipboard", code == Some(0) && there == "2x3", format!("exit {code:?}, {there:?}"));
}

fn lifecycle(helper: &std::path::Path, screen: &Screen, colour: HWND) -> Option<()> {
    let mut c = Child::spawn(helper, &[])?;
    let ready = c.wait_ev("ready", 15.0);
    check("child_ready", ready.is_some(), "no ready event");
    let ready = ready?;
    check("child_ready_says_the_clipboard", ready["clipboard"] == true, format!("{ready}"));
    check("child_ready_no_responsible", ready.get("responsible").is_none(), "ready carried responsible");
    check("child_ready_video_says_h264_mf", ready["video"]["encoder"] == "h264-mf" && ready["video"].get("note").is_none(), format!("{}", ready["video"]));
    row("child_ready_pid_and_version", format!("{} {}", ready["pid"], ready["version"]));

    c.send(json!({"op": "permissions"}));
    let p = c.wait_ev("permissions", 5.0);
    check("child_permissions", p.as_ref().is_some_and(|p| p["screenRecording"] == true && p["accessibility"] == true), "not true and true");
    c.send(json!({"op": "ask"}));
    let p = c.wait_ev("permissions", 5.0);
    check("child_ask_answers_the_same", p.as_ref().is_some_and(|p| p["screenRecording"] == true && p["accessibility"] == true), "not true and true");

    c.send(json!({"op": "displays"}));
    let d = c.wait_ev("displays", 5.0);
    let list = d.as_ref().and_then(|d| d["displays"].as_array().cloned()).unwrap_or_default();
    row("child_displays", list.len());
    if let Some(first) = list.first() {
        row("child_display_1", format!("{}x{} points, {}x{} pixels, scale={}, main={}", first["width"], first["height"], first["pixelWidth"], first["pixelHeight"], first["scale"], first["main"]));
        check("child_display_matches_the_system", first["pixelWidth"] == screen.px_w && first["pixelHeight"] == screen.px_h && first["main"] == true, "pixels differ from the system's");
        row("child_display_is_1024x768", first["pixelWidth"] == 1024 && first["pixelHeight"] == 768);
    } else {
        check("child_display_matches_the_system", false, "no display listed");
    }

    c.send(json!({"op": "encoders"}));
    let e = c.wait_ev("encoders", 15.0);
    let encs = e.as_ref().and_then(|e| e["encoders"].as_array().cloned()).unwrap_or_default();
    row("child_encoders_listed", encs.len());
    for (i, x) in encs.iter().enumerate() {
        row(&format!("child_encoder_{i}"), format!("{} | {} | hardware={}", x["id"], x["name"], x["hardware"]));
    }
    check("child_encoder_software_listed", encs.iter().any(|x| x["hardware"] == false), "no software encoder listed");

    // Video.
    paint(colour, 255, 255, 255);
    pump(300);
    let st = start_video(&c, json!({}))?;
    row("child_started", format!("{}x{} codec={} encoder={} hardware={} outputScale={}", st["width"], st["height"], st["codec"], st["encoder"], st["hardware"], st["outputScale"]));
    check("child_started_h264", st["codec"] == "h264", "the codec is not h264");
    let got_frame = pump_until(15.0, || c.st(|s| !s.frames.is_empty()));
    check("child_first_frame_arrives", got_frame, "no frame");
    // Why the first picture is early or late: what the codec settings answered, and when each thing came, on a still screen.
    pump(150);
    let settings = c.st(|s| s.diag.iter().find(|d| d.starts_with("settings ")).cloned()).unwrap_or_default();
    for t in settings.trim_start_matches("settings ").split_whitespace() {
        if let Some((k, v)) = t.split_once('=') {
            row(&format!("child_encoder_setting_{k}"), v);
        }
    }
    row("child_first_output_after_inputs", diag_value(&c, "first_output", "inputs"));
    row("child_ms_started_to_first_output_in_helper", diag_value(&c, "first_output", "ms"));
    row("child_ms_started_to_first_config", ms_since_start(&c, c.st(|s| s.first_config_at)));
    row("child_ms_started_to_first_frame", ms_since_start(&c, c.st(|s| s.frames.first().map(|f| f.at))));
    row("child_ms_started_to_first_keyframe", ms_since_start(&c, c.st(|s| s.frames.iter().find(|f| f.key).map(|f| f.at))));
    check("child_first_frame_within_2s_of_start", c.st(|s| s.frames.first().zip(s.started_at).is_some_and(|(f, st)| f.at.saturating_duration_since(st) < Duration::from_secs(2))), "the first frame came late");
    c.st(|s| {
        let cfg = s.config.clone();
        row("child_config", cfg.as_ref().map_or("none".to_string(), |c| format!("{}x{} {}", c.width, c.height, c.codec_string)));
        check("child_config_before_keyframe", s.configs >= 1 && s.frames.first().is_some_and(|f| f.key), "config or keyframe missing");
        check("child_config_codec_string", cfg.as_ref().is_some_and(|c| c.codec_string.starts_with("avc1.") && c.codec_string.len() == 11), format!("{cfg:?}"));
    });

    // The window changes colour: new frames, and the glass-to-glass time. The count of keyframes starts after the first one.
    let _ = pump_until(10.0, || c.st(|s| s.frames.iter().any(|f| f.key)));
    // The helper's counts line comes once a second: wait for the first one, so the count rows below are numbers.
    let _ = pump_until(3.0, || c.st(|s| s.diag.iter().any(|d| d.starts_with("counts "))));
    row("child_counts_at_colour_phase_start", c.st(|s| format!("frames={} configs={} keyframes={} helper[{}]", s.frames.len(), s.configs, s.frames.iter().filter(|f| f.key).count(), s.diag.iter().rev().find(|d| d.starts_with("counts ")).cloned().unwrap_or_default())));
    row("child_repeats_at_colour_phase_start", repeats_now(&c));
    let frames_before = c.st(|s| s.frames.len());
    let keys_before = c.st(|s| s.frames.iter().filter(|f| f.key).count());
    // The paints are noted; what they showed is read from the pictures after the phase.
    let mut paints: Vec<(Instant, bool)> = Vec::new();
    for i in 0..20 {
        let to_white = i % 2 == 1;
        pump(120);
        paints.push((Instant::now(), to_white));
        if to_white {
            paint(colour, 255, 255, 255);
        } else {
            paint(colour, 0, 0, 0);
        }
        pump(250);
    }
    pump(300);
    row("child_repeats_at_colour_phase_end", repeats_now(&c));
    let frames_after = c.st(|s| s.frames.len());
    let keys_after = c.st(|s| s.frames.iter().filter(|f| f.key).count());
    row("child_frames_in_color_phase", frames_after - frames_before);
    row("child_keyframes_in_color_phase", keys_after - keys_before);
    check("child_no_periodic_idr", keys_after - keys_before == 0, format!("{} keyframes the pacer did not ask for", keys_after - keys_before));

    // Rate: noise at the ceiling, then a lower ceiling.
    let mut seed = 0x1234_5678u32;
    let mut noise_bytes = |secs: f64| -> f64 {
        let b0 = c.st(|s| s.wire_bytes);
        let t0 = Instant::now();
        while t0.elapsed().as_secs_f64() < secs {
            paint_noise(colour, &mut seed);
            pump(30);
        }
        (c.st(|s| s.wire_bytes) - b0) as f64 / secs
    };
    let _ = noise_bytes(1.0);
    let before = noise_bytes(2.5);
    c.send(json!({"op": "bitrate", "kbps": 600}));
    let _ = noise_bytes(1.5);
    let after = noise_bytes(2.5);
    row("child_set_max_bytes_per_s_before", format!("{before:.0}"));
    row("child_set_max_bytes_per_s_after", format!("{after:.0}"));
    check("child_set_max_lowers_the_bytes", before > 0.0 && after < before * 0.6, format!("{before:.0} then {after:.0}"));
    c.send(json!({"op": "stats"}));
    pump(300);
    let stats = c.st(|s| s.last_stats.clone());
    row("child_stats", stats.as_ref().map_or("none".to_string(), |s| format!("kbps={} maxKbps={} sent={} bytes={} keyframes={} dropped={} lowered={} raised={}", s["kbps"], s["maxKbps"], s["sent"], s["bytes"], s["keyframes"], s["dropped"], s["lowered"], s["raised"])));
    check("child_set_max_in_stats", stats.as_ref().is_some_and(|s| s["maxKbps"] == 600 && s["kbps"].as_u64().unwrap_or(9999) <= 600), "maxKbps is not 600");

    // A still screen has its last picture made sharp and then costs nothing, and a keyframe on request still comes.
    let still_bytes = c.st(|s| s.wire_bytes);
    paint(colour, 255, 255, 255);
    pump(1800);
    let sharp = Instant::now();
    let mut quiet = false;
    while !quiet && sharp.elapsed().as_secs() < 12 {
        let n = c.st(|s| s.frames.len());
        pump(1000);
        quiet = c.st(|s| s.frames.len()) == n;
    }
    let spent = c.st(|s| s.wire_bytes) - still_bytes;
    let most = u64::from(screen.px_w) * u64::from(screen.px_h) / 2;
    row("child_still_screen_sharp_after_s", format!("{:.1}, {spent} bytes", 1.8 + sharp.elapsed().as_secs_f64()));
    check("child_still_screen_is_sharp_soon", quiet && spent < most, format!("{spent} bytes, at most {most}"));
    let still = while_still(
        "child_still_screen",
        screen,
        |_| {
            // A change of the desktop's own is made sharp too: until a second without a frame.
            for _ in 0..12 {
                let n = c.st(|s| s.frames.len());
                pump(1000);
                if c.st(|s| s.frames.len()) == n {
                    break;
                }
            }
        },
        || c.st(|s| s.frames.len()),
    );
    row("child_still_screen_wire_frames_3s", said(still, "frames"));
    check("child_still_screen_costs_nothing", still == Some(0), said(still, "frames"));
    let k0 = c.st(|s| s.frames.iter().filter(|f| f.key).count());
    c.send(json!({"op": "keyframe"}));
    let key = pump_until(2.0, || c.st(|s| s.frames.iter().filter(|f| f.key).count()) > k0);
    check("child_need_key_gives_an_idr", key, "no keyframe within 2 s");
    pump(300);
    // Decoding after the forced keyframe goes on: a paint after it must show in a later picture.
    let after_key = Instant::now();
    paint(colour, 0, 0, 0);
    pump(1500);

    // The video phase is over: every wire frame of it goes through a fresh decoder, once, and the rows come from the pictures.
    let ph = decode_phase(&c);
    phase_rows("child_video", &ph);
    let first = ph.pics.first().copied();
    let (dw, dh, dmean) = first.map_or((0, 0, 0.0), |d| (d.width, d.height, d.mean));
    check("child_decodes_through_mf", first.is_some() && ph.err.is_none(), format!("{:?}", ph.err));
    row("child_decoded_size", format!("{dw}x{dh}"));
    check("child_decoded_size_is_right", dw == screen.px_w && dh == screen.px_h, format!("{dw}x{dh} against {}x{}", screen.px_w, screen.px_h));
    row("child_decoded_luma_mean", format!("{dmean:.1}"));
    check("child_decoded_not_black", dmean > 24.0, format!("mean {dmean:.1}"));
    let mut g2g: Vec<f64> = paints.iter().filter_map(|(t0, w)| seen_after(&ph, *t0, *w)).collect();
    row("child_g2g_samples", format!("{}/20", g2g.len()));
    row("child_color_changes_seen", format!("{} of 20 (15 needed)", g2g.len()));
    check("child_color_change_gives_new_frames", g2g.len() >= 15 && frames_after > frames_before, format!("{} of 20 changes seen, {} new frames", g2g.len(), frames_after - frames_before));
    row("child_g2g_p50_ms", format!("{:.1}", percentile(&mut g2g, 0.5)));
    row("child_g2g_p95_ms", format!("{:.1}", percentile(&mut g2g, 0.95)));
    check("child_decodes_after_the_keyframe", seen_after(&ph, after_key, false).is_some(), "no picture after the keyframe shows the paint");

    // Input into windows of our own.
    let target = make_window(w!("MossScreenTarget"), Some(click_proc), 560, 100, 420, 340);
    let edit = make_edit(target);
    pump(400);
    let (cx, cy, sx, sy) = client_center_on_screen(target);
    let to_pt = |px: i32| f64::from(px) / screen.scale;
    CLICK_DOWN.store(0, SeqCst);
    CLICK_UP.store(0, SeqCst);
    for (kind, ms) in [("move", 80u64), ("down", 80), ("up", 80)] {
        c.send(json!({"op": "input", "kind": kind, "button": "left", "x": to_pt(sx), "y": to_pt(sy), "clicks": 1}));
        pump(ms);
    }
    let clicked = pump_until(3.0, || CLICK_DOWN.load(SeqCst) == 1 && CLICK_UP.load(SeqCst) == 1);
    let (gx, gy) = (CLICK_X.load(SeqCst), CLICK_Y.load(SeqCst));
    row("child_input_click_position", format!("{gx},{gy} expected {cx},{cy}"));
    check("child_input_click", clicked && (gx - cx).abs() <= 1 && (gy - cy).abs() <= 1, format!("down={} up={} at {gx},{gy}", CLICK_DOWN.load(SeqCst), CLICK_UP.load(SeqCst)));
    // Typing into the edit control: a click on it, then a key with shift, then Unicode text.
    let (ex, ey) = window_center_on_screen(edit);
    for kind in ["move", "down", "up"] {
        c.send(json!({"op": "input", "kind": kind, "button": "left", "x": to_pt(ex), "y": to_pt(ey), "clicks": 1}));
        pump(80);
    }
    pump(200);
    c.send(json!({"op": "input", "kind": "keyDown", "code": 0, "flags": ["shift"]}));
    c.send(json!({"op": "input", "kind": "keyUp", "code": 0, "flags": ["shift"]}));
    let a = pump_until(3.0, || window_text(edit) == "A");
    check("child_input_key_shift_a", a, format!("the edit holds {:?}", window_text(edit)));
    // SAFETY: clears our own edit control.
    unsafe {
        let _ = SetWindowTextW(edit, w!(""));
    }
    c.send(json!({"op": "input", "kind": "text", "text": "aZ9\u{e9}"}));
    let t = pump_until(3.0, || window_text(edit) == "aZ9\u{e9}");
    check("child_input_text_unicode", t, format!("the edit holds {:?}", window_text(edit)));
    clipboard_rows(&c);
    let (shapes, moves) = c.st(|s| (s.cursor_shapes, s.cursor_events));
    row("child_cursor_events", moves);
    row("child_cursor_shapes", shapes);
    check("child_cursor_is_sent_apart", moves > 0 && shapes > 0, format!("{moves} moves, {shapes} shapes"));
    let errors = c.st(|s| s.errors.clone());
    row("child_error_lines", format!("{}{}", errors.len(), errors.first().map_or(String::new(), |e| format!(" first={e}"))));
    // SAFETY: our own window.
    unsafe {
        let _ = DestroyWindow(target);
    }
    pump(300);

    // A key and a button left held, then stop: the stream ends as stopped and nothing stays down.
    c.send(json!({"op": "input", "kind": "keyDown", "code": 56, "flags": []}));
    c.send(json!({"op": "input", "kind": "down", "button": "left", "x": to_pt(950), "y": to_pt(740), "clicks": 1}));
    pump(300);
    let held = key_down(i32::from(VK_SHIFT.0)) && key_down(i32::from(VK_LBUTTON.0));
    check("child_keys_are_held_before_stop", held, "the held key and button were not seen down");
    c.send(json!({"op": "stop"}));
    let stopped = c.wait_ev("stopped", 5.0);
    check("child_stop_event", stopped.as_ref().is_some_and(|s| s["reason"] == "requested"), format!("{stopped:?}"));
    pump(300);
    let ended = c.st(|s| s.ended.clone());
    check("child_stop_gives_ended_stopped", ended.as_deref() == Some("stopped"), format!("{ended:?}"));
    let still_held = key_down(i32::from(VK_SHIFT.0)) || key_down(i32::from(VK_LBUTTON.0));
    check("child_no_keys_left_held", !still_held, "a key or button is still down");

    // Stills: a narrow link.
    let st = start_video(&c, json!({"codec": "jpeg", "fps": 1, "scale": 0.5, "quality": 0.6, "maxKbps": 400}))?;
    row("child_stills_started", format!("{}x{} codec={}", st["width"], st["height"], st["codec"]));
    check("child_stills_half_size", st["codec"] == "jpeg" && st["width"].as_u64() == Some(u64::from(screen.px_w & !1) / 2) , format!("{}x{}", st["width"], st["height"]));
    let first = pump_until(6.0, || c.st(|s| !s.pictures.is_empty()));
    check("child_stills_first_picture", first, "no picture");
    let pic = c.st(|s| s.pictures.first().cloned());
    check("child_stills_picture_is_a_whole_jpeg", pic.as_ref().is_some_and(|p| p.whole && p.dims == Some((screen.px_w / 2, screen.px_h / 2))), format!("{pic:?}"));
    // The picture for the change arrives; the next 3 s are counted, ending before the stills plan's 5 s refresh of a stale view.
    let more = while_still(
        "child_stills",
        screen,
        |round| {
            let n = c.st(|s| s.pictures.len());
            let light = if round % 2 == 0 { 255 } else { 200 };
            paint(colour, light, light, light);
            let _ = pump_until(4.0, || c.st(|s| s.pictures.len()) > n);
            // Until a quiet 1.2 s: the pictures that belong to the change have all come.
            for _ in 0..6 {
                let n = c.st(|s| s.pictures.len());
                pump(1200);
                if c.st(|s| s.pictures.len()) == n {
                    break;
                }
            }
        },
        || c.st(|s| s.pictures.len()),
    );
    row("child_stills_pictures_in_3s_after_the_last_change_before_the_refresh", said(more, "pictures"));
    check("child_stills_still_screen_costs_nothing_in_3s_before_the_refresh", more == Some(0), said(more, "pictures"));
    let p1 = c.st(|s| s.pictures.len());
    paint(colour, 0, 0, 0);
    check("child_stills_change_sends_a_picture", pump_until(3.5, || c.st(|s| s.pictures.len()) > p1), "no picture after a change");

    c.send(json!({"op": "shutdown"}));
    let code = c.wait_exit(5.0);
    row("child_exit_code", format!("{code:?}"));
    check("child_exits_on_shutdown", code == Some(0), format!("{code:?}"));
    Some(())
}

fn gdi_fallback(helper: &std::path::Path, screen: &Screen, colour: HWND) {
    let Some(mut c) = Child::spawn(helper, &["--capture=gdi"]) else {
        check("child_gdi_spawn", false, "could not start");
        return;
    };
    if c.wait_ev("ready", 15.0).is_none() {
        check("child_gdi_ready", false, "no ready event");
        return;
    }
    paint(colour, 255, 255, 255);
    pump(300);
    let Some(st) = start_video(&c, json!({"fps": 15, "maxKbps": 3000})) else {
        check("child_gdi_started", false, "no started event");
        return;
    };
    row("child_gdi_started", format!("{}x{} codec={}", st["width"], st["height"], st["codec"]));
    let _ = pump_until(15.0, || c.st(|s| !s.frames.is_empty()));
    let mut paints: Vec<(Instant, bool)> = Vec::new();
    for i in 0..6 {
        let to_white = i % 2 == 1;
        pump(150);
        paints.push((Instant::now(), to_white));
        if to_white {
            paint(colour, 255, 255, 255);
        } else {
            paint(colour, 0, 0, 0);
        }
        pump(400);
    }
    pump(300);
    let ph = decode_phase(&c);
    phase_rows("child_gdi", &ph);
    let first = ph.pics.first().copied();
    let (dw, dh, mean) = first.map_or((0, 0, 0.0), |d| (d.width, d.height, d.mean));
    check("child_gdi_decodes", first.is_some() && dw == screen.px_w && dh == screen.px_h && mean > 24.0, format!("{dw}x{dh} mean {mean:.1} {:?}", ph.err));
    let seen = paints.iter().filter(|(t0, w)| seen_after(&ph, *t0, *w).is_some()).count();
    row("child_gdi_color_changes_seen", format!("{seen} of 6 (5 needed)"));
    check("child_gdi_color_change_gives_new_frames", seen >= 5, format!("{seen} of 6"));
    // The GDI path reads the cursor itself: move it, then see the position events, and the shape when the system shows a cursor.
    // SAFETY: plain cursor calls on the desktop of the runner.
    let showing = unsafe {
        let _ = SetCursorPos(300, 300);
        let mut ci = CURSORINFO { cbSize: std::mem::size_of::<CURSORINFO>() as u32, ..Default::default() };
        GetCursorInfo(&mut ci).is_ok() && ci.flags.0 & 1 != 0 && !ci.hCursor.is_invalid()
    };
    pump(600);
    unsafe {
        let _ = SetCursorPos(340, 330);
    }
    pump(800);
    let (moves, shapes) = c.st(|s| (s.cursor_events, s.cursor_shapes));
    row("child_gdi_cursor_events_and_shapes", format!("{moves} {shapes}"));
    row("child_gdi_system_shows_a_cursor", showing);
    row("child_gdi_cursor_image", c.st(|s| s.diag.iter().rev().find(|d| d.starts_with("cursor_image ")).map(|d| d.trim_start_matches("cursor_image ").to_string()).unwrap_or_else(|| "none".to_string())));
    check("child_gdi_cursor_position_is_sent", moves > 0, "no cursor events after the cursor moved");
    if showing {
        check("child_gdi_cursor_shape_is_sent_apart", shapes > 0, "the system shows a cursor and no shape was sent");
    }
    // Closing stdin ends the helper.
    c.close_stdin();
    let code = c.wait_exit(8.0);
    check("child_gdi_exits_when_stdin_closes", code == Some(0), format!("{code:?}"));
}

fn no_h264(helper: &std::path::Path, screen: &Screen) {
    let Some(mut c) = Child::spawn(helper, &["--no-h264"]) else {
        check("child_no_h264_spawn", false, "could not start");
        return;
    };
    let Some(ready) = c.wait_ev("ready", 15.0) else {
        check("child_no_h264_ready", false, "no ready event");
        return;
    };
    // The ready event says what the video will be, and why.
    row("child_no_h264_ready_video", format!("{}", ready["video"]));
    check("child_no_h264_ready_video_says_stills_and_why", ready["video"]["encoder"] == "stills" && ready["video"]["note"] == moss_screen::helper::NO_H264_LINE, format!("{}", ready["video"]));
    c.send(json!({"op": "encoders"}));
    let e = c.wait_ev("encoders", 5.0);
    check("child_no_h264_lists_no_encoder", e.as_ref().is_some_and(|e| e["encoders"].as_array().is_some_and(Vec::is_empty)), "an encoder was listed");
    let Some(st) = start_video(&c, json!({})) else {
        check("child_no_h264_started", false, "no started event");
        return;
    };
    check("child_no_h264_sends_stills", st["codec"] == "jpeg", format!("codec {}", st["codec"]));
    let first = pump_until(8.0, || c.st(|s| !s.pictures.is_empty()));
    let whole = c.st(|s| s.pictures.first().is_some_and(|p| p.whole && p.dims == Some((screen.px_w & !1, screen.px_h & !1))));
    check("child_no_h264_first_picture", first && whole, "no whole picture at the display's size");
    let notice = c.wait_ev("notice", 5.0);
    check("child_no_h264_notice_event_is_the_fixed_line", notice.as_ref().is_some_and(|n| n["text"] == moss_screen::helper::NO_H264_LINE), format!("{notice:?}"));
    let said = c.st(|s| s.errors.iter().any(|e| e.contains("no H.264")));
    check("child_no_h264_says_why", said, "no line about the encoder");
    c.send(json!({"op": "shutdown"}));
    check("child_no_h264_exits", c.wait_exit(5.0) == Some(0), "no clean exit");
}

fn main() {
    require_ci();
    // SAFETY: after this, every size and position the system gives is in physical pixels.
    unsafe {
        let _ = windows::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(windows::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let _ = MFStartup(MF_VERSION, MFSTARTUP_FULL);
    }
    let Some(helper) = find_helper() else {
        check("harness_finds_helper", false, "moss-screen.exe is not beside the harness");
        std::process::exit(1);
    };
    // SAFETY: plain system metrics.
    let (w, h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    let screen = Screen { px_w: w as u32, px_h: h as u32, scale: 1.0 };
    row("harness_screen", format!("{w}x{h}"));
    let colour = make_window(w!("MossScreenColour"), Some(plain_proc), 100, 100, 500, 400);
    let (_, _, mx, my) = client_center_on_screen(colour);
    PROBE_X.store(mx, SeqCst);
    PROBE_Y.store(my, SeqCst);
    pump(500);
    if std::env::args().nth(1).as_deref() == Some("long") {
        std::process::exit(if long_run::run(&helper, &screen, colour) { 0 } else { 1 });
    }
    if lifecycle(&helper, &screen, colour).is_none() {
        check("child_lifecycle_ran_to_the_end", false, "a step could not run");
    }
    gdi_fallback(&helper, &screen, colour);
    no_h264(&helper, &screen);
    let failed = FAILURES.load(SeqCst);
    row("harness_failed_rows", failed);
    std::process::exit(i32::from(failed > 0));
}
