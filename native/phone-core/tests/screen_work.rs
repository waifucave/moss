//! A computer in use (`screen.works`, `screen.work`, `screen_work_changed`), as the phone reads it.
use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine};
use moss_phone_core::engine::{self, Caller, ScreenTaken, ScreenWorkOn, ScreenWorker};
use moss_phone_core::CoreError;
use serde_json::{json, Value};

/// An environment that answers with `0`, and what it was asked.
struct Answers(Value, Mutex<Vec<(&'static str, Value)>>);
impl Caller for Answers {
    async fn call_json(&self, method: &'static str, params: Value) -> Result<Value, CoreError> {
        self.1.lock().unwrap().push((method, params));
        Ok(self.0.clone())
    }
}
fn answers(v: Value) -> Answers {
    Answers(v, Mutex::default())
}
const JPEG: [u8; 5] = [0xff, 0xd8, 0xff, 0xe0, 1];

#[tokio::test]
async fn every_work_is_listed_and_what_names_nobody_or_both_is_left_out() {
    let c = answers(json!({ "list": [
        { "bot": "alpha", "computer": "Studio", "on": "screen", "doing": "Write the list" },
        { "session": "s_1", "computer": "Laptop", "on": "browser", "tab": "tab_1", "picture": 2 },
        { "bot": "alpha", "session": "s_1", "computer": "Studio", "on": "app" },
        { "computer": "Studio", "on": "app" },
        { "bot": "beta", "computer": "Studio", "on": "elsewhere" },
    ] }));
    let list = engine::screen_works(&c).await.unwrap();
    assert_eq!(c.1.lock().unwrap().as_slice(), [("screen.works", json!({}))]);
    assert_eq!(list.iter().map(|w| (w.worker.clone(), w.computer.as_str(), w.on, w.tab.as_deref())).collect::<Vec<_>>(), [
        (ScreenWorker::Bot { id: "alpha".into() }, "Studio", ScreenWorkOn::Screen, None),
        (ScreenWorker::Session { id: "s_1".into() }, "Laptop", ScreenWorkOn::Browser, Some("tab_1")),
    ]);
}

#[tokio::test]
async fn a_works_picture_is_asked_for_where_it_is_and_after_the_one_that_is_here() {
    let c = answers(json!({ "now": { "session": "s_1", "computer": "Studio", "on": "app", "app": "Notes", "picture": 3, "pointer": { "x": 0.25, "y": 0.5 } },
        "image": { "number": 3, "width": 1600, "height": 1000, "data": STANDARD.encode(JPEG) } }));
    let me = ScreenWorker::Session { id: "s_1".into() };
    let r = engine::screen_work_now(&c, &me, Some(2), Some("Studio")).await.unwrap();
    assert_eq!(c.1.lock().unwrap().as_slice(), [("screen.work", json!({ "session": "s_1", "after": 2, "computer": "Studio" }))]);
    let now = r.now.unwrap();
    assert_eq!((now.app.as_deref(), now.picture, now.pointer_x, now.pointer_y, now.taken), (Some("Notes"), Some(3), Some(0.25), Some(0.5), None));
    assert_eq!(r.picture.unwrap().jpeg, JPEG);
    // Another one's isn't this one's.
    let r = engine::screen_work_now(&c, &ScreenWorker::Bot { id: "alpha".into() }, None, None).await.unwrap();
    assert_eq!((r.now, r.picture), (None, None));
}

#[test]
fn the_engines_own_event_is_read_who_has_it_and_that_it_is_over() {
    let p = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/protocol/generated/moss/fixtures/screen_work_changed.json");
    let v: Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
    let c = engine::screen_work_change(&v).unwrap();
    assert_eq!((c.worker, c.computer.as_str()), (ScreenWorker::Session { id: "s_alpha".into() }, "Studio"));
    let now = c.now.unwrap();
    assert_eq!((now.on, now.taken), (ScreenWorkOn::App, Some(ScreenTaken { mine: false, by: Some("Travel iPad".into()) })));
    let over = engine::screen_work_change(&json!({ "bot": "alpha", "computer": "Studio", "now": null })).unwrap();
    assert_eq!((over.worker, over.now), (ScreenWorker::Bot { id: "alpha".into() }, None));
    let mine = engine::screen_work(&json!({ "bot": "alpha", "computer": "Studio", "on": "screen", "taken": { "mine": true } })).unwrap();
    assert_eq!(mine.taken, Some(ScreenTaken { mine: true, by: None }));
}

#[tokio::test]
async fn a_screen_is_given_back_to_the_one_it_was_taken_from() {
    let c = answers(json!({ "ok": true }));
    engine::give_back_screen(&c, &ScreenWorker::Session { id: "s_1".into() }, Some("Studio")).await.unwrap();
    engine::give_back_screen(&c, &ScreenWorker::Bot { id: "alpha".into() }, None).await.unwrap();
    assert_eq!(c.1.lock().unwrap().as_slice(), [("screen.giveBack", json!({ "session": "s_1", "computer": "Studio" })), ("screen.giveBack", json!({ "bot": "alpha" }))]);
}
