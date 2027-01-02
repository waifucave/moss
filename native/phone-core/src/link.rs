//! The phone's link to one paired computer (spec §8.2, §10) and its client connection over it, the other half of the
//! engine's `links/transport.ts` and `links/remote-clients.ts`:
//! * One connection on `clover/link/1`. Messages travel on lanes, one stream per priority class per direction, each
//!   starting with the frame `["L"]`; the phone's first message is `["q", 0, "peer.hello", {...}]` on its control lane,
//!   and the computer answers on a lane it opens (`["r", 0, 1, {...}]`). Either side pings (`["p"]`) when it has sent
//!   nothing for 5 s, and drops a connection it has heard nothing on for 20 s.
//! * The client protocol is a stream of its own: the header frame `["S", "clover/rpc/1", "control", null]`, then one
//!   JSON-RPC message per frame each way. The first call is `protocol.hello` with role `remote`; the link proved the
//!   device, so the engine mints the role's token itself. What the phone may call and which events it gets is the
//!   engine's fixed list for `remote` (`allowlists.json`).
//! * The phone dials; a computer can't count on reaching a phone (it is put away, and behind a mobile network). So the
//!   phone re-dials with backoff after a loss, at once on `network_changed`, never more than `FRONT_WAIT` apart while the
//!   app is in front, and stops for good only when the computer says it revoked this phone.
//! * It dials where the computer was last reached, then every relay it may be on (`net::dial`), and keeps where each
//!   connection reached it for the next dial and the next start: a computer changes its addresses and its relay as it
//!   restarts and moves. A place is only somewhere to knock; the computer's key is what lets it in.
//! * Dials nothing answered may mean the phone's own endpoint is dead (`endpoint.rs`): the next goes out on a fresh one.
//! * What it did is kept as a few plain lines for the app's log (`take_log`), with no address, key or code in them.
//! * On every connect: the link's hello, then `protocol.hello`, `events.subscribe` and `card.list`, in that order, so a
//!   card raised during the connect is heard as an event and one already waiting comes in the list.
//!
//! What the computer sends is bounded and never trusted: a lane frame is at most `LANE_FRAME_MAX` and its CBOR within
//! `cbor::LANE_LIMITS`; a client frame at most `RPC_FRAME_MAX`; queued events at most `MAX_EVENTS` and
//! `MAX_EVENT_BYTES`. Anything malformed closes that connection with a reason in the core's own words (never the
//! computer's text), and the core dials again. A card is signed only as the app displayed it (`answer_card`).

use std::sync::PoisonError;
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex as StdMutex,
    },
    time::{Duration, Instant},
};

use iroh::endpoint::{Connection as QuicConn, RecvStream, SendStream, VarInt};
use serde_json::{json, Value};
use tokio::sync::{oneshot, watch, Mutex, Notify};

pub use crate::cards::CardView;
mod files_phone;
mod screen_watch;
mod tab_input;
mod tab_phone;
mod tab_watch;
pub use tab_input::{KeyAction, MouseAction, MouseButton, TabInput};
pub use tab_phone::PhoneBrowserItem;
pub use screen_watch::{ScreenControlEvent, ScreenSound, ScreenSoundApp, ScreenSoundFrom, ScreenWatch};
pub use tab_watch::{TabCodec, TabEnd, TabFrame, TabWatch};
use crate::cards::{CardState, Checked};
use crate::names::computers_words;
use crate::{
    bytes, cards, computers,
    cbor::{decode_with, encode, Cbor, LANE_LIMITS},
    computers::PairedComputer,
    error::CoreError,
    identity::Identity,
    endpoint::Endpoints,
    identity::SecretStorage,
    net::{self, Target, ALPN_LINK, CLOSE_PROTOCOL, CLOSE_REVOKED, CLOSE_SHUTDOWN, CLOSE_SUPERSEDED, CLOSE_UNPAIRED},
    pairing::now_ms,
};

pub const REMOTE_RPC_LABEL: &str = "clover/rpc/1";
const PROTOCOL_VERSION: u64 = 1;
const MOSS_PROTOCOL_VERSION: u64 = 1;
const DIAL_TIMEOUT: Duration = Duration::from_secs(5);
/// The first dial after the app was away: shorter, since an endpoint that died meanwhile answers nothing.
const DIAL_TIMEOUT_BACK: Duration = Duration::from_secs(3);
/// A wake that comes this soon after a dial began doesn't throw that dial away: a phone reports its network in several
/// steps as an app opens, and the connection may be about to be answered. A new dial goes out beside it, and the first to
/// be answered wins: a dial begun just before the computer came back is seldom answered at all.
const WAKE_SPARES: Duration = Duration::from_secs(1);
/// Dials out at once, at most.
const DIALS_AT_ONCE: usize = 3;
/// Dials in a row that nothing answered before the next goes out on a fresh endpoint; one is enough after a return.
const DEAD_AFTER: u32 = 2;
/// The longest wait between two dials while the app is in front: the person is looking at it.
const FRONT_WAIT: Duration = Duration::from_secs(5);
/// The computer "can't be reached" once this many dials in a row failed, and at least this long after the first began.
const LOST_AFTER_DIALS: u32 = 2;
const LOST_AFTER_MS: u64 = 8_000;
/// A computer that answers "not paired" is believed after this long: just after a pairing it may not know the phone yet.
const UNKNOWN_AFTER_MS: u64 = 8_000;
/// Lines kept for the app's log.
const LOG_LINES: usize = 64;
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
const KEEPALIVE: Duration = Duration::from_secs(5);
const IDLE: Duration = Duration::from_secs(20);
/// How long a probe on a network change or a return waits for any frame from the computer before it closes the
/// connection and dials again: on a direct path, and over a relay.
const PROBE_DIRECT: Duration = Duration::from_secs(2);
const PROBE_RELAY: Duration = Duration::from_secs(4);
/// The probe's call: an existing read the computer answers to any phone, with a small answer (the main computer's lease).
const PROBE_METHOD: &str = "main.get";
/// The engine's redial backoff (`redialBackoffMs` in `packages/core/src/links/timings.ts`): seconds at first, then
/// growing to a 5-minute ceiling, so a phone left dialling a computer that stays away does not retry every 30 s for hours.
const BACKOFF_MS: [u64; 11] = [0, 250, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000, 120_000, 240_000, 300_000];
const MAX_SEQ_JUMP: u64 = 1_000_000;
/// A lane carries the link's own small messages (hellos, pings, the computer's link requests): 1 MiB is far above any.
pub const LANE_FRAME_MAX: usize = 1024 * 1024;
/// One JSON-RPC message from the engine (a history page, a card list): 4 MiB. Larger answers are refused.
pub const RPC_FRAME_MAX: usize = 4 * 1024 * 1024;
/// The largest message the phone sends: the engine's link drops a frame over `IROH_MAX_FRAME_BYTES` (1 MiB) without an
/// error, so a call that big is refused here in plain words instead.
pub const SEND_FRAME_MAX: usize = 1 << 20;
/// What may wait to be written at once, in bytes; a call that would overfill it fails at once.
pub const SEND_QUEUE_BYTES: usize = 4 << 20;
/// Cards still waiting that a connection tracks, and the resolutions it keeps for cards it hasn't issued (yet).
const CARDS_LIVE_MAX: usize = 512;
const CARDS_RESOLVED_MAX: usize = 512;
/// Events queued and not yet read: at most this many, and this many bytes of their JSON; the oldest go first.
const MAX_EVENTS: usize = 4096;
const MAX_EVENT_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone, Debug, uniffi::Record)]
pub struct ConnectOptions {
    /// What the engine shows as this client's name.
    pub client_name: String,
    /// The event areas to subscribe to on every connect (`approvals`, `bots`, `sessions`, `devices`, ...).
    pub areas: Vec<String>,
    /// How long a call waits for its answer, in ms (0: no limit).
    pub call_timeout_ms: u64,
}

/// What the UI hears from a connection, in order.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum ConnEvent {
    /// Dialling (again); `attempt` counts from 0 since the link was last up.
    Connecting { attempt: u32 },
    /// The link and the client connection are up: hello'd and subscribed.
    Up,
    /// The cards pending when the connection came up (`card.list`), each checked and issued for display.
    PendingCards { cards: Vec<Arc<CardView>> },
    /// A card raised now (`card_requested`), checked and issued for display.
    CardRequested { card: Arc<CardView> },
    /// A card was resolved (`card_resolved`): its `CardView`s read it, and an answer to it is refused.
    CardResolved { id: String, outcome: String },
    /// A card the computer sent whose hash doesn't match what it says, or that isn't a card: not shown, never signed.
    /// `computers_id` is the id it claimed, cleaned: the computer's words.
    TamperedCard { computers_id: Option<String> },
    /// A bot changed (`bot_changed`), typed.
    BotChanged { bot: crate::engine::Bot },
    /// A bot's row changed (`bot_summary_changed`).
    BotSummaryChanged { summary: crate::engine::BotSummary },
    /// The person moved, pinned or unpinned a bot (`bot_order_changed`).
    BotOrderChanged { order: crate::engine::BotOrder },
    /// What a bot does on the screen of the environment this phone is linked to changed (`screen_bot_changed`); None: nothing any more.
    BotScreenChanged { bot: String, now: Option<crate::engine::BotScreen> },
    /// A computer in use changed (`screen_work_changed`), on any of the person's environments.
    ScreenWorkChanged { change: crate::engine::ScreenWorkChange },
    /// A bot was removed (`bot_removed`).
    BotRemoved { id: String },
    /// A session changed (`session_changed`).
    SessionChanged { session: crate::engine::SessionRow },
    /// The person deleted a session or a bot's conversation (`session_removed`): it is gone; a list drops it.
    SessionRemoved { id: String },
    /// An event of a session's log this connection follows (`event`), typed as a conversation shows it.
    SessionEvent { item: crate::engine::SessionItem },
    /// The engine's notices changed (`notice_changed`): each as it is now, or (`gone`) removed.
    NoticeChanged { notices: Vec<crate::engine::Notice>, gone: bool },
    /// Settings of one environment changed (`settings_changed`): re-read `settings.list`.
    SettingsChanged { computer: String, ids: Vec<String> },
    /// A message from the engine larger than the phone takes was read and dropped (`bytes` long); the link stays.
    MessageDropped { bytes: u64 },
    /// Any other notification from the engine: `core.event` (params is the event) or a session's `event`.
    Notification { method: String, params_json: String },
    /// The link dropped (`reason` in the core's own words); the core re-dials by itself.
    Down { reason: String },
    /// The computer doesn't know this phone (yet): it keeps trying, as just after a pairing.
    Unpaired,
    /// The computer revoked this phone: nothing is dialled again. Pair again.
    Revoked,
    /// Events were dropped because nobody read them.
    Lagged { dropped: u32 },
    /// `disconnect` was called: the last event.
    Closed,
}

impl ConnEvent {
    /// What an event costs the queue: the size of everything it holds, as decoded (escapes included), so the byte cap
    /// holds for every kind.
    /// Written out per kind (`size` of each record), so a new field is counted where it is added; never formatted.
    fn weight(&self) -> usize {
        16 + match self {
            ConnEvent::Connecting { .. } | ConnEvent::Up | ConnEvent::Unpaired | ConnEvent::Revoked | ConnEvent::Closed | ConnEvent::Lagged { .. } | ConnEvent::MessageDropped { .. } => 0,
            ConnEvent::PendingCards { cards } => cards.iter().map(|c| c.size()).sum(),
            ConnEvent::CardRequested { card } => card.size(),
            ConnEvent::CardResolved { id, outcome } => id.len() + outcome.len(),
            ConnEvent::TamperedCard { computers_id } => computers_id.as_ref().map_or(0, String::len),
            ConnEvent::BotChanged { bot } => bot.size(),
            ConnEvent::BotSummaryChanged { summary } => summary.size(),
            ConnEvent::BotOrderChanged { order } => order.size(),
            ConnEvent::BotScreenChanged { bot, now } => bot.len() + now.as_ref().map_or(0, |n| n.size()),
            ConnEvent::ScreenWorkChanged { change } => change.worker.size() + change.computer.len() + change.now.as_ref().map_or(0, |n| n.size()),
            ConnEvent::BotRemoved { id } | ConnEvent::SessionRemoved { id } => id.len(),
            ConnEvent::SessionChanged { session } => session.size(),
            ConnEvent::SessionEvent { item } => item.size(),
            ConnEvent::NoticeChanged { notices, .. } => notices.iter().map(|n| n.size()).sum(),
            ConnEvent::SettingsChanged { computer, ids } => computer.len() + ids.iter().map(|i| i.len() + 8).sum::<usize>(),
            ConnEvent::Notification { method, params_json } => method.len() + params_json.len(),
            ConnEvent::Down { reason } => reason.len(),
        }
    }
}

/// The link's state now, for a screen that asks rather than listens.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum LinkState {
    Connecting,
    Up,
    /// Lost; the core is dialling again with backoff.
    Down,
    /// The computer doesn't know this phone (yet).
    Unpaired,
    /// The computer revoked this phone: pair again.
    Revoked,
    Closed,
}

/// How it stands with reaching the computer, for the screen that waits for it: what is true, not how long it took.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum Reach {
    Up,
    /// Dialling; too soon to say it can't be reached.
    Trying,
    /// Several dials in a row, over every way the core knows, reached nothing. It goes on trying.
    CantReach,
    /// The computer answers, and says it isn't paired with this phone: pairing again is what helps.
    NotPaired,
    /// The computer removed this phone.
    Removed,
}

impl PartialEq for CardView {
    fn eq(&self, o: &Self) -> bool {
        self.id == o.id && self.hash == o.hash && self.issuer == o.issuer
    }
}

/// So much of a file one answer carries: a phone's link takes no more at once.
const FILE_PIECE: u64 = 512 * 1024;

/// One piece of a file that is fetched. `size`: the whole file's; `next`: where the next piece begins, none after the last.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct FilePiece {
    pub size: u64,
    pub bytes: Vec<u8>,
    pub next: Option<u64>,
}

