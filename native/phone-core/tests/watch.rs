//! RUNS ONLY ON GITHUB (GITHUB_ACTIONS=true): these tests start iroh endpoints, and on a Mac a test binary that opens one
//! makes the firewall ask the person at the screen about it (a new dialog for each rebuilt binary). Run them through the
//! phone-core workflow. Locally only `cargo test --lib --test typed --test vectors` (no listener).
//!
//! Watching a tab (`src/link/tab_watch.rs`): a fake computer that speaks the link and the client stream, answers
//! `browser.watchable` and `browser.stream`, and opens the stream of a tab's video to the phone as the engine does (before
//! its answer, header first). The phone takes the stream it asked for, parses and bounds what comes, acknowledges in
//! order, ends a watch that breaks without ending the link, and resets every other stream. Loopback only, no relay.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use iroh::endpoint::{Connection, RecvStream, SendStream};
use moss_phone_core::{
    bytes,
    cbor::{decode_with, encode, Cbor, Limits},
    computers::{self, PairedComputer, PhoneApp},
    engine::WatchOwner,
    keys::{device_id_for, Ed25519Key},
    net::{read_frame, write_frame},
    AnswerKeyHolder, ConnectOptions, CoreConfig, CoreError, LinkState, PhoneCore, PhoneOs, RelayChoice, SecretStorage, StorageError, TabCodec, TabEnd, TabFrame,
};
use serde_json::{json, Value};
use tokio::sync::mpsc;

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

fn on_github() -> bool {
    std::env::var("GITHUB_ACTIONS").as_deref() == Ok("true")
}

const LOOSE: Limits = Limits { max_items: 1 << 20, max_depth: 64 };

/// A stream the computer opened for a watch: its halves, for the test to send frames on and read acks from.
struct Opened {
    stream: String,
    send: SendStream,
    recv: RecvStream,
}

struct Computer {
    _ep: iroh::Endpoint,
    id: String,
    public: [u8; 32],
    addr: String,
    calls: Arc<Mutex<Vec<(String, Value)>>>,
    opened: tokio::sync::Mutex<mpsc::UnboundedReceiver<Opened>>,
    /// The connection to the phone once its hello is answered, to open streams of the test's own.
    conn: Arc<Mutex<Option<Connection>>>,
    /// While set, the computer answers `browser.stream` without opening the stream (the phone's call waits for it).
    silent: Arc<std::sync::atomic::AtomicBool>,
}

fn meta(stream: &str, tab: &str) -> Cbor {
    Cbor::map(vec![("v", Cbor::Uint(1)), ("stream", Cbor::text(stream)), ("tab", Cbor::text(tab)), ("computer", Cbor::text("Fake")), ("acks", Cbor::Bool(true))])
}

fn header(label: &str, meta: Cbor) -> Vec<u8> {
    encode(&Cbor::Array(vec![Cbor::text("S"), Cbor::text(label), Cbor::text("screenshots"), meta]))
}

fn tab_view(id: &str) -> Value {
    json!({
        "id": id, "computer": "Fake", "owner": { "kind": "bot", "bot": "alpha" }, "partition": "bot-alpha", "url": "https://example.com/page",
        "title": "Example page", "place": "headless", "viewport": { "width": 1280, "height": 800 }, "loading": false, "heldByUser": false,
    })
}

