//! A bot's face on the phone (`engine::Faces`, `engine::bots_kept`): it is kept across the bot's own changes, a face the
//! person changes on the computer shows, and a `bot.records` that fails leaves the known faces. No network: a canned caller.

use std::{
    collections::VecDeque,
    sync::Mutex,
};

use moss_phone_core::{
    engine::{self, BotFace, BotState, Caller, Faces},
    CoreError,
};
use serde_json::{json, Value};

/// Answers each call from a queue of canned answers per method (the last answer repeats).
struct Canned(Mutex<Vec<(&'static str, VecDeque<Result<Value, String>>)>>);

impl Canned {
    fn new(answers: Vec<(&'static str, Vec<Result<Value, String>>)>) -> Self {
        Canned(Mutex::new(answers.into_iter().map(|(m, a)| (m, a.into())).collect()))
    }
}

impl Caller for Canned {
    fn call_json(&self, method: &'static str, _params: Value) -> impl std::future::Future<Output = Result<Value, CoreError>> + Send {
        let mut all = self.0.lock().unwrap();
        let q = &mut all.iter_mut().find(|(m, _)| *m == method).unwrap_or_else(|| panic!("no answer for {method}")).1;
        let r = if q.len() > 1 { q.pop_front().unwrap() } else { q.front().cloned().unwrap() };
        async move { r.map_err(CoreError::offline) }
    }
}

fn view(state: &str) -> Value {
    json!({ "id": "moss", "name": "MOSS", "model": "anthropic/claude-sonnet", "userLayer": [], "state": state, "mainSession": "s_moss" })
}

fn record(face: Option<Value>) -> Value {
    let mut r = json!({ "id": "moss", "name": "MOSS", "madeBy": { "kind": "default" }, "createdAt": 1, "mainSession": "s_moss", "instructionsBytes": 10 });
    if let Some(f) = face {
        r["face"] = f;
    }
    r
}

fn coral_cup() -> BotFace {
    BotFace { shape: Some("cup".into()), color: Some("coral".into()), eyes: None, temper: None, material: None, seed: None }
}

fn block<T>(f: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
}

fn failed() -> Result<Value, String> {
    Err("bot.records failed".into())
}

#[test]
fn material_survives_a_mood_change() {
    let faces = Mutex::new(Faces::default());
    let c = Canned::new(vec![("bot.list", vec![Ok(json!({ "bots": [view("idle")] }))]), ("bot.records", vec![Ok(json!({ "bots": [record(Some(json!({ "material": "glow" })))] }))])]);
    block(engine::bots_kept(&c, &faces)).unwrap();
    let shown = faces.lock().unwrap().view(engine::bot(&view("thinking")).unwrap());
    assert_eq!(shown.face.as_ref().and_then(|f| f.material.as_deref()), Some("glow"));
}

#[test]
fn a_state_change_keeps_the_face() {
    let faces = Mutex::new(Faces::default());
    let c = Canned::new(vec![("bot.list", vec![Ok(json!({ "bots": [view("idle")] }))]), ("bot.records", vec![Ok(json!({ "bots": [record(Some(json!({ "shape": "cup", "color": "coral" })))] }))])]);
    let (bots, failed) = block(engine::bots_kept(&c, &faces)).unwrap();
    assert!(!failed);
    assert_eq!(bots[0].face, Some(coral_cup()), "the list carries the record's face");
    // `bot_changed` carries a BotView, which has no face: the bot keeps the one its record has.
    let changed = engine::bot(&view("thinking")).unwrap();
    assert_eq!(changed.face, None, "the event itself has no face");
    let shown = faces.lock().unwrap().view(changed);
    assert_eq!(shown.state, Some(BotState::Thinking));
    assert_eq!(shown.face, Some(coral_cup()), "the state change keeps the face");
}

#[test]
fn a_changed_face_shows() {
    let faces = Mutex::new(Faces::default());
    let c = Canned::new(vec![("bot.list", vec![Ok(json!({ "bots": [view("thinking")] }))]), ("bot.records", vec![Ok(json!({ "bots": [record(Some(json!({ "shape": "cup", "color": "coral" })))] }))])]);
    block(engine::bots_kept(&c, &faces)).unwrap();
    // The person changes the face on the computer: `bot_record_changed` carries the record.
    let now = faces.lock().unwrap().record(&record(Some(json!({ "shape": "drop", "color": "mint" })))).expect("a changed face is passed on");
    assert_eq!(now.face, Some(BotFace { shape: Some("drop".into()), color: Some("mint".into()), eyes: None, temper: None, material: None, seed: None }));
    assert_eq!(now.state, Some(BotState::Thinking), "the bot's state is kept");
    // The same record again changes nothing.
    assert!(faces.lock().unwrap().record(&record(Some(json!({ "shape": "drop", "color": "mint" })))).is_none());
    // A later state change keeps the new face.
    let shown = faces.lock().unwrap().view(engine::bot(&view("idle")).unwrap());
    assert_eq!(shown.face.as_ref().and_then(|f| f.color.as_deref()), Some("mint"));
    // The person clears the face: the bot shows the name's own look.
    let cleared = faces.lock().unwrap().record(&record(None)).expect("a cleared face is passed on");
    assert_eq!(cleared.face, None);
    assert_eq!(faces.lock().unwrap().view(engine::bot(&view("thinking")).unwrap()).face, None, "a cleared face stays cleared");
}

#[test]
fn a_failed_bot_records_keeps_the_known_faces() {
    let faces = Mutex::new(Faces::default());
    let c = Canned::new(vec![
        ("bot.list", vec![Ok(json!({ "bots": [view("idle")] }))]),
        ("bot.records", vec![Ok(json!({ "bots": [record(Some(json!({ "shape": "cup", "color": "coral" })))] })), failed()]),
    ]);
    let (first, f1) = block(engine::bots_kept(&c, &faces)).unwrap();
    assert!(!f1);
    assert_eq!(first[0].face, Some(coral_cup()));
    let (again, f2) = block(engine::bots_kept(&c, &faces)).unwrap();
    assert!(f2, "the failure is reported, so the link asks again");
    assert_eq!(again[0].face, Some(coral_cup()), "a failed bot.records keeps the known face");
    // A retry that answers brings the faces back as they are.
    assert!(faces.lock().unwrap().records(&json!({ "bots": [record(Some(json!({ "shape": "cup", "color": "coral" })))] })).is_empty());
}

#[test]
fn a_record_for_a_bot_not_shown_waits_for_its_view_and_the_table_is_bounded() {
    let mut f = Faces::default();
    assert!(f.record(&record(Some(json!({ "color": "coral", "shape": "cup" })))).is_none(), "nothing to pass on before the bot is shown");
    assert_eq!(f.view(engine::bot(&view("idle")).unwrap()).face, Some(coral_cup()));
    for i in 0..(engine::FACES_KEPT_MAX + 100) {
        f.record(&json!({ "id": format!("b{i}"), "face": { "color": "sky" } }));
    }
    assert!(f.face_of(&format!("b{}", engine::FACES_KEPT_MAX + 50)).is_none(), "past the cap a new id is not kept");
    assert_eq!(f.face_of("moss"), Some(coral_cup()), "a known bot keeps its face");
}

#[test]
fn face_seed_passes_through_and_survives_state_changes() {
    let faces = Mutex::new(Faces::default());
    let c = Canned::new(vec![
        ("bot.list", vec![Ok(json!({ "bots": [view("idle")] }))]),
        ("bot.records", vec![Ok(json!({ "bots": [record(Some(json!({ "shape": "cup", "color": "coral", "seed": 3141592653u64 })))] }))]),
    ]);
    let (bots, failed) = block(engine::bots_kept(&c, &faces)).unwrap();
    assert!(!failed);
    assert_eq!(bots[0].face.as_ref().and_then(|f| f.seed), Some(3_141_592_653));
    let shown = faces.lock().unwrap().view(engine::bot(&view("thinking")).unwrap());
    assert_eq!(shown.face.as_ref().and_then(|f| f.seed), Some(3_141_592_653), "seed is preserved across bot_changed");
    // Out-of-range or non-integer seeds are dropped safely without dropping the rest of the face.
    let bad = engine::bot(&record(Some(json!({ "shape": "drop", "seed": -1 })))).unwrap();
    assert_eq!(bad.face.as_ref().and_then(|f| f.shape.as_deref()), Some("drop"));
    assert_eq!(bad.face.as_ref().and_then(|f| f.seed), None);
    let huge = engine::bot(&record(Some(json!({ "shape": "drop", "seed": 4_294_967_296u64 })))).unwrap();
    assert_eq!(huge.face.as_ref().and_then(|f| f.seed), None);
    let zero = engine::bot(&record(Some(json!({ "seed": 0 })))).unwrap();
    assert_eq!(zero.face.as_ref().and_then(|f| f.seed), Some(0));
}

#[test]
fn a_characters_picture_comes_with_the_record_and_goes_with_it() {
    let picture = "data:image/webp;base64,UklGRg==";
    let with = |p: Value| {
        let mut r = record(Some(json!({ "shape": "cup", "color": "coral" })));
        r["portrait"] = p;
        r
    };
    let mut f = Faces::default();
    assert!(f.record(&with(json!(picture))).is_none(), "nothing to pass on before the bot is shown");
    assert_eq!(f.view(engine::bot(&view("idle")).unwrap()).portrait.as_deref(), Some(picture));
    // The bot's own changes keep it, and so does the same record again.
    assert!(f.record(&with(json!(picture))).is_none());
    assert_eq!(f.view(engine::bot(&view("thinking")).unwrap()).portrait.as_deref(), Some(picture));
    // The person takes the character away: the bot has its face again.
    let without = f.record(&record(Some(json!({ "shape": "cup", "color": "coral" })))).expect("passed on");
    assert_eq!((without.portrait, without.face), (None, Some(coral_cup())));
    assert_eq!(f.view(engine::bot(&view("idle")).unwrap()).portrait, None);
    // An address, another kind of file or a large one is no picture.
    for p in [json!("https://example.com/her.png"), json!("data:image/svg+xml;base64,PHN2Zz4="), json!("data:text/html;base64,PGI+"), json!(format!("data:image/png;base64,{}", "A".repeat(30_000))), json!(5)] {
        assert!(f.record(&with(p)).is_none());
    }
}

#[test]
fn a_picture_left_out_of_a_full_list_stays() {
    let picture = |c: &str| json!(format!("data:image/webp;base64,{}", c.repeat(16_000)));
    let rec = |id: &str, p: Option<Value>| {
        let mut r = record(None);
        r["id"] = json!(id);
        if let Some(p) = p {
            r["portrait"] = p;
        }
        r
    };
    let shown = |f: &mut Faces, id: &str| {
        let mut v = view("idle");
        v["id"] = json!(id);
        f.view(engine::bot(&v).unwrap()).portrait
    };
    let mut f = Faces::default();
    // Its own change brought the picture of the one the list has no room for.
    f.record(&rec("last", Some(picture("B"))));
    let mut list: Vec<Value> = (0..32).map(|i| rec(&format!("bot-{i}"), Some(picture("A")))).collect();
    list.push(rec("last", None));
    f.records(&json!({ "bots": list }));
    assert!(shown(&mut f, "last").is_some() && shown(&mut f, "bot-3").is_some());
    // In a list with room to spare, none means none.
    f.records(&json!({ "bots": [rec("bot-3", Some(picture("A"))), rec("last", None)] }));
    assert_eq!(shown(&mut f, "last"), None);
}
