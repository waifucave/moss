//! The approval-level call: its params, and what it answers while the engine's call for it is not known yet.

use std::future::Future;
use std::sync::Mutex;

use moss_phone_core::engine::{self, Caller};
use moss_phone_core::CoreError;
use serde_json::{json, Value};

/// Remembers every call; answers `{}`.
struct Mock {
    calls: Mutex<Vec<String>>,
}

impl Caller for Mock {
    fn call_json(&self, method: &'static str, _params: Value) -> impl Future<Output = Result<Value, CoreError>> + Send {
        self.calls.lock().unwrap().push(method.to_string());
        async { Ok(json!({})) }
    }
}

#[test]
fn only_fully_automatic_carries_confirmed_and_only_once_confirmed() {
    assert_eq!(engine::policy_params("s1", "bypass", true), json!({ "id": "s1", "policy": "bypass", "confirmed": true }));
    assert_eq!(engine::policy_params("s1", "bypass", false), json!({ "id": "s1", "policy": "bypass" }));
    assert_eq!(engine::policy_params("s1", "accept-edits", true), json!({ "id": "s1", "policy": "accept-edits" }));
}

#[tokio::test]
async fn without_the_engines_call_it_answers_as_an_older_engine_and_sends_nothing() {
    let m = Mock { calls: Mutex::new(Vec::new()) };
    match engine::set_session_policy(&m, "s1", "ask", false).await {
        Err(CoreError::Rpc { code, .. }) => assert_eq!(code, -32601),
        other => panic!("expected the older-engine answer, got {other:?}"),
    }
    assert!(m.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn fully_automatic_is_refused_before_anything_without_the_confirmation() {
    let m = Mock { calls: Mutex::new(Vec::new()) };
    assert!(matches!(engine::set_session_policy(&m, "s1", "bypass", false).await, Err(CoreError::Invalid { .. })));
    assert!(m.calls.lock().unwrap().is_empty());
}
