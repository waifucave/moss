//! Introduce the other installed app without sharing either app's identity. The host supplies
//! a device-only SecretStorage scoped to one computer, accessible only to the two signed apps.
//! The grant is useless without its separate enrollment seed. Neither pairing's secrets go there.

use std::{sync::Arc, time::Duration};
use zeroize::Zeroizing;
use crate::{
    bytes, cbor::{decode, encode, Cbor}, computers, keys::{device_id_for, Ed25519Key},
    net::{self, Target}, pairing, runtime, CoreError, PairedComputer, PhoneApp, PhoneCore, SecretStorage,
};

const ITEM: &str = "phone-app-grant-v1";
const STEP: Duration = Duration::from_secs(30);

fn statement(host: &str, parent: &str, app: PhoneApp, key: &[u8]) -> Vec<u8> {
    encode(&Cbor::Array(vec![
        Cbor::text("moss/phone-grant/1"), Cbor::text(host), Cbor::text(parent), Cbor::text(app.wire()), Cbor::bytes(key),
    ]))
}

fn missing() -> CoreError {
    CoreError::refused("no matching phone app invitation on this device")
}

// The environment may only know its local address. Retain the phone's routes from the
// authenticated introduction for both the pairing dial and future cold starts. The live
// endpoint's path cache goes away when the app reopens the newly paired host slot.
fn companion_offer(mut offer: pairing::Offer, target: Target) -> Result<pairing::Offer, CoreError> {
    if offer.host_key != target.key { return Err(missing()); }
    for addr in target.addrs {
        if !offer.lan.contains(&addr) && !offer.direct.contains(&addr) {
            offer.lan.push(addr);
        }
    }
    offer.relay = offer.relay.or(target.relay);
    Ok(offer)
}

#[uniffi::export]
impl PhoneCore {
    /// After an interactive pairing. The caller scopes shared storage by host id. No key is returned to the UI.
    pub fn share_phone_pairing(&self, computer_id: String, shared: Arc<dyn SecretStorage>) -> Result<(), CoreError> {
        let c = self.paired_computers()?.into_iter().find(|c| c.id == computer_id && c.pair_id.is_some()).ok_or_else(missing)?;
        let other = match c.app { PhoneApp::Moss => PhoneApp::Code, PhoneApp::Code => PhoneApp::Moss };
        let me = self.ident();
        let enrollment = Ed25519Key::generate();
        let grant = statement(&c.id, &me.id, other, &enrollment.public());
        let meta = encode(&Cbor::Array(vec![
            Cbor::text(&me.id), Cbor::text(other.wire()), Cbor::bytes(me.device.sign(&grant)), Cbor::bytes(me.answer.sign(&grant)),
            Cbor::text(c.public_key), c.relay.map(Cbor::text).unwrap_or(Cbor::Null),
            Cbor::Array(c.addrs.into_iter().map(Cbor::text).collect()),
        ]));
        let mut item = enrollment.seed();
        item.extend_from_slice(&meta);
        shared.save(ITEM.into(), std::mem::take(&mut *item))?;
        Ok(())
    }

    /// The other app starts with its own private, empty host slot. It acquires a fresh pair
    /// credential through the usual exchange. The offer never crosses the UI boundary.
    pub async fn join_phone_pairing(self: Arc<Self>, computer_id: String, app: PhoneApp, shared: Arc<dyn SecretStorage>) -> Result<PairedComputer, CoreError> {
        runtime::spawn(async move {
            let open = pairing::OpenPairing::new(self.endpoints.open_pairings.clone());
            if !computers::list(&self.storage)?.is_empty() { return Err(CoreError::refused("this host slot is already paired")); }
            let me = self.ident();
            let item = Zeroizing::new(shared.load(ITEM.into())?.ok_or_else(missing)?);
            let enrollment = Ed25519Key::from_seed_slice(item.get(..32).ok_or_else(missing)?).ok_or_else(missing)?;
            let info = decode(&item[32..]).map_err(|_| missing())?;
            let a = info.as_array().filter(|v| v.len() == 7).ok_or_else(missing)?;
            let parent = a[0].as_str().ok_or_else(missing)?;
            if a[1].as_str() != Some(app.wire()) || parent == me.id { return Err(missing()); }
            let key: [u8; 32] = a[4].as_str().and_then(bytes::from_b64).and_then(|v| v.try_into().ok()).ok_or_else(missing)?;
            if device_id_for(&key) != computer_id { return Err(missing()); }
            let target = Target {
                key, relay: a[5].as_str().map(str::to_owned),
                addrs: a[6].as_array().ok_or_else(missing)?.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect(),
                others: self.endpoints.relays(),
            };
            let grant = statement(&computer_id, parent, app, &enrollment.public());
            let binding = encode(&Cbor::Array(vec![
                Cbor::text("moss/phone-binding/1"), Cbor::bytes(grant), Cbor::bytes(me.device.public()), Cbor::bytes(me.answer.public()),
            ]));
            let request = encode(&Cbor::Array(vec![
                Cbor::text(parent), Cbor::text(app.wire()), Cbor::bytes(enrollment.public()), a[2].clone(), a[3].clone(),
                Cbor::bytes(me.answer.public()), Cbor::bytes(enrollment.sign(&binding)),
            ]));
            drop(enrollment);
            drop(item);
            let ep = self.endpoint().await?;
            let conn = net::dial(&ep, &target, "moss/phone-app/1", STEP, false).await?;
            let offer = tokio::time::timeout(STEP, async {
                let (mut send, mut recv) = conn.open_bi().await.map_err(|_| missing())?;
                net::write_frame(&mut send, &request).await?;
                let data = Zeroizing::new(net::read_frame(&mut recv, 16384).await?.ok_or_else(missing)?);
                match decode(&data).map_err(|_| missing())? {
                    Cbor::Text(s) => Ok(Zeroizing::new(s)),
                    _ => Err(missing()),
                }
            }).await.map_err(|_| CoreError::offline("the computer did not answer"))??;
            let parsed = companion_offer(pairing::parse_qr(&offer)?, target)?;
            drop(offer);
            let pair = pairing::begin_offer(&ep, me, self.storage.clone(), parsed, app, self.endpoints.relays(), open, false).await?;
            let computer = pair.confirm().await?;
            // A stale copy cannot enroll a third app: the engine also enforces a single sibling.
            let _ = shared.delete(ITEM.into());
            Ok(computer)
        }).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sibling_keeps_the_phone_route_when_the_environment_advertises_loopback() {
        let host_key = Ed25519Key::generate().public();
        let offer = || pairing::Offer {
            id: "test".into(), secret: Zeroizing::new(Vec::new()), host_key,
            relay: None, lan: vec![], direct: vec!["127.0.0.1:47123".into()], expires_at: 0.0,
        };
        let target = Target {
            key: host_key, relay: Some("https://relay.example".into()),
            addrs: vec!["10.0.2.2:47123".into(), "127.0.0.1:47123".into()], others: vec![],
        };
        let merged = companion_offer(offer(), target.clone()).unwrap();
        assert_eq!(merged.lan, ["10.0.2.2:47123"]);
        assert_eq!(merged.direct, ["127.0.0.1:47123"]);
        assert_eq!(merged.relay, target.relay);
        let other = Target { key: Ed25519Key::generate().public(), ..target };
        assert!(companion_offer(offer(), other).is_err());
    }
}
