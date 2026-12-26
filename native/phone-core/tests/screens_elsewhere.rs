//! Another environment's pages and displays through the one the phone is linked to: whose they are is read off the answer.
use std::sync::Mutex;

use moss_phone_core::engine::{self, Caller};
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

#[tokio::test]
async fn displays_are_shown_only_as_those_of_the_environment_asked_for() {
    let display = json!({ "id": 1, "x": 0, "y": 0, "width": 100, "height": 50, "pixelWidth": 200, "pixelHeight": 100, "scale": 2, "main": true });
    let of = |computer: Option<&str>| {
        let mut r = json!({ "displays": [display.clone()], "os": "linux" });
        if let Some(c) = computer {
            r["computer"] = json!(c);
        }
        Answers(r, Mutex::default())
    };
    let c = of(Some("studio"));
    assert_eq!(engine::screen_displays(&c, Some("Studio")).await.unwrap().displays.len(), 1);
    assert_eq!(c.1.lock().unwrap().as_slice(), [json!({ "computer": "Studio" })]);
    // The one the phone is linked to is asked as ever, whether it says its name or not.
    for c in [of(None), of(Some("Desk"))] {
        assert_eq!(engine::screen_displays(&c, None).await.unwrap().displays.len(), 1);
        assert_eq!(c.1.lock().unwrap().as_slice(), [json!({})]);
    }
    // An older MOSS answers with its own displays, and one that names another one isn't the one asked for.
    for c in [of(None), of(Some("Desk"))] {
        assert!(engine::screen_displays(&c, Some("Studio")).await.unwrap_err().to_string().contains("Studio can't be shown from here."));
        assert!(engine::watchable(&c, Some("Studio")).await.is_err());
    }
}

#[tokio::test]
async fn what_cant_be_done_while_no_one_is_there_comes_in_the_environments_own_sentences() {
    let lines = ["After a restart someone has to sign in there first.", " ", "It sleeps when its lid is closed, and can't be reached then."];
    let away = |v: Value| Answers(json!({ "displays": [], "away": v }), Mutex::default());
    assert_eq!(engine::screen_displays(&away(json!(lines)), None).await.unwrap().away, [lines[0], lines[2]]);
    assert!(engine::screen_displays(&away(json!("no list")), None).await.unwrap().away.is_empty());
    assert_eq!(engine::screen_displays(&away(json!(vec!["x"; 20])), None).await.unwrap().away.len(), 8);
}
