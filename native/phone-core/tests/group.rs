//! The person's environments on the phone (`group.rs`): what an environment lists is taken in on the signed statements alone, and one that is out goes at once.

mod signers;

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use moss_phone_core::{
    belong::same_phone_bytes,
    computers,
    group::{self, GroupChange, Opened},
    keys::verify_ed25519,
    AnswerKeyHolder, CoreConfig, PairedComputer, PhoneApp, PhoneCore, PhoneOs, RelayChoice, SecretStorage, StorageError,
};
use serde_json::{json, Value};
use signers::{id_of, Device};

#[derive(Default)]
struct Store(Mutex<HashMap<String, Vec<u8>>>);
impl SecretStorage for Store {
    fn load(&self, name: String) -> Result<Option<Vec<u8>>, StorageError> {
        Ok(self.0.lock().unwrap().get(&name).cloned())
    }
    fn save(&self, name: String, value: Vec<u8>) -> Result<(), StorageError> {
        self.0.lock().unwrap().insert(name, value);
        Ok(())
    }
    fn delete(&self, name: String) -> Result<(), StorageError> {
        self.0.lock().unwrap().remove(&name);
        Ok(())
    }
}

struct Phone {
    storage: Arc<dyn SecretStorage>,
    me: Device,
}
impl Phone {
    /// A phone the person paired with these environments.
    fn paired_with(envs: &[&Device]) -> Self {
        let p = Phone { storage: Arc::new(Store::default()), me: Device::new(9, "Phone", "phone") };
        for e in envs {
            p.pair(e);
            group::paired(&p.storage, &e.id(), Opened::default()).unwrap();
        }
        p
    }
    fn pair(&self, e: &Device) {
        let id = e.id();
        let c = PairedComputer {
            name: e.name.into(), public_key: e.public(), relay: None, addrs: vec!["192.0.2.1:4000".into()], pair_id: Some(format!("pair-{}", e.name)), group: None,
            app: PhoneApp::Code, paired_at: 1, id,
        };
        let items = vec![(computers::pair_key_item(&format!("pair-{}", e.name)), zeroize::Zeroizing::new(vec![1]))];
        computers::store_pairing(&self.storage, &c, items).unwrap();
    }
    fn asks(&self, e: &Device, answer: Value) -> GroupChange {
        let asked = PairedComputer { id: e.id(), name: e.name.into(), public_key: e.public(), relay: None, addrs: vec![], pair_id: None, group: None, app: PhoneApp::Code, paired_at: 1 };
        group::take_in(&self.storage, &self.me.id(), &asked, &answer).unwrap()
    }
    fn has(&self) -> Vec<String> {
        let mut v: Vec<String> = computers::list(&self.storage).unwrap().into_iter().map(|c| c.name).collect();
        v.sort();
        v
    }
}
fn listed(d: &Device) -> Value {
    json!({ "id": d.id(), "name": d.name, "publicKey": d.public(), "addrs": ["192.0.2.7:4000"], "isThis": false, "isMain": false, "online": true })
}
fn says(envs: &[&Device], ins: Vec<Value>, outs: Vec<Value>) -> Value {
    json!({ "environments": envs.iter().map(|e| listed(e)).collect::<Vec<_>>(), "statements": { "ins": ins, "outs": outs, "same": [] } })
}
fn both(a: &Device, b: &Device) -> Vec<Value> {
    vec![a.lets_in(b), b.lets_in(a)]
}
fn four() -> (Device, Device, Device, Device) {
    (Device::new(1, "Studio", "desktop"), Device::new(2, "Laptop", "desktop"), Device::new(3, "Server", "server"), Device::new(4, "Other", "desktop"))
}

