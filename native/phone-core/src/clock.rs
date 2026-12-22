//! The link's own clock for silence: milliseconds on a clock that keeps counting while the phone sleeps.
//!
//! Rust's `Instant` stops while an iPhone or an Android phone sleeps (`CLOCK_UPTIME_RAW` on Apple, `CLOCK_MONOTONIC` on
//! Linux), so a phone put away for minutes could count only seconds of silence and keep a connection the computer closed
//! long ago. This clock is `CLOCK_BOOTTIME` on Android and Linux and `CLOCK_MONOTONIC` on Apple's systems (which counts
//! sleep there); elsewhere it falls back to `Instant`. The silence rules (`IDLE`, the keep-alive, the check on a network
//! change) read only this.

use std::sync::atomic::{AtomicU64, Ordering};

#[cfg(any(target_os = "android", target_os = "linux"))]
const SOURCE: libc::clockid_t = libc::CLOCK_BOOTTIME;
#[cfg(target_vendor = "apple")]
const SOURCE: libc::clockid_t = libc::CLOCK_MONOTONIC;

/// What the core's own tests add to the clock (`advance_for_test`): zero in every other build.
static SKEW_MS: AtomicU64 = AtomicU64::new(0);

/// The clock the link measures silence on, in milliseconds since an arbitrary point.
pub(crate) fn now_ms() -> u64 {
    source_ms() + SKEW_MS.load(Ordering::Relaxed)
}

#[cfg(any(target_os = "android", target_os = "linux", target_vendor = "apple"))]
fn source_ms() -> u64 {
    let mut t = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    // SAFETY: `t` is a valid, writable timespec; the clock id is one every supported system has.
    let r = unsafe { libc::clock_gettime(SOURCE, &mut t) };
    if r != 0 {
        return fallback_ms();
    }
    (t.tv_sec as u64).saturating_mul(1000).saturating_add(t.tv_nsec as u64 / 1_000_000)
}

#[cfg(not(any(target_os = "android", target_os = "linux", target_vendor = "apple")))]
fn source_ms() -> u64 {
    fallback_ms()
}

fn fallback_ms() -> u64 {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64
}

/// For the core's own tests only: moves the link's clock on by `ms`, as a phone that slept that long sees it.
#[cfg(feature = "test-hooks")]
pub fn advance_for_test(ms: u64) {
    SKEW_MS.fetch_add(ms, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The link's clock is the system clock that counts sleep, read directly: the two agree to within a few ms.
    #[cfg(any(target_os = "android", target_os = "linux", target_vendor = "apple"))]
    #[test]
    fn the_link_clock_is_the_clock_that_counts_sleep() {
        let mut t = libc::timespec { tv_sec: 0, tv_nsec: 0 };
        assert_eq!(unsafe { libc::clock_gettime(SOURCE, &mut t) }, 0);
        let direct = t.tv_sec as u64 * 1000 + t.tv_nsec as u64 / 1_000_000;
        let ours = source_ms();
        assert!(ours >= direct && ours - direct < 50, "ours {ours} direct {direct}");
        #[cfg(any(target_os = "android", target_os = "linux"))]
        assert_eq!(SOURCE, libc::CLOCK_BOOTTIME);
        #[cfg(target_vendor = "apple")]
        assert_eq!(SOURCE, libc::CLOCK_MONOTONIC);
    }

    #[test]
    fn the_link_clock_never_goes_back() {
        let a = now_ms();
        std::thread::sleep(std::time::Duration::from_millis(5));
        assert!(now_ms() >= a);
    }
}
