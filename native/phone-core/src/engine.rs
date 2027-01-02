//! The engine's calls both phone apps make, typed: the ONE place that reads the engine's JSON for them
//! (`packages/protocol/src`: `bots.ts`, `sessions.ts`, `agents.ts`, `events.ts`, `plugins.ts`).
//!
//! Decoding is defensive and never panics across the FFI: an unknown field is ignored; an unknown kind or state is an
//! `Other { value }` case; an item missing what identifies it (its id) or holding an id that isn't one is dropped;
//! a malformed answer as a whole is `CoreError::Protocol`. Text a person reads (names, titles, messages, labels) is
//! drawn by the one visible-text rule (`visible::sealed_escape`, hidden characters as escapes) and capped. A value the
//! phone hands back to the engine (an id, a model, an effort, a folder) is never rewritten: one that isn't clean is
//! dropped instead. `tests/vectors.rs` decodes the protocol's own fixtures and schema-checked samples with these.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::cards::{is_bot_id, is_session_id};
use crate::error::CoreError;
use crate::names::computers_words;
use crate::visible::{sealed_escape, unshown};

// ---------------------------------------------------------------------------------------------------------------
// Readers that never throw
// ---------------------------------------------------------------------------------------------------------------

fn get<'a>(v: &'a Value, k: &str) -> Option<&'a Value> {
    v.get(k).filter(|x| !x.is_null())
}

fn raw_str<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    get(v, k).and_then(Value::as_str)
}

/// Display text: a string, or a `Text` map by language (`en`, else the first string), drawn by the visible-text rule.
fn text_of(v: Option<&Value>, max: usize) -> Option<String> {
    let s = match v? {
        Value::String(s) => s.as_str(),
        Value::Object(m) => m.get("en").and_then(Value::as_str).or_else(|| m.values().find_map(Value::as_str))?,
        _ => return None,
    };
    // Cut before escaping, so an escape is never cut in half.
    Some(sealed_escape(&s.chars().take(max).collect::<String>(), false))
}

/// A hidden character prose can't hold: the visible-text rule's set less tab, line feed and carriage return.
fn prose_unshown(c: char) -> bool {
    !matches!(c, '\t' | '\n' | '\r') && unshown(c)
}

fn text(v: &Value, k: &str, max: usize) -> Option<String> {
    text_of(get(v, k), max)
}

/// A protocol value the phone may hand back (a model, an effort, a backend, a folder): as it came, or None when it
/// holds a hidden character or is longer than the protocol allows.
fn value(v: &Value, k: &str, max_units: usize) -> Option<String> {
    let s = raw_str(v, k)?;
    (!s.is_empty() && s.encode_utf16().count() <= max_units && !s.chars().any(unshown)).then(|| s.to_string())
}

/// A question's call id as the engine sent it (it is handed back): non-empty, at most `max` bytes, nothing hidden.
fn call_id(v: &Value, k: &str, max: usize) -> Option<String> {
    raw_str(v, k).filter(|c| !c.is_empty() && c.len() <= max && !c.chars().any(unshown)).map(str::to_string)
}

fn int(v: &Value, k: &str) -> Option<i64> {
    let n = get(v, k)?;
    n.as_i64().or_else(|| n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 9.0e15).map(|f| f as i64))
}

fn boolean(v: &Value, k: &str) -> Option<bool> {
    get(v, k).and_then(Value::as_bool)
}

fn arr<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    get(v, k).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

fn strings(v: &Value, k: &str, max_units: usize) -> Vec<String> {
    arr(v, k).iter().filter_map(|x| x.as_str()).filter(|s| !s.is_empty() && s.encode_utf16().count() <= max_units && !s.chars().any(unshown)).map(str::to_string).collect()
}

/// An enum value we don't know, kept for the app to show plainly.
fn other(s: &str) -> String {
    sealed_escape(&s.chars().take(64).collect::<String>(), false)
}

/// An environment's sentence for the person, whole.
pub(crate) fn said(s: &str) -> String {
    sealed_escape(&s.chars().take(500).collect::<String>(), false)
}

fn answer_of(r: &Value, what: &str) -> Result<(), CoreError> {
    if r.is_object() {
        Ok(())
    } else {
        Err(CoreError::protocol(format!("the computer's answer to {what} isn't one")))
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Bots
// ---------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum BotState {
    Idle,
    Thinking,
    Asleep,
    Paused,
    Other { value: String },
}

impl BotState {
    fn of(s: &str) -> Self {
        match s {
            "idle" => Self::Idle,
            "thinking" => Self::Thinking,
            "asleep" => Self::Asleep,
            "paused" => Self::Paused,
            x => Self::Other { value: other(x) },
        }
    }
}

/// A bot's face pins (`BotFace`), as plain values the app maps to its drawing (unknown ones it ignores).
#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct BotFace {
    pub shape: Option<String>,
    pub color: Option<String>,
    pub eyes: Option<String>,
    pub temper: Option<String>,
    pub material: Option<String>,
    pub seed: Option<u32>,
}

fn face(v: Option<&Value>) -> Option<BotFace> {
    let v = v?;
    v.is_object().then(|| BotFace {
        shape: value(v, "shape", 32),
        color: value(v, "color", 64),
        eyes: value(v, "eyes", 32),
        temper: value(v, "temper", 32),
        material: value(v, "material", 32),
        seed: int(v, "seed").and_then(|n| u32::try_from(n).ok()),
    })
}

/// A bot (`BotView` from `bot.list` and `bot_changed`; `BotRecordView` from `bot.create`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Bot {
    pub id: String,
    pub name: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub face: Option<BotFace>,
    /// None for a record that says no state (a bot just made reads as idle to the app).
    pub state: Option<BotState>,
    pub computer: Option<String>,
    pub main_session: String,
    /// The still picture of its character (a `data:image/…;base64,…` address), where it has one.
    pub portrait: Option<String>,
}

/// The most of a character's still picture: more is none.
const PORTRAIT_MAX: usize = 24_000;

/// A record's `portrait`: a small picture in the text itself, never an address to fetch.
fn portrait(v: &Value) -> Option<String> {
    let s = raw_str(v, "portrait")?;
    let (kind, data) = s.strip_prefix("data:image/")?.split_once(";base64,")?;
    let whole = matches!(kind, "webp" | "png" | "jpeg") && !data.is_empty() && data.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='));
    (s.len() <= PORTRAIT_MAX && whole).then(|| s.to_string())
}

pub fn bot(v: &Value) -> Option<Bot> {
    let id = raw_str(v, "id").filter(|i| is_bot_id(i))?.to_string();
    let main_session = raw_str(v, "mainSession").filter(|s| is_session_id(s))?.to_string();
    Some(Bot {
        name: text(v, "name", 200).unwrap_or_else(|| id.clone()),
        model: value(v, "model", 200),
        effort: value(v, "effort", 32),
        face: face(get(v, "face")),
        state: raw_str(v, "state").map(BotState::of),
        computer: text(v, "computer", 63),
        portrait: portrait(v),
        id,
        main_session,
    })
}

#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum MessageFrom {
    User,
    Bot,
    Note,
    Other { value: String },
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct BotLast {
    pub text: String,
    pub from: MessageFrom,
    pub at: i64,
}

/// A bot's row in the list (`bot.summaries`, `bot_summary_changed`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct BotSummary {
    pub id: String,
    pub last: Option<BotLast>,
    pub unread: bool,
}

/// The person's own order of their bots (`bot.order`, `bot_order_changed`), one for the whole environment. `others` is there from
/// the first time they moved a bot; before that the others stand by their last message.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct BotOrder {
    pub pinned: Vec<String>,
    pub others: Option<Vec<String>>,
}

const BOTS_MAX: usize = 1024;

pub fn bot_order(v: &Value) -> Option<BotOrder> {
    let ids = |k: &str| get(v, k).and_then(Value::as_array).map(|a| a.iter().take(BOTS_MAX).filter_map(Value::as_str).filter(|i| is_bot_id(i)).map(str::to_string).collect::<Vec<_>>());
    Some(BotOrder { pinned: ids("pinned")?, others: ids("others") })
}

pub fn summary(v: &Value) -> Option<BotSummary> {
    let id = raw_str(v, "id").filter(|i| is_bot_id(i))?.to_string();
    let last = get(v, "last").and_then(|l| {
        Some(BotLast {
            text: text(l, "text", 400)?,
            from: match raw_str(l, "from").unwrap_or("note") {
                "user" => MessageFrom::User,
                "bot" => MessageFrom::Bot,
                "note" => MessageFrom::Note,
                x => MessageFrom::Other { value: other(x) },
            },
            at: int(l, "at")?,
        })
    });
    Some(BotSummary { id, last, unread: boolean(v, "unread").unwrap_or(false) })
}

// ---------------------------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum SessionKind {
    Bot,
    SideThread,
    Agent,
    Coding,
    Other { value: String },
}

#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum SessionStatus {
    Starting,
    Ready,
    Prompting,
    Cancelling,
    Idle,
    Stopped,
    Failed,
    Other { value: String },
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct NeedsYou {
    pub cards: i64,
    pub questions: i64,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Waiting {
    pub tasks: i64,
    pub children: i64,
    /// The app the person is using, which the session waits for.
    pub app: Option<String>,
}

/// A session's row (`SessionView`, from `session.list`, `session.get` and `session_changed`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SessionRow {
    pub id: String,
    pub kind: SessionKind,
    pub bot: Option<String>,
    pub parent: Option<String>,
    pub computer: String,
    pub title: Option<String>,
    pub status: SessionStatus,
    /// `sign-in`, `crashed`, `stalled`, `error`, or another the app shows plainly.
    pub failure: Option<String>,
    pub started_at: i64,
    pub updated_at: i64,
    pub backend: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// Its folder (the computer's folder-tree path), as given.
    pub root: Option<String>,
    pub branch: Option<String>,
    pub changes: Option<i64>,
    pub needs_you: Option<NeedsYou>,
    pub waiting: Option<Waiting>,
    pub archived: bool,
    /// The icon the person chose for it (`SessionIcon`: a short name; the app draws the ones it has and its default for any
    /// other). `None`: none chosen. Kept last, with a default, so a constructor written before it still compiles.
    #[uniffi(default = None)]
    pub icon: Option<String>,
    /// The coding session's own approval level (`SessionView.level`: one of `SESSION_LEVELS`). `None`: not given, or a value this
    /// core does not know (a newer engine's, an older one's absence): the session then follows its computer's level and the phone
    /// shows it read only. Set by `set_session_level`. While it plans (`SessionView.planning`, which the engine
    /// keeps at read-only): `plan:` and the level it goes on with once the person starts its plan.
    #[uniffi(default = None)]
    pub level: Option<String>,
    #[uniffi(default = false)]
    pub pinned: bool,
    #[uniffi(default = None)]
    pub project_id: Option<String>,
    #[uniffi(default = None)]
    pub project_name: Option<String>,
    /// A side chat (`SessionView.sideOf`): the coding session it stands beside. It is that session's, never one of its own: the
    /// app shows it there, and leaves it out of its lists of sessions. The engine tells of side chats because the hello names
    /// `SIDE_CHATS_FEATURE`.
    #[uniffi(default = None)]
    pub side_of: Option<String>,
    /// The person put it somewhere in their list (`SessionView.under`): under the session `under` names, or at the top level with none. `false`: it stands
    /// where it came from (`parent`, `started_by`).
    #[uniffi(default = false)]
    pub placed: bool,
    #[uniffi(default = None)]
    pub under: Option<String>,
    /// The last of its events (`seq`) the person has seen, on whichever device (`SessionView.seen`): what came after it is new.
    /// `None`: they never opened it, or an older engine, which doesn't keep it.
    #[uniffi(default = None)]
    pub seen: Option<i64>,
    /// A chat (`SessionView.chat`): a session in a folder of its own that says nothing to a person. The apps show it as a chat, with no folder.
    #[uniffi(default = false)]
    pub chat: bool,
    /// Another version of a chat (`SessionView.chat.version`): a message of the person's was written anew, and this one goes on from there.
    #[uniffi(default = None)]
    pub version: Option<ChatVersion>,
    /// The session it goes on from (`SessionView.branchOf`): it stands under that one until the person puts it elsewhere.
    #[uniffi(default = None)]
    pub branch_of: Option<String>,
    /// The session whose agent started this one (`SessionView.startedBy`), of the person's own sessions: it stands under that one until they put it
    /// elsewhere. `None`: nobody's, or a member of a project, which stands in its project.
    #[uniffi(default = None)]
    pub started_by: Option<String>,
    /// A sentence of a reply, independent of the counts of cards that really wait.
    #[uniffi(default = None)]
    pub input_question: Option<InputQuestion>,
    /// The card its agent left as it ended its turn (`SessionView.closing`).
    #[uniffi(default = None)]
    pub closing: Option<ClosingCard>,
    #[uniffi(default = None)]
    pub label: Option<String>,
    #[uniffi(default = None)]
    pub transcript: Option<String>,
    #[uniffi(default = false)]
    pub unread: bool,
    #[uniffi(default = false)]
    pub private_chat: bool,
    #[uniffi(default = None)]
    pub turn_tokens: Option<i64>,
    #[uniffi(default = None)]
    pub pins_at: Option<i64>,
    #[uniffi(default = None)]
    pub many_agents: Option<ManyAgents>,
    #[uniffi(default = None)]
    pub terminals: Option<Vec<SessionTerminal>>,
    #[uniffi(default = None)]
    pub repository: Option<String>,
    #[uniffi(default = None)]
    pub shows: Option<SessionPanelRequest>,
    #[uniffi(default = None)]
    pub pulls: Option<Vec<PhonePull>>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct PhonePull {
    pub number: i64,
    pub repo: String,
    pub state: String,
    pub checks: Option<String>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ManyAgents {
    pub call: String,
    pub running: i64,
    pub finished: i64,
    pub tokens: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SessionTerminal {
    pub id: String,
    pub title: String,
    pub running: bool,
    pub away: bool,
    pub code: Option<i64>,
    pub seq: Option<i64>,
    pub at: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SessionPanelRequest {
    pub n: i64,
    pub what: String,
    pub path: Option<String>,
    pub url: Option<String>,
    pub tab: Option<String>,
}

/// Half-open UTF-16 range in the message numbered seq.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct InputQuestion {
    pub seq: i64,
    pub start: i64,
    pub end: i64,
}

/// The card an agent left as it ended its turn: where things stand, and at most one question with short answers. Gone once the person writes, puts it
/// away (`session.putAway`), or a new turn begins.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ClosingCard {
    /// What `session.putAway` names.
    pub id: String,
    pub recap: String,
    #[uniffi(default = None)]
    pub ask: Option<String>,
    /// Answers to `ask`, the recommended one first: a press sends its words as the person's message, exactly as they are shown.
    #[uniffi(default = [])]
    pub actions: Vec<String>,
}

fn closing_card(v: &Value) -> Option<ClosingCard> {
    let id = raw_str(v, "id").filter(|i| !i.is_empty() && i.len() <= 64 && !i.chars().any(unshown))?.to_string();
    let recap = text(v, "recap", 600)?;
    let ask = text(v, "ask", 240);
    // Answers without their question say nothing.
    let actions = if ask.is_none() { Vec::new() } else { arr(v, "actions").iter().take(4).filter_map(|a| a.as_str()).map(|a| sealed_escape(&a.chars().take(80).collect::<String>(), false)).filter(|a| !a.trim().is_empty()).collect() };
    Some(ClosingCard { id, recap, ask, actions })
}

/// All versions of a chat are one chat to the person: they have `root` in common, the first one.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ChatVersion {
    pub root: String,
    /// The version whose message was written anew.
    pub from: String,
    /// How many records the two share: in each, the person's first message at that place or later is the one with two versions.
    pub at: i64,
    /// Files in the chat's folder were changed after that message, and are here as they are now.
    pub files: bool,
}

/// Named in `protocol.hello`'s features: this app shows side chats under their session (`packages/protocol/src/roles.ts`).
pub const SIDE_CHATS_FEATURE: &str = "side-chats";

/// `SessionIcon`: `^[a-z][a-z0-9-]{0,31}$`.
pub fn is_session_icon(s: &str) -> bool {
    let b = s.as_bytes();
    (1..=32).contains(&b.len()) && b[0].is_ascii_lowercase() && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

pub fn session_row(v: &Value) -> Option<SessionRow> {
    let id = raw_str(v, "id").filter(|i| is_session_id(i))?.to_string();
    let kind = match raw_str(v, "kind").unwrap_or("") {
        "bot" => SessionKind::Bot,
        "side-thread" => SessionKind::SideThread,
        "agent" => SessionKind::Agent,
        "coding" => SessionKind::Coding,
        x => SessionKind::Other { value: other(x) },
    };
    let status = match raw_str(v, "status").unwrap_or("") {
        "starting" => SessionStatus::Starting,
        "ready" => SessionStatus::Ready,
        "prompting" => SessionStatus::Prompting,
        "cancelling" => SessionStatus::Cancelling,
        "idle" => SessionStatus::Idle,
        "stopped" => SessionStatus::Stopped,
        "failed" => SessionStatus::Failed,
        x => SessionStatus::Other { value: other(x) },
    };
    // Membership is additive. A malformed pair never hides an otherwise readable session.
    let project = get(v, "project").filter(|_| kind == SessionKind::Coding).and_then(|p| {
        let lead = raw_str(p, "id").filter(|id| is_session_id(id))?;
        let name = value(p, "name", 120).filter(|s| !s.trim().is_empty())?;
        Some((lead.to_owned(), name))
    });
    let (project_id, project_name) = project.unzip();
    let started_by = get(v, "startedBy").filter(|b| project_id.is_none() && raw_str(b, "kind") == Some("session"))
        .and_then(|b| raw_str(b, "session")).filter(|s| is_session_id(s) && *s != id).map(str::to_string);
    Some(SessionRow {
        started_by,
        label: text(v, "label", 40),
        transcript: value(v, "transcript", 16).filter(|s| matches!(s.as_str(), "short" | "standard" | "all")),
        unread: boolean(v, "unread") == Some(true),
        private_chat: boolean(v, "private") == Some(true),
        turn_tokens: int(v, "turnTokens").filter(|n| *n > 0),
        pins_at: int(v, "pins"),
        many_agents: get(v, "manyAgents").and_then(|a| Some(ManyAgents {
            call: value(a, "call", 128)?, running: int(a, "running")?.max(0), finished: int(a, "finished")?.max(0),
            tokens: int(a, "tokens").filter(|n| *n >= 0),
        })),
        terminals: get(v, "terminals").and_then(Value::as_array).map(|tabs| tabs.iter().take(32).filter_map(|t| Some(SessionTerminal {
            id: value(t, "id", 128)?, title: text(t, "title", 120)?, running: boolean(t, "running")?,
            away: boolean(t, "away") == Some(true), code: int(t, "code"),
            seq: get(t, "line").and_then(|l| int(l, "seq")), at: get(t, "line").and_then(|l| int(l, "at")),
        })).collect()),
        shows: get(v, "shows").and_then(|s| Some(SessionPanelRequest {
            n: int(s, "n")?, what: value(s, "what", 32)?, path: value(s, "path", 4096), url: value(s, "url", 4096), tab: value(s, "tab", 128),
        })),
        project_id,
        project_name,
        side_of: raw_str(v, "sideOf").filter(|id| is_session_id(id)).map(str::to_string),
        branch_of: raw_str(v, "branchOf").filter(|id| is_session_id(id)).map(str::to_string),
        placed: v.get("under").is_some_and(|u| u.is_null() || u.as_str().is_some_and(is_session_id)),
        under: raw_str(v, "under").filter(|id| is_session_id(id)).map(str::to_string),
        seen: int(v, "seen").filter(|n| *n >= 0),
        input_question: get(v, "inputQuestion").and_then(|q| {
            let seq = int(q, "seq")?;
            let start = int(q, "start")?;
            let end = int(q, "end")?;
            (seq >= 0 && start >= 0 && end > start).then_some(InputQuestion { seq, start, end })
        }),
        closing: get(v, "closing").and_then(closing_card),
        chat: get(v, "chat").is_some_and(Value::is_object),
        // A malformed one never hides the chat: it stands as a chat of its own.
        version: get(v, "chat").and_then(|c| get(c, "version")).and_then(|c| {
            let of = |k: &str| raw_str(c, k).filter(|id| is_session_id(id)).map(str::to_string);
            Some(ChatVersion { root: of("root")?, from: of("from")?, at: int(c, "at").filter(|n| *n >= 0)?, files: boolean(c, "files") == Some(true) })
        }),
        kind,
        bot: raw_str(v, "bot").filter(|b| is_bot_id(b)).map(str::to_string),
        parent: raw_str(v, "parent").filter(|p| is_session_id(p)).map(str::to_string),
        computer: text(v, "computer", 63).unwrap_or_default(),
        title: text(v, "title", 200),
        status,
        failure: raw_str(v, "failure").map(other),
        started_at: int(v, "startedAt").unwrap_or(0),
        updated_at: int(v, "updatedAt").unwrap_or(0),
        backend: value(v, "backend", 128),
        model: value(v, "model", 200),
        effort: value(v, "effort", 32),
        root: value(v, "root", 4096),
        branch: text(v, "branch", 256),
        repository: text(v, "repository", 200),
        pulls: get(v, "prs").and_then(Value::as_array).map(|rows| rows.iter().take(100).filter_map(|row| Some(PhonePull {
            number: int(row, "number").filter(|n| *n > 0)?, repo: text(row, "repo", 200)?,
            state: value(row, "state", 32)?, checks: value(row, "checks", 32),
        })).collect()),
        changes: int(v, "changes"),
        needs_you: get(v, "needsYou").map(|n| NeedsYou { cards: int(n, "cards").unwrap_or(0), questions: int(n, "questions").unwrap_or(0) }),
        waiting: get(v, "waiting").map(|w| Waiting { tasks: int(w, "tasks").unwrap_or(0), children: int(w, "children").unwrap_or(0), app: text(w, "app", 200) }),
        archived: boolean(v, "archived").unwrap_or(false),
        pinned: boolean(v, "pinned").unwrap_or(false),
        icon: raw_str(v, "icon").filter(|i| is_session_icon(i)).map(str::to_string),
        level: known(v, "level").map(|own| match get(v, "planning") {
            Some(p) => known(p, "then").map_or_else(|| PLAN_LEVEL.to_string(), |then| format!("{PLAN_LEVEL}:{then}")),
            None => own,
        }),
        id,
    })
}

// ---------------------------------------------------------------------------------------------------------------
// A session's log: what a conversation shows
// ---------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct QuestionOption {
    pub label: String,
    pub description: Option<String>,
    /// A preview drawn beside the option (a diff, a scheme), when it has one.
    pub preview: Option<String>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Question {
    /// The question's text; `answer_question` keys each answer by it, exactly as the engine sent it, so a hidden character is
    /// still in it: the screen draws it through its own visible-text rule.
    pub question: String,
    pub header: Option<String>,
    /// Empty: answered by typing alone; otherwise a menu, with a free-text box too.
    pub options: Vec<QuestionOption>,
    pub multi_select: bool,
    pub placeholder: Option<String>,
    /// The finished plan the question asks about (a coding session that plans): its markdown, drawn in the conversation; the answers start it
    /// or keep the session planning. `None`: an ordinary question.
    #[uniffi(default = None)]
    pub plan: Option<String>,
}

/// A question waiting in a conversation (`question_asked`), answered by `answer_question`.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct AskQuestion {
    pub call_id: String,
    pub questions: Vec<Question>,
    /// The log record that asked it, and when.
    pub seq: u64,
    pub asked_at: i64,
    /// The engine takes a skip of it (`session.openQuestions`' `canSkip`). An older engine says nothing: `false`.
    #[uniffi(default = false)]
    pub can_skip: bool,
}

/// How a background agent ended (`agent_finished`'s `stopReason`). A value this build doesn't know is `Other`: the app
/// says "ended" for it, never "finished".
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum AgentEnd {
    EndTurn,
    Refusal,
    Cancelled,
    Stopped,
    Stalled,
    SignIn,
    Crashed,
    Error,
    Other { value: String },
}

fn agent_end(reason: Option<&str>) -> AgentEnd {
    match reason {
        Some("end_turn") => AgentEnd::EndTurn,
        Some("refusal") => AgentEnd::Refusal,
        Some("cancelled") => AgentEnd::Cancelled,
        Some("stopped") => AgentEnd::Stopped,
        Some("stalled") => AgentEnd::Stalled,
        Some("sign-in") => AgentEnd::SignIn,
        Some("crashed") => AgentEnd::Crashed,
        Some("error") => AgentEnd::Error,
        x => AgentEnd::Other { value: x.map(other).unwrap_or_default() },
    }
}

/// What a bot can't say itself: no internet (the message waits, or the model MOSS runs answered), an allowance or a plan used up, a model that has ended.
#[derive(Clone, Copy, Debug, PartialEq, uniffi::Enum)]
pub enum WarningKind { WaitingForInternet, LocalModel, WaitingForAllowance, Plan, ModelEnded }

fn warning_kind(v: &Value) -> Option<WarningKind> {
    Some(match raw_str(v, "warning")? {
        "waiting_for_internet" => WarningKind::WaitingForInternet,
        "local_model" => WarningKind::LocalModel,
        "waiting_for_allowance" => WarningKind::WaitingForAllowance,
        "model_ended" => WarningKind::ModelEnded,
        _ => return None,
    })
}

/// The engine's own note that the person's plan is nearly used up.
fn is_plan_note(v: &Value) -> bool {
    raw_str(v, "label") == Some("Paused by itself") && get(v, "from").and_then(|f| raw_str(f, "kind")) == Some("core")
}

/// What one event of a session's log is, for a conversation. Kinds a conversation doesn't draw (tool calls, deltas,
/// status records) are `Other` with their type, never dropped silently.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum ItemKind {
    /// A session offered to the person in the conversation, and the decision that replaces it.
    SessionProposal { proposal: String, state: String, title: String, task: Option<String>, root: Option<String>, worktree: bool, session: Option<String>, conversation: bool },
    /// The person's message (`user_message`); `device` names the device it came from, when the engine says.
    /// `answers_question` is the `callId` of a bot's open question this message answers or skips (`answersQuestion`):
    /// the conversation draws it as that question's answer, from the question's own record, never from these words.
    /// `disposition` is what the engine did with it when it arrived (`queued`: it waits for the next turn).
    /// `files`: what they attached, drawn as a reply's files are, with the state `attached`; fetched by `file` (`attached_file`).
    User { text: String, device: Option<String>, answers_question: Option<String>, disposition: Option<Disposition>, files: Vec<ReplyFile> },
    /// The bot's or the agent's reply (`assistant_message`), with the pictures its Markdown images named.
    /// `page`: a connector's page a bot sent with it (`open_page`); `text` says what matters where it can't be shown.
    Assistant { text: String, files: Vec<ReplyFile>, page: Option<crate::pages::SentPage> },
    /// The files one `send_file` call showed (`reply_files`), at the call's place.
    ReplyFiles { files: Vec<ReplyFile>, caption: Option<String> },
    /// A message from another bot (`bot_message`).
    FromBot { bot: Option<String>, text: String },
    /// A message from another session (`session_message`).
    FromSession { session: Option<String>, text: String },
    /// A plugin's message (`plugin_message`).
    FromPlugin { text: String },
    /// A background agent's message while it works (`agent_message`): `agent` is its session id. It has no end.
    Agent { agent: Option<String>, text: String },
    /// A background agent's end (`agent_finished`): its session id, its backend (`claude-code`, as the engine says it:
    /// the app names it), how it ended and its report (empty when it left none).
    AgentFinished { agent: Option<String>, backend: Option<String>, end: AgentEnd, text: String },
    /// A note (`note`). `approval` is the structured outcome of a bot's command that waited for the person (the core's
    /// "Command approval" note): the apps draw it in their own words and ignore `label` and `text` then.
    SavedSecret { name: String },
    Note { label: Option<String>, text: String, approval: Option<CommandApproval>, told: Option<Told> },
    /// `continuity_warning` of a kind the person should know, or the engine's note about their plan: a card in a bot's conversation, a line in a coding session.
    /// `told`: its words by their key, for this and the notes and steps of MOSS's own.
    Warning { warning: WarningKind, text: String, told: Option<Told> },
    /// Something went wrong in the turn (`agent_error`).
    TurnError { text: String, shorten: bool, details: Option<String>, code: Option<String> },
    /// A turn ended (`turn_completed`): `end_turn`, `aborted`, `error`.
    TurnEnded { reason: String },
    QuestionAsked { question: AskQuestion },
    /// A question closed (`question_resolved`). `by` is who closed it (`user`, `aborted`, …, as the engine says);
    /// `skipped`: the person skipped a bot's open question (nothing chosen: draw it "Skipped", never as answered);
    /// `to_bot`: the answer went to the bot as the person's message; `cause`: why an aborted one ended
    /// (`engine-stopped`: the engine went away while it waited, not the person). `answers`: what the person gave for each
    /// question they answered, which the apps draw as their message (the message's own words are written for the bot).
    QuestionResolved { call_id: String, by: Option<String>, skipped: bool, to_bot: bool, cause: Option<String>, end: QuestionEnd, answers: Vec<QuestionAnswer> },
    /// A turn started (`turn_started`): the seqs of the messages it starts with (empty on a log written before the field).
    /// `tells_sent`: they only stopped waiting; a `MessageDelivery` `Taken` says when the model has them. Without it (an
    /// older environment or log) the start says both.
    TurnStarted { messages: Vec<u64>, tells_sent: bool },
    /// Messages already shown changed how they stand (`message_delivery`), named by the seq each was first shown as.
    MessageDelivery { messages: Vec<u64>, state: DeliveryState, why: Option<String> },
    /// A coding agent a bot started is up (`agent_opened`): its session id, its backend, the environment it runs on and what it was started for.
    AgentOpened { agent: String, backend: Option<String>, computer: Option<String>, title: Option<String> },
    /// A bot's agent start MOSS refused before anything began (`agent_start_refused`).
    AgentStartRefused { backend: String, reason: String },
    /// One reasoning block: `live` while it streams (`thinking_delta`), done when it closes (`thinking_block`, which
    /// replaces the live row with the same `block_id`). `title` is the engine's (the provider's own action or note, else
    /// the engine's rule-based one), on one line; none: the app says "Thinking" or "Thought". `text` is the block's
    /// reasoning, only on the closing block (a live delta's text is never kept here); `hidden`: the provider kept it
    /// hidden. A delta's `title` absent means unchanged, never cleared.
    Thinking { block_id: String, live: bool, title: Option<String>, text: String, hidden: bool, truncated: bool, duration_ms: Option<i64> },
    /// What a bot is doing right now, in the engine's plain words, while its turn runs (`turn_step`, live only); none: it
    /// has answered, and there is no line until the next step.
    TurnStep { text: Option<String>, told: Option<Told> },
    /// The next whole bubbles of the answer a bot is writing (`reply_bubble`, live only): Markdown that follows what came before
    /// it, or, with `first`, begins the answer. The answer itself (`Assistant`) begins with the same words and takes its place.
    /// `reply_to`, with the first one: the answer is a reply to that message.
    ReplyBubble { text: String, first: bool, reply_to: Option<ReplyNote> },
    /// A bot corrected a message of its own (`message_changed`), while the conversation is open: `text` takes the place of the words of the item whose
    /// `note.message` is `message` (of a `ReplyFiles`, of its caption). `of`: the seq that item was shown under. A page has the message corrected already.
    MessageChanged { message: String, of: u64, text: String },
    /// A reaction to a message, the person's or the bot's own (`message_reaction`); `emoji` none: taken back. The bot has one for the
    /// message, the person one for each `piece` of it (`ReactionMark.piece`): a new one takes the old one's place. `of` is the item it stands on.
    MessageReaction { message: String, of: u64, by_person: bool, piece: String, emoji: Option<String> },
    /// In a page, where a message stood that its sender took back (`message_gone`; `note.message` is its id). Live, it is a `MessageDelivery` with `TakenBack`.
    MessageGone { by_person: bool },
    /// The model a coding session asks gave no answer (`continuity_warning`, `connection_problem`): one for each time it was out of reach,
    /// however often it was asked again meanwhile. What the engine writes beside it is left out: the app says it in its own words.
    ConnectionProblem,
    /// A task a coding session ran in the background is over (`bg_task_exited`); one with no title is `Other`. The engine's later note about it
    /// names the same `task` (`SessionItem.report_of`).
    TaskEnded { task: Option<String>, title: String, end: TaskEnd },
    /// A coding session was made shorter (`continuity_warning`, `compacted`): how many tokens it had, where the engine measured it.
    Compacted { tokens: Option<u64> },
    /// The provider is asked again for the turn that runs (`provider_retry`): the `attempt`th time of `most`, after `wait_ms`. Live only, in no
    /// page; the provider's own words are left out.
    Retrying { attempt: u32, most: u32, wait_ms: u64 },
    Other { kind: String },
}

