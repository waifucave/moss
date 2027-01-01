//! The person's environments as this phone keeps them (spec §8.1): paired with one, it belongs to all, so it may link with each of them.
//!
//! An environment says which there are and where they are reached (`device.environments`); that they belong is read only from the signed statements
//! that come with the list (`belong.rs`), kept here with every one heard before. So:
//!
//! * one is taken in only when signatures lead to it from an environment the person paired this phone with, under the key those signatures name;
//! * a key held is never replaced (an id is its key's hash), and every dial still has the environment prove it, as after a pairing;
//! * one that is out goes at once, whoever told of it and however it came here, and stays out until the person pairs it again.
//!
//! The list's own words are used for nothing but where to dial.

use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex, PoisonError},
};

use serde_json::{json, Value};

use crate::{
    belong::{is_id, read_on_phone, read_out, without_own, GroupSet, Own, MAX_GEN, MAX_NAMED},
    computers::{self, PairedComputer},
    error::CoreError,
    identity::SecretStorage,
    keys,
    net::{Target, ADDRS_MAX},
};

pub const GROUP: &str = "group";
/// The most environments one answer names, and the most this phone keeps.
pub const MAX_ENVIRONMENTS: usize = 64;

/// What the statements changed on this phone.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct GroupChange {
    /// Every environment this phone may link with now.
    pub environments: Vec<PairedComputer>,
    /// The ones that came in through the list just now, by id.
    pub added: Vec<String>,
    /// The ones that are out: forgotten here, with what their pairing kept.
    pub gone: Vec<String>,
    /// This phone itself is out of the person's devices.
    pub self_out: bool,
    /// The key that this phone's other app has at the environment asked, as it says: what an introduction in its place names. None from an older MOSS.
    pub other_app: Option<String>,
}

/// One of this phone's keys says that another is the same phone's (`PhoneCore::same_phone`): this one's link key, and its signature.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SamePhone {
    pub public_key: String,
    pub sig: String,
}

/// What the key a phone had with an environment signs when the phone is paired anew with it: to that environment alone, the new key's device takes the
/// old one's place.
pub fn replaces_phone_bytes(environment: &str, new: &str, old: &str) -> Vec<u8> {
    use crate::cbor::{encode, Cbor};
    encode(&Cbor::Array(vec![Cbor::text("moss/replaces-phone/1"), Cbor::text(environment), Cbor::text(new), Cbor::text(old)]))
}

/// The words of this phone's earlier keys for the environments that haven't taken them yet, by environment.
pub const REPLACES: &str = "replaces";
const MAX_REPLACES: usize = 8;

fn replaces(storage: &Arc<dyn SecretStorage>) -> Result<serde_json::Map<String, Value>, CoreError> {
    let Some(raw) = storage.load(REPLACES.into())? else { return Ok(serde_json::Map::new()) };
    serde_json::from_slice(&raw).map_err(|_| CoreError::storage("the earlier keys' item isn't a record"))
}
fn same_phone(s: &Value) -> Option<SamePhone> {
    Some(SamePhone { public_key: s["publicKey"].as_str()?.into(), sig: s["sig"].as_str()?.into() })
}
fn save_replaces(storage: &Arc<dyn SecretStorage>, all: &serde_json::Map<String, Value>) -> Result<(), CoreError> {
    if all.is_empty() {
        return Ok(storage.delete(REPLACES.into())?);
    }
    Ok(storage.save(REPLACES.into(), serde_json::to_vec(all).expect("JSON"))?)
}
/// Kept until the environment has taken it.
pub fn keep_replaced(storage: &Arc<dyn SecretStorage>, id: &str, said: SamePhone) -> Result<(), CoreError> {
    let _held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    let mut all = replaces(storage)?;
    let mine = all.entry(id).or_insert_with(|| json!([])).as_array_mut().ok_or_else(|| CoreError::storage("the earlier keys need a newer MOSS"))?;
    if !mine.iter().filter_map(same_phone).any(|s| s == said) && mine.len() < MAX_REPLACES {
        mine.push(json!({ "publicKey": said.public_key, "sig": said.sig }));
    }
    save_replaces(storage, &all)
}
pub fn replaced(storage: &Arc<dyn SecretStorage>, id: &str) -> Result<Vec<SamePhone>, CoreError> {
    let _held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    Ok(replaces(storage)?.get(id).and_then(Value::as_array).into_iter().flatten().filter_map(same_phone).collect())
}
/// The environment has it, or won't take it; none: the environment itself was forgotten.
pub fn drop_replaced(storage: &Arc<dyn SecretStorage>, id: &str, said: Option<&SamePhone>) -> Result<(), CoreError> {
    let _held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    let mut all = replaces(storage)?;
    if let Some(s) = said {
        let Some(mine) = all.get_mut(id).and_then(Value::as_array_mut) else { return Ok(()) };
        mine.retain(|row| same_phone(row).as_ref() != Some(s));
        if !mine.is_empty() {
            return save_replaces(storage, &all);
        }
    }
    all.remove(id);
    save_replaces(storage, &all)
}

