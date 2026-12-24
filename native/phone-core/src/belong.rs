//! Who belongs to the person's devices, read on the phone as every computer of theirs reads it (`packages/core/src/devices/belong.ts`;
//! spec §8.1): from what the devices signed, never from the bare word of the one that hands it over.
//!
//! * **In** ("this device belongs"): signed by a computer about the device it was paired with, the person having confirmed it.
//! * **Out** ("this device is out"): signed by the computer where the person removed it, or by the device that leaves.
//!
//! A phone signs neither. What it has of its own is the pairings the person confirmed on it, so it reads each as an in of its
//! own (`Own`): the environments it paired with are where the reading starts, held to the same rules as any other in. One of
//! them that is out is out here too, and what it signed afterwards counts for nothing.
//!
//! `read_group` is `readGroup`, rule by rule, and `read_on_phone` the same from a phone; `tests/belong.rs` compares both over many groups.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use crate::{
    bytes,
    cbor::{encode, Cbor},
    keys::{self, AnswerKeyAlg},
    names::clean_name,
};

/// The highest stay number taken.
pub const MAX_GEN: i64 = 1_000_000;
/// The most statements of a kind one set holds, and the most devices one statement names.
pub const MAX_STATEMENTS: usize = 1024;
pub const MAX_NAMED: usize = 128;

