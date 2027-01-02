//! MOSS's phone core: the one library the iPhone apps (Swift) and the Android apps (Kotlin) share to pair with a
//! person's computer, hold the link, talk to the engine and sign card answers (spec §8, §5.5, §10). The engine's
//! TypeScript is the reference; every byte both sides hash or sign is built as it builds it (`tests/vectors.rs`).
//!
//! The surface, through UniFFI:
//! * `PhoneCore::new(storage, config)`: loads or makes the device key and the answer key through the host's
//!   `SecretStorage` (the Keychain, the Keystore); the core keeps no file of its own.
//! * `begin_pairing(qr, app)` → `Pairing`: `words()` to show, then `confirm()` (→ the `PairedComputer`) or `reject()`.
//! * `connect(computer_id, options)` → `Connection`: `call(method, params_json)`, `next_event()`, `fetch_card`,
//!   `answer_card(card_view, option, children)` (signs only the card as displayed), `send_message` (signed), `state`,
//!   `network_changed`, `disconnect`. Events bring cards as checked `CardView`s. It re-dials by itself until closed or revoked.
//! * `watchable()`, `watch_tab(tab, max_kbps)` → `TabWatch`: `next_frame()`, `ack(timestamp_us)`, `stop()`: the person's
//!   phone watches a tab a bot or session drives on the computer, as video on a link stream of its own (`link/tab_watch.rs`).
//! * `screen_displays()`, `watch_screen(display, max_kbps)` → `ScreenWatch`: `next_frame()`, `ack(timestamp_us)`,
//!   `send_input(json)`, `next_control_event()`, `stop()`: the person watches and drives a display of their computer
//!   (`link/screen_watch.rs`).
//! * `card_hash(card_json)`: a card's hash as the engine computes it.

uniffi::setup_scaffolding!();

pub mod belong;
pub mod bytes;
pub mod cards;
pub mod cbor;
pub mod clock;
mod companion;
pub mod computers;
mod endpoint;
pub mod engine;
pub mod error;
pub mod folder;
pub mod group;
pub mod identity;
pub mod json;
pub mod keys;
pub mod link;
pub mod names;
pub mod net;
pub mod pages;
pub mod pairing;
pub mod push;
pub mod runtime;
pub mod sas;
pub mod unlock;
pub mod visible;

use std::sync::Arc;

pub use computers::{PairedComputer, PhoneApp};
pub use group::{GroupChange, SamePhone};
pub use error::{CoreError, StorageError};
pub use identity::{AnswerKeyHolder, PhoneIdentity, PhoneOs, SecretStorage};
pub use cards::CardView;
pub use link::{Reach, AnswerOutcome, ConnEvent, ConnectOptions, Connection, LinkState, StagedFile, TabCodec, TabEnd, TabFrame, TabWatch, KeyAction, MouseAction, MouseButton, PhoneBrowserItem, TabInput, ScreenControlEvent, ScreenSound, ScreenSoundApp, ScreenSoundFrom, ScreenWatch};
pub use net::RelayChoice;
pub use pairing::Pairing;

#[derive(Clone, Debug, uniffi::Record)]
pub struct CoreConfig {
    /// The phone's name, as computers list it.
    pub device_name: String,
    pub holder: AnswerKeyHolder,
    pub os: PhoneOs,
    pub relay: RelayChoice,
    /// `ip:port` to bind instead of every interface (tests bind loopback); None for a phone.
    pub bind_addr: Option<String>,
}

#[derive(uniffi::Object)]
pub struct PhoneCore {
    storage: Arc<dyn SecretStorage>,
    /// This phone's identity: replaced when the last computer is forgotten.
    identity: std::sync::RwLock<Arc<identity::Identity>>,
    config: CoreConfig,
    /// The endpoint every pairing and link of this core shares (`endpoint.rs`).
    endpoints: Arc<endpoint::Endpoints>,
    /// The folder of files this app serves (`serve_folder`).
    folder: std::sync::RwLock<Option<Arc<folder::PhoneFolder>>>,
}

impl std::fmt::Debug for PhoneCore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "PhoneCore({})", self.ident().id)
    }
}