/// How a background task of a coding session ended.
#[derive(Clone, Copy, Debug, PartialEq, uniffi::Enum)]
pub enum TaskEnd {
    Completed,
    Failed,
    /// It was stopped, which is neither.
    Stopped,
}

/// The longest title of a background task (the protocol's).
const TASK_TITLE_MAX: usize = 300;

fn task_ended(v: &Value) -> Option<ItemKind> {
    // One line, as a turn's step.
    let title = sealed_escape(&cap_units(raw_str(v, "title")?, TASK_TITLE_MAX).split_whitespace().collect::<Vec<_>>().join(" "), false);
    let end = if boolean(v, "killed") == Some(true) {
        TaskEnd::Stopped
    } else if boolean(v, "failed") == Some(true) || int(v, "exitCode").is_some_and(|code| code != 0) {
        TaskEnd::Failed
    } else {
        TaskEnd::Completed
    };
    (!title.is_empty()).then(|| ItemKind::TaskEnded { task: call_id(v, "taskId", 256), title, end })
}

fn retrying(v: &Value) -> Option<ItemKind> {
    let count = |k: &str| int(v, k).filter(|n| *n > 0).and_then(|n| u32::try_from(n).ok());
    Some(ItemKind::Retrying { attempt: count("attempt")?, most: count("maxRetries")?, wait_ms: int(v, "retryDelayMs").unwrap_or(0).max(0) as u64 })
}

/// What a message of a bot's conversation is besides its words, as it stands when it is read (the protocol's `MessageStamp`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct MessageNote {
    /// Its id, which a reply to it, a reaction and a correction name; of files sent with a message, that message's.
    pub message: String,
    /// The message it answers.
    pub reply_to: Option<ReplyNote>,
    /// The person's reactions, each on its piece, and the bot's own on the whole message.
    pub person: Vec<ReactionMark>,
    pub bot: Option<String>,
    /// When the bot corrected it last; the words are the corrected ones.
    pub edited: Option<i64>,
    /// These files were sent with the message `message`, in one.
    pub with_message: bool,
}

/// Which message one answers (the protocol's `MessageReply`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ReplyNote {
    pub message: String,
    /// The first message of that thread of replies: all with the same one, and that one itself, are one thread.
    pub thread: String,
    /// How the message it answers begins, as it stands now, for when it isn't loaded; none from an older engine.
    pub said: Option<ReplySaid>,
    /// Which bubble of it is answered; none: the message as a whole.
    pub on: Option<HeldBubble>,
}

/// One bubble of a message, held to answer it (the protocol's `MessageReplyOn`): which piece (`ReactionMark.piece`), and what it says, its own name first
/// where it isn't words.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct HeldBubble {
    pub piece: String,
    pub words: Option<String>,
}

impl HeldBubble {
    /// As `session.send` takes it.
    pub(crate) fn said(&self) -> Result<Value, CoreError> {
        if !message_piece(&self.piece) {
            return Err(CoreError::refused("that isn't a piece of a message"));
        }
        let mut on = json!({ "piece": self.piece });
        if let Some(words) = self.words.as_deref().and_then(piece_words) {
            on["words"] = json!(words);
        }
        Ok(on)
    }
}

/// What a piece says, as long as the protocol takes it (300 units); none for nothing.
fn piece_words(words: &str) -> Option<String> {
    let mut said = String::new();
    for c in words.trim().chars() {
        if said.encode_utf16().count() + c.len_utf16() > 300 {
            break;
        }
        said.push(c);
    }
    (!said.is_empty()).then_some(said)
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ReplySaid {
    pub by_person: bool,
    pub text: String,
    /// Its files' names.
    pub files: Vec<String>,
    pub taken_back: bool,
}

/// The person's reaction to one piece of a message (the protocol's `MessagePiece`): "0" and up, the nth piece a reply is cut into (`Markdown.pieces`,
/// `replyPieces`); "f1" and up, a file of it by its `n`.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ReactionMark {
    pub piece: String,
    pub emoji: String,
}

fn message_piece(s: &str) -> bool {
    let n = s.strip_prefix('f').unwrap_or(s);
    (1..=3).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()) && (n == s || n.len() < 3) && (!n.starts_with('0') || s == "0")
}

fn reply_note(v: &Value) -> Option<ReplyNote> {
    let to = get(v, "replyTo")?;
    let said = get(to, "said").and_then(|s| {
        let by_person = match raw_str(s, "by")? { "person" => true, "bot" => false, _ => return None };
        Some(ReplySaid { by_person, text: text(s, "text", 300).unwrap_or_default(), files: strings(s, "files", 260), taken_back: boolean(s, "takenBack").unwrap_or(false) })
    });
    let on = get(to, "on").and_then(|o| Some(HeldBubble { piece: raw_str(o, "piece").filter(|p| message_piece(p))?.to_string(), words: text(o, "words", 300) }));
    Some(ReplyNote { message: message_named(to, "message")?, thread: message_named(to, "thread")?, said, on })
}

/// The person's reactions on a message; from an engine without pieces, the one there is stands on the first bubble.
fn reaction_marks(v: &Value) -> Vec<ReactionMark> {
    let Some(pieces) = get(v, "pieces").and_then(Value::as_object) else {
        return emoji(v, "person").map(|emoji| ReactionMark { piece: "0".into(), emoji }).into_iter().collect();
    };
    pieces.keys().filter(|p| message_piece(p)).filter_map(|p| Some(ReactionMark { piece: p.clone(), emoji: emoji(get(v, "pieces")?, p)? })).collect()
}

/// A message's id (the protocol's `MessageId`).
pub(crate) fn message_id(s: &str) -> bool {
    let Some((place, mark)) = s.strip_prefix('m').and_then(|r| r.split_once('-')) else { return false };
    (1..=15).contains(&place.len()) && place.bytes().all(|b| b.is_ascii_digit()) && mark.len() == 5 && mark.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
}

fn message_named(v: &Value, key: &str) -> Option<String> {
    raw_str(v, key).filter(|m| message_id(m)).map(str::to_string)
}

/// One emoji of a reaction, as the engine keeps it (at most the protocol's 32 units).
fn emoji(v: &Value, key: &str) -> Option<String> {
    raw_str(v, key).filter(|e| !e.is_empty() && e.encode_utf16().count() <= 32 && !e.is_ascii()).map(str::to_string)
}

fn message_note(v: &Value) -> Option<MessageNote> {
    let reactions = get(v, "reactions").unwrap_or(&Value::Null);
    Some(MessageNote {
        message: message_named(v, "message")?,
        reply_to: reply_note(v),
        person: reaction_marks(reactions),
        bot: emoji(reactions, "bot"),
        edited: int(v, "edited"),
        with_message: message_named(v, "of").is_some(),
    })
}

/// One file a reply showed the person (`ReplyFile` as the phone receives it: its name, kind, state and size, and
/// a picture's small preview — never a path). `picture` draws inline when a preview rode along; the full file is
/// fetched on a tap (`session.replyFile`, by this item's `seq` and this entry's `n`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ReplyFile {
    pub n: u32,
    pub name: String,
    pub picture: bool,
    /// `ok`, `too_large` or `unchecked` as the engine recorded it; `attached`: the person's own.
    pub state: String,
    pub size: Option<u64>,
    /// Base64 JPEG, at most the engine's preview cap; `None` draws a card.
    pub preview: Option<String>,
    /// Its id in the library, when the library keeps it: `library_files` says whether it can be opened now.
    pub file: Option<String>,
    /// How large a picture the person sent is shown, when its message says it: its place has that shape before `library_preview` answers.
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// The sender's own words for this one, shown with it.
    pub title: Option<String>,
    pub caption: Option<String>,
}

/// A file's id in the library (`KeptFileId`).
fn kept_file_id(id: &str) -> bool {
    id.strip_prefix("file_").is_some_and(|h| h.len() == 32 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

/// Whether a file of a conversation can be opened now (`KeptFileState`). `state`: `ready`; `away`, only on `on`, which is off; `deleted` from the
/// library by the person; `none`, not kept, or a state this phone doesn't know: it is opened as ever.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct KeptFile {
    pub id: String,
    pub state: String,
    /// The environment it lies on; an older MOSS says it only of one that is `away`.
    pub on: Option<String>,
    pub size: Option<u64>,
}

/// The most ids one `library.files` takes.
const KEPT_ASKED: usize = 40;

pub async fn library_files(c: &impl Caller, ids: Vec<String>) -> Result<Vec<KeptFile>, CoreError> {
    let ids: Vec<String> = ids.into_iter().filter(|i| kept_file_id(i)).take(KEPT_ASKED).collect();
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let r = c.call_json("library.files", json!({ "ids": ids })).await?;
    answer_of(&r, "library.files")?;
    Ok(arr(&r, "files")
        .iter()
        .take(KEPT_ASKED)
        .filter_map(|f| {
            let id = raw_str(f, "id").filter(|i| ids.iter().any(|a| a == i))?.to_string();
            let state = raw_str(f, "state").filter(|s| ["ready", "away", "deleted"].contains(s)).unwrap_or("none").to_string();
            Some(KeptFile { id, state, on: text(f, "on", 64).filter(|t| !t.is_empty()), size: int(f, "size").and_then(|n| u64::try_from(n).ok()) })
        })
        .collect())
}

/// A picture small enough to come beside its message: base64, within the engine's own cap.
fn small_picture(v: &Value, key: &str) -> Option<String> {
    raw_str(v, key).filter(|p| !p.is_empty() && p.len() <= 90_000 && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')).map(str::to_string)
}

/// The small picture (base64 JPEG) of one file of the library, by its id in the list; one a message carries by `k.` and its id. None when there is
/// none, or it can't be had now.
pub async fn library_preview(c: &impl Caller, id: &str) -> Result<Option<String>, CoreError> {
    let r = c.call_json("library.preview", json!({ "id": id })).await?;
    answer_of(&r, "library.preview")?;
    Ok(small_picture(&r, "picture"))
}

/// One file of the library's list (`library.list`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct LibraryItem {
    pub id: String,
    pub name: String,
    /// `page`, `document`, `sheet`, `slides`, `picture`, `video`, `sound` or `file`.
    pub kind: String,
    pub at: i64,
    pub size: Option<u64>,
    /// The environment it lies on; `off`: that one can't be reached now, and it is nowhere else.
    pub on: String,
    pub off: bool,
    /// What it is of: a session's title or a bot's name.
    pub of: Option<String>,
    /// The session it leads to, a chat or not; and the bot whose conversation or agent it is of, by its id.
    pub session: Option<String>,
    pub chat: bool,
    pub bot: Option<String>,
    /// The person sent it; the person made it in the library.
    pub attached: bool,
    pub own: bool,
    /// Its ids among the files the library keeps: only such a one can be deleted there.
    pub kept: Vec<String>,
}
/// What of the library is asked for: words of a name, kinds, whose (`bots`, `sessions` or `person`), one bot's by its id, and the order (`oldest` or
/// `name`; none: newest first).
#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct LibraryAsk {
    pub words: String,
    pub kinds: Vec<String>,
    pub by: Option<String>,
    pub bot: Option<String>,
    pub sort: Option<String>,
    #[uniffi(default = None)]
    pub session: Option<String>,
    #[uniffi(default = None)]
    pub computer: Option<String>,
    #[uniffi(default = None)]
    pub origin: Option<String>,
}
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct LibraryPage {
    pub items: Vec<LibraryItem>,
    pub next: Option<String>,
    /// The list is brought up to date meanwhile: asked again in a moment, it may have more.
    pub asking: bool,
}
/// `library.space`: what the kept files take on `on`. `waiting`: how many lie only on another environment and are still being copied.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct LibrarySpace {
    pub on: String,
    pub bytes: u64,
    pub waiting: u32,
}

