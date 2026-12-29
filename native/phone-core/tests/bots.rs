//! Making a bot from the phone (`bot.create`): the engine's own method and params.

use std::future::Future;
use std::sync::Mutex;

use moss_phone_core::engine::{self, Caller};
use moss_phone_core::CoreError;
use serde_json::{json, Value};

struct Mock(Mutex<Vec<(String, Value)>>);

impl Caller for Mock {
    fn call_json(&self, method: &'static str, params: Value) -> impl Future<Output = Result<Value, CoreError>> + Send {
        self.0.lock().unwrap().push((method.to_string(), params));
        async move { Ok(json!({ "bot": { "id": "cook", "name": "Cook", "madeBy": { "kind": "user" }, "createdAt": 1, "mainSession": "b_cook", "instructionsBytes": 0 } })) }
    }
}

#[tokio::test]
async fn what_the_bot_should_do_goes_with_its_make_and_blank_words_are_not_sent() {
    let m = Mock(Mutex::new(Vec::new()));
    engine::create_bot(&m, "Cook", None, Some("Plan our meals.".into())).await.unwrap();
    engine::create_bot(&m, "Cook", Some("acme/large".into()), Some(" \n".into())).await.unwrap();
    engine::create_bot(&m, "Cook", None, None).await.unwrap();
    assert_eq!(*m.0.lock().unwrap(), vec![
        ("bot.create".to_string(), json!({ "name": "Cook", "instructions": "Plan our meals." })),
        ("bot.create".to_string(), json!({ "name": "Cook", "model": "acme/large" })),
        ("bot.create".to_string(), json!({ "name": "Cook" })),
    ]);
}

#[test]
fn a_changed_trigger_has_the_time_its_plugin_takes_to_look() {
    let edit = |patch: Value| json!({ "bot": "alpha", "id": "r_1", "patch": patch });
    let trigger = edit(json!({ "trigger": { "type": "slack", "fields": { "words": "parcel" } } }));
    assert_eq!(engine::patience_ms("routine.edit", &trigger, 30_000), 130_000);
    assert_eq!(engine::patience_ms("routine.edit", &trigger, 0), 0);
    assert_eq!(engine::patience_ms("routine.edit", &edit(json!({ "name": "Anna" })), 30_000), 30_000);
    assert_eq!(engine::patience_ms("routine.get", &trigger, 30_000), 30_000);
    // A save may wait for the person's answer to a card.
    assert_eq!(engine::patience_ms("session.saveFile", &json!({ "id": "s_1", "path": "a.txt", "data": "" }), 30_000), 630_000);
    assert_eq!(engine::patience_ms("session.saveFile", &json!({}), 0), 0);
    assert_eq!(engine::patience_ms("session.files", &json!({}), 30_000), 30_000);
    // One that is made has it too; one that a time starts asks nobody.
    let made = json!({ "bot": "alpha", "name": "Mail", "instructions": "Tell me.", "trigger": { "type": "gmail", "fields": {} } });
    assert_eq!(engine::patience_ms("routine.create", &made, 30_000), 130_000);
    assert_eq!(engine::patience_ms("routine.create", &made, 0), 0);
    assert_eq!(engine::patience_ms("routine.create", &json!({ "bot": "alpha", "name": "Mail", "instructions": "Tell me.", "schedule": "0 9 * * *" }), 30_000), 30_000);
}
