//! The system's libopenh264, loaded with dlopen (never linked, never shipped). Only the C interface is used, through the
//! vtable of `ISVCEncoder` as codec_api.h's C section lays it out. `Initialize` takes the small `SEncParamBase`, so no
//! large parameter struct is mirrored here. CI compares every layout and enum below with the real header.

use super::{EncodedFrame, H264Encoder, ParamSets};
use std::ffi::{c_int, c_void, CString};

/// The sonames tried, in order.
const NAMES: [&str; 4] = ["libopenh264.so.7", "libopenh264.so.8", "libopenh264.so.6", "libopenh264.so"];

// Values from codec_api.h / codec_def.h.
pub const USAGE_CAMERA_VIDEO_REAL_TIME: i32 = 0;
pub const USAGE_SCREEN_CONTENT_REAL_TIME: i32 = 1;
pub const RC_BITRATE_MODE: i32 = 1;
pub const VIDEO_FORMAT_I420: i32 = 23;
pub const FRAME_TYPE_IDR: i32 = 1;
pub const FRAME_TYPE_SKIP: i32 = 4;
pub const OPTION_BITRATE: i32 = 5;
pub const OPTION_MAX_BITRATE: i32 = 6;
pub const SPATIAL_LAYER_ALL: i32 = 4;
const MAX_LAYER_NUM_OF_FRAME: usize = 128;

#[repr(C)]
pub struct ParamBase {
    pub usage: i32,
    pub width: i32,
    pub height: i32,
    pub bitrate: i32,
    pub rc_mode: i32,
    pub max_frame_rate: f32,
}

#[repr(C)]
pub struct SourcePicture {
    pub color_format: i32,
    pub stride: [i32; 4],
    pub data: [*mut u8; 4],
    pub width: i32,
    pub height: i32,
    pub timestamp: i64,
}

#[repr(C)]
pub struct LayerBsInfo {
    pub temporal_id: u8,
    pub spatial_id: u8,
    pub quality_id: u8,
    pub frame_type: i32,
    pub layer_type: u8,
    pub sub_seq_id: i32,
    pub nal_count: i32,
    pub nal_lengths: *mut i32,
    pub bs_buf: *mut u8,
}

#[repr(C)]
pub struct FrameBsInfo {
    pub layer_num: i32,
    pub layers: [LayerBsInfo; MAX_LAYER_NUM_OF_FRAME],
    pub frame_type: i32,
    pub frame_size: i32,
    pub timestamp: i64,
}

#[repr(C)]
pub struct BitrateInfo {
    pub layer: i32,
    pub bitrate: i32,
}

type Enc = *mut *const Vtbl;

// The slots are laid out as the header's C vtable has them; the ones this helper never calls are only there to keep the offsets.
#[allow(dead_code)]
#[repr(C)]
struct Vtbl {
    initialize: unsafe extern "C" fn(Enc, *const ParamBase) -> c_int,
    initialize_ext: unsafe extern "C" fn(Enc, *const c_void) -> c_int,
    get_default_params: unsafe extern "C" fn(Enc, *mut c_void) -> c_int,
    uninitialize: unsafe extern "C" fn(Enc) -> c_int,
    encode_frame: unsafe extern "C" fn(Enc, *const SourcePicture, *mut FrameBsInfo) -> c_int,
    encode_parameter_sets: unsafe extern "C" fn(Enc, *mut FrameBsInfo) -> c_int,
    force_intra_frame: unsafe extern "C" fn(Enc, bool) -> c_int,
    set_option: unsafe extern "C" fn(Enc, c_int, *mut c_void) -> c_int,
    get_option: unsafe extern "C" fn(Enc, c_int, *mut c_void) -> c_int,
}

type CreateFn = unsafe extern "C" fn(*mut Enc) -> c_int;
type DestroyFn = unsafe extern "C" fn(Enc);

struct Lib {
    handle: *mut c_void,
    create: CreateFn,
    destroy: DestroyFn,
}

