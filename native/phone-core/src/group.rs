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
    belong::{read_on_phone, GroupSet, Own},
    computers::{self, PairedComputer},
    error::CoreError,
    identity::SecretStorage,
    keys,
    net::{Target, ADDRS_MAX},
};

pub const GROUP: &str = "group";
/// The most environments one answer names, and the most this phone keeps.
pub const MAX_ENVIRONMENTS: usize = 64;
/// A pairing made here whose stay isn't known yet: the environment it was made with says it, the next time it is asked.
const NEW: i64 = -1;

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
}

/// One of this phone's keys says that another is the same phone's (`PhoneCore::same_phone`): this one's link key, and its signature.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SamePhone {
    pub public_key: String,
    pub sig: String,
}

#[derive(Default)]
struct Kept {
    set: GroupSet,
    /// The environments the person paired this phone with, each with the stays in the group those pairings were made in; one that isn't here was paired
    /// before there was a group. A pairing that ended stays: what the environment let in before it was removed stands on it.
    own: BTreeMap<String, Vec<i64>>,
    /// The ones that came through the list.
    taken: Vec<String>,
}

/// Held over each read, change and write of the item.
static HELD: Mutex<()> = Mutex::new(());

fn load(storage: &Arc<dyn SecretStorage>) -> Result<Kept, CoreError> {
    let Some(raw) = storage.load(GROUP.into())? else { return Ok(Kept::default()) };
    let v: Value = serde_json::from_slice(&raw).map_err(|_| CoreError::storage("the group item isn't JSON"))?;
    let mut kept = Kept::default();
    // Checked again as they are read: nothing counts for being kept here.
    kept.set.merge(&v["set"]);
    kept.own = v["own"].as_object().into_iter().flatten().map(|(id, n)| (id.clone(), n.as_array().into_iter().flatten().filter_map(Value::as_i64).collect())).collect();
    kept.taken = v["taken"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_string)).collect();
    Ok(kept)
}
fn save(storage: &Arc<dyn SecretStorage>, k: &Kept) -> Result<(), CoreError> {
    let v = json!({ "set": k.set.to_json(), "own": k.own, "taken": k.taken });
    storage.save(GROUP.into(), serde_json::to_vec(&v).expect("JSON"))?;
    Ok(())
}

/// The person paired this phone with an environment, here and now: also one that was out, whose next stay this opens.
pub fn paired(storage: &Arc<dyn SecretStorage>, id: &str) -> Result<(), CoreError> {
    let _held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    let mut k = load(storage)?;
    let stays = k.own.entry(id.into()).or_default();
    if !stays.contains(&NEW) {
        stays.push(NEW);
    }
    k.taken.retain(|t| t != id);
    save(storage, &k)
}

/// An environment was forgotten on this phone. What the devices signed stays known.
pub fn forgotten(storage: &Arc<dyn SecretStorage>, id: &str) -> Result<(), CoreError> {
    let _held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    let mut k = load(storage)?;
    let had = k.taken.len();
    k.taken.retain(|t| t != id);
    if k.own.remove(id).is_some() || k.taken.len() != had {
        save(storage, &k)?;
    }
    Ok(())
}

/// Takes in what the environment `asked` answered to `device.environments`, over its proven link. An answer with no statements (an older MOSS)
/// proves nothing and changes nothing.
pub fn take_in(storage: &Arc<dyn SecretStorage>, me: &str, asked: &PairedComputer, answer: &Value) -> Result<GroupChange, CoreError> {
    let _held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    let mut held = computers::list(storage)?;
    // Forgotten while the answer was on its way: nothing it says comes in.
    if !held.iter().any(|c| c.id == asked.id) || answer.get("statements").is_none() {
        return Ok(GroupChange { environments: held, added: vec![], gone: vec![], self_out: false });
    }
    let mut k = load(storage)?;
    let mut changed = k.set.merge(&answer["statements"]);
    for c in held.iter().filter(|c| !k.taken.contains(&c.id) && !k.own.contains_key(&c.id)).collect::<Vec<_>>() {
        k.own.insert(c.id.clone(), vec![k.set.stay_of(&c.id).0]);
        changed = true;
    }
    // A new pairing's stay is the next one; the environment it was made with, which knows its own best, settles which that is.
    if let Some(stays) = k.own.get_mut(&asked.id).filter(|s| s.contains(&NEW)) {
        let next = k.set.stay_of(&asked.id).1;
        stays.retain(|s| *s != NEW && *s != next);
        stays.push(next);
        changed = true;
    }
    let own: Vec<Own> = k.own.iter().flat_map(|(id, stays)| stays.iter().map(|s| Own { id: id.clone(), stay: if *s == NEW { k.set.stay_of(id).1 } else { *s } })).collect();
    let reading = read_on_phone(&k.set, me, &own);
    // What was heard is kept before anything is done by it: an out is never lost to a save that fails after it.
    if changed {
        save(storage, &k)?;
    }
    if reading.self_out {
        return Ok(GroupChange { environments: held, added: vec![], gone: vec![], self_out: true });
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
    Ok(GroupChange { environments: held, added, gone, self_out: false })
}
