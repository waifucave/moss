//! Media Foundation H.264: the software encoder MFT with low-latency CBR, forced keyframe,
//! a mid-stream bitrate change, the Annex B shape of the output, then the MF decoder.
use screenprobe::*;
use std::mem::ManuallyDrop;
use std::time::Instant;
use windows::core::{Interface, GUID, VARIANT};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, CoCreateInstance, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};

const CLSID_MSH264DecoderMFT_GUID: GUID = GUID::from_u128(0x62CE7E72_4C71_4D20_B15D_452831A87D9D);
const W: u32 = 1024;
const H: u32 = 768;
const FPS: u32 = 30;
const FRAMES: usize = 120;
const DUR: i64 = 10_000_000 / FPS as i64;

fn main() {
    require_ci();
    unsafe { run() }
}

type R<T> = std::result::Result<T, String>;
fn e2s(what: &str, e: windows::core::Error) -> String {
    format!("{} {}", what, hex(&e))
}

unsafe fn video_type(sub: GUID, bitrate: Option<u32>) -> R<IMFMediaType> {
    let t = MFCreateMediaType().map_err(|e| e2s("MFCreateMediaType", e))?;
    let x = |r: windows::core::Result<()>| r.map_err(|e| e2s("set type", e));
    x(t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video))?;
    x(t.SetGUID(&MF_MT_SUBTYPE, &sub))?;
    x(t.SetUINT64(&MF_MT_FRAME_SIZE, ((W as u64) << 32) | H as u64))?;
    x(t.SetUINT64(&MF_MT_FRAME_RATE, ((FPS as u64) << 32) | 1))?;
    x(t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, (1u64 << 32) | 1))?;
    x(t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32))?;
    if let Some(b) = bitrate {
        x(t.SetUINT32(&MF_MT_AVG_BITRATE, b))?;
        x(t.SetUINT32(&MF_MT_MPEG2_PROFILE, 66))?; // baseline
        x(t.SetUINT32(&MF_MT_MAX_KEYFRAME_SPACING, 1000))?;
    }
    Ok(t)
}

unsafe fn set_codec(api: &ICodecAPI, guid: &GUID, v: VARIANT) -> windows::core::Result<()> {
    api.SetValue(guid, &v)
}

fn nv12(i: usize, buf: &mut Vec<u8>, rng: &mut u32) {
    let (w, h) = (W as usize, H as usize);
    buf.resize(w * h * 3 / 2, 0);
    for y in 0..h {
        for x in 0..w {
            buf[y * w + x] = (((x + i * 3) & 0xff) as u8) ^ (((y >> 2) & 0xff) as u8);
        }
    }
    // A moving block of noise so the rate controller has real work.
    let bx = (i * 7) % (w - 256);
    let by = (i * 5) % (h - 256);
    for y in by..by + 256 {
        for x in bx..bx + 256 {
            *rng ^= *rng << 13;
            *rng ^= *rng >> 17;
            *rng ^= *rng << 5;
            buf[y * w + x] = (*rng & 0xff) as u8;
        }
    }
    for k in 0..(w * h / 2) {
        buf[w * h + k] = if k % 2 == 0 { 100 + (i % 40) as u8 } else { 150 };
    }
}

unsafe fn make_sample(data: &[u8], time: i64) -> R<IMFSample> {
    let buf = MFCreateMemoryBuffer(data.len() as u32).map_err(|e| e2s("MFCreateMemoryBuffer", e))?;
    let mut p: *mut u8 = std::ptr::null_mut();
    buf.Lock(&mut p, None, None).map_err(|e| e2s("Lock", e))?;
    std::ptr::copy_nonoverlapping(data.as_ptr(), p, data.len());
    buf.Unlock().map_err(|e| e2s("Unlock", e))?;
    buf.SetCurrentLength(data.len() as u32).map_err(|e| e2s("SetCurrentLength", e))?;
    let s = MFCreateSample().map_err(|e| e2s("MFCreateSample", e))?;
    s.AddBuffer(&buf).map_err(|e| e2s("AddBuffer", e))?;
    s.SetSampleTime(time).map_err(|e| e2s("SetSampleTime", e))?;
    s.SetSampleDuration(DUR).map_err(|e| e2s("SetSampleDuration", e))?;
    Ok(s)
}

