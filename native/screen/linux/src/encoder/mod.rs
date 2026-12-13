//! The H.264 encoder ladder. Only what the system already has is used, never downloaded, and everything is dlopened:
//! 1. VA-API H.264 (libva and its driver), when the driver offers H.264 encode;
//! 2. the system's libopenh264;
//! 3. stills from the core's JPEG (decided by the stream, with a plain line saying why).
//!
//! Every H.264 rung gives Annex B with SPS and PPS before each keyframe, a keyframe on demand, a settable bitrate and the
//! config's codec string taken from the SPS.

use moss_screen_core::annexb;
use moss_screen_core::events::EncoderInfo;

pub mod openh264;
pub mod vaapi;

pub mod distro;

/// The line a stream that fell to stills says it with (an `error` event after `started`): why, and the package that gives
/// video on this system. Nothing is downloaded by MOSS.
pub fn stills_line(os_release: &str, vaapi_offered: bool) -> String {
    let pkg = distro::openh264_package(os_release);
    let mut line = format!("this computer has no H.264 encoder, so the screen is sent as still pictures at half size; {}", distro::install_advice(&pkg));
    if vaapi_offered {
        line.push_str(" (the graphics driver can encode H.264, but this version doesn't use it yet)");
    }
    line
}

/// What `ready` says about video.
pub fn ready_video() -> moss_screen_core::events::ReadyVideo {
    let h264 = openh264::available();
    let va = vaapi::offers_h264_encode();
    if let Ok(driver) = &va {
        eprintln!("moss-screen: VA-API H.264 encode offered by {driver}; not used in this version");
    }
    let note = (!h264).then(|| {
        let os = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
        distro::install_advice(&distro::openh264_package(&os)).chars().take(200).collect()
    });
    moss_screen_core::events::ReadyVideo { encoder: if h264 { "openh264" } else { "stills" }.to_string(), vaapi_h264: va.is_ok(), note }
}

pub struct EncodedFrame {
    /// Annex B; a keyframe starts with SPS and PPS.
    pub annexb: Vec<u8>,
    pub key: bool,
    /// `avc1.PPCCLL` from the SPS (always set on a keyframe).
    pub codec_string: Option<String>,
}

pub trait H264Encoder: Send {
    /// One I420 picture of the size the encoder was opened at. `Ok(None)`: the encoder skipped the frame.
    fn encode(&mut self, i420: &[u8], force_key: bool, timestamp_ms: i64) -> Result<Option<EncodedFrame>, String>;
    fn set_bitrate(&mut self, kbps: u32);
    fn id(&self) -> &'static str;
    fn hardware(&self) -> bool;
}

/// The first rung that opens, with the reasons of the ones above it that did not.
pub fn open_h264(width: u32, height: u32, kbps: u32, fps: u32) -> Result<Box<dyn H264Encoder>, String> {
    let mut why: Vec<String> = Vec::new();
    match vaapi::open(width, height, kbps, fps) {
        Ok(e) => return Ok(e),
        Err(w) => why.push(w),
    }
    match openh264::open(width, height, kbps, fps) {
        Ok(e) => return Ok(e),
        Err(w) => why.push(w),
    }
    Err(why.join("; "))
}

/// The encoders this computer offers for the `encoders` op.
pub fn list() -> Vec<EncoderInfo> {
    let mut v = Vec::new();
    if openh264::available() {
        v.push(EncoderInfo { id: "openh264".into(), name: "OpenH264 (system)".into(), codec: "avc1".into(), hardware: false });
    }
    v
}

/// `avc1.` and the profile, constraint flags and level bytes of an SPS NAL unit (its first byte is the NAL header).
pub fn codec_string(sps: &[u8]) -> Option<String> {
    if sps.len() < 4 || annexb::nal_type(sps) != 7 {
        return None;
    }
    Some(format!("avc1.{:02x}{:02x}{:02x}", sps[1], sps[2], sps[3]))
}

/// The SPS and PPS an encoder last made, so every keyframe leaves with them in front.
#[derive(Default)]
pub struct ParamSets {
    sps: Option<Vec<u8>>,
    pps: Option<Vec<u8>>,
}

impl ParamSets {
    /// An encoder's output (Annex B, any start codes) as one wire frame.
    pub fn frame(&mut self, bytes: &[u8], key_hint: bool) -> Result<EncodedFrame, String> {
        let nals = annexb::split(bytes);
        if nals.is_empty() {
            return Err("the encoder gave no picture".to_string());
        }
        let key = key_hint || annexb::has_keyframe(&nals);
        for n in &nals {
            match annexb::nal_type(n) {
                7 => self.sps = Some(n.clone()),
                8 => self.pps = Some(n.clone()),
                _ => {}
            }
        }
        if !key {
            return Ok(EncodedFrame { annexb: annexb::frame(&nals, false, None, None), key: false, codec_string: None });
        }
        let (Some(sps), Some(pps)) = (self.sps.as_deref(), self.pps.as_deref()) else {
            return Err("the encoder's keyframe came without its parameter sets".to_string());
        };
        Ok(EncodedFrame { annexb: annexb::frame(&nals, true, Some(sps), Some(pps)), key: true, codec_string: codec_string(sps) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_codec_string_comes_from_the_sps() {
        assert_eq!(codec_string(&[0x67, 0x42, 0xc0, 0x1f, 0xaa]), Some("avc1.42c01f".to_string()));
        assert_eq!(codec_string(&[0x68, 0x42, 0xc0, 0x1f]), None);
        assert_eq!(codec_string(&[0x67, 0x42]), None);
    }

    #[test]
    fn a_keyframe_leaves_with_its_parameter_sets_in_front() {
        let mut p = ParamSets::default();
        let mut idr = vec![0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 1, 2, 0, 0, 0, 1, 0x68, 0xce, 9, 0, 0, 0, 1, 0x65, 0x88, 0x84];
        let f = p.frame(&idr, true).unwrap();
        assert!(f.key);
        assert_eq!(f.codec_string.as_deref(), Some("avc1.42c01f"));
        assert_eq!(&f.annexb[..5], &[0, 0, 0, 1, 0x67]);
        // A keyframe the encoder made without them gets the last ones.
        idr = vec![0, 0, 0, 1, 0x65, 0x88];
        let g = p.frame(&idr, true).unwrap();
        let types: Vec<u8> = annexb::split(&g.annexb).iter().map(|n| annexb::nal_type(n)).collect();
        assert_eq!(types, vec![7, 8, 5]);
        // A delta frame goes as it is.
        let d = p.frame(&[0, 0, 1, 0x41, 0x9a, 0x01], false).unwrap();
        assert!(!d.key && d.codec_string.is_none());
    }

    #[test]
    fn a_keyframe_with_no_parameter_sets_ever_is_an_error() {
        let mut p = ParamSets::default();
        assert!(p.frame(&[0, 0, 0, 1, 0x65, 0x88], true).is_err());
    }
}