impl PhoneCore {
    async fn pairing(self: Arc<Self>, qr: String, app: PhoneApp, again: bool) -> Result<Arc<Pairing>, CoreError> {
        runtime::spawn(async move {
            let ep = self.endpoint().await?;
            let open = pairing::OpenPairing::new(self.endpoints.open_pairings.clone());
            pairing::begin(&ep, self.ident(), self.storage.clone(), &qr, app, self.endpoints.relays(), open, again).await.map(Arc::new)
        })
        .await
    }

    fn ident(&self) -> Arc<identity::Identity> {
        self.identity.read().unwrap().clone()
    }

    /// The endpoint, bound on first use (inside the core's runtime) with the identity's device key.
    async fn endpoint(&self) -> Result<iroh::Endpoint, CoreError> {
        self.endpoints.open(&self.ident()).await
    }
}

#[uniffi::export]
impl PhoneCore {
    /// Loads this phone's keys, or makes them and saves them through `storage` first.
    #[uniffi::constructor]
    pub fn new(storage: Arc<dyn SecretStorage>, config: CoreConfig) -> Result<Arc<Self>, CoreError> {
        let identity = identity::Identity::load_or_create(&storage, config.device_name.clone(), config.holder, config.os)?;
        Ok(Arc::new(PhoneCore { storage, identity: std::sync::RwLock::new(Arc::new(identity)), endpoints: endpoint::Endpoints::new(config.clone()), config, folder: std::sync::RwLock::new(None) }))
    }

    pub fn identity(&self) -> PhoneIdentity {
        self.ident().public()
    }

    /// Binds the endpoint now (otherwise the first pairing or connection does), and says where it is bound.
    pub async fn start(self: Arc<Self>) -> Result<Vec<String>, CoreError> {
        runtime::spawn(async move { Ok(self.endpoint().await?.bound_sockets().iter().map(|a| a.to_string()).collect()) }).await
    }

    pub fn paired_computers(&self) -> Result<Vec<PairedComputer>, CoreError> {
        computers::list(&self.storage)
    }

    /// Forgets a computer here with every item its pairing kept (the computer keeps its own record until it revokes
    /// this phone). When it was the last computer paired, the phone's identity goes too: new device and answer keys
    /// are saved over the old items and the endpoint is rebound with them, so a next pairing, even with the same
    /// computer, is a new device to it. While other computers stay paired the identity they know stays.
    ///
    /// Forgetting the last computer is refused while a pairing is open (showing its words or confirming): it would
    /// complete under keys this replaces. Finish or reject it first.
    pub fn forget_computer(&self, id: String) -> Result<(), CoreError> {
        let others = computers::list(&self.storage)?.iter().any(|c| c.id != id);
        if !others && self.endpoints.open_pairings.load(std::sync::atomic::Ordering::Acquire) > 0 {
            return Err(CoreError::refused("a pairing is open: finish or cancel it before forgetting the last computer"));
        }
        computers::forget(&self.storage, &id)?;
        group::forgotten(&self.storage, &id)?;
        group::drop_replaced(&self.storage, &id, None)?;
        if !computers::list(&self.storage)?.is_empty() {
            return Ok(());
        }
        self.storage.delete(group::GROUP.into())?;
        let fresh = identity::Identity::renew(&self.storage, self.config.device_name.clone(), self.config.holder, self.config.os)?;
        // The endpoint bound with the old key is closed and rebound at its next use (`endpoint`).
        *self.identity.write().unwrap() = Arc::new(fresh);
        Ok(())
    }

    /// This phone has a key for each environment it was paired with one by one, each in a core of its own. Said by this one, for the environment
    /// `computer_id` alone: the phone with the device id `first` is the same one. `Connection::say_same_phone` of `first`'s core hands it over.
    pub fn same_phone(&self, computer_id: String, first: String) -> Result<SamePhone, CoreError> {
        let me = self.ident();
        if !belong::is_id(&computer_id) || !belong::is_id(&first) || first == me.id {
            return Err(CoreError::invalid("not another device's id"));
        }
        Ok(SamePhone { public_key: bytes::b64(&me.device.public()), sig: bytes::b64(&me.device.sign(&belong::same_phone_bytes(&computer_id, &first, &me.id))) })
    }

