//! What a bot is doing right now (`turn_step`) and its answer as it comes (`reply_bubble`), typed once for both phones: one line of
//! the engine's words, or none once it answered; the answer's next whole bubbles, as they are. Bad input is `Other`, never a panic.

use std::path::PathBuf;

use moss_phone_core::engine::{self, ItemKind};
use serde_json::{json, Value};

fn fixture(name: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/protocol/generated/moss/fixtures").join(format!("{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

fn step(text: Value) -> ItemKind {
    engine::session_item(&json!({ "type": "turn_step", "seq": 4, "sessionId": "s1", "ts": 9, "text": text })).expect("an item").kind
}

#[test]
fn the_protocols_turn_step_fixture_is_its_words() {
    let i = engine::session_item(&fixture("turn_step")).expect("turn_step decodes");
    assert_eq!(i.kind, ItemKind::TurnStep { text: Some("Listing OpenCode's models".into()), told: None });
}

#[test]
fn an_answered_turn_has_no_step() {
    assert_eq!(step(Value::Null), ItemKind::TurnStep { text: None, told: None });
}

#[test]
fn a_step_is_one_line_of_the_protocols_length() {
    assert_eq!(step(json!("Reading\na  page")), ItemKind::TurnStep { text: Some("Reading a page".into()), told: None });
    let ItemKind::TurnStep { text: Some(long), .. } = step(json!("x".repeat(500))) else { panic!("a step") };
    assert_eq!(long.chars().count(), 80);
}

#[test]
fn a_step_that_is_no_text_is_other() {
    for bad in [json!(""), json!(7), json!({ "a": 1 })] { assert!(matches!(step(bad), ItemKind::Other { .. })); }
}

#[test]
fn an_answers_bubbles_come_as_they_are_written() {
    let i = engine::session_item(&fixture("reply_bubble")).expect("reply_bubble decodes");
    assert_eq!(i.kind, ItemKind::ReplyBubble { text: "Egg fried rice. It takes ten minutes and one pan.\n\n".into(), first: true, reply_to: None });
    let bubble = |v: Value| engine::session_item(&v).expect("an item").kind;
    let of = |text: Value, first: Value| bubble(json!({ "type": "reply_bubble", "seq": 4, "sessionId": "s1", "ts": 9, "text": text, "first": first }));
    // Its blank lines and marks are kept: the pieces joined are the answer.
    assert_eq!(of(json!("You need:\n\n- **Rice**\n\n"), json!(false)), ItemKind::ReplyBubble { text: "You need:\n\n- **Rice**\n\n".into(), first: false, reply_to: None });
    for (text, first) in [(json!(""), json!(true)), (json!(7), json!(true)), (json!("Rice"), Value::Null)] {
        assert!(matches!(of(text, first), ItemKind::Other { .. }));
    }
}
