//! Who belongs to the person's devices, read on the phone as every computer of theirs reads it (`packages/core/src/devices/belong.ts`;
//! spec §8.1): from what the devices signed, never from the bare word of the one that hands it over.
//!
//! * **In** ("this device belongs"): signed by a computer about the device it was paired with, the person having confirmed it. It names the outs about
//!   that device the pairing came after (`after`).
//! * **Out** ("this device is out"): signed by the computer where the person removed it, or by the device that leaves. It names the members its signer
//!   knew (`known`), and which statements of the one it removes go on counting (`keeps`).
//! * **Same** ("these keys are one phone"): lets nobody in and takes nobody out; one of them out, all of them out.
//!
//! How they are read: a device belongs when ins lead to it, signature by signature, and what is signed by one they don't lead to is as if it weren't
//! there. No clock and no number decides anything: an in stands only against the outs it names. What a removed device signed counts only where the one
//! that removed it keeps that very statement.
//!
//! A phone signs none of them. What it has of its own is the pairings the person confirmed on it, so it reads each as an in of its own (`Own`): the
//! environments it paired with are where the reading starts, held to the same rules as any other in.
//!
//! `read_group` is `readGroup`, rule by rule, and `read_on_phone` the same from a phone; `tests/belong.rs` holds both to `belong-vectors.json` and to
//! the engine's own reading of many groups.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use crate::{
    bytes,
    cbor::{encode, Cbor},
    keys::{self, AnswerKeyAlg},
    names::clean_name,
};

/// A stay's name and a name's revision are numbers up to this. Nothing compares two stays by size.
pub const MAX_GEN: i64 = i32::MAX as i64;
/// The most statements of a kind one set holds, and the most a statement names.
pub const MAX_STATEMENTS: usize = 1024;
pub const MAX_NAMED: usize = 1024;
/// The most keys one phone may say are its own.
pub const MAX_SAME: usize = 16;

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