    /// This phone was paired anew with the environment `computer_id`, by the key with the device id `new`: said by this one, the key it had there, while
    /// it is still held. `keep_replaced` of the new key's core keeps it, and `Connection::say_replaced` hands it over.
    pub fn replaced_by(&self, computer_id: String, new: String) -> Result<SamePhone, CoreError> {
        let me = self.ident();
        if !belong::is_id(&computer_id) || !belong::is_id(&new) || new == me.id {
            return Err(CoreError::invalid("not another device's id"));
        }
        Ok(SamePhone { public_key: bytes::b64(&me.device.public()), sig: bytes::b64(&me.device.sign(&group::replaces_phone_bytes(&computer_id, &new, &me.id))) })
    }

    /// Kept for the environment `computer_id` until it has taken it.
    pub fn keep_replaced(&self, computer_id: String, said: SamePhone) -> Result<(), CoreError> {
        group::keep_replaced(&self.storage, &computer_id, said)
    }

    /// Starts pairing with the computer whose QR was scanned, for one of the two phone apps. Returns once both sides
    /// show the four words.
    pub async fn begin_pairing(self: Arc<Self>, qr: String, app: PhoneApp) -> Result<Arc<Pairing>, CoreError> {
        self.pairing(qr, app, false).await
    }

    /// Pairs again with an environment this core is paired with, by the key it has there: the phone stays the device it is, and only the pairing's own
    /// secrets are made anew, once both confirmed. Refused when that key is out (or by an older MOSS, which takes no key twice): a new key pairs then.
    pub async fn pair_again(self: Arc<Self>, qr: String, app: PhoneApp) -> Result<Arc<Pairing>, CoreError> {
        self.pairing(qr, app, true).await
    }

    /// The computer a pairing code names, when this core is paired with it already: the code then says only where it is now,
    /// which is taken in (its key is the one held, and nothing else of the pairing changes). None: the code is another
    /// computer's, and pairing goes the usual way.
    pub fn paired_by_code(&self, qr: String) -> Result<Option<PairedComputer>, CoreError> {
        let offer = pairing::parse_qr(&qr)?;
        let id = keys::device_id_for(&offer.host_key);
        let Some(c) = computers::list(&self.storage)?.into_iter().find(|c| c.id == id) else { return Ok(None) };
        let mut at = net::Target { key: offer.host_key, relay: c.relay, addrs: c.addrs, others: vec![] };
        // Half of what is kept at most: a code never pushes out every place the computer was really reached at.
        if at.learn(offer.relay.clone(), offer.addrs().into_iter().take(net::ADDRS_MAX / 2).collect()) {
            computers::keep_routes(&self.storage, &id, at.relay, at.addrs)?;
        }
        Ok(computers::list(&self.storage)?.into_iter().find(|c| c.id == id))
    }

    /// The one folder of files this app serves to the paired computers' agents (`folder.rs`), on every connection made from now on; each
    /// then says so in its hello. Without it none is served.
    pub fn serve_folder(&self, folder: folder::PhoneFolder) {
        *self.folder.write().unwrap() = Some(Arc::new(folder));
    }

    /// Keeps a link to a paired computer and a client connection over it, from now until `close`.
    pub async fn connect(self: Arc<Self>, computer_id: String, options: ConnectOptions) -> Result<Arc<Connection>, CoreError> {
        runtime::spawn(async move {
            let c = computers::list(&self.storage)?.into_iter().find(|c| c.id == computer_id).ok_or_else(|| CoreError::invalid("not a paired computer"))?;
            self.endpoint().await?;
            link::start(self.endpoints.clone(), self.storage.clone(), self.ident(), c, options, self.folder.read().unwrap().clone())
        })
        .await
    }

    /// Closes the endpoint (every connection on it ends).
    pub async fn shutdown(self: Arc<Self>) {
        runtime::spawn(async move {
            self.endpoints.shut().await;
        })
        .await
    }
}

/// The environment a pairing code names, by its device id, whether or not this phone is paired with it.
#[uniffi::export]
pub fn environment_of_code(qr: String) -> Result<String, CoreError> {
    Ok(keys::device_id_for(&pairing::parse_qr(&qr)?.host_key))
}

