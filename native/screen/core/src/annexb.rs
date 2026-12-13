//! H.264 framing. A NAL unit is a byte vector without its start code. The wire form is Annex B (4-byte start codes,
//! SPS and PPS in band before each keyframe), the same as the `h264` codec of the browser stream; an encoder's own
//! form may be AVCC (length-prefixed).

pub const START_CODE: [u8; 4] = [0, 0, 0, 1];

pub fn nal_type(nal: &[u8]) -> u8 {
    nal.first().copied().unwrap_or(0) & 0x1f
}

/// Splits an Annex B stream into NAL units. Accepts 3- and 4-byte start codes.
pub fn split(b: &[u8]) -> Vec<Vec<u8>> {
    let mut starts: Vec<(usize, usize)> = Vec::new();
    let mut i = 0;
    while i + 2 < b.len() {
        if b[i] == 0 && b[i + 1] == 0 {
            if b[i + 2] == 1 {
                starts.push((i, 3));
                i += 3;
                continue;
            }
            if b[i + 2] == 0 && i + 3 < b.len() && b[i + 3] == 1 {
                starts.push((i, 4));
                i += 4;
                continue;
            }
        }
        i += 1;
    }
    let mut out = Vec::new();
    for (k, s) in starts.iter().enumerate() {
        let begin = s.0 + s.1;
        let end = if k + 1 < starts.len() { starts[k + 1].0 } else { b.len() };
        if end > begin {
            out.push(b[begin..end].to_vec());
        }
    }
    out
}

/// Joins NAL units with 4-byte start codes.
pub fn join(nals: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    for n in nals {
        out.extend_from_slice(&START_CODE);
        out.extend_from_slice(n);
    }
    out
}

/// Splits length-prefixed (AVCC) data into NAL units; None when the lengths do not add up.
pub fn from_avcc(b: &[u8], length_size: usize) -> Option<Vec<Vec<u8>>> {
    if !(1..=4).contains(&length_size) {
        return None;
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if i + length_size > b.len() {
            return None;
        }
        let mut n = 0usize;
        for k in 0..length_size {
            n = (n << 8) | b[i + k] as usize;
        }
        i += length_size;
        if n == 0 || i + n > b.len() {
            return None;
        }
        out.push(b[i..i + n].to_vec());
        i += n;
    }
    Some(out)
}

/// Length-prefixes NAL units with 4-byte big-endian lengths.
pub fn to_avcc(nals: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    for n in nals {
        out.extend_from_slice(&u32::try_from(n.len()).unwrap_or(u32::MAX).to_be_bytes());
        out.extend_from_slice(n);
    }
    out
}

/// One wire frame: a keyframe gets SPS and PPS in band in front of its slices; any SPS or PPS in `nals` is dropped first.
pub fn frame(nals: &[Vec<u8>], keyframe: bool, sps: Option<&[u8]>, pps: Option<&[u8]>) -> Vec<u8> {
    let mut all: Vec<Vec<u8>> = Vec::new();
    if let (true, Some(s), Some(p)) = (keyframe, sps, pps) {
        all.push(s.to_vec());
        all.push(p.to_vec());
    }
    all.extend(nals.iter().filter(|n| !matches!(nal_type(n), 7 | 8)).cloned());
    join(&all)
}

pub fn has_keyframe(nals: &[Vec<u8>]) -> bool {
    nals.iter().any(|n| nal_type(n) == 5)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPS: [u8; 5] = [0x67, 0x42, 0xc0, 0x28, 0xda];
    const PPS: [u8; 4] = [0x68, 0xce, 0x3c, 0x80];
    const IDR: [u8; 5] = [0x65, 0x88, 0x84, 0x00, 0x10];
    const SLICE: [u8; 4] = [0x41, 0x9a, 0x02, 0x01];

    fn v(a: &[u8]) -> Vec<u8> {
        a.to_vec()
    }

    #[test]
    fn split_with_four_and_three_byte_start_codes() {
        let data = [&[0u8, 0, 0, 1][..], &SPS, &[0, 0, 1], &PPS, &[0, 0, 0, 1], &IDR].concat();
        let nals = split(&data);
        assert_eq!(nals, vec![v(&SPS), v(&PPS), v(&IDR)]);
        assert_eq!(nals.iter().map(|n| nal_type(n)).collect::<Vec<_>>(), vec![7, 8, 5]);
    }

    #[test]
    fn join_then_split_round_trips() {
        let nals = vec![v(&SPS), v(&PPS), v(&IDR), v(&SLICE)];
        let joined = join(&nals);
        assert_eq!(joined[..4], START_CODE);
        assert_eq!(split(&joined), nals);
    }

    #[test]
    fn avcc_round_trip() {
        let avcc = to_avcc(&[v(&IDR), v(&SLICE)]);
        assert_eq!(from_avcc(&avcc, 4).unwrap(), vec![v(&IDR), v(&SLICE)]);
    }

    #[test]
    fn malformed_avcc_is_refused() {
        let mut avcc = to_avcc(&[v(&IDR)]);
        avcc.pop();
        assert!(from_avcc(&avcc, 4).is_none());
        assert!(from_avcc(&[0, 0, 0, 0], 4).is_none());
        assert!(from_avcc(&[0, 0], 4).is_none());
        assert!(from_avcc(&avcc, 9).is_none());
    }

    #[test]
    fn keyframe_carries_parameter_sets_in_band() {
        let wire = frame(&[v(&IDR)], true, Some(&SPS), Some(&PPS));
        let nals = split(&wire);
        assert_eq!(nals.iter().map(|n| nal_type(n)).collect::<Vec<_>>(), vec![7, 8, 5]);
        assert!(has_keyframe(&nals));
    }

    #[test]
    fn delta_frame_carries_no_parameter_sets() {
        let wire = frame(&[v(&SLICE)], false, Some(&SPS), Some(&PPS));
        let nals = split(&wire);
        assert_eq!(nals.iter().map(|n| nal_type(n)).collect::<Vec<_>>(), vec![1]);
        assert!(!has_keyframe(&nals));
    }

    #[test]
    fn parameter_sets_in_input_are_not_duplicated() {
        let wire = frame(&[v(&SPS), v(&PPS), v(&IDR)], true, Some(&SPS), Some(&PPS));
        assert_eq!(split(&wire).iter().map(|n| nal_type(n)).collect::<Vec<_>>(), vec![7, 8, 5]);
    }
}