fn load() -> Result<Lib, String> {
    unsafe {
        let mut handle = std::ptr::null_mut();
        for n in NAMES {
            let Ok(c) = CString::new(n) else { continue };
            handle = libc::dlopen(c.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
            if !handle.is_null() {
                break;
            }
        }
        if handle.is_null() {
            return Err("libopenh264 is not installed".to_string());
        }
        let sym = |name: &str| -> *mut c_void {
            match CString::new(name) {
                Ok(c) => libc::dlsym(handle, c.as_ptr()),
                Err(_) => std::ptr::null_mut(),
            }
        };
        let (create, destroy) = (sym("WelsCreateSVCEncoder"), sym("WelsDestroySVCEncoder"));
        if create.is_null() || destroy.is_null() {
            libc::dlclose(handle);
            return Err("libopenh264 has no encoder entry points".to_string());
        }
        Ok(Lib { handle, create: std::mem::transmute::<*mut c_void, CreateFn>(create), destroy: std::mem::transmute::<*mut c_void, DestroyFn>(destroy) })
    }
}

/// Whether a libopenh264 can be loaded here.
pub fn available() -> bool {
    match load() {
        Ok(l) => {
            unsafe { libc::dlclose(l.handle) };
            true
        }
        Err(_) => false,
    }
}

pub struct OpenH264 {
    lib: Lib,
    enc: Enc,
    width: usize,
    height: usize,
    info: Box<FrameBsInfo>,
    params: ParamSets,
}

// The encoder is used from one thread at a time (the stream's worker owns it).
unsafe impl Send for OpenH264 {}

pub fn open(width: u32, height: u32, kbps: u32, fps: u32) -> Result<Box<dyn H264Encoder>, String> {
    open_with(width, height, kbps, fps, RC_BITRATE_MODE, None)
}

/// Where the fields of the library's `SEncParamExt` are, as the real header gives them (the CI probe step prints them from a C program
/// compiled against it). Only the measuring harness uses this; the helper never does.
#[derive(Clone, Copy, Debug)]
pub struct ExtLayout {
    pub size: usize,
    pub usage: usize,
    pub pic_width: usize,
    pub pic_height: usize,
    pub target_bitrate: usize,
    pub rc_mode: usize,
    pub max_frame_rate: usize,
    pub enable_frame_skip: usize,
    pub spatial_layer_num: usize,
    pub layer0_width: usize,
    pub layer0_height: usize,
    pub layer0_frame_rate: usize,
    pub layer0_bitrate: usize,
}

/// The same encoder as `open`, with the rate-control mode chosen, and (with `ext`) started through `SEncParamExt` with
/// frame skipping switched off. `open` is `open_with(…, RC_BITRATE_MODE, None)`.
pub fn open_with(width: u32, height: u32, kbps: u32, fps: u32, rc_mode: i32, ext: Option<&ExtLayout>) -> Result<Box<dyn H264Encoder>, String> {
    let lib = load()?;
    let mut enc: Enc = std::ptr::null_mut();
    let rc = unsafe { (lib.create)(&mut enc) };
    if rc != 0 || enc.is_null() {
        unsafe { libc::dlclose(lib.handle) };
        return Err("libopenh264 would not create an encoder".to_string());
    }
    if let Some(l) = ext {
        let mut buf = vec![0u64; l.size.div_ceil(8)];
        let p = buf.as_mut_ptr() as *mut u8;
        let got = unsafe { ((**enc).get_default_params)(enc, p as *mut c_void) };
        let mut last = got;
        if got == 0 {
            unsafe {
                let i32_at = |off: usize, v: i32| std::ptr::write_unaligned(p.add(off) as *mut i32, v);
                let f32_at = |off: usize, v: f32| std::ptr::write_unaligned(p.add(off) as *mut f32, v);
                let bitrate = (kbps as i32).saturating_mul(1000);
                let rate = fps.max(1) as f32;
                i32_at(l.usage, USAGE_SCREEN_CONTENT_REAL_TIME);
                i32_at(l.pic_width, width as i32);
                i32_at(l.pic_height, height as i32);
                i32_at(l.target_bitrate, bitrate);
                i32_at(l.rc_mode, rc_mode);
                f32_at(l.max_frame_rate, rate);
                std::ptr::write_unaligned(p.add(l.enable_frame_skip), 0u8);
                i32_at(l.spatial_layer_num, 1);
                i32_at(l.layer0_width, width as i32);
                i32_at(l.layer0_height, height as i32);
                f32_at(l.layer0_frame_rate, rate);
                i32_at(l.layer0_bitrate, bitrate);
                last = ((**enc).initialize_ext)(enc, p as *const c_void);
            }
            if last == 0 {
                let info: Box<FrameBsInfo> = unsafe { Box::new(std::mem::zeroed()) };
                return Ok(Box::new(OpenH264 { lib, enc, width: width as usize, height: height as usize, info, params: ParamSets::default() }));
            }
            unsafe { ((**enc).uninitialize)(enc) };
        }
        unsafe {
            (lib.destroy)(enc);
            libc::dlclose(lib.handle);
        }
        return Err(format!("libopenh264 would not start through SEncParamExt (returned {last})"));
    }
    let mut last = 0;
    for usage in [USAGE_SCREEN_CONTENT_REAL_TIME, USAGE_CAMERA_VIDEO_REAL_TIME] {
        let p = ParamBase {
            usage,
            width: width as i32,
            height: height as i32,
            bitrate: (kbps as i32).saturating_mul(1000),
            rc_mode,
            max_frame_rate: fps.max(1) as f32,
        };
        last = unsafe { ((**enc).initialize)(enc, &p) };
        if last == 0 {
            let info: Box<FrameBsInfo> = unsafe { Box::new(std::mem::zeroed()) };
            return Ok(Box::new(OpenH264 { lib, enc, width: width as usize, height: height as usize, info, params: ParamSets::default() }));
        }
        unsafe { ((**enc).uninitialize)(enc) };
    }
    unsafe {
        (lib.destroy)(enc);
        libc::dlclose(lib.handle);
    }
    Err(format!("libopenh264 would not start at {width}x{height} (Initialize returned {last})"))
}

impl H264Encoder for OpenH264 {
    fn encode(&mut self, i420: &[u8], force_key: bool, timestamp_ms: i64) -> Result<Option<EncodedFrame>, String> {
        let ysz = self.width * self.height;
        if i420.len() < ysz * 3 / 2 {
            return Err("the picture is smaller than the encoder's size".to_string());
        }
        let base = i420.as_ptr() as *mut u8;
        let pic = SourcePicture {
            color_format: VIDEO_FORMAT_I420,
            stride: [self.width as i32, (self.width / 2) as i32, (self.width / 2) as i32, 0],
            data: [base, unsafe { base.add(ysz) }, unsafe { base.add(ysz + ysz / 4) }, std::ptr::null_mut()],
            width: self.width as i32,
            height: self.height as i32,
            timestamp: timestamp_ms,
        };
        unsafe {
            if force_key {
                ((**self.enc).force_intra_frame)(self.enc, true);
            }
            std::ptr::write_bytes(&mut *self.info as *mut FrameBsInfo, 0, 1);
            let rc = ((**self.enc).encode_frame)(self.enc, &pic, &mut *self.info);
            if rc != 0 {
                return Err(format!("libopenh264 EncodeFrame returned {rc}"));
            }
        }
        let info = &*self.info;
        if info.frame_type == FRAME_TYPE_SKIP || info.frame_type == 0 {
            return Ok(None);
        }
        let mut bytes: Vec<u8> = Vec::new();
        for layer in info.layers.iter().take((info.layer_num.max(0) as usize).min(MAX_LAYER_NUM_OF_FRAME)) {
            if layer.nal_lengths.is_null() || layer.bs_buf.is_null() || layer.nal_count <= 0 {
                continue;
            }
            let lens = unsafe { std::slice::from_raw_parts(layer.nal_lengths, layer.nal_count as usize) };
            let total: usize = lens.iter().map(|&l| l.max(0) as usize).sum();
            bytes.extend_from_slice(unsafe { std::slice::from_raw_parts(layer.bs_buf, total) });
        }
        if bytes.is_empty() {
            return Ok(None);
        }
        self.params.frame(&bytes, info.frame_type == FRAME_TYPE_IDR).map(Some)
    }

    fn set_bitrate(&mut self, kbps: u32) {
        let mut b = BitrateInfo { layer: SPATIAL_LAYER_ALL, bitrate: (kbps as i32).saturating_mul(1000) };
        unsafe {
            ((**self.enc).set_option)(self.enc, OPTION_MAX_BITRATE, &mut b as *mut BitrateInfo as *mut c_void);
            ((**self.enc).set_option)(self.enc, OPTION_BITRATE, &mut b as *mut BitrateInfo as *mut c_void);
        }
    }

    fn id(&self) -> &'static str {
        "openh264"
    }

    fn hardware(&self) -> bool {
        false
    }
}

