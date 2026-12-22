//! H.264 through Media Foundation: a hardware encoder MFT when the system lists one that works, else Microsoft's software
//! encoder. Low latency, constant bitrate, the bitrate from the pacer, a keyframe on request, Annex B out with SPS and PPS in
//! band before each keyframe. The GOP size is set before the media types: the software MFT otherwise keeps its own 30-frame
//! GOP and sends an IDR every second regardless of the pacer.

use moss_screen_core::annexb;
use moss_screen_core::events::EncoderInfo;
use std::ffi::c_void;
use std::mem::ManuallyDrop;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use windows::core::{w, Interface, GUID, PWSTR};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::LibraryLoader::LoadLibraryW;
use windows::Win32::System::Variant::VARIANT;

/// The id of Microsoft's software encoder in the `encoders` list.
pub const SOFTWARE_ID: &str = "microsoft-software";
/// The most the GOP is set to (frames between keyframes the encoder makes on its own).
const GOP_FRAMES: u32 = 1000;

/// Why no encoder could be made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenError {
    /// This Windows has no H.264 encoder (an N edition without Microsoft's Media Feature Pack, or Media Foundation missing).
    NoH264,
    Failed(String),
}

fn fail(what: &str, e: windows::core::Error) -> String {
    format!("{what} ({:#010x})", e.code().0 as u32)
}

/// Whether Media Foundation's own library is on this computer. It is delay-loaded, so nothing of it may be called before this
/// says yes.
pub fn available() -> bool {
    // SAFETY: loads a system library by name.
    unsafe { LoadLibraryW(w!("mfplat.dll")) }.is_ok()
}

/// COM for the calling thread; every thread that makes or uses an encoder calls this first.
pub fn init_thread() {
    // SAFETY: a plain call; a thread that already has COM answers with a code we do not need.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

/// Starts Media Foundation for the process, once. False when it is missing or does not start.
pub fn startup() -> bool {
    static STARTED: OnceLock<bool> = OnceLock::new();
    *STARTED.get_or_init(|| {
        // SAFETY: mfplat.dll is there (checked first); MFStartup is called once.
        available() && unsafe { MFStartup(MF_VERSION, MFSTARTUP_FULL) }.is_ok()
    })
}

fn guid_text(g: &GUID) -> String {
    format!(
        "{:08X}-{:04X}-{:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}",
        g.data1, g.data2, g.data3, g.data4[0], g.data4[1], g.data4[2], g.data4[3], g.data4[4], g.data4[5], g.data4[6], g.data4[7]
    )
}

/// One encoded picture: Annex B bytes (SPS and PPS first when it is a keyframe), whether it is a keyframe, and the timestamp
/// it was given, in microseconds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncodedFrame {
    pub data: Vec<u8>,
    pub key: bool,
    pub ts_us: i64,
}

/// The `codecString` of a config from an SPS NAL unit (without its start code): `avc1.` and the profile, the constraint flags
/// and the level as three hex bytes.
pub fn codec_string(sps: &[u8]) -> Option<String> {
    (sps.len() >= 4 && annexb::nal_type(sps) == 7).then(|| format!("avc1.{:02X}{:02X}{:02X}", sps[1], sps[2], sps[3]))
}

struct Hardware {
    info: EncoderInfo,
    activate: IMFActivate,
}

fn hardware_encoders() -> Vec<Hardware> {
    let mut found = Vec::new();
    if !startup() {
        return found;
    }
    let input = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_NV12 };
    let output = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_H264 };
    let mut acts: *mut Option<IMFActivate> = std::ptr::null_mut();
    let mut n = 0u32;
    // SAFETY: the out parameters are valid; each activation object is moved out of the array once and the array is freed.
    unsafe {
        if MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER, Some(&input), Some(&output), &mut acts, &mut n).is_err() {
            return found;
        }
        if acts.is_null() {
            return found;
        }
        for i in 0..n as usize {
            let Some(activate) = std::ptr::read(acts.add(i)) else { continue };
            let id = activate.GetGUID(&MFT_TRANSFORM_CLSID_Attribute).map(|g| guid_text(&g)).unwrap_or_else(|_| format!("hardware-{i}"));
            let mut name_ptr = PWSTR(std::ptr::null_mut());
            let mut len = 0u32;
            let name = if activate.GetAllocatedString(&MFT_FRIENDLY_NAME_Attribute, &mut name_ptr, &mut len).is_ok() && !name_ptr.is_null() {
                let s = name_ptr.to_string().unwrap_or_default();
                CoTaskMemFree(Some(name_ptr.0 as *const c_void));
                s
            } else {
                String::new()
            };
            let name = if name.is_empty() { "Hardware H.264 encoder".to_string() } else { name };
            found.push(Hardware { info: EncoderInfo { id, name, codec: "avc1".to_string(), hardware: true }, activate });
        }
        CoTaskMemFree(Some(acts as *const c_void));
    }
    found
}

