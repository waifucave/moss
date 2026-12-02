# moss-mount's crates

Every crate in `Cargo.lock`, with its version, and its licence as the `license` field of the crate's own repository
states it (read 2026-12-01). Nothing copyleft. The build is locked (`cargo build --release --locked`), as `native/link`
is built in CI and in the packages (`scripts/build-packages.ts` `MOUNT_BUILD`).

| crate | version | licence | repository | why |
| :- | :- | :- | :- | :- |
| libc | 0.2.191 | MIT OR Apache-2.0 | rust-lang/libc | the system calls (unshare, mount, openat2, /dev/fuse) |
| serde_json | 1.0.154 | MIT OR Apache-2.0 | serde-rs/json | the mount link's JSON (the controller's choice, 2026-12-01) |
| serde, serde_core | 1.0.229 | MIT OR Apache-2.0 | serde-rs/serde | serde_json's dependency |
| serde_derive | 1.0.229 | MIT OR Apache-2.0 | serde-rs/serde | in the lock through serde; a build-time macro, nothing of it in the binary |
| itoa | 1.0.19 | MIT OR Apache-2.0 | dtolnay/itoa | serde_json's dependency |
| memchr | 2.8.3 | Unlicense OR MIT | BurntSushi/memchr | serde_json's dependency |
| zmij | 1.0.23 | MIT | dtolnay/zmij | serde_json's dependency (float formatting) |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 | dtolnay/proc-macro2 | serde_derive's, build time only |
| quote | 1.0.47 | MIT OR Apache-2.0 | dtolnay/quote | serde_derive's, build time only |
| syn | 3.0.10 | MIT OR Apache-2.0 | dtolnay/syn | serde_derive's, build time only |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 | dtolnay/unicode-ident | syn's, build time only |

## The macOS helper's Go modules (`macos/`, one binary)

Only modules whose packages are linked into the binary; the build lists them (`go version -m`). Licences as each
repository states them (read 2026-12-02).

| module | version | licence | repository | why |
| :- | :- | :- | :- | :- |
| github.com/willscott/go-nfs | v0.0.4 + our patches | Apache-2.0 | willscott/go-nfs; kept in `macos/third_party/go-nfs` with its LICENSE and the patches' README | the NFSv3 server |
| github.com/willscott/go-nfs-client | v0.0.0-20240104095149-b44639837b00 | BSD-2-Clause (its NOTICE.txt) | willscott/go-nfs-client | go-nfs's XDR and RPC packages |
| github.com/go-git/go-billy/v5 | v5.6.0 | Apache-2.0 | go-git/go-billy | the file-system interface go-nfs serves |
| github.com/rasky/go-xdr | v0.0.0-20170124162913-1a41d1a06c93 | ISC | rasky/go-xdr | XDR, under go-nfs-client |
| golang.org/x/sys | v0.24.0 | BSD-3-Clause | golang/sys | system calls, under go-nfs |

Not in the binary: go-nfs's `helpers/` (golang-lru, MPL-2.0; google/uuid) is never imported; go-billy's memfs and
willscott/memphis are go-nfs's tests only.
