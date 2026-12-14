//! The few SPA pods the PipeWire stream needs, built and read in Rust (in C they are header inlines, which a dlopen can't reach). A pod
//! is a header (body size, type) and its body, padded to 8 bytes. The ids and keys below are SPA's own numbers; CI's
//! "spa layout" row compares them, and the bytes of the pods built here, with what the real headers make.

pub const SPA_TYPE_ID: u32 = 3;
pub const SPA_TYPE_INT: u32 = 4;
pub const SPA_TYPE_RECTANGLE: u32 = 10;
pub const SPA_TYPE_FRACTION: u32 = 11;
pub const SPA_TYPE_OBJECT: u32 = 15;
pub const SPA_TYPE_CHOICE: u32 = 19;

pub const SPA_TYPE_OBJECT_FORMAT: u32 = 0x40003;
pub const SPA_TYPE_OBJECT_PARAM_BUFFERS: u32 = 0x40004;
pub const SPA_TYPE_OBJECT_PARAM_META: u32 = 0x40005;

pub const SPA_PARAM_ENUM_FORMAT: u32 = 3;
pub const SPA_PARAM_FORMAT: u32 = 4;
pub const SPA_PARAM_BUFFERS: u32 = 5;
pub const SPA_PARAM_META: u32 = 6;

pub const SPA_FORMAT_MEDIA_TYPE: u32 = 1;
pub const SPA_FORMAT_MEDIA_SUBTYPE: u32 = 2;
pub const SPA_FORMAT_VIDEO_FORMAT: u32 = 0x20001;
pub const SPA_FORMAT_VIDEO_SIZE: u32 = 0x20003;
pub const SPA_FORMAT_VIDEO_FRAMERATE: u32 = 0x20004;

pub const SPA_MEDIA_TYPE_VIDEO: u32 = 2;
pub const SPA_MEDIA_SUBTYPE_RAW: u32 = 1;

pub const SPA_VIDEO_FORMAT_RGBX: u32 = 7;
pub const SPA_VIDEO_FORMAT_BGRX: u32 = 8;
pub const SPA_VIDEO_FORMAT_RGBA: u32 = 11;
pub const SPA_VIDEO_FORMAT_BGRA: u32 = 12;

pub const SPA_PARAM_BUFFERS_DATATYPE: u32 = 6;
pub const SPA_PARAM_META_TYPE: u32 = 1;
pub const SPA_PARAM_META_SIZE: u32 = 2;

pub const SPA_DATA_MEMPTR: u32 = 1;
pub const SPA_DATA_MEMFD: u32 = 2;

pub const SPA_META_VIDEO_DAMAGE: u32 = 3;
pub const SPA_META_CURSOR: u32 = 5;

pub const SPA_CHOICE_RANGE: u32 = 1;
pub const SPA_CHOICE_ENUM: u32 = 3;

/// `struct spa_meta_region`, `struct spa_meta_cursor` and `struct spa_meta_bitmap` sizes.
pub const META_REGION_SIZE: u32 = 16;
pub const META_CURSOR_SIZE: u32 = 28;
pub const META_BITMAP_SIZE: u32 = 20;
/// The largest cursor picture asked for (64 by 64, four bytes a pixel).
pub const CURSOR_MAX: u32 = 64;

/// The picture formats this helper reads (all four bytes a pixel), in the order it prefers them.
pub const FORMATS: [u32; 4] = [SPA_VIDEO_FORMAT_BGRX, SPA_VIDEO_FORMAT_BGRA, SPA_VIDEO_FORMAT_RGBX, SPA_VIDEO_FORMAT_RGBA];

fn pad8(v: &mut Vec<u8>) {
    while v.len() % 8 != 0 {
        v.push(0);
    }
}

fn u32s(v: &mut Vec<u8>, xs: &[u32]) {
    for x in xs {
        v.extend_from_slice(&x.to_ne_bytes());
    }
}

