//! What a bot is doing right now (`turn_step`), typed once for both phones: one line of the engine's words, or none once it
//! answered. Bad input is `Other`, never a panic.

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
    assert_eq!(i.kind, ItemKind::TurnStep { text: Some("Listing OpenCode's models".into()) });
}

#[test]
fn an_answered_turn_has_no_step() {
    assert_eq!(step(Value::Null), ItemKind::TurnStep { text: None });
}

#[test]
fn a_step_is_one_line_of_the_protocols_length() {
    assert_eq!(step(json!("Reading\na  page")), ItemKind::TurnStep { text: Some("Reading a page".into()) });
    let ItemKind::TurnStep { text: Some(long) } = step(json!("x".repeat(500))) else { panic!("a step") };
    assert_eq!(long.chars().count(), 80);
}

#[test]
fn a_step_that_is_no_text_is_other() {
    for bad in [json!(""), json!(7), json!({ "a": 1 })] { assert!(matches!(step(bad), ItemKind::Other { .. })); }
}