/// Whose a listed file is: what the person sent or made, a session's or an agent's, or a bot's.
fn library_by(i: &LibraryItem) -> &'static str {
    if i.attached || i.own { "person" } else if i.bot.is_some() && i.session.is_none() { "bots" } else { "sessions" }
}

pub async fn library_list(c: &impl Caller, ask: &LibraryAsk, cursor: Option<&str>) -> Result<LibraryPage, CoreError> {
    let mut p = json!({ "limit": 60 });
    if let Some(id) = &ask.session {
        if !is_session_id(id) { return Err(CoreError::protocol("invalid library session")); }
        p["session"] = json!(id);
    }
    if let Some(name) = &ask.computer {
        if name.len() > 63 || !name.split('-').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric())) {
            return Err(CoreError::protocol("invalid library computer"));
        }
        p["computer"] = json!(name);
    }
    for kind in &ask.kinds {
        if !matches!(kind.as_str(), "page" | "document" | "sheet" | "slides" | "picture" | "video" | "sound" | "file") {
            return Err(CoreError::protocol("invalid library kind"));
        }
    }
    if !ask.kinds.is_empty() { p["kinds"] = json!(ask.kinds); }
    if let Some(by) = &ask.by { p["by"] = json!(by); }
    if let Some(bot) = &ask.bot { p["bot"] = json!(bot); }
    if let Some(origin) = ask.origin.as_deref() {
        if !matches!(origin, "own" | "sessions") { return Err(CoreError::protocol("invalid library origin")); }
        p["from"] = json!(origin);
    }
    if let Some(sort) = ask.sort.as_deref() {
        if !matches!(sort, "newest" | "oldest" | "name") { return Err(CoreError::protocol("invalid library sort")); }
        p["sort"] = json!(sort);
    }
    let words: String = ask.words.trim().chars().take(100).collect();
    if !words.is_empty() { p["query"] = json!(words); }
    if let Some(at) = cursor { p["cursor"] = json!(at); }
    let r = c.call_json("library.list", p).await?;
    answer_of(&r, "library.list")?;
    let items = arr(&r, "items").iter().take(100).filter_map(|i| {
        let kept = get(i, "kept");
        Some(LibraryItem {
            id: raw_str(i, "id").filter(|x| !x.is_empty() && x.len() <= 2_800)?.to_string(),
            name: text(i, "name", 255).filter(|t| !t.trim().is_empty())?,
            kind: value(i, "kind", 16).unwrap_or_else(|| "file".into()),
            at: int(i, "at")?,
            size: int(i, "size").and_then(|n| u64::try_from(n).ok()),
            on: text(i, "computer", 64)?,
            off: boolean(i, "off") == Some(true),
            of: kept.and_then(|k| text(k, "bot", 200)).or_else(|| text(i, "title", 400)).filter(|t| !t.trim().is_empty()),
            session: raw_str(i, "session").filter(|s| is_session_id(s)).map(str::to_string),
            chat: boolean(i, "chat") == Some(true),
            bot: get(i, "bot").and_then(|b| raw_str(b, "id")).filter(|b| !b.is_empty() && b.len() <= 128).map(str::to_string),
            attached: kept.is_some_and(|k| boolean(k, "attached") == Some(true)),
            own: get(i, "own").is_some(),
            kept: kept.map(|k| arr(k, "files").iter().take(200).filter_map(Value::as_str).filter(|f| kept_file_id(f)).map(str::to_string).collect()).unwrap_or_default(),
        })
    })
    // (An older engine passes over whose and which bot's: what it answers beyond that is left out here.)
    .filter(|i: &LibraryItem| ask.by.as_deref().is_none_or(|by| by == library_by(i)) && ask.bot.as_ref().is_none_or(|b| i.bot.as_ref() == Some(b)))
    .collect();
    let next = raw_str(&r, "cursor").filter(|_| boolean(&r, "more") == Some(true)).map(str::to_string);
    Ok(LibraryPage { items, next, asking: boolean(&r, "asking") == Some(true) })
}

pub async fn library_space(c: &impl Caller) -> Result<LibrarySpace, CoreError> {
    let r = c.call_json("library.space", json!({})).await?;
    answer_of(&r, "library.space")?;
    let count = |v: &Value, k: &str| get(v, k).and_then(Value::as_f64).filter(|n| *n >= 0.0).unwrap_or(0.0) as u64;
    let on = text(&r, "on", 64).ok_or_else(|| CoreError::protocol("library.space named no environment"))?;
    Ok(LibrarySpace { on, bytes: count(&r, "bytes"), waiting: arr(&r, "waiting").iter().map(|w| count(w, "files")).sum::<u64>().min(u32::MAX as u64) as u32 })
}

pub async fn library_remove(c: &impl Caller, files: Vec<String>) -> Result<(), CoreError> {
    let files: Vec<String> = files.into_iter().filter(|f| kept_file_id(f)).take(200).collect();
    if files.is_empty() { return Err(CoreError::invalid("no kept file is named")); }
    let r = c.call_json("library.remove", json!({ "files": files })).await?;
    if boolean(&r, "ok") != Some(true) { return Err(CoreError::protocol("The environment did not confirm deleting the file.")); }
    Ok(())
}

/// A sent file's name: the last part of its path. (A Windows path is told by its drive or its share; elsewhere a backslash may be part of a name.)
fn attachment_name(path: &str) -> String {
    let windows = path.starts_with("\\\\") || (path.as_bytes().get(1) == Some(&b':') && path.as_bytes()[0].is_ascii_alphabetic());
    let name = path.split(|c| c == '/' || (windows && c == '\\')).rfind(|p| !p.trim().is_empty()).unwrap_or("file");
    sealed_escape(&name.chars().take(255).collect::<String>(), false)
}

/// What the person's message carried (`images`, then `files`, at most 20 together), by its name; `n` is only its place here.
fn attached(v: &Value) -> Vec<ReplyFile> {
    let side = |f: &Value, k: &str| int(f, k).and_then(|n| u32::try_from(n).ok()).filter(|n| (1..=1_000_000).contains(n));
    let of = |k: &str, picture: bool| {
        arr(v, k)
            .iter()
            .filter_map(move |f| {
                let name = attachment_name(raw_str(f, "path").filter(|t| !t.trim().is_empty())?);
                let (width, height) = side(f, "width").zip(side(f, "height")).unzip();
                let file = raw_str(f, "file").filter(|i| kept_file_id(i)).map(str::to_string);
                Some(ReplyFile { n: 0, name, picture, state: "attached".into(), size: None, preview: None, file, width, height, title: None, caption: None })
            })
            .collect::<Vec<_>>()
    };
    of("images", true).into_iter().chain(of("files", false)).take(20).zip(1..).map(|(f, n)| ReplyFile { n, ..f }).collect()
}

/// A reply event's `files` entries (at most 20), each held only when it parses whole.
fn reply_files(v: &Value) -> Vec<ReplyFile> {
    arr(v, "files")
        .iter()
        .take(20)
        .filter_map(|f| {
            let name = text(f, "name", 255).filter(|t| !t.is_empty())?;
            let n = u32::try_from(int(f, "n")?).ok()?;
            if !(1..=20).contains(&n) {
                return None;
            }
            let state = value(f, "state", 16).unwrap_or_else(|| "unchecked".to_string());
            if !["ok", "too_large", "unchecked", "missing", "refused"].contains(&state.as_str()) {
                return None;
            }
            let said = |k: &str, max| text(f, k, max).filter(|t| !t.trim().is_empty());
            Some(ReplyFile {
                n,
                name,
                picture: raw_str(f, "kind") == Some("picture"),
                state,
                size: int(f, "size").and_then(|s| u64::try_from(s).ok()),
                preview: small_picture(f, "preview"),
                file: raw_str(f, "file").filter(|i| kept_file_id(i)).map(str::to_string),
                width: None,
                height: None,
                title: said("title", 200),
                caption: said("caption", 500),
            })
        })
        .collect()
}

/// The protocol's bounds for a reasoning block (`THINKING_*_MAX_LENGTH`, UTF-16 units).
const THINKING_TEXT_MAX: usize = 20_000;
const THINKING_TITLE_MAX: usize = 200;
const THINKING_ID_MAX: usize = 256;
/// The protocol's longest step (`TurnStepEvent.text`).
const TURN_STEP_MAX: usize = 80;

/// A `thinking_delta` or `thinking_block`, or None when it names no usable block (then it is `Other`).
fn thinking(v: &Value, live: bool) -> Option<ItemKind> {
    let block_id = raw_str(v, "blockId")
        .filter(|b| !b.is_empty() && b.encode_utf16().count() <= THINKING_ID_MAX && !b.chars().any(unshown))?
        .to_string();
    // One line: any run of spaces or line breaks is one space; cut before escaping, so an escape is never cut in half.
    let title = raw_str(v, "title")
        .map(|t| sealed_escape(&cap_units(t, THINKING_TITLE_MAX).split_whitespace().collect::<Vec<_>>().join(" "), false))
        .filter(|t| !t.is_empty());
    let text = if live { String::new() } else { raw_str(v, "text").map(|t| sealed_escape(&cap_units(t, THINKING_TEXT_MAX), false)).unwrap_or_default() };
    Some(ItemKind::Thinking {
        block_id,
        live,
        title,
        text,
        hidden: raw_str(v, "kind") == Some("hidden"),
        truncated: !live && boolean(v, "truncated").unwrap_or(false),
        duration_ms: if live { None } else { int(v, "durationMs").filter(|d| *d >= 0) },
    })
}

/// How a bot's command that waited for the person stands (`CommandApprovalNote.outcome`). One this phone doesn't know
/// (a newer engine's) is kept as `Other`.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum ApprovalOutcome {
    Allowed,
    Declined,
    Running,
    Finished,
    Stopped,
    TimedOut,
    CutOff,
    NotRun,
    Lapsed,
    Other { value: String },
}

/// A "Command approval" note's structured outcome (`NoteEvent.approval`), as the protocol caps it: `command` is the
/// command's first line (control characters turned into spaces, at most 200 UTF-16 units), `reason` at most 300.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct CommandApproval {
    pub call_id: String,
    /// `Bash` or `PowerShell`.
    pub tool: String,
    pub command: String,
    pub outcome: ApprovalOutcome,
    pub exit_code: Option<i64>,
    /// `bot` (its TaskStop) or `pause` (the bots were paused).
    pub stopped_by: Option<String>,
    /// Why an allowed command didn't run (`not-run`), in the engine's own words.
    pub reason: Option<String>,
}

impl CommandApproval {
    fn size(&self) -> usize {
        self.call_id.len() + self.tool.len() + self.command.len() + opt(&self.stopped_by) + opt(&self.reason) + 16
    }
}

/// The first `max` UTF-16 units of `s`, never cutting a character.
fn cap_units(s: &str, max: usize) -> String {
    let mut n = 0;
    s.chars().take_while(|c| { n += c.len_utf16(); n <= max }).collect()
}

/// A note's `approval`, or None when it has none or it isn't one the protocol writes: `callId`, `tool` (Bash or
/// PowerShell), `command` and `outcome` must all be there. An optional field of the wrong kind is left out.
fn command_approval(note: &Value) -> Option<CommandApproval> {
    let a = get(note, "approval").filter(|a| a.is_object())?;
    let call_id = call_id(a, "callId", 128)?;
    let tool = raw_str(a, "tool").filter(|t| matches!(*t, "Bash" | "PowerShell"))?.to_string();
    // The first line, as the desktop reads it: a control character is a space, anything else the phone can't show is sealed.
    let first = raw_str(a, "command")?.split('\n').next().unwrap_or("");
    // A run of control characters is one space (the desktop's `/[\u0000-\u001f\u007f]+/g`).
    let mut flat = String::with_capacity(first.len());
    let mut in_run = false;
    for c in first.chars() {
        if c < ' ' || c == '\u{7f}' {
            if !in_run { flat.push(' '); }
            in_run = true;
        } else {
            flat.push(c);
            in_run = false;
        }
    }
    let command = sealed_escape(&cap_units(&flat, 200), false).trim().to_string();
    let outcome = match raw_str(a, "outcome").filter(|o| !o.is_empty())? {
        "allowed" => ApprovalOutcome::Allowed,
        "declined" => ApprovalOutcome::Declined,
        "running" => ApprovalOutcome::Running,
        "finished" => ApprovalOutcome::Finished,
        "stopped" => ApprovalOutcome::Stopped,
        "timed-out" => ApprovalOutcome::TimedOut,
        "cut-off" => ApprovalOutcome::CutOff,
        "not-run" => ApprovalOutcome::NotRun,
        "lapsed" => ApprovalOutcome::Lapsed,
        x => ApprovalOutcome::Other { value: other(x) },
    };
    Some(CommandApproval {
        call_id,
        tool,
        command,
        outcome,
        exit_code: int(a, "exitCode"),
        stopped_by: raw_str(a, "stoppedBy").filter(|s| matches!(*s, "bot" | "pause")).map(str::to_string),
        reason: text(a, "reason", 300).filter(|r| !r.trim().is_empty()),
    })
}

/// What the engine did with a message when it reached the session (`MessageDisposition`).
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum Disposition {
    Turn,
    Interrupted,
    Folded,
    /// It waits for the next turn, which it starts.
    Queued,
    Note,
    Other { value: String },
}

/// How messages already shown stand now (`message_delivery`'s `state`): `Taken` by the model, `Waiting` for the next
/// turn again, `NotDelivered` (its `why` says why), or `TakenBack` by the person, who has its words again: no message.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum DeliveryState {
    Taken,
    Waiting,
    NotDelivered,
    TakenBack,
}

/// The longest list of messages one `message_delivery` or `turn_started` names (the protocol's).
const DELIVERY_MAX: usize = 1_000;

fn disposition(v: &Value) -> Option<Disposition> {
    Some(match raw_str(v, "disposition")? {
        "turn" => Disposition::Turn,
        "interrupted" => Disposition::Interrupted,
        "folded" => Disposition::Folded,
        "queued" => Disposition::Queued,
        "note" => Disposition::Note,
        x => Disposition::Other { value: other(x) },
    })
}

/// The seqs a `turn_started.messages` or a `message_delivery.messages` names: numbers (the event's own shape), or a
/// record holding one as `seq`; anything else is skipped. At most the protocol's longest list.
fn seqs_of(v: &Value, k: &str) -> Vec<u64> {
    arr(v, k).iter().take(DELIVERY_MAX).filter_map(|x| x.as_u64().or_else(|| get(x, "seq").and_then(Value::as_u64))).collect()
}

/// How a question closed, decided once here so every app draws it the same: from `by`, `skipped` and `cause`.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum QuestionEnd {
    /// The person answered it (`by` is `user`, or absent in an older record).
    Answered,
    /// A plugin answered it (`by` is `plugin:<id>`): a real answer, not the person's. `plugin` is its id, cleaned.
    AnsweredByPlugin { plugin: String },
    /// The person skipped a bot's open question.
    Skipped,
    /// It ended with no answer, by one of the engine's known endings (`aborted`, `expired`, `timeout`, `cancelled`,
    /// `superseded`, `emit-failure`): the turn ended or was stopped.
    Ended,
    /// It ended because the engine went away while it waited (`cause` is `engine-stopped`), not the person.
    EngineStopped,
    /// Closed by something this phone doesn't know (a newer engine's value): neither answered nor withdrawn.
    Closed,
}

/// The engine's own ways for a question to end with no answer.
const QUESTION_ENDINGS: [&str; 6] = ["aborted", "expired", "timeout", "cancelled", "superseded", "emit-failure"];

pub fn question_end(by: Option<&str>, skipped: bool, cause: Option<&str>) -> QuestionEnd {
    if skipped { return QuestionEnd::Skipped; }
    match by {
        None | Some("user") => QuestionEnd::Answered,
        // The id folded onto one line (any run of spaces or line breaks is one space) and clamped, hidden characters shown.
        Some(b) if b.starts_with("plugin:") && !b["plugin:".len()..].trim().is_empty() =>
            QuestionEnd::AnsweredByPlugin { plugin: other(&b["plugin:".len()..].split_whitespace().collect::<Vec<_>>().join(" ")) },
        Some(b) if QUESTION_ENDINGS.contains(&b) => if cause == Some("engine-stopped") { QuestionEnd::EngineStopped } else { QuestionEnd::Ended },
        Some(_) => QuestionEnd::Closed,
    }
}

/// Display metadata only. Never copy a tool's arguments, script or output into a phone action row.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ToolAction {
    pub call_id: String,
    pub parent_call_id: Option<String>,
    pub name: Option<String>,
    pub failed: Option<bool>,
    /// What this call is, or what its result confirms. No command, prompt or result text travels with it.
    #[uniffi(default = None)]
    pub work: Option<WorkMark>,
    /// Only the fact that the engine recorded edits. Their text stays behind session.turnChanges.
    #[uniffi(default = false)]
    pub edited: bool,
    /// The result names a page the engine holds for this call (`open_page`).
    #[uniffi(default = false)]
    pub page: bool,
    /// The call sends a message to another agent or session (`SendMessage`, as each make of agent names it).
    #[uniffi(default = false)]
    pub sends: bool,
    /// Of such a call, one line: what its writer gave the person to read (`summary`), else how the message begins, and where only the notice
    /// was asked for, of whom. The rest of the message doesn't travel with it.
    #[uniffi(default = None)]
    pub summary: Option<String>,
}

/// The longest summary of a message (the protocol's `SEND_SUMMARY_MAX`), and the longest beginning shown in its place.
const SEND_SUMMARY_MAX: usize = 120;
const SEND_BEGINNING_MAX: usize = 200;

/// A tool by its own name, whatever stands before it ("mcp__moss__SendMessage", "Tool: moss/SendMessage").
fn is_tool(name: &str, tool: &str) -> bool {
    name.strip_suffix(tool).is_some_and(|p| p.is_empty() || p.ends_with("__") || p.ends_with(['/', '.', ':', ' ']))
}

/// The desktop's `sentLine` (plugins/moss/plugins/conversation/client/project.ts), rule for rule.
fn send_summary(v: &Value) -> Option<String> {
    let args: Value = serde_json::from_str(raw_str(v, "argsJson")?).ok()?;
    // Some agents put their arguments one step in.
    let sent = [&args, &args["arguments"], &args["invocation"]["arguments"]].into_iter()
        .find(|a| raw_str(a, "to").is_some() || raw_str(a, "message").is_some()).unwrap_or(&args);
    let one_line = |said: Option<&str>, max: usize| {
        let line = said?.split(char::is_control).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
        let line = sealed_escape(cap_units(line.trim(), max).trim_end(), false);
        (!line.is_empty()).then_some(line)
    };
    one_line(raw_str(sent, "summary"), SEND_SUMMARY_MAX)
        .or_else(|| one_line(raw_str(sent, "message").and_then(|m| m.trim().split('\n').next()), SEND_BEGINNING_MAX))
        .or_else(|| one_line(raw_str(sent, "to"), SEND_SUMMARY_MAX))
}

#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum WorkMark {
    LongLabel,
    Starting,
    Started { session: String },
    Unsent,
    Stopped,
}

fn work_mark(v: &Value, name: Option<&str>, failed: Option<bool>) -> Option<WorkMark> {
    if let Some(name) = name {
        let tool = name.rsplit("__").next()?.to_ascii_lowercase();
        let sessions = is_tool(name, "Sessions");
        if !sessions && !matches!(tool.as_str(), "bash" | "powershell" | "agent" | "task") { return None; }
        let args: Value = serde_json::from_str(raw_str(v, "argsJson")?).ok()?;
        if sessions {
            return [&args, &args["arguments"], &args["invocation"]["arguments"]].iter()
                .any(|a| raw_str(a, "do") == Some("start")).then_some(WorkMark::Starting);
        }
        // Same rows as rawOf in sessions/work-labels.ts.
        let description = raw_str(&args, "description").map(str::trim).filter(|s| !s.is_empty());
        let words = match tool.as_str() {
            "agent" | "task" => description.or_else(|| raw_str(&args, "prompt")),
            _ if description.is_none() => raw_str(&args, "command"),
            _ => None,
        }?.trim();
        return (words.contains('\n') || words.encode_utf16().count() > 40).then_some(WorkMark::LongLabel);
    }
    if boolean(v, "interrupted") == Some(true) { return Some(WorkMark::Stopped); }
    let (id, rest) = raw_str(v, "output")?.strip_prefix("Session ")?.split_once(' ')?;
    if !is_session_id(id) { return None; }
    if failed? {
        return rest.starts_with("is there, but your task didn't reach it:").then_some(WorkMark::Unsent);
    }
    let after = rest.strip_prefix("works on it now")?;
    (!after.starts_with(|c: char| c.is_alphanumeric() || c == '_')).then(|| WorkMark::Started { session: id.to_string() })
}

fn tool_action(v: &Value, kind: &str) -> Option<ToolAction> {
    let (name, failed) = match kind {
        "tool_call" => (Some(value(v, "name", 256)?), None),
        "tool_result" => (None, Some(boolean(v, "isError")?)),
        _ => return None,
    };
    let id = call_id(v, "callId", 256)?;
    // The projector uses a parent tool's call id as the child's threadId. The root thread is "main".
    // A direct parent wins for nested actions that share their outer call's thread.
    let parent = call_id(v, "parentCallId", 256)
        .or_else(|| call_id(v, "threadId", 256).filter(|thread| thread != "main"))
        .filter(|p| p != &id);
    let work = work_mark(v, name.as_deref(), failed);
    let edited = kind == "tool_result" && !arr(v, "edits").is_empty();
    let page = kind == "tool_result" && failed == Some(false) && crate::pages::names_page(v);
    let sends = name.as_deref().is_some_and(|n| is_tool(n, "SendMessage"));
    let summary = if sends { send_summary(v) } else { None };
    Some(ToolAction { call_id: id, parent_call_id: parent, name, failed, work, edited, page, sends, summary })
}