/// A device as an in holds it.
#[derive(Clone, Debug, PartialEq)]
pub struct Record {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub runs_core: bool,
    /// Its link key, base64: its id is that key's hash.
    pub public_key: String,
    pub os: Option<String>,
    pub computer: Option<String>,
    pub has_display: Option<bool>,
    pub app: Option<String>,
    pub phone_parent: Option<String>,
    /// A phone's answer key: the key, how it is held, its algorithm.
    pub answer_key: Option<(String, String, AnswerKeyAlg)>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct In {
    /// The signer: its link key as sent, and the id that key makes.
    pub key: String,
    pub by: String,
    pub stay: i64,
    pub device: Record,
    pub gen: i64,
    pub rev: i64,
    pub sig: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Out {
    pub key: String,
    pub by: String,
    pub stay: i64,
    pub device: String,
    pub gen: i64,
    /// The devices the signer knew to belong, itself among them.
    pub known: Vec<String>,
    /// The outs it had heard and counted.
    pub heard: Vec<(String, i64)>,
    pub sig: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct GroupSet {
    pub ins: Vec<In>,
    pub outs: Vec<Out>,
}

/// An environment the person paired this phone with, on this phone.
#[derive(Clone, Debug, PartialEq)]
pub struct Own {
    pub id: String,
    /// Which of its stays in the group the pairing opened or found.
    pub stay: i64,
}

fn gen(v: &Value, key: &str) -> Option<i64> {
    let n = v.get(key)?.as_f64()?;
    (n.fract() == 0.0 && n >= 0.0 && n <= MAX_GEN as f64 && !n.is_sign_negative()).then_some(n as i64)
}
pub(crate) fn is_id(s: &str) -> bool {
    (16..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}
fn text(v: &Value, key: &str, max: usize) -> Option<String> {
    v.get(key)?.as_str().filter(|s| !s.is_empty() && s.encode_utf16().count() <= max).map(str::to_string)
}
/// A field that may be left out: `Err` when it is there and isn't what it should be.
fn optional<T>(v: &Value, key: &str, read: impl FnOnce(&Value) -> Option<T>) -> Result<Option<T>, ()> {
    match v.get(key) {
        None => Ok(None),
        Some(x) => read(x).map(Some).ok_or(()),
    }
}
fn one_of(x: &Value, words: &[&str]) -> Option<String> {
    x.as_str().filter(|s| words.contains(s)).map(str::to_string)
}
/// A device id for a link key, when it is one (`publicKeyFromBase64`, `deviceIdOf`).
fn id_of(public_key: &str) -> Option<String> {
    let raw = bytes::from_b64(public_key)?;
    (raw.len() == 32 && keys::is_strict_point(&raw)).then(|| keys::device_id_for(&raw))
}

fn read_record(v: &Value) -> Option<Record> {
    let (id, public_key, name, kind) = (text(v, "id", 64)?, text(v, "publicKey", 256)?, text(v, "name", 63)?, text(v, "kind", 16)?);
    let runs_core = v.get("runsCore")?.as_bool()?;
    if !is_id(&id) || !clean_name(&name) || !["desktop", "server", "cloud", "phone", "browser"].contains(&kind.as_str()) {
        return None;
    }
    // The device is its key: a record that names another id is nobody's.
    if id_of(&public_key)? != id {
        return None;
    }
    let (core, phone) = (["desktop", "server", "cloud"].contains(&kind.as_str()), kind == "phone");
    if runs_core != core {
        return None;
    }
    let os = optional(v, "os", |x| one_of(x, &["macos", "windows", "linux", "ios", "android"])).ok()?;
    let computer = optional(v, "computer", |x| x.as_str().filter(|s| core && clean_name(s)).map(str::to_string)).ok()?;
    let has_display = optional(v, "hasDisplay", Value::as_bool).ok()?;
    let app = optional(v, "app", |x| one_of(x, &["moss", "code"]).filter(|_| phone)).ok()?;
    let phone_parent = optional(v, "phoneParent", |x| x.as_str().filter(|s| phone && is_id(s) && *s != id).map(str::to_string)).ok()?;
    let answer_key = optional(v, "answerKey", |a| {
        let alg = match a.get("alg") {
            None => AnswerKeyAlg::Ed25519,
            Some(x) if x == "ed25519" => AnswerKeyAlg::Ed25519,
            Some(x) if x == "p256" => AnswerKeyAlg::P256,
            Some(_) => return None,
        };
        let (key, held) = (text(a, "publicKey", 256)?, text(a, "held", 32)?);
        (phone && keys::answer_key_bytes(alg, &key).is_some()).then_some((key, held, alg))
    })
    .ok()?;
    Some(Record { id, name, kind, runs_core, public_key, os, computer, has_display, app, phone_parent, answer_key })
}

fn record_parts(d: &Record) -> Cbor {
    let opt = |s: &Option<String>| Cbor::opt_text(s.as_deref());
    let answer = d.answer_key.as_ref().map_or(Cbor::Null, |(key, held, alg)| Cbor::Array(vec![Cbor::text(key), Cbor::text(held), Cbor::text(alg.name())]));
    Cbor::Array(vec![
        Cbor::text(&d.id), Cbor::text(&d.name), Cbor::text(&d.kind), Cbor::Bool(d.runs_core), Cbor::text(&d.public_key), opt(&d.os), opt(&d.computer),
        d.has_display.map_or(Cbor::Null, Cbor::Bool), opt(&d.app), opt(&d.phone_parent), answer,
    ])
}
/// What an in's signature covers.
pub fn in_bytes(key: &str, stay: i64, device: &Record, gen: i64, rev: i64) -> Vec<u8> {
    encode(&Cbor::Array(vec![Cbor::text("moss/group-in/1"), Cbor::text(key), Cbor::int(stay), Cbor::int(gen), Cbor::int(rev), record_parts(device)]))
}
/// What an out's signature covers.
pub fn out_bytes(key: &str, stay: i64, device: &str, gen: i64, known: &[String], heard: &[(String, i64)]) -> Vec<u8> {
    let known = Cbor::Array(known.iter().map(Cbor::text).collect());
    let heard = Cbor::Array(heard.iter().map(|(d, g)| Cbor::Array(vec![Cbor::text(d), Cbor::int(*g)])).collect());
    encode(&Cbor::Array(vec![Cbor::text("moss/group-out/1"), Cbor::text(key), Cbor::int(stay), Cbor::text(device), Cbor::int(gen), known, heard]))
}
/// What one of a phone's keys signs to say, to the environment `environment`, that the phone with the key `first` is the same one.
pub fn same_phone_bytes(environment: &str, first: &str, second: &str) -> Vec<u8> {
    encode(&Cbor::Array(vec![Cbor::text("moss/same-phone/1"), Cbor::text(environment), Cbor::text(first), Cbor::text(second)]))
}
fn signed(key: &str, data: &[u8], sig: &str) -> bool {
    matches!((bytes::from_b64(key), bytes::from_b64(sig)), (Some(k), Some(s)) if keys::verify_ed25519(&k, data, &s))
}

/// An in as it came: its shape and its signature checked, or none.
pub fn read_in(v: &Value) -> Option<In> {
    let (key, sig) = (text(v, "key", 256)?, text(v, "sig", 256)?);
    let (stay, gen, rev) = (gen(v, "stay")?, gen(v, "gen")?, gen(v, "rev")?);
    let (device, by) = (read_record(v.get("device")?)?, id_of(&key)?);
    // A device never speaks for itself.
    (by != device.id && signed(&key, &in_bytes(&key, stay, &device, gen, rev), &sig)).then_some(In { key, by, stay, device, gen, rev, sig })
}
/// An out as it came: its shape and its signature checked, or none.
pub fn read_out(v: &Value) -> Option<Out> {
    let (key, sig, device) = (text(v, "key", 256)?, text(v, "sig", 256)?, text(v, "device", 64)?);
    let (stay, number) = (gen(v, "stay")?, gen(v, "gen")?);
    let (known, heard) = (v.get("known")?.as_array()?, v.get("heard")?.as_array()?);
    if !is_id(&device) || known.len() > MAX_NAMED || heard.len() > MAX_STATEMENTS {
        return None;
    }
    let known: Vec<String> = known.iter().map(|k| k.as_str().filter(|k| is_id(k)).map(str::to_string)).collect::<Option<_>>()?;
    let heard: Vec<(String, i64)> = heard.iter().map(|h| Some((text(h, "device", 64).filter(|d| is_id(d))?, gen(h, "gen")?))).collect::<Option<_>>()?;
    let by = id_of(&key)?;
    signed(&key, &out_bytes(&key, stay, &device, number, &known, &heard), &sig).then_some(Out { key, by, stay, device, gen: number, known, heard, sig })
}

impl GroupSet {
    /// Adds what `more` (`{ins, outs}`) holds and this set doesn't, each statement checked; whether anything was new.
    pub fn merge(&mut self, more: &Value) -> bool {
        let (Some(ins), Some(outs)) = (more.get("ins").and_then(Value::as_array), more.get("outs").and_then(Value::as_array)) else { return false };
        let sig = |v: &Value| v.get("sig").and_then(Value::as_str).map(str::to_string);
        let mut changed = false;
        let mut have: HashSet<String> = self.ins.iter().map(|s| s.sig.clone()).collect();
        for v in ins.iter().take(MAX_STATEMENTS) {
            if sig(v).is_none_or(|s| have.contains(&s)) {
                continue;
            }
            if let Some(s) = read_in(v) {
                let name = s.sig.clone();
                if self.put_in(s) {
                    have.insert(name);
                    changed = true;
                }
            }
        }
        let mut have: HashSet<String> = self.outs.iter().map(|s| s.sig.clone()).collect();
        for v in outs.iter().take(MAX_STATEMENTS) {
            if self.outs.len() >= MAX_STATEMENTS || sig(v).is_none_or(|s| have.contains(&s)) {
                continue;
            }
            if let Some(s) = read_out(v) {
                have.insert(s.sig.clone());
                self.outs.push(s);
                changed = true;
            }
        }
        changed
    }

    /// Of one signer's ins about one device, in one of its stays, only the latest is kept.
    pub fn put_in(&mut self, s: In) -> bool {
        if let Some(had) = self.ins.iter_mut().find(|x| x.key == s.key && x.stay == s.stay && x.device.id == s.device.id) {
            if (had.gen, had.rev, &had.sig) >= (s.gen, s.rev, &s.sig) {
                return false;
            }
            *had = s;
            return true;
        }
        if self.ins.len() >= MAX_STATEMENTS {
            return false;
        }
        self.ins.push(s);
        true
    }

    /// The stay a device is in, and the one a new pairing opens (`stayOf`).
    pub fn stay_of(&self, device: &str) -> (i64, i64) {
        let ins = self.ins.iter().filter(|s| s.device.id == device).map(|s| s.gen).max().unwrap_or(-1);
        let outs = self.outs.iter().filter(|o| o.device == device).map(|o| o.gen).max().unwrap_or(-1);
        (ins.max(0), ins.max(outs + 1).clamp(0, MAX_GEN))
    }

    pub fn to_json(&self) -> Value {
        json!({
            "ins": self.ins.iter().map(|s| json!({ "key": s.key, "stay": s.stay, "device": record_json(&s.device), "gen": s.gen, "rev": s.rev, "sig": s.sig })).collect::<Vec<_>>(),
            "outs": self.outs.iter().map(|o| json!({
                "key": o.key, "stay": o.stay, "device": o.device, "gen": o.gen, "known": o.known,
                "heard": o.heard.iter().map(|(d, g)| json!({ "device": d, "gen": g })).collect::<Vec<_>>(), "sig": o.sig,
            })).collect::<Vec<_>>(),
        })
    }
}

fn record_json(d: &Record) -> Value {
    let mut v = json!({ "id": d.id, "name": d.name, "kind": d.kind, "runsCore": d.runs_core, "publicKey": d.public_key });
    let mut put = |k: &str, x: Option<Value>| {
        if let Some(x) = x {
            v[k] = x;
        }
    };
    put("os", d.os.as_ref().map(|x| json!(x)));
    put("computer", d.computer.as_ref().map(|x| json!(x)));
    put("hasDisplay", d.has_display.map(|x| json!(x)));
    put("app", d.app.as_ref().map(|x| json!(x)));
    put("phoneParent", d.phone_parent.as_ref().map(|x| json!(x)));
    put("answerKey", d.answer_key.as_ref().map(|(key, held, alg)| match alg {
        AnswerKeyAlg::Ed25519 => json!({ "publicKey": key, "held": held }),
        AnswerKeyAlg::P256 => json!({ "publicKey": key, "held": held, "alg": "p256" }),
    }));
    v
}

/// Who belongs, as one device sees it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Reading {
    /// Every device that belongs, this one left out, with the record the group holds of it; none for one only this phone's own pairing names.
    pub members: HashMap<String, Option<Record>>,
    /// Whether this device itself is out.
    pub self_out: bool,
    /// Devices out, with the last stay that ended.
    pub gone: HashMap<String, i64>,
}

/// One in, as the reading walks them: who signed it in which of its stays, and the device and stay it lets in.
struct Step<'a> {
    by: &'a str,
    stay: i64,
    device: &'a str,
    gen: i64,
    said: Option<&'a In>,
}
type Node<'a> = (&'a str, i64);

struct Reader<'a> {
    me: &'a str,
    steps: Vec<Step<'a>>,
    core: HashSet<&'a str>,
    everyone: HashSet<Node<'a>>,
}