unsafe fn sample_bytes(s: &IMFSample) -> R<Vec<u8>> {
    let b = s.ConvertToContiguousBuffer().map_err(|e| e2s("ConvertToContiguousBuffer", e))?;
    let mut p: *mut u8 = std::ptr::null_mut();
    let mut len = 0u32;
    b.Lock(&mut p, None, Some(&mut len)).map_err(|e| e2s("Lock out", e))?;
    let v = std::slice::from_raw_parts(p, len as usize).to_vec();
    let _ = b.Unlock();
    Ok(v)
}

unsafe fn select_nv12_output(t: &IMFTransform) -> R<()> {
    for i in 0.. {
        match t.GetOutputAvailableType(0, i) {
            Ok(ty) => {
                if ty.GetGUID(&MF_MT_SUBTYPE).ok() == Some(MFVideoFormat_NV12) {
                    return t.SetOutputType(0, &ty, 0).map_err(|e| e2s("SetOutputType nv12", e));
                }
            }
            Err(_) => break,
        }
    }
    Err("decoder offers no NV12 output".into())
}

struct Out {
    time: i64,
    data: Vec<u8>,
}

/// Pull every output the transform has ready.
unsafe fn drain(t: &IMFTransform, decoder: bool, out: &mut Vec<Out>) -> R<usize> {
    let start = out.len();
    loop {
        let info = t.GetOutputStreamInfo(0).map_err(|e| e2s("GetOutputStreamInfo", e))?;
        let provides = info.dwFlags & 0x300 != 0;
        let mut odb = MFT_OUTPUT_DATA_BUFFER::default();
        if !provides {
            let cb = if info.cbSize == 0 { 2_000_000 } else { info.cbSize };
            let s = MFCreateSample().map_err(|e| e2s("MFCreateSample out", e))?;
            let b = MFCreateMemoryBuffer(cb).map_err(|e| e2s("MFCreateMemoryBuffer out", e))?;
            s.AddBuffer(&b).map_err(|e| e2s("AddBuffer out", e))?;
            odb.pSample = ManuallyDrop::new(Some(s));
        }
        let mut status = 0u32;
        let mut arr = [odb];
        let r = t.ProcessOutput(0, &mut arr, &mut status);
        let sample = ManuallyDrop::take(&mut arr[0].pSample);
        let _ = ManuallyDrop::take(&mut arr[0].pEvents);
        match r {
            Ok(()) => {
                if let Some(s) = sample {
                    let time = s.GetSampleTime().unwrap_or(0);
                    out.push(Out { time, data: sample_bytes(&s)? });
                }
            }
            Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(out.len() - start),
            Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE && decoder => {
                select_nv12_output(t)?;
            }
            Err(e) => return Err(e2s("ProcessOutput", e)),
        }
    }
}

/// (offset after the start code, nal type) for every NAL unit of an Annex B buffer.
fn nals(d: &[u8]) -> Vec<(usize, u8)> {
    let mut v = Vec::new();
    let mut i = 0;
    while i + 3 < d.len() {
        if d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1 {
            v.push((i + 3, d[i + 3] & 0x1f));
            i += 3;
        } else {
            i += 1;
        }
    }
    v
}

unsafe fn run() {
    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    if let Err(e) = MFStartup(MF_VERSION, MFSTARTUP_FULL) {
        fail("mf_sw_encode", e2s("MFStartup", e));
        return;
    }
    // Hardware H.264 encoder MFTs.
    let info = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_H264 };
    let mut acts: *mut Option<IMFActivate> = std::ptr::null_mut();
    let mut n = 0u32;
    match MFTEnumEx(
        MFT_CATEGORY_VIDEO_ENCODER,
        MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
        None,
        Some(&info),
        &mut acts,
        &mut n,
    ) {
        Ok(()) => {
            row("mf_hw_mfts", n);
            if !acts.is_null() {
                for i in 0..n as usize {
                    drop(std::ptr::read(acts.add(i)));
                }
                CoTaskMemFree(Some(acts as *const _));
            }
        }
        Err(e) => fail("mf_hw_mfts", hex(&e)),
    }

    let stream = match encode() {
        Ok(s) => s,
        Err(e) => {
            fail("mf_sw_encode", e);
            return;
        }
    };
    decode(stream);
}

struct Encoded {
    outs: Vec<Out>,
    header: Vec<u8>,
}