#[test]
fn paired_with_one_the_phone_has_them_all_and_the_ones_nobody_signed_for_not() {
    let (studio, laptop, server, other) = four();
    let p = Phone::paired_with(&[&studio]);
    let mut answer = says(&[&studio, &laptop, &server, &other], [both(&studio, &laptop), both(&laptop, &server), vec![studio.lets_in(&p.me)]].concat(), vec![]);
    // The list's own words are not what it is known by.
    answer["environments"][1]["name"] = json!("Not Laptop");
    answer["environments"][1]["publicKey"] = json!(other.public());
    let c = p.asks(&studio, answer.clone());
    assert_eq!(p.has(), ["Laptop", "Server", "Studio"]);
    assert_eq!((c.added.len(), c.gone.len(), c.self_out), (2, 0, false));
    let l = c.environments.iter().find(|e| e.id == laptop.id()).unwrap();
    assert_eq!((l.public_key.clone(), l.addrs.clone(), l.app, l.pair_id.clone()), (laptop.public(), vec!["192.0.2.7:4000".to_string()], PhoneApp::Code, None));
    // Asked again, nothing is new.
    let again = p.asks(&studio, answer);
    assert!(again.added.is_empty() && again.gone.is_empty());
}

#[test]
fn a_list_with_no_statements_changes_nothing() {
    let (studio, laptop, ..) = four();
    let p = Phone::paired_with(&[&studio]);
    assert!(p.asks(&studio, json!({ "environments": [listed(&laptop)] })).added.is_empty());
    assert_eq!(p.has(), ["Studio"]);
}

#[test]
fn one_that_is_out_goes_at_once_and_an_older_answer_does_not_bring_it_back() {
    let (studio, laptop, server, _) = four();
    let p = Phone::paired_with(&[&studio]);
    let ins = [both(&studio, &laptop), both(&laptop, &server), vec![studio.lets_in(&p.me)]].concat();
    let before = says(&[&studio, &laptop, &server], ins.clone(), vec![]);
    p.asks(&studio, before.clone());
    let c = p.asks(&laptop, says(&[&studio, &laptop], ins, vec![laptop.takes_out(&server, &[&studio, &laptop, &p.me], &[])]));
    assert_eq!(c.gone, [server.id()]);
    assert_eq!(p.has(), ["Laptop", "Studio"]);
    assert!(p.asks(&studio, before).added.is_empty());
    assert_eq!(p.has(), ["Laptop", "Studio"]);
}

#[test]
fn the_one_he_paired_with_goes_too_when_it_is_out_and_the_rest_stay_until_he_pairs_it_again() {
    let (studio, laptop, server, _) = four();
    let p = Phone::paired_with(&[&studio]);
    let ins = [both(&studio, &laptop), both(&laptop, &server), vec![studio.lets_in(&p.me)]].concat();
    p.asks(&studio, says(&[&studio, &laptop, &server], ins.clone(), vec![]));
    let out = vec![laptop.takes_out(&studio, &[&laptop, &server, &p.me], &ins)];
    let c = p.asks(&laptop, says(&[&laptop, &server], ins.clone(), out.clone()));
    assert_eq!(c.gone, [studio.id()]);
    // The two that came through it are now all the phone has: they stand on what Laptop's removal says of them.
    assert_eq!(p.has(), ["Laptop", "Server"]);
    assert!(p.asks(&laptop, says(&[&laptop, &server], ins.clone(), out.clone())).gone.is_empty(), "nor the next time it asks");
    assert_eq!(p.has(), ["Laptop", "Server"]);
    assert!(p.storage.load("pair-key:pair-Studio".into()).unwrap().is_none(), "what its pairing kept went with it");
    p.pair(&studio);
    // It names its old stay, not having heard of the removal: it is told the one this pairing opens, which comes after what is known here.
    let (opened, tell) = group::stay_for(&p.storage, &studio.id(), Some(0.0), &[]).unwrap();
    assert!(tell && opened.stay > 0);
    assert_eq!(opened.after, [id_of(&out[0])]);
    group::paired(&p.storage, &studio.id(), opened).unwrap();
    let c = p.asks(&studio, says(&[&studio], ins.clone(), out.clone()));
    assert!(c.gone.is_empty());
    assert_eq!(p.has(), ["Laptop", "Server", "Studio"]);
    // Removed once more, it is out once more.
    let c = p.asks(&laptop, says(&[&laptop], ins.clone(), vec![out[0].clone(), server.takes_out(&studio, &[&laptop, &p.me], &ins)]));
    assert_eq!(c.gone, [studio.id()]);
}

