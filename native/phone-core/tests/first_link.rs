//! How long the phone's first connection takes, and whether it comes at all: the core as the phone runs it, against a
//! computer in this test that speaks the link honestly. The computer is at an address, on a relay, or both, and moves
//! as a real one does when it restarts or changes network. Each row prints its time (`FIRST-LINK`).
//!
//! These run only on GitHub's runners (`GITHUB_ACTIONS=true`), as `hostile.rs` does. The rows over a relay use n0's
//! public relays, as the link's own relayed measurement does (`packages/core/src/links/tests/link-speed.test.ts`): when
//! the runner can't have a relay the row says NOT MEASURED and passes.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use iroh::endpoint::{Connection, RecvStream, SendStream};
use moss_phone_core::{
    bytes,
    cbor::{decode_with, encode, Cbor, Limits},
    computers,
    keys::{device_id_for, Ed25519Key},
    net::{read_frame, write_frame},
    environment_of_code, AnswerKeyHolder, ConnEvent, ConnectOptions, CoreConfig, PairedComputer, PhoneApp, PhoneCore, PhoneOs, Reach, RelayChoice, SecretStorage, StorageError,
};
use serde_json::{json, Value};

fn on_github() -> bool {
    std::env::var("GITHUB_ACTIONS").as_deref() == Ok("true")
}

#[derive(Default)]
struct MemStorage(Mutex<HashMap<String, Vec<u8>>>);

impl SecretStorage for MemStorage {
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

const LOOSE: Limits = Limits { max_items: 1 << 20, max_depth: 64 };

/// Where the test's computer can be reached.
#[derive(Clone, Copy, PartialEq)]
enum At {
    /// On loopback, with no relay.
    Loopback,
    /// On a relay only: no address of its own at all.
    Relay,
    /// Both.
    Both,
}

struct Computer {
    ep: iroh::Endpoint,
    key: Ed25519Key,
    /// Answers every phone "not paired", as a computer whose list doesn't have it.
    strangers: Arc<AtomicBool>,
}

impl Computer {
    async fn start(key: Ed25519Key, at: At) -> Computer {
        Computer::start_on(key, at, "127.0.0.1:0").await
    }

    async fn start_on(key: Ed25519Key, at: At, bind: &str) -> Computer {
        let end = Instant::now() + Duration::from_secs(10);
        let ep = loop {
            let mut b = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
                .secret_key(iroh::SecretKey::from_bytes(&key.seed().as_slice().try_into().unwrap()))
                .alpns(vec![b"clover/link/1".to_vec()])
                .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled)
                .relay_mode(if at == At::Loopback { iroh::RelayMode::Disabled } else { iroh::RelayMode::Default })
                .clear_ip_transports();
            if at != At::Relay {
                b = b.bind_addr(bind.parse::<std::net::SocketAddr>().unwrap()).unwrap();
            }
            match b.bind().await {
                Ok(ep) => break ep,
                // The port of a computer just stopped is let go a moment after its endpoint closed.
                Err(e) if Instant::now() > end => panic!("bind: {e}"),
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        };
        let id = device_id_for(&key.public());
        let door = ep.clone();
        let strangers = Arc::new(AtomicBool::new(false));
        let no = strangers.clone();
        tokio::spawn(async move {
            while let Some(inc) = door.accept().await {
                let Ok(accepting) = inc.accept() else { continue };
                let (id, no) = (id.clone(), no.clone());
                tokio::spawn(async move {
                    let Ok(conn) = accepting.await else { return };
                    if no.load(Ordering::SeqCst) {
                        return conn.close(2u32.into(), b"not a paired device");
                    }
                    let lanes: Arc<tokio::sync::Mutex<Vec<SendStream>>> = Arc::default();
                    while let Ok((send, recv)) = conn.accept_bi().await {
                        tokio::spawn(stream(conn.clone(), send, recv, id.clone(), lanes.clone()));
                    }
                });
            }
        });
        Computer { ep, key, strangers }
    }