/// Who signed a statement: its link key as sent, the id that key makes, which of its own stays it signed in, and the statement's own name (the hash of
/// its signature).
#[derive(Clone, Debug, PartialEq)]
pub struct Signed {
    pub key: String,
    pub by: String,
    pub stay: i64,
    pub sig: String,
    pub id: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct In {
    pub signed: Signed,
    pub device: Record,
    pub gen: i64,
    /// The highest one names the device.
    pub rev: i64,
    /// The outs about the device the pairing came after, by id.
    pub after: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Out {
    pub signed: Signed,
    pub device: String,
    pub gen: i64,
    /// The devices the signer knew to belong, itself among them.
    pub known: Vec<String>,
    /// What the device had signed that goes on counting, by id.
    pub keeps: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Same {
    pub signed: Signed,
    /// The phone's keys, each in the stay it was in.
    pub phones: Vec<(String, i64)>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct GroupSet {
    pub ins: Vec<In>,
    pub outs: Vec<Out>,
    pub same: Vec<Same>,
}

/// An environment the person paired this phone with, on this phone: the stay it named, and the outs about it the pairing came after.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Own {
    pub id: String,
    pub stay: i64,
    pub after: Vec<String>,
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
fn ids(v: &Value, key: &str) -> Option<Vec<String>> {
    let l = v.get(key)?.as_array().filter(|l| l.len() <= MAX_NAMED)?;
    l.iter().map(|x| x.as_str().filter(|x| is_id(x)).map(str::to_string)).collect()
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
fn names(l: &[String]) -> Cbor {
    Cbor::Array(l.iter().map(Cbor::text).collect())
}
/// What an in's signature covers.
pub fn in_bytes(key: &str, stay: i64, device: &Record, gen: i64, rev: i64, after: &[String]) -> Vec<u8> {
    encode(&Cbor::Array(vec![Cbor::text("moss/group-in/2"), Cbor::text(key), Cbor::int(stay), Cbor::int(gen), Cbor::int(rev), record_parts(device), names(after)]))
}
/// What an out's signature covers.
pub fn out_bytes(key: &str, stay: i64, device: &str, gen: i64, known: &[String], keeps: &[String]) -> Vec<u8> {
    encode(&Cbor::Array(vec![Cbor::text("moss/group-out/2"), Cbor::text(key), Cbor::int(stay), Cbor::text(device), Cbor::int(gen), names(known), names(keeps)]))
}
/// What a same's signature covers.
pub fn same_bytes(key: &str, stay: i64, phones: &[(String, i64)]) -> Vec<u8> {
    let phones = Cbor::Array(phones.iter().map(|(d, g)| Cbor::Array(vec![Cbor::text(d), Cbor::int(*g)])).collect());
    encode(&Cbor::Array(vec![Cbor::text("moss/group-same/2"), Cbor::text(key), Cbor::int(stay), phones]))
}
/// What one of a phone's keys signs to say, to the environment `environment`, that the phone with the key `first` is the same one.
pub fn same_phone_bytes(environment: &str, first: &str, second: &str) -> Vec<u8> {
    encode(&Cbor::Array(vec![Cbor::text("moss/same-phone/1"), Cbor::text(environment), Cbor::text(first), Cbor::text(second)]))
}
/// Who signed `v`, when its signature covers what `covers` makes of the key and the stay.
fn signed(v: &Value, covers: impl FnOnce(&str, i64) -> Vec<u8>) -> Option<Signed> {
    let (key, sig, stay) = (text(v, "key", 256)?, text(v, "sig", 256)?, gen(v, "stay")?);
    let (by, raw) = (id_of(&key)?, bytes::from_b64(&sig)?);
    keys::verify_ed25519(&bytes::from_b64(&key)?, &covers(&key, stay), &raw).then(|| Signed { by, stay, id: keys::device_id_for(&raw), key, sig })
}

/// An in as it came: its shape and its signature checked, or none.
pub fn read_in(v: &Value) -> Option<In> {
    let (gen, rev, after, device) = (gen(v, "gen")?, gen(v, "rev")?, ids(v, "after")?, read_record(v.get("device")?)?);
    let signed = signed(v, |key, stay| in_bytes(key, stay, &device, gen, rev, &after))?;
    // A device never speaks for itself.
    (signed.by != device.id).then_some(In { signed, device, gen, rev, after })
}
/// An out as it came: its shape and its signature checked, or none.
pub fn read_out(v: &Value) -> Option<Out> {
    let (device, gen, known, keeps) = (text(v, "device", 64).filter(|d| is_id(d))?, gen(v, "gen")?, ids(v, "known")?, ids(v, "keeps")?);
    let signed = signed(v, |key, stay| out_bytes(key, stay, &device, gen, &known, &keeps))?;
    Some(Out { signed, device, gen, known, keeps })
}
/// A same as it came: its shape and its signature checked, or none.
pub fn read_same(v: &Value) -> Option<Same> {
    let l = v.get("phones")?.as_array().filter(|l| (2..=MAX_SAME).contains(&l.len()))?;
    let phones: Vec<(String, i64)> = l.iter().map(|p| Some((text(p, "device", 64).filter(|d| is_id(d))?, gen(p, "gen")?))).collect::<Option<_>>()?;
    let signed = signed(v, |key, stay| same_bytes(key, stay, &phones))?;
    Some(Same { signed, phones })
}

trait Statement {
    fn signed(&self) -> &Signed;
}
impl Statement for In {
    fn signed(&self) -> &Signed {
        &self.signed
    }
}
impl Statement for Out {
    fn signed(&self) -> &Signed {
        &self.signed
    }
}
impl Statement for Same {
    fn signed(&self) -> &Signed {
        &self.signed
    }
}

fn add<T: Statement>(into: &mut Vec<T>, more: Option<&Value>, read: impl Fn(&Value) -> Option<T>) -> bool {
    let mut have: HashSet<String> = into.iter().map(|s| s.signed().sig.clone()).collect();
    let before = into.len();
    for v in more.and_then(Value::as_array).into_iter().flatten().take(MAX_STATEMENTS) {
        if v.get("sig").and_then(Value::as_str).is_none_or(|s| have.contains(s)) {
            continue;
        }
        if let Some(s) = read(v) {
            have.insert(s.signed().sig.clone());
            into.push(s);
        }
    }
    into.len() > before
}
/// The statements that count first, each by its id, to the room there is; `old`: they count, but a newer one of the same signer says it all.
fn fit<T: Statement>(l: &mut Vec<T>, counts: &HashSet<String>, old: &HashSet<String>) {
    if l.len() > MAX_STATEMENTS {
        l.sort_by_cached_key(|s| {
            let id = &s.signed().id;
            (if !counts.contains(id) { 2 } else { u8::from(old.contains(id)) }, id.clone())
        });
        l.truncate(MAX_STATEMENTS);
    }
}

impl GroupSet {
    /// Adds what `more` (`{ins, outs, same}`) holds and this set doesn't, each statement checked; whether anything was new. Who signed it isn't looked
    /// at here: `tidy` does that, for the set as a whole.
    pub fn merge(&mut self, more: &Value) -> bool {
        let ins = add(&mut self.ins, more.get("ins"), read_in);
        let outs = add(&mut self.outs, more.get("outs"), read_out);
        let same = add(&mut self.same, more.get("same"), read_same);
        ins || outs || same
    }

    /// Drops what is signed by one no in leads to from this device, and, where a list is over its room, what doesn't count before what does; so a
    /// member's word always finds its place.
    pub fn tidy(&mut self, me: &str, own: &[Own]) {
        let cores: HashSet<(String, i64)> = reach_of(&steps_of(self, me, own), me, None).cores.iter().map(|(d, g)| (d.to_string(), *g)).collect();
        let speaks = |s: &Signed| s.by == me || cores.contains(&(s.by.clone(), s.stay));
        self.ins.retain(|s| speaks(&s.signed));
        self.outs.retain(|s| speaks(&s.signed));
        self.same.retain(|s| speaks(&s.signed));
        if self.ins.len().max(self.outs.len()).max(self.same.len()) > MAX_STATEMENTS {
            let Reading { mut counts, outs, .. } = read(self, me, own);
            let leads = self.leads(me, own, &counts, &outs);
            // A device renamed many times leaves room for what else counts: its signer's last word names it.
            type Of<'a> = (&'a str, i64, &'a str, i64, &'a [String]);
            fn of(s: &In) -> Of<'_> {
                (&s.signed.by, s.signed.stay, &s.device.id, s.gen, &s.after)
            }
            let counting = || self.ins.iter().filter(|s| counts.contains(&s.signed.id));
            let mut last: HashMap<Of, i64> = HashMap::new();
            for s in counting() {
                last.entry(of(s)).and_modify(|r| *r = s.rev.max(*r)).or_insert(s.rev);
            }
            let old: HashSet<String> = counting().filter(|s| s.rev < last[&of(s)] && !leads.contains(&s.signed.id)).map(|s| s.signed.id.clone()).collect();
            counts.extend(leads);
            fit(&mut self.ins, &counts, &old);
            fit(&mut self.outs, &counts, &old);
            fit(&mut self.same, &counts, &old);
        }
    }

    /// What leads to the signer of a statement that counts, by id: it stays with it, so a removal goes on counting when the one that signed it is out
    /// itself. Only those: what leads to anybody else is worth no more than its own signer's word.
    fn leads(&self, me: &str, own: &[Own], counts: &HashSet<String>, outs: &HashSet<String>) -> HashSet<String> {
        let steps = steps_of(self, me, own);
        let mut leads = HashSet::new();
        let mut to = |statements: &mut dyn Iterator<Item = &Signed>, ways: &HashMap<Node, (Option<&str>, Option<Node>)>| {
            for s in statements {
                let mut node = Some((s.by.as_str(), s.stay));
                let mut been = HashSet::new();
                while let Some(way) = node.filter(|n| been.insert(*n)).and_then(|n| ways.get(&n)) {
                    leads.extend(way.0.map(str::to_string));
                    node = way.1;
                }
            }
        };
        let all = self.ins.iter().map(|s| &s.signed).chain(self.outs.iter().map(|s| &s.signed)).chain(self.same.iter().map(|s| &s.signed));
        to(&mut all.filter(|s| counts.contains(&s.id)), &ways_of(&steps, me, None));
        // And to a remover without the one it removed, where there is such a way: it is asked first for it (`speak_for`).
        let counted = || self.outs.iter().filter(|o| outs.contains(&o.signed.id));
        for device in counted().map(|o| o.device.as_str()).collect::<HashSet<_>>() {
            to(&mut counted().filter(|o| o.device == device).map(|o| &o.signed), &ways_of(&steps, me, Some(device)));
        }
        leads
    }

    /// The outs about a device, by id: what a pairing with it comes after.
    pub fn outs_of(&self, device: &str) -> Vec<String> {
        self.outs.iter().filter(|o| o.device == device).map(|o| o.signed.id.clone()).collect()
    }

    pub fn to_json(&self) -> Value {
        let with = |s: &Signed, mut v: Value| {
            v["key"] = json!(s.key);
            v["stay"] = json!(s.stay);
            v["sig"] = json!(s.sig);
            v
        };
        json!({
            "ins": self.ins.iter().map(|s| with(&s.signed, json!({ "device": record_json(&s.device), "gen": s.gen, "rev": s.rev, "after": s.after }))).collect::<Vec<_>>(),
            "outs": self.outs.iter().map(|o| with(&o.signed, json!({ "device": o.device, "gen": o.gen, "known": o.known, "keeps": o.keeps }))).collect::<Vec<_>>(),
            "same": self.same.iter().map(|s| with(&s.signed, json!({ "phones": s.phones.iter().map(|(d, g)| json!({ "device": d, "gen": g })).collect::<Vec<_>>() }))).collect::<Vec<_>>(),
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
    /// The devices that are out, by an out or with another key of the same phone.
    pub gone: HashSet<String>,
    /// The statements that count, by id, and the outs among them.
    pub counts: HashSet<String>,
    pub outs: HashSet<String>,
}

type Node<'a> = (&'a str, i64);

/// One in as the reading walks it: a statement, or a pairing of this phone's own (`said` is none, and this phone speaks).
struct Step<'a> {
    signed: Option<&'a Signed>,
    device: &'a str,
    gen: i64,
    core: bool,
    after: &'a [String],
    said: Option<&'a In>,
}

/// The stays some ins lead to, and which of them are a computer's: only a computer lets a device in or takes one out.
#[derive(Default)]
struct Stays<'a> {
    nodes: HashSet<Node<'a>>,
    cores: HashSet<Node<'a>>,
}
impl Stays<'_> {
    fn speaks(&self, me: &str, s: &Signed) -> bool {
        s.by == me || self.cores.contains(&(s.by.as_str(), s.stay))
    }
}

fn steps_of<'a>(set: &'a GroupSet, me: &str, own: &'a [Own]) -> Vec<Step<'a>> {
    let mine = own.iter().filter(|o| o.id != me).map(|o| Step { signed: None, device: &o.id, gen: o.stay, core: true, after: &o.after, said: None });
    mine.chain(set.ins.iter().map(|s| Step { signed: Some(&s.signed), device: &s.device.id, gen: s.gen, core: s.device.runs_core, after: &s.after, said: Some(s) })).collect()
}

/// What the ins lead to from this device, outs left out of it; without what `skip` signed.
fn reach_of<'a>(steps: &[Step<'a>], me: &str, skip: Option<&str>) -> Stays<'a> {
    let mut r = Stays::default();
    loop {
        let mut grew = false;
        for s in steps {
            let node = (s.device, s.gen);
            if r.nodes.contains(&node) && (r.cores.contains(&node) || !s.core) || s.signed.is_some_and(|by| Some(by.by.as_str()) == skip || !r.speaks(me, by)) {
                continue;
            }
            r.nodes.insert(node);
            if s.core {
                r.cores.insert(node);
            }
            grew = true;
        }
        if !grew {
            return r;
        }
    }
}

