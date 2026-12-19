//! A reasoning block of a coding session (`thinking_delta` while it streams, `thinking_block` when it closes), typed once
//! for both phones: one row per block, keyed by its block id, titled by the engine (the phone never reads the text for a
//! title). A live delta's text is never kept (the closing block brings it whole); bad input is `Other`, never a panic.

use std::path::PathBuf;

use moss_phone_core::engine::{self, ItemKind};
use serde_json::{json, Value};

fn fixture(name: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/protocol/generated/fixtures").join(format!("{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

fn kind(v: Value) -> ItemKind {
    engine::session_item(&v).expect("an item").kind
}

fn block(extra: Value) -> Value {
    let mut v = json!({ "type": "thinking_block", "sessionId": "s_1", "seq": 7, "ts": 9, "blockId": "acp-th-1", "kind": "summary", "text": "Let me read the files." });
    for (k, x) in extra.as_object().unwrap() { v[k] = x.clone(); }
    v
}

#[test]
fn the_protocols_thinking_block_fixture_is_one_done_row_with_its_text() {
    let i = engine::session_item(&fixture("thinking_block")).expect("thinking_block decodes");
    assert_eq!(
        i.kind,
        ItemKind::Thinking {
            block_id: "rb_1".into(),
            live: false,
            title: Some("Planning the migration".into()),
            text: "**Planning the migration**\n\nI need to read the schema first.\n\n**Checking the tests**\n\nThe suite pins the count.".into(),
            hidden: false,
            truncated: false,
            duration_ms: Some(4200),
        }
    );
}

#[test]
fn the_protocols_thinking_delta_fixture_is_the_live_row_with_its_title_and_no_text() {
    let ItemKind::Thinking { block_id, live, title, text, hidden, duration_ms, .. } = kind(fixture("thinking_delta")) else { panic!("a thinking row") };
    assert_eq!((block_id.as_str(), live, title.as_deref(), text.as_str(), hidden, duration_ms), ("rb_2", true, Some("Reading the schema before changing it."), "", false, None));
}

#[test]
fn a_start_with_no_title_yet_is_a_live_row_with_none() {
    let ItemKind::Thinking { live, title, .. } = kind(json!({ "type": "thinking_delta", "sessionId": "s_1", "seq": 3, "ts": 1, "blockId": "b1", "kind": "summary", "phase": "start" })) else { panic!("a thinking row") };
    assert!(live);
    assert_eq!(title, None);
}

#[test]
fn a_hidden_block_says_so_and_carries_no_text() {
    let ItemKind::Thinking { hidden, text, title, .. } = kind(block(json!({ "kind": "hidden", "text": "" }))) else { panic!("a thinking row") };
    assert!(hidden);
    assert_eq!((text.as_str(), title), ("", None));
}

#[test]
fn truncated_and_duration_are_read_and_a_bad_duration_is_none() {
    let ItemKind::Thinking { truncated, duration_ms, .. } = kind(block(json!({ "truncated": true, "durationMs": 12_000 }))) else { panic!("a thinking row") };
    assert_eq!((truncated, duration_ms), (true, Some(12_000)));
    let ItemKind::Thinking { duration_ms, .. } = kind(block(json!({ "durationMs": -5 }))) else { panic!("a thinking row") };
    assert_eq!(duration_ms, None);
    let ItemKind::Thinking { duration_ms, .. } = kind(block(json!({ "durationMs": "4s" }))) else { panic!("a thinking row") };
    assert_eq!(duration_ms, None);
}

#[test]
fn title_and_text_are_held_to_the_protocols_sizes_and_shown_plainly() {
    let ItemKind::Thinking { title, text, .. } = kind(block(json!({ "title": "t".repeat(500), "text": "x".repeat(30_000) }))) else { panic!("a thinking row") };
    assert_eq!(title.unwrap().chars().count(), 200);
    assert_eq!(text.chars().count(), 20_000);
    // A title is one line; a hidden character is drawn as its escape, in the title and in the text.
    let ItemKind::Thinking { title, text, .. } = kind(block(json!({ "title": "Reading\n the\u{202E} files", "text": "a\u{202E}b\nc" }))) else { panic!("a thinking row") };
    assert_eq!(title.as_deref(), Some("Reading theU+202E files"));
    assert_eq!(text, "aU+202Eb\nc");
    // A blank title is none.
    let ItemKind::Thinking { title, .. } = kind(block(json!({ "title": "   " }))) else { panic!("a thinking row") };
    assert_eq!(title, None);
}

#[test]
fn a_block_with_no_usable_id_is_other_never_a_row() {
    for id in [json!(""), json!("b".repeat(257)), json!("a\u{202E}b"), json!(7), Value::Null] {
        let mut v = block(json!({}));
        v["blockId"] = id.clone();
        assert!(matches!(kind(v), ItemKind::Other { .. }), "{id}");
    }
    let mut d = fixture("thinking_delta");
    d.as_object_mut().unwrap().remove("blockId");
    assert!(matches!(kind(d), ItemKind::Other { .. }));
}

#[test]
fn a_block_with_no_text_field_still_decodes_with_none() {
    let mut v = block(json!({ "title": "Reading the files" }));
    v.as_object_mut().unwrap().remove("text");
    let ItemKind::Thinking { text, title, .. } = kind(v) else { panic!("a thinking row") };
    assert_eq!((text.as_str(), title.as_deref()), ("", Some("Reading the files")));
}