    /// The relay it is on, once it is connected to one; None when the runner can't have one.
    async fn relay(&self) -> Option<String> {
        tokio::time::timeout(Duration::from_secs(20), self.ep.online()).await.ok()?;
        let relay = self.ep.addr().relay_urls().next().map(|u| u.to_string());
        relay
    }

    fn addrs(&self) -> Vec<String> {
        self.ep.bound_sockets().iter().map(|a| a.to_string()).collect()
    }

    fn record(&self, relay: Option<String>, addrs: Vec<String>) -> PairedComputer {
        PairedComputer {
            id: device_id_for(&self.key.public()),
            name: "Studio".into(),
            public_key: bytes::b64(&self.key.public()),
            relay,
            addrs,
            pair_id: None,
            group: None,
            app: PhoneApp::Moss,
            paired_at: 0,
        }
    }

    /// Stops it, and starts the same computer again (the same key) somewhere else.
    async fn move_to(self, at: At) -> Computer {
        let key = self.stop().await;
        Computer::start(key, at).await
    }

    /// Stops it and lets go of its socket (the endpoint holds it until its last handle is dropped); its key is what is left.
    async fn stop(self) -> Ed25519Key {
        let Computer { ep, key, .. } = self;
        ep.close().await;
        drop(ep);
        key
    }
}

async fn stream(conn: Connection, mut send: SendStream, mut recv: RecvStream, id: String, lanes: Arc<tokio::sync::Mutex<Vec<SendStream>>>) {
    let Ok(Some(first)) = read_frame(&mut recv, 1 << 24).await else { return };
    let head = decode_with(&first, LOOSE).unwrap();
    match head.as_array().and_then(|a| a.first()).and_then(Cbor::as_str) {
        Some("L") => {
            while let Ok(Some(f)) = read_frame(&mut recv, 1 << 24).await {
                let m = decode_with(&f, LOOSE).unwrap();
                let a = m.as_array().unwrap().to_vec();
                if a.first().and_then(Cbor::as_str) == Some("q") && a.get(2).and_then(Cbor::as_str) == Some("peer.hello") {
                    let seq = a[3].get("connSeq").cloned().unwrap();
                    let Ok((mut lane, _r)) = conn.open_bi().await else { return };
                    let answer = Cbor::map(vec![("protocolVersion", Cbor::Uint(1)), ("device", Cbor::text(&id)), ("features", Cbor::Array(vec![])), ("connSeq", seq)]);
                    let _ = write_frame(&mut lane, &encode(&Cbor::Array(vec![Cbor::text("L")]))).await;
                    let _ = write_frame(&mut lane, &encode(&Cbor::Array(vec![Cbor::text("r"), a[1].clone(), Cbor::Uint(1), answer]))).await;
                    lanes.lock().await.push(lane);
                }
            }
        }
        Some("S") => {
            while let Ok(Some(f)) = read_frame(&mut recv, 1 << 24).await {
                let msg: Value = serde_json::from_slice(&f).unwrap();
                let result = if msg["method"] == "card.list" { json!({ "cards": [] }) } else { json!({ "ok": true }) };
                let frame = serde_json::to_vec(&json!({ "jsonrpc": "2.0", "id": msg["id"], "result": result })).unwrap();
                if write_frame(&mut send, &frame).await.is_err() {
                    return;
                }
            }
        }
        _ => {}
    }
}

/// The phone, opened over what its store holds: a new core, as at a cold start.
fn open_phone(storage: &Arc<MemStorage>, relay: RelayChoice) -> Arc<PhoneCore> {
    PhoneCore::new(
        storage.clone(),
        CoreConfig { device_name: "Test phone".into(), holder: AnswerKeyHolder::Keychain, os: PhoneOs::Ios, relay, bind_addr: Some("127.0.0.1:0".into()) },
    )
    .unwrap()
}

/// A phone that has its keys, and is paired with this computer.
fn paired(storage: &Arc<MemStorage>, c: PairedComputer) -> String {
    let id = c.id.clone();
    open_phone(storage, RelayChoice::Disabled);
    let s: Arc<dyn SecretStorage> = storage.clone();
    computers::put(&s, c).unwrap();
    id
}

fn opts() -> ConnectOptions {
    ConnectOptions { client_name: "first link".into(), areas: vec!["approvals".into()], call_timeout_ms: 10_000 }
}

/// How long until the link is up, from now; None when it isn't within `limit`.
async fn up_within(c: &moss_phone_core::Connection, limit: Duration) -> Option<Duration> {
    let t = Instant::now();
    let end = tokio::time::Instant::now() + limit;
    loop {
        match tokio::time::timeout_at(end, c.next_event()).await {
            Err(_) | Ok(None) => return None,
            Ok(Some(ConnEvent::Up)) => return Some(t.elapsed()),
            Ok(Some(_)) => continue,
        }
    }
}

fn say(row: &str, took: Option<Duration>, limit: Duration) {
    match took {
        Some(t) => println!("FIRST-LINK {row}: up after {} ms", t.as_millis()),
        None => println!("FIRST-LINK {row}: not up within {} s", limit.as_secs()),
    }
}

/// An address nothing answers at: a computer's own, after it moved.
const GONE: &str = "127.0.0.1:9";
const LIMIT: Duration = Duration::from_secs(25);

#[tokio::test(flavor = "multi_thread")]
async fn a_cold_start_reaches_a_computer_at_the_address_it_was_paired_at() {
    if !on_github() {
        return;
    }
    let c = Computer::start(Ed25519Key::generate(), At::Loopback).await;
    let storage = Arc::new(MemStorage::default());
    let id = paired(&storage, c.record(None, c.addrs()));
    let core = open_phone(&storage, RelayChoice::Disabled);
    let conn = core.clone().connect(id, opts()).await.unwrap();
    let took = up_within(&conn, LIMIT).await;
    say("same address, no relay", took, LIMIT);
    assert!(took.is_some_and(|t| t < Duration::from_secs(2)), "{took:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cold_start_reaches_a_computer_over_a_relay_neither_the_phone_nor_its_first_dial_has_used_yet() {
    if !on_github() {
        return;
    }
    let c = Computer::start(Ed25519Key::generate(), At::Relay).await;
    let Some(relay) = c.relay().await else { return println!("FIRST-LINK relay not ready: NOT MEASURED (no relay)") };
    for n in 1..=3 {
        let storage = Arc::new(MemStorage::default());
        let id = paired(&storage, c.record(Some(relay.clone()), vec![GONE.into()]));
        let core = open_phone(&storage, RelayChoice::Default);
        let conn = core.clone().connect(id, opts()).await.unwrap();
        let took = up_within(&conn, LIMIT).await;
        say(&format!("cold start over the relay, {n} of 3"), took, LIMIT);
        assert!(took.is_some_and(|t| t < Duration::from_secs(8)), "{took:?}");
        conn.disconnect();
        core.shutdown().await;
    }
}

/// A pairing whose code named no relay (one shown soon after the engine started), and the computer's addresses have
/// changed since.
#[tokio::test(flavor = "multi_thread")]
async fn a_pairing_that_holds_no_relay_still_reaches_a_computer_whose_addresses_changed() {
    if !on_github() {
        return;
    }
    let c = Computer::start(Ed25519Key::generate(), At::Relay).await;
    if c.relay().await.is_none() {
        return println!("FIRST-LINK no relay held: NOT MEASURED (no relay)");
    }
    let storage = Arc::new(MemStorage::default());
    let id = paired(&storage, c.record(None, vec![GONE.into()]));
    let core = open_phone(&storage, RelayChoice::Default);
    let conn = core.clone().connect(id, opts()).await.unwrap();
    let took = up_within(&conn, LIMIT).await;
    say("no relay held, addresses changed", took, LIMIT);
    assert!(took.is_some_and(|t| t < Duration::from_secs(8)), "{took:?}");
}

/// The computer is on another relay than the one the pairing named.
#[tokio::test(flavor = "multi_thread")]
async fn a_computer_that_moved_to_another_relay_is_reached() {
    if !on_github() {
        return;
    }
    let c = Computer::start(Ed25519Key::generate(), At::Relay).await;
    let Some(relay) = c.relay().await else { return println!("FIRST-LINK moved relay: NOT MEASURED (no relay)") };
    let other = iroh::defaults::prod::default_relay_map().urls::<Vec<_>>().into_iter().map(|u| u.to_string()).find(|u| *u != relay).unwrap();
    let storage = Arc::new(MemStorage::default());
    let id = paired(&storage, c.record(Some(other), vec![GONE.into()]));
    let core = open_phone(&storage, RelayChoice::Default);
    let conn = core.clone().connect(id, opts()).await.unwrap();
    let took = up_within(&conn, LIMIT).await;
    say("the computer moved to another relay", took, LIMIT);
    assert!(took.is_some_and(|t| t < Duration::from_secs(10)), "{took:?}");
}

/// The computer restarts at another address while the app stays open, and again before the app's next cold start.
#[tokio::test(flavor = "multi_thread")]
async fn a_computer_that_restarts_at_another_address_is_reached_by_an_open_app_and_by_the_next_cold_start() {
    if !on_github() {
        return;
    }
    let c = Computer::start(Ed25519Key::generate(), At::Both).await;
    if c.relay().await.is_none() {
        return println!("FIRST-LINK restart: NOT MEASURED (no relay)");
    }
    let storage = Arc::new(MemStorage::default());
    let id = paired(&storage, c.record(None, c.addrs()));
    let core = open_phone(&storage, RelayChoice::Default);
    let conn = core.clone().connect(id.clone(), opts()).await.unwrap();
    let took = up_within(&conn, LIMIT).await;
    say("before the restart", took, LIMIT);
    assert!(took.is_some());
    // Up a moment, as when a person uses it.
    tokio::time::sleep(Duration::from_secs(4)).await;
    let c = c.move_to(At::Both).await;
    let had = c.relay().await.is_some();
    let took = up_within(&conn, LIMIT).await;
    say("restarted at a new address, app open", took, LIMIT);
    if had {
        assert!(took.is_some_and(|t| t < Duration::from_secs(10)), "{took:?}");
    }
    tokio::time::sleep(Duration::from_secs(4)).await;
    // The pairing named no relay: what the phone found out is kept, and nothing that says who the computer is changed.
    let (kept, was) = (held(&storage), c.record(None, vec![]));
    if had {
        assert_eq!(kept.relay, c.relay().await, "the relay it was reached on");
    }
    assert!(kept.addrs.contains(&c.addrs()[0]), "its new address");
    assert_eq!((kept.id, kept.public_key, kept.name), (was.id, was.public_key, was.name));
    conn.disconnect();
    core.shutdown().await;
    let c = c.move_to(At::Both).await;
    let had = c.relay().await.is_some();
    let core = open_phone(&storage, RelayChoice::Default);
    let conn = core.clone().connect(id, opts()).await.unwrap();
    let took = up_within(&conn, LIMIT).await;
    say("restarted at a new address, cold start", took, LIMIT);
    if had {
        assert!(took.is_some_and(|t| t < Duration::from_secs(8)), "{took:?}");
    }
}

/// Two computers paired, each with its own store as the apps keep them; the one used last starts answering only after
/// 20 s. The phone, in front all along, finds it by itself.
#[tokio::test(flavor = "multi_thread")]
async fn the_environment_used_last_is_reached_by_itself_once_it_answers() {
    if !on_github() {
        return;
    }
    let other = Computer::start(Ed25519Key::generate(), At::Loopback).await;
    let others = Arc::new(MemStorage::default());
    let other_id = paired(&others, other.record(None, other.addrs()));
    // The address the last used one will have: bound once, then let go.
    let last = Computer::start(Ed25519Key::generate(), At::Loopback).await;
    let addrs = last.addrs();
    let storage = Arc::new(MemStorage::default());
    let id = paired(&storage, last.record(None, addrs.clone()));
    let key = last.stop().await;
    let core = open_phone(&storage, RelayChoice::Disabled);
    let conn = core.clone().connect(id, opts()).await.unwrap();
    assert!(up_within(&conn, Duration::from_secs(20)).await.is_none());
    let _last = Computer::start_on(key, At::Loopback, &addrs[0]).await;
    let took = up_within(&conn, LIMIT).await;
    say("away for 20 s, then back", took, LIMIT);
    assert!(took.is_some_and(|t| t < Duration::from_secs(8)), "{took:?}");
    // The other environment, on its own store and keys, is untouched by any of it.
    let core2 = open_phone(&others, RelayChoice::Disabled);
    let conn2 = core2.clone().connect(other_id, opts()).await.unwrap();
    assert!(up_within(&conn2, Duration::from_secs(5)).await.is_some());
}

/// What the store holds of the one computer in it.
fn held(storage: &Arc<MemStorage>) -> PairedComputer {
    let s: Arc<dyn SecretStorage> = storage.clone();
    computers::list(&s).unwrap().remove(0)
}

/// The log of a link says what happened in plain words: no address, no key, no id.
fn plain(lines: &[String], c: &PairedComputer) {
    for l in lines {
        assert!(!l.contains("127.0.0.1") && !l.contains("://") && !l.contains(&c.id) && !l.contains(&c.public_key), "{l}");
    }
}

/// The phone's own endpoint is dead (iOS takes the sockets of an app it put away): the link opens a fresh one.
#[cfg(feature = "test-hooks")]
#[tokio::test(flavor = "multi_thread")]
async fn an_app_brought_back_on_a_dead_endpoint_connects_on_a_fresh_one() {
    if !on_github() {
        return;
    }
    let c = Computer::start(Ed25519Key::generate(), At::Loopback).await;
    let storage = Arc::new(MemStorage::default());
    let id = paired(&storage, c.record(None, c.addrs()));
    let core = open_phone(&storage, RelayChoice::Disabled);
    let conn = core.clone().connect(id, opts()).await.unwrap();
    assert!(up_within(&conn, LIMIT).await.is_some());
    conn.in_front(false);
    core.kill_endpoint_for_test().await;
    conn.in_front(true);
    conn.network_changed();
    let took = up_within(&conn, LIMIT).await;
    say("the phone's endpoint died, from then", took, LIMIT);
    let log = conn.take_log();
    println!("FIRST-LINK its log: {log:?}");
    assert!(took.is_some_and(|t| t < Duration::from_secs(4)), "{took:?}");
    assert!(log.iter().any(|l| l.contains("a fresh network endpoint")));
    plain(&log, &held(&storage));
    // Shut down, the core opens none again by itself.
    core.clone().shutdown().await;
    conn.try_again();
    assert!(up_within(&conn, Duration::from_secs(4)).await.is_none());
}

/// "Can't be reached" is said only once several tries came to nothing, "not paired" only when the computer says so, and
/// neither while the link is up; each goes by itself.
#[tokio::test(flavor = "multi_thread")]
async fn what_the_screen_is_told_is_true() {
    if !on_github() {
        return;
    }
    let c = Computer::start(Ed25519Key::generate(), At::Loopback).await;
    let storage = Arc::new(MemStorage::default());
    let id = paired(&storage, c.record(None, c.addrs()));
    let addr = c.addrs().remove(0);
    let key = c.stop().await;
    let core = open_phone(&storage, RelayChoice::Disabled);
    let conn = core.clone().connect(id, opts()).await.unwrap();
    let t = Instant::now();
    assert_eq!(conn.reach(), Reach::Trying);
    while conn.reach() == Reach::Trying && t.elapsed() < Duration::from_secs(20) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    println!("FIRST-LINK a computer that is off: said after {} ms", t.elapsed().as_millis());
    assert_eq!(conn.reach(), Reach::CantReach);
    assert!(t.elapsed() >= Duration::from_secs(8));
    // Asked again: trying again, then it answers, and the link comes up by itself.
    conn.try_again();
    assert_eq!(conn.reach(), Reach::Trying);
    let c = Computer::start_on(key, At::Loopback, &addr).await;
    c.strangers.store(true, Ordering::SeqCst);
    let t = Instant::now();
    while conn.reach() != Reach::NotPaired && t.elapsed() < Duration::from_secs(25) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(conn.reach(), Reach::NotPaired);
    c.strangers.store(false, Ordering::SeqCst);
    assert!(up_within(&conn, Duration::from_secs(12)).await.is_some());
    assert_eq!(conn.reach(), Reach::Up);
    let log = conn.take_log();
    println!("FIRST-LINK its log: {log:?}");
    assert!(log.iter().any(|l| l.contains("can't be reached")) && log.iter().any(|l| l.contains("isn't paired with this phone")) && log.iter().any(|l| l.contains("link: up directly")));
    plain(&log, &held(&storage));
    assert!(conn.take_log().is_empty(), "taken once");
}

/// The code of a computer this phone is paired with says where it is now; the pairing stays as it was. Another computer's
/// code changes nothing.
#[test]
fn the_code_of_a_paired_computer_only_says_where_it_is() {
    let code = |key: &Ed25519Key, relay: &str, addr: &str| {
        let v = Cbor::Array(vec![
            Cbor::text("id"), Cbor::bytes([7u8; 32]), Cbor::bytes(key.public()), Cbor::text(relay), Cbor::Array(vec![]), Cbor::Array(vec![Cbor::text(addr)]), Cbor::Uint(1),
        ]);
        format!("clover-pair:1:{}", bytes::b64url(&encode(&v)))
    };
    let key = Ed25519Key::generate();
    let storage = Arc::new(MemStorage::default());
    let was = PairedComputer {
        id: device_id_for(&key.public()), name: "Studio".into(), public_key: bytes::b64(&key.public()), relay: None, addrs: vec![GONE.into()],
        pair_id: Some("p".into()), group: None, app: PhoneApp::Moss, paired_at: 5,
    };
    paired(&storage, was.clone());
    let core = open_phone(&storage, RelayChoice::Disabled);
    let mine = code(&key, "https://relay.example", "192.0.2.1:4000");
    assert_eq!(environment_of_code(mine.clone()).unwrap(), was.id);
    let now = PairedComputer { relay: Some("https://relay.example".into()), addrs: vec!["192.0.2.1:4000".into(), GONE.into()], ..was };
    assert_eq!(core.paired_by_code(mine).unwrap(), Some(now.clone()));
    assert_eq!(held(&storage), now);
    assert_eq!(core.paired_by_code(code(&Ed25519Key::generate(), "https://other.example", "192.0.2.2:4000")).unwrap(), None);
    assert_eq!(held(&storage), now);
    assert!(core.paired_by_code("not a code".into()).is_err());
}

/// The computer comes back while a dial that began without it is under way, and the phone hears of its network at that
/// moment: it doesn't wait for that dial to run out.
#[tokio::test(flavor = "multi_thread")]
async fn a_computer_back_just_after_a_dial_began_is_reached_when_the_network_is_reported() {
    if !on_github() {
        return;
    }
    let mut c = Computer::start(Ed25519Key::generate(), At::Loopback).await;
    let storage = Arc::new(MemStorage::default());
    let id = paired(&storage, c.record(None, c.addrs()));
    let addr = c.addrs().remove(0);
    let core = open_phone(&storage, RelayChoice::Disabled);
    let conn = core.clone().connect(id, opts()).await.unwrap();
    assert!(up_within(&conn, LIMIT).await.is_some());
    // With no report first, to see what a dial that began without the computer does by itself.
    for (after, reported) in [(100u64, false), (400, false), (100, true), (250, true), (400, true)] {
        let key = c.stop().await;
        // Down, then the next dials to nothing. The third goes on for a moment, its first packet lost, before the
        // computer is back.
        let mut begun = 0;
        while begun < 3 {
            if let Some(ConnEvent::Connecting { .. }) = conn.next_event().await {
                begun += 1;
            }
        }
        tokio::time::sleep(Duration::from_millis(after)).await;
        c = Computer::start_on(key, At::Loopback, &addr).await;
        if reported {
            conn.network_changed();
        }
        let took = up_within(&conn, LIMIT).await;
        say(&format!("back {after} ms into a dial, the network {}", if reported { "reported" } else { "not reported" }), took, LIMIT);
        if reported {
            assert!(took.is_some_and(|t| t < Duration::from_millis(500)), "{took:?}");
        }
    }
}