impl Drop for OpenH264 {
    fn drop(&mut self) {
        unsafe {
            ((**self.enc).uninitialize)(self.enc);
            (self.lib.destroy)(self.enc);
            libc::dlclose(self.lib.handle);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{offset_of, size_of};

    /// CI prints the same `abi` lines from a C program compiled against the real header and compares them.
    #[test]
    fn abi_report() {
        println!("abi sizeof_SEncParamBase={}", size_of::<ParamBase>());
        println!("abi sizeof_SSourcePicture={}", size_of::<SourcePicture>());
        println!("abi off_SSourcePicture_pData={}", offset_of!(SourcePicture, data));
        println!("abi off_SSourcePicture_iPicWidth={}", offset_of!(SourcePicture, width));
        println!("abi off_SSourcePicture_uiTimeStamp={}", offset_of!(SourcePicture, timestamp));
        println!("abi sizeof_SLayerBSInfo={}", size_of::<LayerBsInfo>());
        println!("abi off_SLayerBSInfo_iNalCount={}", offset_of!(LayerBsInfo, nal_count));
        println!("abi off_SLayerBSInfo_pNalLengthInByte={}", offset_of!(LayerBsInfo, nal_lengths));
        println!("abi off_SLayerBSInfo_pBsBuf={}", offset_of!(LayerBsInfo, bs_buf));
        println!("abi sizeof_SFrameBSInfo={}", size_of::<FrameBsInfo>());
        println!("abi off_SFrameBSInfo_eFrameType={}", offset_of!(FrameBsInfo, frame_type));
        println!("abi sizeof_SBitrateInfo={}", size_of::<BitrateInfo>());
        println!("abi vtbl_slots={}", size_of::<Vtbl>() / size_of::<usize>());
        println!("abi CAMERA_VIDEO_REAL_TIME={USAGE_CAMERA_VIDEO_REAL_TIME}");
        println!("abi SCREEN_CONTENT_REAL_TIME={USAGE_SCREEN_CONTENT_REAL_TIME}");
        println!("abi RC_BITRATE_MODE={RC_BITRATE_MODE}");
        println!("abi videoFormatI420={VIDEO_FORMAT_I420}");
        println!("abi videoFrameTypeIDR={FRAME_TYPE_IDR}");
        println!("abi videoFrameTypeSkip={FRAME_TYPE_SKIP}");
        println!("abi ENCODER_OPTION_BITRATE={OPTION_BITRATE}");
        println!("abi ENCODER_OPTION_MAX_BITRATE={OPTION_MAX_BITRATE}");
        println!("abi SPATIAL_LAYER_ALL={SPATIAL_LAYER_ALL}");
        println!("abi MAX_LAYER_NUM_OF_FRAME={MAX_LAYER_NUM_OF_FRAME}");
    }

    #[test]
    fn without_the_library_the_rung_says_so() {
        // On a machine with libopenh264 this opens; on one without, it says why. Neither panics.
        match open(64, 64, 500, 30) {
            Ok(e) => assert_eq!(e.id(), "openh264"),
            Err(why) => assert!(why.contains("libopenh264")),
        }
    }
}
