//! The card that asks to unlock an environment's screen (engine: approvals/unlock-card.ts): what it needs to be drawn, and the password typed on it,
//! sealed here to the environment it opens. The environment this phone talks to may be another one: it passes on what it can't open.
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::Aes256Gcm;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use curve25519_dalek::montgomery::MontgomeryPoint;
use hkdf::Hkdf;
use serde_json::{json, Value};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::engine::Caller;
use crate::error::CoreError;

/// What such a card is drawn with. No password is ever in it.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct UnlockAbout {
    pub computer: String,
    /// The card has a field for the password.
    pub field: bool,
    /// That environment keeps one: "Always allow" can go with the field left empty. False from an older engine.
    pub kept: bool,
    /// What the password is bound and sealed to.
    pub ask: String,
    pub key: String,
}

/// How a typed password went: nil, it was taken; else the card's own words for why not.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct UnlockEntered {
    pub ok: bool,
    pub say: Option<String>,
}

const INFO: &[u8] = b"moss unlock v1";

pub(crate) fn about_of(r: &Value) -> Option<UnlockAbout> {
    let c = r.get("card")?;
    let text = |k: &str| c.get(k).and_then(Value::as_str);
    let ask = text("ask").filter(|s| s.len() == 24 && s.bytes().all(|b| b.is_ascii_hexdigit()))?;
    let key = text("key").filter(|s| key_of(s).is_some())?;
    let computer = text("computer").filter(|s| !s.is_empty() && s.encode_utf16().count() <= 256)?;
    Some(UnlockAbout { computer: crate::visible::sealed_escape(computer, true), field: c.get("field")?.as_bool()?, kept: c.get("kept").and_then(Value::as_bool).unwrap_or(false), ask: ask.into(), key: key.into() })
}

fn key_of(s: &str) -> Option<[u8; 32]> {
    URL_SAFE_NO_PAD.decode(s).ok()?.try_into().ok()
}

fn need_card(card: &str) -> Result<(), CoreError> {
    if card.is_empty() || card.len() > 128 { Err(CoreError::invalid("not a card")) } else { Ok(()) }
}

pub async fn about(c: &impl Caller, card: &str) -> Result<Option<UnlockAbout>, CoreError> {
    need_card(card)?;
    Ok(about_of(&c.call_json("unlock.about", json!({ "card": card })).await?))
}

/// `keep` is for an engine from before "Always allow", which says itself whether the password is kept.
pub async fn enter(c: &impl Caller, card: &str, about: &UnlockAbout, password: String, keep: bool) -> Result<UnlockEntered, CoreError> {
    let password = Zeroizing::new(password);
    need_card(card)?;
    if password.is_empty() || password.encode_utf16().count() > 1024 {
        return Err(CoreError::invalid("invalid private entry"));
    }
    let to = key_of(&about.key).ok_or_else(|| CoreError::invalid("no key to seal to"))?;
    let mut ephemeral = Zeroizing::new([0u8; 32]);
    getrandom::fill(ephemeral.as_mut()).map_err(|_| CoreError::refused("private entry not confirmed"))?;
    let sealed = seal(&to, &ephemeral, about.ask.as_bytes(), password.as_bytes()).ok_or_else(|| CoreError::invalid("no key to seal to"))?;
    // No remote error text comes back.
    let r = c.call_json("unlock.enter", json!({ "card": card, "sealed": sealed, "keep": keep })).await.map_err(|_| CoreError::refused("private entry not confirmed"))?;
    let ok = r.get("ok").and_then(Value::as_bool).ok_or_else(|| CoreError::protocol("invalid unlock.enter response"))?;
    let say = r.get("say").and_then(Value::as_str).filter(|s| s.encode_utf16().count() <= 300).map(|s| crate::visible::sealed_escape(s, false));
    Ok(UnlockEntered { ok, say: if ok { None } else { say } })
}

/// HPKE (RFC 9180), base mode, single shot: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-256-GCM, as the engine opens it (identity/box-key.ts):
/// base64url of the sender's one-time public key and the ciphertext. None for a key that is no usable one.
pub fn seal(to: &[u8; 32], ephemeral: &[u8; 32], aad: &[u8], plain: &[u8]) -> Option<String> {
    let enc = MontgomeryPoint::mul_base_clamped(*ephemeral).to_bytes();
    let dh = Zeroizing::new(MontgomeryPoint(*to).mul_clamped(*ephemeral).to_bytes());
    if dh.iter().all(|b| *b == 0) { return None; }
    const KEM: &[u8] = b"KEM\x00\x20";
    const HPKE: &[u8] = b"HPKE\x00\x20\x00\x01\x00\x02";
    let context = [&enc[..], &to[..]].concat();
    let shared: Zeroizing<[u8; 32]> = expand(&extract(KEM, &[], b"eae_prk", dh.as_ref()), KEM, b"shared_secret", &context);
    let mut schedule = vec![0u8];
    schedule.extend_from_slice(&extract(HPKE, &[], b"psk_id_hash", &[]).0);
    schedule.extend_from_slice(&extract(HPKE, &[], b"info_hash", INFO).0);
    let secret = extract(HPKE, shared.as_ref(), b"secret", &[]);
    let key: Zeroizing<[u8; 32]> = expand(&secret, HPKE, b"key", &schedule);
    let nonce: Zeroizing<[u8; 12]> = expand(&secret, HPKE, b"base_nonce", &schedule);
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).ok()?;
    let sealed = cipher.encrypt(aes_gcm::Nonce::from_slice(nonce.as_ref()), Payload { msg: plain, aad }).ok()?;
    Some(URL_SAFE_NO_PAD.encode([&enc[..], &sealed[..]].concat()))
}

struct Prk([u8; 32], Hkdf<Sha256>);

fn extract(suite: &[u8], salt: &[u8], label: &[u8], ikm: &[u8]) -> Prk {
    let labeled = Zeroizing::new([b"HPKE-v1", suite, label, ikm].concat());
    let (prk, hk) = Hkdf::<Sha256>::extract(Some(salt), &labeled);
    Prk(prk.into(), hk)
}

fn expand<const N: usize>(prk: &Prk, suite: &[u8], label: &[u8], info: &[u8]) -> Zeroizing<[u8; N]> {
    let mut out = Zeroizing::new([0u8; N]);
    let labeled = [&(N as u16).to_be_bytes()[..], b"HPKE-v1", suite, label, info].concat();
    prk.1.expand(&labeled, out.as_mut()).expect("shorter than HKDF's most");
    out
}
