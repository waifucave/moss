//! Reply files (`send_file` and a reply's pictures): what the phone receives — names, kinds, states, sizes and
//! previews, never a path — and what it does with a bad entry. Bad input is dropped, never a panic.

use std::path::PathBuf;

use moss_phone_core::engine::{self, Caller, ItemKind, ReplyFile};
use moss_phone_core::CoreError;
use serde_json::{json, Value};

fn fixture(name: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/protocol/generated/moss/fixtures").join(format!("{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

#[test]
fn the_protocols_reply_files_fixture_decodes() {
    let i = engine::session_item(&fixture("reply_files")).expect("reply_files decodes");
    let ItemKind::ReplyFiles { files, caption } = i.kind else { panic!("{:?}", i.kind) };
    assert_eq!(caption.as_deref(), Some("the build"));
    assert_eq!(files, vec![ReplyFile { n: 1, name: "app.dmg".into(), picture: false, state: "ok".into(), size: Some(5_600_000), preview: None, file: None, width: None, height: None, title: Some("Version 2".into()), caption: Some("For both kinds of Mac".into()) }]);
}

#[test]
fn a_replys_pictures_ride_its_message() {
    let v = json!({
        "type": "assistant_message", "seq": 9, "sessionId": "s1", "ts": 5, "threadId": "main", "text": "![cat](/ok/cat.png)",
        "files": [
            { "n": 1, "written": "/ok/cat.png", "name": "cat.png", "kind": "picture", "state": "ok", "size": 100, "preview": "QUJD", "title": "Mochi", "caption": "On the warm step" },
            { "n": 2, "written": "/ok/report.pdf", "name": "report.pdf", "kind": "file", "state": "too_large", "size": 70000000, "title": " ", "caption": 3 }
        ]
    });
    let i = engine::session_item(&v).expect("assistant_message decodes");
    let ItemKind::Assistant { text, files, .. } = i.kind else { panic!("{:?}", i.kind) };
    assert_eq!(text, "![cat](/ok/cat.png)");
    assert_eq!(files.len(), 2);
    assert_eq!((files[0].title.as_deref(), files[0].caption.as_deref()), (Some("Mochi"), Some("On the warm step")));
    // No words, or none that show: none are drawn.
    assert_eq!((files[1].title.as_deref(), files[1].caption.as_deref()), (None, None));
    assert!(files[0].picture);
    assert_eq!(files[0].preview.as_deref(), Some("QUJD"));
    assert_eq!(files[0].size, Some(100));
    assert!(!files[1].picture);
    assert_eq!(files[1].state, "too_large");
    // No path ever reaches the phone's model of a file.
    let shown = format!("{:?}", files);
    assert!(!shown.contains("/ok/"), "no written path in {shown}");
}

#[test]
fn a_bad_entry_is_dropped_and_a_bad_preview_is_left_out() {
    let v = json!({
        "type": "reply_files", "seq": 3, "sessionId": "s1", "ts": 5, "threadId": "main",
        "files": [
            { "n": 0, "name": "zero.txt", "kind": "file", "state": "ok" },
            { "n": 2, "name": "ok.txt", "kind": "file", "state": "ok", "preview": "not base64!!" },
            { "n": 3, "name": "big.png", "kind": "picture", "state": "ok", "preview": "A".repeat(95_000) },
            "junk",
            { "n": 4, "kind": "file", "state": "ok" }
        ]
    });
    let i = engine::session_item(&v).expect("reply_files decodes");
    let ItemKind::ReplyFiles { files, .. } = i.kind else { panic!("{:?}", i.kind) };
    assert_eq!(files.len(), 2);
    assert_eq!(files[0].name, "ok.txt");
    assert_eq!(files[0].preview, None, "a non-base64 preview is left out");
    assert_eq!(files[1].name, "big.png");
    assert_eq!(files[1].preview, None, "an over-long preview is left out, never cut");
}

#[test]
fn a_reply_files_with_no_usable_entry_is_other() {
    let v = json!({ "type": "reply_files", "seq": 3, "sessionId": "s1", "ts": 5, "threadId": "main", "files": [1, 2] });
    let i = engine::session_item(&v).expect("decodes as other");
    assert!(matches!(i.kind, ItemKind::Other { .. }), "{:?}", i.kind);
}

/// Answers `library.files` with `reply` and keeps what was asked.
struct Library(std::sync::Mutex<Vec<Value>>, Value);

impl engine::Caller for Library {
    fn call_json(&self, method: &'static str, params: Value) -> impl std::future::Future<Output = Result<Value, moss_phone_core::CoreError>> + Send {
        assert!(method == "library.files" || method == "library.preview");
        self.0.lock().unwrap().push(params);
        let r = self.1.clone();
        async move { Ok(r) }
    }
}

#[tokio::test]
async fn a_kept_file_is_asked_after_by_its_id_and_an_unknown_state_is_opened_as_ever() {
    let id = |c: &str| format!("file_{}", c.repeat(32));
    let v = json!({ "type": "reply_files", "seq": 3, "sessionId": "s1", "ts": 5, "threadId": "main", "files": [
        { "n": 1, "name": "a.pdf", "kind": "file", "state": "ok", "file": id("a") }, { "n": 2, "name": "b.pdf", "kind": "file", "state": "ok", "file": "b" },
    ] });
    let ItemKind::ReplyFiles { files, .. } = engine::session_item(&v).unwrap().kind else { panic!() };
    assert_eq!(files.iter().map(|f| f.file.clone()).collect::<Vec<_>>(), [Some(id("a")), None]);

    let c = Library(Default::default(), json!({ "files": [
        { "id": id("a"), "state": "ready", "on": "Laptop" }, { "id": id("b"), "state": "away", "on": "Laptop" }, { "id": id("c"), "state": "resting" }, { "id": id("d"), "state": "deleted" },
    ] }));
    let said = engine::library_files(&c, vec![id("a"), "not one".into(), id("b"), id("c")]).await.unwrap();
    assert_eq!(c.0.lock().unwrap().as_slice(), [json!({ "ids": [id("a"), id("b"), id("c")] })]);
    let said: Vec<_> = said.into_iter().map(|f| (f.id, f.state, f.on)).collect();
    // One that wasn't asked after is left out.
    assert_eq!(said, [(id("a"), "ready".into(), Some("Laptop".into())), (id("b"), "away".into(), Some("Laptop".into())), (id("c"), "none".into(), None)]);
    assert!(engine::library_files(&c, vec![]).await.unwrap().is_empty());
    assert_eq!(c.0.lock().unwrap().len(), 1, "nothing to ask, nothing asked");
}

#[tokio::test]
async fn the_small_picture_of_a_sent_one_is_asked_for_by_its_id() {
    let id = format!("k.file_{}", "a".repeat(32));
    let c = Library(Default::default(), json!({ "picture": "QUJD" }));
    assert_eq!(engine::library_preview(&c, &id).await.unwrap(), Some("QUJD".into()));
    assert_eq!(c.0.lock().unwrap().as_slice(), [json!({ "id": id })]);
    for none in [json!({}), json!({ "picture": "?" }), json!({ "picture": "A".repeat(90_001) })] {
        assert_eq!(engine::library_preview(&Library(Default::default(), none), &id).await.unwrap(), None);
    }
}

#[test]
fn what_the_person_attached_comes_with_their_message() {
    let id = format!("file_{}", "a".repeat(32));
    let v = json!({
        "type": "user_message", "seq": 4, "sessionId": "s1", "ts": 5, "threadId": "main", "text": "Look at [Image #1] and [File #1] [File #2]",
        "images": [{ "n": 1, "path": "cat.png", "file": id, "width": 400, "height": 300 }, { "n": 2, "path": "dog.png", "width": 400 }],
        "files": [{ "n": 1, "path": "home/Studio/.moss-received/s1/phone-0/report.pdf", "file": "somewhere" }, { "n": 2, "path": " " }, { "n": 3, "path": "C:\\Users\\a\\b\\plan.txt" }]
    });
    let ItemKind::User { files, .. } = engine::session_item(&v).expect("decodes").kind else { panic!("a user message") };
    let as_is = |n, name: &str, picture, file: Option<String>| ReplyFile { n, name: name.into(), picture, state: "attached".into(), size: None, preview: None, file, width: None, height: None, title: None, caption: None };
    // As it happens it comes with its whole path, in a page read later with its name. One whose id isn't one is shown by its name; one without a name isn't shown.
    // How large a picture is shown is said by both sides or by neither.
    let cat = ReplyFile { width: Some(400), height: Some(300), ..as_is(1, "cat.png", true, Some(id)) };
    assert_eq!(files, vec![cat, as_is(2, "dog.png", true, None), as_is(3, "report.pdf", false, None), as_is(4, "plan.txt", false, None)]);
}

#[test]
fn a_piece_of_a_file_is_taken_only_where_it_belongs() {
    use moss_phone_core::link::file_piece;
    let of = |r: Value, at: u64| file_piece(&r, at).map(|p| (p.size, p.bytes, p.next)).ok();
    assert_eq!(of(json!({ "size": 5, "dataBase64": "QUJD" }), 0), Some((5, b"ABC".to_vec(), Some(3))));
    assert_eq!(of(json!({ "size": 5, "dataBase64": "REU=" }), 3), Some((5, b"DE".to_vec(), None)));
    assert_eq!(of(json!({ "size": 0, "dataBase64": "" }), 0), Some((0, vec![], None)), "an empty file");
    // More than the file has, nothing while there is more, no size, not base64.
    for (r, at) in [(json!({ "size": 5, "dataBase64": "QUJD" }), 3), (json!({ "size": 5, "dataBase64": "" }), 3), (json!({ "dataBase64": "QUJD" }), 0), (json!({ "size": 5, "dataBase64": "?" }), 0)] {
        assert_eq!(of(r, at), None);
    }
    let e = file_piece(&json!({ "name": "a", "why": "Laptop can't be reached now, and that file is there. Try again when it is back." }), 0).unwrap_err();
    assert!(e.to_string().contains("Try again when it is back."), "{e}");
}

/// An environment that answers one method, and what it was asked.
struct Answers(&'static str, std::sync::Mutex<Vec<Value>>, Value);
impl Caller for Answers {
    async fn call_json(&self, method: &'static str, params: Value) -> Result<Value, CoreError> {
        assert_eq!(method, self.0);
        self.1.lock().unwrap().push(params);
        Ok(self.2.clone())
    }
}

#[tokio::test]
async fn the_library_sorts_and_filters_before_paging_and_preserves_a_valid_source() {
    let c = Answers("library.list", Default::default(), json!({ "items": [
        { "id": "a", "name": "a.pdf", "at": 1, "computer": "Studio", "session": "s1" },
        { "id": "b", "name": "b.pdf", "at": 2, "computer": "Studio", "session": "bad/path" },
    ] }));
    let mut ask = engine::LibraryAsk {
        session: Some("s1".into()), computer: Some("Studio".into()), kinds: vec!["document".into()],
        origin: Some("sessions".into()), sort: Some("name".into()), ..Default::default()
    };
    let page = engine::library_list(&c, &ask, Some("after")).await.unwrap();
    assert_eq!(page.items[0].session.as_deref(), Some("s1"));
    assert_eq!(page.items[1].session, None);
    assert_eq!(c.1.lock().unwrap().as_slice(), [json!({"limit":60,"cursor":"after","session":"s1",
        "computer":"Studio","kinds":["document"],"from":"sessions","sort":"name"})]);
    ask.session = Some("not a session".into());
    assert!(engine::library_list(&c, &ask, None).await.is_err());
    assert_eq!(c.1.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn the_librarys_list_space_and_deleting() {
    let id = |c: &str| format!("file_{}", c.repeat(32));
    let c = Answers("library.list", Default::default(), json!({ "more": true, "cursor": "5 k.1", "asking": true, "items": [
        { "id": "k.1", "name": "plan.pdf", "kind": "document", "at": 5, "size": 12, "computer": "Studio", "title": "Trip", "kept": { "files": [id("a"), "b"], "attached": true, "bot": "Alpha" } },
        { "id": "o.s1.made.png", "name": "made.png", "kind": "picture", "at": 4, "computer": "Laptop", "off": true, "session": "s1", "title": "Fix the login" },
        { "id": "p.1", "name": " ", "kind": "file", "at": 3, "computer": "Studio" },
    ] }));
    let page = engine::library_list(&c, &engine::LibraryAsk { words: " plan ".into(), ..Default::default() }, Some("9 k.0")).await.unwrap();
    assert_eq!(c.1.lock().unwrap().as_slice(), [json!({ "limit": 60, "query": "plan", "cursor": "9 k.0" })]);
    let items: Vec<_> = page.items.into_iter().map(|i| (i.name, i.on, i.off, i.of, i.attached, i.kept)).collect();
    assert_eq!(items, [
        ("plan.pdf".into(), "Studio".into(), false, Some("Alpha".into()), true, vec![id("a")]),
        ("made.png".into(), "Laptop".into(), true, Some("Fix the login".to_string()), false, vec![]),
    ]);
    assert_eq!((page.next.as_deref(), page.asking), (Some("5 k.1"), true));

    // Whose, one bot's, the kind and the order go along; what an older engine answers beyond that is left out.
    let c = Answers("library.list", Default::default(), json!({ "more": false, "asking": false, "items": [
        { "id": "k.2", "name": "trip.pdf", "kind": "document", "at": 5, "computer": "Studio", "title": "Luna", "bot": { "id": "luna", "name": "Luna" }, "kept": { "files": [id("a")], "bot": "Luna" } },
        { "id": "o.a1.fix.png", "name": "fix.png", "kind": "picture", "at": 4, "computer": "Studio", "session": "a1", "chat": true, "title": "Fix it", "bot": { "id": "luna", "name": "Luna" } },
        { "id": "p.Studio/letter.docx", "name": "letter.docx", "kind": "document", "at": 3, "computer": "Studio", "own": { "folder": "MOSS/Library" } },
    ] }));
    let names = |p: engine::LibraryPage| p.items.into_iter().map(|i| (i.name, i.session, i.chat, i.bot)).collect::<Vec<_>>();
    let ask = |by: &str| engine::LibraryAsk { by: Some(by.into()), ..Default::default() };
    assert_eq!(names(engine::library_list(&c, &ask("bots"), None).await.unwrap()), [("trip.pdf".to_string(), None, false, Some("luna".to_string()))]);
    assert_eq!(names(engine::library_list(&c, &ask("sessions"), None).await.unwrap()), [("fix.png".to_string(), Some("a1".to_string()), true, Some("luna".to_string()))]);
    assert_eq!(names(engine::library_list(&c, &ask("person"), None).await.unwrap()), [("letter.docx".to_string(), None, false, None)]);
    let all = engine::LibraryAsk { words: String::new(), kinds: vec!["picture".into()], by: None, bot: Some("luna".into()), sort: Some("name".into()), ..Default::default() };
    assert_eq!(engine::library_list(&c, &all, None).await.unwrap().items.len(), 2);
    assert_eq!(c.1.lock().unwrap().last(), Some(&json!({ "limit": 60, "kinds": ["picture"], "bot": "luna", "sort": "name" })));

    let scoped = engine::LibraryAsk {
        session: Some("a1".into()), computer: Some("Studio".into()), origin: Some("sessions".into()),
        by: Some("sessions".into()), ..all
    };
    let page = engine::library_list(&c, &scoped, Some("after")).await.unwrap();
    assert_eq!(names(page), [("fix.png".to_string(), Some("a1".to_string()), true, Some("luna".to_string()))]);
    assert_eq!(c.1.lock().unwrap().last(), Some(&json!({ "limit": 60, "kinds": ["picture"], "bot": "luna", "sort": "name",
        "session": "a1", "computer": "Studio", "from": "sessions", "by": "sessions", "cursor": "after" })));

    let c = Answers("library.space", Default::default(), json!({ "on": "Studio", "bytes": 1.5e9, "files": 3, "waiting": [{ "computer": "Laptop", "files": 2, "bytes": 5 }] }));
    let s = engine::library_space(&c).await.unwrap();
    assert_eq!((s.on.as_str(), s.bytes, s.waiting), ("Studio", 1_500_000_000, 2));

    let c = Answers("library.remove", Default::default(), json!({ "ok": true }));
    engine::library_remove(&c, vec![id("a"), "b".into()]).await.unwrap();
    assert_eq!(c.1.lock().unwrap().as_slice(), [json!({ "files": [id("a")] })]);
    assert!(engine::library_remove(&c, vec!["b".into()]).await.is_err());
}
