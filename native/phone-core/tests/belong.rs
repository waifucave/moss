//! Who belongs to the person's devices, as the phone reads it (`belong.rs`): an environment comes in only by signatures that lead to it from one the
//! person paired this phone with, and one that was removed or left is out.

use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};

mod signers;

use moss_phone_core::belong::{in_bytes, out_bytes, read_group, read_in, read_on_phone, read_out, read_same, same_bytes, same_phone_bytes, without_own, GroupSet, Own, MAX_STATEMENTS};
use serde_json::{json, Value};
use signers::{id_of, Device};

/// Read from its place in the repository, as the engine's own rows read it.
fn vectors() -> Value {
    let at = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/core/src/devices/tests/belong-vectors.json");
    serde_json::from_slice(&std::fs::read(at).unwrap()).unwrap()
}
fn strings(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect()
}
fn set(ins: Vec<Value>, outs: Vec<Value>) -> GroupSet {
    let mut s = GroupSet::default();
    s.merge(&json!({ "ins": ins, "outs": outs }));
    s
}
fn paired(a: &Device, b: &Device) -> Vec<Value> {
    vec![a.lets_in(b), b.lets_in(a)]
}
fn own(l: &[&Device]) -> Vec<Own> {
    l.iter().map(|d| Own { id: d.id(), ..Own::default() }).collect()
}
/// Who belongs for the phone, by name; an environment only its own pairing names by its id.
fn members(s: &GroupSet, phone: &Device, with: &[&Device]) -> Vec<String> {
    let mut v: Vec<String> = read_on_phone(s, &phone.id(), &own(with)).members.into_iter().map(|(id, r)| r.map_or(id, |r| r.name)).collect();
    v.sort();
    v
}
fn devices() -> (Device, Device, Device, Device, Device) {
    (Device::new(1, "Studio", "desktop"), Device::new(2, "Laptop", "desktop"), Device::new(3, "Server", "server"), Device::new(4, "Other", "desktop"), Device::new(9, "Phone", "phone"))
}

#[test]
fn the_statements_are_signed_over_the_engines_bytes() {
    let v = vectors();
    let of = |k: &str| v["bytes"][k].clone();
    let same_as = |k: &str, b: Vec<u8>| assert_eq!(json!(moss_phone_core::bytes::hex(&b)), of(k)["hex"], "{k}");
    let s = read_in(&of("in")["statement"]).unwrap();
    same_as("in", in_bytes(&s.signed.key, s.signed.stay, &s.device, s.gen, s.rev, &s.after));
    let o = read_out(&of("out")["statement"]).unwrap();
    same_as("out", out_bytes(&o.signed.key, o.signed.stay, &o.device, o.gen, &o.known, &o.keeps));
    let s = read_same(&of("same")["statement"]).unwrap();
    same_as("same", same_bytes(&s.signed.key, s.signed.stay, &s.phones));
    let id = |k: &str| of("samePhone")[k].as_str().unwrap().to_string();
    same_as("samePhone", same_phone_bytes(&id("to"), &id("caller"), &id("other")));
    let id = |k: &str| of("replacesPhone")[k].as_str().unwrap().to_string();
    same_as("replacesPhone", moss_phone_core::group::replaces_phone_bytes(&id("to"), &id("caller"), &id("old")));
    // Every statement of the file is taken as signed.
    let all = |kind: &str| v["cases"].as_array().unwrap().iter().flat_map(|c| c["set"][kind].as_array().cloned().unwrap_or_default()).collect::<Vec<_>>();
    assert!(all("ins").iter().all(|s| read_in(s).is_some()) && all("outs").iter().all(|s| read_out(s).is_some()));
    assert!(!all("same").is_empty() && all("same").iter().all(|s| read_same(s).is_some()));
}

#[test]
fn every_case_the_engine_and_the_phone_share_reads_as_it_says() {
    let v = vectors();
    assert_eq!(v["v"], 2);
    for c in v["cases"].as_array().unwrap() {
        let mut s = GroupSet::default();
        s.merge(&c["set"]);
        let me = c["self"].as_str().unwrap();
        let r = read_group(&s, me);
        let sorted = |l: Vec<String>| l.into_iter().collect::<BTreeSet<_>>();
        assert_eq!(sorted(r.members.keys().cloned().collect()), sorted(strings(&c["members"])), "{}", c["name"]);
        // A reader's own list of the outs its pairing came after (`after`) is a computer's; a phone goes by the ins about it.
        if c["after"].as_array().unwrap().is_empty() {
            assert_eq!(json!(r.self_out), c["selfOut"], "{}", c["name"]);
        }
        assert_eq!(sorted(r.counts.into_iter().collect()), sorted(strings(&c["counts"])), "{}", c["name"]);
    }
}