/// What `session.replyFile` or `library.read` answered for `offset`: whole and in its place, or refused.
pub fn file_piece(r: &Value, offset: u64) -> Result<FilePiece, CoreError> {
    use base64::Engine;
    // (The library says in words why it doesn't hand a file out.)
    if let Some(why) = r.get("why").and_then(Value::as_str) {
        return Err(CoreError::refused(crate::engine::said(why)));
    }
    let size = r.get("size").and_then(Value::as_u64).ok_or_else(|| CoreError::protocol("a file's piece came without its size"))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(r.get("dataBase64").and_then(Value::as_str).unwrap_or_default())
        .map_err(|_| CoreError::protocol("a file's piece isn't base64"))?;
    let end = offset + bytes.len() as u64;
    if end > size || (end < size && bytes.is_empty()) {
        return Err(CoreError::protocol("a file's piece doesn't fit the file"));
    }
    Ok(FilePiece { size, bytes, next: (end < size).then_some(end) })
}

/// A file staged for a session's next message (`session.stageFile`): name it in `send_message`'s `files` by `path`.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct StagedFile {
    /// The name the computer gave it (a safe one, not necessarily the one asked for), cleaned: the computer's words.
    pub computers_name: String,
    pub path: String,
}

/// One chunk of a staged file (`STAGE_FILE_CHUNK_BYTES`).
pub const STAGE_FILE_CHUNK_BYTES: usize = 512 * 1024;
/// The chunk sizes a computer may ask for: from 4 KiB to what, as base64 in its request, fits one 1 MiB link frame.
const STAGE_CHUNK_MIN: usize = 4 * 1024;
/// Under 1 MiB of base64 with room for the request's envelope and a 1024-unit name escaped as JSON (6 bytes a unit).
const STAGE_CHUNK_MAX: usize = 768 * 1024 - 16 * 1024;
/// A staged file's name, in UTF-16 units (`session.stageFile`'s `name`).
const STAGE_NAME_MAX: usize = 1024;
/// One file at most (`STAGE_FILE_MAX_BYTES`).
pub const STAGE_FILE_MAX_BYTES: usize = 50 * 1024 * 1024;
/// One picture at most (`STAGE_IMAGE_MAX_BYTES`: the desktop's line cap less its headroom, as bytes).
pub const STAGE_PICTURE_MAX_BYTES: usize = 6_094_848;

/// A path the computer gave that the phone will name, and sign, as it came: never rewritten. One the phone couldn't
/// name exactly (a hidden character, too long) is refused.
fn protocol_path(v: Option<&Value>) -> Result<String, CoreError> {
    let p = v.and_then(Value::as_str).ok_or_else(|| CoreError::protocol("the computer gave no path for it"))?;
    if p.is_empty() || p.encode_utf16().count() > 4096 || p.chars().any(crate::visible::unshown) {
        return Err(CoreError::protocol("the computer gave a path the phone can't name exactly"));
    }
    Ok(p.to_string())
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct AnswerOutcome {
    pub accepted: bool,
    /// The engine's reason when it didn't take the answer (`already-answered`, `bad-time`, ...), cleaned: the
    /// computer's words.
    pub computers_reason: Option<String>,
}

struct Queue {
    /// Each event with the weight it was counted at (a card's state can change while it waits: its weight is fixed).
    q: VecDeque<(usize, ConnEvent)>,
    bytes: usize,
    dropped: u32,
    closed: bool,
}

struct Events {
    q: StdMutex<Queue>,
    notify: Notify,
}

impl Events {
    fn push(&self, e: ConnEvent) {
        let mut g = self.q.lock().unwrap_or_else(PoisonError::into_inner);
        if g.closed {
            return;
        }
        let w = e.weight();
        while !g.q.is_empty() && (g.q.len() >= MAX_EVENTS || g.bytes + w > MAX_EVENT_BYTES) {
            let (old, _) = g.q.pop_front().unwrap();
            g.bytes -= old;
            g.dropped += 1;
        }
        if matches!(e, ConnEvent::Closed) {
            g.closed = true;
        }
        g.bytes += w;
        g.q.push_back((w, e));
        drop(g);
        self.notify.notify_one();
    }

    /// The next event. An event is taken off the queue only in the same step that returns it, so a call the app
    /// abandons (a cancelled task) never loses one.
    async fn next(&self) -> Option<ConnEvent> {
        loop {
            let notified = self.notify.notified();
            {
                let mut g = self.q.lock().unwrap_or_else(PoisonError::into_inner);
                if g.dropped > 0 {
                    let dropped = std::mem::take(&mut g.dropped);
                    return Some(ConnEvent::Lagged { dropped });
                }
                if let Some((w, e)) = g.q.pop_front() {
                    g.bytes -= w;
                    return Some(e);
                }
                if g.closed {
                    return None;
                }
            }
            notified.await;
        }
    }
}

type Pending = StdMutex<HashMap<u64, oneshot::Sender<Result<Value, CoreError>>>>;

/// One live connection's link protocol and its client stream.
struct Session {
    conn: QuicConn,
    control: Mutex<SendStream>,
    /// The control lane's receive half, held so QUIC doesn't stop it (the computer answers on its own lanes).
    _control_recv: RecvStream,
    rpc: Mutex<SendStream>,
    /// Frames for `rpc`, written in order by one writer task (`writer`), never aborted once begun.
    queue: tokio::sync::mpsc::UnboundedSender<Job>,
    queue_rx: StdMutex<Option<tokio::sync::mpsc::UnboundedReceiver<Job>>>,
    /// The queue's bytes, in KiB permits.
    queue_room: Arc<tokio::sync::Semaphore>,
    pending: Pending,
    next_id: AtomicU64,
    /// When it began, on the link's clock (`clock::now_ms`, which counts the phone's sleep).
    started_ms: u64,
    last_in: AtomicU64,
    /// Frames heard on this connection, counted: a probe (`probe`) looks only for one more than when it began.
    heard_count: AtomicU64,
    /// A probe on a network change or a return is under way: a second one does nothing.
    probing: AtomicBool,
    last_out: AtomicU64,
    /// Why this side closed it, in the core's own words, for `Down`.
    failure: StdMutex<Option<&'static str>>,
    /// The tabs this phone watches over this connection (`tab_watch.rs`).
    watches: tab_watch::WatchBook,
    /// The displays this phone watches over this connection (`screen_watch.rs`).
    screens: screen_watch::ScreenBook,
    /// Features named in `protocol.hello`'s result (for example `"settings.list"`).
    features: StdMutex<Vec<String>>,
    /// The MOSS version the environment gave in the same answer.
    server_version: StdMutex<Option<String>>,
}

/// One frame waiting for the writer, holding its room in the queue until written or dropped.
struct Job {
    frame: zeroize::Zeroizing<Vec<u8>>,
    done: Option<oneshot::Sender<Result<(), CoreError>>>,
    _room: tokio::sync::OwnedSemaphorePermit,
}

/// The one writer of a session's client stream: frames in order, each written whole once begun (no caller's
/// cancellation reaches it), and a frame whose caller has gone before its turn dropped unsent.
async fn writer(s: std::sync::Weak<Session>, mut rx: tokio::sync::mpsc::UnboundedReceiver<Job>) {
    while let Some(job) = rx.recv().await {
        if job.done.as_ref().is_some_and(|d| d.is_closed()) {
            continue;
        }
        let Some(s) = s.upgrade() else { return };
        let r = s.rpc_send_bytes(&job.frame).await;
        let failed = r.is_err();
        if let Some(d) = job.done {
            let _ = d.send(r);
        }
        if failed {
            return;
        }
    }
}

impl Session {
    fn now(&self) -> u64 {
        crate::clock::now_ms().saturating_sub(self.started_ms)
    }
    fn heard(&self) {
        self.last_in.store(self.now(), Ordering::Relaxed);
        self.heard_count.fetch_add(1, Ordering::Relaxed);
    }
    /// How long a probe waits for a frame: the path's round trip is longer over a relay.
    fn probe_window(&self) -> Duration {
        let paths = self.conn.paths();
        let relayed = paths.iter().find(|p| p.is_selected()).map(|p| matches!(p.remote_addr(), iroh::TransportAddr::Relay(_))).unwrap_or(true);
        if relayed { PROBE_RELAY } else { PROBE_DIRECT }
    }
    /// Closes the connection because of what the computer sent; the reason is shown as `Down`'s.
    fn fail(&self, why: &'static str) {
        self.failure.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert(why);
        self.conn.close(VarInt::from_u32(CLOSE_PROTOCOL), why.as_bytes());
        // Calls under way end now (the hello's among them), not at their timeouts.
        self.fail_all(why);
    }
    async fn lane_send(&self, m: &Cbor) -> Result<(), CoreError> {
        self.last_out.store(self.now(), Ordering::Relaxed);
        net::write_frame(&mut *self.control.lock().await, &encode(m)).await
    }
    async fn rpc_send_bytes(&self, frame: &[u8]) -> Result<(), CoreError> {
        self.last_out.store(self.now(), Ordering::Relaxed);
        net::write_frame(&mut *self.rpc.lock().await, frame).await
    }
    /// Puts a frame in the writer's queue. `done` hears how its write went; a job whose `done` is gone before the
    /// writer reaches it (its caller stopped waiting) is dropped unsent. Refused when the queue has no room for it.
    fn enqueue(&self, frame: Vec<u8>, done: Option<oneshot::Sender<Result<(), CoreError>>>) -> Result<(), CoreError> {
        let frame = zeroize::Zeroizing::new(frame);
        if frame.len() > SEND_FRAME_MAX {
            return Err(CoreError::refused("that is more than the link carries in one message (1 MiB)"));
        }
        let permits = frame.len().div_ceil(1024).max(1) as u32;
        let permit = self.queue_room.clone().try_acquire_many_owned(permits).map_err(|_| CoreError::refused("too much is waiting to be sent to the computer; try again in a moment"))?;
        self.queue.send(Job { frame, done, _room: permit }).map_err(|_| CoreError::offline("the link is closed"))
    }
    fn fail_all(&self, why: &str) {
        for (_, tx) in self.pending.lock().unwrap_or_else(PoisonError::into_inner).drain() {
            let _ = tx.send(Err(CoreError::offline(why.to_string())));
        }
    }
    async fn request(self: &Arc<Self>, method: &str, params: Value, timeout: Option<Duration>) -> Result<Value, CoreError> {
        // The timeout covers the whole call: its wait in the queue, its write and the answer.
        match timeout {
            Some(t) => tokio::time::timeout(t, self.request_untimed(method, params))
                .await
                .unwrap_or_else(|_| Err(CoreError::Timeout { reason: format!("`{method}` got no answer in time") })),
            None => self.request_untimed(method, params).await,
        }
    }

    async fn request_untimed(self: &Arc<Self>, method: &str, params: Value) -> Result<Value, CoreError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap_or_else(PoisonError::into_inner).insert(id, tx);
        // Whatever ends this call (an answer, an error, a caller that stops waiting), its entry goes with it.
        struct Unregister<'a>(&'a Session, u64);
        impl Drop for Unregister<'_> {
            fn drop(&mut self) {
                self.0.pending.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.1);
            }
        }
        let _unregister = Unregister(self, id);
        let mut msg = json!({ "jsonrpc": "2.0", "id": id, "method": method });
        let private = crate::engine::is_private(method, &params);
        msg["params"] = params;
        let frame = serde_json::to_vec(&msg).map_err(|_| CoreError::protocol("could not encode request"))?;
        if private {
            for field in ["value", "key"] {
                if let Some(Value::String(value)) = msg.get_mut("params").and_then(|p| p.get_mut(field)) {
                    zeroize::Zeroize::zeroize(value);
                }
            }
        }
        drop(msg);
        let (done_tx, done_rx) = oneshot::channel();
        self.enqueue(frame, Some(done_tx))?;
        done_rx.await.unwrap_or_else(|_| Err(CoreError::offline("the link dropped")))?;
        rx.await.unwrap_or_else(|_| Err(CoreError::offline("the link dropped")))
    }
    async fn rpc_send_header(&self) -> Result<(), CoreError> {
        let header = Cbor::Array(vec![Cbor::text("S"), Cbor::text(REMOTE_RPC_LABEL), Cbor::text("control"), Cbor::Null]);
        net::write_frame(&mut *self.rpc.lock().await, &encode(&header)).await
    }
}

/// What the link's dials came to since it was last up, or since the person asked again.
#[derive(Default)]
struct Tries {
    /// Dials that failed in a row.
    failed: u32,
    /// Of those, the ones nothing answered since the endpoint was opened.
    unanswered: u32,
    /// Fresh endpoints these tries were given: each doubles how many unanswered dials the next one takes, so a computer
    /// that is simply off doesn't have the phone open a new one every few seconds.
    renewed: u32,
    /// When these tries began, on the link's clock.
    since_ms: u64,
    /// Since when the computer has answered "not paired".
    unknown_since_ms: Option<u64>,
    /// The app came back, or the last connection went silent: the next dial is a short one, and if nothing answers it
    /// the endpoint is replaced.
    back: bool,
    /// The person asked to try again: the next dial goes out on a fresh endpoint.
    fresh: bool,
}

struct Inner {
    computer: PairedComputer,
    target: StdMutex<Target>,
    endpoints: Arc<Endpoints>,
    storage: Arc<dyn SecretStorage>,
    tries: StdMutex<Tries>,
    /// The app is in front of the person (`in_front`).
    front: AtomicBool,
    log: StdMutex<VecDeque<String>>,
    identity: Arc<Identity>,
    options: ConnectOptions,
    session: watch::Sender<Option<Arc<Session>>>,
    events: Events,
    closed: AtomicBool,
    wake: Notify,
    /// The last probe closed a session that heard nothing in its window: the next probe only looks and never closes, so
    /// a slow link that answers late is not torn down twice in a row. A probe that hears a frame clears it.
    probe_closed_last: AtomicBool,
    last_seq: AtomicU64,
    state: StdMutex<LinkState>,
    /// This connection's own number: a `CardView` it issued names it, and only its own are answered here.
    serial: u64,
    /// The cards issued here and still waiting, and the resolutions heard: both bounded.
    cards: StdMutex<CardTable>,
    /// The phone's own browser: the computer's `browser.phone` stream, across reconnects (`tab_phone.rs`).
    phone: Arc<tab_phone::PhoneBridge>,
    /// The MOSS folder this app serves (`files_phone.rs`).
    folder: Option<Arc<crate::folder::PhoneFolder>>,
    /// Each bot's last known face and view, across reconnects: a `bot_changed` (no face) keeps the face its record has.
    faces: StdMutex<crate::engine::Faces>,
    /// A `bot.records` that failed is asked again once in the background; set while that is under way.
    faces_retry: AtomicBool,
}