#[test]
fn a_pairing_is_in_the_stay_the_environment_names_and_after_the_removals_it_shows() {
    let (studio, laptop, server, other) = four();
    let p = Phone::paired_with(&[]);
    let stay = |says: Option<f64>, left: &[Value]| group::stay_for(&p.storage, &studio.id(), says, left).unwrap();
    // The first time, and with an older MOSS that names none.
    assert_eq!(stay(Some(0.0), &[]), (Opened::default(), false));
    assert_eq!(stay(None, &[]), (Opened::default(), false));
    // One that was removed elsewhere names a new stay and shows by what: only what is about it, and signed.
    let out = laptop.takes_out(&studio, &[&server], &[]);
    let mut unsigned = server.takes_out(&studio, &[], &[]);
    unsigned["gen"] = json!(4);
    let (opened, tell) = stay(Some(77.0), &[out.clone(), laptop.takes_out(&other, &[], &[]), unsigned, json!("no")]);
    assert_eq!((opened, tell), (Opened { stay: 77, after: vec![id_of(&out)] }, false));
    // What is no stay's name isn't taken for one.
    for no in [-1.0, 0.5, 1e12, f64::NAN] {
        assert_eq!(stay(Some(no), &[]), (Opened::default(), false), "{no}");
    }
}

#[test]
fn a_pairing_from_before_the_group_counts_and_one_already_out_then_does_not() {
    let (studio, laptop, server, _) = four();
    let p = Phone::paired_with(&[]);
    p.pair(&studio);
    p.pair(&server);
    let ins = [both(&studio, &laptop), both(&laptop, &server)].concat();
    let c = p.asks(&studio, says(&[&studio, &laptop], ins, vec![laptop.takes_out(&server, &[&studio, &laptop], &[])]));
    assert_eq!((c.added, c.gone), (vec![laptop.id()], vec![server.id()]));
    assert_eq!(p.has(), ["Laptop", "Studio"]);
}

#[test]
fn a_phone_that_is_out_takes_nothing_in() {
    let (studio, laptop, ..) = four();
    let p = Phone::paired_with(&[&studio]);
    let ins = [both(&studio, &laptop), vec![studio.lets_in(&p.me)]].concat();
    let c = p.asks(&studio, says(&[&studio, &laptop], ins, vec![laptop.takes_out(&p.me, &[&studio, &laptop], &[])]));
    assert!(c.self_out && c.added.is_empty());
    assert_eq!(p.has(), ["Studio"]);
}

#[test]
fn an_answer_from_one_forgotten_meanwhile_brings_nothing_in() {
    let (studio, laptop, ..) = four();
    let p = Phone::paired_with(&[&studio]);
    computers::forget(&p.storage, &studio.id()).unwrap();
    group::forgotten(&p.storage, &studio.id()).unwrap();
    assert!(p.asks(&studio, says(&[&studio, &laptop], both(&studio, &laptop), vec![])).added.is_empty());
    assert!(p.has().is_empty());
}

#[test]
fn the_ones_that_came_through_one_stay_when_it_is_forgotten_here() {
    let (studio, laptop, server, _) = four();
    let p = Phone::paired_with(&[&studio]);
    let ins = [both(&studio, &laptop), both(&laptop, &server), vec![studio.lets_in(&p.me)]].concat();
    p.asks(&studio, says(&[&studio, &laptop, &server], ins.clone(), vec![]));
    // Studio turned the phone away before anybody else told of it.
    computers::forget(&p.storage, &studio.id()).unwrap();
    group::forgotten(&p.storage, &studio.id()).unwrap();
    let c = p.asks(&laptop, says(&[&laptop, &server], ins.clone(), vec![laptop.takes_out(&studio, &[&server, &p.me], &ins)]));
    assert!(c.gone.is_empty() && c.added.is_empty());
    assert_eq!(p.has(), ["Laptop", "Server"]);
}

#[test]
fn a_long_list_is_taken_to_its_limit() {
    let studio = Device::new(1, "Studio", "desktop");
    let p = Phone::paired_with(&[&studio]);
    let many: Vec<Device> = (20..110).map(|n| Device::new(n, "Desk", "desktop")).collect();
    let mut answer = says(&many.iter().collect::<Vec<_>>(), many.iter().map(|d| studio.lets_in(d)).collect(), vec![]);
    answer["environments"][0]["addrs"] = json!((0..40).map(|n| format!("192.0.2.{n}:4000")).chain(["not an address".to_string()]).collect::<Vec<_>>());
    let c = p.asks(&studio, answer);
    assert_eq!(c.environments.len(), group::MAX_ENVIRONMENTS);
    assert!(c.environments.iter().all(|e| e.addrs.len() <= 8));
}

