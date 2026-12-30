//! One registration key per app install, separate from every pairing and answer key.
//! Only the authenticated link sees the token and the returned per-environment AES key.
use crate::{bytes, engine::Caller, keys::Ed25519Key, CoreError, PairedComputer};
use serde_json::{json, Value};
use zeroize::Zeroizing;

#[derive(uniffi::Record)]
pub struct PushKey {
    pub kid: String,
    pub key: Vec<u8>,
}

/// What waits for the person in this phone's app: how many things, for the app's icon, and what they are about (a bot's
/// id, else a session's). `waits` is none where there are too many to name, and from an engine that doesn't say.
#[derive(uniffi::Record, Debug, Clone, PartialEq, Eq)]
pub struct PushWaiting {
    pub badge: u32,
    pub waits: Option<Vec<String>>,
}

fn unavailable() -> CoreError {
    CoreError::refused("Notifications need a set-up step")
}

async fn exchange(c: &impl Caller, params: Value) -> Result<Value, CoreError> {
    let v = c.call_json("phone.push", params).await.map_err(|_| unavailable())?;
    if v["v"] != 1 {
        return Err(unavailable());
    }
    Ok(v)
}

/// None from an engine that doesn't say what waits.
pub(crate) async fn presence(c: &impl Caller, front: bool, off: bool) -> Result<Option<PushWaiting>, CoreError> {
    let v = exchange(c, json!({"v":1, "front":front, "off":off})).await?;
    Ok(v["badge"].as_u64().map(|n| PushWaiting {
        badge: n.min(99_999) as u32,
        waits: v["waits"].as_array().map(|w| w.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()),
    }))
}

pub(crate) async fn register(
    c: &impl Caller,
    peer: &PairedComputer,
    phone: &str,
    seed: Vec<u8>,
    token: String,
    environment: String,
) -> Result<PushKey, CoreError> {
    let signing = Ed25519Key::from_seed_slice(&Zeroizing::new(seed)).ok_or_else(unavailable)?;
    let ctx = exchange(c, json!({"v":1})).await?;
    let account = ctx["account"].as_str().ok_or_else(unavailable)?;
    if ctx["status"] != "ready" || ctx["phone"] != phone || ctx["device"] != peer.id
        || !matches!(environment.as_str(), "sandbox" | "production" | "fcm")
        || account.bytes().any(|b| !b.is_ascii_graphic()) || token.bytes().any(|b| !b.is_ascii_graphic())
    {
        return Err(unavailable());
    }
    let at = crate::pairing::now_ms() as i64;
    let app = peer.app.wire();
    let statement = ["moss/phone-push/1", account, &peer.id, phone, app, &environment, &token, &at.to_string()].join("\n");
    let r = exchange(c, json!({"v":1, "registration":{
        "app":app, "env":environment, "token":token, "at":at,
        "publicKey":bytes::b64url(&signing.public()), "signature":bytes::b64url(&signing.sign(statement.as_bytes()))
    }})).await?;
    let kid = r["kid"].as_str().ok_or_else(unavailable)?;
    let key = r["key"].as_str().and_then(bytes::from_b64url).ok_or_else(unavailable)?;
    if r["status"] != "registered" || key.len() != 32 || bytes::from_b64url(kid).is_none_or(|b| b.len() != 16) {
        return Err(unavailable());
    }
    Ok(PushKey { kid: kid.to_owned(), key })
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Link;
    impl Caller for Link {
        async fn call_json(&self, method: &'static str, params: Value) -> Result<Value, CoreError> {
            assert_eq!(method, "phone.push");
            assert_eq!(params["v"], 1);
            let Some(r) = params.get("registration") else {
                return Ok(json!({"v":1,"status":"ready","account":"demo","device":"studio","phone":"mobile"}));
            };
            let signed = format!("moss/phone-push/1\ndemo\nstudio\nmobile\nmoss\nsandbox\nexample\n{}", r["at"]);
            let raw = |k: &str| bytes::from_b64url(r[k].as_str().unwrap()).unwrap();
            assert!(crate::keys::verify_ed25519(&raw("publicKey"), signed.as_bytes(), &raw("signature")));
            Ok(json!({"v":1,"status":"registered","kid":bytes::b64url(&bytes::random::<16>()),"key":bytes::b64url(&bytes::random::<32>())}))
        }
    }

    struct Says(Value);
    impl Caller for Says {
        async fn call_json(&self, _method: &'static str, params: Value) -> Result<Value, CoreError> {
            assert_eq!(params, json!({"v":1,"front":true,"off":false}));
            Ok(self.0.clone())
        }
    }

    #[tokio::test]
    async fn the_answer_to_presence_says_what_waits() {
        let ask = |v: Value| async move { presence(&Says(v), true, false).await.unwrap() };
        let waits = |badge, w: &[&str]| Some(PushWaiting { badge, waits: Some(w.iter().map(|x| x.to_string()).collect()) });
        assert_eq!(ask(json!({"v":1,"status":"ready","badge":2,"waits":["luna","s_1"]})).await, waits(2, &["luna", "s_1"]));
        assert_eq!(ask(json!({"v":1,"status":"ready","badge":0,"waits":[]})).await, waits(0, &[]));
        assert_eq!(ask(json!({"v":1,"status":"ready","badge":90})).await, Some(PushWaiting { badge: 90, waits: None }));
        assert_eq!(ask(json!({"v":1,"status":"ready"})).await, None);
    }

    #[tokio::test]
    async fn registration_binds_both_ends_and_app() {
        let peer = PairedComputer {
            id: "studio".into(), name: "Studio".into(), public_key: String::new(), relay: None, addrs: vec![],
            pair_id: None, group: None, app: crate::PhoneApp::Moss, paired_at: 1,
        };
        let request = |id| register(&Link, &peer, id, bytes::random::<32>().to_vec(), "example".into(), "sandbox".into());
        assert_eq!(request("mobile").await.unwrap().key.len(), 32);
        assert!(request("different").await.is_err());
    }
}