#[test]
fn what_an_environment_he_paired_with_belongs_with_belongs() {
    let (studio, laptop, server, _, phone) = devices();
    let s = set([paired(&studio, &laptop), paired(&laptop, &server), vec![studio.lets_in(&phone)]].concat(), vec![]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Server", "Studio"]);
    assert!(members(&s, &phone, &[]).is_empty(), "with no pairing of its own the phone has nobody");
}

#[test]
fn one_that_no_signature_leads_to_is_not_in() {
    let (studio, laptop, server, other, phone) = devices();
    // It says so itself, or a stranger says it, or the phone's name is on it.
    let s = set([paired(&studio, &laptop), vec![other.lets_in(&studio), other.lets_in(&server), phone.lets_in_at(&server, 1, &[])]].concat(), vec![]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Studio"]);
}

#[test]
fn a_stranger_makes_nobody_a_computer_and_its_words_take_no_room() {
    let (studio, laptop, server, other, phone) = devices();
    // A phone a member let in lets nobody in, whatever a stranger calls it.
    let pocket = Device::new(5, "Pocket", "phone");
    let same_key = Device::new(5, "Pocket", "desktop");
    let s = set([paired(&studio, &laptop), vec![studio.lets_in(&pocket), other.lets_in(&same_key), pocket.lets_in(&server)]].concat(), vec![]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Pocket", "Studio"]);

    let many: Vec<Value> = (0..MAX_STATEMENTS as i64).map(|n| other.lets_in_at(&server, n, &[])).collect();
    let mut full = GroupSet::default();
    full.merge(&json!({ "ins": many }));
    full.merge(&json!({ "ins": paired(&studio, &laptop), "outs": [studio.takes_out(&laptop, &[], &paired(&studio, &laptop))] }));
    full.tidy(&phone.id(), &own(&[&studio]));
    assert_eq!((full.ins.len(), full.outs.len()), (2, 1));
    assert_eq!(members(&full, &phone, &[&studio]), ["Studio"]);
}

#[test]
fn a_statement_that_is_not_signed_as_it_says_is_not_taken() {
    let (studio, laptop, _, other, _) = devices();
    let good = studio.lets_in(&laptop);
    assert!(read_in(&good).is_some());
    let with = |k: &str, v: Value| {
        let mut x = good.clone();
        x[k] = v;
        x
    };
    let mut other_key = good.clone();
    other_key["device"]["publicKey"] = json!(other.public());
    let after = json!([studio.id()]);
    for bad in [with("key", json!(other.public())), with("gen", json!(1)), with("gen", json!(-1)), with("gen", json!(0.5)), with("sig", json!("AAAA")), with("after", after), with("after", json!(null)), with("device", other.lets_in(&studio)["device"].clone()), other_key] {
        assert!(read_in(&bad).is_none(), "{bad}");
    }
    assert!(read_in(&studio.lets_in(&studio)).is_none(), "a device never speaks for itself");
}

#[test]
fn a_removed_environment_is_out_also_the_one_he_paired_this_phone_with() {
    let (studio, laptop, server, other, phone) = devices();
    let ins = [paired(&studio, &laptop), paired(&laptop, &server), vec![studio.lets_in(&phone)]].concat();
    let s = set(ins.clone(), vec![laptop.takes_out(&server, &[&studio, &phone], &ins)]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Studio"]);
    // Laptop removes Studio, through which the phone came in: the rest stays, and what Studio lets in from then on isn't.
    let out = laptop.takes_out(&studio, &[&server, &phone], &ins);
    let s = set([ins, vec![studio.lets_in(&other)]].concat(), vec![out.clone()]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Server"]);
    let r = read_on_phone(&s, &phone.id(), &own(&[&studio]));
    assert!(r.gone.contains(&studio.id()) && !r.self_out);
    // Paired again on this phone, the pairing comes after that removal, and any other one ends it.
    let again = vec![Own { id: studio.id(), ..Own::default() }, Own { id: studio.id(), stay: 7, after: vec![id_of(&out)] }];
    assert!(read_on_phone(&s, &phone.id(), &again).members.contains_key(&studio.id()));
    let mut later = s.clone();
    later.merge(&json!({ "outs": [server.takes_out(&studio, &[&laptop, &phone], &[])] }));
    assert!(!read_on_phone(&later, &phone.id(), &again).members.contains_key(&studio.id()));
}

#[test]
fn a_removal_counts_whatever_stay_the_environment_was_said_to_be_in() {
    let (studio, laptop, server, _, phone) = devices();
    let ins = [paired(&studio, &laptop), vec![studio.lets_in_at(&server, 999, &[]), server.lets_in(&studio)]].concat();
    let s = set(ins.clone(), vec![laptop.takes_out(&server, &[&studio], &ins)]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Studio"]);
    // The same for the one the phone is paired with, whatever it called its own stay then.
    let far = [Own { id: studio.id(), stay: 999, after: vec![] }, Own { id: laptop.id(), ..Own::default() }];
    let s = set(paired(&studio, &laptop), vec![laptop.takes_out(&studio, &[], &[])]);
    assert!(!read_on_phone(&s, &phone.id(), &far).members.contains_key(&studio.id()));
}

#[test]
fn one_a_removed_environment_let_in_before_the_phone_heard_of_the_removal_goes_with_the_news() {
    let (studio, laptop, server, other, phone) = devices();
    let known = [paired(&studio, &laptop), paired(&laptop, &server), vec![studio.lets_in(&phone)]].concat();
    let before = [known.clone(), vec![server.lets_in(&other)]].concat();
    assert_eq!(members(&set(before.clone(), vec![]), &phone, &[&studio]), ["Laptop", "Other", "Server", "Studio"]);
    let s = set(before, vec![laptop.takes_out(&server, &[&studio, &phone], &known)]);
    assert_eq!(members(&s, &phone, &[&studio]), ["Laptop", "Studio"]);
}

#[test]
fn a_phone_that_was_removed_or_left_is_out() {
    let (studio, laptop, _, _, phone) = devices();
    let ins = [paired(&studio, &laptop), vec![studio.lets_in(&phone)]].concat();
    assert!(!read_on_phone(&set(ins.clone(), vec![]), &phone.id(), &own(&[&studio])).self_out);
    let out = laptop.takes_out(&phone, &[&studio], &[]);
    assert!(read_on_phone(&set(ins.clone(), vec![out.clone()]), &phone.id(), &own(&[&studio])).self_out);
    let again = [ins, vec![studio.lets_in_at(&phone, 5, &[out.clone()])]].concat();
    assert!(!read_on_phone(&set(again, vec![out]), &phone.id(), &own(&[&studio])).self_out, "paired again after it");
}

#[test]
fn what_is_kept_reads_the_same_and_nothing_comes_twice() {
    let mut s = GroupSet::default();
    for c in vectors()["cases"].as_array().unwrap() {
        s.merge(&c["set"]);
    }
    assert!(!s.ins.is_empty() && !s.outs.is_empty() && !s.same.is_empty());
    let mut kept = GroupSet::default();
    assert!(kept.merge(&s.to_json()));
    assert_eq!(kept, s);
    assert!(!s.merge(&kept.to_json()));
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
    let (mut read, mut with_outs, mut own_out, mut tidied) = (0, 0, 0, 0);
    let mut crowded = 0;
    for (n, g) in v["groups"].as_array().unwrap().iter().enumerate() {
        let mut s = GroupSet::default();
        for part in g["sets"].as_array().unwrap() {
            s.merge(part);
        }
        for (r, phone) in g["readings"].as_array().unwrap().iter().map(|r| (r, false)).chain([(&g["phone"], true)]) {
            let own: Vec<Own> = r["own"].as_array().unwrap().iter().map(|o| Own { id: o["id"].as_str().unwrap().into(), stay: o["stay"].as_i64().unwrap(), after: strings(&o["after"]) }).collect();
            let me = r["me"].as_str().unwrap();
            let mine = if phone { read_on_phone(&s, me, &own) } else { read_group(&s, me) };
            let members: BTreeMap<&String, Option<&String>> = mine.members.iter().map(|(id, d)| (id, d.as_ref().map(|d| &d.name))).collect();
            let theirs: Vec<(Value, Value)> = r["members"].as_array().unwrap().iter().map(|m| (m[0].clone(), m[1].clone())).collect();
            assert_eq!(members.keys().map(|m| json!(m)).collect::<Vec<_>>(), theirs.iter().map(|m| m.0.clone()).collect::<Vec<_>>(), "group {n}, {me}");
            for (name, (id, theirs)) in members.values().zip(&theirs) {
                // One the phone is paired with: the engine reads the phone's own word for its name as one more; the phone keeps the group's.
                let own = own.iter().any(|o| json!(o.id) == *id);
                assert!(own || json!(name) == *theirs, "names of group {n}, {me}");
            }
            assert_eq!(json!(mine.self_out), r["selfOut"], "group {n}, {me}");
            assert_eq!(json!(mine.gone.iter().collect::<BTreeSet<_>>()), r["gone"], "group {n}, {me}");
            // What a reader keeps after tidying reads the same, and is what the engine keeps.
            let mut tidy = s.clone();
            if phone {
                without_own(&mut tidy, me);
            }
            let before = tidy.ins.len() + tidy.outs.len();
            tidy.tidy(me, &own);
            if !r["kept"].is_null() {
                assert_eq!(json!([tidy.ins.len(), tidy.outs.len(), tidy.same.len()]), r["kept"], "group {n}, {me}");
            }
            let after = if phone { read_on_phone(&tidy, me, &own) } else { read_group(&tidy, me) };
            crowded += usize::from(s.ins.iter().filter(|x| mine.counts.contains(&x.signed.id)).count() > MAX_STATEMENTS);
            assert_eq!((after.members, after.gone, after.self_out), (mine.members, mine.gone.clone(), mine.self_out), "group {n}, {me}, tidied");
            read += 1;
            tidied += usize::from(tidy.ins.len() + tidy.outs.len() < before);
            with_outs += usize::from(!mine.gone.is_empty());
            own_out += usize::from(phone && own.iter().any(|o| mine.gone.contains(&o.id)));
        }
    }
    println!("{read} readings, {with_outs} with one out, {own_out} with one the phone paired with out, {tidied} with strangers' words, {crowded} with more than there is room for");
    assert!(read > 3000 && with_outs > 1000 && own_out > 50 && tidied > 500 && crowded > 0);
}
