//! The phone's iroh endpoint (the same iroh as the desktop's sidecar, `native/link`) and length-prefixed frames on its
//! streams: a 4-byte big-endian length, then that many bytes (`links/frames.ts`).

use std::{net::SocketAddr, str::FromStr, time::Duration};

use iroh::endpoint::{Connection, RecvStream, SendStream, VarInt};

use crate::error::CoreError;

pub const ALPN_LINK: &str = "clover/link/1";
pub const ALPN_PAIR: &str = "clover/pair/1";

/// The largest frame the link takes (`MAX_FRAME`).
pub const MAX_FRAME: usize = 16 * 1024 * 1024;

pub const CLOSE_NORMAL: u32 = 0;
pub const CLOSE_SUPERSEDED: u32 = 1;
pub const CLOSE_UNPAIRED: u32 = 2;
pub const CLOSE_REVOKED: u32 = 3;
pub const CLOSE_PROTOCOL: u32 = 4;
pub const CLOSE_SHUTDOWN: u32 = 6;
pub const RESET_NOT_FOUND: u32 = 2;

/// Which relays the endpoint uses: n0's public ones (the desktop's default), none (tests on one machine), or one URL.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum RelayChoice {
    Default,
    Disabled,
    Custom { url: String },
}

/// Where a computer is dialled: its key, and where it was last known to be. Every place here is only somewhere to knock:
/// a connection counts only when the far side proves the computer's key.
#[derive(Clone, Debug)]
pub struct Target {
    pub key: [u8; 32],
    pub relay: Option<String>,
    pub addrs: Vec<String>,
    /// The other relays the computer may be on (`relays_of`): it chooses its own, and may be on another than the one
    /// last known, or none may be known (a pairing code shown before the computer had one).
    pub others: Vec<String>,
}

/// The relays a computer may be on, for this choice of relays: the ones the desktop's own endpoint chooses from.
pub fn relays_of(choice: &RelayChoice) -> Vec<String> {
    match choice {
        RelayChoice::Default => iroh::defaults::prod::default_relay_map().urls::<Vec<_>>().into_iter().map(|u| u.to_string()).collect(),
        RelayChoice::Disabled => vec![],
        RelayChoice::Custom { url } => vec![url.clone()],
    }
}

/// How long a dial waits on the places last known before it tries the other relays too.
const SPREAD: Duration = Duration::from_millis(1_500);

impl Target {
    /// The places to knock: those last known, and with `wide` the other relays too.
    fn places(&self, wide: bool) -> Vec<iroh::TransportAddr> {
        let mut v: Vec<iroh::TransportAddr> = self.addrs.iter().filter_map(|a| SocketAddr::from_str(a).ok()).map(iroh::TransportAddr::Ip).collect();
        let others = if wide { self.others.as_slice() } else { &[] };
        for url in self.relay.iter().chain(others) {
            if let Ok(url) = url.parse() {
                let a = iroh::TransportAddr::Relay(url);
                if !v.contains(&a) {
                    v.push(a);
                }
            }
        }
        v
    }

    /// Takes in where a computer was reached: the relay it is on, and addresses not held yet (newest first, bounded).
    /// Whether anything changed.
    pub fn learn(&mut self, relay: Option<String>, addrs: Vec<String>) -> bool {
        let mut changed = false;
        if relay.is_some() && relay != self.relay {
            self.relay = relay;
            changed = true;
        }
        for a in addrs.into_iter().rev() {
            if !self.addrs.contains(&a) {
                self.addrs.insert(0, a);
                changed = true;
            }
        }
        self.addrs.truncate(ADDRS_MAX);
        changed
    }
}

/// Addresses kept for one computer.
pub const ADDRS_MAX: usize = 8;

/// Where the far side of a connection is reached on its open paths: a relay, and `ip:port`s.
pub fn routes_of(c: &Connection) -> (Option<String>, Vec<String>) {
    let (mut relay, mut addrs) = (None, vec![]);
    for p in c.paths().iter() {
        match p.remote_addr() {
            iroh::TransportAddr::Relay(url) => relay = Some(url.to_string()),
            // A link-local address means nothing without its interface.
            iroh::TransportAddr::Ip(SocketAddr::V6(a)) if a.ip().segments()[0] & 0xffc0 == 0xfe80 => {}
            iroh::TransportAddr::Ip(a) => addrs.push(a.to_string()),
            _ => {}
        }
    }
    (relay, addrs)
}

/// How a connection reaches the computer now, for the phone's own log: never an address.
pub fn path_words(c: &Connection) -> &'static str {
    match c.paths().iter().find(|p| p.is_selected()).map(|p| matches!(p.remote_addr(), iroh::TransportAddr::Relay(_))) {
        Some(true) => "over a relay",
        Some(false) => "directly",
        None => "on no path yet",
    }
}