/// One event of a session's log.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SessionItem {
    /// `<session>#<seq>`: the same in a page and live.
    pub id: String,
    pub session: String,
    pub seq: u64,
    pub at: i64,
    /// It reached the log late (`late`): it happened earlier than its place says.
    pub late: bool,
    pub kind: ItemKind,
    #[uniffi(default = None)]
    pub action: Option<ToolAction>,
    /// Of the person's and the bot's own messages in a bot's conversation; none from an older engine.
    #[uniffi(default = None)]
    pub note: Option<MessageNote>,
    /// Of an engine's note (`note`) that tells what became of a background task: that task (`ItemKind::TaskEnded.task`).
    #[uniffi(default = None)]
    pub report_of: Option<String>,
}

const MESSAGE_MAX: usize = 1_000_000;

/// A finished plan's longest text, in bytes (the engine cuts one at 100,000 units).
const PLAN_MAX: usize = 400_000;

/// The questions of an `AskUserQuestion` (`question_asked`, or one of `session.openQuestions`' `open`).
fn ask(v: &Value, seq: u64, asked_at: i64) -> Option<AskQuestion> {
    let call_id = raw_str(v, "callId").filter(|c| !c.is_empty() && c.len() <= 128 && !c.chars().any(unshown))?.to_string();
    let questions: Vec<Question> = arr(v, "questions")
        .iter()
        .take(4)
        .filter_map(|q| {
            // The question's own text keys its answer: kept exactly, whatever is in it. One left out would never be answered
            // here, however long, and an emoji of several people holds a joiner: the screens draw a hidden character as its escape.
            let question = raw_str(q, "question").filter(|t| !t.is_empty())?.to_string();
            Some(Question {
                question,
                header: text(q, "header", 12),
                options: arr(q, "options")
                    .iter()
                    .take(4)
                    .filter_map(|o| Some(QuestionOption { label: text(o, "label", 200)?, description: text(o, "description", 1000), preview: text(o, "preview", 4000) }))
                    .collect(),
                multi_select: boolean(q, "multiSelect").unwrap_or(false),
                placeholder: text(q, "placeholder", 80),
                plan: raw_str(q, "plan").filter(|p| !p.trim().is_empty() && p.len() <= PLAN_MAX).map(str::to_string),
            })
        })
        .collect();
    (!questions.is_empty()).then_some(AskQuestion { call_id, questions, seq, asked_at, can_skip: boolean(v, "canSkip").unwrap_or(false) })
}

/// What the person gave for one question of a call: the chosen words or their own, and their note beside them. `question` is
/// the question's exact text, as `question_asked` has it.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct QuestionAnswer {
    pub question: String,
    pub answer: String,
    pub note: Option<String>,
}

/// A `question_resolved`'s answers (at most the four questions a call may ask). A question's own words are its key, as in [`Question`]:
/// a hidden character is still in them.
fn answers_of(v: &Value) -> Vec<QuestionAnswer> {
    let Some(given) = get(v, "answers").and_then(Value::as_object) else { return Vec::new() };
    given
        .iter()
        .filter(|(q, _)| !q.is_empty() && q.len() <= 10_000)
        .filter_map(|(q, a)| {
            let note = get(v, "notes").and_then(|n| text_of(n.get(q), 1000)).filter(|n| !n.trim().is_empty());
            Some(QuestionAnswer { question: q.clone(), answer: text_of(Some(a), 4000)?, note })
        })
        .take(4)
        .collect()
}

/// `session.openQuestions`' answer: the open questions in the order asked (at most 4).
pub fn open_questions(r: &Value) -> Result<Vec<AskQuestion>, CoreError> {
    answer_of(r, "session.openQuestions")?;
    Ok(arr(r, "open").iter().take(4).filter_map(|o| ask(o, get(o, "seq").and_then(Value::as_u64)?, int(o, "askedAt").unwrap_or(0))).collect())
}

/// The session id of the agent an `agent_message` / `agent_finished` is about.
fn agent_id(v: &Value) -> Option<String> {
    raw_str(v, "agent").filter(|a| is_session_id(a)).map(str::to_string)
}

pub fn session_item(v: &Value) -> Option<SessionItem> {
    let kind_name = raw_str(v, "type")?;
    let session = raw_str(v, "sessionId").filter(|s| is_session_id(s))?.to_string();
    let seq = get(v, "seq").and_then(Value::as_u64)?;
    let msg = |k: &str| text(v, k, MESSAGE_MAX);
    let kind = match kind_name {
        "session_proposal" => {
            let (Some(proposal), Some(state @ ("open" | "dismissed" | "started")), Some(title)) =
                (value(v, "proposal", 64), raw_str(v, "state"), text(v, "title", 120)) else {
                return other_item(v, kind_name, session, seq);
            };
            ItemKind::SessionProposal {
                proposal, state: state.into(), title, task: text(v, "task", 20_000), root: text(v, "root", 4096),
                worktree: boolean(v, "worktree") == Some(true), session: raw_str(v, "session").filter(|s| is_session_id(s)).map(str::to_string),
                conversation: boolean(v, "conversation") == Some(true),
            }
        }
        "user_message" => ItemKind::User { text: msg("text")?, device: value(v, "device", 64), answers_question: call_id(v, "answersQuestion", 200), disposition: disposition(v), files: attached(v) },
        "assistant_message" => ItemKind::Assistant { text: msg("text")?, files: reply_files(v), page: crate::pages::sent_page(v) },
        "reply_files" => {
            let files = reply_files(v);
            if files.is_empty() {
                return other_item(v, kind_name, session, seq);
            }
            ItemKind::ReplyFiles { files, caption: text(v, "caption", 500).filter(|c| !c.trim().is_empty()) }
        }
        "bot_message" => ItemKind::FromBot { bot: raw_str(v, "from").filter(|b| is_bot_id(b)).map(str::to_string), text: msg("text")? },
        "session_message" => ItemKind::FromSession { session: raw_str(v, "fromSession").filter(|id| is_session_id(id)).map(str::to_string), text: msg("text")? },
        "plugin_message" => ItemKind::FromPlugin { text: msg("text")? },
        "agent_message" => ItemKind::Agent { agent: agent_id(v), text: msg("text").unwrap_or_default() },
        "agent_finished" => ItemKind::AgentFinished {
            agent: agent_id(v),
            backend: value(v, "backend", 128),
            end: agent_end(raw_str(v, "stopReason")),
            text: msg("text").unwrap_or_default(),
        },
        "note" if raw_str(v, "label") == Some("Saved secret")
            && get(v, "from").and_then(|f| raw_str(f, "kind")) == Some("core")
            && raw_str(v, "text").is_some_and(secret_name) => ItemKind::SavedSecret { name: raw_str(v, "text")?.to_owned() },
        "note" if is_plan_note(v) => ItemKind::Warning { warning: WarningKind::Plan, text: msg("text")?, told: get(v, "told").and_then(told_of) },
        "note" => ItemKind::Note { label: text(v, "label", 200).filter(|l| !l.trim().is_empty()), text: msg("text").unwrap_or_default(), approval: command_approval(v), told: get(v, "told").and_then(told_of) },
        "continuity_warning" if warning_kind(v).is_some() => ItemKind::Warning { warning: warning_kind(v)?, text: msg("text")?, told: get(v, "told").and_then(told_of) },
        "continuity_warning" if raw_str(v, "warning") == Some("connection_problem") => ItemKind::ConnectionProblem,
        "continuity_warning" if raw_str(v, "warning") == Some("compacted") => ItemKind::Compacted { tokens: int(v, "preTokens").filter(|n| *n > 0).map(|n| n as u64) },
        // Older phones can show the engine's exact words without knowing its warning code.
        // This includes project_rules_unfinished and the path of the project settings file.
        "continuity_warning" => match msg("text").filter(|s| !s.trim().is_empty()) {
            Some(text) => ItemKind::Note { label: None, text, approval: None, told: get(v, "told").and_then(told_of) },
            None => return other_item(v, kind_name, session, seq),
        },
        "bg_task_exited" => match task_ended(v) {
            Some(k) => k,
            None => return other_item(v, kind_name, session, seq),
        },
        "provider_retry" => match retrying(v) {
            Some(k) => k,
            None => return other_item(v, kind_name, session, seq),
        },
        "agent_error" => ItemKind::TurnError {
            code: text(v, "code", 128),
            text: text(v, "message", 2000).unwrap_or_default(),
            shorten: matches!(raw_str(v, "code"), Some("malformed_request" | "context_overflow")),
            details: if matches!(raw_str(v, "code"), Some("malformed_request" | "history_still_invalid")) { text(v, "detail", 300) } else { None },
        },
        "turn_completed" => ItemKind::TurnEnded { reason: raw_str(v, "stopReason").map(other).unwrap_or_default() },
        "question_asked" => ItemKind::QuestionAsked { question: ask(v, seq, int(v, "ts").unwrap_or(0))? },
        "question_resolved" => ItemKind::QuestionResolved {
            call_id: call_id(v, "callId", 128)?,
            by: raw_str(v, "by").map(other),
            skipped: boolean(v, "skipped").unwrap_or(false),
            to_bot: boolean(v, "toBot").unwrap_or(false),
            cause: raw_str(v, "cause").map(other),
            end: question_end(raw_str(v, "by"), boolean(v, "skipped").unwrap_or(false), raw_str(v, "cause")),
            answers: answers_of(v),
        },
        "turn_started" => ItemKind::TurnStarted { messages: seqs_of(v, "messages"), tells_sent: boolean(v, "tellsSent") == Some(true) },
        "message_delivery" => {
            let state = match raw_str(v, "state") {
                Some("taken") => DeliveryState::Taken,
                Some("waiting") => DeliveryState::Waiting,
                Some("not_delivered") if boolean(v, "takenBack") == Some(true) => DeliveryState::TakenBack,
                Some("not_delivered") => DeliveryState::NotDelivered,
                _ => return other_item(v, kind_name, session, seq),
            };
            let messages = seqs_of(v, "messages");
            if messages.is_empty() { return other_item(v, kind_name, session, seq); }
            ItemKind::MessageDelivery { messages, state, why: text(v, "why", 500).filter(|w| !w.trim().is_empty()) }
        }
        "agent_opened" => match agent_id(v) {
            Some(agent) => ItemKind::AgentOpened { agent, backend: value(v, "backend", 128), computer: value(v, "computer", 120), title: text(v, "title", 120).filter(|t| !t.trim().is_empty()) },
            None => return other_item(v, kind_name, session, seq),
        },
        "agent_start_refused" => match (value(v, "backend", 128), text(v, "reason", 2000).filter(|r| !r.trim().is_empty())) {
            (Some(backend), Some(reason)) => ItemKind::AgentStartRefused { backend, reason },
            _ => return other_item(v, kind_name, session, seq),
        },
        "turn_step" => match v.get("text") {
            Some(Value::Null) => ItemKind::TurnStep { text: None, told: None },
            // One line, at most the protocol's length.
            _ => match raw_str(v, "text").map(|t| sealed_escape(&cap_units(t, TURN_STEP_MAX).split_whitespace().collect::<Vec<_>>().join(" "), false)).filter(|t| !t.is_empty()) {
                Some(text) => ItemKind::TurnStep { text: Some(text), told: get(v, "told").and_then(told_of) },
                None => return other_item(v, kind_name, session, seq),
            },
        },
        "reply_bubble" => match (msg("text").filter(|t| !t.is_empty()), boolean(v, "first")) {
            (Some(text), Some(first)) => ItemKind::ReplyBubble { text, first, reply_to: reply_note(v) },
            _ => return other_item(v, kind_name, session, seq),
        },
        "thinking_delta" | "thinking_block" => match thinking(v, kind_name == "thinking_delta") {
            Some(k) => k,
            None => return other_item(v, kind_name, session, seq),
        },
        "message_changed" => match (message_named(v, "message"), get(v, "of").and_then(Value::as_u64), msg("text").filter(|t| !t.is_empty())) {
            (Some(message), Some(of), Some(text)) => ItemKind::MessageChanged { message, of, text },
            _ => return other_item(v, kind_name, session, seq),
        },
        "message_reaction" => match (message_named(v, "message"), get(v, "of").and_then(Value::as_u64), raw_str(v, "by"), v.get("emoji")) {
            (Some(message), Some(of), Some(by @ ("person" | "bot")), Some(given)) if given.is_null() || emoji(v, "emoji").is_some() => {
                ItemKind::MessageReaction { message, of, by_person: by == "person", piece: raw_str(v, "piece").filter(|p| message_piece(p)).unwrap_or("0").into(), emoji: emoji(v, "emoji") }
            }
            _ => return other_item(v, kind_name, session, seq),
        },
        "message_gone" => ItemKind::MessageGone { by_person: raw_str(v, "by") == Some("person") },
        x => ItemKind::Other { kind: other(x) },
    };
    let note = if matches!(kind, ItemKind::User { .. } | ItemKind::Assistant { .. } | ItemKind::ReplyFiles { .. } | ItemKind::MessageGone { .. }) { message_note(v) } else { None };
    // (A plugin's note may name anything.)
    let report_of = if kind_name == "note" && get(v, "from").and_then(|f| raw_str(f, "kind")) == Some("core") { call_id(v, "taskId", 256) } else { None };
    Some(SessionItem { id: format!("{session}#{seq}"), session, seq, at: int(v, "ts").unwrap_or(0), late: boolean(v, "late").unwrap_or(false), kind, action: tool_action(v, kind_name), note, report_of })
}

/// An event this phone can't use (a kind it doesn't know, or a known one that says nothing usable): `Other`, never dropped.
fn other_item(v: &Value, kind_name: &str, session: String, seq: u64) -> Option<SessionItem> {
    Some(SessionItem { id: format!("{session}#{seq}"), session, seq, at: int(v, "ts").unwrap_or(0), late: boolean(v, "late").unwrap_or(false), action: None, note: None, report_of: None, kind: ItemKind::Other { kind: other(kind_name) } })
}

/// A page of a conversation's log, oldest first (`bot.conversation`, `session.history`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct MessagePage {
    pub session: String,
    pub items: Vec<SessionItem>,
    pub has_more: bool,
}

fn page(r: &Value, session: Option<String>) -> Result<MessagePage, CoreError> {
    answer_of(r, "the page")?;
    let session = session.or_else(|| raw_str(r, "session").filter(|s| is_session_id(s)).map(str::to_string)).ok_or_else(|| CoreError::protocol("the page names no session"))?;
    let items = arr(r, "events").iter().filter_map(session_item).collect();
    Ok(MessagePage { session, items, has_more: boolean(r, "hasMore").unwrap_or(false) })
}

/// The question still open in a page (`question_asked` with no `question_resolved` after it in the page).
pub fn open_question(items: &[SessionItem]) -> Option<AskQuestion> {
    let resolved: std::collections::HashSet<&str> =
        items.iter().filter_map(|i| if let ItemKind::QuestionResolved { call_id, .. } = &i.kind { Some(call_id.as_str()) } else { None }).collect();
    items.iter().rev().find_map(|i| match &i.kind {
        ItemKind::QuestionAsked { question } if !resolved.contains(question.call_id.as_str()) => Some(question.clone()),
        _ => None,
    })
}

// ---------------------------------------------------------------------------------------------------------------
// Starting a coding session, models, the composer
// ---------------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct BackendComputer {
    pub computer: String,
    pub installed: bool,
    pub version: Option<String>,
    pub sandboxed: Option<bool>,
    /// What to warn about (`stores-plain-text`, `unsandboxed`, ...), as given.
    pub marks: Vec<String>,
}

/// An agent backend (`agent.backends`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct AgentBackend {
    pub id: String,
    pub name: String,
    pub plugin_id: Option<String>,
    /// `acp`, `cloud`, or another.
    pub protocol: String,
    /// `local`, `cloud`, or another.
    pub placement: String,
    pub user_startable: bool,
    pub computers: Vec<BackendComputer>,
    #[uniffi(default = false)]
    pub can_orchestrate: bool,
    /// Where a new session can go on from (`AgentBackendView.branches`): `answer`, any finished one; `end`, the last one only. `None`: it can't
    /// copy its conversation, or this core doesn't know the value.
    #[uniffi(default = None)]
    pub branches: Option<String>,
    /// It can hold a side chat beside a session (`AgentBackendView.sideChats`).
    #[uniffi(default = false)]
    pub side_chats: bool,
}

pub fn backend(v: &Value) -> Option<AgentBackend> {
    let id = value(v, "id", 128)?;
    Some(AgentBackend {
        name: text(v, "name", 200).unwrap_or_else(|| id.clone()),
        plugin_id: raw_str(v, "pluginId").filter(|p| is_bot_id(p)).map(str::to_string),
        protocol: raw_str(v, "protocol").map(other).unwrap_or_default(),
        placement: raw_str(v, "placement").map(other).unwrap_or_default(),
        user_startable: boolean(v, "userStartable").unwrap_or(false),
        can_orchestrate: boolean(v, "canOrchestrate") == Some(true) && boolean(v, "userStartable") == Some(true),
        branches: raw_str(v, "branches").filter(|b| matches!(*b, "answer" | "end")).map(str::to_string),
        side_chats: boolean(v, "sideChats") == Some(true),
        computers: arr(v, "computers")
            .iter()
            .filter_map(|c| {
                Some(BackendComputer {
                    computer: value(c, "computer", 63)?,
                    installed: boolean(c, "installed").unwrap_or(false),
                    version: text(c, "version", 64),
                    sandboxed: boolean(c, "sandboxed"),
                    marks: strings(c, "marks", 64),
                })
            })
            .collect(),
        id,
    })
}

/// A faster mode of another listed model (`variantOf`): `model` is the base model's id, `label` the provider's own word
/// for the mode ("fast"). Picking the mode sets the model to the mode row's own id.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct VariantOf {
    pub model: String,
    pub label: String,
}

/// `variantOf` when whole: a base model id and a label, each readable and within the protocol's length.
fn variant_of(m: &Value) -> Option<VariantOf> {
    let v = get(m, "variantOf")?;
    Some(VariantOf { model: value(v, "model", 200)?, label: value(v, "label", 32).filter(|l| !l.trim().is_empty())? })
}

/// The day a model's provider ends it (`YYYY-MM-DD`); anything else is none.
fn ends_on(m: &Value) -> Option<String> {
    value(m, "endsOn", 10).filter(|d| d.len() == 10 && d.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() }))
}

/// A model on offer, with its effort levels.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ModelOption {
    pub short_name: Option<String>,
    pub usual: Option<bool>,
    pub id: String,
    pub name: String,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
    /// Set when this row is a faster mode of another model.
    pub variant_of: Option<VariantOf>,
    /// The day its provider ends it (`YYYY-MM-DD`), from a month before.
    pub ends_on: Option<String>,
}

fn model_option(m: &Value) -> Option<ModelOption> {
    let id = value(m, "id", 200)?;
    Some(ModelOption {
        short_name: text(m, "shortName", 200).filter(|s| !s.trim().is_empty()),
        usual: boolean(m, "usual"),
        name: text(m, "name", 200).unwrap_or_else(|| id.clone()),
        efforts: strings(m, "efforts", 32),
        default_effort: value(m, "defaultEffort", 32),
        variant_of: variant_of(m), ends_on: ends_on(m),
        id,
    })
}

/// What a backend may be started with (`agent.options`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct BackendOptions {
    pub backend: String,
    pub known: bool,
    pub models: Vec<ModelOption>,
    pub efforts: Vec<String>,
    pub default_model: Option<String>,
    pub default_effort: Option<String>,
}

pub fn backend_options(r: &Value, asked: &str) -> BackendOptions {
    let d = get(r, "default");
    BackendOptions {
        backend: value(r, "backend", 128).unwrap_or_else(|| asked.to_string()),
        known: boolean(r, "known").unwrap_or(false),
        models: arr(r, "models").iter().filter_map(model_option).collect(),
        efforts: strings(r, "efforts", 32),
        default_model: d.and_then(|d| value(d, "model", 200)),
        default_effort: d.and_then(|d| value(d, "effort", 32)),
    }
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct StartChoice {
    pub backend: String,
    pub model: Option<String>,
    pub effort: Option<String>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct RecentRoot {
    pub root: String,
    pub at: i64,
}

/// The last starts (`agent.recent`): the last choice, each backend's, and the folders, newest first.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct RecentStart {
    pub last: Option<StartChoice>,
    pub computer: Option<String>,
    pub by_backend: Vec<StartChoice>,
    pub roots: Vec<RecentRoot>,
}

fn choice(v: &Value) -> Option<StartChoice> {
    Some(StartChoice { backend: value(v, "backend", 128)?, model: value(v, "model", 200), effort: value(v, "effort", 32) })
}

pub fn recent(r: &Value) -> RecentStart {
    let mut roots: Vec<RecentRoot> = arr(r, "roots").iter().filter_map(|x| Some(RecentRoot { root: value(x, "root", 4096)?, at: int(x, "at").unwrap_or(0) })).collect();
    roots.sort_by_key(|r| std::cmp::Reverse(r.at));
    RecentStart { last: choice(r), computer: value(r, "computer", 63), by_backend: arr(r, "byBackend").iter().filter_map(choice).collect(), roots }
}

/// What starts a coding session (`agent.start`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct StartRequest {
    pub backend: String,
    pub computer: String,
    pub root: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub prompt: Option<String>,
    /// A chat, in a folder of its own: `root` is left out of the call.
    #[uniffi(default = false)]
    pub chat: bool,
    /// A separate checkout of the chosen folder. No base starts at the current commit.
    #[uniffi(default = false)]
    pub worktree: bool,
    #[uniffi(default = None)]
    pub base: Option<String>,
}

