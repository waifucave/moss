//! The password of an unlock card: sealed to the environment it opens, sent once, and in no error. The sealed fixture is opened by the engine's own row
//! (packages/core/test/approvals/unlock-sealed.test.ts).
use std::sync::Mutex;

use moss_phone_core::engine::Caller;
use moss_phone_core::error::CoreError;
use moss_phone_core::unlock::{about, enter, seal, UnlockAbout};
use serde_json::{json, Value};

const FIXTURE: &str = include_str!("fixtures/unlock-sealed.json");
const PASSWORD: &str = "made up for a test";

fn bytes(v: &Value) -> [u8; 32] {
    let s = v.as_str().unwrap();
    std::array::from_fn(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap())
}

#[test]
fn it_seals_what_the_engine_opens() {
    let f: Value = serde_json::from_str(FIXTURE).unwrap();
    let sealed = seal(&bytes(&f["to"]), &bytes(&f["ephemeral"]), f["ask"].as_str().unwrap().as_bytes(), f["password"].as_str().unwrap().as_bytes()).unwrap();
    assert_eq!(sealed, f["sealed"].as_str().unwrap());
    assert!(seal(&[0; 32], &[7; 32], b"", b"x").is_none());
}

struct Engine(Mutex<Vec<(String, Value)>>, Value);
impl Caller for Engine {
    async fn call_json(&self, method: &str, params: Value) -> Result<Value, CoreError> {
        self.0.lock().unwrap().push((method.into(), params.clone()));
        if self.1.is_null() { return Err(CoreError::refused(params.to_string())); }
        Ok(self.1.clone())
    }
}

fn delta() -> UnlockAbout {
    let f: Value = serde_json::from_str(FIXTURE).unwrap();
    UnlockAbout { computer: "Delta".into(), field: true, kept: false, ask: f["ask"].as_str().unwrap().into(), key: f["key"].as_str().unwrap().into() }
}

#[tokio::test]
async fn what_the_card_needs_is_read_and_a_broken_answer_is_none() {
    let d = delta();
    let whole = json!({ "card": { "computer": "Delta", "field": true, "ask": d.ask, "key": d.key } });
    assert_eq!(about(&Engine(Mutex::default(), whole.clone()), "card_1").await.unwrap(), Some(d));
    let mut kept = whole.clone();
    kept["card"]["kept"] = json!(true);
    assert!(about(&Engine(Mutex::default(), kept), "card_1").await.unwrap().unwrap().kept);
    assert_eq!(about(&Engine(Mutex::default(), json!({ "card": null })), "card_1").await.unwrap(), None);
    for (k, v) in [("ask", json!("short")), ("key", json!("AAAA")), ("field", json!("yes"))] {
        let mut broken = whole.clone();
        broken["card"][k] = v;
        assert_eq!(about(&Engine(Mutex::default(), broken), "card_1").await.unwrap(), None);
    }
}

#[tokio::test]
async fn the_password_goes_sealed_once_and_the_card_hears_why_it_wasnt_taken() {
    let link = Engine(Mutex::default(), json!({ "ok": false, "say": "That isn't Delta's password. Nothing was typed." }));
    let r = enter(&link, "card_1", &delta(), PASSWORD.into(), true).await.unwrap();
    assert_eq!((r.ok, r.say.as_deref()), (false, Some("That isn't Delta's password. Nothing was typed.")));
    let calls = link.0.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!((calls[0].0.as_str(), &calls[0].1["card"], &calls[0].1["keep"]), ("unlock.enter", &json!("card_1"), &json!(true)));
    assert!(calls[0].1.get("password").is_none() && !calls[0].1.to_string().contains(PASSWORD));
}

#[tokio::test]
async fn an_empty_or_overlong_one_is_never_sent_and_a_failure_says_a_fixed_line() {
    let link = Engine(Mutex::default(), Value::Null);
    for p in [String::new(), "x".repeat(1025)] {
        assert!(enter(&link, "card_1", &delta(), p, true).await.is_err());
    }
    assert!(link.0.lock().unwrap().is_empty());
    let e = enter(&link, "card_1", &delta(), PASSWORD.into(), true).await.unwrap_err();
    assert!(format!("{e:?}").contains("private entry not confirmed"));
}