/// A paired computer's link and client connection, kept up by the core until `disconnect`.
#[derive(uniffi::Object)]
pub struct Connection {
    inner: Arc<Inner>,
}

impl Connection {
    /// `settings.list`, where the engine's hello offers it.
    async fn settings_read(&self, computer: Option<String>, look: bool) -> Result<Vec<crate::engine::SettingsComputerList>, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move {
            let s = inner.session(DIAL_TIMEOUT + HELLO_TIMEOUT).await?;
            if !s.features.lock().unwrap_or_else(PoisonError::into_inner).iter().any(|f| f == "settings.list") {
                return Err(CoreError::Rpc { code: -32601, computers_words: "this MOSS does not offer settings.list".into(), data_json: None });
            }
            if look { crate::engine::settings_look(&*inner).await } else { crate::engine::settings_list(&*inner, computer).await }
        })
        .await
    }
}

/// For the core's own tests, never exported.
impl Connection {
    #[doc(hidden)]
    pub fn tracked_cards(&self) -> usize {
        self.inner.tracked_cards()
    }
    /// Poisons the event queue's and the pending calls' locks (a thread panics holding each), as a panic elsewhere
    /// in the core would.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn poison_for_test(&self) {
        let inner = self.inner.clone();
        let _ = std::thread::spawn(move || {
            let _q = inner.events.q.lock().unwrap_or_else(PoisonError::into_inner);
            panic!("poisoning the event queue for a test");
        })
        .join();
        if let Some(s) = self.inner.session.borrow().clone() {
            let _ = std::thread::spawn(move || {
                let _p = s.pending.lock().unwrap_or_else(PoisonError::into_inner);
                panic!("poisoning the pending calls for a test");
            })
            .join();
        }
    }
    #[doc(hidden)]
    pub fn queued_event_bytes(&self) -> usize {
        self.inner.events.q.lock().unwrap_or_else(PoisonError::into_inner).bytes
    }
}

impl std::fmt::Debug for Connection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Connection({})", self.inner.computer.id)
    }
}

/// How a session ended.
enum End {
    Revoked,
    Unpaired,
    Shutdown,
    Lost(String),
    /// A network change or a return to the front woke the dial: the attempt still under way (dialling, or in its hello)
    /// was given up and is dialled again at once, with no backoff and no `Down` in between.
    Retry,
}

static SERIAL: AtomicU64 = AtomicU64::new(1);

impl crate::engine::Caller for Inner {
    fn call_json(&self, method: &'static str, params: Value) -> impl std::future::Future<Output = Result<Value, CoreError>> + Send {
        self.call(method, params)
    }
}

/// A typed call on the core's runtime.
macro_rules! typed {
    ($self:ident, |$inner:ident| $body:expr) => {{
        let $inner = $self.inner.clone();
        crate::runtime::spawn(async move { $body.await }).await
    }};
}

/// A connection's cards: those it issued that still wait (their state shared with every view of them), and the ids
/// resolved lately, so a resolution heard before its card is listed still counts. Both capped, oldest dropped first: a
/// computer streaming ids costs a fixed amount, and a card dropped from it only stops hearing its resolution (its
/// answer is then refused by the computer, never wrongly signed).
#[derive(Default)]
struct CardTable {
    live: HashMap<String, CardState>,
    live_order: std::collections::VecDeque<String>,
    resolved: HashMap<String, String>,
    resolved_order: std::collections::VecDeque<String>,
}

impl CardTable {
    fn len(&self) -> usize {
        self.live.len() + self.resolved.len()
    }
    /// The state a view of card `id` shares.
    fn state_for(&mut self, id: &str) -> CardState {
        if let Some(outcome) = self.resolved.get(id) {
            return Arc::new(StdMutex::new(Some(outcome.clone())));
        }
        if let Some(s) = self.live.get(id) {
            return s.clone();
        }
        let s: CardState = Arc::default();
        self.live.insert(id.to_string(), s.clone());
        self.live_order.push_back(id.to_string());
        while self.live.len() > CARDS_LIVE_MAX {
            let Some(old) = self.live_order.pop_front() else { break };
            self.live.remove(&old);
        }
        s
    }
    fn resolve(&mut self, id: &str, outcome: &str) {
        if let Some(s) = self.live.remove(id) {
            *s.lock().unwrap_or_else(PoisonError::into_inner) = Some(outcome.to_string());
            self.live_order.retain(|x| x != id);
        }
        if self.resolved.insert(id.to_string(), outcome.to_string()).is_none() {
            self.resolved_order.push_back(id.to_string());
        }
        while self.resolved.len() > CARDS_RESOLVED_MAX {
            let Some(old) = self.resolved_order.pop_front() else { break };
            self.resolved.remove(&old);
        }
    }
}

pub(crate) fn start(endpoints: Arc<Endpoints>, storage: Arc<dyn SecretStorage>, identity: Arc<Identity>, computer: PairedComputer, options: ConnectOptions, folder: Option<Arc<crate::folder::PhoneFolder>>) -> Result<Arc<Connection>, CoreError> {
    let key: [u8; 32] = bytes::from_b64(&computer.public_key).and_then(|k| k.try_into().ok()).ok_or_else(|| CoreError::storage("the computer's key isn't 32 bytes"))?;
    let inner = Arc::new(Inner {
        target: StdMutex::new(Target { key, relay: computer.relay.clone(), addrs: computer.addrs.clone(), others: endpoints.relays() }),
        computer,
        endpoints,
        storage,
        tries: StdMutex::new(Tries { since_ms: crate::clock::now_ms(), ..Tries::default() }),
        front: AtomicBool::new(true),
        log: StdMutex::default(),
        identity,
        options,
        session: watch::channel(None).0,
        events: Events { q: StdMutex::new(Queue { q: VecDeque::new(), bytes: 0, dropped: 0, closed: false }), notify: Notify::new() },
        closed: AtomicBool::new(false),
        wake: Notify::new(),
        probe_closed_last: AtomicBool::new(false),
        last_seq: AtomicU64::new(0),
        state: StdMutex::new(LinkState::Connecting),
        serial: SERIAL.fetch_add(1, Ordering::Relaxed),
        cards: StdMutex::new(CardTable::default()),
        phone: Arc::default(),
        folder,
        faces: StdMutex::default(),
        faces_retry: AtomicBool::new(false),
    });
    let me = inner.clone();
    crate::runtime::handle().spawn(async move { me.run().await });
    Ok(Arc::new(Connection { inner }))
}

/// A close code in the core's own words (the computer's reason text is never shown).
fn close_words(code: u32) -> &'static str {
    match code {
        0 => "the computer closed the link",
        1 => "the computer replaced the link with a newer one",
        4 => "the computer saw a protocol error",
        6 => "the computer is shutting down",
        _ => "the link was lost",
    }
}