impl Computer {
    async fn start() -> Computer {
        let key = Ed25519Key::generate();
        let ep = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
            .secret_key(iroh::SecretKey::from_bytes(&key.seed().as_slice().try_into().unwrap()))
            .alpns(vec![b"clover/link/1".to_vec()])
            .relay_mode(iroh::RelayMode::Disabled)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0".parse::<std::net::SocketAddr>().unwrap())
            .unwrap()
            .bind()
            .await
            .unwrap();
        let (tx, rx) = mpsc::unbounded_channel();
        let c = Computer {
            id: device_id_for(&key.public()),
            public: key.public(),
            addr: ep.bound_sockets()[0].to_string(),
            calls: Arc::default(),
            opened: tokio::sync::Mutex::new(rx),
            conn: Arc::default(),
            silent: Arc::default(),
            _ep: ep.clone(),
        };
        let (id, calls, slot, silent) = (c.id.clone(), c.calls.clone(), c.conn.clone(), c.silent.clone());
        tokio::spawn(async move {
            let next = Arc::new(Mutex::new(0u32));
            while let Some(inc) = ep.accept().await {
                let Ok(conn) = inc.accept().unwrap().await else { continue };
                *slot.lock().unwrap() = Some(conn.clone());
                let (id, calls, tx, next, silent) = (id.clone(), calls.clone(), tx.clone(), next.clone(), silent.clone());
                tokio::spawn(async move {
                    let lanes: Arc<tokio::sync::Mutex<Vec<SendStream>>> = Arc::default();
                    while let Ok((send, recv)) = conn.accept_bi().await {
                        tokio::spawn(serve_stream(conn.clone(), send, recv, id.clone(), calls.clone(), lanes.clone(), tx.clone(), next.clone(), silent.clone()));
                    }
                });
            }
        });
        c
    }

    fn paired(&self) -> PairedComputer {
        PairedComputer {
            id: self.id.clone(),
            name: "Fake".into(),
            public_key: bytes::b64(&self.public),
            relay: None,
            addrs: vec![self.addr.clone()],
            pair_id: None,
            group: None,
            app: PhoneApp::Moss,
            paired_at: 0,
        }
    }

    /// The next stream the computer opened for a watch (the phone asked with `browser.stream`).
    async fn next_opened(&self) -> Opened {
        tokio::time::timeout(Duration::from_secs(20), self.opened.lock().await.recv()).await.expect("a stream was opened in time").expect("the computer is up")
    }

    /// Calls the phone's client made, by method.
    fn calls_of(&self, method: &str) -> Vec<Value> {
        self.calls.lock().unwrap().iter().filter(|(m, _)| m == method).map(|(_, p)| p.clone()).collect()
    }