/// One property value of an object.
pub enum Val {
    Id(u32),
    Int(i32),
    /// Choice of ids: the default, then the alternatives.
    IdEnum(Vec<u32>),
    /// Choice range of ints: default, min, max.
    IntRange(i32, i32, i32),
    /// Choice range of rectangles: default, min, max.
    RectRange((u32, u32), (u32, u32), (u32, u32)),
    /// Choice range of fractions: default, min, max.
    FracRange((u32, u32), (u32, u32), (u32, u32)),
}

fn choice(out: &mut Vec<u8>, kind: u32, child_type: u32, child_size: u32, values: &[u32]) {
    // body: choice type, flags, then the child pod header and the values back to back.
    let body = 8 + 8 + values.len() as u32 * 4;
    u32s(out, &[body, SPA_TYPE_CHOICE, kind, 0, child_size, child_type]);
    u32s(out, values);
    pad8(out);
}

fn value(out: &mut Vec<u8>, v: &Val) {
    match v {
        Val::Id(x) => {
            u32s(out, &[4, SPA_TYPE_ID, *x]);
            pad8(out);
        }
        Val::Int(x) => {
            u32s(out, &[4, SPA_TYPE_INT, *x as u32]);
            pad8(out);
        }
        Val::IdEnum(xs) => choice(out, SPA_CHOICE_ENUM, SPA_TYPE_ID, 4, xs),
        Val::IntRange(d, a, b) => choice(out, SPA_CHOICE_RANGE, SPA_TYPE_INT, 4, &[*d as u32, *a as u32, *b as u32]),
        Val::RectRange(d, a, b) => choice(out, SPA_CHOICE_RANGE, SPA_TYPE_RECTANGLE, 8, &[d.0, d.1, a.0, a.1, b.0, b.1]),
        Val::FracRange(d, a, b) => choice(out, SPA_CHOICE_RANGE, SPA_TYPE_FRACTION, 8, &[d.0, d.1, a.0, a.1, b.0, b.1]),
    }
}

/// An object pod: `{ type, id }` and its properties (key, flags 0, value).
pub fn object(obj_type: u32, id: u32, props: &[(u32, Val)]) -> Vec<u8> {
    let mut body = Vec::new();
    u32s(&mut body, &[obj_type, id]);
    for (key, v) in props {
        u32s(&mut body, &[*key, 0]);
        value(&mut body, v);
    }
    let mut out = Vec::new();
    u32s(&mut out, &[body.len() as u32, SPA_TYPE_OBJECT]);
    out.extend_from_slice(&body);
    out
}

/// The formats this helper takes: raw video in one of `FORMATS`, any size up to 8192, any rate up to 240 a second.
pub fn enum_format() -> Vec<u8> {
    object(SPA_TYPE_OBJECT_FORMAT, SPA_PARAM_ENUM_FORMAT, &[
        (SPA_FORMAT_MEDIA_TYPE, Val::Id(SPA_MEDIA_TYPE_VIDEO)),
        (SPA_FORMAT_MEDIA_SUBTYPE, Val::Id(SPA_MEDIA_SUBTYPE_RAW)),
        (SPA_FORMAT_VIDEO_FORMAT, Val::IdEnum(vec![FORMATS[0], FORMATS[0], FORMATS[1], FORMATS[2], FORMATS[3]])),
        (SPA_FORMAT_VIDEO_SIZE, Val::RectRange((1920, 1080), (1, 1), (8192, 8192))),
        (SPA_FORMAT_VIDEO_FRAMERATE, Val::FracRange((30, 1), (0, 1), (240, 1))),
    ])
}

/// Buffers in memory this process maps (MemFd) or reads (MemPtr) only: never a DMA-BUF.
pub fn buffers() -> Vec<u8> {
    object(SPA_TYPE_OBJECT_PARAM_BUFFERS, SPA_PARAM_BUFFERS, &[(SPA_PARAM_BUFFERS_DATATYPE, Val::Int(((1 << SPA_DATA_MEMFD) | (1 << SPA_DATA_MEMPTR)) as i32))])
}

