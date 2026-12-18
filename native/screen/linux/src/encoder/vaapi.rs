//! Rung 1, VA-API H.264. libva and its driver are dlopened from the system. The rung looks for a render node whose driver
//! offers an H.264 encode entry point. This build has no VA-API encoder behind that check yet, so the rung always passes the
//! stream on to the next one and says why; no machine with a VA-API driver was available to prove an encoder on.

use super::H264Encoder;
use std::ffi::{c_int, c_void, CString};

const VA_PROFILE_H264_MAIN: c_int = 6;
const VA_PROFILE_H264_HIGH: c_int = 7;
const VA_PROFILE_H264_CONSTRAINED_BASELINE: c_int = 13;
const VA_ENTRYPOINT_ENC_SLICE: c_int = 6;
const VA_ENTRYPOINT_ENC_SLICE_LP: c_int = 8;

type GetDisplayDrm = unsafe extern "C" fn(c_int) -> *mut c_void;
type Initialize = unsafe extern "C" fn(*mut c_void, *mut c_int, *mut c_int) -> c_int;
type MaxNumEntrypoints = unsafe extern "C" fn(*mut c_void) -> c_int;
type QueryEntrypoints = unsafe extern "C" fn(*mut c_void, c_int, *mut c_int, *mut c_int) -> c_int;
type Terminate = unsafe extern "C" fn(*mut c_void) -> c_int;
type VendorString = unsafe extern "C" fn(*mut c_void) -> *const libc::c_char;

unsafe fn dl(names: &[&str]) -> *mut c_void {
    for n in names {
        let Ok(c) = CString::new(*n) else { continue };
        let h = libc::dlopen(c.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
        if !h.is_null() {
            return h;
        }
    }
    std::ptr::null_mut()
}

unsafe fn sym(h: *mut c_void, name: &str) -> *mut c_void {
    match CString::new(name) {
        Ok(c) => libc::dlsym(h, c.as_ptr()),
        Err(_) => std::ptr::null_mut(),
    }
}

/// The driver's name when some render node's VA-API driver offers H.264 encode.
pub fn offers_h264_encode() -> Result<String, String> {
    unsafe {
        let va = dl(&["libva.so.2", "libva.so"]);
        let drm = dl(&["libva-drm.so.2", "libva-drm.so"]);
        if va.is_null() || drm.is_null() {
            return Err("libva is not installed".to_string());
        }
        let (get, init, maxn, query, term, vendor) = (sym(drm, "vaGetDisplayDRM"), sym(va, "vaInitialize"), sym(va, "vaMaxNumEntrypoints"), sym(va, "vaQueryConfigEntrypoints"), sym(va, "vaTerminate"), sym(va, "vaQueryVendorString"));
        if [get, init, maxn, query, term, vendor].iter().any(|p| p.is_null()) {
            return Err("libva has no entry points to ask".to_string());
        }
        let get = std::mem::transmute::<*mut c_void, GetDisplayDrm>(get);
        let init = std::mem::transmute::<*mut c_void, Initialize>(init);
        let maxn = std::mem::transmute::<*mut c_void, MaxNumEntrypoints>(maxn);
        let query = std::mem::transmute::<*mut c_void, QueryEntrypoints>(query);
        let term = std::mem::transmute::<*mut c_void, Terminate>(term);
        let vendor = std::mem::transmute::<*mut c_void, VendorString>(vendor);
        let mut why = "no render device".to_string();
        for n in 128..136 {
            let Ok(path) = CString::new(format!("/dev/dri/renderD{n}")) else { continue };
            let fd = libc::open(path.as_ptr(), libc::O_RDWR | libc::O_CLOEXEC);
            if fd < 0 {
                continue;
            }
            let dpy = get(fd);
            let (mut major, mut minor) = (0, 0);
            if dpy.is_null() || init(dpy, &mut major, &mut minor) != 0 {
                libc::close(fd);
                why = "the VA-API driver would not start".to_string();
                continue;
            }
            let mut offered = false;
            let cap = maxn(dpy).clamp(1, 64) as usize;
            let mut list = vec![0 as c_int; cap];
            for profile in [VA_PROFILE_H264_CONSTRAINED_BASELINE, VA_PROFILE_H264_MAIN, VA_PROFILE_H264_HIGH] {
                let mut n = 0;
                if query(dpy, profile, list.as_mut_ptr(), &mut n) == 0 && list.iter().take(n.max(0) as usize).any(|&e| e == VA_ENTRYPOINT_ENC_SLICE || e == VA_ENTRYPOINT_ENC_SLICE_LP) {
                    offered = true;
                }
            }
            let v = vendor(dpy);
            let name = if v.is_null() { "a VA-API driver".to_string() } else { std::ffi::CStr::from_ptr(v).to_string_lossy().chars().take(80).collect() };
            term(dpy);
            libc::close(fd);
            if offered {
                return Ok(name);
            }
            why = "the VA-API driver has no H.264 encode".to_string();
        }
        Err(why)
    }
}

pub fn open(_width: u32, _height: u32, _kbps: u32, _fps: u32) -> Result<Box<dyn H264Encoder>, String> {
    offers_h264_encode().map_err(|w| format!("VA-API: {w}"))?;
    Err("VA-API offers H.264 encode but this build has no VA-API encoder".to_string())
}