impl Inner {
    /// What this app says of itself in `protocol.hello`.
    fn said_features(&self) -> Vec<&'static str> {
        let mut said = vec![crate::engine::SIDE_CHATS_FEATURE, crate::pages::PAGES_FEATURE];
        if self.folder.is_some() {
            said.push(files_phone::FILES_FEATURE);
        }
        said
    }

    fn tracked_cards(&self) -> usize {
        self.cards.lock().unwrap_or_else(PoisonError::into_inner).len()
    }

    /// A checked card, issued for display from this connection.
    fn issue(&self, c: Checked, outcome: Option<String>) -> Arc<CardView> {
        let state = {
            let mut t = self.cards.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(o) = &outcome {
                t.resolve(&c.id, o);
            }
            t.state_for(&c.id)
        };
        Arc::new(CardView { id: c.id, hash: c.hash, card_json: c.card_json, options: c.options, bot: c.bot, session: c.session, state, issuer: self.serial })
    }

    fn tampered(&self, card: &Value) {
        let id = card.get("id").and_then(Value::as_str).map(|s| computers_words(s, 80));
        self.emit(ConnEvent::TamperedCard { computers_id: id });
    }

    /// An event for the UI, and the state it implies.
    fn emit(&self, e: ConnEvent) {
        let s = match &e {
            ConnEvent::Connecting { .. } => Some(LinkState::Connecting),
            ConnEvent::Up => Some(LinkState::Up),
            ConnEvent::Down { .. } => Some(LinkState::Down),
            ConnEvent::Unpaired => Some(LinkState::Unpaired),
            ConnEvent::Revoked => Some(LinkState::Revoked),
            ConnEvent::Closed => Some(LinkState::Closed),
            _ => None,
        };
        if let Some(s) = s {
            let mut g = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            // Revoked and Closed are final: a revoked link stays Revoked when it closes after it.
            if !matches!(*g, LinkState::Revoked | LinkState::Closed) {
                *g = s;
            }
        }
        self.events.push(e);
    }

    async fn run(self: Arc<Self>) {
        let mut attempt: u32 = 0;
        loop {
            if self.closed.load(Ordering::Acquire) {
                break;
            }
            self.emit(ConnEvent::Connecting { attempt });
            let began = Instant::now();
            let end = self.clone().session_once().await;
            self.count(&end, began.elapsed());
            let _ = self.session.send_replace(None);
            match end {
                // Woken mid-attempt: dial again now, from the start of the backoff.
                End::Retry => {
                    attempt = 0;
                    continue;
                }
                End::Revoked => {
                    self.emit(ConnEvent::Revoked);
                    break;
                }
                End::Shutdown => break,
                End::Unpaired => self.emit(ConnEvent::Unpaired),
                End::Lost(why) => self.emit(ConnEvent::Down { reason: why }),
            }
            // A link that was up a while starts its backoff again.
            if began.elapsed() > IDLE {
                attempt = 0;
            }
            let wait = Duration::from_millis(BACKOFF_MS[(attempt as usize).min(BACKOFF_MS.len() - 1)]);
            attempt = attempt.saturating_add(1);
            let wait = if self.front.load(Ordering::Acquire) { wait.min(FRONT_WAIT) } else { wait };
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = self.wake.notified() => { attempt = 0; }
            }
        }
        self.emit(ConnEvent::Closed);
    }

    fn end_of(&self, conn: &QuicConn, failure: Option<&'static str>, fallback: String) -> End {
        if self.closed.load(Ordering::Acquire) {
            return End::Shutdown;
        }
        if let Some(why) = failure {
            return End::Lost(why.to_string());
        }
        match conn.close_reason().map(|c| net::close_of(&c).0) {
            Some(CLOSE_REVOKED) => End::Revoked,
            Some(CLOSE_UNPAIRED) => End::Unpaired,
            Some(code) => End::Lost(close_words(code).to_string()),
            None => End::Lost(fallback),
        }
    }

    fn tries(&self) -> std::sync::MutexGuard<'_, Tries> {
        self.tries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn target(&self) -> Target {
        self.target.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// A line for the app's log.
    fn note(&self, line: String) {
        let mut log = self.log.lock().unwrap_or_else(PoisonError::into_inner);
        if log.len() >= LOG_LINES {
            log.pop_front();
        }
        log.push_back(line);
    }

    /// What a try's end says about reaching the computer. A link that was up starts the count again (`serve`).
    fn count(&self, end: &End, took: Duration) {
        let mut t = self.tries();
        match end {
            End::Lost(why) => {
                t.failed = t.failed.saturating_add(1);
                t.unknown_since_ms = None;
                let n = t.failed;
                drop(t);
                // Each of the first few, then every tenth: a computer that stays away doesn't push the start out of the log.
                if n <= 6 || n % 10 == 0 {
                    self.note(format!("link: {why} (try {n}, {:.1} s)", took.as_secs_f64()));
                }
            }
            End::Unpaired => {
                let first = t.unknown_since_ms.is_none();
                t.unknown_since_ms.get_or_insert_with(crate::clock::now_ms);
                drop(t);
                if first {
                    self.note("link: the computer answered, and says it isn't paired with this phone".into());
                }
            }
            End::Revoked => {
                drop(t);
                self.note("link: the computer answered, and says it removed this phone".into());
            }
            End::Shutdown | End::Retry => {}
        }
    }

    fn reach(&self) -> Reach {
        let state = *self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let (t, now) = (self.tries(), crate::clock::now_ms());
        match state {
            LinkState::Up => Reach::Up,
            LinkState::Revoked => Reach::Removed,
            _ if t.unknown_since_ms.is_some_and(|s| now.saturating_sub(s) >= UNKNOWN_AFTER_MS) => Reach::NotPaired,
            _ if t.failed >= LOST_AFTER_DIALS && now.saturating_sub(t.since_ms) >= LOST_AFTER_MS => Reach::CantReach,
            _ => Reach::Trying,
        }
    }

    /// The endpoint the next dial goes out on: a fresh one when the present one is closed, when dials on it went
    /// unanswered, or when the person asked again.
    async fn endpoint(&self) -> Option<iroh::Endpoint> {
        let (n, ep) = self.endpoints.current(&self.identity).await?;
        let why = {
            let t = self.tries();
            if ep.is_closed() {
                Some("the phone's own had closed")
            } else if t.fresh {
                Some("asked to try again")
            } else if t.unanswered >= if t.back { 1 } else { DEAD_AFTER << t.renewed.min(4) } {
                Some("nothing answered on the last one")
            } else {
                None
            }
        };
        let Some(why) = why else { return Some(ep) };
        if !self.endpoints.renew(&self.identity, n).await {
            return Some(self.endpoints.current(&self.identity).await?.1);
        }
        {
            let mut t = self.tries();
            (t.unanswered, t.back, t.fresh) = (0, false, false);
            t.renewed += 1;
        }
        self.note(format!("link: a fresh network endpoint ({why})"));
        Some(self.endpoints.current(&self.identity).await?.1)
    }

    /// Keeps where this connection reaches the computer, as it finds its paths, for the next dial and the next start.
    async fn learn(self: Arc<Self>, conn: QuicConn) {
        use n0_future::StreamExt;
        let mut paths = conn.paths_stream();
        while paths.next().await.is_some() {
            let (relay, addrs) = net::routes_of(&conn);
            let (relay_was, now) = {
                let mut t = self.target.lock().unwrap_or_else(PoisonError::into_inner);
                let was = t.relay.clone();
                if self.closed.load(Ordering::Acquire) || !t.learn(relay, addrs) {
                    continue;
                }
                (was, t.clone())
            };
            if relay_was != now.relay {
                self.note(format!("link: the computer's relay is {}", if relay_was.is_none() { "known now" } else { "another one now" }));
            }
            let (storage, id) = (self.storage.clone(), self.computer.id.clone());
            let _ = tokio::task::spawn_blocking(move || computers::keep_routes(&storage, &id, now.relay, now.addrs)).await;
        }
    }

    async fn session_once(self: Arc<Self>) -> End {
        let Some(ep) = self.endpoint().await else { return End::Lost("the phone's network is closed".into()) };
        let target = self.target();
        let (window, wide) = {
            let t = self.tries();
            (if t.back { DIAL_TIMEOUT_BACK } else { DIAL_TIMEOUT }, t.failed > 0)
        };
        // Until the session is up, a wake (`network_changed`) ends the attempt at once: a dial started against a computer
        // that was unreachable burns its whole timeout otherwise (the hello's stages theirs), and the return to the front
        // waits for it. Once serving, a wake is the probe's business, not this race's.
        let began = Instant::now();
        let mut dials = n0_future::FuturesUnordered::new();
        dials.push(net::dial(&ep, &target, ALPN_LINK, window, wide));
        let dialled = loop {
            use n0_future::StreamExt;
            tokio::select! {
                _ = self.wake.notified() => {
                    // The app came back, or the person asked again: from the start, on a fresh endpoint if need be.
                    let anew = { let t = self.tries(); t.back || t.fresh };
                    if anew || self.closed.load(Ordering::Acquire) || began.elapsed() >= WAKE_SPARES || dials.len() >= DIALS_AT_ONCE {
                        return End::Retry;
                    }
                    dials.push(net::dial(&ep, &target, ALPN_LINK, window, wide));
                }
                Some(r) = dials.next() => if r.is_ok() || dials.is_empty() { break r },
            }
        };
        drop(dials);
        let conn = match dialled {
            Ok(c) => c,
            Err(_) => {
                self.tries().unanswered += 1;
                let relays = target.others.len() + usize::from(target.relay.as_ref().is_some_and(|r| !target.others.contains(r)));
                return End::Lost(format!("the computer can't be reached ({} addresses, its relay {}, {relays} relays tried)", target.addrs.len(), if target.relay.is_some() { "known" } else { "not known" }));
            }
        };
        let answered = began.elapsed();
        self.tries().unanswered = 0;
        let failure: Arc<StdMutex<Option<&'static str>>> = Arc::default();
        let hello = self.clone().hello(&conn, failure.clone());
        tokio::pin!(hello);
        let helloed = tokio::select! {
            _ = self.wake.notified() => {
                conn.close(VarInt::from_u32(CLOSE_SUPERSEDED), b"dialled again after a network change");
                return End::Retry;
            }
            r = &mut hello => r,
        };
        match helloed {
            Ok(s) => {
                let failed = self.tries().failed;
                self.note(format!("link: up {} in {:.1} s (answered after {:.1} s, {failed} failed tries before)", net::path_words(&conn), began.elapsed().as_secs_f64(), answered.as_secs_f64()));
                self.serve(s).await
            }
            Err(e) => {
                // The computer's door closes an unknown or revoked key at once: that close is the answer.
                let _ = tokio::time::timeout(Duration::from_millis(500), conn.closed()).await;
                let why = *failure.lock().unwrap_or_else(PoisonError::into_inner);
                let end = self.end_of(&conn, why, match e {
                    CoreError::Timeout { .. } => "the computer didn't answer the link's hello".into(),
                    _ => "the link's hello failed".into(),
                });
                conn.close(VarInt::from_u32(CLOSE_PROTOCOL), b"hello failed");
                end
            }
        }
    }

    /// The link's hello, the client stream and its hello, the subscription and the pending cards.
    async fn hello(self: Arc<Self>, conn: &QuicConn, failure: Arc<StdMutex<Option<&'static str>>>) -> Result<Arc<Session>, CoreError> {
        let (control, control_recv) = conn.open_bi().await.map_err(|e| CoreError::offline(format!("no lane: {e}")))?;
        let _ = control.set_priority(3);
        let (rpc, rpc_recv) = conn.open_bi().await.map_err(|e| CoreError::offline(format!("no client stream: {e}")))?;
        let _ = rpc.set_priority(3);
        let (queue, queue_rx) = tokio::sync::mpsc::unbounded_channel();
        let s = Arc::new(Session {
            conn: conn.clone(),
            control: Mutex::new(control),
            _control_recv: control_recv,
            rpc: Mutex::new(rpc),
            queue,
            queue_rx: StdMutex::new(Some(queue_rx)),
            queue_room: Arc::new(tokio::sync::Semaphore::new(SEND_QUEUE_BYTES / 1024)),
            pending: StdMutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            started_ms: crate::clock::now_ms(),
            last_in: AtomicU64::new(0),
            heard_count: AtomicU64::new(0),
            probing: AtomicBool::new(false),
            last_out: AtomicU64::new(0),
            failure: StdMutex::new(None),
            watches: tab_watch::WatchBook::default(),
            screens: screen_watch::ScreenBook::default(),
            features: StdMutex::new(Vec::new()),
            server_version: StdMutex::new(None),
        });
        // A failure seen before the session is handed out is reported through this too.
        let report = {
            let s = s.clone();
            move || *s.failure.lock().unwrap_or_else(PoisonError::into_inner)
        };
        let (hello_tx, hello_rx) = oneshot::channel::<Cbor>();
        let hello_tx = Arc::new(StdMutex::new(Some(hello_tx)));
        // The computer's streams: its lanes (its answers and requests), and any stream it opens (refused: a phone
        // serves no streams).
        {
            let s = s.clone();
            let me = self.clone();
            tokio::spawn(async move {
                while let Ok((send, recv)) = s.conn.accept_bi().await {
                    tokio::spawn(me.clone().incoming(s.clone(), send, recv, hello_tx.clone()));
                }
            });
        }
        let result: Result<(), CoreError> = async {
            let proposed = self.last_seq.load(Ordering::Acquire) + 1;
            s.lane_send(&Cbor::Array(vec![Cbor::text("L")])).await?;
            let hello = Cbor::map(vec![
                ("protocolVersion", Cbor::Uint(PROTOCOL_VERSION)),
                ("device", Cbor::text(&self.identity.id)),
                ("epoch", Cbor::Uint(0)),
                ("features", Cbor::Array(vec![])),
                ("connSeq", Cbor::Uint(proposed)),
            ]);
            s.lane_send(&Cbor::Array(vec![Cbor::text("q"), Cbor::Uint(0), Cbor::text("peer.hello"), hello])).await?;
            let answer = tokio::time::timeout(HELLO_TIMEOUT, hello_rx).await.map_err(|_| CoreError::Timeout { reason: "no hello answer".into() })?.map_err(|_| CoreError::offline("the link dropped in its hello"))?;
            let a = answer.as_array().unwrap_or(&[]);
            let ok = a.get(2).and_then(Cbor::as_f64) == Some(1.0);
            let v = a.get(3).cloned().unwrap_or(Cbor::Null);
            let seq = v.get("connSeq").and_then(Cbor::as_f64);
            let version = v.get("protocolVersion").and_then(Cbor::as_f64);
            let seq_ok = seq.is_some_and(|q| q.fract() == 0.0 && q >= 0.0 && q <= (proposed - 1 + MAX_SEQ_JUMP) as f64);
            if !ok || v.get("device").and_then(Cbor::as_str) != Some(self.computer.id.as_str()) || !seq_ok || !version.is_some_and(|x| x.fract() == 0.0 && x >= 1.0) {
                s.fail("the computer's link hello isn't one");
                return Err(CoreError::protocol("a bad hello answer"));
            }
            self.last_seq.fetch_max(seq.unwrap() as u64, Ordering::AcqRel);
            // The client stream: its header, then JSON-RPC.
            s.rpc_send_header().await?;
            let rx = s.queue_rx.lock().unwrap_or_else(PoisonError::into_inner).take().expect("one writer");
            tokio::spawn(writer(Arc::downgrade(&s), rx));
            tokio::spawn(self.clone().rpc_reader(s.clone(), rpc_recv));
            tokio::spawn(keepalive(s.clone()));
            let timeout = Some(Duration::from_secs(30));
            let hello_res = s
                .request(
                    "protocol.hello",
                    json!({ "protocolVersion": MOSS_PROTOCOL_VERSION, "role": "remote", "clientName": self.options.client_name, "features": self.said_features() }),
                    timeout,
                )
                .await?;
            *s.features.lock().unwrap_or_else(PoisonError::into_inner) = crate::engine::hello_features(&hello_res);
            *s.server_version.lock().unwrap_or_else(PoisonError::into_inner) = crate::engine::hello_version(&hello_res);
            if !self.options.areas.is_empty() {
                if let Err(e) = s.request("events.subscribe", json!({ "areas": self.options.areas }), timeout).await {
                    // An engine older than the screen area refuses the whole list: the rest is subscribed without it (a
                    // screen watch still ends by its own stream).
                    let older: Vec<&String> = self.options.areas.iter().filter(|a| a.as_str() != "screen").collect();
                    if older.is_empty() || older.len() == self.options.areas.len() || !matches!(e, CoreError::Rpc { .. }) {
                        return Err(e);
                    }
                    s.request("events.subscribe", json!({ "areas": older }), timeout).await?;
                }
            }
            if self.options.areas.iter().any(|a| a == "approvals") {
                let r = s.request("card.list", json!({}), timeout).await?;
                let mut shown = vec![];
                for c in r.get("cards").and_then(Value::as_array).cloned().unwrap_or_default() {
                    match cards::check(&c) {
                        Ok(v) => shown.push(self.issue(v, None)),
                        Err(_) => self.tampered(&c),
                    }
                }
                self.emit(ConnEvent::PendingCards { cards: shown });
            }
            Ok(())
        }
        .await;
        if let Some(why) = report() {
            *failure.lock().unwrap_or_else(PoisonError::into_inner) = Some(why);
        }
        result.map(|_| s)
    }

    async fn serve(self: Arc<Self>, s: Arc<Session>) -> End {
        // The endpoint works while this link is up on it: it isn't replaced under it.
        struct Live(Arc<Endpoints>);
        impl Drop for Live {
            fn drop(&mut self) {
                self.0.live.fetch_sub(1, Ordering::AcqRel);
            }
        }
        self.endpoints.live.fetch_add(1, Ordering::AcqRel);
        let _live = Live(self.endpoints.clone());
        *self.tries() = Tries::default();
        let _ = self.session.send_replace(Some(s.clone()));
        self.emit(ConnEvent::Up);
        tokio::spawn(self.clone().learn(s.conn.clone()));
        let why = s.conn.closed().await;
        {
            // The tries count from here. A connection this side gave up on for its silence may mean a dead endpoint.
            let mut t = self.tries();
            t.since_ms = crate::clock::now_ms();
            t.back = matches!(why, iroh::endpoint::ConnectionError::LocallyClosed | iroh::endpoint::ConnectionError::TimedOut);
        }
        s.fail_all("the link dropped");
        let failure = *s.failure.lock().unwrap_or_else(PoisonError::into_inner);
        self.end_of(&s.conn, failure, close_words(net::close_of(&why).0).to_string())
    }

    /// One stream the computer opened: a lane (its answers, requests, notifications and pings), or a stream it wants
    /// this phone to serve, which is refused unless it is the tab this phone is watching.
    async fn incoming(self: Arc<Self>, s: Arc<Session>, send: SendStream, mut recv: RecvStream, hello: Arc<StdMutex<Option<oneshot::Sender<Cbor>>>>) {
        let first = match net::read_frame(&mut recv, LANE_FRAME_MAX).await {
            Ok(Some(f)) => f,
            Ok(None) => return,
            Err(_) => return s.fail("the computer sent a frame larger than a lane takes"),
        };
        s.heard();
        let head = decode_with(&first, LANE_LIMITS).ok();
        match head.as_ref().and_then(Cbor::as_array).and_then(|a| a.first()).and_then(Cbor::as_str) {
            Some("L") => {}
            // A stream the computer wants this phone to serve: taken only when it is a tab this phone asked to watch
            // (`tab_watch.rs`), reset otherwise.
            Some("S") => {
                let head = head.as_ref().expect("decoded above");
                // The streams a phone serves, each only as that feature asks (a watch it started, the computer's
                // browser for the phone's own tabs, its MOSS folder); every other label is reset.
                if head.as_array().and_then(|a| a.get(1)).and_then(Cbor::as_str) == Some(tab_phone::PHONE_LABEL) {
                    return self.take_phone_stream(s, send, recv).await;
                }
                // The MOSS folder, where this app serves it (`files_phone.rs`).
                if let (Some(files_phone::FILES_LABEL), Some(folder)) = (head.as_array().and_then(|a| a.get(1)).and_then(Cbor::as_str), &self.folder) {
                    return files_phone::serve(folder.clone(), s, send, recv).await;
                }
                // A display this phone asked to watch (`screen_watch.rs`), taken as a tab's stream is.
                if head.as_array().and_then(|a| a.get(1)).and_then(Cbor::as_str) == Some(screen_watch::SCREEN_STREAM_LABEL) {
                    return self.take_screen_stream(s, head, send, recv).await;
                }
                return self.take_watch_stream(s, head, send, recv).await;
            }
            _ => return s.fail("the computer opened a stream of an unknown kind"),
        }
        loop {
            let f = match net::read_frame(&mut recv, LANE_FRAME_MAX).await {
                Ok(Some(f)) => f,
                Ok(None) => return,
                Err(CoreError::Protocol { .. }) => return s.fail("the computer sent a frame larger than a lane takes"),
                Err(_) => return,
            };
            s.heard();
            let Ok(Cbor::Array(m)) = decode_with(&f, LANE_LIMITS) else { return s.fail("the computer sent a link message that isn't one (or one too large)") };
            match m.first().and_then(Cbor::as_str) {
                Some("p") | Some("n") => {}
                Some("r") => {
                    if m.get(1).and_then(Cbor::as_f64) == Some(0.0) {
                        if let Some(tx) = hello.lock().unwrap_or_else(PoisonError::into_inner).take() {
                            let _ = tx.send(Cbor::Array(m));
                        }
                    }
                }
                Some("q") => {
                    // A phone serves no link methods; the answer goes back on this side's control lane.
                    let Some(id) = m.get(1).cloned().filter(|i| i.as_f64().is_some()) else { return s.fail("the computer sent a malformed link request") };
                    let err = Cbor::map(vec![("code", Cbor::text("not_found")), ("message", Cbor::text("a phone serves no link methods"))]);
                    let _ = s.lane_send(&Cbor::Array(vec![Cbor::text("r"), id, Cbor::Uint(0), err])).await;
                }
                _ => return s.fail("the computer sent an unknown link message"),
            }
        }
    }

    async fn rpc_reader(self: Arc<Self>, s: Arc<Session>, mut recv: RecvStream) {
        loop {
            let f = match net::read_frame_or_skip(&mut recv, RPC_FRAME_MAX, net::MAX_FRAME).await {
                Ok(net::Read::Frame(f)) => f,
                Ok(net::Read::Skipped { len, head }) => {
                    // Over the phone's cap but within the engine's own: read to its end and dropped. An answer fails
                    // only its own call; any other message is reported as dropped. The link stays.
                    s.heard();
                    match answered_id(&head).and_then(|id| s.pending.lock().unwrap_or_else(PoisonError::into_inner).remove(&id)) {
                        Some(tx) => {
                            let _ = tx.send(Err(CoreError::refused(format!("the computer's answer was {:.1} MiB, more than the phone takes (4 MiB)", len as f64 / (1u64 << 20) as f64))));
                        }
                        None => self.emit(ConnEvent::MessageDropped { bytes: len as u64 }),
                    }
                    continue;
                }
                Ok(net::Read::End) => break,
                Err(CoreError::Protocol { .. }) => return s.fail("the computer sent a message larger than the link allows (16 MiB)"),
                Err(_) => break,
            };
            s.heard();
            // A message that can't be read ends the connection with a reason the app can show: never a silent drop.
            let Ok(msg) = crate::json::parse(&f) else { return s.fail("the computer sent a message that isn't JSON") };
            let method = msg.get("method").and_then(Value::as_str);
            let id = msg.get("id").and_then(Value::as_u64);
            match (method, id) {
                (None, Some(id)) => {
                    let Some(tx) = s.pending.lock().unwrap_or_else(PoisonError::into_inner).remove(&id) else { continue };
                    let r = match msg.get("error") {
                        Some(e) => Err(CoreError::Rpc {
                            code: e.get("code").and_then(Value::as_i64).unwrap_or(-32603),
                            computers_words: computers_words(e.get("message").and_then(Value::as_str).unwrap_or("failed"), 300),
                            data_json: e.get("data").map(Value::to_string),
                        }),
                        None => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
                    };
                    let _ = tx.send(r);
                }
                (Some(m), None) => self.notification(m, msg.get("params").cloned().unwrap_or(Value::Null)),
                (Some(_), Some(_)) => {
                    // The daemon sends a `remote` client no requests of its own; answered so it isn't left waiting.
                    let reply = json!({ "jsonrpc": "2.0", "id": msg["id"], "error": { "code": -32601, "message": "not handled by this phone" } });
                    let _ = s.enqueue(serde_json::to_vec(&reply).expect("JSON"), None);
                }
                (None, None) => {}
            }
        }
        // The client stream ended: the engine closed this client connection, so the link goes too and is re-dialled.
        s.conn.close(VarInt::from_u32(CLOSE_SUPERSEDED), b"the client stream ended");
        s.fail_all("the link dropped");
    }

    /// A card raised now arrives checked for display; every other notification as it came.
    fn notification(&self, method: &str, params: Value) {
        if method == "event" {
            if let Some(item) = crate::engine::session_item(&params) {
                self.emit(ConnEvent::SessionEvent { item });
                return;
            }
        }
        let kind = if method == "core.event" { params.get("type").and_then(Value::as_str) } else { None };
        let typed = match kind {
            Some("bot_changed") => params.get("bot").and_then(crate::engine::bot).map(|bot| ConnEvent::BotChanged { bot: self.faces().view(bot) }),
            Some("bot_summary_changed") => params.get("summary").and_then(crate::engine::summary).map(|summary| ConnEvent::BotSummaryChanged { summary }),
            Some("bot_order_changed") => params.get("order").and_then(crate::engine::bot_order).map(|order| ConnEvent::BotOrderChanged { order }),
            Some("screen_bot_changed") => crate::engine::bot_screen_change(&params).map(|(bot, now)| ConnEvent::BotScreenChanged { bot, now }),
            Some("screen_work_changed") => crate::engine::screen_work_change(&params).map(|change| ConnEvent::ScreenWorkChanged { change }),
            Some("bot_removed") => params.get("id").and_then(Value::as_str).filter(|i| cards::is_bot_id(i)).map(|id| ConnEvent::BotRemoved { id: id.to_string() }),
            Some("session_changed") => params.get("session").and_then(crate::engine::session_row).map(|session| ConnEvent::SessionChanged { session }),
            Some("session_removed") => params.get("id").and_then(Value::as_str).filter(|i| cards::is_session_id(i)).map(|id| ConnEvent::SessionRemoved { id: id.to_string() }),
            Some("notice_changed") => crate::engine::notice_change(&params).map(|(notices, gone)| ConnEvent::NoticeChanged { notices, gone }),
            // Project the invalidation onto the existing notification channel.
            // No untrusted extra fields enter the event queue.
            Some("secret_prompts_changed") => Some(ConnEvent::Notification {
                method: "core.event".into(), params_json: r#"{"type":"secret_prompts_changed"}"#.into(),
            }),
            Some("settings_changed") => crate::engine::settings_change(&params).map(|(computer, ids)| ConnEvent::SettingsChanged { computer, ids }),
            _ => None,
        };
        if let Some(e) = typed {
            if let ConnEvent::BotRemoved { id } = &e {
                self.faces().removed(id);
            }
            self.emit(e);
            return;
        }
        // A bot's record changed (its face among it): the bot as last shown, with its state kept and the record's face, so
        // a face the person changed on the computer shows. The notification is still handed on as it came.
        match kind {
            Some("bot_record_changed") => {
                let changed = params.get("bot").and_then(|r| self.faces().record(r));
                if let Some(bot) = changed {
                    self.emit(ConnEvent::BotChanged { bot });
                }
            }
            Some("bot_record_removed") => {
                if let Some(id) = params.get("id").and_then(Value::as_str) {
                    self.faces().removed(id);
                }
            }
            _ => {}
        }
        // A screen session ended on the computer: the watch it names ends with its reason (`screen_watch.rs`). The
        // notification is still handed on as it came.
        if kind == Some("screen_ended") {
            if let Some(s) = self.session.borrow().clone() {
                s.screens.ended_by_computer(&params);
            }
        }
        if kind == Some("card_requested") {
            let card = params.get("card").cloned().unwrap_or(Value::Null);
            match cards::check(&card) {
                Ok(v) => {
                    let v = self.issue(v, None);
                    self.emit(ConnEvent::CardRequested { card: v });
                }
                Err(_) => self.tampered(&card),
            }
            return;
        }
        if kind == Some("card_resolved") {
            let id = params.get("id").and_then(Value::as_str).filter(|i| cards::is_card_id(i));
            let outcome = params.get("outcome").and_then(Value::as_str).map(|o| computers_words(o, 32));
            if let (Some(id), Some(outcome)) = (id, outcome) {
                // Kept for a card not issued yet too (its event can come before the list that brings it), within bounds.
                self.cards.lock().unwrap_or_else(PoisonError::into_inner).resolve(id, &outcome);
                self.emit(ConnEvent::CardResolved { id: id.to_string(), outcome });
            }
            return;
        }
        self.emit(ConnEvent::Notification { method: method.into(), params_json: params.to_string() });
    }

    fn faces(&self) -> std::sync::MutexGuard<'_, crate::engine::Faces> {
        self.faces.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `bot.list` with the faces kept here. A `bot.records` that failed leaves the known faces, and is asked again once a
    /// little later: the faces it brings that differ reach the app as `bot_changed`.
    async fn bots(self: &Arc<Self>) -> Result<Vec<crate::engine::Bot>, CoreError> {
        let (bots, failed) = crate::engine::bots_kept(&**self, &self.faces).await?;
        if failed && !self.faces_retry.swap(true, Ordering::AcqRel) {
            let me = self.clone();
            crate::runtime::handle().spawn(async move {
                for wait in [2u64, 8, 30] {
                    tokio::time::sleep(Duration::from_secs(wait)).await;
                    if me.closed.load(Ordering::Acquire) {
                        break;
                    }
                    if let Ok(r) = me.call("bot.records", json!({})).await {
                        if r.is_object() {
                            let changed = me.faces().records(&r);
                            for bot in changed {
                                me.emit(ConnEvent::BotChanged { bot });
                            }
                            break;
                        }
                    }
                }
                me.faces_retry.store(false, Ordering::Release);
            });
        }
        Ok(bots)
    }

    async fn session(&self, wait: Duration) -> Result<Arc<Session>, CoreError> {
        if self.closed.load(Ordering::Acquire) {
            return Err(CoreError::Closed { reason: "the connection was closed".into() });
        }
        let mut rx = self.session.subscribe();
        let got = tokio::time::timeout(wait, rx.wait_for(|s| s.is_some())).await;
        match got {
            Ok(Ok(s)) => Ok(s.clone().unwrap()),
            _ => Err(CoreError::offline(format!("{} can't be reached", self.computer.name))),
        }
    }

    /// One probe of a live session (`network_changed`): alive when any frame is heard within the window.
    async fn probe(&self, s: Arc<Session>) {
        if s.probing.swap(true, Ordering::AcqRel) {
            return;
        }
        let window = s.probe_window();
        let before = s.heard_count.load(Ordering::Relaxed);
        let asked = s.clone();
        // The answer is not what counts (any frame does): the call only makes the computer send one.
        let call = crate::runtime::handle().spawn(async move { asked.request(PROBE_METHOD, json!({}), Some(window)).await });
        let end = tokio::time::Instant::now() + window;
        let alive = loop {
            if s.heard_count.load(Ordering::Relaxed) > before {
                break true;
            }
            if tokio::time::Instant::now() >= end || s.conn.close_reason().is_some() {
                break false;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        call.abort();
        s.probing.store(false, Ordering::Release);
        if alive {
            self.probe_closed_last.store(false, Ordering::Relaxed);
            return;
        }
        if s.conn.close_reason().is_some() || self.closed.load(Ordering::Acquire) {
            return;
        }
        // Closed by the last probe already: this one leaves the connection to the silence rule.
        if self.probe_closed_last.swap(true, Ordering::AcqRel) {
            return;
        }
        s.failure.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert("nothing heard from the computer after a network change");
        s.conn.close(VarInt::from_u32(CLOSE_SUPERSEDED), b"nothing heard after a network change");
        self.wake.notify_one();
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value, CoreError> {
        if matches!(method, "talk.phoneReady" | "talk.phoneOpen" | "talk.phoneWrite" | "talk.phoneRead" | "talk.phoneEnd" |
            "session.watchSimulator" | "session.simulatorFrames" | "session.simulatorInput" | "session.stopSimulator") {
            // Audio belongs to one live session. Never redial for a frame, or replay it after reconnecting.
            let live = self.session.borrow().clone().ok_or_else(|| CoreError::offline("stream needs a live link"))?;
            let timeout = if method == "session.watchSimulator" { 25 } else { 8 };
            return live.request(method, params, Some(Duration::from_secs(timeout))).await;
        }
        if method == "phone.push" || crate::engine::is_private(method, &params) {
            // Never wait for a dial or retry on a replacement transport.
            let live = self.session.borrow().clone().ok_or_else(|| CoreError::offline("private entry needs a live link"))?;
            return live.request(method, params, Some(Duration::from_secs(15))).await;
        }
        let s = self.session(DIAL_TIMEOUT + HELLO_TIMEOUT).await?;
        let t = crate::engine::patience_ms(method, &params, self.options.call_timeout_ms);
        s.request(method, params, (t > 0).then(|| Duration::from_millis(t))).await
    }

    /// A card for display, by its id: the engine's answer must be that card (the same id), with a hash that matches it.
    async fn fetch_card(&self, id: &str) -> Result<Arc<CardView>, CoreError> {
        let r = self.call("card.get", json!({ "id": id })).await?;
        let card = r.get("card").cloned().ok_or_else(|| CoreError::protocol("card.get answered no card"))?;
        let outcome = r.get("outcome").and_then(Value::as_str).map(|s| computers_words(s, 32));
        let checked = cards::check(&card)?;
        if checked.id != id {
            return Err(CoreError::TamperedCard { reason: "the computer answered with another card than the one asked for".into() });
        }
        Ok(self.issue(checked, outcome))
    }

    /// Signs and sends the person's answer to the card exactly as the app displayed it: the hash is recomputed from
    /// the content the app holds, the id is that content's, and nothing is fetched between the tap and the signature.
    async fn answer(&self, shown: &CardView, option: &str, children: Vec<String>) -> Result<AnswerOutcome, CoreError> {
        if shown.issuer != self.serial {
            return Err(CoreError::refused("this card was issued by another connection: answer it there"));
        }
        if !shown.pending() {
            return Err(CoreError::refused("the card is no longer waiting for an answer"));
        }
        // The core's own copy, checked again: what is signed is the hash of exactly this content.
        let card: Value = serde_json::from_str(&shown.card_json).map_err(|_| CoreError::TamperedCard { reason: "the card isn't JSON".into() })?;
        let view = cards::check(&card)?;
        if view.id != shown.id || view.hash != shown.hash {
            return Err(CoreError::TamperedCard { reason: "the card answered isn't the one displayed".into() });
        }
        if !cards::is_option_id(option) || !view.options.iter().any(|o| o == option) {
            return Err(CoreError::refused("the card has no such option"));
        }
        let known: Vec<&str> = card.get("children").and_then(Value::as_array).map(|c| c.iter().filter_map(|x| x.get("id").and_then(Value::as_str)).collect()).unwrap_or_default();
        if children.iter().any(|c| !cards::is_checkbox_id(c) || !known.contains(&c.as_str())) {
            return Err(CoreError::refused("the card has no such checkbox"));
        }
        let at = now_ms() as i64;
        let input = cards::card_answer_signing_input(&view.id, &view.hash, option, at, &children);
        let signature = bytes::b64(&self.identity.answer.sign(input.as_bytes()));
        let mut params = json!({
            "id": view.id, "hash": view.hash, "option": option,
            "proof": { "via": "device", "device": self.identity.id, "at": at, "signature": signature },
        });
        if !children.is_empty() {
            params["children"] = json!(children);
        }
        let r = self.call("card.answer", params).await?;
        let accepted = r.get("accepted").and_then(Value::as_bool).unwrap_or(false);
        if accepted {
            *shown.state.lock().unwrap_or_else(PoisonError::into_inner) = Some("answered".into());
            self.cards.lock().unwrap_or_else(PoisonError::into_inner).resolve(&shown.id, "answered");
        }
        Ok(AnswerOutcome { accepted, computers_reason: r.get("reason").and_then(Value::as_str).map(|s| computers_words(s, 200)) })
    }

    /// The person's message to a session: stamped with this phone's clock and signed with its answer key, as the
    /// desktop app signs (`AnswerKey.signUserMessage`), so a computer that relays it can show the turn is the user's.
    async fn send_message(&self, session: &str, text: &str, client_message_id: &str, images: &[String], files: &[String], wait: bool, reply_to: Option<(&str, Option<Value>)>) -> Result<u64, CoreError> {
        let sent_at = now_ms() as i64;
        let hash = cards::user_message_hash(text, images, files);
        let input = cards::user_message_signing_input(session, client_message_id, &hash, sent_at);
        let signature = bytes::b64(&self.identity.answer.sign(input.as_bytes()));
        let message = user_message(text, client_message_id, sent_at, &signature, images, files, wait, reply_to);
        let r = self.call("session.send", json!({ "id": session, "message": message })).await?;
        r.get("seq").and_then(Value::as_u64).ok_or_else(|| CoreError::protocol("session.send answered no seq"))
    }

    /// Sends `data` in chunks through `method` (`session.stageFile` or `session.stagePicture`): `first` holds the first
    /// request's own fields (a file's name, a picture's type). Each answer must hold strictly more bytes than the last
    /// and no more than were sent, in no more rounds than there are chunks; otherwise, or when the caller stops waiting,
    /// the upload is dropped at the computer.
    /// The chunk size and the most a conversation takes, as its composer offers them (`session.composerOffers`: `files`
    /// or `pictureChunks`). An engine without that door gets the protocol's 512 KiB; a size outside 4 KiB to what fits
    /// one link frame is refused.
    async fn limits_for(&self, session: &str, key: &str, local_max: usize) -> Result<(usize, usize), CoreError> {
        let offers = match self.call("session.composerOffers", json!({ "id": session })).await {
            Ok(r) => r,
            Err(CoreError::Rpc { code: -32601 | -32010, .. }) => return Ok((STAGE_FILE_CHUNK_BYTES, local_max)),
            Err(e) => return Err(e),
        };
        let Some(lim) = offers.get(key).filter(|l| l.is_object()) else {
            return Err(CoreError::refused(if key == "files" { "this conversation takes no files" } else { "this conversation takes no pictures" }));
        };
        let chunk = lim.get("chunkBytes").and_then(Value::as_u64).map(|n| n as usize);
        let Some(chunk) = chunk.filter(|c| (STAGE_CHUNK_MIN..=STAGE_CHUNK_MAX).contains(c)) else {
            return Err(CoreError::protocol("the computer's chunk size isn't one the link carries"));
        };
        let max = lim.get("maxBytes").and_then(Value::as_u64).map_or(local_max, |m| (m as usize).min(local_max));
        Ok((chunk, max))
    }

    async fn upload(self: &Arc<Self>, method: &'static str, session: &str, mut first: serde_json::Map<String, Value>, data: &[u8], limits: (usize, usize)) -> Result<Value, CoreError> {
        use base64::Engine;
        let (chunk_bytes, max) = limits;
        if data.is_empty() || data.len() > max {
            return Err(CoreError::refused(format!("that is more than the computer takes ({} MiB at most)", max >> 20)));
        }
        let b64 = |c: &[u8]| base64::engine::general_purpose::STANDARD.encode(c);
        // Dropped unless disarmed: tells the computer to drop the upload, whatever ended this call.
        struct Drop_ {
            inner: Arc<Inner>,
            method: &'static str,
            session: String,
            upload: Option<String>,
        }
        impl Drop for Drop_ {
            fn drop(&mut self) {
                if let Some(upload) = self.upload.take() {
                    let (inner, method, session) = (self.inner.clone(), self.method, self.session.clone());
                    crate::runtime::handle().spawn(async move {
                        let _ = inner.call(method, json!({ "id": session, "upload": upload, "cancel": true })).await;
                    });
                }
            }
        }
        let mut guard = Drop_ { inner: self.clone(), method, session: session.to_string(), upload: None };
        let chunk_of = |at: usize| &data[at..data.len().min(at + chunk_bytes)];
        first.insert("id".into(), json!(session));
        first.insert("size".into(), json!(data.len()));
        first.insert("dataBase64".into(), json!(b64(chunk_of(0))));
        let mut r = self.call(method, Value::Object(first)).await?;
        let upload = r.get("upload").and_then(Value::as_str).filter(|u| !u.is_empty() && u.len() <= 64).ok_or_else(|| CoreError::protocol("the computer's upload has no id"))?.to_string();
        guard.upload = Some(upload.clone());
        let mut sent = chunk_of(0).len();
        let mut held = 0usize;
        let rounds = data.len().div_ceil(chunk_bytes);
        for _ in 0..rounds {
            let got = r.get("received").and_then(Value::as_u64).map(|n| n as usize);
            if !got.is_some_and(|g| g > held && g <= sent) {
                return Err(CoreError::protocol("the computer's upload didn't move forward"));
            }
            held = got.unwrap();
            if r.get("done").and_then(Value::as_bool) == Some(true) {
                if held != data.len() {
                    return Err(CoreError::protocol("the computer says the upload is done before it has every byte"));
                }
                guard.upload = None;
                return Ok(r);
            }
            if held == data.len() {
                return Err(CoreError::protocol("the computer holds every byte but doesn't say the upload is done"));
            }
            let chunk = chunk_of(held);
            sent = held + chunk.len();
            r = self.call(method, json!({ "id": session, "upload": upload, "offset": held, "dataBase64": b64(chunk) })).await?;
        }
        Err(CoreError::protocol("the computer's upload took more rounds than it has chunks"))
    }

    /// Sends a file for a session's next message in chunks (`session.stageFile`).
    async fn stage_file(self: &Arc<Self>, session: &str, name: &str, data: &[u8]) -> Result<StagedFile, CoreError> {
        let units = name.encode_utf16().count();
        if units == 0 || units > STAGE_NAME_MAX {
            return Err(CoreError::refused("a file's name is 1 to 1024 characters"));
        }
        let mut first = serde_json::Map::new();
        first.insert("name".into(), json!(name));
        let limits = self.limits_for(session, "files", STAGE_FILE_MAX_BYTES).await?;
        let r = self.upload("session.stageFile", session, first, data, limits).await?;
        let path = protocol_path(r.get("path"))?;
        let given = r.get("name").and_then(Value::as_str).unwrap_or(name);
        Ok(StagedFile { computers_name: computers_words(given, 256), path })
    }

    /// One piece of a file, from `offset` on; what it is written onto is the app's, so no file is ever held here whole.
    async fn piece(self: &Arc<Self>, method: &'static str, mut named: Value, offset: u64) -> Result<FilePiece, CoreError> {
        named["offset"] = json!(offset);
        let r = self.call(method, named).await?;
        file_piece(&r, offset)
    }

    /// Sends a picture for a session's next message in chunks (`session.stagePicture`).
    async fn stage_picture(self: &Arc<Self>, session: &str, media_type: &str, data: &[u8]) -> Result<String, CoreError> {
        let mut first = serde_json::Map::new();
        first.insert("mediaType".into(), json!(media_type));
        let limits = self.limits_for(session, "pictureChunks", STAGE_PICTURE_MAX_BYTES).await?;
        let r = self.upload("session.stagePicture", session, first, data, limits).await?;
        protocol_path(r.get("path"))
    }

    fn close(&self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        if let Some(s) = self.session.borrow().clone() {
            s.conn.close(VarInt::from_u32(CLOSE_SHUTDOWN), b"the phone closed the link");
        }
        self.phone.close();
        self.wake.notify_one();
    }
}

/// The id a JSON-RPC answer names, from its first bytes (`{"jsonrpc":"2.0","id":N,...`, as the engine writes it).
fn answered_id(head: &[u8]) -> Option<u64> {
    let text = String::from_utf8_lossy(head);
    let at = text.find("\"id\":")? + 5;
    let digits: String = text[at..].trim_start().chars().take_while(char::is_ascii_digit).collect();
    // Only an answer: a message naming a method is a notification or a request.
    if text[..at].contains("\"method\"") {
        return None;
    }
    digits.parse().ok()
}

async fn keepalive(s: Arc<Session>) {
    let mut tick = tokio::time::interval(Duration::from_millis(1_000));
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            _ = s.conn.closed() => return,
        }
        let now = s.now();
        if now.saturating_sub(s.last_in.load(Ordering::Relaxed)) > IDLE.as_millis() as u64 {
            s.failure.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert("nothing heard from the computer for 20 s");
            s.conn.close(VarInt::from_u32(CLOSE_SUPERSEDED), b"nothing heard from the peer");
            return;
        }
        if now.saturating_sub(s.last_out.load(Ordering::Relaxed)) >= KEEPALIVE.as_millis() as u64 {
            let _ = s.lane_send(&Cbor::Array(vec![Cbor::text("p")])).await;
        }
    }
}

#[uniffi::export]
impl Connection {
    pub fn computer(&self) -> PairedComputer {
        self.inner.computer.clone()
    }

    /// Calls a method the engine lets a `remote` client call; `params_json` and the answer are JSON.
    pub async fn call(&self, method: String, params_json: String) -> Result<String, CoreError> {
        let typed = || CoreError::refused("use the typed private entry call");
        if method == "phone.push" || crate::engine::PRIVATE_CALLS.contains(&method.as_str()) {
            return Err(typed());
        }
        let params: Value = serde_json::from_str(&params_json).map_err(|_| CoreError::invalid("params aren't JSON"))?;
        if crate::engine::is_private(&method, &params) {
            return Err(typed());
        }
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.call(&method, params).await.map(|v| v.to_string()) }).await
    }

    /// The next event, waiting for one; None once the connection is closed and every event was read. Safe to
    /// abandon: an event leaves the queue only when this call returns it.
    pub async fn next_event(&self) -> Option<ConnEvent> {
        self.inner.events.next().await
    }

    /// A card to display, by its id (from `card_requested`'s id, a list, a notification): refused when the computer
    /// answers with another card or one whose hash doesn't match it.
    pub async fn fetch_card(&self, id: String) -> Result<Arc<CardView>, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.fetch_card(&id).await }).await
    }

    /// The person's answer to the card the app displayed, as the core handed it over (`CardView`): signed with this
    /// phone's answer key over the hash of that content. `option` is one of its `options`; `children` the plugin
    /// checkboxes the person left checked (a plugin OK's), empty otherwise.
    pub async fn answer_card(&self, card: Arc<CardView>, option: String, children: Vec<String>) -> Result<AnswerOutcome, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.answer(&card, &option, children).await }).await
    }

    /// Sends the person's message to a session (a bot's conversation or a coding session), signed by this phone.
    /// `images` are paths `session.stageImage` gave; `files` are folder-tree paths (`home/...`, `bots/...`); both are
    /// numbered from 1 in the order given and covered by the signature. `client_message_id` makes a resend the same
    /// message. Returns the message's place in the session.
    pub async fn send_message(&self, session: String, text: String, client_message_id: String, images: Vec<String>, files: Vec<String>) -> Result<u64, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.send_message(&session, &text, &client_message_id, &images, &files, false, None).await }).await
    }

    /// The same message to a bot, as an answer to a message of its conversation (`MessageNote.message`), the person's or the bot's; `on`: the bubble of it
    /// that was held. Neither is in what the phone signs, so an environment whose MOSS doesn't know replies takes it as a message of its own.
    pub async fn send_reply(&self, session: String, text: String, client_message_id: String, images: Vec<String>, files: Vec<String>, reply_to: String, on: Option<crate::engine::HeldBubble>) -> Result<u64, CoreError> {
        crate::engine::need_message(&reply_to)?;
        let on = on.map(|o| o.said()).transpose()?;
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.send_message(&session, &text, &client_message_id, &images, &files, false, Some((&reply_to, on))).await }).await
    }

    /// The same message, but it waits for the running turn's end even where the agent would take it now (`wait`).
    pub async fn send_waiting_message(&self, session: String, text: String, client_message_id: String, images: Vec<String>, files: Vec<String>) -> Result<u64, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.send_message(&session, &text, &client_message_id, &images, &files, true, None).await }).await
    }

    /// Sends a file for the session's next message (`session.stageFile`, in 512 KiB chunks); name it in
    /// `send_message`'s `files` by the returned `path`. A call stopped part way drops the upload at the computer.
    pub async fn stage_file(&self, session: String, name: String, data: Vec<u8>) -> Result<StagedFile, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.stage_file(&session, &name, &data).await }).await
    }

    /// Sends a picture for the session's next message (`session.stagePicture`, in 512 KiB chunks; `media_type` as
    /// `image/png`); name it in `send_message`'s `images` by the returned path.
    /// A piece of a file a reply listed (`session.replyFile`): the entry at `seq`/`n` in this session's log. Only a file such an entry lists; the
    /// environment checks it again at each.
    pub async fn reply_file_piece(&self, session: String, seq: u64, n: u32, offset: u64) -> Result<FilePiece, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.piece("session.replyFile", json!({ "id": session, "seq": seq, "n": n }), offset).await }).await
    }

    /// A piece of what the person attached to their own message at `seq`, by its id in the library.
    pub async fn attached_file_piece(&self, session: String, seq: u64, file: String, offset: u64) -> Result<FilePiece, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.piece("session.replyFile", json!({ "id": session, "seq": seq, "file": file }), offset).await }).await
    }

    /// A piece of a file of the library's list (`library.read`), by its id there.
    pub async fn library_piece(&self, id: String, offset: u64) -> Result<FilePiece, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.piece("library.read", json!({ "id": id, "whole": true, "piece": FILE_PIECE }), offset).await }).await
    }

    pub async fn library_list(&self, ask: crate::engine::LibraryAsk, cursor: Option<String>) -> Result<crate::engine::LibraryPage, CoreError> {
        typed!(self, |i| crate::engine::library_list(&*i, &ask, cursor.as_deref()))
    }

    pub async fn library_space(&self) -> Result<crate::engine::LibrarySpace, CoreError> {
        typed!(self, |i| crate::engine::library_space(&*i))
    }

    /// Deletes files the library keeps, on every environment, by their ids there.
    pub async fn library_remove(&self, files: Vec<String>) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::library_remove(&*i, files))
    }

    /// Sends a picture for the session's next message (`session.stagePicture`, in 512 KiB chunks; `media_type` as
    /// `image/png`); name it in `send_message`'s `images` by the returned path.
    pub async fn stage_image(&self, session: String, media_type: String, data: Vec<u8>) -> Result<String, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.stage_picture(&session, &media_type, &data).await }).await
    }

    // The engine's calls both apps make, typed (`engine.rs`). `call` stays for what isn't typed yet.

    /// `bot.list`, each bot with its face (`bot.records`).
    pub async fn bots(&self) -> Result<Vec<crate::engine::Bot>, CoreError> {
        typed!(self, |i| i.bots())
    }
    pub async fn bot_summaries(&self) -> Result<Vec<crate::engine::BotSummary>, CoreError> {
        typed!(self, |i| crate::engine::bot_summaries(&*i))
    }
    /// `bot.order`: the person's own order of their bots; `None` from an engine without it.
    pub async fn bot_order(&self) -> Result<Option<crate::engine::BotOrder>, CoreError> {
        typed!(self, |i| crate::engine::read_bot_order(&*i))
    }
    /// `bot.setOrder`: keeps it, whole; what is kept comes back, or `None` as above.
    pub async fn set_bot_order(&self, order: crate::engine::BotOrder) -> Result<Option<crate::engine::BotOrder>, CoreError> {
        typed!(self, |i| crate::engine::set_bot_order(&*i, order))
    }
    /// `bot.conversation`: a page of the bot's conversation, oldest first; `before` a `seq`, `limit` 1 to 500.
    pub async fn conversation(&self, bot: String, before: Option<i64>, limit: u32) -> Result<crate::engine::MessagePage, CoreError> {
        typed!(self, |i| crate::engine::conversation(&*i, &bot, before, limit))
    }
    /// `bot.markRead`, up to `at` (epoch ms).
    pub async fn mark_read(&self, bot: String, at: i64) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::mark_read(&*i, &bot, at))
    }
    /// `session.read`, up to the event `up_to`: the person has seen the coding session that far.
    pub async fn session_seen(&self, session: String, up_to: i64) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::session_seen(&*i, &session, up_to))
    }
    /// `session.react`: the person's reaction to one piece (`ReactionMark.piece`) of a message of a bot's conversation (`MessageNote.message`); none takes it
    /// back. `words`: what the piece says.
    pub async fn react(&self, session: String, message: String, piece: String, emoji: Option<String>, words: String) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::react(&*i, &session, &message, &piece, emoji, &words))
    }
    /// `session.thread`: a thread of replies, found from any message in it, as a page.
    pub async fn thread(&self, session: String, message: String) -> Result<crate::engine::MessagePage, CoreError> {
        typed!(self, |i| crate::engine::thread(&*i, &session, &message))
    }
    /// `mcpApp.open`: the page a message or a tool's result names, for the app's closed-off web view.
    pub async fn open_page(&self, session: String, call: String) -> Result<crate::pages::OpenPage, CoreError> {
        typed!(self, |i| crate::pages::open(&*i, &session, &call))
    }
    /// `mcpApp.request`: one message of that page. `pressed`: the app saw the person's own press in it just before, never the page's word.
    pub async fn page_message(&self, session: String, call: String, message: String, pressed: bool) -> Result<crate::pages::PageReply, CoreError> {
        typed!(self, |i| crate::pages::message(&*i, &session, &call, &message, pressed))
    }
    pub async fn sessions(&self) -> Result<Vec<crate::engine::SessionRow>, CoreError> {
        typed!(self, |i| crate::engine::sessions(&*i))
    }
    /// `session.history`: a page of a session's log, oldest first.
    pub async fn history(&self, session: String, before: Option<i64>, limit: u32) -> Result<crate::engine::MessagePage, CoreError> {
        typed!(self, |i| crate::engine::history(&*i, &session, before, limit))
    }
    /// `session.interrupt`: Stop.
    pub async fn stop(&self, session: String) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::stop(&*i, &session))
    }
    /// `session.setModel` (with its effort).
    pub async fn set_model(&self, session: String, model: String, effort: Option<String>) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::set_model(&*i, &session, &model, effort))
    }
    /// `session.setIcon`: the person's icon for a session (a short name from the app's own set); `None` clears it.
    pub async fn set_session_icon(&self, session: String, icon: Option<String>) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::set_session_icon(&*i, &session, icon))
    }
    /// `session.setLevel`: a coding session's approval level (`read-only`, `ask`, `ask-risky`, `accept-edits` or `automatic`), or `plan`.
    pub async fn set_session_level(&self, session: String, level: String, confirmed: bool) -> Result<crate::engine::LevelOutcome, CoreError> {
        typed!(self, |i| crate::engine::set_session_level(&*i, &session, &level, confirmed))
    }
    pub async fn set_mode(&self, session: String, option: String, mode: String) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::set_mode(&*i, &session, &option, &mode))
    }
    /// `session.composerOffers`.
    pub async fn composer_offers(&self, session: String) -> Result<crate::engine::ComposerOffers, CoreError> {
        typed!(self, |i| crate::engine::composer(&*i, &session))
    }
    /// The questions open in a session, in the order asked (`session.openQuestions`; the newest 200 events of its log
    /// on an engine without it).
    pub async fn open_questions(&self, session: String) -> Result<Vec<crate::engine::AskQuestion>, CoreError> {
        typed!(self, |i| crate::engine::open_questions_of(&*i, &session))
    }
    /// The question waiting in a session: the newest open one (see `open_questions`).
    pub async fn pending_question(&self, session: String) -> Result<Option<crate::engine::AskQuestion>, CoreError> {
        typed!(self, |i| crate::engine::pending_question(&*i, &session))
    }
    /// `session.answer`: each answer keyed by its question's text, exactly as asked.
    pub async fn answer_question(&self, session: String, call_id: String, answers: HashMap<String, String>) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::answer_question(&*i, &session, &call_id, answers))
    }
    /// Skips a bot's open question: no answers; the bot is told it was skipped. Only the person does this.
    pub async fn skip_question(&self, session: String, call_id: String) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::skip_question(&*i, &session, &call_id))
    }
    /// Follows a conversation live (`session.attach`), from `since` when given: the newest place in its log.
    pub async fn attach(&self, session: String, since: Option<u64>) -> Result<u64, CoreError> {
        typed!(self, |i| crate::engine::attach(&*i, &session, since))
    }
    /// Stops following a conversation (`session.detach`).
    pub async fn detach(&self, session: String) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::detach(&*i, &session))
    }
    /// `notices.list`: the engine's notices, newest first, and how many are unseen.
    pub async fn notices(&self) -> Result<crate::engine::NoticeList, CoreError> {
        typed!(self, |i| crate::engine::notices(&*i))
    }
    /// `notices.seen`: one notice, or every one when `id` is None. How many changed.
    pub async fn notices_seen(&self, id: Option<String>) -> Result<u32, CoreError> {
        typed!(self, |i| crate::engine::notices_seen(&*i, id))
    }
    /// `notices.dismiss`: one notice, or every one when `id` is None. How many were removed.
    pub async fn notices_dismiss(&self, id: Option<String>) -> Result<u32, CoreError> {
        typed!(self, |i| crate::engine::notices_dismiss(&*i, id))
    }
    /// The person's environments, asked of this one (`device.environments`) and proven by their signed statements (`group.rs`): the ones that belong are
    /// in `paired_computers` from then on, the ones that are out are not. Ask again when `device_changed` or `device_removed` comes. When this
    /// environment, or this phone, turns out to be out, the link ends as removed.
    pub async fn read_environments(&self) -> Result<crate::group::GroupChange, CoreError> {
        typed!(self, |i| async move {
            let answer = i.call("device.environments", json!({})).await?;
            let (storage, me, asked) = (i.storage.clone(), i.identity.id.clone(), i.computer.clone());
            let change = tokio::task::spawn_blocking(move || crate::group::take_in(&storage, &me, &asked, &answer)).await.map_err(|_| CoreError::storage("the environments could not be read"))??;
            if change.self_out || change.gone.contains(&i.computer.id) {
                i.emit(ConnEvent::Revoked);
                i.close();
            }
            Ok(change)
        })
    }
    /// Tells this environment that another of the phone's keys is this phone too (`device.samePhone`), so its person sees one phone and removes it whole.
    /// False: it doesn't know that key yet; say it again when `device_changed` comes.
    pub async fn say_same_phone(&self, other: crate::group::SamePhone) -> Result<bool, CoreError> {
        typed!(self, |i| async move {
            match i.call("device.samePhone", json!({ "publicKey": other.public_key, "sig": other.sig })).await {
                Ok(_) => Ok(true),
                Err(CoreError::Rpc { code: -32004, .. }) => Ok(false),
                Err(e) => Err(e),
            }
        })
    }
    /// Tells this environment which of its entries this phone had before it was paired anew (`device.replacesPhone`), in the words of the key it had, so
    /// its person sees the phone once. What the environment took, doesn't know or refuses is dropped; an older MOSS hears it another time.
    pub async fn say_replaced(&self) -> Result<(), CoreError> {
        typed!(self, |i| async move {
            for said in crate::group::replaced(&i.storage, &i.computer.id)? {
                match i.call("device.replacesPhone", json!({ "publicKey": said.public_key, "sig": said.sig })).await {
                    Ok(_) | Err(CoreError::Rpc { code: -32004 | -32600 | -32602, .. }) => crate::group::drop_replaced(&i.storage, &i.computer.id, Some(&said))?,
                    Err(CoreError::Rpc { code: -32601, .. }) => return Ok(()),
                    Err(e) => return Err(e),
                }
            }
            Ok(())
        })
    }
    /// The features the paired environment named in `protocol.hello` (for example `"settings.list"`).
    pub fn features(&self) -> Vec<String> {
        self.inner
            .session
            .borrow()
            .as_ref()
            .map(|s| s.features.lock().unwrap_or_else(PoisonError::into_inner).clone())
            .unwrap_or_default()
    }
    /// The MOSS version the paired environment runs, as it said in `protocol.hello`; none while the link is down.
    pub fn server_version(&self) -> Option<String> {
        self.inner.session.borrow().as_ref().and_then(|s| s.server_version.lock().unwrap_or_else(PoisonError::into_inner).clone())
    }
    pub async fn register_push(&self, seed: Vec<u8>, token: String, environment: String) -> Result<crate::push::PushKey, CoreError> {
        typed!(self, |i| crate::push::register(&*i, &i.computer, &i.identity.id, seed, token, environment))
    }

    pub async fn push_presence(&self, front: bool, off: bool) -> Result<Option<crate::push::PushWaiting>, CoreError> {
        typed!(self, |i| crate::push::presence(&*i, front, off))
    }

    pub async fn secret_pending(&self) -> Result<Vec<crate::engine::SecretPrompt>, CoreError> {
        typed!(self, |i| crate::engine::secret_pending(&*i))
    }

    pub async fn secret_refuse(&self, request: String) -> Result<bool, CoreError> {
        typed!(self, |i| crate::engine::secret_refuse(&*i, &request))
    }

    pub async fn secret_submit(&self, request: String, value: String) -> Result<bool, CoreError> {
        typed!(self, |i| crate::engine::secret_submit(&*i, &request, value))
    }

    /// What a card that asks to unlock an environment's screen is drawn with (`unlock.about`); None once it is over, or from an older engine.
    pub async fn unlock_about(&self, card: String) -> Result<Option<crate::unlock::UnlockAbout>, CoreError> {
        typed!(self, |i| crate::unlock::about(&*i, &card))
    }

    /// The password typed on it, sealed to the environment it opens (`unlock.enter`). Sent once, on the live link, before the card's answer.
    pub async fn unlock_enter(&self, card: String, about: crate::unlock::UnlockAbout, password: String, keep: bool) -> Result<crate::unlock::UnlockEntered, CoreError> {
        typed!(self, |i| crate::unlock::enter(&*i, &card, &about, password, keep))
    }

    /// `secret.save`: adds or replaces a saved secret from Settings. Sent once, on the live link; a failure says a fixed sentence.
    pub async fn secret_save(&self, name: String, purpose: String, value: String) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::secret_save(&*i, &name, &purpose, value))
    }
    /// `plugin.auth.signIn` with a key: whether the provider's key was taken. Sent once, on the live link; a failure says a fixed sentence.
    pub async fn provider_browser(&self, plugin: String, index: u32) -> Result<Option<String>, CoreError> {
        typed!(self, |i| crate::engine::provider_browser(&*i, &plugin, index))
    }
    pub async fn provider_key(&self, plugin: String, index: u32, key: String) -> Result<bool, CoreError> {
        typed!(self, |i| crate::engine::provider_key(&*i, &plugin, index, key))
    }

    /// `settings.list`: every environment's settings (or one's). Refused as not offered when the engine's hello lacks `"settings.list"`.
    pub async fn settings_list(&self, computer: Option<String>) -> Result<Vec<crate::engine::SettingsComputerList>, CoreError> {
        self.settings_read(computer, false).await
    }
    /// The same for a page of settings that is open: every environment's, each whole as soon as it is known (`settings_changed` says so).
    pub async fn settings_look(&self) -> Result<Vec<crate::engine::SettingsComputerList>, CoreError> {
        self.settings_read(None, true).await
    }
    /// `settings.choices`: a long choice list (`choicesFrom`) from the environment that owns the entry.
    pub async fn settings_choices(&self, computer: String, list: String) -> Result<crate::engine::SettingChoices, CoreError> {
        typed!(self, |i| crate::engine::settings_choices(&*i, &computer, &list))
    }
    /// `settings.set`: changes one setting on the environment that owns it; answers with the updated entry.
    pub async fn settings_set(&self, computer: String, id: String, value: crate::engine::SettingValue, confirmed: bool) -> Result<crate::engine::SettingsEntry, CoreError> {
        typed!(self, |i| crate::engine::settings_set(&*i, &computer, &id, value, confirmed))
    }
    /// `settings.set` for a setting that is a key: the value, or None to remove it. Sent once, on the live link; a failure says a fixed sentence.
    pub async fn settings_secret(&self, computer: String, id: String, value: Option<String>) -> Result<crate::engine::SettingsEntry, CoreError> {
        typed!(self, |i| crate::engine::settings_secret(&*i, &computer, &id, value))
    }
    /// The ids of the cards pending now (`card.list`).
    pub async fn pending_card_ids(&self) -> Result<Vec<String>, CoreError> {
        typed!(self, |i| crate::engine::pending_card_ids(&*i))
    }
    /// How a card was settled (`card.get`'s outcome and option), read back after an answer timed out.
    pub async fn card_outcome(&self, id: String) -> Result<crate::engine::CardOutcome, CoreError> {
        typed!(self, |i| crate::engine::card_outcome(&*i, &id))
    }
    pub async fn backends(&self, computer: Option<String>) -> Result<Vec<crate::engine::AgentBackend>, CoreError> {
        typed!(self, |i| crate::engine::backends(&*i, computer))
    }
    /// Whether files of a conversation can be opened now, by the ids their entries carry (at most 40 are asked). An older MOSS has no such call.
    pub async fn library_files(&self, ids: Vec<String>) -> Result<Vec<crate::engine::KeptFile>, CoreError> {
        typed!(self, |i| crate::engine::library_files(&*i, ids))
    }
    /// The small picture of a file of the library; one a message carries by `k.` and its id. An older MOSS has no such call.
    pub async fn library_preview(&self, id: String) -> Result<Option<String>, CoreError> {
        typed!(self, |i| crate::engine::library_preview(&*i, &id))
    }
    pub async fn start_options(&self, backend: String, computer: Option<String>) -> Result<crate::engine::BackendOptions, CoreError> {
        typed!(self, |i| crate::engine::start_options(&*i, &backend, computer))
    }
    pub async fn recent_start(&self) -> Result<crate::engine::RecentStart, CoreError> {
        typed!(self, |i| crate::engine::recent_start(&*i))
    }
    /// `agent.start`: the new session's id.
    pub async fn start_session(&self, request: crate::engine::StartRequest) -> Result<crate::engine::StartedSession, CoreError> {
        typed!(self, |i| crate::engine::start_session(&*i, request))
    }

    pub async fn phone_features(&self) -> Result<crate::engine::PhoneFeatures, CoreError> {
        typed!(self, |i| crate::engine::phone_features(&*i))
    }

    pub async fn start_private(&self, computer: String, model: Option<String>, effort: Option<String>) -> Result<String, CoreError> {
        typed!(self, |i| crate::engine::start_private(&*i, &computer, model, effort))
    }

    pub async fn close_private(&self, session: String) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::close_private(&*i, &session))
    }

    pub async fn delete_coding_session(&self, session: String, confirmed: bool) -> Result<Vec<String>, CoreError> {
        typed!(self, |i| crate::engine::delete_coding_session(&*i, &session, confirmed))
    }

    pub async fn tool_previews(&self, session: String, call: String, after: i64) -> Result<Vec<crate::engine::ToolPreview>, CoreError> {
        typed!(self, |i| crate::engine::tool_previews(&*i, &session, &call, after))
    }

    pub async fn find_files(&self, session: String, query: String, mode: String, cursor: Option<String>) -> Result<crate::engine::PhoneFileMatches, CoreError> {
        typed!(self, |i| crate::engine::find_files(&*i, &session, &query, &mode, cursor))
    }

    pub async fn create_library_file(&self, name: String, extension: String) -> Result<crate::engine::NewLibraryFile, CoreError> {
        typed!(self, |i| crate::engine::create_library_file(&*i, &name, &extension))
    }

    pub async fn start_project(&self, request: crate::engine::StartRequest, name: String) -> Result<crate::engine::StartedSession, CoreError> {
        typed!(self, |i| crate::engine::start_project(&*i, request, &name))
    }

    pub async fn finish_project(&self, session: String) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::finish_project(&*i, &session))
    }
    /// `models.list` (a session's, or the user's).
    pub async fn models(&self, session: Option<String>) -> Result<crate::engine::ModelsList, CoreError> {
        typed!(self, |i| crate::engine::models_list(&*i, session))
    }
    /// `bot.create` from a phone: a name, a model and what the bot should do (blank: not sent).
    pub async fn create_bot(&self, name: String, model: Option<String>, instructions: Option<String>) -> Result<crate::engine::Bot, CoreError> {
        typed!(self, |i| crate::engine::create_bot(&*i, &name, model, instructions))
    }
    /// `command.list`.
    pub async fn commands(&self) -> Result<Vec<crate::engine::PluginCommand>, CoreError> {
        typed!(self, |i| crate::engine::commands(&*i))
    }
    /// `command.run`.
    pub async fn run_command(&self, name: String) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::run_command(&*i, &name))
    }

    /// The next thing the computer's `browser.phone` stream brings (a request `{id, method, params}`, or its end), waiting
    /// for one; None once the connection is closed. Safe to abandon.
    pub async fn next_phone_item(&self) -> Option<PhoneBrowserItem> {
        self.inner.phone.next().await
    }

    /// Sends the computer one JSON object on its `browser.phone` stream: an answer `{id, ok, value | error}` or a tab
    /// event. Refused (offline) while the computer has no such stream open.
    pub fn send_phone_message(&self, json: String) -> Result<(), CoreError> {
        self.inner.phone.send(&json)
    }

    /// `browser.watchable`: the tabs of an environment the person may watch from here, read-only. `on`: its name; None: the one this phone is linked to.
    /// The same of every call below with `on`: another one's pages and screen come through the one this phone is linked to.
    pub async fn watchable(&self, on: Option<String>) -> Result<Vec<crate::engine::WatchableTab>, CoreError> {
        typed!(self, |i| crate::engine::watchable(&*i, on.as_deref()))
    }
    /// Starts watching a tab (`browser.stream`; H.264 or JPEG, never VP8) and waits for the computer's stream. Take its
    /// frames with `TabWatch::next_frame` and acknowledge each; `stop` it when done. One watch per tab at a time.
    /// `max_kbps` caps the bitrate (50 to 50000); None lets the computer choose.
    pub async fn watch_tab(&self, tab: String, max_kbps: Option<u32>, on: Option<String>) -> Result<Arc<TabWatch>, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.watch_tab(&tab, max_kbps, false, on).await }).await
    }
    /// The same as whole pictures, never video: for a phone that has no decoder for the video.
    pub async fn watch_tab_pictures(&self, tab: String, on: Option<String>) -> Result<Arc<TabWatch>, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.watch_tab(&tab, None, true, on).await }).await
    }

    /// `screen.displays`: an environment's displays the person may watch and drive from here, and why the list is empty
    /// when it is empty for a reason.
    pub async fn screen_displays(&self, on: Option<String>) -> Result<crate::engine::ScreenDisplays, CoreError> {
        typed!(self, |i| crate::engine::screen_displays(&*i, on.as_deref()))
    }
    /// `screen.bot`: what a bot does on an environment's screen now, with the newest picture it took itself unless that is the one numbered `after`.
    pub async fn bot_screen(&self, bot: String, after: Option<u64>, on: Option<String>) -> Result<crate::engine::BotScreenNow, CoreError> {
        typed!(self, |i| crate::engine::bot_screen_now(&*i, &bot, after, on.as_deref()))
    }
    /// `screen.giveBack`: the bot or the session goes on with the screen this phone took over (`ScreenWatch::take_from`). Works after the watch was stopped, too.
    pub async fn give_back_screen(&self, worker: crate::engine::ScreenWorker, on: Option<String>) -> Result<(), CoreError> {
        typed!(self, |i| crate::engine::give_back_screen(&*i, &worker, on.as_deref()))
    }
    /// `screen.works`: every bot and coding session at a computer now, on any of the person's environments, without the pictures.
    pub async fn screen_works(&self) -> Result<Vec<crate::engine::ScreenWork>, CoreError> {
        typed!(self, |i| crate::engine::screen_works(&*i))
    }
    /// `screen.work`: what one of them does on an environment now, with the newest picture it took itself unless that is the one numbered `after`.
    pub async fn screen_work(&self, worker: crate::engine::ScreenWorker, after: Option<u64>, on: Option<String>) -> Result<crate::engine::ScreenWorkNow, CoreError> {
        typed!(self, |i| crate::engine::screen_work_now(&*i, &worker, after, on.as_deref()))
    }
    /// Starts watching a display (`screen.watch`) and waits for the computer's stream, then opens the control stream.
    /// Take its frames with `ScreenWatch::next_frame` and acknowledge each; drive it with `send_input`; `stop` it when done.
    /// One watch per display at a time. `max_kbps` caps the bitrate (50 to 50000); None lets the computer choose.
    /// `codecs`: what this phone's own system says it can decode beyond H.264 Baseline (`hevc`, `h264-high`); an older computer leaves them out.
    pub async fn watch_screen(&self, display: u32, max_kbps: Option<u32>, codecs: Vec<String>, on: Option<String>) -> Result<Arc<ScreenWatch>, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.watch_screen(display, max_kbps, false, codecs, on).await }).await
    }
    /// The same as whole pictures (about one a second), never video: for a phone that has no decoder for the video.
    pub async fn watch_screen_pictures(&self, display: u32, on: Option<String>) -> Result<Arc<ScreenWatch>, CoreError> {
        let inner = self.inner.clone();
        crate::runtime::spawn(async move { inner.watch_screen(display, None, true, Vec::new(), on).await }).await
    }

    /// The link's state now (`next_event` tells each change).
    pub fn state(&self) -> LinkState {
        *self.inner.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// How it stands with reaching the computer, for the screen that waits for it.
    pub fn reach(&self) -> Reach {
        self.inner.reach()
    }

    /// The app is in front of the person, or was put away. In front, two dials are never more than 5 s apart, so a
    /// computer that comes back is found by itself; away, the wait grows to minutes. True until the app says otherwise.
    /// Coming back starts the tries again; `network_changed` is what dials.
    pub fn in_front(&self, front: bool) {
        if !self.inner.front.swap(front, Ordering::AcqRel) && front {
            let mut t = self.inner.tries();
            *t = Tries { since_ms: crate::clock::now_ms(), unanswered: t.unanswered, back: true, ..Tries::default() };
        }
    }

    /// The person asked to try again: everything from the start, on a fresh network endpoint, as when the app opens. A
    /// link that is up is only checked (`network_changed`).
    pub fn try_again(&self) {
        if self.inner.session.borrow().is_none() {
            *self.inner.tries() = Tries { since_ms: crate::clock::now_ms(), fresh: true, ..Tries::default() };
        }
        self.network_changed();
    }

    /// The link's own log since this was last asked: plain lines, with no address, key or code in them.
    pub fn take_log(&self) -> Vec<String> {
        self.inner.log.lock().unwrap_or_else(PoisonError::into_inner).drain(..).collect()
    }

    /// The OS reported a network change or a wake, or the app came back to the front: re-dial now instead of waiting out
    /// the backoff — an attempt still dialling or saying its hello is given up at once and dialled again. A connection
    /// that has heard nothing for two keep-alive intervals is closed at once; one that has is probed: the computer is
    /// asked for a small existing read, and if no frame at all comes back within the window (2 s direct, 4 s over a
    /// relay) the connection is closed and dialled again, once.
    pub fn network_changed(&self) {
        if let Some(s) = self.inner.session.borrow().clone() {
            if s.now().saturating_sub(s.last_in.load(Ordering::Relaxed)) > 2 * KEEPALIVE.as_millis() as u64 {
                s.conn.close(VarInt::from_u32(CLOSE_SUPERSEDED), b"stale after a network change");
            } else {
                let inner = self.inner.clone();
                crate::runtime::handle().spawn(async move { inner.probe(s).await });
            }
        }
        // iroh looks at the phone's network again: its own check for a sleep is off on phones.
        let inner = self.inner.clone();
        crate::runtime::handle().spawn(async move {
            if let Some((_, ep)) = inner.endpoints.current(&inner.identity).await {
                ep.network_change().await;
            }
        });
        self.inner.wake.notify_one();
    }

    /// Ends the link for good; `next_event` then ends with `Closed`.
    pub fn disconnect(&self) {
        self.inner.close();
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.inner.close();
    }
}

