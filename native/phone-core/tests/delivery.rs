//! What the log says about a message's delivery (`message_delivery`, `disposition`, `turn_started.messages`) and a
//! bot's refused agent start, typed once for both phones. Bad input stays `Other` or is dropped, never a panic.

use std::path::PathBuf;

use moss_phone_core::engine::{self, DeliveryState, Disposition, ItemKind};
use serde_json::{json, Value};

fn fixture(name: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/protocol/generated/moss/fixtures").join(format!("{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

fn delivery(state: Value, messages: Value, why: Option<Value>) -> Option<ItemKind> {
    let mut v = json!({ "type": "message_delivery", "seq": 30, "sessionId": "s1", "ts": 9, "messages": messages, "state": state });
    if let Some(w) = why { v["why"] = w; }
    engine::session_item(&v).map(|i| i.kind)
}

#[test]
fn the_protocols_message_delivery_fixture_decodes() {
    let i = engine::session_item(&fixture("message_delivery")).expect("message_delivery decodes");
    assert_eq!(i.kind, ItemKind::MessageDelivery { messages: vec![12, 15], state: DeliveryState::NotDelivered, why: Some("its turn failed".into()) });
}

#[test]
fn each_delivery_state_decodes_and_keeps_its_why() {
    assert_eq!(delivery(json!("taken"), json!([1]), None), Some(ItemKind::MessageDelivery { messages: vec![1], state: DeliveryState::Taken, why: None }));
    assert_eq!(delivery(json!("waiting"), json!([1, 2]), None), Some(ItemKind::MessageDelivery { messages: vec![1, 2], state: DeliveryState::Waiting, why: None }));
    assert_eq!(
        delivery(json!("not_delivered"), json!([3]), Some(json!("you pressed Stop before this ran"))),
        Some(ItemKind::MessageDelivery { messages: vec![3], state: DeliveryState::NotDelivered, why: Some("you pressed Stop before this ran".into()) })
    );
}

#[test]
fn a_message_the_person_took_back_is_no_message() {
    let v = json!({ "type": "message_delivery", "seq": 30, "sessionId": "s1", "ts": 9, "messages": [4], "state": "not_delivered", "why": "you took it back", "takenBack": true });
    assert!(matches!(engine::session_item(&v).unwrap().kind, ItemKind::MessageDelivery { state: DeliveryState::TakenBack, .. }));
}

#[test]
fn a_why_is_capped_and_shown_plainly() {
    let Some(ItemKind::MessageDelivery { why, .. }) = delivery(json!("not_delivered"), json!([1]), Some(json!("x".repeat(900)))) else { panic!("decodes") };
    assert_eq!(why.unwrap().chars().count(), 500);
    let Some(ItemKind::MessageDelivery { why, .. }) = delivery(json!("not_delivered"), json!([1]), Some(json!("a\u{202E}b"))) else { panic!("decodes") };
    assert!(!why.unwrap().contains('\u{202E}'), "a hidden character is shown as an escape");
}

#[test]
fn seqs_may_be_numbers_or_records_and_a_bad_one_is_skipped() {
    let Some(ItemKind::MessageDelivery { messages, .. }) = delivery(json!("taken"), json!([4, { "seq": 5 }, "six", -1, null, 7.5, { "x": 1 }]), None) else { panic!("decodes") };
    assert_eq!(messages, vec![4, 5]);
    let Some(ItemKind::MessageDelivery { messages, .. }) = delivery(json!("taken"), Value::Array((0..1500).map(|n| json!(n)).collect()), None) else { panic!("decodes") };
    assert_eq!(messages.len(), 1000, "at most the protocol's longest list");
}

#[test]
fn a_delivery_that_says_nothing_usable_is_other() {
    for (state, messages) in [(json!("teleported"), json!([1])), (json!(3), json!([1])), (json!("taken"), json!([])), (json!("taken"), json!("12")), (json!("taken"), json!(["a"]))] {
        assert!(matches!(delivery(state.clone(), messages.clone(), None), Some(ItemKind::Other { .. })), "{state} {messages}");
    }
}

#[test]
fn a_messages_disposition_is_read_and_an_unknown_one_is_kept_plainly() {
    let user = |d: Option<Value>| {
        let mut v = json!({ "type": "user_message", "seq": 14, "sessionId": "s1", "ts": 5, "text": "hi" });
        if let Some(d) = d { v["disposition"] = d; }
        let ItemKind::User { disposition, .. } = engine::session_item(&v).unwrap().kind else { panic!("a user message") };
        disposition
    };
    assert_eq!(user(None), None, "a log written before the field");
    for (word, d) in [("turn", Disposition::Turn), ("interrupted", Disposition::Interrupted), ("folded", Disposition::Folded), ("queued", Disposition::Queued), ("note", Disposition::Note)] {
        assert_eq!(user(Some(json!(word))), Some(d), "{word}");
    }
    assert_eq!(user(Some(json!("later"))), Some(Disposition::Other { value: "later".into() }));
    assert_eq!(user(Some(json!(5))), None);
}

#[test]
fn a_turn_started_names_the_messages_it_starts_with() {
    let started = |m: Option<Value>| {
        let mut v = json!({ "type": "turn_started", "seq": 31, "sessionId": "s1", "ts": 9 });
        if let Some(m) = m { v["messages"] = m; }
        engine::session_item(&v).unwrap().kind
    };
    assert_eq!(started(Some(json!([12, 15]))), ItemKind::TurnStarted { messages: vec![12, 15], tells_sent: false });
    assert_eq!(started(None), ItemKind::TurnStarted { messages: vec![], tells_sent: false }, "a log written before the field");
    assert_eq!(started(Some(json!("x"))), ItemKind::TurnStarted { messages: vec![], tells_sent: false });
    assert_eq!(started(Some(json!([{ "seq": 3 }, "no"]))), ItemKind::TurnStarted { messages: vec![3], tells_sent: false });
}

#[test]
fn a_refused_agent_start_decodes_and_a_bad_one_does_not() {
    let i = engine::session_item(&fixture("agent_start_refused")).expect("the fixture decodes");
    let ItemKind::AgentStartRefused { backend, reason } = i.kind else { panic!("{:?}", i.kind) };
    assert!(!backend.is_empty() && !reason.is_empty());
    let refused = |b: Value, r: Value| engine::session_item(&json!({ "type": "agent_start_refused", "seq": 2, "sessionId": "s1", "ts": 1, "backend": b, "reason": r })).map(|i| i.kind);
    assert_eq!(refused(json!("codex"), json!("not allowed here")), Some(ItemKind::AgentStartRefused { backend: "codex".into(), reason: "not allowed here".into() }));
    assert!(matches!(refused(json!(1), json!("x")), Some(ItemKind::Other { .. })));
    assert!(matches!(refused(json!("codex"), json!("")), Some(ItemKind::Other { .. })));
    let Some(ItemKind::AgentStartRefused { reason, .. }) = refused(json!("codex"), json!("r".repeat(9000))) else { panic!("decodes") };
    assert_eq!(reason.chars().count(), 2000);
}

#[test]
fn an_agent_a_bot_started_decodes_with_its_session() {
    let opened = |v: Value| {
        let mut e = json!({ "type": "agent_opened", "seq": 3, "sessionId": "b_kite", "ts": 1 });
        for (k, x) in v.as_object().unwrap() { e[k] = x.clone(); }
        engine::session_item(&e).unwrap().kind
    };
    assert_eq!(
        opened(json!({ "agent": "c_abc12345", "backend": "codex", "computer": "Studio", "title": "Move the settings page" })),
        ItemKind::AgentOpened { agent: "c_abc12345".into(), backend: Some("codex".into()), computer: Some("Studio".into()), title: Some("Move the settings page".into()) }
    );
    assert_eq!(opened(json!({ "agent": "c_abc12345" })), ItemKind::AgentOpened { agent: "c_abc12345".into(), backend: None, computer: None, title: None });
    assert!(matches!(opened(json!({ "backend": "codex" })), ItemKind::Other { .. }), "no session to open");
}

#[test]
fn a_turn_says_whether_the_model_having_its_messages_is_told_apart() {
    let started = |tells: serde_json::Value| {
        let v = json!({ "type": "turn_started", "seq": 31, "sessionId": "s1", "ts": 9, "messages": [12], "tellsSent": tells });
        engine::session_item(&v).expect("a start is an item").kind
    };
    assert_eq!(started(json!(true)), ItemKind::TurnStarted { messages: vec![12], tells_sent: true });
    for other in [json!(false), json!("yes"), json!(null)] {
        assert_eq!(started(other), ItemKind::TurnStarted { messages: vec![12], tells_sent: false });
    }
}