/// The damage regions (up to 16), which drive the stills planner.
pub fn meta_damage() -> Vec<u8> {
    let r = META_REGION_SIZE as i32;
    object(SPA_TYPE_OBJECT_PARAM_META, SPA_PARAM_META, &[(SPA_PARAM_META_TYPE, Val::Id(SPA_META_VIDEO_DAMAGE)), (SPA_PARAM_META_SIZE, Val::IntRange(r * 16, r, r * 16))])
}

/// The cursor (its position, hotspot and, when it changed, its picture up to 64 by 64).
pub fn meta_cursor() -> Vec<u8> {
    let full = (META_CURSOR_SIZE + META_BITMAP_SIZE + CURSOR_MAX * CURSOR_MAX * 4) as i32;
    let small = (META_CURSOR_SIZE + META_BITMAP_SIZE + 4) as i32;
    object(SPA_TYPE_OBJECT_PARAM_META, SPA_PARAM_META, &[(SPA_PARAM_META_TYPE, Val::Id(SPA_META_CURSOR)), (SPA_PARAM_META_SIZE, Val::IntRange(full, small, full))])
}

/// What a negotiated `Format` says: the picture format and size.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VideoFormat {
    pub format: u32,
    pub width: u32,
    pub height: u32,
}

fn rd(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4).map(|s| u32::from_ne_bytes([s[0], s[1], s[2], s[3]]))
}

/// Reads a `Format` object: its video format (an id) and size (a rectangle). A value given as a choice is read as its default.
pub fn parse_format(pod: &[u8]) -> Option<VideoFormat> {
    let size = rd(pod, 0)? as usize;
    if rd(pod, 4)? != SPA_TYPE_OBJECT || pod.len() < 8 + size || size < 8 {
        return None;
    }
    let body = &pod[8..8 + size];
    let mut at = 8usize; // past object type and id
    let mut f = VideoFormat::default();
    while at + 16 <= body.len() {
        let key = rd(body, at)?;
        let vsize = rd(body, at + 8)? as usize;
        let mut vtype = rd(body, at + 12)?;
        let mut vat = at + 16;
        if vtype == SPA_TYPE_CHOICE {
            // choice body: kind, flags, child size, child type, values.
            vtype = rd(body, vat + 12)?;
            vat += 16;
        }
        match (key, vtype) {
            (SPA_FORMAT_VIDEO_FORMAT, SPA_TYPE_ID) => f.format = rd(body, vat)?,
            (SPA_FORMAT_VIDEO_SIZE, SPA_TYPE_RECTANGLE) => {
                f.width = rd(body, vat)?;
                f.height = rd(body, vat + 4)?;
            }
            _ => {}
        }
        at += 16 + vsize.div_ceil(8) * 8;
    }
    (f.format != 0 && f.width > 0 && f.height > 0).then_some(f)
}

