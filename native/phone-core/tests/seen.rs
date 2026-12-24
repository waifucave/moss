//! How far the person has seen a coding session (`session.read` with `upTo`): what is sent.

use std::future::Future;
use std::sync::Mutex;

use moss_phone_core::engine::{self, Caller};
use moss_phone_core::CoreError;
use serde_json::{json, Value};

struct Mock(Mutex<Vec<(String, Value)>>);

impl Caller for Mock {
    fn call_json(&self, method: &'static str, params: Value) -> impl Future<Output = Result<Value, CoreError>> + Send {
        self.0.lock().unwrap().push((method.to_string(), params));
        async { Ok(json!({ "ok": true })) }
    }
}

#[tokio::test]
async fn what_was_seen_is_said_by_its_place_in_the_log() {
    let m = Mock(Mutex::new(Vec::new()));
    engine::session_seen(&m, "c_one", 19).await.unwrap();
    assert_eq!(*m.0.lock().unwrap(), [("session.read".to_string(), json!({ "id": "c_one", "upTo": 19 }))]);
    assert!(matches!(engine::session_seen(&m, "c_one", -1).await, Err(CoreError::Invalid { .. })));
    assert_eq!(m.0.lock().unwrap().len(), 1);
}
