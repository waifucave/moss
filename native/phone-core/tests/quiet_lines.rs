//! The quiet lines of a coding session's conversation, typed once for both phones: the model out of reach, background tasks that ended,
//! a compaction, and a request that is tried again. What an engine writes beside them never becomes a line of the phone's.

use moss_phone_core::engine::{self, ItemKind, TaskEnd};
use serde_json::{json, Value};

fn item(kind: &str, extra: Value) -> engine::SessionItem {
    let mut v = json!({ "type": kind, "sessionId": "s_code", "seq": 7, "ts": 9, "threadId": "main" });
    for (k, x) in extra.as_object().unwrap() { v[k] = x.clone(); }
    engine::session_item(&v).expect("an item")
}

fn other(kind: &str) -> ItemKind {
    ItemKind::Other { kind: kind.into() }
}

#[test]
fn a_connection_problem_is_one_kind_without_the_engines_words() {
    assert_eq!(item("continuity_warning", json!({ "warning": "connection_problem", "text": "The provider did not respond." })).kind, ItemKind::ConnectionProblem);
    assert_eq!(item("continuity_warning", json!({ "warning": "switch_compaction", "text": "Too large." })).kind,
        ItemKind::Note { label: None, text: "Too large.".into(), approval: None });
}

#[test]
fn an_unfinished_project_save_and_future_warnings_keep_their_words() {
    let words = "/work/Studio/.moss/settings.local.json could not be finished.";
    for code in ["project_rules_unfinished", "newer_engine_warning"] {
        assert_eq!(item("continuity_warning", json!({ "warning": code, "text": words })).kind,
            ItemKind::Note { label: None, text: words.into(), approval: None });
    }
    assert_eq!(item("continuity_warning", json!({ "warning": "unknown", "text": "  " })).kind, other("continuity_warning"));
}

#[test]
fn the_runtimes_warning_is_a_note_and_what_held_a_turn_is_none() {
    let words = "This conversation is no longer being saved.";
    assert_eq!(item("hook_notice", json!({ "level": "warning", "text": words })).kind, ItemKind::Note { label: None, text: words.into(), approval: None });
    for more in [json!({ "level": "notice" }), json!({ "level": "warning", "stopsTurn": true }), json!({ "level": "warning", "threadId": "toolu_1" })] {
        let mut v = json!({ "text": words });
        for (k, x) in more.as_object().unwrap() { v[k] = x.clone(); }
        assert_eq!(item("hook_notice", v).kind, other("hook_notice"), "{more}");
    }
}

#[test]
fn a_compaction_says_its_size_only_where_it_was_measured() {
    let tokens = |extra: Value| {
        let mut v = json!({ "warning": "compacted", "text": "Session compacted." });
        for (k, x) in extra.as_object().unwrap() { v[k] = x.clone(); }
        match item("continuity_warning", v).kind { ItemKind::Compacted { tokens } => tokens, k => panic!("{k:?}") }
    };
    assert_eq!(tokens(json!({ "preTokens": 317_842 })), Some(317_842));
    for bad in [json!({}), json!({ "preTokens": 0 }), json!({ "preTokens": -1 }), json!({ "preTokens": 0.5 }), json!({ "preTokens": "12" }), json!({ "preTokens": 1e30 }), json!({ "preTokens": null })] {
        assert_eq!(tokens(bad.clone()), None, "{bad}");
    }
}

#[test]
fn a_background_task_says_how_it_ended_and_a_stop_is_neither_success_nor_failure() {
    let end = |extra: Value| {
        let mut v = json!({ "taskId": "a", "title": "Check the parcel list", "exitCode": null, "killed": false });
        for (k, x) in extra.as_object().unwrap() { v[k] = x.clone(); }
        match item("bg_task_exited", v).kind { ItemKind::TaskEnded { task, title, end } => { assert_eq!((task.as_deref(), title.as_str()), (Some("a"), "Check the parcel list")); end } k => panic!("{k:?}") }
    };
    assert_eq!(end(json!({ "failed": false })), TaskEnd::Completed);
    assert_eq!(end(json!({ "failed": true })), TaskEnd::Failed);
    assert_eq!(end(json!({ "exitCode": 0 })), TaskEnd::Completed);
    assert_eq!(end(json!({ "exitCode": 2 })), TaskEnd::Failed);
    assert_eq!(end(json!({ "killed": true, "failed": true })), TaskEnd::Stopped);
}

#[test]
fn a_task_with_no_title_is_no_line_and_a_title_is_one_line() {
    assert_eq!(item("bg_task_exited", json!({ "taskId": "a", "exitCode": 0, "killed": false })).kind, other("bg_task_exited"));
    assert_eq!(item("bg_task_exited", json!({ "taskId": "a", "title": " \n ", "exitCode": 0, "killed": false })).kind, other("bg_task_exited"));
    let ItemKind::TaskEnded { title, .. } = item("bg_task_exited", json!({ "taskId": "a", "title": "Weigh\n the\u{202E} pears" })).kind else { panic!("a task") };
    assert_eq!(title, "Weigh theU+202E pears");
    let ItemKind::TaskEnded { title, .. } = item("bg_task_exited", json!({ "taskId": "a", "title": "x".repeat(900) })).kind else { panic!("a task") };
    assert_eq!(title.len(), 300);
}

#[test]
fn a_retry_has_its_numbers_and_never_the_providers_words() {
    let retry = item("provider_retry", json!({ "attempt": 3, "maxRetries": 10, "retryDelayMs": 8000, "status": 429, "message": "their words" }));
    assert_eq!(retry.kind, ItemKind::Retrying { attempt: 3, most: 10, wait_ms: 8000 });
    assert!(!format!("{retry:?}").contains("their words"));
    assert_eq!(item("provider_retry", json!({ "attempt": 1, "maxRetries": 10, "status": null })).kind, ItemKind::Retrying { attempt: 1, most: 10, wait_ms: 0 });
    for bad in [json!({}), json!({ "attempt": 0, "maxRetries": 10 }), json!({ "attempt": 2 }), json!({ "attempt": "2", "maxRetries": 10 })] {
        assert_eq!(item("provider_retry", bad.clone()).kind, other("provider_retry"), "{bad}");
    }
}

#[test]
fn only_the_engines_own_note_belongs_to_a_task() {
    let note = |from: Value| item("note", json!({ "from": from, "label": "Background command", "text": "Two labels were missing.", "taskId": "a" }));
    assert_eq!(note(json!({ "kind": "core" })).report_of.as_deref(), Some("a"));
    assert_eq!(note(json!({ "kind": "plugin", "pluginId": "fruit" })).report_of, None);
    assert_eq!(item("note", json!({ "from": { "kind": "core" }, "label": "Paused", "text": "Paused by itself." })).report_of, None);
}