impl<'a> Reader<'a> {
    fn root(&self, id: &str) -> bool {
        id == self.me
    }
    /// Only computers let a device in or take one out (and this phone, for its own pairings).
    fn core_of(&self, id: &str) -> bool {
        self.root(id) || self.core.contains(id)
    }
    /// The stays reachable from this device by ins alone, those a skipped device signed left out.
    fn reach(&self, skip: Option<&str>) -> HashSet<Node<'a>> {
        let mut seen = HashSet::new();
        loop {
            let mut grew = false;
            for s in &self.steps {
                if seen.contains(&(s.device, s.gen)) || skip == Some(s.by) || !(self.root(s.by) || seen.contains(&(s.by, s.stay)) && self.core_of(s.by)) {
                    continue;
                }
                seen.insert((s.device, s.gen));
                grew = true;
            }
            if !grew {
                return seen;
            }
        }
    }
    fn known(&self, id: &str, stay: i64, nodes: &HashSet<Node<'a>>) -> bool {
        self.root(id) || nodes.contains(&(id, stay))
    }
    /// Who speaks for what a device that is out had signed: those that removed it, or, when nobody did, the device itself as it
    /// left. True: they don't know each other, so only what all of them say counts.
    fn speak_for<'o>(&self, device: &str, stay: i64, counted: &[&'o Out]) -> (Vec<&'o Out>, bool) {
        let all: Vec<&Out> = counted.iter().copied().filter(|o| o.device == device && o.gen >= stay).collect();
        let mut outs: Vec<&Out> = all.iter().copied().filter(|o| o.by != device).collect();
        if outs.is_empty() {
            return (all, false);
        }
        // One this device knows without the removed one's word goes before one that only the removed device brought in.
        let without = self.reach(Some(device));
        let own: Vec<&Out> = outs.iter().copied().filter(|o| self.known(&o.by, o.stay, &without)).collect();
        if !own.is_empty() {
            outs = own;
        }
        // A remover the others didn't know, though it names them, was brought in behind their backs: it says nothing.
        let kept: Vec<&Out> = outs.iter().copied().filter(|r| !outs.iter().any(|q| q.by != r.by && !q.known.contains(&r.by) && r.known.contains(&q.by))).collect();
        let every = kept.iter().any(|r| kept.iter().any(|q| q.by != r.by && !q.known.contains(&r.by)));
        (kept, every)
    }
    fn living(&self, counted: &[&Out]) -> HashSet<Node<'a>> {
        let mut live = HashSet::new();
        loop {
            let mut grew = false;
            for s in &self.steps {
                if live.contains(&(s.device, s.gen)) || ended(s.device, s.gen, counted) || !self.core_of(s.by) {
                    continue;
                }
                let mut good = self.root(s.by) || live.contains(&(s.by, s.stay));
                if !good && self.everyone.contains(&(s.by, s.stay)) {
                    // Its signer is out: this in counts only for a device that whoever removed the signer knew to belong (one
                    // that left by itself said so itself).
                    let (outs, every) = self.speak_for(s.by, s.stay, counted);
                    let names = |o: &&Out| o.known.iter().any(|k| k == s.device);
                    good = if every { !outs.is_empty() && outs.iter().all(names) } else { outs.iter().any(names) };
                }
                if good {
                    live.insert((s.device, s.gen));
                    grew = true;
                }
            }
            if !grew {
                return live;
            }
        }
    }
    /// Which outs count, taking `counted` as the ones that do.
    fn next<'o>(&self, candidates: &[&'o Out], counted: &[&'o Out]) -> Vec<&'o Out> {
        let live = self.living(counted);
        let lists = |o: &Out, x: &Out| o.heard.iter().any(|(d, g)| *d == x.device && *g >= x.gen);
        candidates
            .iter()
            .copied()
            .filter(|o| {
                // It leaves by itself: its own word is enough while nobody removed it.
                if o.by == o.device {
                    return !counted.iter().any(|r| r.device == o.by && r.gen >= o.stay && r.by != o.by);
                }
                if !ended(&o.by, o.stay, counted) {
                    return self.known(&o.by, o.stay, &live);
                }
                // Its signer is out itself: only what the one that removed it (or it, as it left) had heard still counts.
                self.speak_for(&o.by, o.stay, counted).0.iter().any(|r| lists(r, o))
            })
            .collect()
    }
}

