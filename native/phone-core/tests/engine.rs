//! RUNS ONLY ON GITHUB (GITHUB_ACTIONS=true and MOSS_PC_ENGINE_TESTS=1): it starts a daemon and iroh endpoints, and on a
//! Mac a test binary that opens one makes the firewall prompt the person at the screen. Run it through the phone-core
//! workflow, never locally.
//!
//! Proof A: the core against a REAL engine started from source on a temp home (tests/harness/engine.ts), over the
//! real link sidecar on loopback: no relay, nothing leaves the machine. Needs `bun` (MOSS_PC_BUN, default the repo's
//! scripts/pinned-bun) with the workspace installed, and the built sidecar (MOSS_LINK_BIN); skipped without
//! MOSS_PC_ENGINE_TESTS=1, which CI's phone-core job sets.

use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};

use moss_phone_core::{
    bytes, cards, keys::Ed25519Key, AnswerKeyHolder, ConnEvent, ConnectOptions, Connection, CoreConfig, CoreError, PhoneApp, PhoneCore, PhoneOs, RelayChoice,
    SecretStorage, StorageError,
};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout},
};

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

/// The engine tests run only on GitHub's runners, asked for (`MOSS_PC_ENGINE_TESTS=1`): they start a daemon and iroh
/// endpoints, and on a Mac the firewall would ask the person at the screen about each test binary.
fn enabled() -> bool {
    std::env::var("MOSS_PC_ENGINE_TESTS").as_deref() == Ok("1") && std::env::var("GITHUB_ACTIONS").as_deref() == Ok("true")
}

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap()
}

struct Engine {
    child: Child,
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    next: u64,
}

impl Engine {
    async fn start() -> Engine {
        Self::start_with(&[]).await
    }

    async fn start_with(args: &[String]) -> Engine {
        let bun = std::env::var("MOSS_PC_BUN").map(PathBuf::from).unwrap_or_else(|_| repo().join("scripts/pinned-bun"));
        // The core tests' own preload: a per-process temp root, the throwaway keychain service, no login shell.
        let mut child = tokio::process::Command::new(bun)
            .arg("--preload")
            .arg(repo().join("packages/core/test/preload.ts"))
            .arg(repo().join("native/phone-core/tests/harness/engine.ts"))
            .args(args)
            .current_dir(repo())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .expect("the engine harness");
        let stdin = child.stdin.take().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        // The engine writes its own lines to stdout too: wait for the harness's.
        tokio::time::timeout(Duration::from_secs(120), async {
            loop {
                let line = lines.next_line().await.unwrap().expect("the engine harness exited before it was ready");
                if line.starts_with("{\"ready\":true") {
                    break;
                }
            }
        })
        .await
        .expect("the engine started in time");
        Engine { child, stdin, lines, next: 1 }
    }

    async fn cmd(&mut self, mut c: Value) -> Result<Value, String> {
        let id = self.next;
        self.next += 1;
        c["id"] = json!(id);
        self.stdin.write_all(format!("{c}\n").as_bytes()).await.unwrap();
        loop {
            let line = tokio::time::timeout(Duration::from_secs(90), self.lines.next_line()).await.expect("the engine answered in time").unwrap().expect("the engine is running");
            let v: Value = match serde_json::from_str(&line) {
                Ok(v) => v,
                Err(_) => continue,
            };
            if v["id"] == json!(id) {
                return if v["ok"] == json!(true) { Ok(v["result"].clone()) } else { Err(v["error"].as_str().unwrap_or("").to_string()) };
            }
        }
    }

    async fn ok(&mut self, c: Value) -> Value {
        let what = c["cmd"].clone();
        self.cmd(c).await.unwrap_or_else(|e| panic!("engine {what}: {e}"))
    }

    async fn stop(mut self) {
        let _ = self.cmd(json!({ "cmd": "stop" })).await;
        let _ = tokio::time::timeout(Duration::from_secs(20), self.child.wait()).await;
    }
}

fn phone(storage: Arc<MemStorage>) -> Arc<PhoneCore> {
    PhoneCore::new(
        storage,
        CoreConfig { device_name: "Test phone".into(), holder: AnswerKeyHolder::Keychain, os: PhoneOs::Ios, relay: RelayChoice::Disabled, bind_addr: Some("127.0.0.1:0".into()) },
    )
    .unwrap()
}

/// Pairs a fresh phone with the engine, the engine's person confirming `words` (the right ones when None) and
/// approving (or denying) the card.
async fn pair(engine: &mut Engine, core: &Arc<PhoneCore>, words: Option<Vec<String>>, approve: bool) -> (Result<moss_phone_core::PairedComputer, CoreError>, Vec<String>) {
    pair_by(engine, core, words, approve, false).await
}

/// `again`: by the key the phone has with that environment.
async fn pair_by(engine: &mut Engine, core: &Arc<PhoneCore>, words: Option<Vec<String>>, approve: bool, again: bool) -> (Result<moss_phone_core::PairedComputer, CoreError>, Vec<String>) {
    pair_app(engine, core, words, approve, again, PhoneApp::Moss).await
}

async fn pair_app(engine: &mut Engine, core: &Arc<PhoneCore>, words: Option<Vec<String>>, approve: bool, again: bool, app: PhoneApp) -> (Result<moss_phone_core::PairedComputer, CoreError>, Vec<String>) {
    let begun = engine.ok(json!({ "cmd": "begin" })).await;
    let pairing_id = begun["pairingId"].as_str().unwrap().to_string();
    let (qr, phone) = (begun["qr"].as_str().unwrap().to_string(), core.clone());
    let begun = if again { phone.pair_again(qr, app).await } else { phone.begin_pairing(qr, app).await };
    let pairing = begun.expect("the phone reached the words");
    let shown: Vec<String> = serde_json::from_value(engine.ok(json!({ "cmd": "words", "pairingId": pairing_id })).await).unwrap();
    // Both show the same four words: the phone's are built from the same transcript as the engine's.
    assert_eq!(pairing.words(), shown);
    let typed = words.unwrap_or_else(|| shown.clone());
    let phone_side = tokio::spawn(async move { pairing.confirm().await });
    engine.ok(json!({ "cmd": "confirm", "pairingId": pairing_id, "words": typed, "approve": approve })).await;
    (phone_side.await.unwrap(), shown)
}

async fn until_event(conn: &Connection, what: &str, mut f: impl FnMut(&ConnEvent) -> bool) -> ConnEvent {
    let end = tokio::time::Instant::now() + Duration::from_secs(45);
    loop {
        let e = tokio::time::timeout_at(end, conn.next_event()).await.unwrap_or_else(|_| panic!("timed out waiting for {what}")).expect("the connection is open");
        if f(&e) {
            return e;
        }
        assert!(!matches!(e, ConnEvent::Closed), "closed while waiting for {what}");
    }
}

fn card_event(e: &ConnEvent, card: &str) -> Option<Arc<moss_phone_core::CardView>> {
    let ConnEvent::CardRequested { card: v } = e else { return None };
    (v.id() == card).then(|| v.clone())
}

