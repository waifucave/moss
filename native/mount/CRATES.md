# moss-mount's crates

Each crate in `Cargo.lock`, with its version and licence as its own repository states it. Nothing copyleft. The build
is locked (`cargo build --release --locked`, as `native/link` is built in CI and in the packages).

| crate | version | licence | repository | why |
| :- | :- | :- | :- | :- |
| libc | locked | MIT OR Apache-2.0 | rust-lang/libc | the system calls (unshare, mount, openat2, /dev/fuse) |
| serde_json | locked | MIT OR Apache-2.0 | serde-rs/json | the mount link's JSON (the controller's choice, 2026-12-01) |
| serde_core, serde | locked | MIT OR Apache-2.0 | serde-rs/serde | serde_json's dependency |
| itoa | locked | MIT OR Apache-2.0 | dtolnay/itoa | serde_json's dependency |
| memchr | locked | Unlicense OR MIT | BurntSushi/memchr | serde_json's dependency |
| zmij | locked | MIT | dtolnay/zmij | serde_json's dependency (float formatting) |

The versions are filled in from the first locked build (`Cargo.lock` is committed then); a crate whose licence isn't
checked against its own repository doesn't stay in the lock.