/// A model of `models.list`.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ModelEntry {
    pub id: String,
    pub name: String,
    pub provider: Option<String>,
    pub provider_name: Option<String>,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
    pub images: bool,
    pub signed_in: bool,
    /// Set when this row is a faster mode of another model.
    pub variant_of: Option<VariantOf>,
    /// The day its provider ends it (`YYYY-MM-DD`), from a month before.
    pub ends_on: Option<String>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ModelsList {
    pub models: Vec<ModelEntry>,
    /// The user's default, when it is one of `models`.
    pub default_model: Option<String>,
}

pub fn models(r: &Value) -> ModelsList {
    let models: Vec<ModelEntry> = arr(r, "models")
        .iter()
        .filter_map(|m| {
            let id = value(m, "id", 200)?;
            Some(ModelEntry {
                name: text(m, "name", 200).unwrap_or_else(|| id.clone()),
                provider: value(m, "provider", 128),
                provider_name: text(m, "providerName", 200),
                efforts: strings(m, "efforts", 32),
                default_effort: value(m, "defaultEffort", 32),
                images: boolean(m, "images").unwrap_or(false),
                signed_in: boolean(m, "signedIn").unwrap_or(false),
                variant_of: variant_of(m), ends_on: ends_on(m),
                id,
            })
        })
        .collect();
    let default_model = value(r, "default", 200).filter(|d| models.iter().any(|m| &m.id == d));
    ModelsList { models, default_model }
}

#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum ConversationKind {
    Bot,
    Coding,
    Other { value: String },
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct PluginCommand {
    pub name: String,
    pub description: String,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct FileLimits {
    pub max_bytes: i64,
    pub per_message: i64,
    pub chunk_bytes: i64,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct PictureLimits {
    pub max_bytes: i64,
    pub chunk_bytes: i64,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ComposerMode {
    pub option: String,
    pub id: String,
    pub name: String,
    pub selected: bool,
}

/// What a conversation's composer offers (`session.composerOffers`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ComposerOffers {
    pub modes: Vec<ComposerMode>,
    pub kind: ConversationKind,
    pub pictures: bool,
    pub picture_chunks: Option<PictureLimits>,
    pub files: Option<FileLimits>,
    pub commands: Vec<PluginCommand>,
    pub models: Vec<ModelOption>,
    pub model: Option<String>,
    pub efforts: Vec<String>,
    pub effort: Option<String>,
    /// The session's agent has a plan mode: `PLAN_LEVEL` may be chosen.
    #[uniffi(default = false)]
    pub plans: bool,
    /// The levels that mean something else for its agent, each with the line shown in place of the level's own.
    #[uniffi(default = [])]
    pub level_notes: Vec<LevelNote>,
}

/// A level's own line for one session (`session.composerOffers`' `levelNotes`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct LevelNote {
    pub level: String,
    pub note: String,
}

fn commands_of(r: &Value) -> Vec<PluginCommand> {
    arr(r, "commands")
        .iter()
        .filter_map(|c| {
            let name = value(c, "name", 128)?;
            Some(PluginCommand { description: text(c, "description", 1000).unwrap_or_else(|| name.clone()), name })
        })
        .collect()
}

pub fn composer_offers(r: &Value) -> Result<ComposerOffers, CoreError> {
    answer_of(r, "session.composerOffers")?;
    Ok(ComposerOffers {
        modes: arr(r, "modes").iter().take(200).filter_map(|m| Some(ComposerMode {
            option: value(m, "option", 128)?,
            id: value(m, "id", 200)?,
            name: text(m, "name", 200)?,
            selected: boolean(m, "selected")?,
        })).collect(),
        kind: match raw_str(r, "kind").unwrap_or("") {
            "bot" => ConversationKind::Bot,
            "coding" => ConversationKind::Coding,
            x => ConversationKind::Other { value: other(x) },
        },
        pictures: boolean(r, "pictures").unwrap_or(false),
        picture_chunks: get(r, "pictureChunks").and_then(|p| Some(PictureLimits { max_bytes: int(p, "maxBytes")?, chunk_bytes: int(p, "chunkBytes")? })),
        files: get(r, "files").and_then(|f| Some(FileLimits { max_bytes: int(f, "maxBytes")?, per_message: int(f, "perMessage")?, chunk_bytes: int(f, "chunkBytes")? })),
        commands: commands_of(r),
        models: arr(r, "models").iter().filter_map(model_option).collect(),
        model: value(r, "model", 200),
        efforts: strings(r, "efforts", 32),
        effort: value(r, "effort", 32),
        plans: boolean(r, "plans").unwrap_or(false),
        level_notes: get(r, "levelNotes").map(|n| SESSION_LEVELS.iter()
            .filter_map(|l| Some(LevelNote { level: l.to_string(), note: value(n, l, 200)? })).collect()).unwrap_or_default(),
    })
}

// ---------------------------------------------------------------------------------------------------------------
// The calls
// ---------------------------------------------------------------------------------------------------------------

/// What the typed calls need from a connection: one JSON-RPC call.
pub trait Caller {
    fn call_json(&self, method: &'static str, params: Value) -> impl std::future::Future<Output = Result<Value, CoreError>> + Send;
}

fn need_session(id: &str) -> Result<(), CoreError> {
    if is_session_id(id) {
        Ok(())
    } else {
        Err(CoreError::invalid("not a session id"))
    }
}

fn need_bot(id: &str) -> Result<(), CoreError> {
    if is_bot_id(id) {
        Ok(())
    } else {
        Err(CoreError::invalid("not a bot id"))
    }
}

fn limit(n: u32) -> u32 {
    n.clamp(1, 500)
}

/// `bot.list` with each bot's face from `bot.records` (a connection's own [`Faces`] keeps them across calls and events).
pub async fn bots(c: &impl Caller) -> Result<Vec<Bot>, CoreError> {
    Ok(bots_kept(c, &std::sync::Mutex::new(Faces::default())).await?.0)
}

/// The most bots whose looks a connection keeps: a computer naming endless ids costs a fixed amount.
pub const FACES_KEPT_MAX: usize = 2048;

/// What a computer sends of its bots' pictures in one list, and the largest of one, in characters (`BOT_PORTRAITS_MAX`, `BOT_PORTRAIT_MAX`).
const PORTRAITS_LISTED: usize = 524_288;
const PORTRAIT_SENT: usize = 16_384;

/// The last known look of each bot, and the last view of it, kept by a connection across calls, reconnects and events.
///
/// `bot_changed` carries a `BotView`, which has no face: without this a bot's first state change would arrive faceless and
/// the app would draw the name's own look in place of the face the person chose. `bot.records` and `bot_record_changed`
/// carry the record, whose face is the truth (no face there: the person cleared it). A failed `bot.records` changes nothing.
/// The still picture of its character (`portrait`) is the record's too, and is kept the same way.
#[derive(Default, Debug)]
pub struct Faces {
    /// Per bot id: its face as its record has it (`None`: the record has none). Absent: not known yet.
    known: HashMap<String, Option<BotFace>>,
    /// Per bot id: its character's still picture, where its record has one.
    portraits: HashMap<String, String>,
    /// The last view of each bot the app was given, so a record's change can be passed on with the bot's state kept.
    last: HashMap<String, Bot>,
}

impl Faces {
    fn room(&self, id: &str) -> bool {
        self.known.contains_key(id) || self.last.contains_key(id) || self.known.len().max(self.last.len()) < FACES_KEPT_MAX
    }

    fn set_face(&mut self, id: &str, f: Option<BotFace>) -> bool {
        if !self.room(id) {
            return false;
        }
        let was = self.known.insert(id.to_string(), f.clone());
        was.as_ref() != Some(&f)
    }

    /// A bot view (`bot.list`, `bot_changed`): its face filled from the record when the view has none.
    pub fn view(&mut self, mut b: Bot) -> Bot {
        match &b.face {
            Some(f) => {
                self.set_face(&b.id, Some(f.clone()));
            }
            None => b.face = self.known.get(&b.id).cloned().flatten(),
        }
        if b.portrait.is_none() {
            b.portrait = self.portraits.get(&b.id).cloned();
        }
        if self.room(&b.id) {
            self.last.insert(b.id.clone(), b.clone());
        }
        b
    }

    /// `bot.records` answered: every listed record's face is taken. Returns the bots already shown whose look changed.
    ///
    /// The computer leaves pictures out of the list once they come to [`PORTRAITS_LISTED`] together: in a list that full, a record without one says
    /// nothing of it, and the picture its own change brought stays.
    pub fn records(&mut self, r: &Value) -> Vec<Bot> {
        let list = arr(r, "bots");
        let full = list.iter().filter_map(|rec| raw_str(rec, "portrait")).map(str::len).sum::<usize>() + PORTRAIT_SENT > PORTRAITS_LISTED;
        list.iter()
            .filter_map(|rec| {
                let left_out = full && raw_str(rec, "portrait").is_none();
                let kept = if left_out { raw_str(rec, "id").and_then(|id| self.portraits.get(id)).cloned() } else { None };
                match kept {
                    Some(p) => {
                        let mut whole = rec.clone();
                        whole["portrait"] = Value::String(p);
                        self.record(&whole)
                    }
                    None => self.record(rec),
                }
            })
            .collect()
    }

    /// One record (`bot.records`' entry, `bot_record_changed`'s `bot`): its face is the bot's. Returns the bot as last shown
    /// with that face when it is shown and its look changed; nothing for a bot not shown yet (its face waits for its view).
    pub fn record(&mut self, rec: &Value) -> Option<Bot> {
        let id = raw_str(rec, "id").filter(|i| is_bot_id(i))?.to_string();
        let (f, p) = (face(get(rec, "face")), portrait(rec));
        if !self.room(&id) {
            return None;
        }
        self.set_face(&id, f.clone());
        match &p {
            Some(p) => self.portraits.insert(id.clone(), p.clone()),
            None => self.portraits.remove(&id),
        };
        let b = self.last.get_mut(&id)?;
        if b.face == f && b.portrait == p {
            return None;
        }
        b.face = f;
        b.portrait = p;
        Some(b.clone())
    }

    /// A bot removed (`bot_removed`, `bot_record_removed`).
    pub fn removed(&mut self, id: &str) {
        self.known.remove(id);
        self.portraits.remove(id);
        self.last.remove(id);
    }

    /// A bot's known face, if any (for tests and the apps' own checks).
    pub fn face_of(&self, id: &str) -> Option<BotFace> {
        self.known.get(id).cloned().flatten()
    }
}

/// `bot.list` with each bot's face from `bot.records`, kept in `faces`. A `bot.records` that fails leaves the known faces as
/// they were; the second value says it failed, so the caller can ask again.
pub async fn bots_kept(c: &impl Caller, faces: &std::sync::Mutex<Faces>) -> Result<(Vec<Bot>, bool), CoreError> {
    let list = c.call_json("bot.list", json!({})).await?;
    answer_of(&list, "bot.list")?;
    // Faces are a nicety: a computer that won't list records still lists bots, with the faces it gave before.
    let records = c.call_json("bot.records", json!({})).await.ok().filter(Value::is_object);
    let failed = records.is_none();
    let mut f = faces.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(r) = &records {
        f.records(r);
    }
    Ok((arr(&list, "bots").iter().filter_map(bot).map(|b| f.view(b)).collect(), failed))
}

pub async fn bot_summaries(c: &impl Caller) -> Result<Vec<BotSummary>, CoreError> {
    let r = c.call_json("bot.summaries", json!({})).await?;
    answer_of(&r, "bot.summaries")?;
    Ok(arr(&r, "summaries").iter().filter_map(summary).collect())
}

/// `None`: an engine without the method. The phone then keeps the order itself.
pub async fn read_bot_order(c: &impl Caller) -> Result<Option<BotOrder>, CoreError> {
    kept_order(c.call_json("bot.order", json!({})).await)
}

/// Keeps the person's order, whole; what is kept comes back, or `None` as [`read_bot_order`].
pub async fn set_bot_order(c: &impl Caller, order: BotOrder) -> Result<Option<BotOrder>, CoreError> {
    let mut kept = json!({ "pinned": order.pinned });
    if let Some(others) = order.others {
        kept["others"] = json!(others);
    }
    kept_order(c.call_json("bot.setOrder", json!({ "order": kept })).await)
}

fn kept_order(r: Result<Value, CoreError>) -> Result<Option<BotOrder>, CoreError> {
    match r {
        Ok(v) => {
            answer_of(&v, "bot.order")?;
            Ok(get(&v, "order").and_then(bot_order))
        }
        Err(CoreError::Rpc { code: -32601 | -32010, .. }) => Ok(None),
        Err(e) => Err(e),
    }
}

pub async fn conversation(c: &impl Caller, bot_id: &str, before: Option<i64>, n: u32) -> Result<MessagePage, CoreError> {
    need_bot(bot_id)?;
    let mut p = json!({ "id": bot_id, "limit": limit(n) });
    if let Some(b) = before {
        p["before"] = json!(b);
    }
    page(&c.call_json("bot.conversation", p).await?, None)
}

pub async fn mark_read(c: &impl Caller, bot_id: &str, at: i64) -> Result<(), CoreError> {
    need_bot(bot_id)?;
    c.call_json("bot.markRead", json!({ "id": bot_id, "at": at })).await.map(|_| ())
}

/// The person has seen this coding session up to the event `up_to` (`session.read`): it is no longer unread on any device, and its
/// `seen` moves there, never back. An older engine takes only that it was read.
pub async fn session_seen(c: &impl Caller, session: &str, up_to: i64) -> Result<(), CoreError> {
    need_session(session)?;
    if up_to < 0 { return Err(CoreError::invalid("not a place in a log")); }
    c.call_json("session.read", json!({ "id": session, "upTo": up_to })).await.map(|_| ())
}

pub async fn sessions(c: &impl Caller) -> Result<Vec<SessionRow>, CoreError> {
    let r = c.call_json("session.list", json!({})).await?;
    answer_of(&r, "session.list")?;
    Ok(arr(&r, "sessions").iter().filter_map(session_row).collect())
}

pub async fn history(c: &impl Caller, session: &str, before: Option<i64>, n: u32) -> Result<MessagePage, CoreError> {
    need_session(session)?;
    let mut p = json!({ "id": session, "limit": limit(n) });
    if let Some(b) = before {
        p["before"] = json!(b);
    }
    page(&c.call_json("session.history", p).await?, Some(session.to_string()))
}

/// The person reacts to one piece of a message of a bot's conversation (`ReactionMark.piece`), or takes that back (`emoji` none). `words`: what the piece says,
/// so the bot is told what was meant.
pub async fn react(c: &impl Caller, session: &str, message: &str, piece: &str, emoji: Option<String>, words: &str) -> Result<(), CoreError> {
    need_session(session)?;
    need_message(message)?;
    if !message_piece(piece) {
        return Err(CoreError::refused("that isn't a piece of a message"));
    }
    let mut p = json!({ "id": session, "message": message, "piece": piece, "emoji": emoji });
    if let Some(said) = piece_words(words) {
        p["words"] = json!(said);
    }
    c.call_json("session.react", p).await.map(|_| ())
}

/// A thread of replies by any message in it, oldest first; `has_more`: replies between the first message and the newest ones were left out.
pub async fn thread(c: &impl Caller, session: &str, message: &str) -> Result<MessagePage, CoreError> {
    need_session(session)?;
    need_message(message)?;
    let r = c.call_json("session.thread", json!({ "id": session, "message": message })).await?;
    answer_of(&r, "session.thread")?;
    Ok(MessagePage { session: session.to_string(), items: arr(&r, "events").iter().filter_map(session_item).collect(), has_more: boolean(&r, "more").unwrap_or(false) })
}

pub(crate) fn need_message(message: &str) -> Result<(), CoreError> {
    if message_id(message) { Ok(()) } else { Err(CoreError::refused("that isn't a message's id")) }
}

pub async fn stop(c: &impl Caller, session: &str) -> Result<(), CoreError> {
    need_session(session)?;
    c.call_json("session.interrupt", json!({ "id": session })).await.map(|_| ())
}

pub async fn set_model(c: &impl Caller, session: &str, model: &str, effort: Option<String>) -> Result<(), CoreError> {
    need_session(session)?;
    let mut p = json!({ "id": session, "model": model });
    if let Some(e) = effort {
        p["effort"] = json!(e);
    }
    c.call_json("session.setModel", p).await.map(|_| ())
}

pub async fn set_mode(c: &impl Caller, session: &str, option: &str, mode: &str) -> Result<(), CoreError> {
    need_session(session)?;
    c.call_json("session.setConfig", json!({ "id": session, "option": option, "value": mode })).await.map(|_| ())
}

/// `session.setIcon`: the person's icon for a session; `None` clears it.
pub async fn set_session_icon(c: &impl Caller, session: &str, icon: Option<String>) -> Result<(), CoreError> {
    need_session(session)?;
    if let Some(i) = &icon {
        if !is_session_icon(i) {
            return Err(CoreError::invalid("not a session icon"));
        }
    }
    c.call_json("session.setIcon", json!({ "id": session, "icon": icon })).await.map(|_| ())
}

/// What `session.setLevel` answered: lowering applies at once, raising at the turn's end (`applies: "at-turn-end"`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct LevelOutcome {
    pub applies_when_turn_ends: bool,
}

/// The levels a coding session has, in the order the sheet lists them (`SessionView.level`, `session.setLevel`).
pub const SESSION_LEVELS: [&str; 5] = ["read-only", "ask", "ask-risky", "accept-edits", "automatic"];

/// The phone's word for a session that plans, alone or as `plan:<level>` with the level it goes on with once its plan is started. No level of
/// the engine's, which keeps such a session at read-only with `planning` beside it.
pub const PLAN_LEVEL: &str = "plan";

/// The engine's call for a coding session's own approval level (per session, never a bot's).
pub const SET_LEVEL_METHOD: &str = "session.setLevel";

/// A level this core knows, by its key.
fn known(v: &Value, key: &str) -> Option<String> {
    value(v, key, 16).filter(|l| SESSION_LEVELS.contains(&l.as_str()))
}

/// `Some` for a level that plans, with the one it goes on with when it names one.
fn plans(level: &str) -> Option<Option<&str>> {
    let rest = level.strip_prefix(PLAN_LEVEL)?;
    if rest.is_empty() { Some(None) } else { rest.strip_prefix(':').map(Some) }
}

/// Its params: the session, the level, and `confirmed: true` where fully automatic is what it comes to.
pub fn level_params(session: &str, level: &str, confirmed: bool) -> Value {
    let then = plans(level);
    let mut params = match then {
        Some(None) => json!({ "id": session, "level": "read-only", "planning": {} }),
        Some(Some(then)) => json!({ "id": session, "level": "read-only", "planning": { "then": then } }),
        None => json!({ "id": session, "level": level }),
    };
    if then.flatten().unwrap_or(level) == "automatic" && confirmed {
        params["confirmed"] = json!(true);
    }
    params
}

/// Sets a coding session's approval level, or has it plan (`PLAN_LEVEL`). "automatic", now or after its plan, goes only after the person confirmed
/// it on the phone, and then carries `confirmed: true`; no other level carries it. An engine that doesn't have the method answers -32601 (the
/// caller shows the update line).
pub async fn set_session_level(c: &impl Caller, session: &str, level: &str, confirmed: bool) -> Result<LevelOutcome, CoreError> {
    need_session(session)?;
    let then = plans(level);
    let comes_to = then.flatten().unwrap_or(level);
    if then != Some(None) && !SESSION_LEVELS.contains(&comes_to) {
        return Err(CoreError::invalid("not an approval level"));
    }
    if comes_to == "automatic" && !confirmed {
        return Err(CoreError::invalid("fully automatic needs the person's confirmation"));
    }
    let v = c.call_json(SET_LEVEL_METHOD, level_params(session, level, confirmed)).await?;
    Ok(LevelOutcome { applies_when_turn_ends: raw_str(&v, "applies") == Some("at-turn-end") })
}

pub async fn composer(c: &impl Caller, session: &str) -> Result<ComposerOffers, CoreError> {
    need_session(session)?;
    composer_offers(&c.call_json("session.composerOffers", json!({ "id": session })).await?)
}

/// Whether `session.openQuestions` may have cut this question's text: 2,000 units (one less where a surrogate pair stood at the cut), an ellipsis last.
fn was_cut(question: &str) -> bool {
    question.ends_with('…') && matches!(question.encode_utf16().count(), 1_999 | 2_000)
}

/// The questions open in a session, in the order asked (`session.openQuestions`). An engine without that door is
/// read from the newest page of the log (200 events), which misses a question asked before it.
pub async fn open_questions_of(c: &impl Caller, session: &str) -> Result<Vec<AskQuestion>, CoreError> {
    need_session(session)?;
    match c.call_json("session.openQuestions", json!({ "id": session })).await {
        Ok(r) => {
            let mut open = open_questions(&r)?;
            for q in open.iter_mut().filter(|q| q.questions.iter().any(|x| was_cut(&x.question))) {
                // The engine cuts a long question here; its log holds the whole. Without it the cut one stays, which `session.answer` takes too.
                let log = history(c, session, i64::try_from(q.seq).ok().and_then(|s| s.checked_add(1)), 1).await;
                let whole = log.ok().and_then(|p| p.items.into_iter().find_map(|i| match i.kind {
                    ItemKind::QuestionAsked { question } if question.call_id == q.call_id => Some(question),
                    _ => None,
                }));
                if let Some(whole) = whole.filter(|w| w.questions.len() == q.questions.len()) {
                    for (mine, full) in q.questions.iter_mut().zip(whole.questions) {
                        if was_cut(&mine.question) && full.question.starts_with(mine.question.trim_end_matches('…')) {
                            mine.question = full.question;
                        }
                    }
                }
            }
            Ok(open)
        }
        Err(CoreError::Rpc { code: -32601 | -32010, .. }) => Ok(open_question(&history(c, session, None, 200).await?.items).into_iter().collect()),
        Err(e) => Err(e),
    }
}

/// The question waiting in a session: the newest open one.
pub async fn pending_question(c: &impl Caller, session: &str) -> Result<Option<AskQuestion>, CoreError> {
    Ok(open_questions_of(c, session).await?.pop())
}

pub async fn answer_question(c: &impl Caller, session: &str, call_id: &str, answers: HashMap<String, String>) -> Result<(), CoreError> {
    need_session(session)?;
    c.call_json("session.answer", json!({ "id": session, "callId": call_id, "answers": answers })).await.map(|_| ())
}

/// Follows a conversation live (`session.attach`): its events arrive as `SessionEvent`s from then on (and from `since`
/// when given). Returns the newest place in its log.
pub async fn attach(c: &impl Caller, session: &str, since: Option<u64>) -> Result<u64, CoreError> {
    need_session(session)?;
    let mut p = json!({ "id": session });
    if let Some(s) = since { p["since"] = json!(s); }
    let r = c.call_json("session.attach", p).await?;
    Ok(get(&r, "lastSeq").and_then(Value::as_u64).unwrap_or(0))
}

/// Stops following a conversation (`session.detach`).
pub async fn detach(c: &impl Caller, session: &str) -> Result<(), CoreError> {
    need_session(session)?;
    c.call_json("session.detach", json!({ "id": session })).await.map(|_| ())
}

/// The ids of the cards pending now (`card.list`): the cards themselves only ever come from the core's own issue.
pub async fn pending_card_ids(c: &impl Caller) -> Result<Vec<String>, CoreError> {
    let r = c.call_json("card.list", json!({})).await?;
    Ok(arr(&r, "cards").iter().filter_map(|x| raw_str(x, "id")).filter(|i| crate::cards::is_card_id(i)).map(str::to_string).collect())
}

/// How a card was settled, read back after an answer timed out (`card.get`): its outcome (None while it waits) and the
/// option that settled it.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct CardOutcome {
    pub outcome: Option<String>,
    pub option: Option<String>,
}