/// For the core's own tests, never exported.
#[cfg(feature = "test-hooks")]
impl PhoneCore {
    #[doc(hidden)]
    pub async fn kill_endpoint_for_test(&self) {
        self.endpoints.kill().await;
    }
}

/// A card's hash as the engine computes it (SHA-256 hex of its canonical JSON without `hash`).
#[uniffi::export]
pub fn card_hash(card_json: String) -> Result<String, CoreError> {
    let v: serde_json::Value = serde_json::from_str(&card_json).map_err(|_| CoreError::TamperedCard { reason: "the card isn't JSON".into() })?;
    cards::card_hash(&v)
}

/// A self-test the platform tests run first: binds two endpoints on loopback, dials one from the other on a test
/// ALPN and echoes a frame both ways. It proves the async calls complete on the platform (each step has its own
/// timeout, so a hang fails at a named step). Returns the steps it passed.
#[uniffi::export]
pub async fn loopback_self_test() -> Result<Vec<String>, CoreError> {
    runtime::spawn(selftest::run()).await
}

mod selftest {
    use std::time::Duration;

    use super::*;

    const ALPN: &[u8] = b"moss/phone-core-selftest/1";

    async fn step<T>(steps: &mut Vec<String>, name: &str, fut: impl std::future::Future<Output = Result<T, CoreError>>) -> Result<T, CoreError> {
        match tokio::time::timeout(Duration::from_secs(20), fut).await {
            Ok(Ok(v)) => {
                steps.push(name.to_string());
                Ok(v)
            }
            Ok(Err(e)) => Err(CoreError::Offline { reason: format!("{name} failed after [{}]: {e}", steps.join(", ")) }),
            Err(_) => Err(CoreError::Timeout { reason: format!("{name} hung after [{}]", steps.join(", ")) }),
        }
    }

    pub async fn run() -> Result<Vec<String>, CoreError> {
        let mut steps = vec![];
        let bind = |alpns: Vec<Vec<u8>>| async move {
            iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
                .alpns(alpns)
                .relay_mode(iroh::RelayMode::Disabled)
                .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled)
                .clear_ip_transports()
                .bind_addr("127.0.0.1:0".parse::<std::net::SocketAddr>().unwrap())
                .map_err(|e| CoreError::invalid(e.to_string()))?
                .bind()
                .await
                .map_err(|e| CoreError::offline(e.to_string()))
        };
        let server = step(&mut steps, "bind server", bind(vec![ALPN.to_vec()])).await?;
        let client = step(&mut steps, "bind client", bind(vec![])).await?;
        let addr = server.bound_sockets().into_iter().next().ok_or_else(|| CoreError::offline("no bound socket"))?;
        let srv = server.clone();
        let echo = tokio::spawn(async move {
            let conn = srv.accept().await?.accept().ok()?.await.ok()?;
            let (mut send, mut recv) = conn.accept_bi().await.ok()?;
            let f = net::read_frame(&mut recv, 1024).await.ok()??;
            net::write_frame(&mut send, &f).await.ok()?;
            let _ = send.finish();
            let _ = conn.closed().await;
            Some(())
        });
        let target = iroh::EndpointAddr::from_parts(server.id(), [iroh::TransportAddr::Ip(addr)]);
        let conn = step(&mut steps, "dial", async { client.connect(target, ALPN).await.map_err(|e| CoreError::offline(e.to_string())) }).await?;
        let (mut send, mut recv) = step(&mut steps, "open stream", async { conn.open_bi().await.map_err(|e| CoreError::offline(e.to_string())) }).await?;
        step(&mut steps, "write", net::write_frame(&mut send, b"ping")).await?;
        let back = step(&mut steps, "read echo", net::read_frame(&mut recv, 1024)).await?;
        if back.as_deref() != Some(b"ping".as_slice()) {
            return Err(CoreError::protocol("the echo differs"));
        }
        conn.close(iroh::endpoint::VarInt::from_u32(0), b"done");
        let _ = tokio::time::timeout(Duration::from_secs(5), echo).await;
        step(&mut steps, "close", async {
            client.close().await;
            server.close().await;
            Ok(())
        })
        .await?;
        Ok(steps)
    }
}
