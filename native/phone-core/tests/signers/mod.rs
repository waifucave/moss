//! Devices that sign who belongs, as the engine's computers do. Their keys are fixed numbers and nobody's.
#![allow(dead_code)]

use moss_phone_core::{
    belong::{in_bytes, out_bytes, Record},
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
    pub fn lets_in(&self, d: &Device, stay: i64, gen: i64) -> Value {
        let (r, key) = (d.record(), self.public());
        let sig = b64(&self.key.sign(&in_bytes(&key, stay, &r, gen, 0)));
        json!({ "key": key, "stay": stay, "gen": gen, "rev": 0, "sig": sig,
            "device": { "id": r.id, "name": r.name, "kind": r.kind, "runsCore": r.runs_core, "publicKey": r.public_key } })
    }
    pub fn takes_out(&self, d: &Device, known: &[&Device]) -> Value {
        let mut known: Vec<String> = known.iter().map(|k| k.id()).collect();
        known.sort();
        let (id, key) = (d.id(), self.public());
        let sig = b64(&self.key.sign(&out_bytes(&key, 0, &id, 0, &known, &[])));
        json!({ "key": key, "stay": 0, "device": id, "gen": 0, "known": known, "heard": [], "sig": sig })
    }
}