pub async fn bind(seed: &[u8], relay: &RelayChoice, bind_addr: Option<&str>) -> Result<iroh::Endpoint, CoreError> {
    let seed: zeroize::Zeroizing<[u8; 32]> = zeroize::Zeroizing::new(seed.try_into().map_err(|_| CoreError::storage("the device key isn't 32 bytes"))?);
    let secret = iroh::SecretKey::from_bytes(&seed);
    let mut b = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
        .secret_key(secret)
        .alpns(vec![])
        // No UPnP, NAT-PMP or PCP, as on the desktop (S1).
        .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled);
    b = match relay {
        RelayChoice::Default => b.relay_mode(iroh::RelayMode::Default),
        RelayChoice::Disabled => b.relay_mode(iroh::RelayMode::Disabled),
        RelayChoice::Custom { url } => {
            let url: iroh::RelayUrl = url.parse().map_err(|_| CoreError::invalid("the relay isn't a URL"))?;
            b.relay_mode(iroh::RelayMode::Custom(iroh::RelayMap::from(iroh::RelayConfig::new(url, None))))
        }
    };
    if let Some(addr) = bind_addr {
        let addr: SocketAddr = addr.parse().map_err(|_| CoreError::invalid("the bind address isn't ip:port"))?;
        b = b.clear_ip_transports().bind_addr(addr).map_err(|e| CoreError::invalid(format!("bind address: {e}")))?;
    }
    b.bind().await.map_err(|e| CoreError::offline(format!("the endpoint didn't bind: {e}")))
}

/// Dials the computer. The places last known are tried first and the other relays join after `SPREAD`, on a connection of
/// their own: the first to be answered wins and the other is dropped. With no relay known, or with `wide` (a dial after one
/// nothing answered), everything is tried at once.
pub async fn dial(ep: &iroh::Endpoint, t: &Target, alpn: &str, timeout: Duration, wide: bool) -> Result<Connection, CoreError> {
    let key = iroh::PublicKey::from_bytes(&t.key).map_err(|_| CoreError::invalid("not a computer's key"))?;
    let connect = |wide: bool| ep.connect(iroh::EndpointAddr::from_parts(key, t.places(wide)), alpn.as_bytes());
    let wide = wide || t.relay.is_none();
    let raced = async {
        let first = connect(wide);
        if wide || t.places(true).len() == t.places(false).len() {
            return first.await;
        }
        tokio::pin!(first);
        // An answer, or a failure, before the others are asked: a failure asks them at once.
        if let Ok(r) = tokio::time::timeout(SPREAD, &mut first).await {
            return match r {
                Ok(c) => Ok(c),
                Err(_) => connect(true).await,
            };
        }
        let second = connect(true);
        tokio::pin!(second);
        tokio::select! {
            r = &mut first => if r.is_ok() { r } else { second.await },
            r = &mut second => if r.is_ok() { r } else { first.await },
        }
    };
    match tokio::time::timeout(timeout, raced).await {
        Err(_) => Err(CoreError::offline("no path answered in time")),
        Ok(Err(e)) => Err(CoreError::offline(format!("the computer can't be reached: {e}"))),
        Ok(Ok(c)) => {
            // iroh authenticated the key the dial named; checked again, since everything after trusts it.
            if c.remote_id().as_bytes() != &t.key {
                c.close(VarInt::from_u32(CLOSE_PROTOCOL), b"the wrong device answered");
                return Err(CoreError::protocol("the wrong device answered"));
            }
            Ok(c)
        }
    }
}

pub async fn write_frame(send: &mut SendStream, payload: &[u8]) -> Result<(), CoreError> {
    if payload.len() > MAX_FRAME {
        return Err(CoreError::refused("a frame is at most 16 MiB"));
    }
    let mut buf = Vec::with_capacity(4 + payload.len());
    buf.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    buf.extend_from_slice(payload);
    send.write_all(&buf).await.map_err(|e| CoreError::offline(format!("the stream ended: {e}")))
}

/// The next frame, or None when the peer finished the stream cleanly between frames.
pub async fn read_frame(recv: &mut RecvStream, max: usize) -> Result<Option<Vec<u8>>, CoreError> {
    let mut head = [0u8; 4];
    let mut got = 0;
    while got < 4 {
        match recv.read(&mut head[got..]).await {
            Ok(Some(n)) => got += n,
            Ok(None) if got == 0 => return Ok(None),
            Ok(None) => return Err(CoreError::protocol("a frame cut short")),
            Err(e) => return Err(CoreError::offline(format!("the stream ended: {e}"))),
        }
    }
    let len = u32::from_be_bytes(head) as usize;
    if len > max {
        return Err(CoreError::protocol("a frame is longer than the link allows"));
    }
    let mut body = vec![0u8; len];
    recv.read_exact(&mut body).await.map_err(|e| CoreError::offline(format!("the stream ended: {e}")))?;
    Ok(Some(body))
}