fn ended(device: &str, stay: i64, counted: &[&Out]) -> bool {
    counted.iter().any(|o| o.device == device && o.gen >= stay)
}
fn same(a: &[&Out], b: &[&Out]) -> bool {
    let sigs = |l: &[&Out]| {
        let mut v: Vec<String> = l.iter().map(|o| o.sig.clone()).collect();
        v.sort();
        v
    };
    a.len() == b.len() && sigs(a) == sigs(b)
}

/// Reads the set as the computer `me` sees it (`readGroup`).
pub fn read_group(set: &GroupSet, me: &str) -> Reading {
    read(set, me, &[])
}

/// Reads the set on the phone `me`: from the environments the person paired it with, and from nothing else. A phone signs no statement, so one with
/// its name on it counts for nothing.
///
/// Not read as each environment it holds: one that was let in by a removed environment, before the phone heard of the removal, would then speak for
/// itself from there on. Read from the phone's own pairings it is out as soon as the removal is heard.
pub fn read_on_phone(set: &GroupSet, me: &str, own: &[Own]) -> Reading {
    let said = GroupSet { ins: set.ins.iter().filter(|s| s.by != me).cloned().collect(), outs: set.outs.iter().filter(|o| o.by != me).cloned().collect() };
    read(&said, me, own)
}