unsafe fn encode() -> R<Encoded> {
    let enc: IMFTransform =
        CoCreateInstance(&CLSID_MSH264EncoderMFT, None, CLSCTX_INPROC_SERVER).map_err(|e| e2s("CoCreateInstance encoder", e))?;
    let bitrate = 8_000_000u32;
    if let Ok(early) = enc.cast::<ICodecAPI>() {
        match set_codec(&early, &CODECAPI_AVEncMPVGOPSize, VARIANT::from(1000u32)) {
            Ok(()) => row("mf_gop_set_before_types", true),
            Err(e) => row("mf_gop_set_before_types", format!("false {}", hex(&e))),
        }
    }
    enc.SetOutputType(0, &video_type(MFVideoFormat_H264, Some(bitrate))?, 0)
        .map_err(|e| e2s("SetOutputType h264", e))?;
    let api: ICodecAPI = enc.cast().map_err(|e| e2s("ICodecAPI", e))?;
    let rep = |name: &str, r: windows::core::Result<()>| match r {
        Ok(()) => row(name, true),
        Err(e) => row(name, format!("false {}", hex(&e))),
    };
    rep("mf_low_latency", set_codec(&api, &CODECAPI_AVLowLatencyMode, VARIANT::from(true)));
    rep("mf_cbr", set_codec(&api, &CODECAPI_AVEncCommonRateControlMode, VARIANT::from(0u32)));
    rep("mf_bitrate_set", set_codec(&api, &CODECAPI_AVEncCommonMeanBitRate, VARIANT::from(bitrate)));
    rep("mf_gop_set", set_codec(&api, &CODECAPI_AVEncMPVGOPSize, VARIANT::from(1000u32)));
    enc.SetInputType(0, &video_type(MFVideoFormat_NV12, None)?, 0)
        .map_err(|e| e2s("SetInputType nv12", e))?;
    enc.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0).map_err(|e| e2s("begin streaming", e))?;
    enc.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0).map_err(|e| e2s("start of stream", e))?;

    let mut header = Vec::new();
    let mut outs: Vec<Out> = Vec::new();
    let mut ms = Vec::new();
    let mut frame = Vec::new();
    let mut rng = 0x1234_5678u32;
    let mut per_drain: Vec<usize> = Vec::new();
    let mut keyframe_ok = true;
    let mut bitrate_ok = true;
    for i in 0..FRAMES {
        nv12(i, &mut frame, &mut rng);
        let s = make_sample(&frame, i as i64 * DUR)?;
        if i == 45 {
            keyframe_ok = set_codec(&api, &CODECAPI_AVEncVideoForceKeyFrame, VARIANT::from(1u32)).is_ok();
        }
        if i == 80 {
            bitrate_ok = set_codec(&api, &CODECAPI_AVEncCommonMeanBitRate, VARIANT::from(2_000_000u32)).is_ok();
        }
        let t0 = Instant::now();
        enc.ProcessInput(0, &s, 0).map_err(|e| e2s(&format!("ProcessInput {}", i), e))?;
        per_drain.push(drain(&enc, false, &mut outs)?);
        ms.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    let _ = enc.ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0);
    drain(&enc, false, &mut outs)?;
    if let Ok(ty) = enc.GetOutputCurrentType(0) {
        if let Ok(sz) = ty.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER) {
            let mut b = vec![0u8; sz as usize];
            if ty.GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut b, None).is_ok() {
                header = b;
            }
        }
    }
    row("mf_seq_header_bytes", header.len());
    let (p50, p95) = percentiles(&mut ms);
    if outs.len() == FRAMES {
        row("mf_sw_encode", true);
    } else {
        row("mf_sw_encode", format!("false (got {} of {} frames)", outs.len(), FRAMES));
    }
    row("mf_encode_ms_p50", format!("{:.2}", p50));
    row("mf_encode_ms_p95", format!("{:.2}", p95));
    let total: usize = outs.iter().map(|o| o.data.len()).sum();
    row("mf_stream_bytes", total);

    // Keyframes: which frames came out as IDR.
    let idr: Vec<usize> = outs
        .iter()
        .filter(|o| nals(&o.data).iter().any(|n| n.1 == 5))
        .map(|o| (o.time / DUR) as usize)
        .collect();
    row("mf_idr_frames", idr.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(","));
    if keyframe_ok && idr.contains(&45) {
        row("mf_forced_keyframe", true);
    } else {
        row("mf_forced_keyframe", format!("false (accepted={} idr_at_45={})", keyframe_ok, idr.contains(&45)));
    }
    row(
        "mf_outputs_per_drain",
        format!("{},{}", per_drain.iter().min().unwrap_or(&0), per_drain.iter().max().unwrap_or(&0)),
    );
    let natural_gop = idr.windows(2).map(|w| w[1] - w[0]).filter(|g| *g != 15).min().unwrap_or(0);
    row("mf_gop_effective", natural_gop);
    // Annex B with SPS and PPS before each IDR.
    let starts = outs.first().map(|o| nals(&o.data).first().map(|n| n.0 <= 4 ).unwrap_or(false)).unwrap_or(false);
    let mut all_ok = starts && !idr.is_empty();
    for o in outs.iter().filter(|o| nals(&o.data).iter().any(|n| n.1 == 5)) {
        let ns = nals(&o.data);
        let idr_at = ns.iter().position(|n| n.1 == 5).unwrap();
        let sps = ns.iter().position(|n| n.1 == 7);
        let pps = ns.iter().position(|n| n.1 == 8);
        if !(sps.map_or(false, |p| p < idr_at) && pps.map_or(false, |p| p < idr_at)) {
            all_ok = false;
        }
    }
    row("mf_annexb_sps_pps", all_ok);
    // Profile from the first SPS.
    let mut profile = None;
    for o in &outs {
        if let Some(n) = nals(&o.data).iter().find(|n| n.1 == 7) {
            profile = o.data.get(n.0 + 1).copied();
            break;
        }
    }
    if profile.is_none() {
        for n in nals(&header).iter().filter(|n| n.1 == 7) {
            profile = header.get(n.0 + 1).copied();
        }
    }
    match profile {
        Some(p) => row("mf_profile", p),
        None => row("mf_profile", "false (no SPS found)"),
    }
    // Bitrate change: bytes per non-key frame before and after the change at frame 80.
    let avg = |a: usize, b: usize| {
        let v: Vec<usize> = outs
            .iter()
            .filter(|o| {
                let f = (o.time / DUR) as usize;
                f >= a && f < b && !idr.contains(&f)
            })
            .map(|o| o.data.len())
            .collect();
        if v.is_empty() { 0 } else { v.iter().sum::<usize>() / v.len() }
    };
    let (before, after) = (avg(30, 60), avg(90, 120));
    row("mf_bytes_per_frame_before", before);
    row("mf_bytes_per_frame_after", after);
    if bitrate_ok && after > 0 && after * 10 < before * 8 {
        row("mf_dynamic_bitrate", true);
    } else {
        row("mf_dynamic_bitrate", format!("false (accepted={} before={} after={})", bitrate_ok, before, after));
    }
    Ok(Encoded { outs, header })
}