    async fn wait_call(&self, method: &str, matching: impl Fn(&Value) -> bool) {
        for _ in 0..100 {
            if self.calls_of(method).iter().any(&matching) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("the computer never saw the {method} call asked for");
    }
}

#[allow(clippy::too_many_arguments)]
async fn serve_stream(
    conn: Connection,
    mut send: SendStream,
    mut recv: RecvStream,
    id: String,
    calls: Arc<Mutex<Vec<(String, Value)>>>,
    lanes: Arc<tokio::sync::Mutex<Vec<SendStream>>>,
    opened: mpsc::UnboundedSender<Opened>,
    next: Arc<Mutex<u32>>,
    silent: Arc<std::sync::atomic::AtomicBool>,
) {
    let Ok(Some(first)) = read_frame(&mut recv, 1 << 24).await else { return };
    let head = decode_with(&first, LOOSE).unwrap();
    match head.as_array().and_then(|a| a.first()).and_then(Cbor::as_str) {
        Some("L") => {
            while let Ok(Some(f)) = read_frame(&mut recv, 1 << 24).await {
                let m = decode_with(&f, LOOSE).unwrap();
                let a = m.as_array().unwrap().to_vec();
                if a.first().and_then(Cbor::as_str) == Some("q") && a.get(2).and_then(Cbor::as_str) == Some("peer.hello") {
                    let seq = a[3].get("connSeq").cloned().unwrap();
                    let (mut lane, _r) = conn.open_bi().await.unwrap();
                    write_frame(&mut lane, &encode(&Cbor::Array(vec![Cbor::text("L")]))).await.unwrap();
                    let answer = Cbor::map(vec![("protocolVersion", Cbor::Uint(1)), ("device", Cbor::text(&id)), ("features", Cbor::Array(vec![])), ("connSeq", seq)]);
                    write_frame(&mut lane, &encode(&Cbor::Array(vec![Cbor::text("r"), a[1].clone(), Cbor::Uint(1), answer]))).await.unwrap();
                    lanes.lock().await.push(lane);
                }
            }
        }
        Some("S") => {
            while let Ok(Some(f)) = read_frame(&mut recv, 1 << 24).await {
                let msg: Value = serde_json::from_slice(&f).unwrap();
                let method = msg["method"].as_str().unwrap_or("").to_string();
                let params = msg["params"].clone();
                calls.lock().unwrap().push((method.clone(), params.clone()));
                let result = match method.as_str() {
                    "browser.watchable" => json!({ "tabs": [tab_view("tab1")] }),
                    "browser.stream" if params["on"] == json!(true) => {
                        // As the engine does: the stream is opened, its header written, and only then is the call answered.
                        let n = {
                            let mut g = next.lock().unwrap();
                            *g += 1;
                            *g
                        };
                        let stream = format!("bs_{n}");
                        if !silent.load(std::sync::atomic::Ordering::SeqCst) {
                            let (mut tx, rx) = conn.open_bi().await.unwrap();
                            write_frame(&mut tx, &header("browser.stream", meta(&stream, params["id"].as_str().unwrap()))).await.unwrap();
                            let _ = opened.send(Opened { stream: stream.clone(), send: tx, recv: rx });
                        }
                        if params["id"] == json!("tab_relayed") {
                            json!({ "stream": stream, "window": params["window"], "relayed": true, "mode": "stills" })
                        } else {
                            json!({ "stream": stream, "window": params["window"] })
                        }
                    }
                    _ => json!({}),
                };
                let frame = serde_json::to_vec(&json!({ "jsonrpc": "2.0", "id": msg["id"], "result": result })).unwrap();
                if write_frame(&mut send, &frame).await.is_err() {
                    return;
                }
            }
        }
        _ => {}
    }
}

fn config() -> CoreConfig {
    CoreConfig { device_name: "Test phone".into(), holder: AnswerKeyHolder::Keychain, os: PhoneOs::Ios, relay: RelayChoice::Disabled, bind_addr: Some("127.0.0.1:0".into()) }
}

async fn connect(c: &Computer) -> (Arc<PhoneCore>, Arc<moss_phone_core::Connection>) {
    let storage = Arc::new(MemStorage::default());
    let core = PhoneCore::new(storage.clone(), config()).unwrap();
    let dyn_storage: Arc<dyn SecretStorage> = storage.clone();
    computers::put(&dyn_storage, c.paired()).unwrap();
    let conn = core.clone().connect(c.id.clone(), ConnectOptions { client_name: "watch test".into(), areas: vec![], call_timeout_ms: 10_000 }).await.unwrap();
    (core, conn)
}

/// One stream frame: the format's 16-byte header and the payload.
fn frame(kind: u8, flags: u8, ts: i64, payload: &[u8]) -> Vec<u8> {
    let mut f = vec![1, kind, flags, 0];
    f.extend_from_slice(&ts.to_be_bytes());
    f.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    f.extend_from_slice(payload);
    f
}

fn config_frame(codec: &str) -> Vec<u8> {
    frame(1, 0, 0, json!({ "codec": codec, "width": 1280, "height": 800, "codecString": if codec == "jpeg" { "jpeg" } else { "avc1.42E028" } }).to_string().as_bytes())
}

async fn next(w: &moss_phone_core::TabWatch) -> Option<TabFrame> {
    tokio::time::timeout(Duration::from_secs(20), w.next_frame()).await.expect("the watch said something in time")
}

/// An ack frame as the computer reads it: kind 4, its timestamp.
async fn read_ack(rx: &mut RecvStream) -> i64 {
    let f = tokio::time::timeout(Duration::from_secs(20), read_frame(rx, 1 << 20)).await.expect("an ack in time").unwrap().expect("the phone's stream is open");
    assert_eq!((f.len(), f[0], f[1]), (16, 1, 4), "an ack is the 16-byte header, kind 4");
    i64::from_be_bytes(f[4..12].try_into().unwrap())
}

#[tokio::test(flavor = "multi_thread")]
async fn the_stream_asked_for_is_taken_and_its_frames_parse() {
    if !on_github() {
        return;
    }
    let c = Computer::start().await;
    let (_core, conn) = connect(&c).await;
    let tabs = conn.watchable().await.unwrap();
    assert_eq!(tabs.len(), 1);
    assert_eq!((tabs[0].id.as_str(), tabs[0].title.as_str(), tabs[0].width, tabs[0].height), ("tab1", "Example page", 1280, 800));
    assert_eq!(tabs[0].owner, WatchOwner::Bot { id: "alpha".into() });

    // The computer opens the stream before it answers: the phone holds it for the answer.
    let w = conn.watch_tab("tab1".into(), Some(1500)).await.unwrap();
    let mut o = c.next_opened().await;
    assert_eq!(o.stream, "bs_1");
    let asked = &c.calls_of("browser.stream")[0];
    assert_eq!((asked["id"].clone(), asked["on"].clone(), asked["codecs"].clone(), asked["window"].clone(), asked["maxKbps"].clone()), (json!("tab1"), json!(true), json!(["h264", "jpeg"]), json!(4), json!(1500)));

    write_frame(&mut o.send, &config_frame("h264")).await.unwrap();
    write_frame(&mut o.send, &frame(2, 1, 1_000, &[0, 0, 0, 1, 0x65, 9])).await.unwrap();
    write_frame(&mut o.send, &frame(2, 0, 2_000, &[0, 0, 0, 1, 0x41])).await.unwrap();
    assert_eq!(next(&w).await, Some(TabFrame::Config { codec: TabCodec::H264, width: 1280, height: 800, codec_string: "avc1.42E028".into() }));
    assert_eq!(next(&w).await, Some(TabFrame::Frame { key: true, timestamp_us: 1_000, data: vec![0, 0, 0, 1, 0x65, 9] }));
    assert_eq!(next(&w).await, Some(TabFrame::Frame { key: false, timestamp_us: 2_000, data: vec![0, 0, 0, 1, 0x41] }));
    // A second watch of the tab held here is refused, and the first goes on.
    assert!(matches!(conn.watch_tab("tab1".into(), None).await, Err(CoreError::Refused { .. })));
    assert_eq!(conn.state(), LinkState::Up);
    w.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_relayed_link_is_told_to_the_app_and_an_older_computer_reads_as_not_relayed() {
    if !on_github() {
        return;
    }
    let c = Computer::start().await;
    let (_core, conn) = connect(&c).await;
    let plain = conn.watch_tab("tab1".into(), None).await.unwrap();
    let _o = c.next_opened().await;
    assert_eq!((plain.relayed(), plain.mode()), (false, None), "a computer that says nothing is not relayed");
    plain.stop();
    let relayed = conn.watch_tab("tab_relayed".into(), None).await.unwrap();
    let mut o = c.next_opened().await;
    assert_eq!((relayed.relayed(), relayed.mode()), (true, Some("stills".to_string())));
    // Pictures at a low rate still arrive as they always do.
    write_frame(&mut o.send, &config_frame("jpeg")).await.unwrap();
    write_frame(&mut o.send, &frame(2, 1, 1, &[0xff, 0xd8, 0xff, 0xd9])).await.unwrap();
    assert!(matches!(next(&relayed).await, Some(TabFrame::Config { codec: TabCodec::Jpeg, .. })));
    assert!(matches!(next(&relayed).await, Some(TabFrame::Frame { key: true, .. })));
    relayed.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stream_nobody_asked_for_is_reset() {
    if !on_github() {
        return;
    }
    let c = Computer::start().await;
    let (_core, conn) = connect(&c).await;
    // Wait for the link: a call that needs it.
    conn.watchable().await.unwrap();
    let live = c.conn.lock().unwrap().clone().expect("the phone is connected");
    // Of the label the phone serves, but with no watch asked for; and of another label altogether.
    for (label, stream) in [("browser.stream", "bs_unasked"), ("tree.transfer", "bs_other")] {
        let (mut send, mut recv) = live.open_bi().await.unwrap();
        write_frame(&mut send, &header(label, meta(stream, "tab1"))).await.unwrap();
        let r = tokio::time::timeout(Duration::from_secs(20), read_frame(&mut recv, 1 << 20)).await.expect("the phone answered the stream in time");
        assert!(r.is_err(), "{label}: the phone resets a stream it didn't ask for");
    }
    assert_eq!(conn.state(), LinkState::Up);
    // A watch that is asked for afterwards is still served.
    let w = conn.watch_tab("tab1".into(), None).await.unwrap();
    let mut o = c.next_opened().await;
    write_frame(&mut o.send, &config_frame("jpeg")).await.unwrap();
    assert!(matches!(next(&w).await, Some(TabFrame::Config { codec: TabCodec::Jpeg, .. })));
    w.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn an_oversize_frame_ends_the_watch_and_not_the_link() {
    if !on_github() {
        return;
    }
    let c = Computer::start().await;
    let (_core, conn) = connect(&c).await;

    // A frame that says its payload is longer than the format allows.
    let w = conn.watch_tab("tab1".into(), None).await.unwrap();
    let mut o = c.next_opened().await;
    write_frame(&mut o.send, &config_frame("h264")).await.unwrap();
    assert!(matches!(next(&w).await, Some(TabFrame::Config { .. })));
    let mut huge = frame(2, 1, 5, &[]);
    huge[12..16].copy_from_slice(&((16 * 1024 * 1024 + 1) as u32).to_be_bytes());
    write_frame(&mut o.send, &huge).await.unwrap();
    assert_eq!(next(&w).await, Some(TabFrame::Ended { reason: TabEnd::Broken, computers_message: None }));
    assert_eq!(next(&w).await, None);
    assert_eq!(conn.state(), LinkState::Up);
    assert!(conn.call("session.list".into(), "{}".into()).await.is_ok(), "the link still carries calls");
    // The computer was told to stop that stream.
    c.wait_call("browser.stream", |p| p["on"] == json!(false) && p["id"] == json!("tab1")).await;

    // A link frame longer than the link takes at all.
    let w = conn.watch_tab("tab1".into(), None).await.unwrap();
    let mut o = c.next_opened().await;
    assert_eq!(o.stream, "bs_2");
    o.send.write_all(&((17u32 << 20).to_be_bytes())).await.unwrap();
    assert_eq!(next(&w).await, Some(TabFrame::Ended { reason: TabEnd::Broken, computers_message: None }));
    assert_eq!(next(&w).await, None);
    assert_eq!(conn.state(), LinkState::Up);

    // A frame before the stream's config is not a frame.
    let w = conn.watch_tab("tab1".into(), None).await.unwrap();
    let mut o = c.next_opened().await;
    write_frame(&mut o.send, &frame(2, 1, 1, &[1])).await.unwrap();
    assert_eq!(next(&w).await, Some(TabFrame::Ended { reason: TabEnd::Broken, computers_message: None }));
    assert_eq!(conn.state(), LinkState::Up);
}

#[tokio::test(flavor = "multi_thread")]
async fn acks_are_written_in_the_order_the_frames_were_handed_out() {
    if !on_github() {
        return;
    }
    let c = Computer::start().await;
    let (_core, conn) = connect(&c).await;
    let w = conn.watch_tab("tab1".into(), None).await.unwrap();
    let mut o = c.next_opened().await;
    write_frame(&mut o.send, &config_frame("h264")).await.unwrap();
    for ts in [10i64, 20, 30] {
        write_frame(&mut o.send, &frame(2, if ts == 10 { 1 } else { 0 }, ts, &[ts as u8])).await.unwrap();
    }
    assert!(matches!(next(&w).await, Some(TabFrame::Config { .. })));
    for ts in [10i64, 20, 30] {
        assert!(matches!(next(&w).await, Some(TabFrame::Frame { timestamp_us, .. }) if timestamp_us == ts));
    }
    // The second is acknowledged first (the first was dropped without a word): the first goes out before it.
    w.ack(20).unwrap();
    assert_eq!((read_ack(&mut o.recv).await, read_ack(&mut o.recv).await), (10, 20));
    // One that isn't waiting is ignored; the third then follows.
    w.ack(99).unwrap();
    w.ack(30).unwrap();
    assert_eq!(read_ack(&mut o.recv).await, 30);
    // A frame the app couldn't decode: the computer is asked for a keyframe (flag bit 0 of an ack, naming the newest frame).
    w.request_keyframe();
    let f = tokio::time::timeout(Duration::from_secs(20), read_frame(&mut o.recv, 1 << 20)).await.expect("a request in time").unwrap().unwrap();
    assert_eq!((f.len(), f[1], f[2] & 1), (16, 4, 1), "an ack with the need-keyframe bit");
    assert_eq!(i64::from_be_bytes(f[4..12].try_into().unwrap()), 30);
    w.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn ended_closes_the_watch_and_the_tab_can_be_watched_again() {
    if !on_github() {
        return;
    }
    let c = Computer::start().await;
    let (_core, conn) = connect(&c).await;
    let w = conn.watch_tab("tab1".into(), None).await.unwrap();
    let mut o = c.next_opened().await;
    write_frame(&mut o.send, &config_frame("jpeg")).await.unwrap();
    write_frame(&mut o.send, &frame(2, 1, 1, &[0xff, 0xd8, 0xff, 0xd9])).await.unwrap();
    write_frame(&mut o.send, &frame(3, 0, 0, br#"{"reason":"closed","message":"the tab was closed"}"#)).await.unwrap();
    assert!(matches!(next(&w).await, Some(TabFrame::Config { .. })));
    assert!(matches!(next(&w).await, Some(TabFrame::Frame { .. })));
    assert_eq!(next(&w).await, Some(TabFrame::Ended { reason: TabEnd::Closed, computers_message: Some("the tab was closed".into()) }));
    assert_eq!(next(&w).await, None);
    assert_eq!(conn.state(), LinkState::Up);
    // The watch ended by itself: stopping it says nothing to the computer.
    w.stop();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(c.calls_of("browser.stream").iter().all(|p| p["on"] == json!(true)));

    // The tab can be watched again, and stopping a live watch tells the computer and ends `next_frame`.
    let w2 = conn.watch_tab("tab1".into(), None).await.unwrap();
    let o2 = c.next_opened().await;
    assert_eq!(o2.stream, "bs_2");
    w2.stop();
    assert_eq!(next(&w2).await, None);
    c.wait_call("browser.stream", |p| p["on"] == json!(false) && p["id"] == json!("tab1")).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancelled_watch_call_frees_the_tab_and_tells_the_computer_to_stop() {
    if !on_github() {
        return;
    }
    let c = Computer::start().await;
    let (_core, conn) = connect(&c).await;
    // The computer answers but never opens the stream; the app gives up (a cancelled coroutine aborts the call).
    c.silent.store(true, std::sync::atomic::Ordering::SeqCst);
    let gave_up = tokio::time::timeout(Duration::from_millis(600), conn.watch_tab("tab1".into(), None)).await;
    assert!(gave_up.is_err(), "the call was still waiting for the stream when it was cancelled");
    // The computer was told to stop that stream, and the tab can be watched again (it is not "already being watched").
    c.wait_call("browser.stream", |p| p["on"] == json!(false) && p["id"] == json!("tab1")).await;
    c.silent.store(false, std::sync::atomic::Ordering::SeqCst);
    let w = conn.watch_tab("tab1".into(), None).await.expect("the tab is free again");
    let mut o = c.next_opened().await;
    write_frame(&mut o.send, &config_frame("jpeg")).await.unwrap();
    assert!(matches!(next(&w).await, Some(TabFrame::Config { .. })));
    w.stop();
}