fn read(set: &GroupSet, me: &str, own: &[Own]) -> Reading {
    let mut steps: Vec<Step> = own.iter().map(|o| Step { by: me, stay: 0, device: &o.id, gen: o.stay, said: None }).collect();
    steps.extend(set.ins.iter().map(|s| Step { by: &s.by, stay: s.stay, device: &s.device.id, gen: s.gen, said: Some(s) }));
    let core = set.ins.iter().filter(|s| s.device.runs_core).map(|s| s.device.id.as_str()).chain(own.iter().map(|o| o.id.as_str())).collect();
    let mut reader = Reader { me, steps, core, everyone: HashSet::new() };
    reader.everyone = reader.reach(None);
    let reader = reader;
    let candidates: Vec<&Out> = set.outs.iter().filter(|o| reader.core_of(&o.by) && reader.known(&o.by, o.stay, &reader.everyone)).collect();

    let mut counted: Vec<&Out> = vec![];
    let mut seen: Vec<Vec<&Out>> = vec![];
    loop {
        let n = reader.next(&candidates, &counted);
        if same(&n, &counted) {
            break;
        }
        if let Some(again) = seen.iter().position(|x| same(x, &n)) {
            // Outs that undo each other. What holds in every turn counts; of the rest, those of two devices that removed each other.
            let turns = &seen[again..];
            let within = |t: &[&Out], o: &Out| t.iter().any(|x| x.sig == o.sig);
            let mut all: Vec<&Out> = vec![];
            for o in turns.iter().flatten() {
                if !within(&all, o) {
                    all.push(o);
                }
            }
            let (settled, open): (Vec<&Out>, Vec<&Out>) = all.into_iter().partition(|o| turns.iter().all(|t| within(t, o)));
            let mutual: Vec<&Out> = open.iter().copied().filter(|o| open.iter().any(|p| p.device == o.by && p.by == o.device)).collect();
            counted = settled;
            counted.extend(if mutual.is_empty() { open } else { mutual });
            break;
        }
        seen.push(n.clone());
        counted = n;
    }

    let live = reader.living(&counted);
    let mut best: HashMap<&str, Option<&In>> = HashMap::new();
    // Only ins that count themselves name the device: its signer is a member, or it is one a removed signer rightly brought in.
    let own_word = |s: &In| reader.root(&s.by) || live.contains(&(s.by.as_str(), s.stay));
    for step in reader.steps.iter().filter(|s| s.device != me && live.contains(&(s.device, s.gen))) {
        let had = best.entry(step.device).or_insert(None);
        let Some(s) = step.said else { continue };
        let better = had.is_none_or(|h| match (own_word(s), own_word(h)) {
            (true, false) => true,
            (false, true) => false,
            _ => (s.gen, s.rev) > (h.gen, h.rev) || (s.gen, s.rev) == (h.gen, h.rev) && s.sig < h.sig,
        });
        if better {
            *had = Some(s);
        }
    }
    let mut members: HashMap<String, Option<Record>> = best.into_iter().map(|(id, s)| (id.to_string(), s.map(|s| s.device.clone()))).collect();
    // A phone's second app goes with its first.
    let orphans: Vec<String> = members
        .iter()
        .filter(|(_, d)| d.as_ref().and_then(|d| d.phone_parent.as_ref()).is_some_and(|p| counted.iter().any(|o| o.device == *p) && !members.contains_key(p)))
        .map(|(id, _)| id.clone())
        .collect();
    for id in orphans {
        members.remove(&id);
    }
    let mut gone: HashMap<String, i64> = HashMap::new();
    for o in &counted {
        let g = gone.entry(o.device.clone()).or_insert(o.gen);
        *g = (*g).max(o.gen);
    }
    let mine = set.ins.iter().filter(|s| s.device.id == me && reader.everyone.contains(&(me, s.gen))).map(|s| s.gen).max().unwrap_or(-1);
    let self_out = gone.get(me).is_some_and(|g| *g >= mine.max(0));
    Reading { members, self_out, gone }
}
