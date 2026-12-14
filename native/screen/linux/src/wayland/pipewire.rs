//! The PipeWire end of a Wayland watch: libpipewire-0.3 loaded with dlopen (never linked, never shipped), a stream that reads the node
//! the portal handed over on the portal's own PipeWire connection (`OpenPipeWireRemote`'s fd). Only MemFd and MemPtr buffers are asked
//! for; the picture (BGRx, RGBx, BGRA or RGBA) is copied out as BGRA, the damage regions say whether it changed, and the cursor arrives
//! as metadata (position, hotspot and, when it changed, its picture), never in the picture.

use super::pod::{self, VideoFormat};
use std::ffi::{c_char, c_int, c_void, CString};
use std::os::fd::{IntoRawFd, OwnedFd};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

pub const LIB_NAME: &str = "libpipewire-0.3.so.0";

const PW_DIRECTION_INPUT: u32 = 0;
const PW_STREAM_FLAG_AUTOCONNECT: u32 = 1 << 0;
const PW_STREAM_FLAG_MAP_BUFFERS: u32 = 1 << 2;
pub const PW_STREAM_STATE_ERROR: i32 = -1;
pub const PW_STREAM_STATE_STREAMING: i32 = 3;
const PW_VERSION_STREAM_EVENTS: u32 = 2;

#[repr(C)]
pub struct PwStreamEvents {
    pub version: u32,
    pub destroy: Option<unsafe extern "C" fn(*mut c_void)>,
    pub state_changed: Option<unsafe extern "C" fn(*mut c_void, c_int, c_int, *const c_char)>,
    pub control_info: Option<unsafe extern "C" fn(*mut c_void, u32, *const c_void)>,
    pub io_changed: Option<unsafe extern "C" fn(*mut c_void, u32, *mut c_void, u32)>,
    pub param_changed: Option<unsafe extern "C" fn(*mut c_void, u32, *const c_void)>,
    pub add_buffer: Option<unsafe extern "C" fn(*mut c_void, *mut c_void)>,
    pub remove_buffer: Option<unsafe extern "C" fn(*mut c_void, *mut c_void)>,
    pub process: Option<unsafe extern "C" fn(*mut c_void)>,
    pub drained: Option<unsafe extern "C" fn(*mut c_void)>,
    pub command: Option<unsafe extern "C" fn(*mut c_void, *const c_void)>,
    pub trigger_done: Option<unsafe extern "C" fn(*mut c_void)>,
}

/// `struct pw_buffer`'s first member; the rest is not read.
#[repr(C)]
pub struct PwBuffer {
    pub buffer: *mut SpaBuffer,
}

#[repr(C)]
pub struct SpaBuffer {
    pub n_metas: u32,
    pub n_datas: u32,
    pub metas: *mut SpaMeta,
    pub datas: *mut SpaData,
}

#[repr(C)]
pub struct SpaMeta {
    pub type_: u32,
    pub size: u32,
    pub data: *mut c_void,
}

#[repr(C)]
pub struct SpaData {
    pub type_: u32,
    pub flags: u32,
    pub fd: i64,
    pub mapoffset: u32,
    pub maxsize: u32,
    pub data: *mut c_void,
    pub chunk: *mut SpaChunk,
}

#[repr(C)]
pub struct SpaChunk {
    pub offset: u32,
    pub size: u32,
    pub stride: i32,
    pub flags: i32,
}

