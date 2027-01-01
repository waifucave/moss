//! A "Command approval" note's structured outcome (`note.approval`, `CommandApprovalNote` in the protocol), read by
//! `engine::session_item`: each outcome, what is optional, what makes it None, and the caps.

use moss_phone_core::engine::{self, ApprovalOutcome, CommandApproval, ItemKind};
use serde_json::{json, Value};

fn note(approval: Value) -> ItemKind {
    let ev = json!({"type": "note", "seq": 7, "sessionId": "s_alpha", "ts": 1781270000000i64, "from": {"kind": "core"},
        "label": "Command approval", "text": "Approved: run it now; this approval is for exactly this command.", "approval": approval});
    engine::session_item(&ev).expect("a note decodes").kind
}

fn approval_of(approval: Value) -> Option<CommandApproval> {
    match note(approval) { ItemKind::Note { approval, .. } => approval, k => panic!("not a note: {k:?}") }
}

fn with(outcome: &str, extra: Value) -> Value {
    let mut a = json!({"callId": "call_1", "tool": "Bash", "command": "brew install ffmpeg", "outcome": outcome});
    for (k, v) in extra.as_object().unwrap() { a[k] = v.clone(); }
    a
}

#[test]
fn each_outcome_is_read() {
    for (wire, want) in [
        ("allowed", ApprovalOutcome::Allowed), ("declined", ApprovalOutcome::Declined), ("running", ApprovalOutcome::Running),
        ("finished", ApprovalOutcome::Finished), ("stopped", ApprovalOutcome::Stopped), ("timed-out", ApprovalOutcome::TimedOut),
        ("cut-off", ApprovalOutcome::CutOff), ("not-run", ApprovalOutcome::NotRun), ("lapsed", ApprovalOutcome::Lapsed),
    ] {
        let a = approval_of(with(wire, json!({}))).unwrap_or_else(|| panic!("{wire} is read"));
        assert_eq!(a.outcome, want, "{wire}");
        assert_eq!((a.call_id.as_str(), a.tool.as_str(), a.command.as_str()), ("call_1", "Bash", "brew install ffmpeg"));
    }
}

#[test]
fn the_optional_fields_are_read() {
    let a = approval_of(with("finished", json!({"exitCode": 2}))).unwrap();
    assert_eq!(a.exit_code, Some(2));
    let a = approval_of(with("stopped", json!({"stoppedBy": "pause"}))).unwrap();
    assert_eq!(a.stopped_by.as_deref(), Some("pause"));
    let a = approval_of(with("not-run", json!({"reason": "The command was not found."}))).unwrap();
    assert_eq!(a.reason.as_deref(), Some("The command was not found."));
    let a = approval_of(with("allowed", json!({}))).unwrap();
    assert_eq!((a.exit_code, a.stopped_by, a.reason), (None, None, None));
    // PowerShell is a tool too.
    assert_eq!(approval_of(with("allowed", json!({"tool": "PowerShell"}))).unwrap().tool, "PowerShell");
}

#[test]
fn an_outcome_this_core_does_not_know_is_kept() {
    let a = approval_of(with("exploded", json!({}))).unwrap();
    assert_eq!(a.outcome, ApprovalOutcome::Other { value: "exploded".into() });
}

#[test]
fn an_optional_field_of_the_wrong_kind_is_left_out() {
    let a = approval_of(with("finished", json!({"exitCode": "two", "stoppedBy": "someone", "reason": 5}))).unwrap();
    assert_eq!((a.exit_code, a.stopped_by, a.reason), (None, None, None));
    assert_eq!(approval_of(with("finished", json!({"exitCode": 1.5}))).unwrap().exit_code, None);
}

#[test]
fn bad_or_missing_input_is_no_approval() {
    for bad in [
        json!(null), json!("allowed"), json!(5), json!([]), json!({}),
        json!({"tool": "Bash", "command": "ls", "outcome": "allowed"}),
        json!({"callId": "c", "command": "ls", "outcome": "allowed"}),
        json!({"callId": "c", "tool": "Bash", "outcome": "allowed"}),
        json!({"callId": "c", "tool": "Bash", "command": "ls"}),
        json!({"callId": "c", "tool": "Bash", "command": "ls", "outcome": ""}),
        json!({"callId": "c", "tool": "Bash", "command": "ls", "outcome": 3}),
        json!({"callId": "c", "tool": "Bash", "command": 3, "outcome": "allowed"}),
        json!({"callId": "", "tool": "Bash", "command": "ls", "outcome": "allowed"}),
        json!({"callId": "x".repeat(129), "tool": "Bash", "command": "ls", "outcome": "allowed"}),
        json!({"callId": "c", "tool": "Zsh", "command": "ls", "outcome": "allowed"}),
    ] {
        assert_eq!(approval_of(bad.clone()), None, "{bad}");
    }
}

#[test]
fn a_note_without_approval_is_what_it_was() {
    let ev = json!({"type": "note", "seq": 3, "sessionId": "s_alpha", "ts": 1, "from": {"kind": "core"}, "label": "Forecast", "text": "Rain after 4 pm."});
    assert_eq!(engine::session_item(&ev).unwrap().kind, ItemKind::Note { label: Some("Forecast".into()), text: "Rain after 4 pm.".into(), approval: None, told: None });
}

#[test]
fn the_command_is_its_first_line_and_capped() {
    assert_eq!(approval_of(with("allowed", json!({"command": "ls -la\nrm -rf x"}))).unwrap().command, "ls -la");
    assert_eq!(approval_of(with("allowed", json!({"command": "  echo\u{1}hi\there\u{7f} "}))).unwrap().command, "echo hi here");
    assert_eq!(approval_of(with("allowed", json!({"command": ""}))).unwrap().command, "");
    // A run of control characters is one space, as on the desktop; a real space beside it stays.
    assert_eq!(approval_of(with("allowed", json!({"command": "echo a\t\tb"}))).unwrap().command, "echo a b");
    assert_eq!(approval_of(with("allowed", json!({"command": "a\u{1}\t\u{7f}\rb"}))).unwrap().command, "a b");
    assert_eq!(approval_of(with("allowed", json!({"command": "a \t b"}))).unwrap().command, "a   b");
    let exact = "a".repeat(200);
    assert_eq!(approval_of(with("allowed", json!({"command": exact.clone()}))).unwrap().command, exact);
    assert_eq!(approval_of(with("allowed", json!({"command": "b".repeat(300)}))).unwrap().command, "b".repeat(200));
    // UTF-16 units, as the protocol counts them: 150 astral characters are 300 units, so 100 fit.
    assert_eq!(approval_of(with("allowed", json!({"command": "\u{1F600}".repeat(150)}))).unwrap().command, "\u{1F600}".repeat(100));
    let long = approval_of(with("not-run", json!({"reason": "r".repeat(400)}))).unwrap();
    assert_eq!(long.reason.unwrap().chars().count(), 300);
}
