//! The engine's notices (`notices.list`, `notices.seen`, `notices.dismiss`, `notice_changed`), typed once for both
//! phones. Bad input is dropped, never a panic; the calls send the engine's own method and params.

use std::future::Future;
use std::path::PathBuf;
use std::sync::Mutex;

use moss_phone_core::engine::{self, Caller, Notice};
use moss_phone_core::CoreError;
use serde_json::{json, Value};

fn fixture(name: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/protocol/generated/moss/fixtures").join(format!("{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

/// Answers every call with `reply` and remembers what was asked.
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

fn one(id: &str) -> Value {
    json!({ "id": id, "kind": "two-relays", "text": "Two relays are on.", "first": 10, "at": 20, "count": 1, "seen": false })
}

#[test]
fn the_protocols_notice_changed_fixture_is_typed() {
    let (notices, gone) = engine::notice_change(&fixture("notice_changed")).expect("typed");
    assert!(!gone);
    assert_eq!(notices.len(), 1);
    let n = &notices[0];
    assert_eq!((n.id.as_str(), n.kind.as_str(), n.count, n.seen, n.first, n.at), ("n-1", "two-relays", 1, false, 1781270000000, 1781270000000));
    assert_eq!(n.text, "Two relays are on, so MOSS keeps no mail for your computers that are off. Turn one off.");
    assert_eq!((n.names.clone(), n.more), (None, None));
}

#[test]
fn what_a_bot_cant_say_itself_has_its_kind_and_its_sentence_and_an_unknown_kind_is_a_plain_notice() {
    let mut v = one("a");
    assert_eq!((engine::notice(&v).unwrap().warning, engine::notice(&v).unwrap().said), (None, None));
    v["said"] = json!("Your bots start nothing on their own.");
    for (name, kind) in [("plan", Some(engine::WarningKind::Plan)), ("model_ended", Some(engine::WarningKind::ModelEnded)), ("another", None)] {
        v["warning"] = json!(name);
        let n = engine::notice(&v).unwrap();
        assert_eq!((n.warning, n.said.as_deref()), (kind, Some("Your bots start nothing on their own.")));
    }
}

#[test]
fn the_words_come_with_their_keys_and_the_names_in_them_and_one_of_another_shape_is_left_out() {
    let mut v = one("a");
    assert_eq!((engine::notice(&v).unwrap().told, engine::notice(&v).unwrap().told_said), (None, None));
    v["told"] = json!({ "text": { "key": "notice.planTitle", "names": { "percent": "95", "plan": "Claude" } }, "said": { "key": "notice.planSaid" } });
    let n = engine::notice(&v).unwrap();
    let told = n.told.unwrap();
    assert_eq!(told.key, "notice.planTitle");
    assert_eq!(told.names.iter().map(|x| (x.name.as_str(), x.value.as_str())).collect::<Vec<_>>(), [("percent", "95"), ("plan", "Claude")]);
    assert_eq!(n.told_said, Some(engine::Told { key: "notice.planSaid".into(), names: vec![] }));
    v["told"] = json!({ "text": { "key": 5 }, "said": "x" });
    assert_eq!((engine::notice(&v).unwrap().told, engine::notice(&v).unwrap().told_said), (None, None));
}

#[test]
fn gone_is_read_and_defaults_to_false() {
    let (_, gone) = engine::notice_change(&json!({ "type": "notice_changed", "gone": true, "notices": [one("a")] })).unwrap();
    assert!(gone);
    let (_, gone) = engine::notice_change(&json!({ "notices": [one("a")] })).unwrap();
    assert!(!gone);
}

#[test]
fn where_names_are_quoted_cut_in_the_middle_and_joined() {
    let long = format!("{}{}", "a".repeat(30), "z".repeat(30));
    let mut v = one("a");
    v["where"] = json!({ "computer": "Studio", "folder": long, "file": "say \"hi\"\n\tnow", "bot": "Pip" });
    let n: Notice = engine::notice(&v).unwrap();
    // 40 characters: the first 20, an ellipsis, the last 19.
    let cut = format!("\"{}\u{2026}{}\"", "a".repeat(20), "z".repeat(19));
    assert_eq!(n.names.unwrap(), format!("\"Studio\" \u{b7} {cut} \u{b7} \"say \\\"hi\\\" now\" \u{b7} \"Pip\""));
}

#[test]
fn a_name_of_hidden_characters_is_drawn_as_an_escape_and_empty_names_are_left_out() {
    let mut v = one("a");
    v["where"] = json!({ "computer": "", "bot": "a\u{202E}b" });
    let n = engine::notice(&v).unwrap();
    assert_eq!(n.names.unwrap(), "\"aU+202Eb\"");
    let mut v = one("b");
    v["where"] = json!({ "computer": "" });
    assert_eq!(engine::notice(&v).unwrap().names, None);
}

#[test]
fn count_more_and_seen_are_read_with_safe_defaults() {
    let mut v = one("a");
    v["count"] = json!(3);
    v["more"] = json!(2);
    v["seen"] = json!(true);
    let n = engine::notice(&v).unwrap();
    assert_eq!((n.count, n.more, n.seen), (3, Some(2), true));
    let mut v = one("b");
    v["count"] = json!(0);
    v["more"] = json!(0);
    v["seen"] = json!("yes");
    let n = engine::notice(&v).unwrap();
    assert_eq!((n.count, n.more, n.seen), (1, None, false));
}

#[test]
fn a_text_is_capped_at_400_and_shown_plainly() {
    let mut v = one("a");
    v["text"] = json!("x".repeat(900));
    assert_eq!(engine::notice(&v).unwrap().text.chars().count(), 400);
    v["text"] = json!("a\u{202E}b");
    assert!(!engine::notice(&v).unwrap().text.contains('\u{202E}'));
}

#[test]
fn bad_input_is_dropped() {
    let mut no_text = one("a");
    no_text["text"] = json!("   ");
    let mut no_id = one("a");
    no_id["id"] = json!("");
    let mut long_id = one("a");
    long_id["id"] = json!("i".repeat(65));
    let mut bad_kind = one("a");
    bad_kind["kind"] = json!(7);
    let mut no_time = one("a");
    no_time.as_object_mut().unwrap().remove("at");
    for bad in [no_text, no_id, long_id, bad_kind, no_time, json!(null), json!("x"), json!([1])] {
        assert!(engine::notice(&bad).is_none(), "{bad}");
    }
    // One bad notice among good ones: the good ones stay; none usable: no event.
    let (n, _) = engine::notice_change(&json!({ "notices": [one("a"), json!({ "id": 3 }), one("b")], "gone": false })).unwrap();
    assert_eq!(n.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
    for bad in [json!({}), json!({ "notices": "x" }), json!({ "notices": [] }), json!({ "notices": [{ "id": 3 }] }), json!(null)] {
        assert!(engine::notice_change(&bad).is_none(), "{bad}");
    }
}

#[test]
fn a_list_is_at_most_200_and_an_id_is_kept_once() {
    let many: Vec<Value> = (0..300).map(|i| one(&format!("n{i}"))).collect();
    assert_eq!(engine::notices_of(Some(&Value::Array(many))).len(), 200);
    let twice = json!([one("a"), one("a"), one("b")]);
    assert_eq!(engine::notices_of(Some(&twice)).len(), 2);
}

#[tokio::test]
async fn the_list_is_asked_for_and_parsed() {
    let mut seen = one("b");
    seen["seen"] = json!(true);
    let m = Mock::new(json!({ "notices": [one("a"), seen, { "nope": 1 }], "unseen": 99 }));
    let l = engine::notices(&m).await.unwrap();
    assert_eq!(m.calls(), vec![("notices.list".to_string(), json!({}))]);
    assert_eq!(l.notices.len(), 2);
    assert_eq!(l.unseen, 1, "counted over the notices read");
    let r = engine::notices(&Mock::new(json!("x"))).await;
    assert!(matches!(r, Err(CoreError::Protocol { .. })), "a list that isn't an object is a protocol error");
}

#[tokio::test]
async fn seen_and_dismiss_send_the_engines_methods_and_params() {
    let m = Mock::new(json!({ "changed": 1 }));
    assert_eq!(engine::notices_seen(&m, Some("n-1".into())).await.unwrap(), 1);
    assert_eq!(engine::notices_seen(&m, None).await.unwrap(), 1);
    assert_eq!(engine::notices_dismiss(&m, Some("n-2".into())).await.unwrap(), 1);
    assert_eq!(engine::notices_dismiss(&m, None).await.unwrap(), 1);
    assert_eq!(
        m.calls(),
        vec![
            ("notices.seen".to_string(), json!({ "id": "n-1" })),
            ("notices.seen".to_string(), json!({})),
            ("notices.dismiss".to_string(), json!({ "id": "n-2" })),
            ("notices.dismiss".to_string(), json!({})),
        ]
    );
}

#[tokio::test]
async fn a_bad_id_is_refused_before_anything_is_sent() {
    let m = Mock::new(json!({ "changed": 1 }));
    for bad in ["", &"i".repeat(65), "a\u{202E}b"] {
        assert!(matches!(engine::notices_seen(&m, Some(bad.to_string())).await, Err(CoreError::Invalid { .. })));
        assert!(matches!(engine::notices_dismiss(&m, Some(bad.to_string())).await, Err(CoreError::Invalid { .. })));
    }
    assert!(m.calls().is_empty());
    // A changed count that isn't a number reads as 0.
    assert_eq!(engine::notices_seen(&Mock::new(json!({ "changed": "x" })), None).await.unwrap(), 0);
}