fn software_info() -> EncoderInfo {
    EncoderInfo { id: SOFTWARE_ID.to_string(), name: "Microsoft H.264 Encoder (software)".to_string(), codec: "avc1".to_string(), hardware: false }
}

fn software_transform() -> Result<IMFTransform, OpenError> {
    if !startup() {
        return Err(OpenError::NoH264);
    }
    // SAFETY: instantiates a system COM class.
    unsafe { CoCreateInstance::<_, IMFTransform>(&CLSID_MSH264EncoderMFT, None, CLSCTX_INPROC_SERVER) }.map_err(|_| OpenError::NoH264)
}

/// The H.264 encoders on this computer, hardware first. Empty when there is none.
pub fn list() -> Vec<EncoderInfo> {
    init_thread();
    let mut out: Vec<EncoderInfo> = hardware_encoders().into_iter().map(|h| h.info).collect();
    if software_transform().is_ok() {
        out.push(software_info());
    }
    out
}

pub struct H264Encoder {
    xform: IMFTransform,
    api: Option<ICodecAPI>,
    events: Option<IMFMediaEventGenerator>,
    info: EncoderInfo,
    width: u32,
    height: u32,
    frame_duration: i64,
    sps: Option<Vec<u8>>,
    pps: Option<Vec<u8>>,
    /// Asynchronous encoders: how many `METransformNeedInput` events are not yet answered.
    need_input: u32,
    /// Pictures given to the encoder and pictures taken from it (the stream's lag is the difference).
    pub inputs: u64,
    pub outputs: u64,
    /// What each codec setting answered when it was made, as `name=ok` or `name=0x…`, for the CI diagnostics.
    pub settings: Vec<String>,
}

impl H264Encoder {
    /// An encoder for pictures of `width` by `height` (even) at `fps` and `kbps`. `wanted` is an id from `list`: that encoder
    /// first. With `allow_hardware` false only the software encoder is tried.
    pub fn open(width: u32, height: u32, fps: u32, kbps: u32, wanted: Option<&str>, allow_hardware: bool) -> Result<H264Encoder, OpenError> {
        init_thread();
        let want_software = wanted == Some(SOFTWARE_ID);
        if allow_hardware && !want_software {
            let mut hw = hardware_encoders();
            // The one asked for goes first.
            if let Some(id) = wanted {
                hw.sort_by_key(|h| h.info.id != id);
            }
            for h in hw {
                // A hardware encoder is proved first with a short trial of its own (some drivers list an encoder that then
                // produces nothing); the stream gets a fresh one.
                // SAFETY: activates the MFT the system listed.
                let Ok(t) = (unsafe { h.activate.ActivateObject::<IMFTransform>() }) else { continue };
                let Ok(mut trial) = Self::build(t, h.info.clone(), width, height, fps, kbps) else { continue };
                if !trial.proves_itself() {
                    continue;
                }
                drop(trial);
                // SAFETY: as above.
                let Ok(t) = (unsafe { h.activate.ActivateObject::<IMFTransform>() }) else { continue };
                if let Ok(real) = Self::build(t, h.info, width, height, fps, kbps) {
                    return Ok(real);
                }
            }
        }
        let t = software_transform()?;
        Self::build(t, software_info(), width, height, fps, kbps).map_err(OpenError::Failed)
    }