#[repr(C)]
pub struct SpaMetaRegion {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[repr(C)]
pub struct SpaMetaCursor {
    pub id: u32,
    pub flags: u32,
    pub x: i32,
    pub y: i32,
    pub hot_x: i32,
    pub hot_y: i32,
    pub bitmap_offset: u32,
}

#[repr(C)]
pub struct SpaMetaBitmap {
    pub format: u32,
    pub width: u32,
    pub height: u32,
    pub stride: i32,
    pub offset: u32,
}

type P = *mut c_void;

#[allow(clippy::type_complexity)]
pub struct Lib {
    init: unsafe extern "C" fn(*mut c_int, *mut *mut *mut c_char),
    version: unsafe extern "C" fn() -> *const c_char,
    tl_new: unsafe extern "C" fn(*const c_char, *const c_void) -> P,
    tl_get_loop: unsafe extern "C" fn(P) -> P,
    tl_start: unsafe extern "C" fn(P) -> c_int,
    tl_stop: unsafe extern "C" fn(P),
    tl_lock: unsafe extern "C" fn(P),
    tl_unlock: unsafe extern "C" fn(P),
    tl_destroy: unsafe extern "C" fn(P),
    ctx_new: unsafe extern "C" fn(P, P, usize) -> P,
    ctx_destroy: unsafe extern "C" fn(P),
    ctx_connect_fd: unsafe extern "C" fn(P, c_int, P, usize) -> P,
    core_disconnect: unsafe extern "C" fn(P) -> c_int,
    props_new_string: unsafe extern "C" fn(*const c_char) -> P,
    stream_new: unsafe extern "C" fn(P, *const c_char, P) -> P,
    stream_add_listener: unsafe extern "C" fn(P, P, *const PwStreamEvents, P),
    stream_connect: unsafe extern "C" fn(P, u32, u32, u32, *const *const c_void, u32) -> c_int,
    stream_disconnect: unsafe extern "C" fn(P) -> c_int,
    stream_destroy: unsafe extern "C" fn(P),
    stream_update_params: unsafe extern "C" fn(P, *const *const c_void, u32) -> c_int,
    stream_dequeue: unsafe extern "C" fn(P) -> *mut PwBuffer,
    stream_queue: unsafe extern "C" fn(P, *mut PwBuffer) -> c_int,
}

unsafe impl Send for Lib {}
unsafe impl Sync for Lib {}

static LIB: OnceLock<Result<Lib, String>> = OnceLock::new();

unsafe fn sym<T: Copy>(h: *mut c_void, name: &str) -> Result<T, String> {
    let c = CString::new(name).map_err(|e| e.to_string())?;
    let p = libc::dlsym(h, c.as_ptr());
    if p.is_null() {
        return Err(format!("libpipewire has no {name}"));
    }
    Ok(std::mem::transmute_copy::<*mut c_void, T>(&p))
}

fn open() -> Result<Lib, String> {
    unsafe {
        let c = CString::new(LIB_NAME).map_err(|e| e.to_string())?;
        let h = libc::dlopen(c.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
        if h.is_null() {
            return Err(super::lines::NO_PIPEWIRE.to_string());
        }
        let lib = Lib {
            init: sym(h, "pw_init")?,
            version: sym(h, "pw_get_library_version")?,
            tl_new: sym(h, "pw_thread_loop_new")?,
            tl_get_loop: sym(h, "pw_thread_loop_get_loop")?,
            tl_start: sym(h, "pw_thread_loop_start")?,
            tl_stop: sym(h, "pw_thread_loop_stop")?,
            tl_lock: sym(h, "pw_thread_loop_lock")?,
            tl_unlock: sym(h, "pw_thread_loop_unlock")?,
            tl_destroy: sym(h, "pw_thread_loop_destroy")?,
            ctx_new: sym(h, "pw_context_new")?,
            ctx_destroy: sym(h, "pw_context_destroy")?,
            ctx_connect_fd: sym(h, "pw_context_connect_fd")?,
            core_disconnect: sym(h, "pw_core_disconnect")?,
            props_new_string: sym(h, "pw_properties_new_string")?,
            stream_new: sym(h, "pw_stream_new")?,
            stream_add_listener: sym(h, "pw_stream_add_listener")?,
            stream_connect: sym(h, "pw_stream_connect")?,
            stream_disconnect: sym(h, "pw_stream_disconnect")?,
            stream_destroy: sym(h, "pw_stream_destroy")?,
            stream_update_params: sym(h, "pw_stream_update_params")?,
            stream_dequeue: sym(h, "pw_stream_dequeue_buffer")?,
            stream_queue: sym(h, "pw_stream_queue_buffer")?,
        };
        (lib.init)(std::ptr::null_mut(), std::ptr::null_mut());
        Ok(lib)
    }
}

/// The library, loaded once; the error is the plain line for the person.
pub fn lib() -> Result<&'static Lib, String> {
    LIB.get_or_init(open).as_ref().map_err(|e| e.clone())
}

/// Whether the system has libpipewire-0.3, and its version.
pub fn available() -> Option<String> {
    let l = lib().ok()?;
    let v = unsafe { (l.version)() };
    if v.is_null() {
        return Some(String::new());
    }
    Some(unsafe { std::ffi::CStr::from_ptr(v) }.to_string_lossy().into_owned())
}

/// The newest picture, as BGRA.
#[derive(Clone, Default)]
pub struct Picture {
    pub bgra: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// The cursor as the stream's metadata said it last.
#[derive(Clone, Default, PartialEq)]
pub struct CursorState {
    pub visible: bool,
    pub x: i32,
    pub y: i32,
    pub hot_x: i32,
    pub hot_y: i32,
    /// A new picture (RGBA, width, height), when it changed.
    pub shape: Option<(Vec<u8>, u32, u32)>,
}

/// What the PipeWire thread hands the stream worker.
#[derive(Default)]
pub struct Shared {
    pub picture: Mutex<Option<Picture>>,
    /// A picture arrived with damage (or with no damage metadata at all) since the worker last looked.
    pub changed: AtomicBool,
    pub frames: AtomicU64,
    pub damaged_frames: AtomicU64,
    pub undamaged_frames: AtomicU64,
    pub damage_meta_seen: AtomicBool,
    pub cursor_meta_seen: AtomicBool,
    pub cursor: Mutex<Option<CursorState>>,
    pub cursor_changed: AtomicBool,
    pub state: AtomicI32,
    pub error: Mutex<Option<String>>,
    pub format: Mutex<Option<VideoFormat>>,
    pub bad_format: AtomicBool,
}

struct Ctx {
    lib: &'static Lib,
    stream: P,
    shared: Arc<Shared>,
    scratch: Vec<u8>,
}

/// 8-byte aligned copies of the pods (SPA reads them as structs).
fn aligned(b: &[u8]) -> Vec<u64> {
    let mut v = vec![0u64; b.len().div_ceil(8)];
    unsafe { std::ptr::copy_nonoverlapping(b.as_ptr(), v.as_mut_ptr() as *mut u8, b.len()) };
    v
}

unsafe extern "C" fn on_state(data: *mut c_void, _old: c_int, state: c_int, error: *const c_char) {
    let ctx = &*(data as *const Ctx);
    ctx.shared.state.store(state, Ordering::SeqCst);
    if state == PW_STREAM_STATE_ERROR {
        let why = if error.is_null() { "unknown".to_string() } else { std::ffi::CStr::from_ptr(error).to_string_lossy().chars().take(120).collect() };
        *ctx.shared.error.lock().unwrap_or_else(|e| e.into_inner()) = Some(why);
    }
}

unsafe extern "C" fn on_param(data: *mut c_void, id: u32, param: *const c_void) {
    if id != pod::SPA_PARAM_FORMAT || param.is_null() {
        return;
    }
    let ctx = &*(data as *const Ctx);
    let size = *(param as *const u32) as usize;
    let bytes = std::slice::from_raw_parts(param as *const u8, size + 8);
    let Some(f) = pod::parse_format(bytes) else { return };
    if !pod::FORMATS.contains(&f.format) {
        ctx.shared.bad_format.store(true, Ordering::SeqCst);
        return;
    }
    *ctx.shared.format.lock().unwrap_or_else(|e| e.into_inner()) = Some(f);
    let pods = [aligned(&pod::buffers()), aligned(&pod::meta_damage()), aligned(&pod::meta_cursor())];
    let ptrs: Vec<*const c_void> = pods.iter().map(|p| p.as_ptr() as *const c_void).collect();
    (ctx.lib.stream_update_params)(ctx.stream, ptrs.as_ptr(), ptrs.len() as u32);
}

unsafe fn meta(buf: &SpaBuffer, kind: u32) -> Option<&SpaMeta> {
    if buf.metas.is_null() {
        return None;
    }
    (0..buf.n_metas as usize).map(|i| &*buf.metas.add(i)).find(|m| m.type_ == kind && !m.data.is_null())
}

unsafe extern "C" fn on_process(data: *mut c_void) {
    let ctx = &mut *(data as *mut Ctx);
    // The newest buffer only: older ones go straight back.
    let mut newest: *mut PwBuffer = std::ptr::null_mut();
    loop {
        let b = (ctx.lib.stream_dequeue)(ctx.stream);
        if b.is_null() {
            break;
        }
        if !newest.is_null() {
            (ctx.lib.stream_queue)(ctx.stream, newest);
        }
        newest = b;
    }
    if newest.is_null() {
        return;
    }
    read_buffer(ctx, &*(*newest).buffer);
    (ctx.lib.stream_queue)(ctx.stream, newest);
}

unsafe fn read_buffer(ctx: &mut Ctx, buf: &SpaBuffer) {
    let shared = ctx.shared.clone();
    if let Some(m) = meta(buf, pod::SPA_META_CURSOR) {
        shared.cursor_meta_seen.store(true, Ordering::SeqCst);
        if (m.size as usize) >= std::mem::size_of::<SpaMetaCursor>() {
            let c = &*(m.data as *const SpaMetaCursor);
            let mut state = CursorState { visible: c.id != 0, x: c.x, y: c.y, hot_x: c.hot_x, hot_y: c.hot_y, shape: None };
            let bo = c.bitmap_offset as usize;
            if c.id != 0 && bo >= std::mem::size_of::<SpaMetaCursor>() && bo + std::mem::size_of::<SpaMetaBitmap>() <= m.size as usize {
                let bm = &*((m.data as *const u8).add(bo) as *const SpaMetaBitmap);
                let (w, h, stride) = (bm.width as usize, bm.height as usize, bm.stride.max(0) as usize);
                let px_at = bo + bm.offset as usize;
                if w > 0 && h > 0 && w <= 256 && h <= 256 && stride >= w * 4 && px_at + stride * (h - 1) + w * 4 <= m.size as usize {
                    let src = std::slice::from_raw_parts((m.data as *const u8).add(px_at), stride * (h - 1) + w * 4);
                    let mut bgra = Vec::new();
                    if pod::to_bgra(src, bm.format, w, h, stride, &mut bgra) {
                        let rgba: Vec<u8> = bgra.as_chunks::<4>().0.iter().flat_map(|p| [p[2], p[1], p[0], p[3]]).collect();
                        state.shape = Some((rgba, w as u32, h as u32));
                    }
                }
            }
            let mut slot = shared.cursor.lock().unwrap_or_else(|e| e.into_inner());
            let changed = match slot.as_ref() {
                None => true,
                Some(old) => old.visible != state.visible || old.x != state.x || old.y != state.y || state.shape.is_some(),
            };
            if changed {
                *slot = Some(state);
                shared.cursor_changed.store(true, Ordering::SeqCst);
            }
        }
    }
    if buf.n_datas == 0 || buf.datas.is_null() {
        return;
    }
    let d = &*buf.datas;
    if d.data.is_null() || d.chunk.is_null() {
        return;
    }
    let chunk = &*d.chunk;
    if chunk.size == 0 {
        // A buffer with no picture (the cursor moved, nothing else).
        return;
    }
    let Some(f) = *shared.format.lock().unwrap_or_else(|e| e.into_inner()) else { return };
    let stride = if chunk.stride > 0 { chunk.stride as usize } else { f.width as usize * 4 };
    let offset = (chunk.offset % d.maxsize.max(1)) as usize;
    let avail = (d.maxsize as usize).saturating_sub(offset);
    let src = std::slice::from_raw_parts((d.data as *const u8).add(offset), avail);
    let damaged = match meta(buf, pod::SPA_META_VIDEO_DAMAGE) {
        None => true,
        Some(m) => {
            shared.damage_meta_seen.store(true, Ordering::SeqCst);
            let n = m.size as usize / std::mem::size_of::<SpaMetaRegion>();
            let regions = std::slice::from_raw_parts(m.data as *const SpaMetaRegion, n);
            regions.iter().take_while(|r| r.width > 0 && r.height > 0).count() > 0
        }
    };
    shared.frames.fetch_add(1, Ordering::SeqCst);
    if !damaged {
        shared.undamaged_frames.fetch_add(1, Ordering::SeqCst);
        if shared.picture.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
            return;
        }
    } else {
        shared.damaged_frames.fetch_add(1, Ordering::SeqCst);
    }
    if !pod::to_bgra(src, f.format, f.width as usize, f.height as usize, stride, &mut ctx.scratch) {
        return;
    }
    let mut slot = shared.picture.lock().unwrap_or_else(|e| e.into_inner());
    let pic = slot.get_or_insert_with(Picture::default);
    std::mem::swap(&mut pic.bgra, &mut ctx.scratch);
    pic.width = f.width;
    pic.height = f.height;
    shared.changed.store(true, Ordering::SeqCst);
}

static EVENTS: PwStreamEvents = PwStreamEvents {
    version: PW_VERSION_STREAM_EVENTS,
    destroy: None,
    state_changed: Some(on_state),
    control_info: None,
    io_changed: None,
    param_changed: Some(on_param),
    add_buffer: None,
    remove_buffer: None,
    process: Some(on_process),
    drained: None,
    command: None,
    trigger_done: None,
};

/// A running stream on its own PipeWire thread. Dropping it disconnects and frees everything.
pub struct Stream {
    lib: &'static Lib,
    tloop: P,
    context: P,
    core: P,
    stream: P,
    _hook: Box<[u64; 8]>,
    ctx: *mut Ctx,
    shared: Arc<Shared>,
}

unsafe impl Send for Stream {}

impl Stream {
    /// Connects to the PipeWire daemon behind `fd` (the portal's remote) and reads node `node_id`.
    pub fn connect(fd: OwnedFd, node_id: u32) -> Result<Stream, String> {
        let lib = lib()?;
        let shared = Arc::new(Shared::default());
        unsafe {
            let name = CString::new("moss-screen").unwrap_or_default();
            let tloop = (lib.tl_new)(name.as_ptr(), std::ptr::null());
            if tloop.is_null() {
                return Err("PipeWire's thread loop didn't start".into());
            }
            let context = (lib.ctx_new)((lib.tl_get_loop)(tloop), std::ptr::null_mut(), 0);
            if context.is_null() {
                (lib.tl_destroy)(tloop);
                return Err("PipeWire's context didn't start".into());
            }
            if (lib.tl_start)(tloop) < 0 {
                (lib.ctx_destroy)(context);
                (lib.tl_destroy)(tloop);
                return Err("PipeWire's thread loop didn't start".into());
            }
            (lib.tl_lock)(tloop);
            let core = (lib.ctx_connect_fd)(context, fd.into_raw_fd(), std::ptr::null_mut(), 0);
            if core.is_null() {
                (lib.tl_unlock)(tloop);
                (lib.tl_stop)(tloop);
                (lib.ctx_destroy)(context);
                (lib.tl_destroy)(tloop);
                return Err("the desktop's PipeWire connection was refused".into());
            }
            let props = CString::new("media.type=Video media.category=Capture media.role=Screen").unwrap_or_default();
            let stream = (lib.stream_new)(core, name.as_ptr(), (lib.props_new_string)(props.as_ptr()));
            let mut hook: Box<[u64; 8]> = Box::new([0; 8]);
            let ctx = Box::into_raw(Box::new(Ctx { lib, stream, shared: shared.clone(), scratch: Vec::new() }));
            let mut s = Stream { lib, tloop, context, core, stream, _hook: Box::new([0; 8]), ctx, shared: shared.clone() };
            if stream.is_null() {
                (lib.tl_unlock)(tloop);
                return Err("PipeWire's stream didn't start".into());
            }
            (lib.stream_add_listener)(stream, hook.as_mut_ptr() as P, &EVENTS, ctx as P);
            s._hook = hook;
            let enum_format = aligned(&pod::enum_format());
            let params = [enum_format.as_ptr() as *const c_void];
            let r = (lib.stream_connect)(stream, PW_DIRECTION_INPUT, node_id, PW_STREAM_FLAG_AUTOCONNECT | PW_STREAM_FLAG_MAP_BUFFERS, params.as_ptr(), 1);
            (lib.tl_unlock)(tloop);
            if r < 0 {
                return Err(format!("PipeWire refused the stream ({r})"));
            }
            Ok(s)
        }
    }