/// One frame read with a keep limit: kept whole up to `keep`, or, up to `skip`, read and dropped with its first bytes
/// kept (enough to say what it answered), so one oversize message costs one call, not the link.
pub enum Read {
    Frame(Vec<u8>),
    Skipped { len: usize, head: Vec<u8> },
    End,
}

pub async fn read_frame_or_skip(recv: &mut RecvStream, keep: usize, skip: usize) -> Result<Read, CoreError> {
    let mut head = [0u8; 4];
    let mut got = 0;
    while got < 4 {
        match recv.read(&mut head[got..]).await {
            Ok(Some(n)) => got += n,
            Ok(None) if got == 0 => return Ok(Read::End),
            Ok(None) => return Err(CoreError::protocol("a frame cut short")),
            Err(e) => return Err(CoreError::offline(format!("the stream ended: {e}"))),
        }
    }
    let len = u32::from_be_bytes(head) as usize;
    if len <= keep {
        let mut body = vec![0u8; len];
        recv.read_exact(&mut body).await.map_err(|e| CoreError::offline(format!("the stream ended: {e}")))?;
        return Ok(Read::Frame(body));
    }
    if len > skip {
        return Err(CoreError::protocol("a frame is longer than the link allows"));
    }
    let mut first = vec![0u8; 512.min(len)];
    recv.read_exact(&mut first).await.map_err(|e| CoreError::offline(format!("the stream ended: {e}")))?;
    let mut left = len - first.len();
    let mut buf = vec![0u8; 64 * 1024];
    while left > 0 {
        let n = left.min(buf.len());
        recv.read_exact(&mut buf[..n]).await.map_err(|e| CoreError::offline(format!("the stream ended: {e}")))?;
        left -= n;
    }
    Ok(Read::Skipped { len, head: first })
}

/// The code and reason a connection closed with, as the peer gave them (or a lost path's).
pub fn close_of(e: &iroh::endpoint::ConnectionError) -> (u32, String) {
    match e {
        iroh::endpoint::ConnectionError::ApplicationClosed(c) => {
            (u32::try_from(c.error_code.into_inner()).unwrap_or(5), String::from_utf8_lossy(&c.reason).into_owned())
        }
        iroh::endpoint::ConnectionError::LocallyClosed => (CLOSE_NORMAL, "closed here".into()),
        other => (5, other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(relay: Option<&str>, addrs: &[&str]) -> Target {
        Target { key: [1; 32], relay: relay.map(Into::into), addrs: addrs.iter().map(|a| a.to_string()).collect(), others: relays_of(&RelayChoice::Default) }
    }

    #[test]
    fn a_dial_with_everything_names_each_relay_once() {
        let relays = relays_of(&RelayChoice::Default);
        assert!(relays.len() > 1);
        let t = target(Some(&relays[0]), &["192.0.2.1:4000", "not an address"]);
        assert_eq!(t.places(false).len(), 2);
        assert_eq!(t.places(true).len(), 1 + relays.len());
        assert!(relays_of(&RelayChoice::Disabled).is_empty());
        assert_eq!(relays_of(&RelayChoice::Custom { url: "https://relay.example".into() }), ["https://relay.example"]);
    }

    #[test]
    fn what_a_connection_showed_is_kept_newest_first_and_bounded() {
        let mut t = target(None, &["192.0.2.1:4000"]);
        assert!(t.learn(Some("https://relay.example".into()), vec!["192.0.2.2:4000".into(), "192.0.2.1:4000".into()]));
        assert_eq!(t.addrs, ["192.0.2.2:4000", "192.0.2.1:4000"]);
        assert_eq!(t.relay.as_deref(), Some("https://relay.example"));
        // Nothing new, in whatever order: nothing to save. A connection with no relay keeps the relay known.
        assert!(!t.learn(None, vec!["192.0.2.1:4000".into(), "192.0.2.2:4000".into()]));
        assert_eq!(t.relay.as_deref(), Some("https://relay.example"));
        for n in 0..20 {
            t.learn(None, vec![format!("192.0.2.9:{}", 5000 + n)]);
        }
        assert_eq!(t.addrs.len(), ADDRS_MAX);
        assert_eq!(t.addrs[0], "192.0.2.9:5019");
    }
}