    fn build(xform: IMFTransform, info: EncoderInfo, width: u32, height: u32, fps: u32, kbps: u32) -> Result<H264Encoder, String> {
        let fps = fps.clamp(1, 120);
        // SAFETY: plain Media Foundation calls on an MFT this function owns.
        unsafe {
            let mut asynchronous = false;
            if let Ok(attrs) = xform.GetAttributes() {
                asynchronous = attrs.GetUINT32(&MF_TRANSFORM_ASYNC).unwrap_or(0) == 1;
                if asynchronous {
                    attrs.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1).map_err(|e| fail("unlock the asynchronous encoder", e))?;
                }
            }
            let api = xform.cast::<ICodecAPI>().ok();
            // The codec settings go in before the media types: the GOP size is only honoured there, and low latency, the rate
            // control and the bit rate are set in the same place. What each one answered is kept.
            let mut settings = Vec::new();
            if let Some(api) = &api {
                let mut set = |name: &str, key: &GUID, v: VARIANT| {
                    settings.push(match api.SetValue(key, &v) {
                        Ok(()) => format!("{name}=ok"),
                        Err(e) => format!("{name}={:#010x}", e.code().0 as u32),
                    });
                };
                set("gop", &CODECAPI_AVEncMPVGOPSize, VARIANT::from(GOP_FRAMES));
                set("low_latency", &CODECAPI_AVLowLatencyMode, VARIANT::from(true));
                set("rate_control_cbr", &CODECAPI_AVEncCommonRateControlMode, VARIANT::from(eAVEncCommonRateControlMode_CBR.0 as u32));
                set("mean_bitrate", &CODECAPI_AVEncCommonMeanBitRate, VARIANT::from(kbps * 1000));
            } else {
                settings.push("codec_api=none".to_string());
            }
            xform.SetOutputType(0, &video_type(MFVideoFormat_H264, width, height, fps, Some(kbps * 1000))?, 0).map_err(|e| fail("set the H.264 output type", e))?;
            xform.SetInputType(0, &video_type(MFVideoFormat_NV12, width, height, fps, None)?, 0).map_err(|e| fail("set the NV12 input type", e))?;
            xform.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0).map_err(|e| fail("begin streaming", e))?;
            xform.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0).map_err(|e| fail("start of stream", e))?;
            let events = if asynchronous { xform.cast::<IMFMediaEventGenerator>().ok() } else { None };
            if asynchronous && events.is_none() {
                return Err("the encoder is asynchronous and has no events".to_string());
            }
            Ok(H264Encoder {
                xform,
                api,
                events,
                info,
                width,
                height,
                frame_duration: 10_000_000 / i64::from(fps),
                sps: None,
                pps: None,
                need_input: 0,
                inputs: 0,
                outputs: 0,
                settings,
            })
        }
    }

    pub fn info(&self) -> &EncoderInfo {
        &self.info
    }

    /// The `codecString` for the config frame, once a keyframe has gone through.
    pub fn codec_string(&self) -> Option<String> {
        self.sps.as_deref().and_then(codec_string)
    }

    /// A new ceiling for the bitrate, in kbps.
    pub fn set_bitrate(&mut self, kbps: u32) {
        if let Some(api) = &self.api {
            // SAFETY: a plain codec property.
            unsafe {
                let _ = api.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &VARIANT::from(kbps.saturating_mul(1000)));
            }
        }
    }

    /// Encodes one NV12 picture (`width * height * 3 / 2` bytes) stamped `ts_us`. The pictures that come out are returned: one
    /// for each, usually, and for an asynchronous hardware encoder possibly none now and two next time.
    pub fn encode(&mut self, nv12: &[u8], ts_us: i64, force_key: bool) -> Result<Vec<EncodedFrame>, String> {
        let need = self.width as usize * self.height as usize * 3 / 2;
        if nv12.len() != need {
            return Err(format!("a picture of {} bytes, not {need}", nv12.len()));
        }
        let mut out = Vec::new();
        // SAFETY: plain Media Foundation calls on the MFT this encoder owns.
        unsafe {
            if force_key {
                if let Some(api) = &self.api {
                    let _ = api.SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &VARIANT::from(1u32));
                }
            }
            let sample = make_sample(nv12, ts_us.saturating_mul(10), self.frame_duration)?;
            if self.events.is_some() {
                self.feed_async(&sample, &mut out)?;
            } else {
                self.xform.ProcessInput(0, &sample, 0).map_err(|e| fail("give the encoder a picture", e))?;
                self.inputs += 1;
                self.drain(&mut out)?;
            }
        }
        Ok(out)
    }

    /// The encoder takes a few black pictures and must give one back, within a second.
    fn proves_itself(&mut self) -> bool {
        let black = vec![16u8; self.width as usize * self.height as usize * 3 / 2];
        let started = Instant::now();
        let mut got = false;
        let mut i = 0i64;
        while !got && started.elapsed() < Duration::from_millis(1000) {
            match self.encode(&black, i * 33_333, i == 0) {
                Ok(frames) => got = !frames.is_empty(),
                Err(_) => return false,
            }
            i += 1;
            std::thread::sleep(Duration::from_millis(5));
        }
        got
    }

    /// An asynchronous encoder: wait for it to ask for input, give the picture, and take what it has ready.
    unsafe fn feed_async(&mut self, sample: &IMFSample, out: &mut Vec<EncodedFrame>) -> Result<(), String> {
        let Some(events) = self.events.clone() else { return Ok(()) };
        let hard_stop = Instant::now() + Duration::from_millis(500);
        let mut fed = false;
        let mut fed_at = Instant::now();
        loop {
            match unsafe { events.GetEvent(MF_EVENT_FLAG_NO_WAIT) } {
                Ok(ev) => {
                    let kind = unsafe { ev.GetType() }.unwrap_or(0);
                    if kind == METransformNeedInput.0 as u32 {
                        self.need_input += 1;
                    } else if kind == METransformHaveOutput.0 as u32 {
                        self.take_one(out)?;
                    }
                }
                Err(e) if e.code() == MF_E_NO_EVENTS_AVAILABLE => {
                    if fed && (!out.is_empty() || fed_at.elapsed() > Duration::from_millis(15)) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(1));
                }
                Err(e) => return Err(fail("read the encoder's events", e)),
            }
            if !fed && self.need_input > 0 {
                unsafe { self.xform.ProcessInput(0, sample, 0) }.map_err(|e| fail("give the encoder a picture", e))?;
                self.need_input -= 1;
                self.inputs += 1;
                fed = true;
                fed_at = Instant::now();
            }
            if Instant::now() > hard_stop {
                return Err("the encoder stopped taking pictures".to_string());
            }
        }
        Ok(())
    }

    unsafe fn take_one(&mut self, out: &mut Vec<EncodedFrame>) -> Result<(), String> {
        if let Some(f) = unsafe { self.read_output() }? {
            out.push(f);
        }
        Ok(())
    }

    /// A synchronous encoder: everything it has ready after an input.
    unsafe fn drain(&mut self, out: &mut Vec<EncodedFrame>) -> Result<(), String> {
        while let Some(f) = unsafe { self.read_output() }? {
            out.push(f);
        }
        Ok(())
    }

    /// One `ProcessOutput`. None when the encoder wants more input.
    unsafe fn read_output(&mut self) -> Result<Option<EncodedFrame>, String> {
        let info = unsafe { self.xform.GetOutputStreamInfo(0) }.map_err(|e| fail("ask the encoder about its output", e))?;
        let provides = info.dwFlags & 0x300 != 0;
        let mut odb = MFT_OUTPUT_DATA_BUFFER::default();
        if !provides {
            let size = if info.cbSize == 0 { 2_000_000 } else { info.cbSize };
            let s = unsafe { MFCreateSample() }.map_err(|e| fail("make an output sample", e))?;
            let b = unsafe { MFCreateMemoryBuffer(size) }.map_err(|e| fail("make an output buffer", e))?;
            unsafe { s.AddBuffer(&b) }.map_err(|e| fail("add an output buffer", e))?;
            odb.pSample = ManuallyDrop::new(Some(s));
        }
        let mut status = 0u32;
        let mut arr = [odb];
        let r = unsafe { self.xform.ProcessOutput(0, &mut arr, &mut status) };
        let sample = unsafe { ManuallyDrop::take(&mut arr[0].pSample) };
        let _ = unsafe { ManuallyDrop::take(&mut arr[0].pEvents) };
        match r {
            Ok(()) => {
                let Some(s) = sample else { return Ok(None) };
                let ts_us = unsafe { s.GetSampleTime() }.unwrap_or(0) / 10;
                let raw = unsafe { sample_bytes(&s) }?;
                self.outputs += 1;
                Ok(Some(self.frame_from(&raw, ts_us)))
            }
            Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => Ok(None),
            Err(e) => Err(fail("take a picture from the encoder", e)),
        }
    }

    /// The wire form of one encoder output: Annex B with SPS and PPS in band before a keyframe.
    fn frame_from(&mut self, raw: &[u8], ts_us: i64) -> EncodedFrame {
        let nals = annexb::split(raw);
        for n in &nals {
            match annexb::nal_type(n) {
                7 => self.sps = Some(n.clone()),
                8 => self.pps = Some(n.clone()),
                _ => {}
            }
        }
        let key = annexb::has_keyframe(&nals);
        let data = annexb::frame(&nals, key, self.sps.as_deref(), self.pps.as_deref());
        EncodedFrame { data, key, ts_us }
    }
}

