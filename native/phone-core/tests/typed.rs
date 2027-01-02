//! The typed engine calls' decoders (`src/engine.rs`) over the protocol's own examples: the event fixtures the protocol
//! package generates (`packages/protocol/generated/moss/fixtures`), then what a hostile computer may send instead. The
//! method results with no fixture are checked against samples the protocol's own schemas accept in `tests/vectors.rs`
//! (`typed` in `tests/harness/vectors.ts`), and against the real engine in `tests/engine.rs`.

use std::path::PathBuf;

use moss_phone_core::engine::{self, AgentEnd, BotState, ItemKind, MessageFrom, HeldBubble, ReactionMark, ReplyNote, ReplySaid, SessionKind, SessionStatus, VariantOf, WarningKind};
use serde_json::{json, Value};

#[test]
fn a_chat_failure_only_offers_shortening_for_a_history_error() {
    for (code, shorten) in [("malformed_request", true), ("context_overflow", true), ("history_still_invalid", false), ("billing", false), ("network", false)] {
        let event = json!({"type": "agent_error", "sessionId": "s_alpha", "seq": 5, "code": code, "message": "Shorten chat", "detail": "not for display"});
        let details = matches!(code, "malformed_request" | "history_still_invalid").then(|| "not for display".into());
        assert_eq!(engine::session_item(&event).unwrap().kind, ItemKind::TurnError { text: "Shorten chat".into(), shorten, details, code: Some(code.into()) });
    }
}