/// For each stay of a computer the ins lead to from this device (without what `skip` signed), the in that leads there and the stay its signer signed
/// in: the nearest to this device, and of those as near the first by its id. A pairing of this phone's own is no in to keep.
fn ways_of<'a>(steps: &[Step<'a>], me: &str, skip: Option<&str>) -> HashMap<Node<'a>, (Option<&'a str>, Option<Node<'a>>)> {
    let mut ways: HashMap<Node, (Option<&str>, Option<Node>)> = HashMap::new();
    loop {
        let mut near: HashMap<Node, (Option<&str>, Option<Node>)> = HashMap::new();
        for s in steps {
            let node = (s.device, s.gen);
            let up = s.signed.filter(|by| by.by != me).map(|by| (by.by.as_str(), by.stay));
            if !s.core || s.signed.is_some_and(|by| Some(by.by.as_str()) == skip) || ways.contains_key(&node) || up.is_some_and(|up| !ways.contains_key(&up)) {
                continue;
            }
            let way = (s.signed.map(|by| by.id.as_str()), up);
            near.entry(node).and_modify(|had| if way.0 < had.0 { *had = way }).or_insert(way);
        }
        if near.is_empty() {
            return ways;
        }
        ways.extend(near);
    }
}

struct Reader<'a> {
    me: &'a str,
    /// The ins signed by somebody the ins lead to.
    steps: Vec<Step<'a>>,
    all: Vec<Step<'a>>,
}

