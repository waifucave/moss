//! Two of the link's endpoints with a hop between them that loses every batch, as a network does whose system refuses them (`batches.rs`).
use std::{
    io::IoSliceMut,
    net::{SocketAddr, UdpSocket},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use noq_udp::{RecvMeta, UdpSocketState, BATCH_SIZE};

/// The way between the two: what came from the near side as one packet goes on, a batch doesn't while `lossy`. Both are counted.
struct Hop {
    at: SocketAddr,
    singles: Arc<AtomicUsize>,
    batches: Arc<AtomicUsize>,
    lossy: Arc<AtomicBool>,
    over: Arc<AtomicBool>,
}

impl Hop {
    fn to(there: SocketAddr) -> Hop {
        let near = UdpSocket::bind("127.0.0.1:0").unwrap();
        let far = UdpSocket::bind("[::1]:0").unwrap();
        far.connect(there).unwrap();
        far.set_read_timeout(Some(Duration::from_millis(100))).unwrap();
        let hop = Hop { at: near.local_addr().unwrap(), singles: Arc::default(), batches: Arc::default(), lossy: Arc::new(AtomicBool::new(true)), over: Arc::default() };
        // (This takes the socket off blocking and asks the system to say what came as a batch.)
        let state = UdpSocketState::new((&near).into()).unwrap();
        let from = Arc::new(Mutex::new(None::<SocketAddr>));
        {
            let (near, far, from) = (near.try_clone().unwrap(), far.try_clone().unwrap(), from.clone());
            let (singles, batches, lossy, over) = (hop.singles.clone(), hop.batches.clone(), hop.lossy.clone(), hop.over.clone());
            std::thread::spawn(move || {
                let mut store = vec![0u8; 65_536 * BATCH_SIZE];
                while !over.load(Ordering::Relaxed) {
                    let mut meta = [RecvMeta::default(); BATCH_SIZE];
                    let mut bufs: Vec<IoSliceMut> = store.chunks_mut(65_536).map(IoSliceMut::new).collect();
                    let Ok(n) = state.recv((&near).into(), &mut bufs, &mut meta) else {
                        std::thread::sleep(Duration::from_micros(200));
                        continue;
                    };
                    drop(bufs);
                    for (i, m) in meta[..n].iter().enumerate() {
                        *from.lock().unwrap() = Some(m.addr);
                        let several = m.len > m.stride;
                        (if several { &batches } else { &singles }).fetch_add(1, Ordering::Relaxed);
                        if several && lossy.load(Ordering::Relaxed) {
                            continue;
                        }
                        for one in store[i * 65_536..][..m.len].chunks(m.stride.max(1)) {
                            let _ = far.send(one);
                        }
                    }
                }
            });
        }
        let over = hop.over.clone();
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 65_536];
            while !over.load(Ordering::Relaxed) {
                let Ok(n) = far.recv(&mut buf) else { continue };
                let at = *from.lock().unwrap();
                if let Some(at) = at {
                    let _ = near.send_to(&buf[..n], at);
                }
            }
        });
        hop
    }

    fn counted(&self) -> (usize, usize) {
        (self.singles.load(Ordering::Relaxed), self.batches.load(Ordering::Relaxed))
    }
}

impl Drop for Hop {
    fn drop(&mut self) {
        self.over.store(true, Ordering::Relaxed);
    }
}

