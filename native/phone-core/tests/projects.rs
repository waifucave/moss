use std::sync::Mutex;
use moss_phone_core::engine::{self, Caller, StartRequest};
use moss_phone_core::CoreError;
use serde_json::{json, Value};

#[derive(Default)]
struct Calls(Mutex<Vec<(&'static str, Value)>>);

#[tokio::test]
async fn deleting_a_coding_session_needs_a_yes_and_an_applied_receipt() {
    let calls = Calls::default();
    assert!(engine::delete_coding_session(&calls, "s1", false).await.is_err());
    assert!(engine::delete_coding_session(&calls, "bad/path", true).await.is_err());
    assert!(calls.0.lock().unwrap().is_empty());
    assert!(engine::delete_coding_session(&calls, "s1", true).await.is_err());
    assert_eq!(calls.0.lock().unwrap().as_slice(), &[("session.delete", json!({"id":"s1","confirm":true}))]);
    struct Applied;
    impl Caller for Applied {
        async fn call_json(&self, method: &'static str, params: Value) -> Result<Value, CoreError> {
            assert_eq!(method, "session.delete");
            assert_eq!(params, json!({"id":"s1","confirm":true}));
            Ok(json!({"applied":true,"later":["Laptop"]}))
        }
    }
    assert_eq!(engine::delete_coding_session(&Applied, "s1", true).await.unwrap(), vec!["Laptop"]);
}

struct PhoneFiles;
impl Caller for PhoneFiles {
    async fn call_json(&self, method: &'static str, params: Value) -> Result<Value, CoreError> {
        match method {
            "session.findFiles" => {
                assert_eq!(params, json!({"id":"s1", "query":"item", "mode":"both", "limit":30, "cursor":"page"}));
                Ok(json!({"hits":[{"path":"src/item.swift","folder":false,"line":3,"text":"let item = 9"},{"path":"../other","folder":true}],"cut":false}))
            }
            "library.create" => {
                assert_eq!(params, json!({"name":"Report","extension":"docx"}));
                Ok(json!({"id":"p.Studio/Report.docx","name":"Report.docx"}))
            }
            _ => panic!("unexpected phone request"),
        }
    }
}

#[tokio::test]
async fn search_and_create_use_only_the_two_named_calls() {
    let page = engine::find_files(&PhoneFiles, "s1", "item", "both", Some("page".into())).await.unwrap();
    assert!(page.cut);
    assert_eq!(page.hits.len(), 1);
    assert_eq!(page.hits[0].line, Some(3));
    assert_eq!(engine::create_library_file(&PhoneFiles, "Report", "docx").await.unwrap().name, "Report.docx");
    assert!(engine::create_library_file(&PhoneFiles, "Other", "exe").await.is_err());
}

impl Caller for Calls {
    async fn call_json(&self, method: &'static str, params: Value) -> Result<Value, CoreError> {
        self.0.lock().unwrap().push((method, params));
        Ok(if method == "agent.start" { json!({"session":"lead"}) } else { json!({"ok":true}) })
    }
}

#[tokio::test]
async fn projects_add_only_the_name_to_a_start_and_finish_by_lead_id() {
    let calls = Calls::default();
    let start = StartRequest { backend: "codex".into(), computer: "Studio".into(), root: "home/Studio/store".into(),
        model: Some("example".into()), effort: None, prompt: None, chat: false, worktree: false, base: None };
    assert!(engine::start_project(&calls, start.clone(), " ").await.is_err());
    assert_eq!(engine::start_project(&calls, start.clone(), " Store ").await.unwrap().session, "lead");
    engine::finish_project(&calls, "lead").await.unwrap();
    engine::start_session(&calls, start).await.unwrap();
    let normal = json!({"backend":"codex","computer":"Studio","root":"home/Studio/store","model":"example"});
    let mut project = normal.clone();
    project["projectName"] = json!("Store");
    assert_eq!(*calls.0.lock().unwrap(), vec![("agent.start", project), ("agent.finishProject", json!({"session":"lead"})), ("agent.start", normal)]);
}

/// An environment that answers a start with a note.
struct Away;
impl Caller for Away {
    async fn call_json(&self, _method: &'static str, _params: Value) -> Result<Value, CoreError> {
        Ok(json!({ "session": "lead", "note": "Laptop can't be reached now, and your session was started there. It is in your list when it is back." }))
    }
}

#[tokio::test]
async fn a_start_on_an_environment_that_is_away_says_so() {
    let start = StartRequest { backend: "moss-code".into(), computer: "Laptop".into(), root: String::new(), model: None, effort: None, prompt: None, chat: true, worktree: false, base: None };
    let made = engine::start_session(&Away, start).await.unwrap();
    assert_eq!((made.session.as_str(), made.note.as_deref()), ("lead", Some("Laptop can't be reached now, and your session was started there. It is in your list when it is back.")));
}

#[tokio::test]
async fn a_chat_starts_without_a_folder() {
    let calls = Calls::default();
    let start = StartRequest { backend: "moss-code".into(), computer: "Studio".into(), root: String::new(), model: None, effort: None, prompt: None, chat: true, worktree: false, base: None };
    engine::start_session(&calls, start).await.unwrap();
    assert_eq!(*calls.0.lock().unwrap(), vec![("agent.start", json!({"backend":"moss-code","computer":"Studio","chat":true}))]);
}

#[tokio::test]
async fn worktree_starts_on_the_chosen_branch_or_current_commit() {
    let calls = Calls::default();
    let mut start = StartRequest { backend: "moss-code".into(), computer: "Studio".into(), root: "home/Studio/code".into(),
        model: None, effort: None, prompt: None, chat: false, worktree: true, base: None };
    engine::start_session(&calls, start.clone()).await.unwrap();
    start.base = Some("release".into());
    engine::start_session(&calls, start.clone()).await.unwrap();
    assert!(engine::start_project(&calls, start, "Shop").await.is_err());
    let got = calls.0.lock().unwrap();
    assert_eq!(got.len(), 2);
    assert_eq!(got[0].1["worktree"], json!({}));
    assert_eq!(got[1].1["worktree"], json!({"base":"release"}));
}