pub async fn card_outcome(c: &impl Caller, id: &str) -> Result<CardOutcome, CoreError> {
    if !crate::cards::is_card_id(id) { return Err(CoreError::invalid("not a card id")); }
    let r = c.call_json("card.get", json!({ "id": id })).await?;
    Ok(CardOutcome { outcome: raw_str(&r, "outcome").map(other), option: raw_str(&r, "option").map(other) })
}

/// Skips a question (`session.answer` with `skipped`): no answers; the engine tells the bot or the agent that asked, which goes on.
/// Only the person may skip. An agent's is skipped only where `AskQuestion.can_skip` says so: an older engine would take it as an empty answer.
pub async fn skip_question(c: &impl Caller, session: &str, call_id: &str) -> Result<(), CoreError> {
    need_session(session)?;
    c.call_json("session.answer", json!({ "id": session, "callId": call_id, "answers": {}, "skipped": true })).await.map(|_| ())
}

/// `computer`: another of the person's environments, which answers for itself; none: the paired one.
pub async fn backends(c: &impl Caller, computer: Option<String>) -> Result<Vec<AgentBackend>, CoreError> {
    let r = c.call_json("agent.backends", computer.map_or(json!({}), |cm| json!({ "computer": cm }))).await?;
    answer_of(&r, "agent.backends")?;
    Ok(arr(&r, "backends").iter().filter_map(backend).collect())
}

pub async fn start_options(c: &impl Caller, backend_id: &str, computer: Option<String>) -> Result<BackendOptions, CoreError> {
    let mut p = json!({ "backend": backend_id });
    if let Some(cm) = computer {
        p["computer"] = json!(cm);
    }
    let r = c.call_json("agent.options", p).await?;
    answer_of(&r, "agent.options")?;
    Ok(backend_options(&r, backend_id))
}

pub async fn recent_start(c: &impl Caller) -> Result<RecentStart, CoreError> {
    let r = c.call_json("agent.recent", json!({})).await?;
    answer_of(&r, "agent.recent")?;
    Ok(recent(&r))
}

pub async fn start_session(c: &impl Caller, s: StartRequest) -> Result<StartedSession, CoreError> {
    start(c, s, None).await
}

pub async fn start_project(c: &impl Caller, s: StartRequest, name: &str) -> Result<StartedSession, CoreError> {
    let name = name.trim();
    if name.is_empty() || name.encode_utf16().count() > 120 || name.chars().any(unshown) {
        return Err(CoreError::invalid("Choose a short project name."));
    }
    start(c, s, Some(name)).await
}

pub async fn finish_project(c: &impl Caller, session: &str) -> Result<(), CoreError> {
    need_session(session)?;
    let r = c.call_json("agent.finishProject", json!({ "session": session })).await?;
    if boolean(&r, "ok") != Some(true) {
        return Err(CoreError::protocol("The environment did not confirm finishing the project."));
    }
    Ok(())
}

/// Read again on every connect. Absence of the method means no new controls.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct PhoneFeatures {
    pub features: Vec<String>,
    pub private_chats: Vec<String>,
}

pub async fn phone_features(c: &impl Caller) -> Result<PhoneFeatures, CoreError> {
    let r = c.call_json("session.phoneFeatures", json!({})).await?;
    answer_of(&r, "session.phoneFeatures")?;
    Ok(PhoneFeatures {
        features: arr(&r, "features").iter().take(64).filter_map(Value::as_str)
            .filter(|s| s.len() <= 64 && s.is_ascii()).map(str::to_string).collect(),
        private_chats: arr(&r, "privateChats").iter().filter_map(Value::as_str).filter(|s| is_session_id(s)).map(str::to_string).collect(),
    })
}

pub async fn start_private(c: &impl Caller, computer: &str, model: Option<String>, effort: Option<String>) -> Result<String, CoreError> {
    need_computer(computer)?;
    let mut p = json!({ "computer": computer });
    if let Some(model) = model { p["model"] = json!(model); }
    if let Some(effort) = effort { p["effort"] = json!(effort); }
    let r = c.call_json("agent.startPrivate", p).await?;
    raw_str(&r, "session").filter(|s| is_session_id(s)).map(str::to_string).ok_or_else(|| CoreError::protocol("private chat not confirmed"))
}

pub async fn close_private(c: &impl Caller, session: &str) -> Result<(), CoreError> {
    need_session(session)?;
    let r = c.call_json("session.closePrivate", json!({ "id": session })).await?;
    if boolean(&r, "ok") == Some(true) { Ok(()) } else { Err(CoreError::protocol("private chat close not confirmed")) }
}

/// Only an explicit yes on the named coding session makes a request. A pending desktop card
/// is not a deletion receipt. Unreachable agent environments can finish cleanup later.
pub async fn delete_coding_session(c: &impl Caller, session: &str, confirmed: bool) -> Result<Vec<String>, CoreError> {
    need_session(session)?;
    if !confirmed { return Err(CoreError::protocol("deletion was not confirmed")); }
    let r = c.call_json("session.delete", json!({ "id": session, "confirm": true })).await?;
    if boolean(&r, "applied") != Some(true) { return Err(CoreError::protocol("the environment did not confirm deletion")); }
    Ok(arr(&r, "later").iter().take(64).filter_map(Value::as_str).map(|name| computers_words(name, 256)).collect())
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct PhoneFileHit {
    pub path: String,
    pub folder: bool,
    pub line: Option<i64>,
    pub text: Option<String>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct PhoneFileMatches {
    pub hits: Vec<PhoneFileHit>,
    pub next: Option<String>,
    pub cut: bool,
}

pub async fn find_files(c: &impl Caller, session: &str, query: &str, mode: &str, cursor: Option<String>) -> Result<PhoneFileMatches, CoreError> {
    need_session(session)?;
    if query.is_empty() || query.encode_utf16().count() > 200 || !matches!(mode, "name" | "content" | "both") {
        return Err(CoreError::invalid("invalid file search"));
    }
    let mut p = json!({"id":session,"query":query,"mode":mode,"limit":30});
    if let Some(cursor) = cursor { p["cursor"] = json!(cursor); }
    let r = c.call_json("session.findFiles", p).await?;
    let mut hits = Vec::new();
    let mut cut = boolean(&r, "cut").ok_or_else(|| CoreError::protocol("invalid search reply"))?;
    for row in arr(&r, "hits").iter().take(30) {
        let Some(path) = value(row, "path", 4096).filter(|p| p.split('/').all(|s| !matches!(s, "" | "." | "..") && !s.contains('\\'))) else { cut = true; continue; };
        let Some(folder) = boolean(row, "folder") else { cut = true; continue; };
        hits.push(PhoneFileHit { path, folder, line: int(row, "line").filter(|n| *n > 0), text: text(row, "text", 320) });
    }
    Ok(PhoneFileMatches { hits, next: value(&r, "next", 64), cut })
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct NewLibraryFile {
    pub id: String,
    pub name: String,
}

pub async fn create_library_file(c: &impl Caller, name: &str, extension: &str) -> Result<NewLibraryFile, CoreError> {
    if name.encode_utf16().count() > 255 || !matches!(extension, "docx" | "xlsx" | "pptx" | "whiteboard" | "datapage" | "svg" | "figcraft") {
        return Err(CoreError::invalid("invalid new file"));
    }
    let r = c.call_json("library.create", json!({"name":name,"extension":extension})).await?;
    let id = value(&r, "id", 700).filter(|s| s.starts_with("p.")).ok_or_else(|| CoreError::protocol("missing library file id"))?;
    let name = value(&r, "name", 255).filter(|s| !s.contains('/') && !s.contains('\\') && id.ends_with(&format!("/{s}")))
        .ok_or_else(|| CoreError::protocol("invalid library file name"))?;
    Ok(NewLibraryFile { id, name })
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ToolPreview {
    pub n: i64,
    pub name: String,
    pub preview: String,
}

pub async fn tool_previews(c: &impl Caller, session: &str, call: &str, after: i64) -> Result<Vec<ToolPreview>, CoreError> {
    need_session(session)?;
    let r = c.call_json("session.toolPreview", json!({ "id": session, "call": call, "after": after })).await?;
    answer_of(&r, "session.toolPreview")?;
    Ok(arr(&r, "items").iter().take(8).filter_map(|item| Some(ToolPreview {
        n: int(item, "n")?, name: text(item, "name", 255)?, preview: small_picture(item, "preview")?,
    })).collect())
}

/// What a start made. `note`: it is on an environment that can't be reached now, so it can't be opened yet; a whole sentence for the person.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct StartedSession {
    pub session: String,
    pub note: Option<String>,
}

async fn start(c: &impl Caller, s: StartRequest, name: Option<&str>) -> Result<StartedSession, CoreError> {
    let mut p = json!({ "backend": s.backend, "computer": s.computer });
    if s.worktree {
        if s.chat || name.is_some() { return Err(CoreError::invalid("a worktree needs a coding folder")); }
        p["worktree"] = match s.base {
            None => json!({}),
            Some(base) if !base.is_empty() && base.encode_utf16().count() <= 256 && !base.chars().any(unshown) => json!({ "base": base }),
            _ => return Err(CoreError::invalid("invalid worktree base")),
        };
    } else if s.base.is_some() { return Err(CoreError::invalid("a base needs a worktree")); }
    if s.chat { p["chat"] = json!(true); } else { p["root"] = json!(s.root); }
    if let Some(name) = name {
        p["projectName"] = json!(name);
    }
    for (k, v) in [("model", s.model), ("effort", s.effort), ("prompt", s.prompt)] {
        if let Some(v) = v {
            p[k] = json!(v);
        }
    }
    let r = c.call_json("agent.start", p).await?;
    let session = raw_str(&r, "session").filter(|x| is_session_id(x)).map(str::to_string).ok_or_else(|| CoreError::protocol("agent.start answered no session"))?;
    Ok(StartedSession { session, note: text(&r, "note", 1_000).filter(|n| !n.trim().is_empty()) })
}

pub async fn models_list(c: &impl Caller, session: Option<String>) -> Result<ModelsList, CoreError> {
    let p = match session {
        Some(s) => json!({ "session": s }),
        None => json!({}),
    };
    let r = c.call_json("models.list", p).await?;
    answer_of(&r, "models.list")?;
    Ok(models(&r))
}

/// `bot.create` from a phone: a name, a model and what the bot should do (its instructions). Blank ones are not sent, so an engine
/// that still refuses them makes the bot of a name and a model as before.
pub async fn create_bot(c: &impl Caller, name: &str, model: Option<String>, instructions: Option<String>) -> Result<Bot, CoreError> {
    let mut p = json!({ "name": name });
    if let Some(m) = model {
        p["model"] = json!(m);
    }
    if let Some(i) = instructions.filter(|i| !i.trim().is_empty()) {
        p["instructions"] = json!(i);
    }
    let r = c.call_json("bot.create", p).await?;
    get(&r, "bot").and_then(bot).ok_or_else(|| CoreError::protocol("bot.create answered no bot"))
}

pub async fn commands(c: &impl Caller) -> Result<Vec<PluginCommand>, CoreError> {
    let r = c.call_json("command.list", json!({})).await?;
    answer_of(&r, "command.list")?;
    Ok(commands_of(&r))
}

pub async fn run_command(c: &impl Caller, name: &str) -> Result<(), CoreError> {
    c.call_json("command.run", json!({ "name": name })).await.map(|_| ())
}

// ---------------------------------------------------------------------------------------------------------------
// Tabs a phone may watch (`browser.watchable`)
// ---------------------------------------------------------------------------------------------------------------

/// Whose a tab is.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum WatchOwner {
    /// A bot's tab.
    Bot { id: String },
    /// A coding session's own tab.
    Session { id: String },
    /// A plugin's, in its own partition.
    Plugin { id: String },
    /// The person's own, in their logged-in partition.
    User,
    Other { value: String },
}

/// A tab on a computer the person may watch (`TabView`, from `browser.watchable`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct WatchableTab {
    /// The tab's id, as the computer gave it (handed back to `watch_tab` unchanged).
    pub id: String,
    pub computer: String,
    pub owner: WatchOwner,
    pub title: String,
    pub url: String,
    pub width: u32,
    pub height: u32,
    pub loading: bool,
    /// The person holds the tab in the computer's browser view: the bot's commands are refused meanwhile.
    pub held_by_user: bool,
    /// An inline site image from the computer. A viewer never fetches a URL for it.
    pub icon: Option<String>,
}

fn is_tab_icon(s: &str) -> bool {
    if s.len() > 16 * 1024 {
        return false;
    }
    let Some((kind, body)) = s.strip_prefix("data:image/").and_then(|v| v.split_once(";base64,")) else {
        return false;
    };
    let data = body.trim_end_matches('=');
    matches!(kind, "png" | "x-icon" | "vnd.microsoft.icon" | "svg+xml" | "gif" | "webp" | "jpeg")
        && !data.is_empty()
        && body.len() - data.len() <= 2
        && data.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/'))
}

pub fn watchable_tab(v: &Value) -> Option<WatchableTab> {
    let id = value(v, "id", 128)?;
    let o = get(v, "owner")?;
    let owner = match raw_str(o, "kind")? {
        "bot" => WatchOwner::Bot { id: raw_str(o, "bot").filter(|b| is_bot_id(b))?.to_string() },
        "session" => WatchOwner::Session { id: raw_str(o, "session").filter(|s| is_session_id(s))?.to_string() },
        "plugin" => WatchOwner::Plugin { id: other(raw_str(o, "plugin")?) },
        "user" => WatchOwner::User,
        x => WatchOwner::Other { value: other(x) },
    };
    let vp = get(v, "viewport");
    let side = |k: &str| vp.and_then(|p| int(p, k)).filter(|n| (1..=16_384).contains(n)).map_or(0, |n| n as u32);
    Some(WatchableTab {
        id,
        computer: text(v, "computer", 63).unwrap_or_default(),
        owner,
        title: text(v, "title", 200).unwrap_or_default(),
        url: text(v, "url", 500).unwrap_or_default(),
        width: side("width"),
        height: side("height"),
        loading: boolean(v, "loading").unwrap_or(false),
        held_by_user: boolean(v, "heldByUser").unwrap_or(false),
        icon: raw_str(v, "icon").filter(|s| is_tab_icon(s)).map(str::to_owned),
    })
}

/// A call's parameters about a page or a screen, with the environment they are of; None: the one this phone is linked to.
pub(crate) fn whose(mut params: Value, on: Option<&str>) -> Value {
    if let Some(name) = on {
        params["computer"] = json!(name);
    }
    params
}

/// The answer is of the environment that was asked for. A MOSS from before it could be named leaves the name out and answers with its own pages and
/// displays: nothing of such an answer is shown.
fn is_of(r: &Value, on: Option<&str>) -> Result<(), CoreError> {
    let Some(name) = on else { return Ok(()) };
    if raw_str(r, "computer").is_some_and(|c| c.to_lowercase() == name.to_lowercase()) {
        return Ok(());
    }
    Err(CoreError::refused(format!("{} can't be shown from here. Update MOSS on the environment this phone is connected to.", other(name))))
}

/// `browser.watchable`: an environment's tabs a viewer may watch (`on`, by its name; None: the one this phone is linked to); a tab whose id the phone
/// couldn't hand back is dropped.
pub async fn watchable(c: &impl Caller, on: Option<&str>) -> Result<Vec<WatchableTab>, CoreError> {
    let r = c.call_json("browser.watchable", whose(json!({}), on)).await?;
    answer_of(&r, "browser.watchable")?;
    is_of(&r, on)?;
    Ok(arr(&r, "tabs").iter().filter_map(watchable_tab).take(200).collect())
}

// ---------------------------------------------------------------------------------------------------------------
// Displays a phone may watch and drive (`screen.displays`)
// ---------------------------------------------------------------------------------------------------------------

/// One display of the computer (`ScreenDisplay`): points are the computer's layout units, pixels the display's own.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ScreenDisplay {
    /// The display's id, handed back to `watch_screen` unchanged.
    pub id: u32,
    /// Its top-left corner in the computer's layout, in points.
    pub x: f64,
    pub y: f64,
    /// Its size in points: what a viewer's input and the cursor are measured in.
    pub width: f64,
    pub height: f64,
    pub pixel_width: u32,
    pub pixel_height: u32,
    /// Pixels per point (2 on a Retina display).
    pub scale: f64,
    pub main: bool,
}

/// `screen.displays`'s answer: the displays, and the computer's reason when the list is empty for one (no screen helper
/// on that computer), cleaned: the computer's words.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ScreenDisplays {
    pub displays: Vec<ScreenDisplay>,
    pub computers_reason: Option<String>,
    /// The kind of computer ("macos", "windows" or "linux"): the viewer names the modifier keys by it. None: the computer didn't say (a Mac).
    pub os: Option<String>,
    /// What can't be done from elsewhere while no one is at that computer, one plain sentence each: the computer's words.
    pub away: Vec<String>,
}

/// `os` of a `screen.displays` answer: one of the three kinds the protocol names, or None (anything else is not read).
pub fn screen_os(r: &Value) -> Option<String> {
    raw_str(r, "os").filter(|s| matches!(*s, "macos" | "windows" | "linux")).map(str::to_string)
}

pub fn screen_display(v: &Value) -> Option<ScreenDisplay> {
    let id = get(v, "id").and_then(Value::as_f64).filter(|n| n.fract() == 0.0 && (0.0..=u32::MAX as f64).contains(n))? as u32;
    let num = |k: &str| get(v, k).and_then(Value::as_f64).filter(|n| n.is_finite());
    let positive = |k: &str| num(k).filter(|n| *n > 0.0);
    let pixels = |k: &str| int(v, k).filter(|n| (1..=1_000_000).contains(n)).map(|n| n as u32);
    Some(ScreenDisplay {
        id,
        x: num("x")?,
        y: num("y")?,
        width: positive("width")?,
        height: positive("height")?,
        pixel_width: pixels("pixelWidth").unwrap_or(0),
        pixel_height: pixels("pixelHeight").unwrap_or(0),
        scale: positive("scale").unwrap_or(1.0),
        main: boolean(v, "main").unwrap_or(false),
    })
}

/// `screen.displays`: an environment's displays this phone may watch (`on` as `watchable`'s); one that isn't a display is dropped.
pub async fn screen_displays(c: &impl Caller, on: Option<&str>) -> Result<ScreenDisplays, CoreError> {
    let r = c.call_json("screen.displays", whose(json!({}), on)).await?;
    answer_of(&r, "screen.displays")?;
    is_of(&r, on)?;
    Ok(ScreenDisplays {
        displays: arr(&r, "displays").iter().filter_map(screen_display).take(64).collect(),
        computers_reason: text(&r, "reason", 256),
        os: screen_os(&r),
        away: arr(&r, "away").iter().filter_map(Value::as_str).map(|l| computers_words(l, 256)).filter(|l| !l.trim().is_empty()).take(8).collect(),
    })
}

// ---------------------------------------------------------------------------------------------------------------
// What a bot does on a screen (`screen.bot`, `screen_bot_changed`); taking it over is the watch's (`link/screen_watch.rs`)
// ---------------------------------------------------------------------------------------------------------------

/// The most bytes of a picture `screen.bot` answers with (`SCREEN_BOT_PICTURE_MAX`).
const BOT_PICTURE_MAX: usize = 480 * 1024;

/// What a bot does on an environment's screen now.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct BotScreen {
    pub bot: String,
    /// The whole screen, or a part of it the bot looked at; false: one app's window.
    pub whole: bool,
    pub app: Option<String>,
    /// What it does, in its own words.
    pub doing: Option<String>,
    /// The newest picture's number, which only grows.
    pub picture: Option<u64>,
    /// Where the bot's pointer is in that picture, as parts of its width and height.
    pub pointer_x: Option<f64>,
    pub pointer_y: Option<f64>,
    /// One of the person's devices has the screen, and the bot waits.
    pub taken: bool,
}

impl BotScreen {
    pub fn size(&self) -> usize {
        self.bot.len() + self.app.as_ref().map_or(0, String::len) + self.doing.as_ref().map_or(0, String::len) + 48
    }
}

/// The newest picture the bot took there itself: a JPEG.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct BotScreenPicture {
    pub number: u64,
    pub width: u32,
    pub height: u32,
    pub jpeg: Vec<u8>,
}

/// `now` None: the bot uses nothing on that screen. `picture` None: there is none, or none newer than the one asked with.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct BotScreenNow {
    pub now: Option<BotScreen>,
    pub picture: Option<BotScreenPicture>,
}