/// The ins that live, with some outs counted, and the stays they hold.
struct Living<'a> {
    stays: Stays<'a>,
    /// By their place among `Reader::steps`.
    ins: Vec<usize>,
}

impl<'a> Reader<'a> {
    /// Who speaks for what a device that is out had signed in that stay: those that removed it, or, when nobody did, the device itself as it left.
    /// True: they don't know each other, so only what all of them keep counts.
    fn speak_for<'o>(&self, device: &str, stay: i64, counted: &[&'o Out]) -> (Vec<&'o Out>, bool) {
        let all: Vec<&Out> = counted.iter().copied().filter(|o| o.device == device && o.gen == stay).collect();
        let mut outs: Vec<&Out> = all.iter().copied().filter(|o| o.signed.by != device).collect();
        if outs.is_empty() {
            return (all, false);
        }
        // One this device knows without the removed one's word goes before one that only the removed device brought in.
        let without = reach_of(&self.all, self.me, Some(device));
        let own: Vec<&Out> = outs.iter().copied().filter(|o| without.speaks(self.me, &o.signed)).collect();
        if !own.is_empty() {
            outs = own;
        }
        // A remover the others didn't know, though it names them, was brought in behind their backs: it says nothing.
        let (by, knows) = (|o: &Out| o.signed.by.clone(), |o: &Out, who: &Out| o.known.contains(&who.signed.by));
        let kept: Vec<&Out> = outs.iter().copied().filter(|r| !outs.iter().any(|q| by(q) != by(r) && !knows(q, r) && knows(r, q))).collect();
        let every = kept.iter().any(|r| kept.iter().any(|q| by(q) != by(r) && !knows(q, r)));
        (kept, every)
    }
    /// Whether a statement of one that is out still counts: who speaks for it keeps this very one.
    fn kept(&self, s: &Signed, counted: &[&Out]) -> bool {
        let (outs, every) = self.speak_for(&s.by, s.stay, counted);
        let keeps = |o: &&Out| o.keeps.contains(&s.id);
        if every { !outs.is_empty() && outs.iter().all(keeps) } else { outs.iter().any(keeps) }
    }
    fn living(&self, counted: &[&Out]) -> Living<'a> {
        let mut live = Living { stays: Stays::default(), ins: vec![] };
        let standing: Vec<usize> = (0..self.steps.len()).filter(|i| counted.iter().all(|o| o.device != self.steps[*i].device || self.steps[*i].after.contains(&o.signed.id))).collect();
        let kept: HashSet<usize> = standing.iter().copied().filter(|i| self.steps[*i].signed.is_some_and(|s| self.kept(s, counted))).collect();
        loop {
            let mut grew = false;
            for i in &standing {
                let s = &self.steps[*i];
                if live.ins.contains(i) || !(kept.contains(i) || s.signed.is_none_or(|by| live.stays.speaks(self.me, by))) {
                    continue;
                }
                live.ins.push(*i);
                live.stays.nodes.insert((s.device, s.gen));
                if s.core {
                    live.stays.cores.insert((s.device, s.gen));
                }
                grew = true;
            }
            if !grew {
                return live;
            }
        }
    }
    /// Which outs count, taking `counted` as the ones that do.
    fn next<'o>(&self, candidates: &[&'o Out], counted: &[&'o Out]) -> Vec<&'o Out> {
        let live = self.living(counted);
        let counts = |o: &&Out| {
            let who = &o.signed;
            // It leaves by itself: its own word is enough while nobody removed it.
            if who.by == o.device {
                return !counted.iter().any(|r| r.device == who.by && r.gen == who.stay && r.signed.by != who.by);
            }
            live.stays.speaks(self.me, who) || self.kept(who, counted)
        };
        candidates.iter().copied().filter(counts).collect()
    }
}

