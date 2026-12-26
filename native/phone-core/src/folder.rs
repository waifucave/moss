//! The MOSS folder on this phone, served to the agents of the person's paired computers (`packages/protocol/src/phone-files.ts`):
//! eight calls over one folder the app names, which the person sees in the phone's own Files app. Nothing outside it is reached: a
//! path is taken part by part, and one that is absolute, climbs, or goes through a link is refused here, whoever asks.
//!
//! Bytes that arrive wait in a folder of the app's own (`uploads`) until the file is whole, so the person never sees half a file, and
//! what broke off goes on where it stopped. What is asked, and whether the person was asked first, is decided on the computer.

use std::{
    fs,
    io::{ErrorKind, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

/// The most bytes one read answers (`PHONE_FILES_PIECE_BYTES`), and the most entries one listing does.
const PIECE: usize = 384 * 1024;
const LIST_MAX: usize = 1_000;
/// An upload nobody went on with is dropped after this.
const UPLOAD_KEPT: Duration = Duration::from_secs(24 * 60 * 60);

/// The folder an app serves.
#[derive(Clone, Debug, uniffi::Record)]
pub struct PhoneFolder {
    /// The folder the person sees.
    pub root: String,
    /// A folder of the app's own, outside `root`, for files that are still arriving.
    pub uploads: String,
    /// Names at the top of `root` that are the system's and not the person's files (the iPhone's `Inbox`, `.Trash`): to a computer
    /// they aren't there.
    pub hidden: Vec<String>,
}

#[derive(Debug, PartialEq)]
pub struct Refused {
    pub code: &'static str,
    pub message: String,
}
type Answer<T> = Result<T, Refused>;

fn no<T>(code: &'static str, message: impl Into<String>) -> Answer<T> {
    Err(Refused { code, message: message.into() })
}
fn io(e: std::io::Error, path: &str) -> Refused {
    match e.kind() {
        ErrorKind::NotFound => Refused { code: "not_found", message: format!("{path} doesn't exist") },
        ErrorKind::AlreadyExists => Refused { code: "conflict", message: format!("{path} already exists") },
        ErrorKind::StorageFull => Refused { code: "full", message: "the phone has no room for it".into() },
        // The system's words can name a place of the app's own: the kind says enough.
        k => Refused { code: "failed", message: format!("{path}: {k}") },
    }
}

fn millis(t: std::io::Result<SystemTime>) -> u64 {
    t.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

impl PhoneFolder {
    /// The parts of a path in the folder; none for the folder itself.
    fn parts<'a>(&self, path: &'a str) -> Answer<Vec<&'a str>> {
        if path.is_empty() {
            return Ok(vec![]);
        }
        let parts: Vec<&str> = path.split('/').collect();
        if path.len() > 4096 || path.contains('\\') || path.contains('\0') || parts.iter().any(|p| p.is_empty() || *p == "." || *p == "..") {
            return no("outside", format!("{} isn't a path in the MOSS folder", path.chars().take(200).collect::<String>()));
        }
        if self.hidden.iter().any(|h| h.eq_ignore_ascii_case(parts[0])) {
            return no("not_found", format!("{path} doesn't exist"));
        }
        Ok(parts)
    }

    /// Where a path is on the disk. No part of it may be a link: a link leads somewhere else.
    fn place(&self, path: &str) -> Answer<PathBuf> {
        let mut at = PathBuf::from(&self.root);
        for part in self.parts(path)? {
            at.push(part);
            match fs::symlink_metadata(&at) {
                Ok(m) if m.file_type().is_symlink() => return no("outside", format!("{path} goes through a link, which leads out of the MOSS folder")),
                Ok(_) => {}
                Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {}
                Err(e) => return Err(io(e, path)),
            }
        }
        Ok(at)
    }

    /// The same for a file or folder that is named: never the MOSS folder itself.
    fn named(&self, path: &str) -> Answer<PathBuf> {
        if path.is_empty() {
            return no("invalid", "name a file or a folder in the MOSS folder");
        }
        self.place(path)
    }

    fn entry(&self, path: &str, at: &Path) -> Answer<Option<Value>> {
        let m = match fs::symlink_metadata(at) {
            Ok(m) => m,
            // A path below a file is nothing that is there.
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => return Ok(None),
            Err(e) => return Err(io(e, path)),
        };
        let (kind, size) = if m.is_file() { ("file", m.len()) } else if m.is_dir() { ("dir", 0) } else { ("other", 0) };
        Ok(Some(json!({ "path": path, "type": kind, "size": size, "modifiedAt": millis(m.modified()) })))
    }

    fn there(&self, path: &str, at: &Path) -> Answer<Value> {
        self.entry(path, at)?.ok_or_else(|| Refused { code: "not_found", message: format!("{path} doesn't exist") })
    }

    fn list(&self, path: &str, after: Option<&str>) -> Answer<Value> {
        let at = self.place(path)?;
        let mut names: Vec<String> = Vec::new();
        for e in fs::read_dir(&at).map_err(|e| io(e, path))? {
            let Ok(name) = e.map_err(|e| io(e, path))?.file_name().into_string() else { continue };
            if (path.is_empty() && self.hidden.iter().any(|h| h.eq_ignore_ascii_case(&name))) || name.contains('\\') || after.is_some_and(|a| name.as_str() <= a) {
                continue;
            }
            names.push(name);
        }
        names.sort();
        let more = names.len() > LIST_MAX;
        names.truncate(LIST_MAX);
        let mut entries = Vec::with_capacity(names.len());
        for name in names {
            let rel = if path.is_empty() { name.clone() } else { format!("{path}/{name}") };
            // One that went away meanwhile is left out.
            if let Some(e) = self.entry(&rel, &at.join(&name))? {
                entries.push(e);
            }
        }
        Ok(json!({ "entries": entries, "more": more }))
    }

    fn read(&self, path: &str, offset: u64, length: u64) -> Answer<Value> {
        let at = self.named(path)?;
        let mut f = fs::File::open(&at).map_err(|e| io(e, path))?;
        let m = f.metadata().map_err(|e| io(e, path))?;
        if !m.is_file() {
            return no("invalid", format!("{path} isn't a file"));
        }
        f.seek(SeekFrom::Start(offset)).map_err(|e| io(e, path))?;
        let mut out = Vec::new();
        f.take(length.min(PIECE as u64)).read_to_end(&mut out).map_err(|e| io(e, path))?;
        Ok(json!({ "data": STANDARD.encode(&out), "size": m.len() }))
    }

    /// Where an upload waits, by its id: letters, digits and hyphens only.
    fn waiting(&self, upload: &str) -> Answer<PathBuf> {
        if upload.is_empty() || upload.len() > 64 || !upload.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return no("invalid", "that isn't an upload's id");
        }
        Ok(Path::new(&self.uploads).join(upload))
    }

    fn upload(&self, upload: &str, offset: u64, data: &str) -> Answer<Value> {
        let at = self.waiting(upload)?;
        let bytes = STANDARD.decode(data).map_err(|_| Refused { code: "invalid", message: "the bytes of an upload are base64".into() })?;
        fs::create_dir_all(&self.uploads).map_err(|e| io(e, "the upload"))?;
        let have = fs::metadata(&at).map_or(0, |m| m.len());
        if bytes.is_empty() && have == 0 {
            self.drop_old();
        }
        if offset != have {
            return Ok(json!({ "have": have }));
        }
        let mut f = fs::OpenOptions::new().create(true).append(true).open(&at).map_err(|e| io(e, "the upload"))?;
        if let Err(e) = f.write_all(&bytes) {
            // Half a piece is taken back, so `have` is always whole pieces.
            let _ = f.set_len(have);
            return Err(io(e, "the upload"));
        }
        Ok(json!({ "have": have + bytes.len() as u64 }))
    }

    fn drop_old(&self) {
        let Ok(all) = fs::read_dir(&self.uploads) else { return };
        for e in all.flatten() {
            if e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|a| a > UPLOAD_KEPT)) {
                let _ = fs::remove_file(e.path());
            }
        }
    }

    fn commit(&self, upload: &str, path: &str, size: u64, replace: bool) -> Answer<Value> {
        let from = self.waiting(upload)?;
        let at = self.named(path)?;
        let f = fs::OpenOptions::new().append(true).open(&from).map_err(|e| io(e, "the upload"))?;
        if f.metadata().map_or(0, |m| m.len()) != size {
            return no("invalid", "that file hasn't arrived whole");
        }
        f.sync_all().map_err(|e| io(e, path))?;
        drop(f);
        if let Some(there) = self.entry(path, &at)? {
            if !replace || there["type"] != "file" {
                return no("conflict", format!("{path} already exists"));
            }
        }
        self.parents(&at, path)?;
        if !replace {
            // By a second name, which refuses one that is taken; where the system has none, the look above stands.
            match fs::hard_link(&from, &at) {
                Ok(()) => {
                    let _ = fs::remove_file(&from);
                    return Ok(json!({ "entry": self.there(path, &at)? }));
                }
                Err(e) if e.kind() == ErrorKind::AlreadyExists => return no("conflict", format!("{path} already exists")),
                Err(_) => {}
            }
        }
        fs::rename(&from, &at).map_err(|e| io(e, path))?;
        Ok(json!({ "entry": self.there(path, &at)? }))
    }

    fn parents(&self, at: &Path, path: &str) -> Answer<()> {
        at.parent().map_or(Ok(()), |p| fs::create_dir_all(p).map_err(|e| io(e, path)))
    }

    fn mkdir(&self, path: &str) -> Answer<Value> {
        let at = self.named(path)?;
        fs::create_dir_all(&at).map_err(|e| io(e, path))?;
        Ok(json!({ "entry": self.there(path, &at)? }))
    }

    fn mv(&self, from: &str, to: &str) -> Answer<Value> {
        let (a, b) = (self.named(from)?, self.named(to)?);
        self.there(from, &a)?;
        // Another case of the same name is the same file on the iPhone's disk: a rename, not a clash.
        let same = from.to_lowercase() == to.to_lowercase() && from != to;
        if !same && self.entry(to, &b)?.is_some() {
            return no("conflict", format!("{to} already exists"));
        }
        if b.starts_with(&a) && a != b {
            return no("invalid", format!("{to} is inside {from}"));
        }
        self.parents(&b, to)?;
        fs::rename(&a, &b).map_err(|e| io(e, from))?;
        Ok(json!({ "entry": self.there(to, &b)? }))
    }

    fn remove(&self, path: &str) -> Answer<Value> {
        let at = self.named(path)?;
        let Some(e) = self.entry(path, &at)? else { return Ok(json!({ "removed": false })) };
        let gone = if e["type"] == "dir" { fs::remove_dir_all(&at) } else { fs::remove_file(&at) };
        gone.map_err(|e| io(e, path))?;
        Ok(json!({ "removed": true }))
    }

    fn serve(&self, method: &str, p: &Value) -> Answer<Value> {
        fn text<'a>(p: &'a Value, k: &str) -> Answer<&'a str> {
            p.get(k).and_then(Value::as_str).ok_or_else(|| Refused { code: "invalid", message: format!("{k} is missing") })
        }
        let number = |k: &str| p.get(k).and_then(Value::as_u64).ok_or_else(|| Refused { code: "invalid", message: format!("{k} is missing") });
        match method {
            "files.list" => self.list(text(p, "path")?, p.get("after").and_then(Value::as_str)),
            "files.stat" => {
                let path = text(p, "path")?;
                match self.place(path) {
                    Ok(at) => Ok(json!({ "entry": self.entry(path, &at)? })),
                    Err(e) if e.code == "not_found" => Ok(json!({ "entry": null })),
                    Err(e) => Err(e),
                }
            }
            "files.read" => self.read(text(p, "path")?, number("offset")?, number("length")?),
            "files.upload" => self.upload(text(p, "upload")?, number("offset")?, text(p, "data")?),
            "files.commit" => self.commit(text(p, "upload")?, text(p, "path")?, number("size")?, p.get("replace") == Some(&Value::Bool(true))),
            "files.mkdir" => self.mkdir(text(p, "path")?),
            "files.move" => self.mv(text(p, "from")?, text(p, "to")?),
            "files.remove" => self.remove(text(p, "path")?),
            _ => no("invalid", "a phone's MOSS folder serves no such call"),
        }
    }

    /// The answer to one message, or None for one that is no request.
    pub(crate) fn answer(&self, frame: &[u8]) -> Option<Vec<u8>> {
        let m: Value = serde_json::from_slice(frame).ok()?;
        let id = m.get("id")?.as_u64()?;
        let none = json!({});
        let out = match self.serve(m.get("method")?.as_str()?, m.get("params").unwrap_or(&none)) {
            Ok(value) => json!({ "id": id, "ok": true, "value": value }),
            Err(e) => json!({ "id": id, "ok": false, "error": { "code": e.code, "message": e.message.chars().take(1_000).collect::<String>() } }),
        };
        serde_json::to_vec(&out).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Here(PathBuf, PhoneFolder);
    impl Drop for Here {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn here(name: &str) -> Here {
        let top = std::env::temp_dir().join(format!("moss-phone-folder-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        fs::create_dir_all(top.join("MOSS")).unwrap();
        let f = PhoneFolder { root: top.join("MOSS").to_string_lossy().into(), uploads: top.join("arriving").to_string_lossy().into(), hidden: vec!["Inbox".into(), ".Trash".into()] };
        Here(top, f)
    }
    impl Here {
        fn ask(&self, method: &str, params: Value) -> Value {
            serde_json::from_slice(&self.1.answer(&serde_json::to_vec(&json!({ "id": 7, "method": method, "params": params })).unwrap()).unwrap()).unwrap()
        }
        fn put(&self, path: &str, text: &str, replace: bool) -> Value {
            // An upload is named by what it carries, as the engine names it.
            let upload = format!("u-{text}");
            self.ask("files.upload", json!({ "upload": upload, "offset": 0, "data": STANDARD.encode(text) }));
            self.ask("files.commit", json!({ "upload": upload, "path": path, "size": text.len(), "replace": replace }))
        }
        fn code(&self, method: &str, params: Value) -> String {
            self.ask(method, params)["error"]["code"].as_str().unwrap_or("ok").into()
        }
    }

    #[test]
    fn a_phone_file_stays_opaque_to_an_older_reader() {
        let h = here("newer");
        let body = br#"{"choice":"future","rows":[{"next":1}]}"#;
        h.ask("files.upload", json!({"upload":"one", "offset":0, "data":STANDARD.encode(body), "later":true}));
        h.ask("files.commit", json!({"upload":"one", "path":"note.json", "size":body.len(), "replace":false}));
        let read = h.ask("files.read", json!({"path":"note.json", "offset":0, "length":100, "later":true}));
        assert_eq!(read["value"]["data"], STANDARD.encode(body));
        assert_ne!(h.code("files.later", json!({"path":"note.json"})), "ok");
    }

    #[test]
    fn a_file_is_written_and_read_back() {
        let h = here("back");
        let e = h.put("notes/today.txt", "milk", true);
        assert_eq!((e["id"].as_u64(), e["value"]["entry"]["path"].as_str(), e["value"]["entry"]["size"].as_u64()), (Some(7), Some("notes/today.txt"), Some(4)));
        let r = h.ask("files.read", json!({ "path": "notes/today.txt", "offset": 1, "length": 100 }));
        assert_eq!((r["value"]["data"].as_str(), r["value"]["size"].as_u64()), (Some(STANDARD.encode("ilk").as_str()), Some(4)));
        let l = h.ask("files.list", json!({ "path": "" }));
        assert_eq!((l["value"]["entries"][0]["path"].as_str(), l["value"]["entries"][0]["type"].as_str(), l["value"]["more"].as_bool()), (Some("notes"), Some("dir"), Some(false)));
    }

    #[test]
    fn a_path_outside_the_folder_is_refused() {
        let h = here("outside");
        fs::write(h.0.join("private.txt"), "x").unwrap();
        for path in ["../private.txt", "/etc/hosts", "a/../../private.txt", "a//b", "./a", "a\\b"] {
            for (method, params) in [
                ("files.stat", json!({ "path": path })), ("files.list", json!({ "path": path })), ("files.read", json!({ "path": path, "offset": 0, "length": 9 })),
                ("files.mkdir", json!({ "path": path })), ("files.move", json!({ "from": path, "to": "b" })), ("files.remove", json!({ "path": path })),
            ] {
                assert_eq!(h.code(method, params), "outside", "{method} {path}");
            }
            assert_eq!(h.put(path, "y", true)["error"]["code"], "outside");
        }
        assert_eq!(fs::read_to_string(h.0.join("private.txt")).unwrap(), "x");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_folder_is_not_followed() {
        let h = here("link");
        fs::write(h.0.join("private.txt"), "x").unwrap();
        std::os::unix::fs::symlink(&h.0, h.0.join("MOSS/out")).unwrap();
        assert_eq!(h.code("files.read", json!({ "path": "out/private.txt", "offset": 0, "length": 9 })), "outside");
        assert_eq!(h.code("files.list", json!({ "path": "out" })), "outside");
    }

    #[test]
    fn the_folder_itself_stays() {
        let h = here("itself");
        assert_eq!(h.code("files.remove", json!({ "path": "" })), "invalid");
        assert_eq!(h.code("files.move", json!({ "from": "", "to": "b" })), "invalid");
        assert_eq!(h.ask("files.stat", json!({ "path": "" }))["value"]["entry"]["type"], "dir");
    }

    #[test]
    fn an_upload_goes_on_where_it_stopped_and_shows_only_when_whole() {
        let h = here("resume");
        let up = |offset: u64, text: &str| h.ask("files.upload", json!({ "upload": "big-1", "offset": offset, "data": STANDARD.encode(text) }))["value"]["have"].as_u64();
        assert_eq!(up(0, "abc"), Some(3));
        // Asked again after a break: what is there, and a piece that had arrived is not written twice.
        assert_eq!(up(0, ""), Some(3));
        assert_eq!(up(0, "abc"), Some(3));
        assert_eq!(h.code("files.commit", json!({ "upload": "big-1", "path": "a.txt", "size": 6, "replace": false })), "invalid");
        assert_eq!(h.ask("files.list", json!({ "path": "" }))["value"]["entries"], json!([]));
        assert_eq!(up(3, "def"), Some(6));
        assert_eq!(h.code("files.commit", json!({ "upload": "big-1", "path": "a.txt", "size": 6, "replace": false })), "ok");
        assert_eq!(fs::read_to_string(h.0.join("MOSS/a.txt")).unwrap(), "abcdef");
        assert_eq!(fs::read_dir(h.0.join("arriving")).unwrap().count(), 0);
        assert_eq!(h.code("files.upload", json!({ "upload": "../x", "offset": 0, "data": "" })), "invalid");
    }

    #[test]
    fn a_name_that_is_taken_is_kept_unless_it_is_to_be_replaced() {
        let h = here("taken");
        h.put("a.txt", "old", true);
        assert_eq!(h.put("a.txt", "new", false)["error"]["code"], "conflict");
        assert_eq!(fs::read_to_string(h.0.join("MOSS/a.txt")).unwrap(), "old");
        h.ask("files.mkdir", json!({ "path": "b" }));
        assert_eq!(h.put("b", "x", true)["error"]["code"], "conflict");
        assert_eq!(h.code("files.move", json!({ "from": "a.txt", "to": "b" })), "conflict");
        assert_eq!(h.code("files.move", json!({ "from": "a.txt", "to": "b/c.txt" })), "ok");
        assert_eq!(h.code("files.move", json!({ "from": "b", "to": "b/d" })), "invalid");
        assert_eq!(h.ask("files.remove", json!({ "path": "b" }))["value"]["removed"], true);
        assert_eq!(h.ask("files.remove", json!({ "path": "b" }))["value"]["removed"], false);
    }

    #[test]
    fn the_systems_own_folders_are_not_there() {
        let h = here("hidden");
        fs::create_dir_all(h.0.join("MOSS/Inbox")).unwrap();
        fs::write(h.0.join("MOSS/Inbox/mail.pdf"), "x").unwrap();
        assert_eq!(h.ask("files.list", json!({ "path": "" }))["value"]["entries"], json!([]));
        assert_eq!(h.ask("files.stat", json!({ "path": "Inbox/mail.pdf" }))["value"]["entry"], Value::Null);
        assert_eq!(h.code("files.read", json!({ "path": "Inbox/mail.pdf", "offset": 0, "length": 9 })), "not_found");
    }

    #[test]
    fn a_long_listing_comes_in_pages_and_no_other_call_is_served() {
        let h = here("pages");
        for i in 0..LIST_MAX + 5 {
            fs::write(h.0.join(format!("MOSS/{i:05}")), "").unwrap();
        }
        let first = h.ask("files.list", json!({ "path": "" }));
        assert_eq!((first["value"]["entries"].as_array().unwrap().len(), first["value"]["more"].as_bool()), (LIST_MAX, Some(true)));
        let rest = h.ask("files.list", json!({ "path": "", "after": format!("{:05}", LIST_MAX - 1) }));
        assert_eq!((rest["value"]["entries"].as_array().unwrap().len(), rest["value"]["more"].as_bool()), (5, Some(false)));
        assert_eq!(h.code("photos.list", json!({})), "invalid");
        assert_eq!(h.1.answer(b"not json"), None);
    }
}
