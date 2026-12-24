//! Who belongs to the person's devices, as the phone reads it (`belong.rs`): an environment comes in only by signatures that lead to it from one the
//! person paired this phone with, and one that was removed or left is out.

use std::path::PathBuf;

use moss_phone_core::{
    belong::{in_bytes, out_bytes, read_group, read_in, read_on_phone, GroupSet, Own, Record},
    bytes::b64,
    keys::{device_id_for, Ed25519Key},
};
use serde_json::{json, Value};

struct Device {
    key: Ed25519Key,
    name: &'static str,
    kind: &'static str,
}
impl Device {
    fn new(n: u8, name: &'static str, kind: &'static str) -> Self {
        Device { key: Ed25519Key::from_seed(&[n; 32]), name, kind }
    }
    fn id(&self) -> String {
        device_id_for(&self.key.public())
    }
    fn public(&self) -> String {
        b64(&self.key.public())
    }
    fn record(&self) -> Record {
        Record {
            id: self.id(), name: self.name.into(), kind: self.kind.into(), runs_core: self.kind != "phone", public_key: self.public(), os: None, computer: None,
            has_display: None, app: None, phone_parent: None, answer_key: None,
        }
    }
    fn lets_in(&self, d: &Device, stay: i64, gen: i64) -> Value {
        let (r, key) = (d.record(), self.public());
        let sig = b64(&self.key.sign(&in_bytes(&key, stay, &r, gen, 0)));
        json!({ "key": key, "stay": stay, "gen": gen, "rev": 0, "sig": sig,
            "device": { "id": r.id, "name": r.name, "kind": r.kind, "runsCore": r.runs_core, "publicKey": r.public_key } })
    }
    fn takes_out(&self, d: &Device, known: &[&Device]) -> Value {
        let mut known: Vec<String> = known.iter().map(|k| k.id()).collect();
        known.sort();
        let (id, key) = (d.id(), self.public());
        let sig = b64(&self.key.sign(&out_bytes(&key, 0, &id, 0, &known, &[])));
        json!({ "key": key, "stay": 0, "device": id, "gen": 0, "known": known, "heard": [], "sig": sig })
    }
}
fn set(ins: Vec<Value>, outs: Vec<Value>) -> GroupSet {
    let mut s = GroupSet::default();
    s.merge(&json!({ "ins": ins, "outs": outs }));
    s
}
fn paired(a: &Device, b: &Device) -> Vec<Value> {
    vec![a.lets_in(b, 0, 0), b.lets_in(a, 0, 0)]
}
/// Who belongs for the phone, by name; an environment only its own pairing names by its id.
fn members(s: &GroupSet, phone: &Device, own: &[&Device]) -> Vec<String> {
    let own: Vec<Own> = own.iter().map(|d| Own { id: d.id(), stay: 0 }).collect();
    let mut v: Vec<String> = read_on_phone(s, &phone.id(), &own).members.into_iter().map(|(id, r)| r.map_or(id, |r| r.name)).collect();
    v.sort();
    v
}
fn devices() -> (Device, Device, Device, Device, Device) {
    (Device::new(1, "Studio", "desktop"), Device::new(2, "Laptop", "desktop"), Device::new(3, "Server", "server"), Device::new(4, "Other", "desktop"), Device::new(9, "Phone", "phone"))
}