/// Copies one picture of `format` (four bytes a pixel, `stride` bytes a row) into tight BGRA, which the encoder ladder and the JPEG
/// stills take. An x format gets an opaque alpha. False when the format is not one of `FORMATS` or the source is short.
pub fn to_bgra(src: &[u8], format: u32, width: usize, height: usize, stride: usize, out: &mut Vec<u8>) -> bool {
    if !FORMATS.contains(&format) || width == 0 || height == 0 || stride < width * 4 || src.len() < stride * (height - 1) + width * 4 {
        return false;
    }
    out.clear();
    out.reserve(width * height * 4);
    let swap = format == SPA_VIDEO_FORMAT_RGBX || format == SPA_VIDEO_FORMAT_RGBA;
    let opaque = format == SPA_VIDEO_FORMAT_RGBX || format == SPA_VIDEO_FORMAT_BGRX;
    for y in 0..height {
        let row = &src[y * stride..y * stride + width * 4];
        for p in row.chunks_exact(4) {
            let (b, r) = if swap { (p[2], p[0]) } else { (p[0], p[2]) };
            out.extend_from_slice(&[b, p[1], r, if opaque { 255 } else { p[3] }]);
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(b: &[u8]) -> Vec<u32> {
        b.chunks_exact(4).map(|c| u32::from_ne_bytes([c[0], c[1], c[2], c[3]])).collect()
    }

    #[test]
    fn an_id_property_is_padded_to_eight_bytes() {
        let p = object(SPA_TYPE_OBJECT_FORMAT, SPA_PARAM_FORMAT, &[(SPA_FORMAT_MEDIA_TYPE, Val::Id(2))]);
        assert_eq!(words(&p), vec![32, SPA_TYPE_OBJECT, SPA_TYPE_OBJECT_FORMAT, SPA_PARAM_FORMAT, 1, 0, 4, SPA_TYPE_ID, 2, 0]);
        assert_eq!(p.len() % 8, 0);
    }

    #[test]
    fn a_choice_range_of_rectangles() {
        let p = object(SPA_TYPE_OBJECT_FORMAT, SPA_PARAM_ENUM_FORMAT, &[(SPA_FORMAT_VIDEO_SIZE, Val::RectRange((4, 3), (1, 1), (8, 8)))]);
        let w = words(&p);
        // key, flags, then the choice pod: size 16 + 24, type choice, range, flags, child size 8, child rectangle, three rectangles.
        assert_eq!(&w[4..], &[SPA_FORMAT_VIDEO_SIZE, 0, 40, SPA_TYPE_CHOICE, SPA_CHOICE_RANGE, 0, 8, SPA_TYPE_RECTANGLE, 4, 3, 1, 1, 8, 8]);
    }

    #[test]
    fn every_pod_is_whole_and_padded() {
        for p in [enum_format(), buffers(), meta_damage(), meta_cursor()] {
            assert_eq!(p.len() % 8, 0);
            assert_eq!(words(&p)[0] as usize + 8, p.len());
        }
    }

    #[test]
    fn a_format_reads_back_plain_and_as_a_choice() {
        let plain = object(SPA_TYPE_OBJECT_FORMAT, SPA_PARAM_FORMAT, &[
            (SPA_FORMAT_MEDIA_TYPE, Val::Id(SPA_MEDIA_TYPE_VIDEO)),
            (SPA_FORMAT_VIDEO_FORMAT, Val::Id(SPA_VIDEO_FORMAT_RGBX)),
            (SPA_FORMAT_VIDEO_SIZE, Val::RectRange((1280, 720), (1280, 720), (1280, 720))),
        ]);
        assert_eq!(parse_format(&plain), Some(VideoFormat { format: SPA_VIDEO_FORMAT_RGBX, width: 1280, height: 720 }));
        assert_eq!(parse_format(&enum_format()), Some(VideoFormat { format: SPA_VIDEO_FORMAT_BGRX, width: 1920, height: 1080 }));
        assert_eq!(parse_format(&[0u8; 4]), None);
        assert_eq!(parse_format(&buffers()), None);
    }

    #[test]
    fn the_four_formats_convert_to_bgra() {
        let px = [10u8, 20, 30, 40];
        let mut out = Vec::new();
        assert!(to_bgra(&px, SPA_VIDEO_FORMAT_BGRA, 1, 1, 4, &mut out));
        assert_eq!(out, [10, 20, 30, 40]);
        assert!(to_bgra(&px, SPA_VIDEO_FORMAT_BGRX, 1, 1, 4, &mut out));
        assert_eq!(out, [10, 20, 30, 255]);
        assert!(to_bgra(&px, SPA_VIDEO_FORMAT_RGBA, 1, 1, 4, &mut out));
        assert_eq!(out, [30, 20, 10, 40]);
        assert!(to_bgra(&px, SPA_VIDEO_FORMAT_RGBX, 1, 1, 4, &mut out));
        assert_eq!(out, [30, 20, 10, 255]);
        assert!(!to_bgra(&px, 2, 1, 1, 4, &mut out), "I420 is not read");
        assert!(!to_bgra(&px, SPA_VIDEO_FORMAT_BGRA, 2, 1, 8, &mut out), "a short source");
    }

    #[test]
    fn a_stride_wider_than_the_row_is_skipped() {
        let src = [1u8, 2, 3, 4, 99, 99, 99, 99, 5, 6, 7, 8, 99, 99, 99, 99];
        let mut out = Vec::new();
        assert!(to_bgra(&src, SPA_VIDEO_FORMAT_BGRA, 1, 2, 8, &mut out));
        assert_eq!(out, [1, 2, 3, 4, 5, 6, 7, 8]);
    }

    /// The numbers and bytes CI compares with the real SPA headers (`cargo test --lib spa_report -- --nocapture`).
    #[test]
    fn spa_report() {
        let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        for (k, v) in [
            ("SPA_TYPE_Id", SPA_TYPE_ID), ("SPA_TYPE_Int", SPA_TYPE_INT), ("SPA_TYPE_Rectangle", SPA_TYPE_RECTANGLE), ("SPA_TYPE_Fraction", SPA_TYPE_FRACTION),
            ("SPA_TYPE_Object", SPA_TYPE_OBJECT), ("SPA_TYPE_Choice", SPA_TYPE_CHOICE), ("SPA_TYPE_OBJECT_Format", SPA_TYPE_OBJECT_FORMAT),
            ("SPA_TYPE_OBJECT_ParamBuffers", SPA_TYPE_OBJECT_PARAM_BUFFERS), ("SPA_TYPE_OBJECT_ParamMeta", SPA_TYPE_OBJECT_PARAM_META),
            ("SPA_PARAM_EnumFormat", SPA_PARAM_ENUM_FORMAT), ("SPA_PARAM_Format", SPA_PARAM_FORMAT), ("SPA_PARAM_Buffers", SPA_PARAM_BUFFERS), ("SPA_PARAM_Meta", SPA_PARAM_META),
            ("SPA_FORMAT_mediaType", SPA_FORMAT_MEDIA_TYPE), ("SPA_FORMAT_mediaSubtype", SPA_FORMAT_MEDIA_SUBTYPE), ("SPA_FORMAT_VIDEO_format", SPA_FORMAT_VIDEO_FORMAT),
            ("SPA_FORMAT_VIDEO_size", SPA_FORMAT_VIDEO_SIZE), ("SPA_FORMAT_VIDEO_framerate", SPA_FORMAT_VIDEO_FRAMERATE), ("SPA_MEDIA_TYPE_video", SPA_MEDIA_TYPE_VIDEO),
            ("SPA_MEDIA_SUBTYPE_raw", SPA_MEDIA_SUBTYPE_RAW), ("SPA_VIDEO_FORMAT_RGBx", SPA_VIDEO_FORMAT_RGBX), ("SPA_VIDEO_FORMAT_BGRx", SPA_VIDEO_FORMAT_BGRX),
            ("SPA_VIDEO_FORMAT_RGBA", SPA_VIDEO_FORMAT_RGBA), ("SPA_VIDEO_FORMAT_BGRA", SPA_VIDEO_FORMAT_BGRA), ("SPA_PARAM_BUFFERS_dataType", SPA_PARAM_BUFFERS_DATATYPE),
            ("SPA_PARAM_META_type", SPA_PARAM_META_TYPE), ("SPA_PARAM_META_size", SPA_PARAM_META_SIZE), ("SPA_DATA_MemPtr", SPA_DATA_MEMPTR), ("SPA_DATA_MemFd", SPA_DATA_MEMFD),
            ("SPA_META_VideoDamage", SPA_META_VIDEO_DAMAGE), ("SPA_META_Cursor", SPA_META_CURSOR), ("SPA_CHOICE_Range", SPA_CHOICE_RANGE), ("SPA_CHOICE_Enum", SPA_CHOICE_ENUM),
            ("sizeof_spa_meta_region", META_REGION_SIZE), ("sizeof_spa_meta_cursor", META_CURSOR_SIZE), ("sizeof_spa_meta_bitmap", META_BITMAP_SIZE),
        ] {
            println!("spa {k}={v}");
        }
        println!("spa pod_enum_format={}", hex(&enum_format()));
        println!("spa pod_buffers={}", hex(&buffers()));
        println!("spa pod_meta_damage={}", hex(&meta_damage()));
        println!("spa pod_meta_cursor={}", hex(&meta_cursor()));
    }
}
