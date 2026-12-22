//! The phone's one iroh endpoint, shared by its pairings and its link: bound on first use with the device key, and opened
//! afresh when it may no longer work. A phone's endpoint goes dead in ways nothing reports: iOS takes the sockets of an app
//! it put away, and iroh stops an endpoint whose sockets all fail to read. Dials on such an endpoint fail for ever, so the
//! link asks for a fresh one (`renew`) after dials nothing answered. The device key stays the same: to every computer it
//! is the same phone, and who may connect doesn't change.

use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};

use crate::{error::CoreError, identity::Identity, net, CoreConfig};

struct Bound {
    /// The identity whose device key it is bound with.
    id: String,
    /// Which endpoint this is, counted: a renewal asked for one already replaced does nothing.
    n: u64,
    ep: iroh::Endpoint,
}

pub(crate) struct Endpoints {
    config: CoreConfig,
    slot: tokio::sync::Mutex<Option<Bound>>,
    /// Pairings under way: the endpoint is never replaced under one.
    pub(crate) open_pairings: Arc<AtomicUsize>,
    /// Links that are up on the endpoint: it works, and closing it would end them.
    pub(crate) live: AtomicUsize,
}

impl Endpoints {
    pub(crate) fn new(config: CoreConfig) -> Arc<Self> {
        Arc::new(Endpoints { config, slot: tokio::sync::Mutex::new(None), open_pairings: Arc::default(), live: AtomicUsize::new(0) })
    }

    pub(crate) fn relays(&self) -> Vec<String> {
        net::relays_of(&self.config.relay)
    }

    async fn bind(&self, me: &Identity) -> Result<iroh::Endpoint, CoreError> {
        let seed = me.device.seed();
        net::bind(&seed, &self.config.relay, self.config.bind_addr.as_deref()).await
    }

    /// The endpoint, bound now if there is none for this identity (inside the core's runtime).
    pub(crate) async fn open(&self, me: &Identity) -> Result<iroh::Endpoint, CoreError> {
        let mut slot = self.slot.lock().await;
        let n = match slot.take() {
            Some(b) if b.id == me.id => {
                let ep = b.ep.clone();
                *slot = Some(b);
                return Ok(ep);
            }
            Some(old) => {
                old.ep.close().await;
                old.n + 1
            }
            None => 0,
        };
        let ep = self.bind(me).await?;
        *slot = Some(Bound { id: me.id.clone(), n, ep: ep.clone() });
        Ok(ep)
    }

    /// The endpoint bound now for this identity, and its number. None once the core was shut down or the identity
    /// replaced: a link never binds one by itself.
    pub(crate) async fn current(&self, me: &Identity) -> Option<(u64, iroh::Endpoint)> {
        self.slot.lock().await.as_ref().filter(|b| b.id == me.id).map(|b| (b.n, b.ep.clone()))
    }

    /// Opens a fresh endpoint in place of number `n`. False when nothing was done: it was replaced already, the core was
    /// shut down, a pairing is under way or a link is up on it, or no socket could be bound (the old one is then kept).
    pub(crate) async fn renew(&self, me: &Identity, n: u64) -> bool {
        let mut slot = self.slot.lock().await;
        if !slot.as_ref().is_some_and(|b| b.id == me.id && b.n == n) || self.open_pairings.load(Ordering::Acquire) > 0 || self.live.load(Ordering::Acquire) > 0 {
            return false;
        }
        let Ok(ep) = self.bind(me).await else { return false };
        if let Some(old) = slot.replace(Bound { id: me.id.clone(), n: n + 1, ep }) {
            tokio::spawn(async move {
                let _ = tokio::time::timeout(Duration::from_secs(5), old.ep.close()).await;
            });
        }
        true
    }

    /// Closes it: every connection on it ends, and a link still running finds none.
    pub(crate) async fn shut(&self) {
        let old = self.slot.lock().await.take();
        if let Some(b) = old {
            b.ep.close().await;
        }
    }

    /// Closes the endpoint under a link that goes on, as a phone's own may die (the core's tests).
    #[cfg(feature = "test-hooks")]
    pub(crate) async fn kill(&self) {
        let ep = self.slot.lock().await.as_ref().map(|b| b.ep.clone());
        if let Some(ep) = ep {
            ep.close().await;
        }
    }
}