#[test]
fn one_key_of_the_phone_says_to_one_environment_that_another_is_the_same_phone() {
    let core = || PhoneCore::new(Arc::new(Store::default()), CoreConfig { device_name: "Phone".into(), holder: AnswerKeyHolder::Keychain, os: PhoneOs::Ios, relay: RelayChoice::Default, bind_addr: None }).unwrap();
    let (first, second, studio) = (core(), core(), Device::new(1, "Studio", "desktop"));
    let (a, b) = (first.identity(), second.identity());
    let said = second.same_phone(studio.id(), a.device_id.clone()).unwrap();
    assert_eq!(said.public_key, b.public_key);
    let raw = |t: &str| moss_phone_core::bytes::from_b64(t).unwrap();
    assert!(verify_ed25519(&raw(&said.public_key), &same_phone_bytes(&studio.id(), &a.device_id, &b.device_id), &raw(&said.sig)));
    assert!(second.same_phone(studio.id(), b.device_id).is_err(), "not of itself");
    assert!(second.same_phone("Studio".into(), a.device_id).is_err());
}

#[test]
fn the_key_a_phone_had_says_to_one_environment_which_new_key_takes_its_place() {
    let core = || PhoneCore::new(Arc::new(Store::default()), CoreConfig { device_name: "Phone".into(), holder: AnswerKeyHolder::Keychain, os: PhoneOs::Ios, relay: RelayChoice::Default, bind_addr: None }).unwrap();
    let (old, new, studio, laptop) = (core(), core(), Device::new(1, "Studio", "desktop"), Device::new(2, "Laptop", "desktop"));
    let (a, b) = (old.identity(), new.identity());
    let said = old.replaced_by(studio.id(), b.device_id.clone()).unwrap();
    let raw = |t: &str| moss_phone_core::bytes::from_b64(t).unwrap();
    let covers = |bytes: Vec<u8>| verify_ed25519(&raw(&a.public_key), &bytes, &raw(&said.sig));
    assert_eq!(said.public_key, a.public_key);
    assert!(covers(group::replaces_phone_bytes(&studio.id(), &b.device_id, &a.device_id)));
    // For no other environment, no other new key, not the other way round, and not as another statement of the phone's.
    assert!(!covers(group::replaces_phone_bytes(&laptop.id(), &b.device_id, &a.device_id)));
    assert!(!covers(group::replaces_phone_bytes(&studio.id(), &laptop.id(), &a.device_id)));
    assert!(!covers(group::replaces_phone_bytes(&studio.id(), &a.device_id, &b.device_id)));
    assert!(!covers(same_phone_bytes(&studio.id(), &b.device_id, &a.device_id)));
    assert!(old.replaced_by(studio.id(), a.device_id).is_err(), "not by itself");
    assert!(old.replaced_by("Studio".into(), b.device_id).is_err());
}

#[test]
fn what_the_old_key_said_is_kept_until_the_environment_has_it_and_goes_with_the_environment() {
    let storage: Arc<dyn SecretStorage> = Arc::new(Store::default());
    let said = |n: &str| group::SamePhone { public_key: n.into(), sig: format!("{n} signed") };
    group::keep_replaced(&storage, "studio", said("one")).unwrap();
    group::keep_replaced(&storage, "studio", said("one")).unwrap();
    group::keep_replaced(&storage, "studio", said("two")).unwrap();
    group::keep_replaced(&storage, "laptop", said("three")).unwrap();
    assert_eq!(group::replaced(&storage, "studio").unwrap(), [said("one"), said("two")]);
    group::drop_replaced(&storage, "studio", Some(&said("one"))).unwrap();
    assert_eq!(group::replaced(&storage, "studio").unwrap(), [said("two")]);
    group::drop_replaced(&storage, "studio", None).unwrap();
    assert!(group::replaced(&storage, "studio").unwrap().is_empty());
    group::drop_replaced(&storage, "laptop", Some(&said("three"))).unwrap();
    assert!(storage.load(group::REPLACES.into()).unwrap().is_none(), "nothing stays when nothing waits");
}
