//! How long the phone's first connection takes, and whether it comes at all: the core as the phone runs it, against a
//! computer in this test that speaks the link honestly. The computer is at an address, on a relay, or both, and moves
//! as a real one does when it restarts or changes network. Each row prints its time (`FIRST-LINK`).
//!
//! These run only on GitHub's runners (`GITHUB_ACTIONS=true`), as `hostile.rs` does. The rows over a relay use n0's
//! public relays, as the link's own relayed measurement does (`packages/core/src/links/tests/link-speed.test.ts`): when
//! the runner can't have a relay the row says NOT MEASURED and passes.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use iroh::endpoint::{Connection, RecvStream, SendStream};
use moss_phone_core::{
    bytes,
    cbor::{decode_with, encode, Cbor, Limits},
    computers,
    keys::{device_id_for, Ed25519Key},
    net::{read_frame, write_frame},
    AnswerKeyHolder, ConnEvent, ConnectOptions, CoreConfig, PairedComputer, PhoneApp, PhoneCore, PhoneOs, RelayChoice, SecretStorage, StorageError,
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
}

impl Computer {
    async fn start(key: Ed25519Key, at: At) -> Computer {
        Computer::start_on(key, at, "127.0.0.1:0").await
    }

    async fn start_on(key: Ed25519Key, at: At, bind: &str) -> Computer {
        let mut b = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
            .secret_key(iroh::SecretKey::from_bytes(&key.seed().as_slice().try_into().unwrap()))
            .alpns(vec![b"clover/link/1".to_vec()])
            .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled)
            .relay_mode(if at == At::Loopback { iroh::RelayMode::Disabled } else { iroh::RelayMode::Default })
            .clear_ip_transports();
        if at != At::Relay {
            b = b.bind_addr(bind.parse::<std::net::SocketAddr>().unwrap()).unwrap();
        }
        let ep = b.bind().await.unwrap();
        let id = device_id_for(&key.public());
        let door = ep.clone();
        tokio::spawn(async move {
            while let Some(inc) = door.accept().await {
                let Ok(accepting) = inc.accept() else { continue };
                let id = id.clone();
                tokio::spawn(async move {
                    let Ok(conn) = accepting.await else { return };
                    let lanes: Arc<tokio::sync::Mutex<Vec<SendStream>>> = Arc::default();
                    while let Ok((send, recv)) = conn.accept_bi().await {
                        tokio::spawn(stream(conn.clone(), send, recv, id.clone(), lanes.clone()));
                    }
                });
            }
        });
        Computer { ep, key }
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
        self.ep.close().await;
        Computer::start(self.key, at).await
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
    let key = last.key;
    last.ep.close().await;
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