/// The person's message as `session.send` takes it; `wait` is said only by one told to wait for the running turn's end, `replyTo` by an answer to a message.
#[allow(clippy::too_many_arguments)]
fn user_message(text: &str, client_message_id: &str, sent_at: i64, signature: &str, images: &[String], files: &[String], wait: bool, reply_to: Option<(&str, Option<Value>)>) -> Value {
    let mut message = json!({
        "text": text, "clientMessageId": client_message_id, "sentAt": sent_at, "signature": signature,
        "images": cards::numbered(images), "files": cards::numbered(files),
    });
    if wait {
        message["wait"] = json!(true);
    }
    if let Some((to, on)) = reply_to {
        message["replyTo"] = json!(to);
        if let Some(on) = on {
            message["replyOn"] = on;
        }
    }
    message
}

#[cfg(test)]
mod message_tests {
    use super::*;

    #[test]
    fn a_message_says_wait_only_when_it_was_told_to() {
        let waits = user_message("later", "m1", 5, "sig", &[], &["received/a.pdf".into()], true, None);
        assert_eq!((waits["wait"].as_bool(), waits["text"].as_str(), waits["files"][0]["n"].as_u64()), (Some(true), Some("later"), Some(1)));
        let now = user_message("now", "m2", 5, "sig", &[], &[], false, None);
        assert!(now.get("wait").is_none() && now.get("replyTo").is_none());
        let answers = user_message("at what time?", "m3", 5, "sig", &[], &[], false, Some(("m18-k3f9z", None)));
        assert!(answers["replyTo"] == "m18-k3f9z" && answers.get("replyOn").is_none());
        let on = crate::engine::HeldBubble { piece: "3".into(), words: Some(" Can you sign in there today? ".into()) };
        let one = user_message("tonight", "m4", 5, "sig", &[], &[], false, Some(("m18-k3f9z", Some(on.said().unwrap()))));
        assert_eq!(one["replyOn"], json!({ "piece": "3", "words": "Can you sign in there today?" }));
        assert!(crate::engine::HeldBubble { piece: "the last".into(), words: None }.said().is_err());
    }
}