unsafe fn decode(enc: Encoded) {
    let r = (|| -> R<()> {
        let dec: IMFTransform = CoCreateInstance(&CLSID_MSH264DecoderMFT_GUID, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| e2s("CoCreateInstance decoder", e))?;
        let it = video_type(MFVideoFormat_H264, None)?;
        dec.SetInputType(0, &it, 0).map_err(|e| e2s("decoder SetInputType", e))?;
        select_nv12_output(&dec)?;
        if let Ok(api) = dec.cast::<ICodecAPI>() {
            let _ = set_codec(&api, &CODECAPI_AVLowLatencyMode, VARIANT::from(true));
        }
        dec.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0).map_err(|e| e2s("dec begin", e))?;
        dec.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0).map_err(|e| e2s("dec start", e))?;
        let mut ms = Vec::new();
        let mut frames: Vec<Out> = Vec::new();
        for (k, o) in enc.outs.iter().enumerate() {
            let mut data = o.data.clone();
            let has_sps = nals(&data).iter().any(|n| n.1 == 7);
            if k == 0 && !has_sps && !enc.header.is_empty() {
                let mut d = enc.header.clone();
                d.extend_from_slice(&data);
                data = d;
            }
            let s = make_sample(&data, o.time)?;
            let t0 = Instant::now();
            dec.ProcessInput(0, &s, 0).map_err(|e| e2s(&format!("decoder ProcessInput {}", k), e))?;
            drain(&dec, true, &mut frames)?;
            ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        }
        let _ = dec.ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0);
        drain(&dec, true, &mut frames)?;
        let (p50, p95) = percentiles(&mut ms);
        if frames.len() == FRAMES {
            row("mf_decode", true);
        } else {
            row("mf_decode", format!("false (got {} of {} frames)", frames.len(), FRAMES));
        }
        row("mf_decode_ms_p50", format!("{:.2}", p50));
        row("mf_decode_ms_p95", format!("{:.2}", p95));
        if let Some(f) = frames.first() {
            row("mf_decode_frame_bytes", f.data.len());
        }
        Ok(())
    })();
    if let Err(e) = r {
        fail("mf_decode", e);
    }
}