#[tokio::test(flavor = "multi_thread")]
async fn pairs_calls_hears_and_answers_cards_then_is_revoked() {
    if !enabled() {
        return;
    }
    // A fixed loopback port, so the engine's sidecar comes back where the phone paired with it after `bounce`.
    let port = std::net::UdpSocket::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut engine = Engine::start_with(&["--bind".into(), format!("127.0.0.1:{port}")]).await;
    let storage = Arc::new(MemStorage::default());
    let core = phone(storage.clone());
    let (paired, _) = pair(&mut engine, &core, None, true).await;
    let computer = paired.expect("the pairing completed");
    assert_eq!(computer.name, "Studio");
    assert_eq!(computer.app, PhoneApp::Moss);
    // The first connection, right after the pairing, as the app makes it.
    let first = std::time::Instant::now();
    let conn = core.clone().connect(computer.id.clone(), ConnectOptions { client_name: "phone-core test".into(), areas: vec![], call_timeout_ms: 30_000 }).await.unwrap();
    until_event(&conn, "the first link after the pairing", |e| matches!(e, ConnEvent::Up)).await;
    println!("FIRST-LINK right after a pairing: up after {} ms", first.elapsed().as_millis());
    assert!(first.elapsed() < Duration::from_secs(5), "{:?}", first.elapsed());
    conn.disconnect();
    // The engine lists the phone, with the same id the phone derives from its own key.
    let me = core.identity();
    engine.ok(json!({ "cmd": "waitDevice", "device": me.device_id })).await;
    let devices = engine.ok(json!({ "cmd": "devices" })).await;
    let listed = devices["devices"].as_array().unwrap().iter().find(|d| d["id"] == json!(me.device_id)).expect("the phone is listed").clone();
    assert_eq!(listed["kind"], "phone");
    // The app the phone paired as is the engine's record of it (lane PH), fixed by the transcript the words covered.
    assert_eq!(listed["app"], "moss");
    // The pair credential is kept through the host's storage, never anywhere else.
    let pair_id = computer.pair_id.clone().unwrap();
    assert!(storage.0.lock().unwrap().contains_key(&format!("pair-key:{pair_id}")));
    assert!(storage.0.lock().unwrap().contains_key(&format!("pair-secret:{pair_id}")));

    // A card already waiting at connect comes in the pending list.
    let waiting = engine.ok(json!({ "cmd": "raiseCard", "title": "waiting at connect" })).await["cardId"].as_str().unwrap().to_string();
    let conn = core
        .clone()
        .connect(computer.id.clone(), ConnectOptions { client_name: "phone-core test".into(), areas: vec!["approvals".into(), "bots".into(), "devices".into()], call_timeout_ms: 30_000 })
        .await
        .unwrap();
    let pending = until_event(&conn, "the pending cards", |e| matches!(e, ConnEvent::PendingCards { .. })).await;
    let ConnEvent::PendingCards { cards: listed_cards } = pending else { unreachable!() };
    let waiting_view = listed_cards.iter().find(|c| c.id() == waiting).expect("the waiting card is in the pending list").clone();
    until_event(&conn, "up", |e| matches!(e, ConnEvent::Up)).await;
    assert_eq!(conn.state(), moss_phone_core::LinkState::Up);

    // Calls on the remote role's list work; one off it is refused by the engine.
    let bots: Value = serde_json::from_str(&conn.call("bot.list".into(), "{}".into()).await.expect("bot.list")).unwrap();
    assert!(bots.is_object());
    // The typed calls against the real engine: each answers, and reads what the raw call holds.
    let typed_bots = conn.bots().await.expect("bots()");
    assert_eq!(typed_bots.len(), bots["bots"].as_array().unwrap().len(), "every bot the engine lists is read");
    conn.bot_summaries().await.expect("bot_summaries()");
    let raw_sessions: Value = serde_json::from_str(&conn.call("session.list".into(), "{}".into()).await.unwrap()).unwrap();
    assert_eq!(conn.sessions().await.expect("sessions()").len(), raw_sessions["sessions"].as_array().unwrap().len());
    // Where the test engine can't answer (its agents don't run on a temp home), the typed call gives the same error the
    // raw one does; where it answers, the typed call reads it.
    for (method, typed) in [
        ("agent.backends", conn.backends(None).await.map(|v| v.len())),
        ("agent.recent", conn.recent_start().await.map(|_| 0)),
        ("models.list", conn.models(None).await.map(|v| v.models.len())),
        ("command.list", conn.commands().await.map(|v| v.len())),
    ] {
        match (conn.call(method.into(), "{}".into()).await, typed) {
            (Ok(_), Ok(_)) => {}
            (Err(CoreError::Rpc { code: a, .. }), Err(CoreError::Rpc { code: b, .. })) => assert_eq!(a, b, "{method}"),
            (raw, typed) => panic!("{method}: raw {raw:?}, typed {typed:?}"),
        }
    }
    // session.openQuestions is the engine's own door now: on a session it doesn't hold it answers "not found", never
    // "no such method" (which would send the phone to the log scan).
    match conn.call("session.openQuestions".into(), json!({ "id": "s_nowhere" }).to_string()).await {
        Ok(r) => assert!(r.contains("\"open\"")),
        Err(CoreError::Rpc { code, .. }) => assert!(code != -32601 && code != -32010, "session.openQuestions isn't served: {code}"),
        Err(e) => panic!("session.openQuestions: {e:?}"),
    }
    eprintln!("bots on the test engine: {}", typed_bots.len());
    if let Some(b) = typed_bots.first() {
        conn.conversation(b.id.clone(), None, 20).await.expect("conversation()");
        conn.history(b.main_session.clone(), None, 20).await.expect("history()");
        // The engine's own door answers (no fallback to the log): nothing is open in a bot's quiet conversation.
        let raw: Value = serde_json::from_str(&conn.call("session.openQuestions".into(), json!({ "id": b.main_session }).to_string()).await.expect("session.openQuestions")).unwrap();
        assert_eq!(raw["open"], json!([]));
        assert!(conn.open_questions(b.main_session.clone()).await.expect("open_questions()").is_empty());
        assert!(conn.pending_question(b.main_session.clone()).await.expect("pending_question()").is_none());
        // The person's icon for a session: set through the typed call, read back by the engine's own views, then cleared.
        conn.set_session_icon(b.main_session.clone(), Some("rocket".into())).await.expect("set_session_icon()");
        let got: Value = serde_json::from_str(&conn.call("session.get".into(), json!({ "id": b.main_session }).to_string()).await.expect("session.get")).unwrap();
        assert_eq!(got["session"]["icon"], json!("rocket"));
        if let Some(row) = conn.sessions().await.expect("sessions()").into_iter().find(|r| r.id == b.main_session) {
            assert_eq!(row.icon.as_deref(), Some("rocket"));
        }
        conn.set_session_icon(b.main_session.clone(), None).await.expect("set_session_icon(None)");
        let got: Value = serde_json::from_str(&conn.call("session.get".into(), json!({ "id": b.main_session }).to_string()).await.expect("session.get")).unwrap();
        assert!(got["session"].get("icon").is_none());
    }
    match conn.call("plugin.install".into(), "{}".into()).await {
        Err(CoreError::Rpc { .. }) => {}
        other => panic!("a call off the remote list should be refused: {other:?}"),
    }

    // Only the listed settings go over the phone link. The app reads the
    // resulting record on its independent connection and sees its event.
    let look = engine.ok(json!({ "cmd": "makeLookBot" })).await;
    let bot_id = look["id"].as_str().expect("a bot id");
    let setting = |trait_name: &str| format!("bot:{bot_id}.{trait_name}");
    let text = |s: &str| moss_phone_core::engine::SettingValue::Text { value: s.to_string() };
    for (field, choice) in [("shape", "tile"), ("eyes", "calm"), ("temper", "slow"), ("material", "glow"), ("color", "coral")] {
        let saved = conn.settings_set("Studio".into(), setting(field), text(choice), false).await.unwrap();
        assert_eq!(saved.value, Some(text(choice)));
        assert!(conn.settings_set("Studio".into(), setting(field), text("unknown"), false).await.is_err());
    }
    let desktop = engine.ok(json!({ "cmd": "desktopLook", "bot": bot_id })).await;
    assert_eq!(desktop["color"], "coral");
    assert_eq!(desktop["shape"], "tile");
    assert_eq!(desktop["eyes"], "calm");
    assert_eq!(desktop["temper"], "slow");
    assert_eq!(desktop["material"], "glow");
    assert_eq!(desktop["seed"], look["seed"]);
    assert!(conn.settings_set("Studio".into(), setting("seed"), text("1"), false).await.is_err());

    // A card raised now arrives as an event; the phone answers it and the engine takes the signature.
    let card_id = engine.ok(json!({ "cmd": "raiseCard" })).await["cardId"].as_str().unwrap().to_string();
    let heard = until_event(&conn, "the card_requested event", |e| card_event(e, &card_id).is_some()).await;
    let card_view = card_event(&heard, &card_id).unwrap();
    let card: Value = serde_json::from_str(&card_view.card_json()).unwrap();
    assert_eq!(cards::card_hash(&card).unwrap(), card["hash"].as_str().unwrap(), "the phone rebuilds the engine's hash");
    // The person answers the card as it was displayed: no fetch between the tap and the signature.
    let answered = conn.answer_card(card_view.clone(), "approve".into(), vec![]).await.unwrap();
    assert_eq!(answered, moss_phone_core::AnswerOutcome { accepted: true, computers_reason: None });
    let decision = engine.ok(json!({ "cmd": "decision", "cardId": card_id })).await;
    assert_eq!(decision["allowed"], true);
    assert_eq!(decision["by"], "card");

    // Refusals. Answered, the card is no longer pending: the core refuses a second answer itself.
    assert!(!card_view.pending());
    assert!(matches!(conn.answer_card(card_view.clone(), "approve".into(), vec![]).await, Err(CoreError::Refused { .. })));
    // Resolved, the card reads as such when fetched again.
    let resolved = conn.fetch_card(card_id.clone()).await.unwrap();
    assert!(!resolved.pending());
    // (A CardView is the core's own object: app code can't make one with other content, so a changed or swapped card
    // can't be handed back; tests/hostile.rs holds what a hostile computer can do.)

    let answer_key = {
        let seed = storage.0.lock().unwrap().get("answer-key").unwrap().clone();
        Ed25519Key::from_seed_slice(&seed).unwrap()
    };
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let forged_for = |id: &str, sig: &str, hash: &str| {
        json!({ "id": id, "hash": hash, "option": "approve", "proof": { "via": "device", "device": me.device_id, "at": at, "signature": sig } }).to_string()
    };
    // A replayed answer, signed properly and sent anyway: the engine refuses it too.
    let replay_sig = bytes::b64(&answer_key.sign(cards::card_answer_signing_input(&card_id, &card_view.hash(), "approve", at, &[]).as_bytes()));
    let r: Value = serde_json::from_str(&conn.call("card.answer".into(), forged_for(&card_id, &replay_sig, &card_view.hash())).await.unwrap()).unwrap();
    assert_eq!(r["accepted"], false, "the engine refuses a replay: {r}");

    // The waiting card: an answer signed for one card is no proof for another, nor for another hash.
    let view = conn.fetch_card(waiting.clone()).await.unwrap();
    assert!(view.pending());
    assert_eq!(view, waiting_view);
    let signed_for_other = bytes::b64(&answer_key.sign(cards::card_answer_signing_input(&card_id, &view.hash(), "approve", at, &[]).as_bytes()));
    let forged = |sig: &str, hash: &str| forged_for(&waiting, sig, hash);
    let r: Value = serde_json::from_str(&conn.call("card.answer".into(), forged(&signed_for_other, &view.hash())).await.unwrap()).unwrap();
    assert_eq!(r["accepted"], false, "another card's signature is refused: {r}");
    let wrong_hash = "0".repeat(64);
    let signed_wrong = bytes::b64(&answer_key.sign(cards::card_answer_signing_input(&waiting, &wrong_hash, "approve", at, &[]).as_bytes()));
    let r: Value = serde_json::from_str(&conn.call("card.answer".into(), forged(&signed_wrong, &wrong_hash)).await.unwrap()).unwrap();
    assert_eq!(r["accepted"], false, "an answer for a changed card is refused: {r}");
    // And the honest deny is taken.
    assert!(conn.answer_card(waiting_view.clone(), "deny".into(), vec![]).await.unwrap().accepted);
    assert_eq!(engine.ok(json!({ "cmd": "decision", "cardId": waiting })).await["allowed"], false);

    // The link is lost (the engine's sidecar dies and comes back): the phone sees it go down, dials back by itself, and
    // after the hello, the subscription and the pending list again, calls work.
    engine.ok(json!({ "cmd": "bounce" })).await;
    until_event(&conn, "the link down", |e| matches!(e, ConnEvent::Down { .. })).await;
    until_event(&conn, "the pending cards again", |e| matches!(e, ConnEvent::PendingCards { .. })).await;
    until_event(&conn, "up again", |e| matches!(e, ConnEvent::Up)).await;
    assert_eq!(conn.state(), moss_phone_core::LinkState::Up);
    conn.call("bot.list".into(), "{}".into()).await.expect("a call after the reconnect");

    // Revoked on the computer: the link is cut and the phone stops dialling.
    engine.ok(json!({ "cmd": "revoke", "device": me.device_id })).await;
    until_event(&conn, "revoked", |e| matches!(e, ConnEvent::Revoked)).await;
    assert_eq!(conn.state(), moss_phone_core::LinkState::Revoked);
    assert!(matches!(conn.call("bot.list".into(), "{}".into()).await, Err(_)));
    assert!(conn.settings_set("Studio".into(), setting("color"), text("mint"), false).await.is_err());
    conn.disconnect();
    // Forgetting the computer deletes every item its pairing kept (the group key's item named by a hash of the id).
    assert!(storage.0.lock().unwrap().keys().any(|k| k.starts_with("group-key:") && k.len() == "group-key:".len() + 32));
    core.forget_computer(computer.id.clone()).unwrap();
    let left: Vec<String> = storage.0.lock().unwrap().keys().cloned().collect();
    assert!(left.iter().all(|k| k == "device-key" || k == "answer-key" || k == "computers"), "left behind: {left:?}");
    core.shutdown().await;
    engine.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_apps_have_independent_links_and_one_removal_on_each_computer() {
    if !enabled() { return; }
    let mut first = Engine::start().await;
    let mut second = Engine::start().await;
    // Each app has a separate private host slot for each computer, as in the two platform clients.
    for engine in [&mut first, &mut second] {
        let moss = phone(Arc::new(MemStorage::default()));
        let code = phone(Arc::new(MemStorage::default()));
        let shared = Arc::new(MemStorage::default());
        let host = pair(engine, &moss, None, true).await.0.unwrap();
        moss.share_phone_pairing(host.id.clone(), shared.clone()).unwrap();
        let other_store = Arc::new(MemStorage::default());
        assert!(code.clone().join_phone_pairing(host.id.clone(), PhoneApp::Code, other_store).await.is_err());
        assert!(code.clone().join_phone_pairing(host.id.clone(), PhoneApp::Moss, shared.clone()).await.is_err());
        let before = engine.ok(json!({ "cmd": "devices" })).await;
        assert_eq!(before["devices"].as_array().unwrap().iter().find(|d| d["kind"] == "phone").unwrap()["apps"], json!(["moss"]));
        let attached = code.clone().join_phone_pairing(host.id.clone(), PhoneApp::Code, shared.clone()).await.unwrap();
        assert_eq!(attached.id, host.id);
        assert_ne!(attached.pair_id, host.pair_id);
        assert_ne!(code.identity().device_id, moss.identity().device_id);
        assert_ne!(code.identity().answer_key, moss.identity().answer_key);
        assert!(shared.0.lock().unwrap().is_empty());
        assert_eq!(engine.ok(json!({ "cmd": "addCards" })).await, json!(0));
        let opts = || ConnectOptions { client_name: "phone apps".into(), areas: vec!["devices".into()], call_timeout_ms: 30_000 };
        let a = moss.clone().connect(host.id.clone(), opts()).await.unwrap();
        let b = code.clone().connect(host.id.clone(), opts()).await.unwrap();
        for link in [&a, &b] {
            until_event(link, "both apps connected", |e| matches!(e, ConnEvent::Up)).await;
        }
        for link in [&a, &b] {
            let devices: Value = serde_json::from_str(&link.call("device.list".into(), "{}".into()).await.unwrap()).unwrap();
            let phones: Vec<_> = devices["devices"].as_array().unwrap().iter().filter(|d| d["kind"] == "phone").collect();
            assert_eq!(phones.len(), 1);
            assert_eq!(phones[0]["apps"], json!(["moss", "code"]));
            assert_eq!(phones[0]["online"], true);
            // The one environment there is, by its own word and the statements it hands over.
            let group = link.read_environments().await.expect("the environments");
            assert_eq!(group.environments.iter().map(|e| e.id.clone()).collect::<Vec<_>>(), [host.id.clone()]);
            assert!(group.added.is_empty() && group.gone.is_empty() && !group.self_out);
        }
        // The other app's entry is broken (its store is new): with an introduction that names its key it is paired again, in that one's place, and the
        // link of the app that introduced it goes on.
        let was = code.identity().device_id;
        assert_eq!(a.read_environments().await.unwrap().other_app.as_ref(), Some(&was));
        assert_eq!(b.read_environments().await.unwrap().other_app, Some(moss.identity().device_id));
        moss.share_phone_pairing_again(host.id.clone(), was.clone(), shared.clone()).unwrap();
        let left = shared.0.lock().unwrap().clone();
        moss.share_phone_pairing_again(host.id.clone(), was.clone(), shared.clone()).unwrap();
        assert_eq!(*shared.0.lock().unwrap(), left, "one that stands is left as it is");
        let anew = phone(Arc::new(MemStorage::default()));
        let again = anew.clone().join_phone_pairing(host.id.clone(), PhoneApp::Code, shared.clone()).await.unwrap();
        assert_eq!((&again.id, shared.0.lock().unwrap().is_empty()), (&host.id, true));
        until_event(&b, "the earlier key's link ended", |e| matches!(e, ConnEvent::Revoked)).await;
        assert_eq!(a.read_environments().await.unwrap().other_app, Some(anew.identity().device_id));
        // Used once, it is worth nothing.
        *shared.0.lock().unwrap() = left;
        assert!(phone(Arc::new(MemStorage::default())).join_phone_pairing(host.id.clone(), PhoneApp::Code, shared.clone()).await.is_err());
        let devices = engine.ok(json!({ "cmd": "devices" })).await;
        let phones: Vec<_> = devices["devices"].as_array().unwrap().iter().filter(|d| d["kind"] == "phone").collect();
        assert_eq!((phones.len(), &phones[0]["apps"]), (1, &json!(["moss", "code"])));
        code.shutdown().await;
        let code = anew;
        let b = code.clone().connect(host.id.clone(), opts()).await.unwrap();
        until_event(&b, "the app paired again is connected", |e| matches!(e, ConnEvent::Up)).await;
        engine.ok(json!({ "cmd": "revoke", "device": moss.identity().device_id })).await;
        for link in [&a, &b] {
            until_event(link, "both apps revoked", |e| matches!(e, ConnEvent::Revoked)).await;
            assert!(link.call("device.list".into(), "{}".into()).await.is_err());
            link.disconnect();
        }
        moss.shutdown().await;
        code.shutdown().await;
    }
    first.stop().await;
    second.stop().await;
}

/// The same test also runs with the phone library from before the optional transcript fields were added, which knows none of these kinds: what
/// each one is called is read here from how it prints.
#[tokio::test(flavor = "multi_thread")]
async fn code_follows_task_endings_and_compaction() {
    use moss_phone_core::engine::ItemKind;
    if !enabled() {
        return;
    }
    let mut engine = Engine::start().await;
    let core = phone(Arc::new(MemStorage::default()));
    let (paired, _) = pair_app(&mut engine, &core, None, true, false, PhoneApp::Code).await;
    let computer = paired.expect("the Code phone paired");
    assert_eq!(computer.app, PhoneApp::Code);
    let conn = core.clone().connect(computer.id, ConnectOptions { client_name: "Code phone".into(), areas: vec![], call_timeout_ms: 30_000 }).await.unwrap();
    until_event(&conn, "up", |e| matches!(e, ConnEvent::Up)).await;
    let session = engine.ok(json!({ "cmd": "openCoding" })).await["id"].as_str().unwrap().to_string();
    conn.attach(session.clone(), None).await.unwrap();
    conn.send_message(session.clone(), "Prepare the packing list".into(), "m-pack".into(), vec![], vec![]).await.unwrap();
    engine.ok(json!({ "cmd": "packingList", "session": session })).await;
    let mut live = Vec::new();
    until_event(&conn, "the end of the packing turn", |event| {
        let ConnEvent::SessionEvent { item } = event else { return false };
        if item.session != session {
            return false;
        }
        live.push(item.clone());
        matches!(&item.kind, ItemKind::TurnEnded { reason } if reason == "end_turn")
    }).await;
    // Every row keeps its place, also one the phone doesn't know. There is still an answer after them, and the next request can use this link.
    let older = env!("CARGO_MANIFEST_DIR").ends_with("1394");
    let quiet: Vec<String> = live.iter().map(|i| format!("{:?}", i.kind))
        .filter(|k| ["continuity_warning", "bg_task_exited", "provider_retry", "ConnectionProblem", "TaskEnded", "Compacted", "Retrying"].iter().any(|n| k.contains(n))).collect();
    let unknown = |kind: &str| format!("Other {{ kind: {kind:?} }}");
    assert_eq!(quiet, if older {
        ["continuity_warning", "bg_task_exited", "continuity_warning", "provider_retry", "bg_task_exited", "continuity_warning"].map(unknown).to_vec()
    } else {
        vec![
            "Compacted { tokens: None }".to_string(), unknown("bg_task_exited"), "ConnectionProblem".into(), "Retrying { attempt: 3, most: 8, wait_ms: 1200 }".into(),
            "TaskEnded { task: Some(\"baskets\"), title: \"Weigh the baskets\", end: Failed }".into(), "Compacted { tokens: Some(317842) }".into(),
        ]
    });
    assert!(live.iter().any(|i| matches!(&i.kind, ItemKind::Assistant { text, .. } if text == "The packing list is ready.")));
    conn.detach(session.clone()).await.unwrap();
    let page = conn.history(session.clone(), None, 50).await.unwrap();
    live.retain(|i| { let kind = format!("{:?}", i.kind); !kind.contains("provider_retry") && !kind.starts_with("Retrying") });
    assert_eq!(page.items, live);
    conn.attach(session.clone(), Some(page.items.last().unwrap().seq)).await.unwrap();
    conn.send_message(session.clone(), "Save the last basket".into(), "m-save".into(), vec![], vec![]).await.unwrap();
    let received = engine.ok(json!({ "cmd": "agentGot", "session": session, "turns": 2 })).await;
    assert_eq!(received[1], "Save the last basket");
    conn.disconnect();
    engine.stop().await;
    println!("Code phone followed the turn, read it back and sent again");
}

/// The two presses that change what an agent gets: a message that waits taken back, and one sent now.
#[tokio::test(flavor = "multi_thread")]
async fn a_message_that_waits_is_taken_back_and_another_is_sent_now() {
    if !enabled() {
        return;
    }
    let mut engine = Engine::start().await;
    let core = phone(Arc::new(MemStorage::default()));
    let (paired, _) = pair(&mut engine, &core, None, true).await;
    let computer = paired.expect("the pairing completed");
    let conn = core.clone().connect(computer.id.clone(), ConnectOptions { client_name: "phone-core test".into(), areas: vec![], call_timeout_ms: 30_000 }).await.unwrap();
    until_event(&conn, "up", |e| matches!(e, ConnEvent::Up)).await;
    let session = engine.ok(json!({ "cmd": "openCoding" })).await["id"].as_str().unwrap().to_string();
    let waiting = || async {
        let offers: Value = serde_json::from_str(&conn.call("session.offers".into(), json!({ "id": session }).to_string()).await.expect("session.offers")).unwrap();
        offers["waiting"].as_array().unwrap().iter().map(|w| (w["seq"].as_u64().unwrap(), w["text"].as_str().unwrap().to_string())).collect::<Vec<_>>()
    };

    conn.send_message(session.clone(), "Start on the parser".into(), "m-start".into(), vec![], vec![]).await.expect("the first message");
    engine.ok(json!({ "cmd": "agentGot", "session": session, "turns": 1 })).await;
    let first = conn.send_waiting_message(session.clone(), "Drop the old tests".into(), "m-first".into(), vec![], vec![]).await.expect("a waiting message");
    let second = conn.send_waiting_message(session.clone(), "Then write the notes".into(), "m-second".into(), vec![], vec![]).await.expect("another");
    assert_eq!(waiting().await, vec![(first, "Drop the old tests".to_string()), (second, "Then write the notes".to_string())]);

    let back: Value = serde_json::from_str(&conn.call("session.takeBack".into(), json!({ "id": session, "seq": first }).to_string()).await.expect("session.takeBack")).unwrap();
    assert_eq!(back["text"], "Drop the old tests");
    assert_eq!(waiting().await, vec![(second, "Then write the notes".to_string())]);
    conn.call("session.sendWaiting".into(), json!({ "id": session, "seq": second }).to_string()).await.expect("session.sendWaiting");

    // The agent's next turn is the one sent now; what was taken back never reaches it.
    let got = engine.ok(json!({ "cmd": "agentGot", "session": session, "turns": 2 })).await;
    assert_eq!(got, json!(["Start on the parser", "Then write the notes"]));
    assert!(waiting().await.is_empty());
    assert!(matches!(conn.call("session.takeBack".into(), json!({ "id": session, "seq": second }).to_string()).await, Err(CoreError::Rpc { .. })), "it isn't waiting any more");
    conn.disconnect();
    engine.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn refusals_at_pairing() {
    if !enabled() {
        return;
    }
    let mut engine = Engine::start().await;

    // The computer's person reads different words: both refuse, and nothing is added or kept.
    let storage = Arc::new(MemStorage::default());
    let core = phone(storage.clone());
    let (r, shown) = pair(&mut engine, &core, Some(vec!["acid".into(), "acid".into(), "acid".into(), "acid".into()]), true).await;
    assert_ne!(shown, vec!["acid"; 4]);
    assert!(matches!(r, Err(CoreError::Refused { .. })), "wrong words: {r:?}");
    assert!(core.paired_computers().unwrap().is_empty());
    assert!(!storage.0.lock().unwrap().keys().any(|k| k.starts_with("pair-")));
    // Whether the engine withdrew that pairing's add card (an engine finding when it didn't; not the phone's to judge).
    tokio::time::sleep(Duration::from_millis(500)).await;
    eprintln!("[phone-core test] add cards pending after a wrong-words pairing: {}", engine.ok(json!({ "cmd": "addCards" })).await);

    // The computer's person denies the sealed card.
    let core = phone(Arc::new(MemStorage::default()));
    let (r, _) = pair(&mut engine, &core, None, false).await;
    assert!(matches!(r, Err(CoreError::Refused { .. })), "denied card: {r:?}");
    assert!(core.paired_computers().unwrap().is_empty());

    // The phone's person says the words differ: the computer's pairing fails and adds nothing.
    let core = phone(Arc::new(MemStorage::default()));
    let begun = engine.ok(json!({ "cmd": "begin" })).await;
    let pairing = core.clone().begin_pairing(begun["qr"].as_str().unwrap().into(), PhoneApp::Code).await.unwrap();
    pairing.reject().await;
    let confirmed = engine.ok(json!({ "cmd": "confirm", "pairingId": begun["pairingId"], "words": pairing.words(), "approve": true })).await;
    let devices = engine.ok(json!({ "cmd": "devices" })).await;
    assert!(!devices.to_string().contains(&core.identity().device_id), "after the phone's no, nothing is added ({confirmed})");

    // A QR that isn't one, and one with its secret changed: refused before or at the computer's door.
    assert!(matches!(core.clone().begin_pairing("clover-pair:1:AAAA".into(), PhoneApp::Moss).await, Err(CoreError::Invalid { .. })));
    let begun = engine.ok(json!({ "cmd": "begin" })).await;
    let qr = begun["qr"].as_str().unwrap();
    let body = bytes::from_b64url(&qr["clover-pair:1:".len()..]).unwrap();
    let mut v = moss_phone_core::cbor::decode(&body).unwrap();
    if let moss_phone_core::cbor::Cbor::Array(a) = &mut v {
        a[1] = moss_phone_core::cbor::Cbor::Bytes(vec![7u8; 32]);
    }
    let bad = format!("clover-pair:1:{}", bytes::b64url(&moss_phone_core::cbor::encode(&v)));
    assert!(matches!(core.clone().begin_pairing(bad, PhoneApp::Moss).await, Err(CoreError::Refused { .. })));
    engine.stop().await;
}

/// Starts a pairing up to its words with the phone's part sent and the computer's add card up, unanswered.
async fn waiting_for_the_card(engine: &mut Engine, core: &Arc<PhoneCore>) -> (String, Arc<moss_phone_core::pairing::Pairing>, tokio::task::JoinHandle<Result<moss_phone_core::PairedComputer, CoreError>>) {
    let begun = engine.ok(json!({ "cmd": "begin" })).await;
    let id = begun["pairingId"].as_str().unwrap().to_string();
    let pairing = core.clone().begin_pairing(begun["qr"].as_str().unwrap().into(), PhoneApp::Moss).await.expect("the phone reached the words");
    engine.ok(json!({ "cmd": "words", "pairingId": id })).await;
    let joining = pairing.clone();
    let side = tokio::spawn(async move { joining.confirm().await });
    (id, pairing, side)
}

/// Whether the computer lists the phone, once what it was doing is over: asked until two answers a moment apart agree.
async fn lists(engine: &mut Engine, id: &str) -> bool {
    let mut last = None;
    loop {
        let now = engine.ok(json!({ "cmd": "devices" })).await.to_string().contains(id);
        if last == Some(now) {
            return now;
        }
        last = Some(now);
        tokio::time::sleep(Duration::from_millis(700)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_pairing_stopped_on_the_phone_while_the_computer_asks() {
    if !enabled() {
        return;
    }
    let mut engine = Engine::start().await;

    // Before the card is answered: it is withdrawn, and neither side has the other.
    let storage = Arc::new(MemStorage::default());
    let core = phone(storage.clone());
    let (_, pairing, side) = waiting_for_the_card(&mut engine, &core).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(engine.ok(json!({ "cmd": "addCards" })).await, json!(1));
    pairing.reject().await;
    let ended = tokio::time::timeout(Duration::from_secs(10), side).await.expect("the wait ends").unwrap();
    assert!(matches!(ended, Err(CoreError::Closed { .. })), "{ended:?}");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(engine.ok(json!({ "cmd": "addCards" })).await, json!(0), "the card is withdrawn");
    assert!(!lists(&mut engine, &core.identity().device_id).await);
    assert!(core.paired_computers().unwrap().is_empty());
    assert!(!storage.0.lock().unwrap().keys().any(|k| k.starts_with("pair-") || k.starts_with("group-key")));

    // At the same moment as the yes there: whichever came first, both sides say the same.
    for after in [0u64, 2, 5, 10, 20, 40, 80] {
        let storage = Arc::new(MemStorage::default());
        let core = phone(storage.clone());
        let (id, pairing, side) = waiting_for_the_card(&mut engine, &core).await;
        let words = pairing.words();
        let stop = async {
            tokio::time::sleep(Duration::from_millis(after)).await;
            pairing.reject().await;
        };
        // The computer's own answer may be that the pairing is over: that is one of the two outcomes.
        let _ = tokio::join!(engine.cmd(json!({ "cmd": "confirm", "pairingId": id, "words": words, "approve": true })), stop);
        let ended = tokio::time::timeout(Duration::from_secs(15), side).await.expect("the wait ends").unwrap();
        let listed = lists(&mut engine, &core.identity().device_id).await;
        println!("stopped {after} ms after the yes: paired on the phone {}, on the computer {listed}", ended.is_ok());
        assert_eq!(ended.is_ok(), listed, "stopped {after} ms after the yes: {ended:?}");
        assert_eq!(core.paired_computers().unwrap().len(), usize::from(listed));
        if !listed {
            assert!(!storage.0.lock().unwrap().keys().any(|k| k.starts_with("pair-")));
        }
    }
    engine.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn unpaired_the_phone_pairs_the_same_computer_again_as_a_new_device() {
    if !enabled() {
        return;
    }
    let mut engine = Engine::start().await;
    let storage = Arc::new(MemStorage::default());
    let core = phone(storage.clone());
    let first = pair(&mut engine, &core, None, true).await.0.expect("the first pairing");
    let old = core.identity();
    engine.ok(json!({ "cmd": "waitDevice", "device": old.device_id })).await;
    let old_seeds: Vec<Vec<u8>> = ["device-key", "answer-key"].iter().map(|k| storage.0.lock().unwrap()[*k].clone()).collect();
    // While a pairing with another computer shows its words, the last computer can't be forgotten (the pairing would
    // complete under keys replaced by it); once that pairing is rejected, it can.
    let mut other = Engine::start().await;
    let begun = other.ok(json!({ "cmd": "begin" })).await;
    let open = core.clone().begin_pairing(begun["qr"].as_str().unwrap().into(), PhoneApp::Moss).await.expect("a pairing with another computer shows its words");
    assert!(matches!(core.forget_computer(first.id.clone()), Err(CoreError::Refused { .. })), "refused while a pairing is open");
    assert_eq!(core.paired_computers().unwrap().len(), 1, "nothing was forgotten");
    assert_eq!(core.identity().device_id, old.device_id);
    open.reject().await;
    drop(open);
    other.stop().await;
    // Unpaired on the phone: nothing of that pairing stays, its identity included.
    core.forget_computer(first.id.clone()).unwrap();
    assert!(storage.0.lock().unwrap().iter().all(|(_, v)| !old_seeds.contains(v)), "an old seed is still in the store");
    // Pairing the same computer again succeeds, as a new device.
    let again = pair(&mut engine, &core, None, true).await.0.expect("the pairing after an unpair");
    assert_eq!(again.id, first.id);
    let new = core.identity();
    assert_ne!(new.device_id, old.device_id);
    engine.ok(json!({ "cmd": "waitDevice", "device": new.device_id })).await;
    // And the new pairing works: it connects and calls.
    let conn = core.clone().connect(again.id.clone(), ConnectOptions { client_name: "re-paired".into(), areas: vec![], call_timeout_ms: 30_000 }).await.unwrap();
    until_event(&conn, "up", |e| matches!(e, ConnEvent::Up)).await;
    conn.call("bot.list".into(), "{}".into()).await.expect("bot.list after re-pairing");
    let group = conn.read_environments().await.expect("the environments after re-pairing");
    assert!(group.gone.is_empty() && !group.self_out, "{group:?}");
    assert_eq!(core.paired_computers().unwrap().len(), 1);
    conn.disconnect();
    engine.stop().await;
}

/// Two environments pair: `joiner` with the code `host` shows, and the person confirms the words on `host`.
async fn pair_engines(host: &mut Engine, joiner: &mut Engine) {
    let begun = host.ok(json!({ "cmd": "begin" })).await;
    joiner.ok(json!({ "cmd": "join", "qr": begun["qr"] })).await;
    let words = host.ok(json!({ "cmd": "words", "pairingId": begun["pairingId"] })).await;
    let r = host.ok(json!({ "cmd": "confirm", "pairingId": begun["pairingId"], "words": words })).await;
    assert!(r["refused"].is_null(), "{r}");
}

/// This environment's own id, as its list says it.
async fn own_id(engine: &mut Engine) -> String {
    let list = engine.ok(json!({ "cmd": "devices" })).await;
    list["devices"].as_array().unwrap().iter().find(|d| d["isThis"] == json!(true)).expect("itself in its list")["id"].as_str().unwrap().to_string()
}

/// Asks the environment for the person's others until `f` holds of what came in and what is out.
async fn until_group(conn: &Connection, what: &str, mut f: impl FnMut(&moss_phone_core::GroupChange) -> bool) -> moss_phone_core::GroupChange {
    let end = tokio::time::Instant::now() + Duration::from_secs(45);
    loop {
        let g = conn.read_environments().await.expect("the environments");
        if f(&g) {
            return g;
        }
        assert!(tokio::time::Instant::now() < end, "timed out waiting for {what}: {g:?}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// The person's devices are one group, over real engines and the real phone core.
#[tokio::test(flavor = "multi_thread")]
async fn a_phone_paired_with_one_environment_has_them_all_and_a_removed_device_is_out_everywhere_until_it_is_paired_with_a_new_key() {
    if !enabled() {
        return;
    }
    let named = |n: &str| ["--name".to_string(), n.to_string()];
    let mut studio = Engine::start_with(&named("Studio")).await;
    let mut laptop = Engine::start_with(&named("Laptop")).await;
    let mut server = Engine::start_with(&named("Server")).await;
    let (laptop_id, mut server_id) = (own_id(&mut laptop).await, own_id(&mut server).await);
    pair_engines(&mut studio, &mut laptop).await;
    pair_engines(&mut studio, &mut server).await;
    laptop.ok(json!({ "cmd": "waitDevice", "device": server_id })).await;

    let core = phone(Arc::new(MemStorage::default()));
    let first = pair(&mut studio, &core, None, true).await.0.expect("the pairing with Studio");
    let me = core.identity().device_id;
    let opts = || ConnectOptions { client_name: "one group".into(), areas: vec!["devices".into()], call_timeout_ms: 30_000 };
    let at_studio = core.clone().connect(first.id.clone(), opts()).await.unwrap();
    until_event(&at_studio, "Studio", |e| matches!(e, ConnEvent::Up)).await;
    let has = |g: &moss_phone_core::GroupChange, id: &str| g.environments.iter().any(|e| e.id == id);

    // Laptop and Server are the phone's too, with no pairing of their own; it links with them, and they list it.
    until_group(&at_studio, "all three", |g| has(g, &laptop_id) && has(g, &server_id)).await;
    for e in [&mut laptop, &mut server] {
        e.ok(json!({ "cmd": "waitDevice", "device": me })).await;
    }
    let at_laptop = core.clone().connect(laptop_id.clone(), opts()).await.unwrap();
    until_event(&at_laptop, "Laptop, never paired with this phone", |e| matches!(e, ConnEvent::Up)).await;
    at_laptop.call("bot.list".into(), "{}".into()).await.expect("a call to Laptop");
    let at_server = core.clone().connect(server_id.clone(), opts()).await.unwrap();
    until_event(&at_server, "Server, never paired with this phone", |e| matches!(e, ConnEvent::Up)).await;

    // Server, removed on Studio, is out on Laptop and on the phone, and stays out however often it is asked.
    studio.ok(json!({ "cmd": "revoke", "device": server_id })).await;
    laptop.ok(json!({ "cmd": "waitNoDevice", "device": server_id })).await;
    until_group(&at_laptop, "Server out", |g| !has(g, &server_id)).await;
    for conn in [&at_studio, &at_laptop] {
        assert!(!has(&conn.read_environments().await.unwrap(), &server_id));
    }
    assert!(!core.paired_computers().unwrap().iter().any(|c| c.id == server_id));
    assert!(core.clone().connect(server_id.clone(), opts()).await.is_err(), "the phone links with it no more");
    at_server.disconnect();

    // A removed computer starts again with a new key. Paired with Laptop this time, it is back for all of them, under its new id.
    server.ok(json!({ "cmd": "waitNoDevice", "device": me })).await;
    server.stop().await;
    let mut server = Engine::start_with(&named("Server")).await;
    let old_server = std::mem::replace(&mut server_id, own_id(&mut server).await);
    assert_ne!(server_id, old_server);
    pair_engines(&mut laptop, &mut server).await;
    studio.ok(json!({ "cmd": "waitDevice", "device": server_id })).await;
    // Studio says where it is once it is linked with it itself: the phone dials it from there on.
    until_group(&at_studio, "Server back, and where it is", |g| g.environments.iter().any(|e| e.id == server_id && !e.addrs.is_empty())).await;
    server.ok(json!({ "cmd": "waitDevice", "device": me })).await;
    let at_server = core.clone().connect(server_id.clone(), opts()).await.unwrap();
    until_event(&at_server, "Server again", |e| matches!(e, ConnEvent::Up)).await;

    // The phone, removed on Laptop, is out on the one it was paired with too; paired with a new key, it has them all again.
    laptop.ok(json!({ "cmd": "revoke", "device": me })).await;
    studio.ok(json!({ "cmd": "waitNoDevice", "device": me })).await;
    until_event(&at_studio, "out on Studio", |e| matches!(e, ConnEvent::Revoked)).await;
    assert!(at_studio.call("bot.list".into(), "{}".into()).await.is_err());
    for conn in [&at_studio, &at_laptop, &at_server] {
        conn.disconnect();
    }
    old_key_refused(&mut laptop, &core).await;
    unpair_all(&core);
    assert_ne!(core.identity().device_id, me);
    let again = pair(&mut laptop, &core, None, true).await.0.expect("paired with a new key, with Laptop");
    let at_laptop = core.clone().connect(again.id.clone(), opts()).await.unwrap();
    until_event(&at_laptop, "Laptop after the new pairing", |e| matches!(e, ConnEvent::Up)).await;
    studio.ok(json!({ "cmd": "waitDevice", "device": core.identity().device_id })).await;
    until_group(&at_laptop, "all three again", |g| has(g, &first.id) && has(g, &server_id)).await;
    at_laptop.disconnect();
    core.shutdown().await;
    studio.stop().await;
    laptop.stop().await;
    server.stop().await;
}

/// The phone comes to pair with the key it was removed with: it is refused before any words.
async fn old_key_refused(engine: &mut Engine, core: &Arc<PhoneCore>) {
    let begun = engine.ok(json!({ "cmd": "begin" })).await;
    let e = core.clone().begin_pairing(begun["qr"].as_str().unwrap().into(), PhoneApp::Moss).await.expect_err("a removed key");
    assert!(matches!(e, CoreError::Refused { .. }), "{e:?}");
}

/// The person unpairs every environment on the phone: its next pairing is with new keys.
fn unpair_all(core: &Arc<PhoneCore>) {
    for c in core.paired_computers().unwrap() {
        core.forget_computer(c.id).unwrap();
    }
}

/// The environment's entry of a device: its id, and when it was added.
async fn entry_of(engine: &mut Engine, id: &str) -> Option<(String, serde_json::Value)> {
    let list = engine.ok(json!({ "cmd": "devices" })).await;
    list["devices"].as_array().unwrap().iter().find(|d| d["id"] == json!(id)).map(|d| (id.to_string(), d["addedAt"].clone()))
}

/// Paired again with the key it has, while that one is still in: the same entry, on all of the person's environments, and a link by the new pairing.
#[tokio::test(flavor = "multi_thread")]
async fn a_phone_paired_again_keeps_its_key_and_its_entry() {
    if !enabled() {
        return;
    }
    let named = |n: &str| ["--name".to_string(), n.to_string()];
    let mut studio = Engine::start_with(&named("Studio")).await;
    let mut laptop = Engine::start_with(&named("Laptop")).await;
    pair_engines(&mut studio, &mut laptop).await;
    let core = phone(Arc::new(MemStorage::default()));
    let me = core.identity().device_id;
    let first = pair(&mut studio, &core, None, true).await.0.expect("the first pairing");
    laptop.ok(json!({ "cmd": "waitDevice", "device": me })).await;
    let before = (entry_of(&mut studio, &me).await.expect("listed"), entry_of(&mut laptop, &me).await.expect("listed"));
    assert!(before.0 .1.is_number(), "{before:?}");

    // The person says no to the second pairing: the first one is whole.
    assert!(pair_by(&mut studio, &core, None, false, true).await.0.is_err());
    assert_eq!(core.paired_computers().unwrap().iter().map(|c| (c.id.clone(), c.pair_id.clone())).collect::<Vec<_>>(), [(first.id.clone(), first.pair_id.clone())]);

    let again = pair_by(&mut studio, &core, None, true, true).await.0.expect("paired again");
    assert_eq!((again.id.clone(), core.identity().device_id), (first.id.clone(), me.clone()));
    assert_ne!(again.pair_id, first.pair_id, "the pairing's own secrets are new");
    let conn = core.clone().connect(again.id, ConnectOptions { client_name: "paired again".into(), areas: vec!["devices".into()], call_timeout_ms: 30_000 }).await.unwrap();
    until_event(&conn, "Studio", |e| matches!(e, ConnEvent::Up)).await;
    conn.call("bot.list".into(), "{}".into()).await.expect("a call to Studio");
    assert_eq!((entry_of(&mut studio, &me).await.unwrap(), entry_of(&mut laptop, &me).await.unwrap()), before);
    conn.disconnect();

    // Removed, that key is refused before any words, and the same code goes on waiting for a new one.
    studio.ok(json!({ "cmd": "revoke", "device": me })).await;
    let begun = studio.ok(json!({ "cmd": "begin" })).await;
    let e = core.clone().pair_again(begun["qr"].as_str().unwrap().into(), PhoneApp::Moss).await.expect_err("a removed key");
    assert!(matches!(e, CoreError::Refused { .. }), "{e:?}");
    let new = phone(Arc::new(MemStorage::default()));
    let pairing = new.clone().begin_pairing(begun["qr"].as_str().unwrap().into(), PhoneApp::Moss).await.expect("a new key, by the same code");
    let words = studio.ok(json!({ "cmd": "words", "pairingId": begun["pairingId"] })).await;
    let side = tokio::spawn(async move { pairing.confirm().await });
    studio.ok(json!({ "cmd": "confirm", "pairingId": begun["pairingId"], "words": words, "approve": true })).await;
    side.await.unwrap().expect("paired with the new key");
}

/// Paired anew while it still has its old key, as an app does whose link didn't come up: the person sees the phone once, on all of their environments.
#[tokio::test(flavor = "multi_thread")]
async fn a_phone_paired_anew_with_its_old_key_there_is_one_entry_everywhere() {
    if !enabled() {
        return;
    }
    let named = |n: &str| ["--name".to_string(), n.to_string()];
    let mut studio = Engine::start_with(&named("Studio")).await;
    let mut laptop = Engine::start_with(&named("Laptop")).await;
    pair_engines(&mut studio, &mut laptop).await;
    let (old, new) = (phone(Arc::new(MemStorage::default())), phone(Arc::new(MemStorage::default())));
    let (before, now) = (old.identity().device_id, new.identity().device_id);
    pair(&mut studio, &old, None, true).await.0.expect("the first pairing");
    laptop.ok(json!({ "cmd": "waitDevice", "device": before })).await;

    let studio_id = pair(&mut studio, &new, None, true).await.0.expect("paired anew").id;
    new.keep_replaced(studio_id.clone(), old.replaced_by(studio_id.clone(), now.clone()).unwrap()).unwrap();
    let conn = new.clone().connect(studio_id, ConnectOptions { client_name: "paired anew".into(), areas: vec!["devices".into()], call_timeout_ms: 30_000 }).await.unwrap();
    until_event(&conn, "Studio", |e| matches!(e, ConnEvent::Up)).await;
    conn.say_replaced().await.expect("said");
    for e in [&mut studio, &mut laptop] {
        e.ok(json!({ "cmd": "waitDevice", "device": now })).await;
        e.ok(json!({ "cmd": "waitNoDevice", "device": before })).await;
    }
    // Said once; the new key goes on.
    conn.say_replaced().await.expect("nothing left to say");
    conn.call("bot.list".into(), "{}".into()).await.expect("a call to Studio");
}

/// A phone whose app knows nothing of the group, as the ones people have: it asks for no other environment, and all it had goes on.
#[tokio::test(flavor = "multi_thread")]
async fn a_phone_paired_before_the_group_goes_on_where_it_was_paired_and_is_paired_with_a_new_key_after_a_removal() {
    if !enabled() {
        return;
    }
    let named = |n: &str| ["--agents".to_string(), "--name".to_string(), n.to_string()];
    let mut studio = Engine::start_with(&named("Studio")).await;
    let mut laptop = Engine::start_with(&named("Laptop")).await;
    let core = phone(Arc::new(MemStorage::default()));
    let computer = pair(&mut studio, &core, None, true).await.0.expect("the pairing with Studio");
    let me = core.identity().device_id;
    let opts = || ConnectOptions { client_name: "before the group".into(), areas: vec!["devices".into()], call_timeout_ms: 30_000 };
    let conn = core.clone().connect(computer.id.clone(), opts()).await.unwrap();
    until_event(&conn, "Studio", |e| matches!(e, ConnEvent::Up)).await;

    // Studio is in a group from now on; the phone's link stays, and Laptop lists the phone.
    pair_engines(&mut studio, &mut laptop).await;
    laptop.ok(json!({ "cmd": "waitDevice", "device": me })).await;
    conn.call("bot.list".into(), "{}".into()).await.expect("a call to Studio");
    assert_eq!(core.paired_computers().unwrap().iter().map(|c| c.id.clone()).collect::<Vec<_>>(), [computer.id.clone()]);

    // Its presses for a session that Laptop keeps go through Studio.
    let session = laptop.ok(json!({ "cmd": "openCoding" })).await["id"].as_str().unwrap().to_string();
    until_listed(&conn, &session).await;
    press(&conn, &session, "Go on").await;
    assert_eq!(laptop.ok(json!({ "cmd": "agentGot", "session": session, "turns": 1 })).await, json!(["Go on"]));

    // Removed on Laptop, it is out on Studio too. The key it had is refused; paired with a new one, it goes on, with either.
    laptop.ok(json!({ "cmd": "revoke", "device": me })).await;
    until_event(&conn, "out on Studio", |e| matches!(e, ConnEvent::Revoked)).await;
    conn.disconnect();
    old_key_refused(&mut laptop, &core).await;
    unpair_all(&core);
    let anew = core.identity().device_id;
    assert_ne!(anew, me);
    let again = pair(&mut laptop, &core, None, true).await.0.expect("paired with a new key, with Laptop");
    studio.ok(json!({ "cmd": "waitDevice", "device": anew })).await;
    let conn = core.clone().connect(again.id.clone(), opts()).await.unwrap();
    until_event(&conn, "Laptop", |e| matches!(e, ConnEvent::Up)).await;
    until_listed(&conn, &session).await;
    press(&conn, &session, "And the rest").await;
    conn.disconnect();
    // And as another new device, once the person unpaired it on the phone.
    unpair_all(&core);
    assert_ne!(core.identity().device_id, anew);
    let anew = pair(&mut studio, &core, None, true).await.0.expect("paired as a new device");
    let conn = core.clone().connect(anew.id.clone(), opts()).await.unwrap();
    until_event(&conn, "Studio again", |e| matches!(e, ConnEvent::Up)).await;
    laptop.ok(json!({ "cmd": "waitDevice", "device": core.identity().device_id })).await;
    press(&conn, &session, "Now this").await;
    conn.disconnect();
    core.shutdown().await;
    studio.stop().await;
    laptop.stop().await;
}

/// The session is on the list this environment gives.
async fn until_listed(conn: &Connection, session: &str) {
    let end = tokio::time::Instant::now() + Duration::from_secs(45);
    while !conn.sessions().await.expect("sessions()").iter().any(|r| r.id == session) {
        assert!(tokio::time::Instant::now() < end, "timed out waiting for {session} on the list");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Two presses for a session: a message, and Stop.
async fn press(conn: &Connection, session: &str, text: &str) {
    let message = json!({ "id": session, "message": { "text": text, "clientMessageId": text.replace(' ', "-") } });
    conn.call("session.send".into(), message.to_string()).await.expect("a message to a session of another environment");
    conn.call("session.interrupt".into(), json!({ "id": session }).to_string()).await.expect("Stop for a session of another environment");
}
