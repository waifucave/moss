//! What a bot does on an environment's screen (`screen.bot`, `screen_bot_changed`), as the phone reads it.
use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine};
use moss_phone_core::engine::{self, BotScreen, Caller};
use moss_phone_core::CoreError;
use serde_json::{json, Value};

/// An environment that answers with `0`, and what it was asked.
struct Answers(Value, Mutex<Vec<Value>>);
impl Caller for Answers {
    async fn call_json(&self, _method: &'static str, params: Value) -> Result<Value, CoreError> {
        self.1.lock().unwrap().push(params);
        Ok(self.0.clone())
    }
}

const JPEG: [u8; 5] = [0xff, 0xd8, 0xff, 0xe0, 1];

fn answer(now: Value, data: &str) -> Answers {
    Answers(json!({ "now": now, "image": { "number": 3, "width": 1600, "height": 1000, "data": data } }), Mutex::default())
}

#[tokio::test]
async fn the_step_the_app_the_picture_and_the_pointer_are_read_and_the_asked_environment_is_named() {
    let c = answer(json!({ "bot": "alpha", "on": "app", "app": "Notes", "doing": "Write the list", "picture": 3, "pointer": { "x": 0.25, "y": 0.5 } }), &STANDARD.encode(JPEG));
    let r = engine::bot_screen_now(&c, "alpha", Some(2), Some("Studio")).await.unwrap();
    assert_eq!(c.1.lock().unwrap().as_slice(), [json!({ "bot": "alpha", "after": 2, "computer": "Studio" })]);
    let now = r.now.unwrap();
    assert_eq!((now.whole, now.app.as_deref(), now.doing.as_deref(), now.picture, now.pointer_x, now.pointer_y, now.taken), (false, Some("Notes"), Some("Write the list"), Some(3), Some(0.25), Some(0.5), false));
    let p = r.picture.unwrap();
    assert_eq!((p.number, p.width, p.height, p.jpeg.as_slice()), (3, 1600, 1000, &JPEG[..]));
}

#[tokio::test]
async fn what_isnt_a_picture_is_none_and_another_bots_screen_isnt_this_ones() {
    let c = answer(json!({ "bot": "alpha", "on": "screen" }), "no picture");
    let r = engine::bot_screen_now(&c, "alpha", None, None).await.unwrap();
    assert_eq!((r.now.map(|n| n.whole), r.picture), (Some(true), None));
    let r = engine::bot_screen_now(&answer(json!({ "bot": "beta", "on": "app" }), &STANDARD.encode(JPEG)), "alpha", None, None).await.unwrap();
    assert_eq!((r.now, r.picture), (None, None));
    let r = engine::bot_screen_now(&answer(Value::Null, &STANDARD.encode(JPEG)), "alpha", None, None).await.unwrap();
    assert_eq!((r.now, r.picture), (None, None));
}

#[test]
fn the_engines_own_event_is_read_and_a_pointer_outside_the_picture_is_none() {
    let p = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/protocol/generated/moss/fixtures/screen_bot_changed.json");
    let v: Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
    let (bot, now) = engine::bot_screen_change(&v).unwrap();
    assert_eq!((bot.as_str(), now.as_ref().and_then(|n| n.app.as_deref()), now.and_then(|n| n.pointer_x)), ("alpha", Some("Notes"), Some(0.4)));
    assert_eq!(engine::bot_screen_change(&json!({ "bot": "alpha", "now": null })), Some(("alpha".into(), None)));
    let off = engine::bot_screen(&json!({ "bot": "alpha", "on": "app", "pointer": { "x": 1.5, "y": 0.5 } })).unwrap();
    assert_eq!(off, BotScreen { bot: "alpha".into(), whole: false, app: None, doing: None, picture: None, pointer_x: None, pointer_y: None, taken: false });
}