async fn endpoint(at: &str) -> iroh::Endpoint {
    iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
        .alpns(vec![b"hop".to_vec()])
        .transport_config(crate::transport("bbr"))
        .relay_mode(iroh::RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr(at.parse::<SocketAddr>().unwrap())
        .unwrap()
        .bind()
        .await
        .unwrap()
}

/// A picture thirty times a second, each answered, at most two unanswered; the longest time without an answer.
async fn longest_still(conn: &iroh::endpoint::Connection, seconds: u64) -> Duration {
    let (mut send, mut recv) = conn.open_bi().await.unwrap();
    let waiting = Arc::new(AtomicUsize::new(0));
    let answers = {
        let waiting = waiting.clone();
        tokio::spawn(async move {
            let (mut last, mut longest) = (Instant::now(), Duration::ZERO);
            let mut one = [0u8; 1];
            while tokio::time::timeout(Duration::from_secs(15), recv.read_exact(&mut one)).await.is_ok_and(|r| r.is_ok()) {
                longest = longest.max(last.elapsed());
                last = Instant::now();
                waiting.fetch_sub(1, Ordering::Relaxed);
            }
            (last, longest)
        })
    };
    let end = Instant::now() + Duration::from_secs(seconds);
    while Instant::now() < end {
        if waiting.load(Ordering::Relaxed) < 2 {
            waiting.fetch_add(1, Ordering::Relaxed);
            send.write_all(&[7; 2000]).await.unwrap();
        }
        tokio::time::sleep(Duration::from_millis(33)).await;
    }
    let stopped = Instant::now();
    let _ = send.finish();
    let (last, longest) = answers.await.unwrap();
    longest.max(stopped.saturating_duration_since(last))
}

/// 20 MB there; seconds.
async fn file(conn: &iroh::endpoint::Connection) -> Option<Duration> {
    let began = Instant::now();
    let through = async {
        let mut send = conn.open_uni().await.unwrap();
        send.write_all(&vec![1; 20_000_000]).await.unwrap();
        send.finish().unwrap();
        send.stopped().await.unwrap();
    };
    tokio::time::timeout(Duration::from_secs(20), through).await.ok().map(|()| began.elapsed())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_connection_goes_on_where_batches_are_lost_and_sends_them_again_where_they_arrive() {
    // The far one is on IPv6 alone and the near one on IPv4 alone, so the hop between them is their only way.
    let far = endpoint("[::1]:0").await;
    let there = far.bound_sockets()[0];
    let hop = Hop::to(there);
    let serving = {
        let far = far.clone();
        tokio::spawn(async move {
            let conn = far.accept().await.unwrap().await.unwrap();
            let c = conn.clone();
            tokio::spawn(async move {
                while let Ok(mut recv) = c.accept_uni().await {
                    let _ = recv.read_to_end(64_000_000).await;
                }
            });
            while let Ok((mut send, mut recv)) = conn.accept_bi().await {
                tokio::spawn(async move {
                    let mut picture = [0u8; 2000];
                    while recv.read_exact(&mut picture).await.is_ok() && send.write_all(&[1]).await.is_ok() {}
                });
            }
        })
    };
    let near = endpoint("127.0.0.1:0").await;
    let conn = near.connect(iroh::EndpointAddr::from_parts(far.id(), [iroh::TransportAddr::Ip(hop.at)]), b"hop").await.unwrap();

    let still = longest_still(&conn, 8).await;
    let lost = file(&conn).await;
    let (singles, batches) = hop.counted();
    let min = 20_000_000 / 65_536;
    assert!(singles > min, "it went another way than the hop");
    println!("batches lost: longest still {still:?}, 20 MB in {lost:?}; {singles} single packets, {batches} batches");

    // The network takes them again: a new connection sends them, and no less than before.
    hop.lossy.store(false, Ordering::Relaxed);
    conn.close(0u32.into(), b"");
    serving.abort();
    let far2 = far.clone();
    tokio::spawn(async move {
        let conn = far2.accept().await.unwrap().await.unwrap();
        while let Ok(mut recv) = conn.accept_uni().await {
            let _ = recv.read_to_end(64_000_000).await;
        }
    });
    let conn = near.connect(iroh::EndpointAddr::from_parts(far.id(), [iroh::TransportAddr::Ip(hop.at)]), b"hop").await.unwrap();
    let took = file(&conn).await;
    let (singles2, batches2) = (hop.counted().0 - singles, hop.counted().1 - batches);
    println!("batches taken: 20 MB in {took:?}; {singles2} single packets, {batches2} batches");

    assert!(still < Duration::from_secs(1), "the pictures stood still for {still:?} where batches are lost");
    assert!(lost.is_some(), "20 MB weren't through in 20 s where batches are lost");
    assert!(took.is_some());
    #[cfg(target_os = "linux")]
    assert!(batches > 0 && batches2 > 100, "batches are tried ({batches}), and used where they arrive ({batches2})");
}
