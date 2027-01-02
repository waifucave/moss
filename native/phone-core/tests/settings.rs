//! The one settings list (`settings.list`, `settings.choices`, `settings.set`, `settings_changed`), typed once for
//! both phones. Bad input is dropped or refused before sending, never a panic; a secret entry never carries a value.

use std::future::Future;
use std::path::PathBuf;
use std::sync::Mutex;

use moss_phone_core::engine::{self, Caller, SettingBelongs, SettingChange, SettingValue};
use moss_phone_core::CoreError;
use serde_json::{json, Value};

fn fixture(name: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/protocol/generated/moss/fixtures").join(format!("{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

struct Mock {
    calls: Mutex<Vec<(String, Value)>>,
    reply: Value,
}

impl Mock {
    fn new(reply: Value) -> Self {
        Mock { calls: Mutex::new(Vec::new()), reply }
    }
    fn calls(&self) -> Vec<(String, Value)> {
        self.calls.lock().unwrap().clone()
    }
}

impl Caller for Mock {
    fn call_json(&self, method: &'static str, params: Value) -> impl Future<Output = Result<Value, CoreError>> + Send {
        self.calls.lock().unwrap().push((method.to_string(), params));
        let r = self.reply.clone();
        async move { Ok(r) }
    }
}

fn entry(id: &str, kind: &str) -> Value {
    json!({
        "id": id,
        "section": "appearance",
        "title": "Light or dark",
        "apps": ["moss", "moss-code"],
        "kind": kind,
        "value": "dark",
        "belongs": "computer",
        "change": "yes",
        "asOf": 1781270000000_i64
    })
}

#[test]
fn the_protocols_settings_changed_fixture_is_typed() {
    let (computer, ids) = engine::settings_change(&fixture("settings_changed")).expect("typed");
    assert_eq!(computer, "Studio");
    assert_eq!(ids, vec!["computer.level"]);
}

#[test]
fn settings_changed_allows_empty_ids_and_drops_bad_input() {
    let (computer, ids) = engine::settings_change(&json!({ "computer": "Studio", "ids": [] })).unwrap();
    assert_eq!(computer, "Studio");
    assert!(ids.is_empty());

    let (_, filtered) = engine::settings_change(&json!({ "computer": "Studio", "ids": ["ok", "", "bad\u{202E}id", 7] })).unwrap();
    assert_eq!(filtered, vec!["ok"]);

    assert!(engine::settings_change(&json!({ "computer": "", "ids": ["a"] })).is_none());
    assert!(engine::settings_change(&json!({ "computer": "Studio\u{202E}", "ids": ["a"] })).is_none());
    assert!(engine::settings_change(&json!({})).is_none());
}

#[test]
fn secret_entries_never_keep_a_value_and_unknown_changes_read_as_no() {
    let mut secret = entry("key:acme#0", "secret");
    secret["set"] = json!(true);
    secret["value"] = json!("should-never-surface");
    let decoded = engine::settings_entry(&secret).unwrap();
    assert_eq!(decoded.set, Some(true));
    assert_eq!(decoded.value, None, "a secret entry never carries a value");

    let mut weird_change = entry("x", "toggle");
    weird_change["change"] = json!("future-rule");
    assert_eq!(engine::settings_entry(&weird_change).unwrap().change, SettingChange::No);

    let unknown_kind = entry("future.1", "slider-v2");
    assert_eq!(engine::settings_entry(&unknown_kind).unwrap().kind, "slider-v2");

    let mut bot_entry = entry("bot:alpha.name", "text");
    bot_entry["belongs"] = json!({ "bot": "alpha" });
    assert_eq!(engine::settings_entry(&bot_entry).unwrap().belongs, SettingBelongs::Bot { id: "alpha".into() });
}

#[test]
fn hello_features_reads_the_engines_feature_list() {
    assert_eq!(engine::hello_features(&json!({ "features": ["unsaved-hold", "settings.list", "", "bad\u{202E}"] })), vec!["unsaved-hold", "settings.list"]);
    assert!(engine::hello_features(&json!({})).is_empty());
}

#[test]
fn hello_version_reads_the_environments_version() {
    assert_eq!(engine::hello_version(&json!({ "serverVersion": "0.125.0" })).as_deref(), Some("0.125.0"));
    for none in [json!({}), json!({ "serverVersion": "test" }), json!({ "serverVersion": "0.125" }), json!({ "serverVersion": 3 })] {
        assert_eq!(engine::hello_version(&none), None);
    }
}

#[tokio::test]
async fn settings_list_sends_params_and_decodes_environments() {
    let m = Mock::new(json!({
        "computers": [
            { "computer": "Studio", "device": "studio0000000001", "self": true, "online": true, "asOf": 100, "entries": [entry("ui.appearance", "choice")] },
            { "computer": "Laptop", "device": "laptop0000000002", "self": false, "online": false, "older": true, "asOf": 50, "entries": [] }
        ]
    }));
    let all = engine::settings_list(&m, None).await.unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!((all[0].computer.as_str(), all[0].is_self, all[0].online, all[0].older), ("Studio", true, true, false));
    assert_eq!((all[1].computer.as_str(), all[1].is_self, all[1].online, all[1].older), ("Laptop", false, false, true));

    let _ = engine::settings_list(&m, Some("Studio".into())).await.unwrap();
    assert_eq!(engine::settings_look(&m).await.unwrap().len(), 2);
    assert_eq!(
        m.calls(),
        vec![
            ("settings.list".to_string(), json!({})),
            ("settings.list".to_string(), json!({ "computer": "Studio" })),
            ("settings.list".to_string(), json!({ "look": true, "whole": true })),
        ]
    );
}

/// Another environment's list can hold more than the 512 entries one answer was once cut to.
#[tokio::test]
async fn a_long_settings_list_comes_whole() {
    let entries: Vec<_> = (0..700).map(|i| entry(&format!("plugin:test/p{i}.field"), "text")).collect();
    let m = Mock::new(json!({ "computers": [{ "computer": "Studio", "device": "studio0000000001", "self": false, "online": true, "entries": entries }] }));
    let all = engine::settings_look(&m).await.unwrap();
    assert_eq!(all[0].entries.len(), 700);
    assert_eq!(all[0].entries[699].id, "plugin:test/p699.field");
}

#[tokio::test]
async fn settings_choices_sends_params_and_decodes_options() {
    let m = Mock::new(json!({
        "choices": [
            { "value": "m1", "title": "Model 1" },
            { "value": "m2", "title": "Model 2", "confirm": true },
            { "value": null, "title": "Invalid" }
        ]
    }));
    let list = engine::settings_choices(&m, "Studio", "models").await.unwrap();
    assert_eq!(m.calls(), vec![("settings.choices".to_string(), json!({ "computer": "Studio", "list": "models" }))]);
    assert_eq!(list.choices.len(), 2);
    assert_eq!(list.choices[0].value, SettingValue::Text { value: "m1".into() });
    assert!(!list.choices[0].confirm);
    assert!(list.choices[1].confirm);
    assert!(!list.more);
}

#[tokio::test]
async fn a_reset_is_separate_from_a_voice_named_default() {
    for reset in [json!(true), json!(false), json!("yes")] {
        let m = Mock::new(json!({ "choices": [{ "value": "default", "title": "Recording" }], "reset": reset }));
        let list = engine::settings_choices(&m, "Studio", "plugin:moss/voice.voice@alpha").await.unwrap();
        let mut values = vec![SettingValue::Text { value: "default".into() }];
        if reset == json!(true) { values.insert(0, SettingValue::Null); }
        assert_eq!(list.choices.into_iter().map(|c| c.value).collect::<Vec<_>>(), values);
    }
}

#[tokio::test]
async fn a_list_that_is_not_complete_says_so() {
    for (said, more) in [(json!(true), true), (json!(false), false), (json!("yes"), false)] {
        let m = Mock::new(json!({ "choices": [{ "value": "clara", "title": "Clara" }], "more": said }));
        let list = engine::settings_choices(&m, "Studio", "plugin:moss/voice.voice@alpha").await.unwrap();
        assert_eq!((list.choices.len(), list.more), (1, more));
    }
}

#[tokio::test]
async fn settings_set_sends_confirmed_only_when_true_and_handles_null() {
    let m = Mock::new(json!({ "applied": true, "entry": entry("ui.appearance", "choice") }));
    let _ = engine::settings_set(&m, "Studio", "ui.appearance", SettingValue::Text { value: "dark".into() }, false).await.unwrap();
    let _ = engine::settings_set(&m, "Studio", "computer.level", SettingValue::Text { value: "automatic".into() }, true).await.unwrap();
    let _ = engine::settings_set(&m, "Studio", "key:acme#0", SettingValue::Null, false).await.unwrap();
    assert_eq!(
        m.calls(),
        vec![
            ("settings.set".to_string(), json!({ "computer": "Studio", "id": "ui.appearance", "value": "dark" })),
            ("settings.set".to_string(), json!({ "computer": "Studio", "id": "computer.level", "value": "automatic", "confirmed": true })),
            ("settings.set".to_string(), json!({ "computer": "Studio", "id": "key:acme#0", "value": null })),
        ]
    );
}

#[tokio::test]
async fn bad_params_are_refused_before_anything_is_sent() {
    let m = Mock::new(json!({ "applied": true, "entry": entry("a", "text") }));
    assert!(matches!(engine::settings_list(&m, Some("".into())).await, Err(CoreError::Invalid { .. })));
    assert!(matches!(engine::settings_choices(&m, "Studio", "").await, Err(CoreError::Invalid { .. })));
    assert!(matches!(engine::settings_set(&m, "Studio", "", SettingValue::Bool { value: true }, false).await, Err(CoreError::Invalid { .. })));
    assert!(matches!(engine::settings_set(&m, "Studio", "n", SettingValue::Number { value: f64::NAN }, false).await, Err(CoreError::Invalid { .. })));
    assert!(matches!(engine::settings_set(&m, "Studio", "t", SettingValue::Text { value: "x".repeat(9000) }, false).await, Err(CoreError::Invalid { .. })));
    assert!(m.calls().is_empty());
}