#[test]
fn what_an_environment_he_paired_with_belongs_with_belongs() {
    let (studio, laptop, server, _, phone) = devices();
    let s = set([paired(&studio, &laptop), paired(&laptop, &server), vec![studio.lets_in(&phone, 0, 0)]].concat(), vec![]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Server", "Studio"]);
    assert!(members(&s, &phone, &[]).is_empty(), "with no pairing of its own the phone has nobody");
}

#[test]
fn one_that_no_signature_leads_to_is_not_in() {
    let (studio, laptop, server, other, phone) = devices();
    // It says so itself, or a stranger says it, or the phone's name is on it.
    let s = set([paired(&studio, &laptop), vec![other.lets_in(&studio, 0, 0), other.lets_in(&server, 0, 0), phone.lets_in(&server, 1, 0)]].concat(), vec![]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Studio"]);
}

#[test]
fn a_statement_that_is_not_signed_as_it_says_is_not_taken() {
    let (studio, laptop, _, other, _) = devices();
    let good = studio.lets_in(&laptop, 0, 0);
    assert!(read_in(&good).is_some());
    let with = |k: &str, v: Value| {
        let mut x = good.clone();
        x[k] = v;
        x
    };
    let mut other_key = good.clone();
    other_key["device"]["publicKey"] = json!(other.public());
    for bad in [with("key", json!(other.public())), with("gen", json!(1)), with("gen", json!(-1)), with("gen", json!(0.5)), with("sig", json!("AAAA")), with("device", other.lets_in(&studio, 0, 0)["device"].clone()), other_key] {
        assert!(read_in(&bad).is_none(), "{bad}");
    }
    assert!(read_in(&studio.lets_in(&studio, 0, 0)).is_none(), "a device never speaks for itself");
}

#[test]
fn a_removed_environment_is_out_also_the_one_he_paired_this_phone_with() {
    let (studio, laptop, server, other, phone) = devices();
    let ins = [paired(&studio, &laptop), paired(&laptop, &server), vec![studio.lets_in(&phone, 0, 0)]].concat();
    let s = set(ins.clone(), vec![laptop.takes_out(&server, &[&laptop, &studio, &phone])]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Studio"]);
    // Laptop removes Studio, through which the phone came in: the rest stays, and what Studio lets in from then on isn't.
    let s = set([ins, vec![studio.lets_in(&other, 0, 0)]].concat(), vec![laptop.takes_out(&studio, &[&laptop, &server, &phone])]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Server"]);
    let r = read_on_phone(&s, &phone.id(), &[Own { id: studio.id(), stay: 0 }]);
    assert_eq!(r.gone.get(&studio.id()), Some(&0));
    assert!(!r.self_out);
    // Paired again on this phone, it is in the stay after.
    assert_eq!(s.stay_of(&studio.id()), (0, 1));
    assert!(read_on_phone(&s, &phone.id(), &[Own { id: studio.id(), stay: 1 }]).members.contains_key(&studio.id()));
}

#[test]
fn one_a_removed_environment_let_in_before_the_phone_heard_of_the_removal_goes_with_the_news() {
    let (studio, laptop, server, other, phone) = devices();
    let before = [paired(&studio, &laptop), paired(&laptop, &server), vec![studio.lets_in(&phone, 0, 0), server.lets_in(&other, 0, 0)]].concat();
    assert_eq!(members(&set(before.clone(), vec![]), &phone, &[&studio]), ["Laptop", "Other", "Server", "Studio"]);
    let s = set(before, vec![laptop.takes_out(&server, &[&laptop, &studio, &phone])]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Studio"]);
}

#[test]
fn a_phone_that_was_removed_or_left_is_out() {
    let (studio, laptop, _, _, phone) = devices();
    let ins = [paired(&studio, &laptop), vec![studio.lets_in(&phone, 0, 0)]].concat();
    let own = [Own { id: studio.id(), stay: 0 }];
    assert!(!read_on_phone(&set(ins.clone(), vec![]), &phone.id(), &own).self_out);
    let s = set(ins, vec![laptop.takes_out(&phone, &[&laptop, &studio])]);
    assert!(read_on_phone(&s, &phone.id(), &own).self_out);
}

#[test]
fn what_is_kept_reads_the_same_and_nothing_comes_twice() {
    let (studio, laptop, server, _, phone) = devices();
    let mut s = set([paired(&studio, &laptop), paired(&laptop, &server)].concat(), vec![laptop.takes_out(&server, &[&laptop])]);
    let mut kept = GroupSet::default();
    assert!(kept.merge(&s.to_json()));
    assert_eq!(kept, s);
    assert!(!s.merge(&kept.to_json()));
    assert_eq!(members(&kept, &phone, &[&studio]), members(&s, &phone, &[&studio]));
    assert!(!s.merge(&json!({ "ins": "no", "outs": [] })));
}

/// The engine's own reading, over many groups (`tests/harness/belong.ts`). Needs `bun` with the workspace installed, as tests/vectors.rs does.
#[test]
fn the_phone_reads_a_group_as_the_engine_does() {
    if std::env::var("MOSS_PC_ENGINE_TESTS").as_deref() != Ok("1") {
        return;
    }
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap();
    let bun = std::env::var("MOSS_PC_BUN").map(PathBuf::from).unwrap_or_else(|_| repo.join("scripts/pinned-bun"));
    let out = std::process::Command::new(bun).arg(repo.join("native/phone-core/tests/harness/belong.ts")).current_dir(&repo).output().expect("bun");
    assert!(out.status.success(), "belong.ts: {}", String::from_utf8_lossy(&out.stderr));
    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    let (mut read, mut with_outs, mut own_out) = (0, 0, 0);
    for (n, g) in v["groups"].as_array().unwrap().iter().enumerate() {
        let mut s = GroupSet::default();
        s.merge(&g["set"]);
        for (id, stay) in g["stays"].as_array().unwrap().iter().map(|x| (x[0].as_str().unwrap(), &x[1])) {
            assert_eq!(json!({ "now": s.stay_of(id).0, "next": s.stay_of(id).1 }), *stay, "group {n}");
        }
        for (r, phone) in g["readings"].as_array().unwrap().iter().map(|r| (r, false)).chain([(&g["phone"], true)]) {
            let own: Vec<Own> = r["own"].as_array().unwrap().iter().map(|o| Own { id: o["id"].as_str().unwrap().into(), stay: o["stay"].as_i64().unwrap() }).collect();
            let me = r["me"].as_str().unwrap();
            let mine = if phone { read_on_phone(&s, me, &own) } else { read_group(&s, me) };
            let ids = |v: &Value, at: usize| v.as_array().unwrap().iter().map(|m| m[at].clone()).collect::<Vec<_>>();
            let mut members: Vec<(&String, _)> = mine.members.iter().collect();
            members.sort_by_key(|m| m.0);
            assert_eq!(members.iter().map(|m| json!(m.0)).collect::<Vec<_>>(), ids(&r["members"], 0), "group {n}, {}", r["me"]);
            if !phone {
                assert_eq!(members.iter().map(|m| json!(m.1.as_ref().map(|d| &d.name))).collect::<Vec<_>>(), ids(&r["members"], 1), "names of group {n}");
            }
            assert_eq!(json!(mine.self_out), r["selfOut"], "group {n}, {}", r["me"]);
            let mut gone: Vec<Value> = mine.gone.iter().map(|(d, g)| json!([d, g])).collect();
            gone.sort_by_key(|x| x[0].as_str().unwrap().to_string());
            assert_eq!(json!(gone), r["gone"], "group {n}, {}", r["me"]);
            read += 1;
            with_outs += usize::from(!mine.gone.is_empty());
            own_out += usize::from(phone && own.iter().any(|o| mine.gone.get(&o.id).is_some_and(|g| *g >= o.stay)));
        }
    }
    assert!(read > 1500 && with_outs > 500 && own_out > 20, "{read} readings, {with_outs} with a removal, {own_out} with one of an environment the phone paired with");
}
