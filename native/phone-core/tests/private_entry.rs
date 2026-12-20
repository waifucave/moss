use moss_phone_core::{
    engine::{self, Caller},
    CoreError,
};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};

const ID: &str = "dc17303e-9097-4657-b9b5-e428853bf249";

fn row() -> Value {
    json!({"request":ID,"bot":"alpha","name":"Example key","purpose":"Read a forecast","replacing":false})
}

#[test]
fn private_cards_are_bounded_metadata_with_unique_requests() {
    let mut valid = row();
    valid["value"] = json!("never-return-this");
    let rows = engine::secret_pending_of(&json!({"prompts":[valid]})).unwrap();
    assert_eq!(rows.len(), 1);
    assert!(!format!("{rows:?}").contains("never-return-this"));
    for (field, bad) in [
        ("request", json!("not-a-uuid")),
        ("bot", json!("../bad")),
        ("name", json!("a".repeat(97))),
        ("purpose", json!("🌿".repeat(251))),
        ("replacing", json!(1)),
    ] {
        let mut malformed = row();
        malformed[field] = bad;
        assert!(engine::secret_pending_of(&json!({"prompts":[malformed]}))
            .unwrap()
            .is_empty());
    }
    assert!(engine::secret_pending_of(&json!({"prompts":[row(),row()]})).is_err());
    assert!(engine::secret_pending_of(&json!({"prompts":false})).is_err());
}

struct OneShot(AtomicUsize);
impl Caller for OneShot {
    async fn call_json(&self, method: &'static str, params: Value) -> Result<Value, CoreError> {
        self.0.fetch_add(1, Ordering::SeqCst);
        match method {
            "secret.pending" => {
                assert_eq!(params, json!({}));
                Ok(json!({"prompts":[row()]}))
            }
            "secret.submit" => {
                assert!(params["request"] == ID && params.as_object().unwrap().len() == 2);
                match params["value"].as_str().unwrap() {
                    "  sample  " => Ok(json!({"saved":true})),
                    "wrong-type" => Ok(json!({"saved":"true"})),
                    "echo-test" => Err(CoreError::refused("echo-test")),
                    _ => Ok(json!({"saved":false})),
                }
            }
            _ => panic!("unexpected method"),
        }
    }
}

#[tokio::test]
async fn submit_is_one_call_and_returns_only_a_boolean_or_fixed_error() {
    let link = OneShot(AtomicUsize::new(0));
    assert_eq!(engine::secret_pending(&link).await.unwrap()[0].request, ID);
    for value in [String::new(), "🌿".repeat(4097)] {
        assert!(engine::secret_submit(&link, ID, value).await.is_err());
    }
    assert!(engine::secret_submit(&link, "bad", "sample".into())
        .await
        .is_err());
    assert_eq!(link.0.load(Ordering::SeqCst), 1);
    assert!(engine::secret_submit(&link, ID, "  sample  ".into())
        .await
        .unwrap());
    assert!(!engine::secret_submit(&link, ID, "🌿".repeat(4096))
        .await
        .unwrap());
    assert!(engine::secret_submit(&link, ID, "wrong-type".into())
        .await
        .is_err());
    let error = engine::secret_submit(&link, ID, "echo-test".into())
        .await
        .unwrap_err();
    assert!(!format!("{error:?}").contains("echo-test"));
    assert_eq!(link.0.load(Ordering::SeqCst), 5);
}