impl Drop for H264Encoder {
    fn drop(&mut self) {
        // SAFETY: lets the MFT finish; its COM references are released by their own drops.
        unsafe {
            let _ = self.xform.ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
            let _ = self.xform.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
        }
    }
}

unsafe fn video_type(subtype: GUID, width: u32, height: u32, fps: u32, bitrate: Option<u32>) -> Result<IMFMediaType, String> {
    let t = unsafe { MFCreateMediaType() }.map_err(|e| fail("make a media type", e))?;
    let set = |r: windows::core::Result<()>| r.map_err(|e| fail("set a media type", e));
    set(unsafe { t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video) })?;
    set(unsafe { t.SetGUID(&MF_MT_SUBTYPE, &subtype) })?;
    set(unsafe { t.SetUINT64(&MF_MT_FRAME_SIZE, (u64::from(width) << 32) | u64::from(height)) })?;
    set(unsafe { t.SetUINT64(&MF_MT_FRAME_RATE, (u64::from(fps) << 32) | 1) })?;
    set(unsafe { t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, (1u64 << 32) | 1) })?;
    set(unsafe { t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32) })?;
    if let Some(b) = bitrate {
        set(unsafe { t.SetUINT32(&MF_MT_AVG_BITRATE, b) })?;
        // Baseline: no B-frames, so the pictures come out in the order they went in.
        set(unsafe { t.SetUINT32(&MF_MT_MPEG2_PROFILE, 66) })?;
        set(unsafe { t.SetUINT32(&MF_MT_MAX_KEYFRAME_SPACING, GOP_FRAMES) })?;
    }
    Ok(t)
}

