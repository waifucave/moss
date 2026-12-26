//! The approval-level call (`session.setLevel`): its params and what it answers.

use std::future::Future;
use std::sync::Mutex;

use moss_phone_core::engine::{self, Caller};
use moss_phone_core::CoreError;
use serde_json::{json, Value};

/// Remembers every call; answers `reply`, or -32601 when `reply` is `None` (an engine without the method).
struct Mock {
    calls: Mutex<Vec<(String, Value)>>,
    reply: Option<Value>,
}

impl Caller for Mock {
    fn call_json(&self, method: &'static str, params: Value) -> impl Future<Output = Result<Value, CoreError>> + Send {
        self.calls.lock().unwrap().push((method.to_string(), params));
        let r = self.reply.clone();
        async move { r.ok_or(CoreError::Rpc { code: -32601, computers_words: "method not found".into(), data_json: None }) }
    }
}

#[test]
fn only_automatic_carries_confirmed_and_only_once_confirmed() {
    assert_eq!(engine::level_params("s1", "automatic", true), json!({ "id": "s1", "level": "automatic", "confirmed": true }));
    assert_eq!(engine::level_params("s1", "automatic", false), json!({ "id": "s1", "level": "automatic" }));
    assert_eq!(engine::level_params("s1", "accept-edits", true), json!({ "id": "s1", "level": "accept-edits" }));
}

#[tokio::test]
async fn the_engines_answer_says_when_it_applies() {
    let now = Mock { calls: Mutex::new(Vec::new()), reply: Some(json!({ "ok": true, "applies": "now" })) };
    assert!(!engine::set_session_level(&now, "s1", "ask", false).await.unwrap().applies_when_turn_ends);
    assert_eq!(now.calls.lock().unwrap()[0].0, "session.setLevel");
    let later = Mock { calls: Mutex::new(Vec::new()), reply: Some(json!({ "ok": true, "applies": "at-turn-end" })) };
    assert!(engine::set_session_level(&later, "s1", "automatic", true).await.unwrap().applies_when_turn_ends);
    assert_eq!(later.calls.lock().unwrap()[0].1, json!({ "id": "s1", "level": "automatic", "confirmed": true }));
}

#[tokio::test]
async fn an_engine_without_the_method_answers_32601() {
    let m = Mock { calls: Mutex::new(Vec::new()), reply: None };
    match engine::set_session_level(&m, "s1", "ask", false).await {
        Err(CoreError::Rpc { code, .. }) => assert_eq!(code, -32601),
        other => panic!("expected -32601, got {other:?}"),
    }
}

#[tokio::test]
async fn automatic_without_the_confirmation_and_an_unknown_level_are_refused_before_anything_is_sent() {
    let m = Mock { calls: Mutex::new(Vec::new()), reply: Some(json!({})) };
    assert!(matches!(engine::set_session_level(&m, "s1", "automatic", false).await, Err(CoreError::Invalid { .. })));
    assert!(matches!(engine::set_session_level(&m, "s1", "bypass", true).await, Err(CoreError::Invalid { .. })));
    assert!(m.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn plan_goes_as_read_only_with_its_mark_and_what_it_goes_on_with_is_confirmed_when_automatic() {
    let m = Mock { calls: Mutex::new(Vec::new()), reply: Some(json!({ "ok": true, "applies": "now" })) };
    engine::set_session_level(&m, "s1", "plan", false).await.unwrap();
    engine::set_session_level(&m, "s1", "plan:ask", false).await.unwrap();
    for (level, confirmed) in [("plan:automatic", false), ("plan:plan", true), ("plan:", true), ("planned", true)] {
        assert!(matches!(engine::set_session_level(&m, "s1", level, confirmed).await, Err(CoreError::Invalid { .. })), "{level}");
    }
    engine::set_session_level(&m, "s1", "plan:automatic", true).await.unwrap();
    let said: Vec<Value> = m.calls.lock().unwrap().iter().map(|c| c.1.clone()).collect();
    assert_eq!(said, vec![
        json!({ "id": "s1", "level": "read-only", "planning": {} }),
        json!({ "id": "s1", "level": "read-only", "planning": { "then": "ask" } }),
        json!({ "id": "s1", "level": "read-only", "planning": { "then": "automatic" }, "confirmed": true }),
    ]);
}
