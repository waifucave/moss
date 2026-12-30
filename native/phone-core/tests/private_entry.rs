use moss_phone_core::{
    engine::{self, Caller},
    CoreError,
};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};

const ID: &str = "dc17303e-9097-4657-b9b5-e428853bf249";

const FIELD: &str = "plugin:moss/github.token";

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
                if params.get("value") == Some(&Value::Null) {
                    assert!(engine::is_private(method, &params));
                    return Ok(json!({"saved":false}));
                }
                match params["value"].as_str().unwrap() {
                    "  sample  " => Ok(json!({"saved":true})),
                    "wrong-type" => Ok(json!({"saved":"true"})),
                    "echo-test" => Err(CoreError::refused("echo-test")),
                    _ => Ok(json!({"saved":false})),
                }
            }
            "secret.save" => {
                assert!(params["name"] == "calendar" && params["purpose"] == "Read the calendar" && params.as_object().unwrap().len() == 3);
                if params.get("value") == Some(&Value::Null) {
                    assert!(engine::is_private(method, &params));
                    return Ok(json!({"saved":false}));
                }
                match params["value"].as_str().unwrap() {
                    "echo-test" => Err(CoreError::refused("echo-test")),
                    "wrong-type" => Ok(json!({"saved":true})),
                    _ => Ok(json!({"secrets":[]})),
                }
            }
            "plugin.auth.signIn" => {
                assert!(params["id"] == "moss/model-anthropic" && params["index"] == 0 && params.as_object().unwrap().len() == 3);
                match params["key"].as_str().unwrap() {
                    "echo-test" => Err(CoreError::refused("echo-test")),
                    "sample" => Ok(json!({"state":"signed-in"})),
                    _ => Ok(json!({"state":"failed","reason":"no"})),
                }
            }
            "settings.set" => {
                assert!(params["computer"] == "Studio" && params["id"] == FIELD && params["secretOnly"] == true && params.as_object().unwrap().len() == 4);
                assert!(engine::is_private(method, &params));
                if params["value"] == "echo-test" {
                    return Err(CoreError::refused("echo-test"));
                }
                Ok(json!({"applied":true,"entry":{"id":FIELD,"section":"plugin:moss/github","title":"Token","apps":["moss"],"kind":"secret",
                    "set":!params["value"].is_null(),"belongs":"person","change":"yes","asOf":1}}))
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

#[tokio::test]
async fn a_saved_secret_and_a_provider_key_are_one_call_each_and_a_failure_repeats_nothing() {
    let link = OneShot(AtomicUsize::new(0));
    let save = |name: &'static str, purpose: &'static str, value: &str| engine::secret_save(&link, name, purpose, value.to_string());
    for (name, purpose, value) in [("a name", "Read", "sample"), ("", "Read", "sample"), ("calendar", " ", "sample"), ("calendar", "Read", "")] {
        assert!(save(name, purpose, value).await.is_err());
    }
    assert!(engine::provider_key(&link, "moss/model-anthropic", 0, "  ".into()).await.is_err());
    assert!(engine::provider_key(&link, "moss/model-anthropic", 32, "sample".into()).await.is_err());
    assert_eq!(link.0.load(Ordering::SeqCst), 0);
    save("calendar", "Read the calendar", "sample").await.unwrap();
    assert!(save("calendar", "Read the calendar", "wrong-type").await.is_err());
    assert!(engine::provider_key(&link, "moss/model-anthropic", 0, "sample".into()).await.unwrap());
    assert!(!engine::provider_key(&link, "moss/model-anthropic", 0, "refused".into()).await.unwrap());
    let errors = [
        format!("{:?}", save("calendar", "Read the calendar", "echo-test").await.unwrap_err()),
        format!("{:?}", engine::provider_key(&link, "moss/model-anthropic", 0, "echo-test".into()).await.unwrap_err()),
    ];
    assert!(errors.iter().all(|e| !e.contains("echo-test")));
    assert_eq!(link.0.load(Ordering::SeqCst), 6);
}

#[tokio::test]
async fn a_key_that_is_a_setting_is_one_private_call_and_a_failure_repeats_nothing() {
    let link = OneShot(AtomicUsize::new(0));
    let fill = |value: Option<&str>| engine::settings_secret(&link, "Studio", FIELD, value.map(str::to_string));
    assert!(fill(Some(" ")).await.is_err());
    assert!(engine::settings_secret(&link, "Studio", FIELD, Some("x".repeat(8193))).await.is_err());
    assert_eq!(link.0.load(Ordering::SeqCst), 0);
    let kept = fill(Some("sample")).await.unwrap();
    assert!(kept.set == Some(true) && !format!("{kept:?}").contains("sample"));
    assert_eq!(fill(None).await.unwrap().set, Some(false));
    assert!(!format!("{:?}", fill(Some("echo-test")).await.unwrap_err()).contains("echo-test"));
    assert_eq!(link.0.load(Ordering::SeqCst), 3);
    // A plain setting stays a plain call.
    assert!(!engine::is_private("settings.set", &json!({"computer":"Studio","id":"ui.appearance","value":"dark"})));
}

#[tokio::test]
async fn not_now_is_one_private_null_submission() {
    let c = OneShot(AtomicUsize::new(0));
    assert!(engine::secret_refuse(&c, "").await.is_err());
    assert!(engine::secret_refuse(&c, ID).await.unwrap());
    assert_eq!(c.0.load(Ordering::SeqCst), 1);
}

#[test]
fn only_a_core_note_with_a_key_name_is_a_receipt() {
    let note = |kind: &str, name: &str| engine::session_item(&json!({
        "type":"note", "seq":1, "sessionId":"s_alpha", "ts":1234,
        "from":{"kind":kind}, "label":"Saved secret", "text":name
    })).unwrap().kind;
    assert_eq!(note("core", "API_KEY"), engine::ItemKind::SavedSecret { name: "API_KEY".into() });
    for (kind, name) in [("plugin", "API_KEY"), ("core", "two words")] {
        assert!(matches!(note(kind, name), engine::ItemKind::Note { .. }));
    }
}