pub fn bot_screen(v: &Value) -> Option<BotScreen> {
    let part = |k: &str| get(v, "pointer").and_then(|p| get(p, k)).and_then(Value::as_f64).filter(|n| (0.0..=1.0).contains(n));
    let (x, y) = (part("x"), part("y"));
    let words = |k: &str| text(v, k, 80).filter(|t| !t.trim().is_empty());
    Some(BotScreen {
        bot: raw_str(v, "bot").filter(|b| crate::cards::is_bot_id(b))?.to_string(),
        whole: raw_str(v, "on") == Some("screen"),
        app: words("app"),
        doing: words("doing"),
        picture: int(v, "picture").filter(|n| *n > 0).map(|n| n as u64),
        pointer_x: x.filter(|_| y.is_some()),
        pointer_y: y.filter(|_| x.is_some()),
        taken: boolean(v, "taken") == Some(true),
    })
}

/// A `screen_bot_changed` event: the bot, and what it does now.
pub fn bot_screen_change(v: &Value) -> Option<(String, Option<BotScreen>)> {
    let bot = raw_str(v, "bot").filter(|b| crate::cards::is_bot_id(b))?.to_string();
    let now = get(v, "now").and_then(bot_screen).filter(|n| n.bot == bot);
    Some((bot, now))
}

fn bot_picture(v: &Value) -> Option<BotScreenPicture> {
    use base64::Engine;
    let data = raw_str(v, "data").filter(|d| d.len() <= BOT_PICTURE_MAX.div_ceil(3) * 4)?;
    let jpeg = base64::engine::general_purpose::STANDARD.decode(data).ok().filter(|b| b.starts_with(&[0xff, 0xd8, 0xff]))?;
    let side = |k: &str| int(v, k).filter(|n| (1..=8192).contains(n)).map(|n| n as u32);
    Some(BotScreenPicture { number: int(v, "number").filter(|n| *n > 0)? as u64, width: side("width")?, height: side("height")?, jpeg })
}

/// `screen.bot`: what a bot does on an environment's screen (`on` as `watchable`'s), with its newest picture unless that is the one numbered `after`.
pub async fn bot_screen_now(c: &impl Caller, bot: &str, after: Option<u64>, on: Option<&str>) -> Result<BotScreenNow, CoreError> {
    let mut p = json!({ "bot": bot });
    if let Some(n) = after {
        p["after"] = json!(n);
    }
    let r = c.call_json("screen.bot", whose(p, on)).await?;
    answer_of(&r, "screen.bot")?;
    let now = get(&r, "now").and_then(bot_screen).filter(|n| n.bot == bot);
    let picture = if now.is_some() { get(&r, "image").and_then(bot_picture) } else { None };
    Ok(BotScreenNow { now, picture })
}

/// `screen.giveBack`: the bot or the session has its screen again and goes on. Nothing happens where this phone hasn't taken it.
pub async fn give_back_screen(c: &impl Caller, worker: &ScreenWorker, on: Option<&str>) -> Result<(), CoreError> {
    let r = c.call_json("screen.giveBack", whose(worker.named(), on)).await?;
    answer_of(&r, "screen.giveBack")
}

// ---------------------------------------------------------------------------------------------------------------
// Computers in use, by bots and by coding sessions (`screen.works`, `screen.work`, `screen_work_changed`): the card in a conversation
// ---------------------------------------------------------------------------------------------------------------

/// The most `screen.works` answers with.
const WORKS_MAX: usize = 256;

/// Whose work it is.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum ScreenWorker {
    Bot { id: String },
    Session { id: String },
}

impl ScreenWorker {
    /// As a call names it: `{ "bot": .. }` or `{ "session": .. }`.
    pub fn named(&self) -> Value {
        match self {
            ScreenWorker::Bot { id } => json!({ "bot": id }),
            ScreenWorker::Session { id } => json!({ "session": id }),
        }
    }
    /// The one of the two that is named; none where both are, or neither.
    fn read(v: &Value) -> Option<ScreenWorker> {
        match (raw_str(v, "bot"), raw_str(v, "session")) {
            (Some(b), None) if crate::cards::is_bot_id(b) => Some(ScreenWorker::Bot { id: b.to_string() }),
            (None, Some(s)) if crate::cards::is_session_id(s) => Some(ScreenWorker::Session { id: s.to_string() }),
            _ => None,
        }
    }
    pub fn size(&self) -> usize {
        match self {
            ScreenWorker::Bot { id } | ScreenWorker::Session { id } => id.len(),
        }
    }
}

/// What the work is on: one app's window, the whole screen, or MOSS's built-in browser.
#[derive(Clone, Copy, Debug, PartialEq, uniffi::Enum)]
pub enum ScreenWorkOn {
    App,
    Screen,
    Browser,
}

/// One of the person's devices has the screen: this one, or another by its name where that is known.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ScreenTaken {
    pub mine: bool,
    pub by: Option<String>,
}

/// A computer in use: what a bot or a coding session does there now.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ScreenWork {
    pub worker: ScreenWorker,
    /// The environment it is on, by its name.
    pub computer: String,
    pub on: ScreenWorkOn,
    pub app: Option<String>,
    /// What it does, in the words the agent gave its step.
    pub doing: Option<String>,
    /// The newest picture's number, which only grows; none: there is no picture yet.
    pub picture: Option<u64>,
    /// Where the agent's pointer is in that picture, as parts of its width and height.
    pub pointer_x: Option<f64>,
    pub pointer_y: Option<f64>,
    /// The browser's tab, for `watch_tab` on `computer`.
    pub tab: Option<String>,
    pub taken: Option<ScreenTaken>,
}

impl ScreenWork {
    pub fn size(&self) -> usize {
        let len = |t: &Option<String>| t.as_ref().map_or(0, String::len);
        self.worker.size() + self.computer.len() + len(&self.app) + len(&self.doing) + len(&self.tab) + self.taken.as_ref().map_or(0, |t| len(&t.by)) + 64
    }
}

/// `now` None: it uses nothing there. `picture` None: there is none, or none newer than the one asked with.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ScreenWorkNow {
    pub now: Option<ScreenWork>,
    pub picture: Option<BotScreenPicture>,
}

/// A change: whose work, on which environment, and what it is now; None: it is over there.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ScreenWorkChange {
    pub worker: ScreenWorker,
    pub computer: String,
    pub now: Option<ScreenWork>,
}

fn computer_of(v: &Value) -> Option<String> {
    value(v, "computer", 63)
}

pub fn screen_work(v: &Value) -> Option<ScreenWork> {
    let part = |k: &str| get(v, "pointer").and_then(|p| get(p, k)).and_then(Value::as_f64).filter(|n| (0.0..=1.0).contains(n));
    let (x, y) = (part("x"), part("y"));
    let words = |v: &Value, k: &str, max: usize| text(v, k, max).filter(|t| !t.trim().is_empty());
    let on = match raw_str(v, "on")? {
        "app" => ScreenWorkOn::App,
        "screen" => ScreenWorkOn::Screen,
        "browser" => ScreenWorkOn::Browser,
        _ => return None,
    };
    Some(ScreenWork {
        worker: ScreenWorker::read(v)?,
        computer: computer_of(v)?,
        on,
        app: words(v, "app", 80),
        doing: words(v, "doing", 80),
        picture: int(v, "picture").filter(|n| *n > 0).map(|n| n as u64),
        pointer_x: x.filter(|_| y.is_some()),
        pointer_y: y.filter(|_| x.is_some()),
        tab: value(v, "tab", 128).filter(|_| on == ScreenWorkOn::Browser),
        taken: get(v, "taken").filter(|t| t.is_object()).map(|t| ScreenTaken { mine: boolean(t, "mine") == Some(true), by: words(t, "by", 200) }),
    })
}

/// A `screen_work_changed` event.
pub fn screen_work_change(v: &Value) -> Option<ScreenWorkChange> {
    let (worker, computer) = (ScreenWorker::read(v)?, computer_of(v)?);
    let now = get(v, "now").and_then(screen_work).filter(|n| n.worker == worker && n.computer == computer);
    Some(ScreenWorkChange { worker, computer, now })
}

/// `screen.works`: every bot and coding session at a computer now, on any of the person's environments, the newest use first and without pictures.
pub async fn screen_works(c: &impl Caller) -> Result<Vec<ScreenWork>, CoreError> {
    let r = c.call_json("screen.works", json!({})).await?;
    answer_of(&r, "screen.works")?;
    Ok(get(&r, "list").and_then(Value::as_array).map(|l| l.iter().take(WORKS_MAX).filter_map(screen_work).collect()).unwrap_or_default())
}

/// `screen.work`: what one does on an environment, with the newest picture it took itself unless that is the one numbered `after`.
pub async fn screen_work_now(c: &impl Caller, worker: &ScreenWorker, after: Option<u64>, on: Option<&str>) -> Result<ScreenWorkNow, CoreError> {
    let mut p = worker.named();
    if let Some(n) = after {
        p["after"] = json!(n);
    }
    let r = c.call_json("screen.work", whose(p, on)).await?;
    answer_of(&r, "screen.work")?;
    let now = get(&r, "now").and_then(screen_work).filter(|n| n.worker == *worker);
    let picture = if now.is_some() { get(&r, "image").and_then(bot_picture) } else { None };
    Ok(ScreenWorkNow { now, picture })
}

// ---------------------------------------------------------------------------------------------------------------
// The engine's notices (`notices.list`, `notice_changed`): what MOSS has to tell the person that is neither a card
// nor a message. Shown as the desktop draws them: the engine's sentence, then the names it is about.
// ---------------------------------------------------------------------------------------------------------------

/// The most notices the engine keeps, and the most one list or event carries (`NOTICES_MAX`).
pub const NOTICES_MAX: usize = 200;
/// The longest a name is shown before it is cut in the middle (the desktop's `asName`).
const NOTICE_NAME_MAX: usize = 40;

/// One of the engine's own sentences by its key in the apps' lists and the names in it: the app says it in the person's language, or draws the English
/// sentence that comes with it where it doesn't know the key.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Told { pub key: String, pub names: Vec<ToldName> }

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ToldName { pub name: String, pub value: String }

fn told(v: &Value, k: &str) -> Option<Told> { told_of(get(v, "told").and_then(|t| get(t, k))?) }

fn told_of(t: &Value) -> Option<Told> {
    let names = get(t, "names").and_then(Value::as_object);
    let names = names.map(|m| m.iter().filter_map(|(n, x)| Some(ToldName { name: n.clone(), value: text_of(Some(x).filter(|x| x.is_string()), 400)? })).collect());
    Some(Told { key: value(t, "key", 100)?, names: names.unwrap_or_default() })
}

/// One engine notice. `names` is the places it is about as the desktop shows them: each name (computer, folder, file,
/// bot, in that order) in quotes and cut in the middle at 40 characters, joined by " · "; None when it names none.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Notice {
    pub id: String,
    /// A short stable string per source; never shown.
    pub kind: String,
    pub text: String,
    pub names: Option<String>,
    /// How many more of the same kind from the same computer were folded into this one.
    pub more: Option<u32>,
    pub first: i64,
    pub at: i64,
    /// How many times it was said (1 for once).
    pub count: u32,
    pub seen: bool,
    /// What a bot can't say itself: `text` is its few words, `said` the sentence under them.
    pub warning: Option<WarningKind>,
    pub said: Option<String>,
    /// `text` and `said` by their keys; none from an older engine.
    pub told: Option<Told>,
    pub told_said: Option<Told>,
}

/// `notices.list`: the notices, newest first, and how many are unseen (counted over the notices read).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct NoticeList {
    pub notices: Vec<Notice>,
    pub unseen: u32,
}

/// The desktop's `asName`: a name as a value, in quotes, a run of control characters one space, cut in the middle past
/// `max` characters, a backslash or quote inside it escaped; a hidden character is drawn as its escape.
fn as_name(raw: &str, max: usize) -> String {
    let mut plain = String::with_capacity(raw.len());
    let mut in_run = false;
    for c in raw.chars() {
        let ctl = matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}');
        if ctl {
            if !in_run { plain.push(' '); }
            in_run = true;
        } else {
            plain.push(c);
            in_run = false;
        }
    }
    let chars: Vec<char> = plain.chars().collect();
    let cut: String = if chars.len() <= max {
        plain
    } else {
        let head = (max - 1).div_ceil(2);
        let tail = (max - 1) / 2;
        chars[..head].iter().collect::<String>() + "\u{2026}" + &chars[chars.len() - tail..].iter().collect::<String>()
    };
    let shown = sealed_escape(&cut, false);
    let mut out = String::with_capacity(shown.len() + 2);
    out.push('"');
    for c in shown.chars() {
        if c == '\\' || c == '"' { out.push('\\'); }
        out.push(c);
    }
    out.push('"');
    out
}

/// One notice as the engine sent it, or None when it lacks what identifies or says it (an id, a kind, its sentence,
/// its times). Names longer than the protocol allows are left out; no field is rewritten.
pub fn notice(v: &Value) -> Option<Notice> {
    let id = value(v, "id", 64)?;
    let kind = value(v, "kind", 64)?;
    let text = text(v, "text", 400).filter(|t| !t.trim().is_empty())?;
    let first = int(v, "first")?;
    let at = int(v, "at")?;
    let names = get(v, "where").filter(|w| w.is_object()).map(|w| {
        [("computer", 200), ("folder", 300), ("file", 300), ("bot", 128)]
            .iter()
            .filter_map(|(k, max)| raw_str(w, k).filter(|s| !s.is_empty() && s.encode_utf16().count() <= *max))
            .map(|s| as_name(s, NOTICE_NAME_MAX))
            .collect::<Vec<_>>()
    });
    let names = names.filter(|n| !n.is_empty()).map(|n| n.join(" \u{b7} "));
    let more = int(v, "more").filter(|m| *m >= 1).map(|m| m.min(u32::MAX as i64) as u32);
    let count = int(v, "count").filter(|c| *c >= 1).map_or(1, |c| c.min(u32::MAX as i64) as u32);
    let warning = if raw_str(v, "warning") == Some("plan") { Some(WarningKind::Plan) } else { warning_kind(v) };
    let said = crate::engine::text(v, "said", 500).filter(|t| !t.trim().is_empty());
    Some(Notice { id, kind, text, names, more, first, at, count, seen: boolean(v, "seen").unwrap_or(false), warning, said, told: told(v, "text"), told_said: told(v, "said") })
}

/// A notice array read for display: the bad ones dropped, a repeated id kept once, at most `NOTICES_MAX`.
pub fn notices_of(v: Option<&Value>) -> Vec<Notice> {
    let mut out: Vec<Notice> = Vec::new();
    for n in v.and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]).iter().filter_map(notice) {
        if out.len() >= NOTICES_MAX { break; }
        if !out.iter().any(|o| o.id == n.id) { out.push(n); }
    }
    out
}

/// A `notice_changed` event's params: its notices (the bad ones dropped) and `gone`; None when none of them is usable.
pub fn notice_change(params: &Value) -> Option<(Vec<Notice>, bool)> {
    let notices = notices_of(params.get("notices"));
    (!notices.is_empty()).then(|| (notices, boolean(params, "gone").unwrap_or(false)))
}

pub async fn notices(c: &impl Caller) -> Result<NoticeList, CoreError> {
    let r = c.call_json("notices.list", json!({})).await?;
    answer_of(&r, "notices.list")?;
    let notices = notices_of(get(&r, "notices"));
    let unseen = notices.iter().filter(|n| !n.seen).count() as u32;
    Ok(NoticeList { notices, unseen })
}

/// A notice id the phone hands back: exactly as the engine sent it (the same rule as `notice`), or an error.
fn need_notice(id: &Option<String>) -> Result<(), CoreError> {
    match id {
        Some(i) if i.is_empty() || i.encode_utf16().count() > 64 || i.chars().any(unshown) => Err(CoreError::invalid("not a notice id")),
        _ => Ok(()),
    }
}

fn notice_params(id: Option<String>) -> Value {
    match id {
        Some(i) => json!({ "id": i }),
        None => json!({}),
    }
}

/// `notices.seen`: one notice, or every one when `id` is None. How many changed.
pub async fn notices_seen(c: &impl Caller, id: Option<String>) -> Result<u32, CoreError> {
    need_notice(&id)?;
    let r = c.call_json("notices.seen", notice_params(id)).await?;
    Ok(int(&r, "changed").filter(|n| *n >= 0).map_or(0, |n| n.min(u32::MAX as i64) as u32))
}

/// `notices.dismiss`: one notice, or every one when `id` is None. How many were removed.
pub async fn notices_dismiss(c: &impl Caller, id: Option<String>) -> Result<u32, CoreError> {
    need_notice(&id)?;
    let r = c.call_json("notices.dismiss", notice_params(id)).await?;
    Ok(int(&r, "changed").filter(|n| *n >= 0).map_or(0, |n| n.min(u32::MAX as i64) as u32))
}

impl Notice {
    pub fn size(&self) -> usize {
        self.id.len() + self.kind.len() + self.text.len() + opt(&self.names) + opt(&self.said) + 6 * FIELD
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The one settings list (`settings.list`, `settings.choices`, `settings.set`, `settings_changed`)
// ---------------------------------------------------------------------------------------------------------------

/// Features named in `protocol.hello`'s result (`features`).
pub fn hello_features(v: &Value) -> Vec<String> {
    strings(v, "features", 64).into_iter().take(64).collect()
}

/// The version in `protocol.hello`'s result (`serverVersion`): three numbers, or none.
pub fn hello_version(v: &Value) -> Option<String> {
    let said = get(v, "serverVersion")?.as_str()?;
    let parts: Vec<&str> = said.split('.').collect();
    (parts.len() == 3 && parts.iter().all(|p| (1..=6).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))).then(|| said.to_string())
}

/// A setting's value: a toggle's boolean, a finite number, text, or null for none. Never a secret in a read.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum SettingValue {
    Bool { value: bool },
    Number { value: f64 },
    Text { value: String },
    Null,
}

/// One of a choice's options (`SettingChoice`). `confirm`: choosing it needs the person's one plain confirmation on this device.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SettingChoice {
    pub value: SettingValue,
    pub title: String,
    pub confirm: bool,
    /// A few words beside it (a model's price).
    #[uniffi(default = None)]
    pub detail: Option<String>,
    /// It can't be chosen now: why (a model the chosen place doesn't serve).
    #[uniffi(default = None)]
    pub off: Option<String>,
}

/// A long choice list. `more`: it isn't all there is, and a value that isn't on it may be set too.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SettingChoices {
    pub choices: Vec<SettingChoice>,
    pub more: bool,
}

/// What this caller may do to a setting (`SettingChange`). An unknown value reads as `No`.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum SettingChange {
    Yes,
    Confirm,
    Here,
    No,
}

/// Whose a setting is (`SettingBelongs`).
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum SettingBelongs {
    Computer,
    Person,
    Bot { id: String },
}

/// One entry of an environment's settings list (`SettingsEntry`). `kind` is an open string; the app skips an unknown kind.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SettingsEntry {
    pub download_bytes: Option<i64>,
    pub id: String,
    pub section: String,
    pub title: String,
    pub help: Option<String>,
    pub apps: Vec<String>,
    pub kind: String,
    pub choices: Option<Vec<SettingChoice>>,
    pub choices_from: Option<String>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    /// Never populated on a `secret` entry.
    pub value: Option<SettingValue>,
    /// A `secret` entry's state: whether a key is stored.
    pub set: Option<bool>,
    pub belongs: SettingBelongs,
    pub here_line: Option<String>,
    pub change: SettingChange,
    pub as_of: i64,
}

/// One environment's settings list (`SettingsComputerList`).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SettingsComputerList {
    pub computer: String,
    pub device: String,
    pub is_self: bool,
    pub online: bool,
    pub older: bool,
    pub as_of: Option<i64>,
    pub entries: Vec<SettingsEntry>,
}

fn setting_value_of(v: &Value, display_only: bool) -> Option<SettingValue> {
    match v {
        Value::Null => Some(SettingValue::Null),
        Value::Bool(b) => Some(SettingValue::Bool { value: *b }),
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()).map(|value| SettingValue::Number { value }),
        Value::String(s) => {
            if display_only {
                Some(SettingValue::Text { value: sealed_escape(&s.chars().take(8192).collect::<String>(), false) })
            } else {
                (!s.chars().any(prose_unshown) && s.encode_utf16().count() <= 8192).then(|| SettingValue::Text { value: s.clone() })
            }
        }
        _ => None,
    }
}

fn setting_value_to_json(v: &SettingValue) -> Result<Value, CoreError> {
    match v {
        SettingValue::Bool { value } => Ok(json!(*value)),
        SettingValue::Number { value } => {
            if !value.is_finite() {
                return Err(CoreError::invalid("not a finite number"));
            }
            Ok(json!(*value))
        }
        SettingValue::Text { value } => {
            if value.encode_utf16().count() > 8192 {
                return Err(CoreError::invalid("setting value is too long"));
            }
            Ok(json!(value))
        }
        SettingValue::Null => Ok(Value::Null),
    }
}

pub fn setting_choice(v: &Value) -> Option<SettingChoice> {
    let val = match v.get("value")? {
        Value::Bool(b) => SettingValue::Bool { value: *b },
        Value::Number(n) => SettingValue::Number { value: n.as_f64().filter(|f| f.is_finite())? },
        Value::String(s) if !s.is_empty() && s.encode_utf16().count() <= 256 && !s.chars().any(unshown) => SettingValue::Text { value: s.clone() },
        _ => return None,
    };
    let title = text(v, "title", 200).filter(|t| !t.trim().is_empty())?;
    let said = |key, max| text(v, key, max).filter(|t| !t.trim().is_empty());
    Some(SettingChoice { value: val, title, confirm: boolean(v, "confirm").unwrap_or(false), detail: said("detail", 200), off: said("off", 500) })
}

fn setting_belongs(v: Option<&Value>) -> Option<SettingBelongs> {
    match v? {
        Value::String(s) if s == "computer" => Some(SettingBelongs::Computer),
        Value::String(s) if s == "person" => Some(SettingBelongs::Person),
        Value::Object(m) => m.get("bot").and_then(Value::as_str).filter(|b| is_bot_id(b)).map(|id| SettingBelongs::Bot { id: id.to_string() }),
        _ => None,
    }
}