unsafe fn make_sample(data: &[u8], time: i64, duration: i64) -> Result<IMFSample, String> {
    let len = u32::try_from(data.len()).map_err(|_| "the picture is too large".to_string())?;
    let buf = unsafe { MFCreateMemoryBuffer(len) }.map_err(|e| fail("make an input buffer", e))?;
    let mut p: *mut u8 = std::ptr::null_mut();
    unsafe { buf.Lock(&mut p, None, None) }.map_err(|e| fail("lock the input buffer", e))?;
    unsafe { std::ptr::copy_nonoverlapping(data.as_ptr(), p, data.len()) };
    unsafe { buf.Unlock() }.map_err(|e| fail("unlock the input buffer", e))?;
    unsafe { buf.SetCurrentLength(len) }.map_err(|e| fail("set the input length", e))?;
    let s = unsafe { MFCreateSample() }.map_err(|e| fail("make an input sample", e))?;
    unsafe { s.AddBuffer(&buf) }.map_err(|e| fail("add the input buffer", e))?;
    unsafe { s.SetSampleTime(time) }.map_err(|e| fail("stamp the input", e))?;
    unsafe { s.SetSampleDuration(duration) }.map_err(|e| fail("give the input a duration", e))?;
    Ok(s)
}

unsafe fn sample_bytes(s: &IMFSample) -> Result<Vec<u8>, String> {
    let b = unsafe { s.ConvertToContiguousBuffer() }.map_err(|e| fail("read the output", e))?;
    let mut p: *mut u8 = std::ptr::null_mut();
    let mut len = 0u32;
    unsafe { b.Lock(&mut p, None, Some(&mut len)) }.map_err(|e| fail("lock the output", e))?;
    let v = unsafe { std::slice::from_raw_parts(p, len as usize) }.to_vec();
    let _ = unsafe { b.Unlock() };
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_codec_string_comes_from_the_sps() {
        assert_eq!(codec_string(&[0x67, 0x42, 0xC0, 0x1F, 0x99]).as_deref(), Some("avc1.42C01F"));
        assert_eq!(codec_string(&[0x68, 0x42, 0xC0, 0x1F]), None);
        assert_eq!(codec_string(&[0x67, 0x42]), None);
    }

    #[test]
    fn a_guid_is_written_in_its_usual_form() {
        assert_eq!(guid_text(&CLSID_MSH264EncoderMFT), "6CA50344-051A-4DED-9779-A43305165E35");
    }
}