#[derive(Default)]
struct Kept {
    set: GroupSet,
    // The local document only. Membership and signing always use the checked set above.
    document: Value,
    /// The pairings the person made on this phone, by environment; one that isn't here was paired before there was a group, and came after no removal.
    /// A pairing that ended stays: what the environment let in before it was removed stands on it.
    own: BTreeMap<String, Vec<Opened>>,
    /// The ones that came through the list.
    taken: Vec<String>,
}

/// The stay a pairing opens for an environment, and the outs about it that the pairing comes after (`stayFor`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Opened {
    pub stay: i64,
    pub after: Vec<String>,
}

/// Held over each read, change and write of the item.
static HELD: Mutex<()> = Mutex::new(());

fn load(storage: &Arc<dyn SecretStorage>) -> Result<Kept, CoreError> {
    let Some(raw) = storage.load(GROUP.into())? else { return Ok(Kept::default()) };
    let v: Value = serde_json::from_slice(&raw).map_err(|_| CoreError::storage("the group item isn't JSON"))?;
    let mut kept = Kept::default();
    // Checked again as they are read: nothing counts for being kept here.
    kept.set.merge(&v["set"]);
    let opened = |o: &Value| {
        let after = o["after"].as_array()?.iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
        Some(Opened { stay: o["stay"].as_i64()?, after })
    };
    kept.own = v["own"].as_object().into_iter().flatten().map(|(id, l)| (id.clone(), l.as_array().into_iter().flatten().filter_map(opened).collect())).collect();
    kept.taken = v["taken"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_string)).collect();
    kept.document = v;
    Ok(kept)
}

// An update owns just the fields it understands. Only a statement still in the
// checked set can carry additions to its stored copy. Never restore an old member.
fn additions(dst: &mut Value, src: &Value) {
    if let (Some(out), Some(fields)) = (dst.as_object_mut(), src.as_object()) {
        for (key, value) in fields {
            out.entry(key.clone()).or_insert_with(|| value.clone());
        }
    }
}

fn save(storage: &Arc<dyn SecretStorage>, k: &Kept) -> Result<(), CoreError> {
    let mut set = k.set.to_json();
    let old = &k.document["set"];
    additions(&mut set, old);
    for kind in ["ins", "outs", "same"] {
        let prior: BTreeMap<_, _> = old[kind].as_array().into_iter().flatten().filter_map(|s| Some((s["sig"].as_str()?, s))).collect();
        for row in set[kind].as_array_mut().into_iter().flatten() {
            if let Some(before) = row["sig"].as_str().and_then(|sig| prior.get(sig)) {
                additions(row, before);
                if kind == "ins" {
                    additions(&mut row["device"], &before["device"]);
                }
            }
        }
    }
    let mut own = k.document["own"].as_object().cloned().unwrap_or_default();
    // These are the stays opened here, including earlier ones. They are only ever added to.
    for (id, opened) in &k.own {
        let values = own.entry(id.clone()).or_insert_with(|| json!([]));
        if opened.is_empty() { continue; }
        let rows = values.as_array_mut().ok_or_else(|| CoreError::storage("this group needs a newer MOSS"))?;
        for o in opened {
            if !rows.iter().any(|r| r["stay"] == o.stay && r["after"] == json!(o.after)) {
                rows.push(json!({ "stay": o.stay, "after": o.after }));
            }
        }
    }
    let mut taken = json!(k.taken);
    if let (Some(rows), Some(was)) = (taken.as_array_mut(), k.document["taken"].as_array()) {
        rows.extend(was.iter().filter(|v| !v.is_string()).cloned());
    }
    let mut v = json!({ "set": set, "own": own, "taken": taken });
    additions(&mut v, &k.document);
    storage.save(GROUP.into(), serde_json::to_vec(&v).expect("JSON"))?;
    Ok(())
}

/// The stay a pairing with an environment opens, as it names it (`says`), and the outs about it the pairing comes after: those it shows (`left`) and
/// those known here. True: it is known here to be out and didn't say so; it is told the stay to sign in.
pub fn stay_for(storage: &Arc<dyn SecretStorage>, id: &str, says: Option<f64>, left: &[Value]) -> Result<(Opened, bool), CoreError> {
    let _held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    let here = load(storage)?.set.outs_of(id);
    let shown: Vec<String> = left.iter().take(MAX_NAMED).filter_map(read_out).filter(|o| o.device == id).map(|o| o.signed.id).collect();
    let knows = here.iter().all(|o| shown.contains(o));
    let mut after = [shown, here].concat();
    after.sort();
    after.dedup();
    let said = says.filter(|n| n.fract() == 0.0 && *n >= 0.0 && *n <= MAX_GEN as f64).map(|n| n as i64);
    Ok(match said {
        Some(stay) if knows => (Opened { stay, after }, false),
        _ => (Opened { stay: if after.is_empty() { 0 } else { fresh_stay() }, after }, said.is_some()),
    })
}
/// A name for the stay a pairing after a removal opens: one the device never had.
fn fresh_stay() -> i64 {
    1 + i64::from(u32::from_le_bytes(crate::bytes::random::<4>())) % (MAX_GEN - 1)
}