pub fn settings_entry(v: &Value) -> Option<SettingsEntry> {
    let id = value(v, "id", 300)?;
    let section = value(v, "section", 128)?;
    let title = text(v, "title", 200).filter(|t| !t.trim().is_empty())?;
    let mut apps: Vec<String> = Vec::new();
    for a in arr(v, "apps").iter().filter_map(Value::as_str) {
        if matches!(a, "moss" | "moss-code") && !apps.iter().any(|x| x == a) {
            apps.push(a.to_string());
        }
    }
    if apps.is_empty() {
        return None;
    }
    let kind = value(v, "kind", 32)?;
    let belongs = setting_belongs(get(v, "belongs"))?;
    let as_of = int(v, "asOf")?;
    let choices = get(v, "choices").and_then(Value::as_array).map(|a| a.iter().filter_map(setting_choice).take(64).collect());
    let choices_from = value(v, "choicesFrom", 64);
    let min = get(v, "min").and_then(Value::as_f64).filter(|n| n.is_finite());
    let max = get(v, "max").and_then(Value::as_f64).filter(|n| n.is_finite());
    // A secret entry never carries a value.
    let val = if kind == "secret" { None } else { v.get("value").and_then(|x| setting_value_of(x, kind == "state")) };
    let change = match raw_str(v, "change").unwrap_or("no") {
        "yes" => SettingChange::Yes,
        "confirm" => SettingChange::Confirm,
        "here" => SettingChange::Here,
        _ => SettingChange::No,
    };
    Some(SettingsEntry {
        download_bytes: int(v, "downloadBytes").filter(|n| *n > 0),
        id,
        section,
        title,
        help: text(v, "help", 1000).filter(|t| !t.trim().is_empty()),
        apps,
        kind,
        choices,
        choices_from,
        min,
        max,
        value: val,
        set: boolean(v, "set"),
        belongs,
        here_line: text(v, "hereLine", 300).filter(|t| !t.trim().is_empty()),
        change,
        as_of,
    })
}

/// The most entries of one environment's list, as the protocol has it (`SETTINGS_WHOLE_MAX`).
const SETTINGS_WHOLE_MAX: usize = 10_000;

pub fn settings_computer(v: &Value) -> Option<SettingsComputerList> {
    let computer = value(v, "computer", 63)?;
    let device = value(v, "device", 64)?;
    let is_self = boolean(v, "self")?;
    let online = boolean(v, "online")?;
    Some(SettingsComputerList {
        computer,
        device,
        is_self,
        online,
        older: boolean(v, "older").unwrap_or(false),
        as_of: int(v, "asOf"),
        entries: arr(v, "entries").iter().filter_map(settings_entry).take(SETTINGS_WHOLE_MAX).collect(),
    })
}

pub fn settings_list_of(v: &Value) -> Result<Vec<SettingsComputerList>, CoreError> {
    answer_of(v, "settings.list")?;
    Ok(arr(v, "computers").iter().filter_map(settings_computer).take(64).collect())
}

pub fn settings_choices_of(v: &Value) -> Result<SettingChoices, CoreError> {
    answer_of(v, "settings.choices")?;
    let mut choices: Vec<_> = arr(v, "choices").iter().filter_map(setting_choice).take(10_000).collect();
    // Only an explicit offer can create this action. Ordinary choices still require a nonempty value.
    if boolean(v, "reset") == Some(true) {
        choices.insert(0, SettingChoice { value: SettingValue::Null, title: "Default".into(), confirm: false, detail: None, off: None });
    }
    Ok(SettingChoices { choices, more: boolean(v, "more") == Some(true) })
}

pub fn settings_set_of(v: &Value) -> Result<SettingsEntry, CoreError> {
    answer_of(v, "settings.set")?;
    if boolean(v, "applied") != Some(true) {
        return Err(CoreError::protocol("settings.set did not confirm it applied"));
    }
    get(v, "entry").and_then(settings_entry).ok_or_else(|| CoreError::protocol("settings.set answered no entry"))
}

/// A `settings_changed` event's params: the environment name and the changed entry ids (may be empty).
pub fn settings_change(params: &Value) -> Option<(String, Vec<String>)> {
    let computer = value(params, "computer", 63)?;
    let ids = arr(params, "ids")
        .iter()
        .filter_map(Value::as_str)
        .filter(|s| !s.is_empty() && s.encode_utf16().count() <= 300 && !s.chars().any(unshown))
        .take(512)
        .map(str::to_string)
        .collect();
    Some((computer, ids))
}

fn need_computer(computer: &str) -> Result<(), CoreError> {
    if computer.is_empty() || computer.encode_utf16().count() > 63 || computer.chars().any(unshown) {
        return Err(CoreError::invalid("not an environment name"));
    }
    Ok(())
}

fn need_setting_id(id: &str) -> Result<(), CoreError> {
    if id.is_empty() || id.encode_utf16().count() > 300 || id.chars().any(unshown) {
        return Err(CoreError::invalid("not a setting id"));
    }
    Ok(())
}

fn need_choice_list(list: &str) -> Result<(), CoreError> {
    if list.is_empty() || list.encode_utf16().count() > 64 || list.chars().any(unshown) {
        return Err(CoreError::invalid("not a choice list"));
    }
    Ok(())
}

/// `settings.list`: every environment's settings (or one's).
pub async fn settings_list(c: &impl Caller, computer: Option<String>) -> Result<Vec<SettingsComputerList>, CoreError> {
    let p = match computer {
        Some(name) => {
            need_computer(&name)?;
            json!({ "computer": name })
        }
        None => json!({}),
    };
    let r = c.call_json("settings.list", p).await?;
    settings_list_of(&r)
}

/// `settings.list` for a page of settings that is open (`look`): the engine then asks the other environments for what their records don't hold, and
/// says `settings_changed` when it is in. `whole`: this phone takes more than 512 entries of an environment. An older engine answers as without either.
pub async fn settings_look(c: &impl Caller) -> Result<Vec<SettingsComputerList>, CoreError> {
    settings_list_of(&c.call_json("settings.list", json!({ "look": true, "whole": true })).await?)
}

/// `settings.choices`: a long choice list (`choicesFrom`) from the environment that owns the entry.
pub async fn settings_choices(c: &impl Caller, computer: &str, list: &str) -> Result<SettingChoices, CoreError> {
    need_computer(computer)?;
    need_choice_list(list)?;
    let r = c.call_json("settings.choices", json!({ "computer": computer, "list": list })).await?;
    settings_choices_of(&r)
}

/// `settings.set`: changes one setting on the environment that owns it; answers with the updated entry.
/// Never logs `value` (it may be a secret).
pub async fn settings_set(c: &impl Caller, computer: &str, id: &str, value: SettingValue, confirmed: bool) -> Result<SettingsEntry, CoreError> {
    need_computer(computer)?;
    need_setting_id(id)?;
    let val = setting_value_to_json(&value)?;
    let mut p = json!({ "computer": computer, "id": id, "value": val });
    if confirmed {
        p["confirmed"] = json!(true);
    }
    let r = c.call_json("settings.set", p).await?;
    settings_set_of(&r)
}

// ---------------------------------------------------------------------------------------------------------------
// Sizes, for the event queue's byte cap: every string a record holds, plus a little for the rest. Written out, so a
// new field is counted where it is added.
// ---------------------------------------------------------------------------------------------------------------

const FIELD: usize = 8;

/// An enum's own text: an `Other` holds what the computer sent (escaped, up to about 384 bytes).
fn kind_size(other: Option<&String>) -> usize {
    other.map_or(0, String::len) + FIELD
}

impl BotState {
    fn size(&self) -> usize {
        kind_size(if let BotState::Other { value } = self { Some(value) } else { None })
    }
}

impl MessageFrom {
    fn size(&self) -> usize {
        kind_size(if let MessageFrom::Other { value } = self { Some(value) } else { None })
    }
}

impl SessionKind {
    fn size(&self) -> usize {
        kind_size(if let SessionKind::Other { value } = self { Some(value) } else { None })
    }
}

impl SessionStatus {
    fn size(&self) -> usize {
        kind_size(if let SessionStatus::Other { value } = self { Some(value) } else { None })
    }
}

fn reply_size(r: &Option<ReplyNote>) -> usize {
    r.as_ref().map_or(0, |r| r.message.len() + r.thread.len() + r.said.as_ref().map_or(0, |s| s.text.len() + s.files.iter().map(|f| f.len() + FIELD).sum::<usize>() + 2)
        + r.on.as_ref().map_or(0, |o| o.piece.len() + opt(&o.words)) + FIELD) + FIELD
}

fn opt(s: &Option<String>) -> usize {
    s.as_ref().map_or(0, String::len) + FIELD
}

impl Bot {
    pub fn size(&self) -> usize {
        let face = self.face.as_ref().map_or(0, |f| opt(&f.shape) + opt(&f.color) + opt(&f.eyes) + opt(&f.temper) + opt(&f.material));
        self.id.len() + self.name.len() + opt(&self.model) + opt(&self.effort) + face + self.state.as_ref().map_or(FIELD, BotState::size) + opt(&self.computer) + self.main_session.len() + opt(&self.portrait)
    }
}

impl BotOrder {
    pub fn size(&self) -> usize {
        self.pinned.iter().chain(self.others.iter().flatten()).map(|i| i.len() + FIELD).sum::<usize>() + FIELD
    }
}

impl BotSummary {
    pub fn size(&self) -> usize {
        self.id.len() + self.last.as_ref().map_or(0, |l| l.text.len() + l.from.size() + FIELD) + FIELD
    }
}

impl SessionRow {
    pub fn size(&self) -> usize {
        self.id.len()
            + self.kind.size()
            + self.status.size()
            + opt(&self.bot)
            + opt(&self.parent)
            + self.computer.len()
            + opt(&self.title)
            + opt(&self.failure)
            + opt(&self.backend)
            + opt(&self.model)
            + opt(&self.effort)
            + opt(&self.root)
            + opt(&self.branch)
            + opt(&self.icon)
            + opt(&self.level)
            + opt(&self.project_id)
            + opt(&self.project_name)
            + opt(&self.side_of)
            + opt(&self.branch_of)
            + opt(&self.under)
            + opt(&self.started_by)
            + opt(&self.label) + opt(&self.transcript)
            + self.many_agents.as_ref().map_or(0, |a| a.call.len() + 32)
            + self.terminals.as_ref().map_or(0, |rows| rows.iter().map(|t| t.id.len() + t.title.len() + 32).sum::<usize>())
            + self.shows.as_ref().map_or(0, |s| s.what.len() + opt(&s.path) + opt(&s.url) + opt(&s.tab) + 8)
            + 96
    }
}

impl AskQuestion {
    pub fn size(&self) -> usize {
        self.call_id.len()
            + 16
            + self
                .questions
                .iter()
                .map(|q| {
                    q.question.len() + opt(&q.header) + opt(&q.placeholder) + opt(&q.plan) + FIELD + q.options.iter().map(|o| o.label.len() + opt(&o.description) + opt(&o.preview)).sum::<usize>()
                })
                .sum::<usize>()
    }
}

impl SessionItem {
    pub fn size(&self) -> usize {
        let kind = match &self.kind {
            ItemKind::SessionProposal { proposal, state, title, task, root, session, .. } =>
                proposal.len() + state.len() + title.len() + opt(task) + opt(root) + opt(session) + 1,
            ItemKind::User { text, device, answers_question, disposition, files } =>
                text.len() + files.iter().map(|f| f.name.len()).sum::<usize>() + opt(device) + opt(answers_question) + if let Some(Disposition::Other { value }) = disposition { value.len() } else { 0 },
            ItemKind::Assistant { text, .. } | ItemKind::FromPlugin { text } | ItemKind::TurnError { text, .. } | ItemKind::Warning { text, .. } => text.len(),
            ItemKind::ReplyFiles { files, .. } => files.iter().map(|f| f.name.len() + f.preview.as_ref().map_or(0, String::len) + opt(&f.title) + opt(&f.caption)).sum::<usize>(),
            ItemKind::FromSession { session, text } => opt(session) + text.len(),
            ItemKind::Agent { agent, text } => opt(agent) + text.len(),
            ItemKind::AgentFinished { agent, backend, end, text } =>
                opt(agent) + opt(backend) + text.len() + if let AgentEnd::Other { value } = end { value.len() } else { 0 },
            ItemKind::FromBot { bot, text } => opt(bot) + text.len(),
            ItemKind::SavedSecret { name } => name.len(),
            ItemKind::Note { label, text, approval, .. } => opt(label) + text.len() + approval.as_ref().map_or(0, CommandApproval::size),
            ItemKind::TurnEnded { reason } => reason.len(),
            ItemKind::QuestionAsked { question } => question.size(),
            ItemKind::QuestionResolved { call_id, by, cause, end, answers, .. } =>
                answers.iter().map(|a| a.question.len() + a.answer.len() + opt(&a.note)).sum::<usize>() + call_id.len() + opt(by) + opt(cause) + 2 + if let QuestionEnd::AnsweredByPlugin { plugin } = end { plugin.len() } else { 0 },
            ItemKind::TurnStarted { messages, .. } => messages.len() * 8,
            ItemKind::MessageDelivery { messages, why, .. } => messages.len() * 8 + opt(why),
            ItemKind::AgentOpened { agent, backend, computer, title } => agent.len() + opt(backend) + opt(computer) + opt(title),
            ItemKind::AgentStartRefused { backend, reason } => backend.len() + reason.len(),
            ItemKind::Thinking { block_id, title, text, .. } => block_id.len() + opt(title) + text.len() + 16,
            ItemKind::TurnStep { text, .. } => opt(text),
            ItemKind::ReplyBubble { text, reply_to, .. } => text.len() + 1 + reply_size(reply_to),
            ItemKind::MessageChanged { message, text, .. } => message.len() + text.len() + 8,
            ItemKind::MessageReaction { message, piece, emoji, .. } => message.len() + piece.len() + opt(emoji) + 9,
            ItemKind::MessageGone { .. } | ItemKind::ConnectionProblem => 1,
            ItemKind::TaskEnded { task, title, .. } => opt(task) + title.len() + 1,
            ItemKind::Compacted { .. } => 8,
            ItemKind::Retrying { .. } => 16,
            ItemKind::Other { kind } => kind.len(),
        };
        self.id.len() + self.session.len() + 32 + kind + opt(&self.report_of)
            + self.action.as_ref().map_or(0, |a| a.call_id.len() + opt(&a.parent_call_id) + opt(&a.name) + opt(&a.summary) + 4
                + match &a.work { Some(WorkMark::Started { session }) => session.len(), _ => 0 })
            + self.note.as_ref().map_or(0, |n| n.message.len() + reply_size(&n.reply_to) + n.person.iter().map(|r| r.piece.len() + r.emoji.len() + 2 * FIELD).sum::<usize>() + opt(&n.bot) + 9)
    }
}

/// Only public prompt metadata crosses back to a phone. An entered value is
/// never a field of this record, an event, or a method result.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SecretPrompt {
    pub request: String,
    pub bot: String,
    pub name: String,
    pub purpose: String,
    pub replacing: bool,
}

fn request_uuid(s: &str) -> bool {
    s.len() == 36 && s.bytes().enumerate().all(|(i, b)| match i {
        8 | 13 | 18 | 23 => b == b'-',
        14 => matches!(b, b'1'..=b'8'),
        19 => matches!(b, b'8' | b'9' | b'a' | b'b' | b'A' | b'B'),
        _ => b.is_ascii_hexdigit(),
    })
}

pub fn secret_pending_of(r: &Value) -> Result<Vec<SecretPrompt>, CoreError> {
    let rows = r.get("prompts").and_then(Value::as_array).ok_or_else(|| CoreError::protocol("invalid secret.pending response"))?;
    let mut seen = std::collections::HashSet::new();
    let mut prompts = Vec::new();
    for row in rows {
        let Some(request) = raw_str(row, "request").filter(|s| request_uuid(s)) else { continue };
        if !seen.insert(request) {
            return Err(CoreError::protocol("duplicate private request"));
        }
        let Some(bot) = raw_str(row, "bot").filter(|s| is_bot_id(s)) else { continue };
        let Some(name) = value(row, "name", 96) else { continue };
        let Some(purpose) = raw_str(row, "purpose").filter(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 500) else { continue };
        let Some(replacing) = boolean(row, "replacing") else { continue };
        prompts.push(SecretPrompt { request: request.into(), bot: bot.into(), name, purpose: sealed_escape(purpose, false), replacing });
    }
    Ok(prompts)
}

pub async fn secret_pending(c: &impl Caller) -> Result<Vec<SecretPrompt>, CoreError> {
    secret_pending_of(&c.call_json("secret.pending", json!({})).await?)
}

/// Null ends the request on every device. A normal reply confirms that no save was made,
/// including when another device already answered. No retry on another connection.
pub async fn secret_refuse(c: &impl Caller, request: &str) -> Result<bool, CoreError> {
    if !request_uuid(request) { return Err(CoreError::invalid("invalid private entry")); }
    let r = c.call_json("secret.submit", json!({"request": request, "value": null})).await
        .map_err(|_| CoreError::refused("private entry not confirmed"))?;
    match boolean(&r, "saved") {
        Some(false) => Ok(true),
        _ => Err(CoreError::protocol("invalid secret.submit response")),
    }
}

pub async fn secret_submit(c: &impl Caller, request: &str, value: String) -> Result<bool, CoreError> {
    if !request_uuid(request) || value.is_empty() || value.encode_utf16().count() > 8192 {
        return Err(CoreError::invalid("invalid private entry"));
    }
    let mut params = json!({ "request": request });
    params["value"] = Value::String(value);
    // Discard all remote error strings and data, even from a misbehaving peer.
    let r = c.call_json("secret.submit", params).await.map_err(|_| CoreError::refused("private entry not confirmed"))?;
    boolean(&r, "saved").ok_or_else(|| CoreError::protocol("invalid secret.submit response"))
}

/// The calls that carry a value the person typed for the environment's secret store: sent once on the live link (never held for a dial or
/// tried again), the value cleared once framed, never through the plain `call`, and answered with a fixed sentence when they fail.
pub const PRIVATE_CALLS: [&str; 4] = ["secret.submit", "secret.save", "plugin.auth.signIn", "unlock.enter"];

/// Whether this call is one of those: `settings.set` is where it fills a setting that is a key (`secretOnly`).
/// How long a call may take: the app's own time, and longer where the engine first asks a plugin whether what starts a routine can work,
/// which it gives two minutes. A file saved into a folder on another environment may wait there for the person's answer to a card, which the
/// engine gives ten minutes. 0: no end.
pub fn patience_ms(method: &str, params: &Value, usual: u64) -> u64 {
    if method == "session.saveFile" { return if usual > 0 { usual.max(630_000) } else { usual } }
    let trigger = match method { "routine.edit" => "/patch/trigger", "routine.create" => "/trigger", _ => return usual };
    if usual > 0 && params.pointer(trigger).is_some() { usual.max(130_000) } else { usual }
}

pub fn is_private(method: &str, params: &Value) -> bool {
    PRIVATE_CALLS.contains(&method) || (method == "settings.set" && params.get("secretOnly") == Some(&Value::Bool(true)))
}

/// A setting that is a key, filled in or, with None, removed: the environment keeps it in its secret store and never sends it back.
pub async fn settings_secret(c: &impl Caller, computer: &str, id: &str, value: Option<String>) -> Result<SettingsEntry, CoreError> {
    need_computer(computer)?;
    need_setting_id(id)?;
    if value.as_ref().is_some_and(|v| v.trim().is_empty() || v.encode_utf16().count() > 8192) {
        return Err(CoreError::invalid("invalid key"));
    }
    let mut params = json!({ "computer": computer, "id": id, "secretOnly": true });
    params["value"] = value.map_or(Value::Null, Value::String);
    let r = c.call_json("settings.set", params).await.map_err(|_| CoreError::refused("key not confirmed"))?;
    settings_set_of(&r)
}

fn secret_name(s: &str) -> bool {
    (1..=96).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

pub async fn secret_save(c: &impl Caller, name: &str, purpose: &str, value: String) -> Result<(), CoreError> {
    let units = purpose.encode_utf16().count();
    if !secret_name(name) || purpose.trim().is_empty() || units > 500 || value.is_empty() || value.encode_utf16().count() > 8192 {
        return Err(CoreError::invalid("invalid saved secret"));
    }
    let mut params = json!({ "name": name, "purpose": purpose });
    params["value"] = Value::String(value);
    let r = c.call_json("secret.save", params).await.map_err(|_| CoreError::refused("saved secret not confirmed"))?;
    r.get("secrets").and_then(Value::as_array).map(|_| ()).ok_or_else(|| CoreError::protocol("invalid secret.save response"))
}

/// Browser sign-in is a separate typed action. No key is accepted here or sent back.
pub async fn provider_browser(c: &impl Caller, plugin: &str, index: u32) -> Result<Option<String>, CoreError> {
    if plugin.is_empty() || plugin.len() > 256 || plugin.chars().any(unshown) || index > 31 {
        return Err(CoreError::invalid("invalid provider"));
    }
    let r = c.call_json("plugin.auth.signIn", json!({ "id": plugin, "index": index, "browser": true })).await
        .map_err(|_| CoreError::refused("sign-in not available on this phone"))?;
    Ok(value(&r, "authorizeUrl", 8192).filter(|s| s.starts_with("https://")))
}

pub async fn provider_key(c: &impl Caller, plugin: &str, index: u32, key: String) -> Result<bool, CoreError> {
    if plugin.is_empty() || plugin.len() > 256 || plugin.chars().any(unshown) || index > 31 || key.trim().is_empty() || key.encode_utf16().count() > 8192 {
        return Err(CoreError::invalid("invalid provider key"));
    }
    let mut params = json!({ "id": plugin, "index": index });
    params["key"] = Value::String(key);
    let r = c.call_json("plugin.auth.signIn", params).await.map_err(|_| CoreError::refused("provider key not confirmed"))?;
    raw_str(&r, "state").map(|s| s == "signed-in").ok_or_else(|| CoreError::protocol("invalid plugin.auth.signIn response"))
}
