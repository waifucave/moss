// The launcher runs on every Debian-family and Fedora release the packages claim, not only on the system it was built on
// (Ubuntu 24.04, glibc 2.39). Rust's standard library refers WEAKLY to two glibc 2.39 functions, pidfd_spawnp and
// pidfd_getpid, for a spawn mode this program never asks for (a process descriptor for the child). A weak reference to a
// versioned symbol still makes the binary NEED glibc 2.39, and the dynamic loader of an older system (Debian 12, glibc
// 2.36) prints "weak version `GLIBC_2.39' not found" on stderr before the program's first word: in front of every refusal
// the launcher says. Defined here as the absolute address 0, the linker leaves nothing to resolve: the standard library
// reads them as "not available" (what it reads on a glibc older than 2.39 anyway), and the newest glibc symbol the binary
// needs is 2.34 (the pthread functions moved into libc itself). The workflow deb-mount.yml checks that floor on every build.
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let linux = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux");
    let gnu = std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu");
    if linux && gnu {
        for sym in ["pidfd_spawnp", "pidfd_getpid"] {
            println!("cargo:rustc-link-arg-bins=-Wl,--defsym={sym}=0");
        }
    }
}
