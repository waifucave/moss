//! Devices that sign who belongs, as the engine's computers do. Their keys are fixed numbers and nobody's.
#![allow(dead_code)]

use moss_phone_core::{
    belong::{in_bytes, out_bytes, read_in, read_out, Record},
    bytes::b64,
    keys::{device_id_for, Ed25519Key},
};
use serde_json::{json, Value};

pub struct Device {
    pub key: Ed25519Key,
    pub name: &'static str,
    pub kind: &'static str,
}
impl Device {
    pub fn new(n: u8, name: &'static str, kind: &'static str) -> Self {
        Device { key: Ed25519Key::from_seed(&[n; 32]), name, kind }
    }
    pub fn id(&self) -> String {
        device_id_for(&self.key.public())
    }
    pub fn public(&self) -> String {
        b64(&self.key.public())
    }
    pub fn record(&self) -> Record {
        Record {
            id: self.id(), name: self.name.into(), kind: self.kind.into(), runs_core: self.kind != "phone", public_key: self.public(), os: None, computer: None,
            has_display: None, app: None, phone_parent: None, answer_key: None,
        }
    }
    /// Signed in this one's stay 0: the device belongs, in its stay `gen`, by a pairing that came after `after`.
    pub fn lets_in_at(&self, d: &Device, gen: i64, after: &[Value]) -> Value {
        let (r, key) = (d.record(), self.public());
        let after: Vec<String> = after.iter().map(id_of).collect();
        let sig = b64(&self.key.sign(&in_bytes(&key, 0, &r, gen, 0, &after)));
        json!({ "key": key, "stay": 0, "gen": gen, "rev": 0, "sig": sig, "after": after,
            "device": { "id": r.id, "name": r.name, "kind": r.kind, "runsCore": r.runs_core, "publicKey": r.public_key } })
    }
    pub fn lets_in(&self, d: &Device) -> Value {
        self.lets_in_at(d, 0, &[])
    }
    /// The device is out of its stay 0; of what it signed, `keeps` goes on counting.
    pub fn takes_out(&self, d: &Device, known: &[&Device], keeps: &[Value]) -> Value {
        let mut known: Vec<String> = known.iter().chain([&self]).map(|k| k.id()).filter(|k| *k != d.id()).collect();
        known.sort();
        known.dedup();
        let mut keeps: Vec<String> = keeps.iter().filter(|k| k["key"] == json!(d.public())).map(id_of).collect();
        keeps.sort();
        let (id, key) = (d.id(), self.public());
        let sig = b64(&self.key.sign(&out_bytes(&key, 0, &id, 0, &known, &keeps)));
        json!({ "key": key, "stay": 0, "device": id, "gen": 0, "known": known, "keeps": keeps, "sig": sig })
    }
}
/// A statement's own name.
pub fn id_of(v: &Value) -> String {
    read_in(v).map(|s| s.signed.id).or_else(|| read_out(v).map(|o| o.signed.id)).expect("a statement")
}