fn fixture(name: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/protocol/generated/moss/fixtures").join(format!("{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

/// A bot's conversation as a page has it: which message each is, what it answers, its reactions and that it was corrected; without them from an older engine.
#[test]
fn a_message_says_what_became_of_it() {
    let said = |more: Value| {
        let mut e = json!({ "type": "assistant_message", "seq": 18, "sessionId": "s_alpha", "ts": 5, "threadId": "main", "text": "At 9:40." });
        e.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        engine::session_item(&e).unwrap().note
    };
    assert_eq!(said(json!({})), None);
    let n = said(json!({ "message": "m18-k3f9z", "replyTo": { "message": "m3-aaaaa", "thread": "m1-aaaaa", "said": { "by": "person", "text": "at what time?" } }, "reactions": { "person": "\u{1F44D}" }, "edited": 9 })).unwrap();
    assert_eq!((n.message.as_str(), n.bot, n.edited, n.with_message), ("m18-k3f9z", None, Some(9), false));
    let to = n.reply_to.unwrap();
    assert_eq!((to.message.as_str(), to.thread.as_str()), ("m3-aaaaa", "m1-aaaaa"));
    assert_eq!(to.said, Some(ReplySaid { by_person: true, text: "at what time?".into(), files: vec![], taken_back: false }));
    // An engine without pieces: the one there is stands on the first bubble.
    let mark = |piece: &str, emoji: &str| ReactionMark { piece: piece.into(), emoji: emoji.into() };
    assert_eq!(n.person, vec![mark("0", "\u{1F44D}")]);
    let n = said(json!({ "message": "m18-k3f9z", "replyTo": { "message": "m3-aaaaa", "thread": "m1-aaaaa" }, "reactions": { "bot": "\u{2705}", "pieces": { "1": "\u{1F44D}", "f1": "\u{2705}", "f0": "\u{2705}", "x": "\u{2705}" } } })).unwrap();
    assert_eq!((n.person, n.bot.as_deref(), n.reply_to.unwrap().said), (vec![mark("1", "\u{1F44D}"), mark("f1", "\u{2705}")], Some("\u{2705}"), None));
    // The bubble that is answered; a piece no message has is none.
    let on = |piece: &str| said(json!({ "message": "m18-k3f9z", "replyTo": { "message": "m3-aaaaa", "thread": "m1-aaaaa", "on": { "piece": piece, "words": "Can you sign in there today?" } } })).unwrap().reply_to.unwrap().on;
    assert_eq!((on("3"), on("03")), (Some(HeldBubble { piece: "3".into(), words: Some("Can you sign in there today?".into()) }), None));
    let files = json!({ "type": "reply_files", "seq": 19, "sessionId": "s_alpha", "ts": 6, "message": "m18-k3f9z", "of": "m18-k3f9z", "files": [{ "n": 1, "name": "a.pdf", "kind": "file", "state": "ok" }] });
    assert!(engine::session_item(&files).unwrap().note.unwrap().with_message);
    let back = json!({ "type": "message_reaction", "seq": 20, "sessionId": "s_alpha", "ts": 7, "message": "m18-k3f9z", "of": 18, "by": "bot", "emoji": null });
    let one = json!({ "type": "message_reaction", "seq": 20, "sessionId": "s_alpha", "ts": 7, "message": "m18-k3f9z", "of": 19, "by": "person", "piece": "f1", "emoji": "\u{1F44D}" });
    assert_eq!(engine::session_item(&one).unwrap().kind, ItemKind::MessageReaction { message: "m18-k3f9z".into(), of: 19, by_person: true, piece: "f1".into(), emoji: Some("\u{1F44D}".into()) });
    let bubble = json!({ "type": "reply_bubble", "seq": 20, "sessionId": "s_alpha", "ts": 7, "text": "At nine.", "first": true, "replyTo": { "message": "m3-aaaaa", "thread": "m1-aaaaa" } });
    assert_eq!(engine::session_item(&bubble).unwrap().kind, ItemKind::ReplyBubble { text: "At nine.".into(), first: true, reply_to: Some(ReplyNote { message: "m3-aaaaa".into(), thread: "m1-aaaaa".into(), said: None, on: None }) });
    assert_eq!(engine::session_item(&back).unwrap().kind, ItemKind::MessageReaction { message: "m18-k3f9z".into(), of: 18, by_person: false, piece: "0".into(), emoji: None });
}

#[test]
fn the_protocols_fixtures_decode() {
    let b = engine::bot(&fixture("bot_changed")["bot"]).expect("bot_changed's bot");
    assert_eq!((b.id.as_str(), b.name.as_str(), b.main_session.as_str()), ("alpha", "Alpha", "s_alpha"));
    assert_eq!(b.model.as_deref(), Some("fireworks/kimi-k3"));
    assert_eq!(b.effort.as_deref(), Some("medium"));
    assert_eq!(b.state, Some(BotState::Idle));
    assert_eq!(b.computer.as_deref(), Some("Studio"));

    let s = engine::summary(&fixture("bot_summary_changed")["summary"]).expect("the summary");
    assert_eq!(s.id, "alpha");
    assert!(s.unread);
    let last = s.last.unwrap();
    assert_eq!((last.text.as_str(), last.from, last.at), ("Done: the report is in your folder.", MessageFrom::Bot, 1781270000000));

    let r = engine::session_row(&fixture("session_changed")["session"]).expect("the session");
    assert_eq!((r.id.as_str(), r.kind, r.status), ("s_agent_1", SessionKind::Agent, SessionStatus::Prompting));
    assert_eq!((r.bot.as_deref(), r.parent.as_deref(), r.computer.as_str()), (Some("alpha"), Some("s_alpha"), "Desktop1"));
    assert_eq!((r.started_at, r.updated_at), (1781269990000, 1781270000000));
    assert_eq!((r.backend.as_deref(), r.root.as_deref()), (Some("claude-code"), Some("home/Desktop1/project1")));

    let changed = |n: &str| engine::session_item(&fixture(n)).unwrap().kind;
    assert_eq!(changed("message_changed"), ItemKind::MessageChanged { message: "m18-k3f9z".into(), of: 18, text: "The train leaves at 9:40, not 9:14.".into() });
    assert_eq!(changed("message_reaction"), ItemKind::MessageReaction { message: "m18-k3f9z".into(), of: 18, by_person: true, piece: "0".into(), emoji: Some("\u{1F44D}".into()) });
    let gone = engine::session_item(&fixture("message_gone")).unwrap();
    assert_eq!((gone.kind, gone.note.unwrap().message.as_str()), (ItemKind::MessageGone { by_person: false }, "m18-k3f9z"));

    let item = |n: &str| engine::session_item(&fixture(n)).unwrap_or_else(|| panic!("{n} decodes"));
    let m = item("bot_message");
    assert_eq!((m.id.as_str(), m.session.as_str(), m.seq, m.at), ("s_alpha#12", "s_alpha", 12, 1781270000000));
    assert_eq!(m.kind, ItemKind::FromBot { bot: Some("pack/luna".into()), text: "The deploy finished.".into() });
    assert_eq!(item("note").kind, ItemKind::Note { label: Some("Forecast".into()), text: "Rain after 4 pm.".into(), approval: None, told: None });
    // What a bot can't say itself is a kind of its own, the engine's note about the person's plan too; a warning of another kind keeps its plain text.
    let warns = |warning: &str| engine::session_item(&json!({ "type": "continuity_warning", "warning": warning, "seq": 5, "sessionId": "s1", "ts": 1, "text": "Said." })).unwrap().kind;
    for (name, warning) in [
        ("waiting_for_internet", WarningKind::WaitingForInternet), ("local_model", WarningKind::LocalModel),
        ("waiting_for_allowance", WarningKind::WaitingForAllowance), ("model_ended", WarningKind::ModelEnded),
    ] {
        assert_eq!(warns(name), ItemKind::Warning { warning, text: "Said.".into(), told: None });
    }
    assert_eq!(warns("cross_domain_replay_dropped"), ItemKind::Note { label: None, text: "Said.".into(), approval: None, told: None });
    let note = |from: Value| engine::session_item(&json!({ "type": "note", "from": from, "label": "Paused by itself", "seq": 5, "sessionId": "s1", "ts": 1, "text": "95 % is used." })).unwrap().kind;
    assert_eq!(note(json!({ "kind": "core" })), ItemKind::Warning { warning: WarningKind::Plan, text: "95 % is used.".into(), told: None });
    assert!(matches!(note(json!({ "kind": "plugin", "pluginId": "pack" })), ItemKind::Note { .. }));
    // Its words come with their key, where the engine sends one: a warning's, a note's and a step's.
    let told = json!({ "key": "notice.localTitle", "names": { "name": "Small" } });
    let kept = Some(engine::Told { key: "notice.localTitle".into(), names: vec![engine::ToldName { name: "name".into(), value: "Small".into() }] });
    let with = |v: Value| { let mut v = v; for (k, x) in [("seq", json!(5)), ("sessionId", json!("s1")), ("ts", json!(1)), ("told", told.clone())] { v[k] = x; } engine::session_item(&v).unwrap().kind };
    assert_eq!(with(json!({ "type": "continuity_warning", "warning": "local_model", "text": "Said." })), ItemKind::Warning { warning: WarningKind::LocalModel, text: "Said.".into(), told: kept.clone() });
    assert_eq!(with(json!({ "type": "continuity_warning", "warning": "project_rules_unfinished", "text": "Said." })), ItemKind::Note { label: None, text: "Said.".into(), approval: None, told: kept.clone() });
    assert_eq!(with(json!({ "type": "turn_step", "text": "Thinking" })), ItemKind::TurnStep { text: Some("Thinking".into()), told: kept });
    assert_eq!(item("agent_message").kind, ItemKind::Agent { agent: Some("s_agent_1".into()), text: "Tests pass; opening the PR next.".into() });
    assert_eq!(
        item("agent_finished").kind,
        ItemKind::AgentFinished { agent: Some("s_agent_1".into()), backend: Some("claude-code".into()), end: AgentEnd::EndTurn, text: "Fixed the login bug; PR #12.".into() }
    );
    // A run's raw result isn't drawn: its bot says what matters.
    assert!(matches!(item("routine_result").kind, ItemKind::Other { .. }));
    assert_eq!(item("session_message").kind, ItemKind::FromSession { session: Some("s_code_1".into()), text: "The API moved to v2; update the client.".into() });
    assert_eq!(item("plugin_message").kind, ItemKind::FromPlugin { text: "Render the next frame.".into() });
}

#[test]
fn an_agents_end_is_kept_apart_from_its_message() {
    let fin = |reason: Value, extra: Value| {
        let mut v = json!({ "type": "agent_finished", "seq": 5, "sessionId": "s1", "ts": 1, "agent": "s_a", "backend": "codex", "stopReason": reason, "text": "" });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        engine::session_item(&v).unwrap().kind
    };
    for (reason, end) in [
        ("end_turn", AgentEnd::EndTurn),
        ("refusal", AgentEnd::Refusal),
        ("cancelled", AgentEnd::Cancelled),
        ("stopped", AgentEnd::Stopped),
        ("stalled", AgentEnd::Stalled),
        ("sign-in", AgentEnd::SignIn),
        ("crashed", AgentEnd::Crashed),
        ("error", AgentEnd::Error),
    ] {
        assert_eq!(fin(json!(reason), json!({})), ItemKind::AgentFinished { agent: Some("s_a".into()), backend: Some("codex".into()), end, text: String::new() }, "{reason}");
    }
    // An end this build doesn't know, or none, is `Other`: never read as a finish.
    assert!(matches!(fin(json!("teleported"), json!({})), ItemKind::AgentFinished { end: AgentEnd::Other { value }, .. } if value == "teleported"));
    assert!(matches!(fin(json!(7), json!({})), ItemKind::AgentFinished { end: AgentEnd::Other { value }, .. } if value.is_empty()));
    // A backend that holds a hidden character or is too long, and an agent that isn't a session id, are dropped.
    assert!(matches!(fin(json!("end_turn"), json!({ "backend": "co\u{202E}dex", "agent": "not a session" })), ItemKind::AgentFinished { backend: None, agent: None, .. }));
    assert!(matches!(fin(json!("end_turn"), json!({ "backend": "x".repeat(129) })), ItemKind::AgentFinished { backend: None, .. }));
    // A message has no end, with or without words.
    let m = engine::session_item(&json!({ "type": "agent_message", "seq": 6, "sessionId": "s1", "ts": 1, "agent": "s_a" })).unwrap();
    assert_eq!(m.kind, ItemKind::Agent { agent: Some("s_a".into()), text: String::new() });
}

#[test]
fn a_fast_mode_names_its_base() {
    let rows = engine::models(&json!({ "models": [
        { "id": "gpt-5", "name": "GPT-5", "efforts": ["low"], "signedIn": true },
        { "id": "gpt-5-fast", "name": "GPT-5 Fast", "signedIn": true, "variantOf": { "model": "gpt-5", "label": "fast" }, "endsOn": "2027-02-18" },
        { "id": "a", "variantOf": { "model": "gpt-5" }, "endsOn": "18 Feb 27" },
        { "id": "b", "variantOf": { "label": "fast" } },
        { "id": "c", "variantOf": { "model": "gpt-5", "label": "x".repeat(33) } },
        { "id": "d", "variantOf": { "model": "gpt-5", "label": "fa\u{202E}st" } },
        { "id": "e", "variantOf": "gpt-5" },
    ] }));
    assert_eq!(rows.models[0].variant_of, None);
    assert_eq!((rows.models[1].ends_on.as_deref(), rows.models[2].ends_on.as_deref()), (Some("2027-02-18"), None));
    assert_eq!(rows.models[1].variant_of, Some(VariantOf { model: "gpt-5".into(), label: "fast".into() }));
    assert!(rows.models[2..].iter().all(|m| m.variant_of.is_none()), "a variantOf that isn't whole is none");
    let c = engine::composer_offers(&json!({ "kind": "bot", "models": [
        { "id": "gpt-5", "name": "GPT-5" },
        { "id": "gpt-5-fast", "name": "GPT-5 Fast", "variantOf": { "model": "gpt-5", "label": "fast" } },
    ] })).unwrap();
    assert_eq!(c.models[0].variant_of, None);
    assert_eq!(c.models[1].variant_of, Some(VariantOf { model: "gpt-5".into(), label: "fast".into() }));
}

#[test]
fn a_backends_fast_mode_names_its_base() {
    let o = engine::backend_options(&json!({ "backend": "moss-code", "known": true, "models": [
        { "id": "gpt-5", "name": "GPT-5", "efforts": ["low"] },
        { "id": "gpt-5-fast", "name": "GPT-5 Fast", "efforts": ["low"], "variantOf": { "model": "gpt-5", "label": "fast" } },
        { "id": "z", "name": "Z", "efforts": [], "variantOf": { "model": "gpt-5" } },
    ] }), "moss-code");
    assert_eq!(o.models[0].variant_of, None);
    assert_eq!(o.models[1].variant_of, Some(VariantOf { model: "gpt-5".into(), label: "fast".into() }));
    assert_eq!(o.models[2].variant_of, None);
}

#[test]
fn what_a_hostile_computer_sends_is_read_safely() {
    // Unknown fields are ignored; unknown kinds and states are `Other`, shown plainly.
    let b = engine::bot(&json!({ "id": "alpha", "name": { "fr": "Alpha" }, "mainSession": "s_alpha", "state": "dreaming\u{202E}", "extra": [1, 2] })).unwrap();
    assert_eq!(b.name, "Alpha");
    assert_eq!(b.state, Some(BotState::Other { value: "dreamingU+202E".into() }));
    let r = engine::session_row(&json!({ "id": "s1", "kind": "space-station", "status": "orbiting", "computer": "Mac", "startedAt": 1, "updatedAt": 2 })).unwrap();
    assert_eq!(r.kind, SessionKind::Other { value: "space-station".into() });
    assert_eq!(r.status, SessionStatus::Other { value: "orbiting".into() });
    let unknown = engine::session_item(&json!({ "type": "tool_call_started", "seq": 3, "sessionId": "s1", "ts": 5 })).unwrap();
    assert_eq!(unknown.kind, ItemKind::Other { kind: "tool_call_started".into() });

    // What identifies an item is never rewritten: an id that isn't one drops the item.
    assert!(engine::bot(&json!({ "id": "../etc", "name": "x", "mainSession": "s1" })).is_none());
    assert!(engine::bot(&json!({ "id": "alpha", "name": "x", "mainSession": "s 1" })).is_none());
    assert!(engine::session_row(&json!({ "id": "s\u{202E}1", "kind": "bot" })).is_none());
    assert!(engine::session_item(&json!({ "type": "note", "seq": -1, "sessionId": "s1" })).is_none());
    assert!(engine::summary(&json!({ "id": 7 })).is_none());

    // Values handed back to the engine are given as they came or not at all; text is drawn with its escapes.
    let r = engine::session_row(&json!({ "id": "s1", "kind": "coding", "status": "idle", "computer": "Mac\u{200B}", "title": "fix\u{202E}it\nnow",
        "model": "gpt\u{200B}5", "root": "home/a\tb", "startedAt": 1.5, "updatedAt": "2" })).unwrap();
    assert_eq!(r.computer, "MacU+200B");
    assert_eq!(r.title.as_deref(), Some("fixU+202Eit\nnow"));
    assert_eq!((r.model, r.root), (None, None));
    assert_eq!((r.started_at, r.updated_at), (0, 0));

    // A page that isn't one fails plainly; items in it that aren't events are left out.
    let rows = engine::models(&json!({ "models": [{ "id": "m1", "name": "M1", "efforts": ["low", 3, "hi\u{202E}"] }, { "name": "no id" }, 5], "default": "m2" }));
    assert_eq!(rows.models.len(), 1);
    assert_eq!(rows.models[0].efforts, ["low"]);
    assert_eq!(rows.default_model, None, "a default that isn't on the list isn't one");

    // A question: kept exactly where its text keys the answer, a hidden character in it included (the screens draw it as its escape): a question left out would never be answered.
    let q = |text: &str| json!({ "type": "question_asked", "seq": 9, "sessionId": "s1", "ts": 1, "callId": "c1",
        "questions": [{ "question": text, "header": "Pick", "options": [{ "label": "A" }, { "label": "B", "description": "the other" }], "multiSelect": false }] });
    // A question in several lines (a model's often is) is kept exactly: line breaks and tabs are prose.
    let multi = engine::session_item(&q("Which one?\n\nA\tfirst\r\nB\tsecond")).unwrap();
    let ItemKind::QuestionAsked { question: m } = &multi.kind else { panic!("{multi:?}") };
    assert_eq!(m.questions[0].question, "Which one?\n\nA\tfirst\r\nB\tsecond");
    let open = engine::open_questions(&json!({ "open": [{ "callId": "c9", "seq": 1, "askedAt": 2, "questions": [{ "question": "Line one\nline two", "options": [{ "label": "Yes", "description": "first\nsecond" }, { "label": "No" }], "multiSelect": false }] }] })).unwrap();
    assert_eq!(open[0].questions[0].question, "Line one\nline two");
    assert_eq!(open[0].questions[0].options[0].description.as_deref(), Some("first\nsecond"));
    let asked = engine::session_item(&q("Which one?")).unwrap();
    let ItemKind::QuestionAsked { question } = &asked.kind else { panic!("{asked:?}") };
    assert_eq!(question.questions[0].question, "Which one?");
    assert_eq!(question.questions[0].options.len(), 2);
    for text in ["Which\u{202E} one?", "Which \u{1F469}\u{200D}\u{1F373} cooks?"] {
        let kept = engine::session_item(&q(text)).unwrap();
        let ItemKind::QuestionAsked { question } = &kept.kind else { panic!("{kept:?}") };
        assert_eq!(question.questions[0].question, text);
    }
    // However long: it is read to its end, never dropped.
    for long in ["q".repeat(10_001), "длинный вопрос ".repeat(20_000)] {
        let kept = engine::session_item(&q(&long)).unwrap();
        let ItemKind::QuestionAsked { question } = &kept.kind else { panic!("{kept:?}") };
        assert_eq!(question.questions[0].question, long);
    }
    let resolved = engine::session_item(&json!({ "type": "question_resolved", "seq": 10, "sessionId": "s1", "ts": 2, "callId": "c1", "answers": {}, "by": "user" })).unwrap();
    assert!(engine::open_question(std::slice::from_ref(&asked)).is_some());
    let ItemKind::QuestionResolved { by, skipped, to_bot, cause, .. } = &resolved.kind else { panic!("{resolved:?}") };
    assert_eq!((by.as_deref(), *skipped, *to_bot, cause.as_deref()), (Some("user"), false, false, None), "an older-shaped resolution: answered, not skipped");
    assert!(engine::open_question(&[asked, resolved]).is_none());

    // A bot's open question skipped on another device (its skip sent to the bot), and one the engine's stop ended.
    let skipped = engine::session_item(&json!({ "type": "question_resolved", "seq": 11, "sessionId": "s1", "ts": 3, "callId": "c2", "answers": {}, "by": "user", "skipped": true, "toBot": true })).unwrap();
    let ItemKind::QuestionResolved { call_id, skipped: s, to_bot, .. } = &skipped.kind else { panic!("{skipped:?}") };
    assert_eq!((call_id.as_str(), *s, *to_bot), ("c2", true, true));
    let stopped = engine::session_item(&json!({ "type": "question_resolved", "seq": 12, "sessionId": "s1", "ts": 4, "callId": "c3", "answers": {}, "by": "aborted", "cause": "engine-stopped" })).unwrap();
    let ItemKind::QuestionResolved { by, cause, skipped: s, .. } = &stopped.kind else { panic!("{stopped:?}") };
    assert_eq!((by.as_deref(), cause.as_deref(), *s), (Some("aborted"), Some("engine-stopped"), false));
    assert!(engine::session_item(&json!({ "type": "question_resolved", "seq": 13, "sessionId": "s1", "ts": 4, "callId": "c\u{202E}4" })).is_none(), "a hidden character in a call id: not an item");
    // What the person gave, for the apps to draw: keyed by the question's exact text (a hidden character still in it, as
    // where it was asked: the apps draw it as its escape), with their note; at most four.
    let given = engine::session_item(&json!({ "type": "question_resolved", "seq": 21, "sessionId": "s1", "ts": 4, "callId": "c5", "by": "user", "toBot": true,
        "answers": { "Which folder?": "Work", "Any\u{202E}": "x", "What should it do?": "Anything" }, "notes": { "Which folder?": "the newer one", "What should it do?": " " } })).unwrap();
    let ItemKind::QuestionResolved { answers, .. } = &given.kind else { panic!("{given:?}") };
    let mut answers: Vec<_> = answers.iter().map(|a| (a.question.as_str(), a.answer.as_str(), a.note.as_deref())).collect();
    answers.sort();
    assert_eq!(answers, vec![("Any\u{202E}", "x", None), ("What should it do?", "Anything", None), ("Which folder?", "Work", Some("the newer one"))]);
    // The person's answer as their message names the question it answers; a plain message names none.
    let answer = engine::session_item(&json!({ "type": "user_message", "seq": 14, "sessionId": "s1", "ts": 5, "text": "Green", "answersQuestion": "c2" })).unwrap();
    let ItemKind::User { answers_question, .. } = &answer.kind else { panic!("{answer:?}") };
    assert_eq!(answers_question.as_deref(), Some("c2"));
    let plain = engine::session_item(&json!({ "type": "user_message", "seq": 15, "sessionId": "s1", "ts": 5, "text": "hi" })).unwrap();
    let ItemKind::User { answers_question, .. } = &plain.kind else { panic!("{plain:?}") };
    assert!(answers_question.is_none());

    // How a question closed, in four classes (and skip, and the engine going away): one decision for every app.
    use engine::QuestionEnd;
    let end = |by: Option<&str>, cause: Option<&str>| {
        let mut v = json!({ "type": "question_resolved", "seq": 20, "sessionId": "s1", "ts": 6, "callId": "c9", "answers": {} });
        if let Some(b) = by { v["by"] = json!(b); }
        if let Some(c) = cause { v["cause"] = json!(c); }
        let ItemKind::QuestionResolved { end, .. } = engine::session_item(&v).unwrap().kind else { panic!() };
        end
    };
    assert_eq!(end(Some("user"), None), QuestionEnd::Answered);
    assert_eq!(end(None, None), QuestionEnd::Answered, "an older record without `by`");
    assert_eq!(end(Some("plugin:acme.tools"), None), QuestionEnd::AnsweredByPlugin { plugin: "acme.tools".into() });
    assert_eq!(end(Some("plugin:acme\n   tools"), None), QuestionEnd::AnsweredByPlugin { plugin: "acme tools".into() }, "folded onto one line");
    let QuestionEnd::AnsweredByPlugin { plugin } = end(Some(&format!("plugin:{}", "x".repeat(300))), None) else { panic!() };
    assert_eq!(plugin.chars().count(), 64, "clamped");
    for e in ["aborted", "expired", "timeout", "cancelled", "superseded", "emit-failure"] { assert_eq!(end(Some(e), None), QuestionEnd::Ended, "{e}"); }
    assert_eq!(end(Some("aborted"), Some("engine-stopped")), QuestionEnd::EngineStopped);
    assert_eq!(end(Some("a-new-engine-value"), None), QuestionEnd::Closed, "unknown: neither answered nor withdrawn");
    assert_eq!(end(Some("plugin:"), None), QuestionEnd::Closed, "a plugin with no id is not a plugin's answer");
    assert_eq!(engine::question_end(Some("user"), true, None), QuestionEnd::Skipped);

    let offers = engine::composer_offers(&json!({
        "kind": "coding", "models": [{"id":"a", "shortName":"A", "usual":true}],
        "modes": [{"option":"mode", "id":"plan", "name":{"en":"Plan"}, "selected":true}]
    })).unwrap();
    assert_eq!(offers.models[0].short_name.as_deref(), Some("A"));
    assert_eq!(offers.models[0].usual, Some(true));
    assert_eq!(offers.modes[0].name, "Plan");
    assert!(offers.modes[0].selected);

    // Composer offers: limits only when whole.
    let c = engine::composer_offers(&json!({ "kind": "coding", "pictures": true, "files": { "maxBytes": 10 }, "pictureChunks": { "maxBytes": 6, "chunkBytes": 2 },
        "commands": [{ "name": "deploy", "description": { "en": "Ship it" } }], "models": [], "efforts": [] })).unwrap();
    assert!(c.files.is_none());
    assert_eq!(c.picture_chunks.map(|p| p.chunk_bytes), Some(2));
    assert_eq!(c.commands[0].description, "Ship it");
    // A level that means something else for the session's agent, in the levels' order; one this core doesn't know is left out.
    let c = engine::composer_offers(&json!({ "kind": "coding", "pictures": false, "commands": [], "models": [], "efforts": [],
        "levelNotes": { "newer": "x", "ask-risky": "Codex has no mode for this: MOSS answers what it asks.", "ask": "" } })).unwrap();
    assert_eq!(c.level_notes.iter().map(|n| n.level.as_str()).collect::<Vec<_>>(), ["ask-risky"]);
    assert!(engine::composer_offers(&json!([1])).is_err());
}

/// A card typed for the app: every sealed value kind, buttons and checkboxes with `Text` labels, hidden characters
/// shown; what the phone can't read is named, so the app sends the person to the computer.
#[test]
fn a_card_is_typed_for_the_app() {
    use moss_phone_core::cards::{content_of, SealedField};
    let c = content_of(&json!({
        "id": "card_aaaaaaaa", "kind": "change", "computer": "Studio", "origin": "bot", "issuedAt": 5, "expiresAt": 9,
        "fields": {
            "title": { "type": "text", "text": "Turn on\u{202E} Office?" },
            "command": { "type": "code", "code": "ls", "language": "sh" },
            "paths": { "type": "list", "items": ["a", "b"] },
            "detail": { "type": "rows", "rows": [{ "label": "k", "value": "v" }] },
        },
        "options": [{ "id": "approve", "kind": "approve", "label": { "fr": "Oui", "en": "Allow" }, "remember": "always" }, { "id": "deny", "kind": "deny", "label": "Deny" }],
        "children": [{ "id": "office", "label": { "en": "Office" }, "checked": true }],
    }));
    assert_eq!((c.kind.as_str(), c.computer.as_deref(), c.issued_at, c.expires_at), ("change", Some("Studio"), 5, Some(9)));
    let field = |n: &str| c.fields.iter().find(|f| f.name == n).map(|f| f.value.clone());
    assert_eq!(field("title"), Some(SealedField::Text { text: "Turn onU+202E Office?".into() }), "a hidden character is shown");
    assert_eq!(field("command"), Some(SealedField::Code { code: "ls".into(), language: Some("sh".into()) }));
    assert!(matches!(field("paths"), Some(SealedField::Items { items }) if items == ["a", "b"]));
    assert!(matches!(field("detail"), Some(SealedField::Rows { rows }) if rows.len() == 1));
    assert_eq!(c.options[0].label, "Allow", "a Text in English first");
    assert!(c.options[0].remember_always);
    assert_eq!((c.children[0].id.as_str(), c.children[0].label.as_str(), c.children[0].checked), ("office", "Office", true));
    assert!(c.unreadable.is_empty());

    // The card with no internet: a subject this build may not know is no part of what is read, so the phone can answer it.
    let offline = content_of(&json!({
        "id": "card_cccccccc", "kind": "change", "change": "local-model", "subject": "local-model", "session": "b_luna", "bot": "luna", "origin": "user", "issuedAt": 1, "expiresAt": null,
        "fields": { "title": { "type": "text", "text": "No internet. Use the local model instead?" }, "what": { "type": "text", "text": "LFM3-VL 2B answers until the connection is back." } },
        "options": [{ "id": "wait", "kind": "deny", "label": "Wait" }, { "id": "allow", "kind": "approve", "label": "Allow" }],
    }));
    assert!(offline.unreadable.is_empty());
    assert_eq!(offline.options.iter().map(|o| o.label.as_str()).collect::<Vec<_>>(), ["Wait", "Allow"]);

    // Fails closed: a value of an unknown kind, an option of an unknown kind, a checkbox with no label.
    let bad = content_of(&json!({
        "id": "card_bbbbbbbb", "kind": "change", "issuedAt": 1,
        "fields": { "title": { "type": "text", "text": "x" }, "newThing": { "type": "picture", "url": "x" }, "paths": { "type": "list", "items": ["a", 3] } },
        "options": [{ "id": "maybe", "kind": "maybe", "label": "?" }],
        "children": [{ "id": "office", "checked": true }],
    }));
    let mut u = bad.unreadable.clone(); u.sort();
    assert_eq!(u, ["checkbox", "newThing", "option", "paths"]);
    assert_eq!(bad.expires_at, None, "no expiry: it waits until answered");
}

#[test]
fn a_watchable_tab_decodes_and_one_the_phone_could_not_hand_back_is_dropped() {
    let tab = |v: Value| engine::watchable_tab(&v);
    let t = tab(json!({
        "id": "tab_1", "computer": "Studio", "owner": { "kind": "session", "session": "s_code_1" }, "partition": "session-s_code_1",
        "url": "https://example.com/a", "title": "A page", "place": "shown", "viewport": { "width": 1280, "height": 800 },
        "loading": true, "heldByUser": true, "view": "main", "icon": "data:image/png;base64,AA==",
    }))
    .expect("a tab");
    assert_eq!((t.id.as_str(), t.computer.as_str(), t.title.as_str(), t.url.as_str()), ("tab_1", "Studio", "A page", "https://example.com/a"));
    assert_eq!((t.owner, t.width, t.height, t.loading, t.held_by_user), (engine::WatchOwner::Session { id: "s_code_1".into() }, 1280, 800, true, true));
    let user = tab(json!({ "id": "t2", "computer": "Studio", "owner": { "kind": "user" }, "title": "Mine", "url": "", "viewport": { "width": 800, "height": 600 } })).unwrap();
    assert_eq!(user.owner, engine::WatchOwner::User);
    assert_eq!(t.icon.as_deref(), Some("data:image/png;base64,AA=="));
    assert_eq!(user.icon, None);
    let remote = tab(json!({ "id": "t3", "owner": { "kind": "user" }, "icon": "https://example.com/icon.png" })).unwrap();
    assert_eq!(remote.icon, None);
    // An id with a hidden character is not one the phone could hand back unchanged; an owner of a kind it doesn't know is kept plainly.
    assert!(tab(json!({ "id": "t\u{200b}3", "computer": "Studio", "owner": { "kind": "user" } })).is_none());
    assert!(tab(json!({ "computer": "Studio", "owner": { "kind": "user" } })).is_none());
    assert!(matches!(tab(json!({ "id": "t4", "computer": "Studio", "owner": { "kind": "robot" } })).unwrap().owner, engine::WatchOwner::Other { .. }));
}

#[test]
fn the_kind_of_computer_in_a_display_list_is_one_of_three_or_nothing() {
    for os in ["macos", "windows", "linux"] {
        assert_eq!(engine::screen_os(&json!({ "displays": [], "os": os })).as_deref(), Some(os));
    }
    assert_eq!(engine::screen_os(&json!({ "displays": [] })), None);
    assert_eq!(engine::screen_os(&json!({ "os": "beos" })), None);
    assert_eq!(engine::screen_os(&json!({ "os": 7 })), None);
}

#[test]
fn a_sessions_level_is_read_when_it_is_one_the_core_knows() {
    let base = fixture("session_changed")["session"].clone();
    assert_eq!(engine::session_row(&base).expect("the session").level, None, "an older engine never sends it");
    let with = |p: Value| {
        let mut v = base.clone();
        v["level"] = p;
        engine::session_row(&v).expect("the session").level
    };
    for l in engine::SESSION_LEVELS {
        assert_eq!(with(json!(l)).as_deref(), Some(l));
    }
    assert_eq!(with(json!("from-a-newer-engine")), None, "an unknown value is treated as absent");
    assert_eq!(with(json!("bypass")), None, "the old policy names are not levels");
    assert_eq!(with(json!(5)), None);
    // While it plans the engine keeps it at read-only, and says beside that what it goes on with.
    let plans = |p: Value| {
        let mut v = base.clone();
        v["level"] = json!("read-only");
        v["planning"] = p;
        engine::session_row(&v).expect("the session").level
    };
    assert_eq!(plans(json!({ "then": "ask-risky", "follows": true })).as_deref(), Some("plan:ask-risky"));
    assert_eq!(plans(json!({ "then": "from-a-newer-engine" })).as_deref(), Some("plan"));
}

#[test]
fn a_sessions_icon_is_read_when_there_is_one_and_left_out_when_it_does_not_fit() {
    let base = fixture("session_changed")["session"].clone();
    // No icon on the wire: none on the row.
    assert_eq!(engine::session_row(&base).expect("the session").icon, None);
    // A chosen icon is read as it is (the app draws the names it has and its default for any other).
    let with = |icon: Value| {
        let mut v = base.clone();
        v["icon"] = icon;
        engine::session_row(&v).expect("the session").icon
    };
    assert_eq!(with(json!("rocket")).as_deref(), Some("rocket"));
    assert_eq!(with(json!("star-2")).as_deref(), Some("star-2"));
    assert_eq!(with(json!("a".repeat(32))).as_deref(), Some("a".repeat(32).as_str()));
    // What isn't a `SessionIcon` is no icon: never a row dropped for it.
    for bad in [json!(""), json!("Rocket"), json!("1x"), json!("-x"), json!("has space"), json!("a".repeat(33)), json!("\u{202E}rocket"), json!(5), json!(null), json!(["rocket"])] {
        assert_eq!(with(bad.clone()), None, "{bad}");
    }
    assert!(engine::is_session_icon("rocket") && !engine::is_session_icon("Rocket") && !engine::is_session_icon(""));
}

#[test]
fn nested_action_and_result_keep_the_same_script_parent() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/protocol/generated/fixtures");
    for (name, failed) in [("tool_call_nested", None), ("tool_result_nested", Some(false))] {
        let bytes = std::fs::read(dir.join(format!("{name}.json"))).unwrap();
        let event: Value = serde_json::from_slice(&bytes).unwrap();
        let action = engine::session_item(&event).unwrap().action.unwrap();
        assert_eq!(action.call_id, "action_1");
        assert_eq!(action.parent_call_id.as_deref(), Some("script_1"));
        assert_eq!(action.failed, failed);
    }
}

#[test]
fn action_rows_keep_only_call_identity_parent_name_and_result_status() {
    let mut event = json!({"sessionId":"s1", "seq":1, "type":"tool_call", "callId":"child",
        "name":"read_file", "parentCallId":"outer", "argsJson":"not displayed"});
    let call = engine::session_item(&event).unwrap().action.unwrap();
    assert_eq!(call.name.as_deref(), Some("read_file"));
    assert_eq!(call.parent_call_id.as_deref(), Some("outer"));
    assert_eq!(call.failed, None);
    event["parentCallId"] = Value::Null;
    event["threadId"] = json!("outer");
    assert_eq!(engine::session_item(&event).unwrap().action.unwrap().parent_call_id, call.parent_call_id);
    event["threadId"] = json!("main");
    assert_eq!(engine::session_item(&event).unwrap().action.unwrap().parent_call_id, None);
    event["type"] = json!("tool_result");
    event["isError"] = json!(false);
    event["output"] = json!("not displayed");
    let result = engine::session_item(&event).unwrap().action.unwrap();
    assert_eq!(result.call_id, call.call_id);
    assert_eq!(result.name, None);
    assert_eq!(result.failed, Some(false));
    event["callId"] = json!("");
    assert!(engine::session_item(&event).unwrap().action.is_none());
}

#[test]
fn a_message_to_another_agent_brings_one_line_of_what_it_is_about() {
    let sent = |name: &str, args: Value| {
        engine::session_item(&json!({"sessionId":"s1", "seq":1, "type":"tool_call", "callId":"c", "name":name, "argsJson":args.to_string()})).unwrap().action.unwrap()
    };
    let args = json!({"to":"s2", "message":"Count the pears in the shed.", "summary":" Ask for the\npear count "});
    for name in ["SendMessage", "mcp__moss_ab12__SendMessage", "Tool: moss/SendMessage"] {
        for args in [args.clone(), json!({"arguments":args}), json!({"invocation":{"arguments":args}})] {
            let call = sent(name, args);
            assert!(call.sends, "{name}");
            assert_eq!(call.summary.as_deref(), Some("Ask for the pear count"));
        }
    }
    // Without a summary: how the message begins, and where only the notice was asked for, of whom.
    let plain = sent("SendMessage", json!({"to":"s2", "summary":"  ", "message":"\n Count the pears in the shed. \r\nThen the crates."}));
    assert_eq!(plain.summary.as_deref(), Some("Count the pears in the shed."));
    assert_eq!(sent("SendMessage", json!({"to":"s2", "message":"b".repeat(300)})).summary.unwrap().len(), 200);
    assert_eq!(sent("SendMessage", json!({"to":"harvest", "notifyWhenIdle":true})).summary.as_deref(), Some("harvest"));
    assert_eq!(sent("SendMessage", json!({"to":"s2", "summary":"a".repeat(300)})).summary.unwrap().len(), 120);
    for name in ["Read", "ResendMessage"] {
        let other = sent(name, args.clone());
        assert!(!other.sends && other.summary.is_none(), "{name}");
    }
}

#[test]
fn proposed_session_keeps_the_task_and_decision() {
    let mut event = json!({"sessionId":"s1", "seq":1, "type":"session_proposal", "proposal":"p", "state":"open", "title":"Tests", "task":"Run tests", "worktree":true});
    assert!(matches!(engine::session_item(&event).unwrap().kind, ItemKind::SessionProposal { task: Some(t), worktree: true, conversation: false, .. } if t == "Run tests"));
    event["conversation"] = json!(true);
    assert!(matches!(engine::session_item(&event).unwrap().kind, ItemKind::SessionProposal { conversation: true, .. }));
    event.as_object_mut().unwrap().remove("conversation");
    event["state"] = json!("started");
    event["session"] = json!("s2");
    assert!(matches!(engine::session_item(&event).unwrap().kind, ItemKind::SessionProposal { session: Some(s), .. } if s == "s2"));
}

#[test]
fn a_coding_row_carries_optional_work_and_window_choices() {
    let mut row = fixture("session_changed")["session"].clone();
    let old = engine::session_row(&row).unwrap();
    assert_eq!((old.label, old.transcript, old.many_agents, old.terminals), (None, None, None, None));
    row["label"] = json!("Review");
    row["transcript"] = json!("all");
    row["unread"] = json!(true);
    row["pins"] = json!(7);
    row["manyAgents"] = json!({"call":"c", "running":2, "finished":4, "tokens":50});
    row["terminals"] = json!([{"id":"job", "title":"Test", "running":true, "line":{"seq":3, "at":4}}]);
    row["shows"] = json!({"what":"terminal", "n":10, "tab":"job"});
    row["repository"] = json!("team/shop");
    row["prs"] = json!([{"repo":"team/shop","number":42,"state":"open","checks":"running"}]);
    let now = engine::session_row(&row).unwrap();
    assert_eq!((now.label.as_deref(), now.transcript.as_deref(), now.unread, now.pins_at), (Some("Review"), Some("all"), true, Some(7)));
    assert_eq!(now.many_agents.unwrap().tokens, Some(50));
    assert_eq!(now.terminals.unwrap()[0].seq, Some(3));
    assert_eq!(now.shows.unwrap().tab.as_deref(), Some("job"));
    assert_eq!(now.repository.as_deref(), Some("team/shop"));
    assert_eq!(now.pulls.unwrap()[0].checks.as_deref(), Some("running"));
}

#[test]
fn a_turn_link_uses_the_edit_marker_without_copying_file_data_into_the_row() {
    let result = json!({"sessionId":"s1", "seq":2, "type":"tool_result","callId":"write","isError":false,
                        "output":"not displayed", "edits":[{"path":"private-name","added":1,"removed":0}]});
    let action = engine::session_item(&result).unwrap().action.unwrap();
    assert!(action.edited);
    assert!(!format!("{action:?}").contains("private-name"));
}

#[test]
fn session_starts_and_long_commands_carry_display_marks() {
    use engine::WorkMark;
    let mark = |v: Value| engine::session_item(&v).unwrap().action.unwrap().work;
    let mut call = json!({"sessionId":"s1", "seq":1, "type":"tool_call", "callId":"c", "name":"mcp__Sessions", "argsJson":r#"{"do":"list"}"#});
    assert_eq!(mark(call.clone()), None);
    call["argsJson"] = json!(r#"{"invocation":{"arguments":{"do":"start"}}}"#);
    assert_eq!(mark(call.clone()), Some(WorkMark::Starting));
    call["name"] = json!("Bash");
    call["argsJson"] = json!(r#"{"command":"echo hello\necho again"}"#);
    assert_eq!(mark(call.clone()), Some(WorkMark::LongLabel));
    call["argsJson"] = json!(r#"{"command":"echo hello\necho again","description":"Say hello"}"#);
    assert_eq!(mark(call), None);
    let result = |error, words| mark(json!({"sessionId":"s1", "seq":2, "type":"tool_result", "callId":"c", "isError":error, "output":words}));
    assert_eq!(result(true, "Declined."), None);
    assert_eq!(result(false, "No confirmation."), None);
    assert_eq!(result(true, "Session s2 is there, but your task didn't reach it: busy."), Some(WorkMark::Unsent));
    assert_eq!(result(false, "Session s2 works on it now."), Some(WorkMark::Started { session:"s2".into() }));
}

#[test]
fn what_a_routine_told_its_bot_has_no_visible_words() {
    let mut event = json!({"sessionId":"s_alpha", "seq":21, "type":"routine_notification",
        "name":"Brief", "text":"private report", "failed":false, "ts":1});
    let hidden = engine::session_item(&event).unwrap();
    assert!(matches!(hidden.kind, ItemKind::Other { .. }));
    assert!(hidden.action.is_none());
    event["type"] = json!("routine_result");
    assert!(matches!(engine::session_item(&event).unwrap().kind, ItemKind::Other { .. }));
}

#[test]
fn projects_are_ordinary_coding_sessions_and_existing_report_events() {
    for id in ["lead", "review"] {
        let mut row = json!({
            "id": id, "kind": "coding", "computer": "Studio", "root": "home/Studio/store",
            "status": "idle", "startedAt": 1, "updatedAt": 2, "level": "ask"
        });
        let plain = engine::session_row(&row).unwrap();
        row["project"] = json!({ "id": "lead", "name": "Store" });
        if id == "review" {
            row["startedBy"] = json!({ "kind": "session", "session": "lead" });
        }
        let changed = json!({ "type": "session_changed", "session": row, "ts": 2 });
        let mut decoded = engine::session_row(&changed["session"]).unwrap();
        assert_eq!(decoded.project_id.take().as_deref(), Some("lead"));
        assert_eq!(decoded.project_name.take().as_deref(), Some("Store"));
        assert_eq!(decoded, plain);
        assert_eq!(plain.kind, SessionKind::Coding);
        assert!(plain.parent.is_none());
    }
    let mut report = fixture("agent_finished");
    report["sessionId"] = json!("lead");
    report["agent"] = json!("review");
    report["transcript"] = json!("agents/review/acp.ndjson");
    let item = engine::session_item(&report).unwrap();
    assert_eq!(item.session, "lead");
    assert!(matches!(item.kind, ItemKind::AgentFinished { agent: Some(id), end: AgentEnd::EndTurn, .. } if id == "review"));
}

#[test]
fn an_open_question_says_whether_it_can_be_skipped() {
    let open = |more: Value| {
        let mut q = json!({ "callId": "q1", "seq": 3, "askedAt": 5, "questions": [{ "question": "Which wood?", "options": [], "multiSelect": false }] });
        q.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        engine::open_questions(&json!({ "open": [q] })).unwrap()[0].can_skip
    };
    assert!(open(json!({ "canSkip": true })));
    // An older engine doesn't say.
    assert!(!open(json!({})));
}

#[test]
fn a_side_chat_names_the_session_it_stands_beside() {
    let row = |side: Value| engine::session_row(&json!({ "id": "side", "kind": "coding", "computer": "Studio", "status": "idle", "sideOf": side })).unwrap().side_of;
    assert_eq!(row(json!("c_one")).as_deref(), Some("c_one"));
    assert_eq!(row(Value::Null), None);
    assert_eq!(row(json!("not an id")), None);
}

#[test]
fn a_session_names_the_one_it_goes_on_from() {
    let row = |of: Value| engine::session_row(&json!({ "id": "new", "kind": "coding", "computer": "Studio", "status": "idle", "branchOf": of })).unwrap().branch_of;
    assert_eq!(row(json!("c_one")).as_deref(), Some("c_one"));
    assert_eq!(row(Value::Null), None);
    assert_eq!(row(json!("not an id")), None);
}

#[test]
fn an_agent_says_from_where_a_new_session_can_go_on() {
    let from = |more: Value| engine::backend(&json!({ "id": "codex", "userStartable": true, "branches": more })).unwrap().branches;
    let holds = |more: Value| engine::backend(&json!({ "id": "codex", "userStartable": true, "sideChats": more })).unwrap().side_chats;
    assert_eq!([holds(json!(true)), holds(json!(false)), holds(Value::Null)], [true, false, false]);
    assert_eq!([from(json!("answer")), from(json!("end")), from(Value::Null), from(json!("elsewhere"))], [Some("answer".to_string()), Some("end".to_string()), None, None]);
}

#[test]
fn a_session_says_where_the_person_put_it() {
    let row = |more: Value| {
        let mut v = json!({ "id": "c_one", "kind": "coding", "computer": "Studio", "status": "idle", "parent": "c_lead" });
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let r = engine::session_row(&v).unwrap();
        (r.placed, r.under)
    };
    assert_eq!(row(json!({ "under": "c_two" })), (true, Some("c_two".to_string())));
    // At the top level.
    assert_eq!(row(json!({ "under": null })), (true, None));
    // Never moved, or by an older engine, and one this core can't read: it stands where it came from.
    assert_eq!(row(json!({})), (false, None));
    assert_eq!(row(json!({ "under": "not an id" })), (false, None));
}

#[test]
fn a_session_says_whose_agent_started_it() {
    let row = |more: Value| {
        let mut v = json!({ "id": "c_one", "kind": "coding", "computer": "Studio", "status": "idle" });
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        engine::session_row(&v).unwrap().started_by
    };
    assert_eq!(row(json!({ "startedBy": { "kind": "session", "session": "c_lead" } })).as_deref(), Some("c_lead"));
    // The person's own, a routine's run, itself, and one this core can't read.
    for by in [json!({ "kind": "user" }), json!({ "kind": "routine", "routine": "r_1" }), json!({ "kind": "session", "session": "c_one" }), json!({ "kind": "session", "session": "not an id" })] {
        assert_eq!(row(json!({ "startedBy": by })), None);
    }
    assert_eq!(row(json!({})), None);
}

#[test]
fn a_question_in_a_reply_is_optional_and_does_not_count_as_a_card() {
    let mut v = json!({ "id": "c_one", "kind": "coding", "computer": "Studio", "status": "idle" });
    assert_eq!(engine::session_row(&v).unwrap().input_question, None);
    v["inputQuestion"] = json!({ "seq": 7, "start": 10, "end": 28 });
    let row = engine::session_row(&v).unwrap();
    assert_eq!(row.input_question, Some(engine::InputQuestion { seq: 7, start: 10, end: 28 }));
    assert_eq!(row.needs_you, None);
    v["inputQuestion"]["end"] = json!(9);
    assert_eq!(engine::session_row(&v).unwrap().input_question, None);
}

#[test]
fn the_card_an_agent_left_comes_with_its_question_and_answers_or_as_a_recap_alone() {
    let mut v = json!({ "id": "c_one", "kind": "coding", "computer": "Studio", "status": "idle" });
    assert_eq!(engine::session_row(&v).unwrap().closing, None);
    v["closing"] = json!({ "id": "k1", "recap": "The rows are in.", "ask": "Publish the page?", "actions": ["Publish it", "Pub\u{200b}lish", 7, " "], "later": true });
    let card = engine::session_row(&v).unwrap().closing.unwrap();
    assert_eq!((card.id.as_str(), card.recap.as_str(), card.ask.as_deref()), ("k1", "The rows are in.", Some("Publish the page?")));
    // What never shows is drawn, so what is sent is what was read.
    assert_eq!(card.actions, ["Publish it", "PubU+200Blish"]);
    // Answers without a question say nothing, and a card that can't be put away or says nothing is none; the session stays.
    v["closing"] = json!({ "id": "k2", "recap": "Done.", "actions": ["Yes"] });
    assert_eq!(engine::session_row(&v).unwrap().closing, Some(engine::ClosingCard { id: "k2".into(), recap: "Done.".into(), ask: None, actions: vec![] }));
    for bad in [json!({ "recap": "Done." }), json!({ "id": "k3" }), json!("k4")] {
        v["closing"] = bad;
        assert_eq!(engine::session_row(&v).unwrap().closing, None);
    }
}

#[test]
fn a_session_says_how_far_the_person_has_seen_it() {
    let row = |more: Value| {
        let mut v = json!({ "id": "c_one", "kind": "coding", "computer": "Studio", "status": "idle" });
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        engine::session_row(&v).unwrap().seen
    };
    assert_eq!(row(json!({ "seen": 12 })), Some(12));
    // Never opened, or an older engine.
    assert_eq!(row(json!({})), None);
    assert_eq!(row(json!({ "seen": -1 })), None);
}

#[test]
fn a_chat_is_told_from_a_session_in_a_folder() {
    let row = |more: Value| {
        let mut v = json!({ "id": "c_one", "kind": "coding", "computer": "Studio", "status": "idle", "root": "home/chats/c_one" });
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        engine::session_row(&v).unwrap().chat
    };
    assert!(row(json!({ "chat": {} })));
    assert!(!row(json!({})));
    assert!(!row(json!({ "chat": null })));
}

/// Another version of a chat names the first one, the one it is from and the place they part at; what isn't whole leaves a chat of its own.
#[test]
fn a_chats_version_says_where_it_comes_from() {
    let row = |version: Value| {
        engine::session_row(&json!({ "id": "chat2", "kind": "coding", "computer": "Studio", "status": "idle", "startedAt": 1, "updatedAt": 2, "chat": { "version": version } })).unwrap()
    };
    let v = row(json!({ "root": "chat1", "from": "chat1", "at": 6, "files": true })).version.unwrap();
    assert_eq!((v.root.as_str(), v.from.as_str(), v.at, v.files), ("chat1", "chat1", 6, true));
    assert!(!row(json!({ "root": "chat1", "from": "chat1", "at": 6 })).version.unwrap().files);
    for bad in [json!(null), json!({}), json!({ "root": "chat1", "from": "chat1", "at": -1 }), json!({ "root": "../x", "from": "chat1", "at": 6 })] {
        let r = row(bad);
        assert!(r.chat && r.version.is_none());
    }
}

#[test]
fn malformed_membership_leaves_the_session_readable() {
    for project in [json!({"id":"bad id","name":"Store"}), json!({"id":"s1","name":" "}),
        json!({"id":"s1","name":"a".repeat(121)}), json!({"id":"s1","name":"a\u{202e}b"}), Value::Null] {
        let row = engine::session_row(&json!({"id":"s1","kind":"coding","project":project})).unwrap();
        assert_eq!((row.project_id, row.project_name), (None, None));
    }
    assert!(engine::backend(&json!({"id":"codex","userStartable":true,"canOrchestrate":true})).unwrap().can_orchestrate);
    assert!(!engine::backend(&json!({"id":"codex","userStartable":true})).unwrap().can_orchestrate);
}