/// The person paired this phone with an environment, here and now.
pub fn paired(storage: &Arc<dyn SecretStorage>, id: &str, opened: Opened) -> Result<(), CoreError> {
    let _held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    let mut k = load(storage)?;
    let pairings = k.own.entry(id.into()).or_default();
    pairings.retain(|o| *o != opened);
    pairings.push(opened);
    k.taken.retain(|t| t != id);
    save(storage, &k)
}

/// An environment was forgotten on this phone, while others stay. What the devices signed stays known, and so does the person's pairing with it: the ones
/// that came through it stand on that.
pub fn forgotten(storage: &Arc<dyn SecretStorage>, id: &str) -> Result<(), CoreError> {
    let _held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    let mut k = load(storage)?;
    if !k.taken.iter().any(|t| t == id) {
        return Ok(());
    }
    k.taken.retain(|t| t != id);
    save(storage, &k)
}

/// Takes in what the environment `asked` answered to `device.environments`, over its proven link. An answer with no statements (an older MOSS)
/// proves nothing and changes nothing.
pub fn take_in(storage: &Arc<dyn SecretStorage>, me: &str, asked: &PairedComputer, answer: &Value) -> Result<GroupChange, CoreError> {
    let _held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    let mut held = computers::list(storage)?;
    let other_app = answer["otherApp"].as_str().filter(|id| is_id(id) && *id != me).map(str::to_string);
    // Forgotten while the answer was on its way: nothing it says comes in.
    if !held.iter().any(|c| c.id == asked.id) || answer.get("statements").is_none() {
        return Ok(GroupChange { environments: held, added: vec![], gone: vec![], self_out: false, other_app });
    }
    let mut k = load(storage)?;
    for c in held.iter().filter(|c| !k.taken.contains(&c.id) && is_id(&c.id)) {
        k.own.entry(c.id.clone()).or_insert_with(|| vec![Opened::default()]);
    }
    let own: Vec<Own> = k.own.iter().flat_map(|(id, l)| l.iter().map(|o| Own { id: id.clone(), stay: o.stay, after: o.after.clone() })).collect();
    k.set.merge(&answer["statements"]);
    without_own(&mut k.set, me);
    k.set.tidy(me, &own);
    let reading = read_on_phone(&k.set, me, &own);
    // What was heard is kept before anything is done by it: an out is never lost to a save that fails after it.
    save(storage, &k)?;
    if reading.self_out {
        return Ok(GroupChange { environments: held, added: vec![], gone: vec![], self_out: true, other_app: None });
    }

    let mut gone = vec![];
    for c in held.iter().filter(|c| !reading.members.contains_key(&c.id)) {
        computers::forget(storage, &c.id)?;
        k.taken.retain(|t| *t != c.id);
        gone.push(c.id.clone());
    }
    held.retain(|c| !gone.contains(&c.id));

    let mut added = vec![];
    // A list from one that is itself out says nothing any more.
    let listed = answer["environments"].as_array().filter(|_| !gone.contains(&asked.id));
    for e in listed.into_iter().flatten().take(MAX_ENVIRONMENTS) {
        let Some(record) = e["id"].as_str().and_then(|id| reading.members.get(id)).and_then(Option::as_ref).filter(|r| r.runs_core && r.id != me) else { continue };
        let relay = e["relay"].as_str().filter(|r| r.len() <= 2048).map(str::to_string);
        let addrs: Vec<String> = e["addrs"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|a| a.parse::<std::net::SocketAddr>().is_ok()).take(ADDRS_MAX).map(str::to_string).collect();
        if let Some(c) = held.iter_mut().find(|c| c.id == record.id) {
            // Held already: only where it is, and only beside where it was really reached. One the person paired learns that by itself.
            if k.taken.contains(&c.id) {
                let mut at = Target { key: [0; 32], relay: c.relay.clone().or(relay), addrs: c.addrs.clone(), others: vec![] };
                at.learn(None, addrs.into_iter().take(ADDRS_MAX / 2).collect());
                if (&at.relay, &at.addrs) != (&c.relay, &c.addrs) || c.name != record.name {
                    (c.relay, c.addrs, c.name) = (at.relay, at.addrs, record.name.clone());
                    computers::put(storage, c.clone())?;
                }
            }
            continue;
        }
        if held.len() >= MAX_ENVIRONMENTS {
            break;
        }
        let c = PairedComputer {
            id: record.id.clone(), name: record.name.clone(), public_key: record.public_key.clone(), relay, addrs, pair_id: None, group: None, app: asked.app,
            paired_at: crate::pairing::now_ms() as i64,
        };
        debug_assert_eq!(crate::bytes::from_b64(&c.public_key).map(|raw| keys::device_id_for(&raw)).as_deref(), Some(c.id.as_str()));
        // Named as taken first: a record that is there without it would read as one the person paired.
        k.taken.push(c.id.clone());
        save(storage, &k)?;
        computers::put(storage, c.clone())?;
        added.push(c.id.clone());
        held.push(c);
    }
    if !gone.is_empty() {
        save(storage, &k)?;
    }
    Ok(GroupChange { environments: held, added, gone, self_out: false, other_app })
}
