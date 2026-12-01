//! JSON for the mount link (serde_json, the controller's choice: a widely used parser on the sandbox boundary), with
//! the few builders the requests need, and the base64 the contract carries file data in (`mount.read`, `mount.write`).
pub use serde_json::Value as J;

/// An object, keys in order.
pub fn obj(fields: Vec<(&str, J)>) -> J {
    let mut m = serde_json::Map::with_capacity(fields.len());
    for (k, v) in fields {
        m.insert(k.to_string(), v);
    }
    J::Object(m)
}

pub fn s(v: &str) -> J {
    J::String(v.to_string())
}

/// A whole number (offsets, sizes, lengths: written without a fraction).
pub fn u(v: u64) -> J {
    J::from(v)
}

/// A number that may have a fraction (times in milliseconds).
pub fn f(v: f64) -> J {
    serde_json::Number::from_f64(v).map(J::Number).unwrap_or(J::Null)
}

/// A number: whole numbers are written without a fraction.
pub fn n(v: f64) -> J {
    if v >= 0.0 && v.fract() == 0.0 && v < 9.0e15 {
        u(v as u64)
    } else {
        f(v)
    }
}

/// Short readers over a value.
pub trait Get {
    fn str(&self) -> Option<&str>;
    fn num(&self) -> Option<f64>;
    fn boolean(&self) -> Option<bool>;
    fn arr(&self) -> Option<&[J]>;
}

impl Get for J {
    fn str(&self) -> Option<&str> {
        self.as_str()
    }
    fn num(&self) -> Option<f64> {
        self.as_f64()
    }
    fn boolean(&self) -> Option<bool> {
        self.as_bool()
    }
    fn arr(&self) -> Option<&[J]> {
        self.as_array().map(|a| a.as_slice())
    }
}

// ---- base64 (standard alphabet, padded)

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn b64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for c in data.chunks(3) {
        let v = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(B64[(v >> 18) as usize & 63] as char);
        out.push(B64[(v >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { B64[(v >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { B64[v as usize & 63] as char } else { '=' });
    }
    out
}

pub fn b64_decode(text: &str) -> Result<Vec<u8>, String> {
    let b = text.as_bytes();
    if b.len() % 4 != 0 {
        return Err("base64 length".into());
    }
    let val = |c: u8| -> Result<u32, String> {
        Ok(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("base64 character".into()),
        } as u32)
    };
    let quads = b.len() / 4;
    let mut out = Vec::with_capacity(quads * 3);
    for (i, q) in b.chunks(4).enumerate() {
        let pad = if i + 1 == quads { q.iter().rev().take_while(|&&c| c == b'=').count() } else { 0 };
        if pad > 2 {
            return Err("base64 padding".into());
        }
        let mut v = 0u32;
        for (j, &c) in q.iter().enumerate() {
            v = v << 6 | if j >= 4 - pad { 0 } else { val(c)? };
        }
        out.push((v >> 16) as u8);
        if pad < 2 {
            out.push((v >> 8) as u8);
        }
        if pad < 1 {
            out.push(v as u8);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64() {
        for n in 0..10 {
            let d: Vec<u8> = (0..n).map(|i| (i * 37) as u8).collect();
            assert_eq!(b64_decode(&b64_encode(&d)).unwrap(), d);
        }
        assert_eq!(b64_encode(b"hi"), "aGk=");
        assert!(b64_decode("aGk").is_err());
        assert!(b64_decode("a=Gk").is_err());
    }

    #[test]
    fn numbers() {
        assert_eq!(serde_json::to_string(&obj(vec![("o", u(5)), ("t", f(1.5))])).unwrap(), r#"{"o":5,"t":1.5}"#);
    }
}