fn same_outs(a: &[&Out], b: &[&Out]) -> bool {
    let sigs = |l: &[&Out]| l.iter().map(|o| o.signed.sig.clone()).collect::<HashSet<_>>();
    a.len() == b.len() && sigs(a) == sigs(b)
}

/// Reads the set as the computer `me` sees it (`readGroup`).
pub fn read_group(set: &GroupSet, me: &str) -> Reading {
    read(set, me, &[])
}

/// What of a set a phone reads: it signs no statement, so one with its name on it counts for nothing.
pub fn without_own(set: &mut GroupSet, me: &str) {
    set.ins.retain(|s| s.signed.by != me);
    set.outs.retain(|s| s.signed.by != me);
    set.same.retain(|s| s.signed.by != me);
}

/// Reads the set on the phone `me`: from the environments the person paired it with, and from nothing else.
///
/// Not read as each environment it holds: one that was let in by a removed environment, before the phone heard of the removal, would then speak for
/// itself from there on. Read from the phone's own pairings it is out as soon as the removal is heard.
pub fn read_on_phone(set: &GroupSet, me: &str, own: &[Own]) -> Reading {
    let mut said = set.clone();
    without_own(&mut said, me);
    read(&said, me, own)
}

fn read(set: &GroupSet, me: &str, own: &[Own]) -> Reading {
    let everyone = reach_of(&steps_of(set, me, own), me, None);
    let mut steps = steps_of(set, me, own);
    steps.retain(|s| s.signed.is_none_or(|by| everyone.speaks(me, by)));
    let reader = Reader { me, steps, all: steps_of(set, me, own) };
    let candidates: Vec<&Out> = set.outs.iter().filter(|o| everyone.speaks(me, &o.signed)).collect();

    let mut counted: Vec<&Out> = vec![];
    let mut seen: Vec<Vec<&Out>> = vec![];
    loop {
        let n = reader.next(&candidates, &counted);
        if same_outs(&n, &counted) {
            break;
        }
        if let Some(again) = seen.iter().position(|x| same_outs(x, &n)) {
            // Outs that undo each other. What holds in every turn counts; of the rest, those of two devices that removed each other.
            let turns = &seen[again..];
            let within = |t: &[&Out], o: &Out| t.iter().any(|x| x.signed.sig == o.signed.sig);
            let mut all: Vec<&Out> = vec![];
            for o in turns.iter().flatten() {
                if !within(&all, o) {
                    all.push(o);
                }
            }
            let (settled, open): (Vec<&Out>, Vec<&Out>) = all.into_iter().partition(|o| turns.iter().all(|t| within(t, o)));
            let mutual: Vec<&Out> = open.iter().copied().filter(|o| open.iter().any(|p| p.device == o.signed.by && p.signed.by == o.device)).collect();
            counted = settled;
            counted.extend(if mutual.is_empty() { open } else { mutual });
            break;
        }
        seen.push(n.clone());
        counted = n;
    }

    let live = reader.living(&counted);
    let lives = || live.ins.iter().map(|i| &reader.steps[*i]);
    let same: Vec<&Same> = set.same.iter().filter(|s| everyone.speaks(me, &s.signed) && (live.stays.speaks(me, &s.signed) || reader.kept(&s.signed, &counted))).collect();
    // One of a phone's keys out, all of them out, in the stays they were said to be one in; and its second app goes with its first.
    let mut out: HashSet<&str> = counted.iter().map(|o| o.device.as_str()).collect();
    let mut ended: HashSet<Node> = HashSet::new();
    loop {
        let mut ends: Vec<Node> = vec![];
        for s in &same {
            let phones = || s.phones.iter().map(|(d, g)| (d.as_str(), *g));
            if phones().any(|p| out.contains(p.0) && (ended.contains(&p) || !live.stays.nodes.contains(&p))) {
                ends.extend(phones());
            }
        }
        for s in lives() {
            let first = s.said.and_then(|i| i.device.phone_parent.as_deref());
            if first.is_some_and(|p| out.contains(p) && !lives().any(|x| x.device == p && !ended.contains(&(x.device, x.gen)))) {
                ends.push((s.device, s.gen));
            }
        }
        ends.retain(|n| live.stays.nodes.contains(n) && !ended.contains(n));
        if ends.is_empty() {
            break;
        }
        out.extend(ends.iter().map(|n| n.0));
        ended.extend(ends);
    }

    let mut from: HashMap<&str, Option<&In>> = HashMap::new();
    for step in lives().filter(|s| s.device != me && !ended.contains(&(s.device, s.gen))) {
        let had = from.entry(step.device).or_insert(None);
        let Some(s) = step.said else { continue };
        // Its signer is a member, or it is one a removed signer rightly brought in: the member's word names the device.
        let own = |x: &In| live.stays.speaks(me, &x.signed);
        let better = had.is_none_or(|h| if own(s) != own(h) { own(s) } else if s.rev != h.rev { s.rev > h.rev } else { s.signed.sig < h.signed.sig });
        if better {
            *had = Some(s);
        }
    }
    let gone = out.iter().filter(|d| !from.contains_key(*d)).map(|d| d.to_string()).collect();
    let self_out = counted.iter().any(|o| o.device == me) && !lives().any(|s| s.device == me);
    let counts = lives().filter_map(|s| s.signed).chain(counted.iter().map(|o| &o.signed)).chain(same.iter().map(|s| &s.signed)).map(|s| s.id.clone()).collect();
    Reading { members: from.into_iter().map(|(id, s)| (id.to_string(), s.map(|s| s.device.clone()))).collect(), self_out, gone, counts, outs: counted.iter().map(|o| o.signed.id.clone()).collect() }
}