    pub fn shared(&self) -> &Arc<Shared> {
        &self.shared
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        unsafe {
            let l = self.lib;
            (l.tl_lock)(self.tloop);
            if !self.stream.is_null() {
                (l.stream_disconnect)(self.stream);
                (l.stream_destroy)(self.stream);
            }
            if !self.core.is_null() {
                (l.core_disconnect)(self.core);
            }
            (l.tl_unlock)(self.tloop);
            (l.tl_stop)(self.tloop);
            (l.ctx_destroy)(self.context);
            (l.tl_destroy)(self.tloop);
            drop(Box::from_raw(self.ctx));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The layouts CI compares with the real headers (`cargo test --lib pw_report -- --nocapture`).
    #[test]
    fn pw_report() {
        println!("spa sizeof_spa_buffer={}", std::mem::size_of::<SpaBuffer>());
        println!("spa sizeof_spa_meta={}", std::mem::size_of::<SpaMeta>());
        println!("spa sizeof_spa_data={}", std::mem::size_of::<SpaData>());
        println!("spa sizeof_spa_chunk={}", std::mem::size_of::<SpaChunk>());
        println!("spa sizeof_spa_meta_region_rs={}", std::mem::size_of::<SpaMetaRegion>());
        println!("spa sizeof_spa_meta_cursor_rs={}", std::mem::size_of::<SpaMetaCursor>());
        println!("spa sizeof_spa_meta_bitmap_rs={}", std::mem::size_of::<SpaMetaBitmap>());
        println!("spa sizeof_pw_stream_events={}", std::mem::size_of::<PwStreamEvents>());
        println!("spa PW_VERSION_STREAM_EVENTS={PW_VERSION_STREAM_EVENTS}");
        println!("spa PW_STREAM_FLAG_AUTOCONNECT={PW_STREAM_FLAG_AUTOCONNECT}");
        println!("spa PW_STREAM_FLAG_MAP_BUFFERS={PW_STREAM_FLAG_MAP_BUFFERS}");
        println!("spa PW_DIRECTION_INPUT={PW_DIRECTION_INPUT}");
        println!("spa PW_STREAM_STATE_STREAMING={PW_STREAM_STATE_STREAMING}");
        println!("spa PW_STREAM_STATE_ERROR={PW_STREAM_STATE_ERROR}");
        println!("spa sizeof_spa_hook_fits={}", (std::mem::size_of::<[u64; 8]>() >= 48) as u32);
    }

    #[test]
    fn the_rust_struct_sizes_match_the_pod_module_s() {
        assert_eq!(std::mem::size_of::<SpaMetaRegion>() as u32, pod::META_REGION_SIZE);
        assert_eq!(std::mem::size_of::<SpaMetaCursor>() as u32, pod::META_CURSOR_SIZE);
        assert_eq!(std::mem::size_of::<SpaMetaBitmap>() as u32, pod::META_BITMAP_SIZE);
    }
}
