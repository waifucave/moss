# mount

`moss-mount`, the cross-computer mount helper (lane FS). It shows another computer's folder at `<scratch>/home/<Computer>`
inside a bot's command, and turns every request the kernel makes into a request on the mount link to the engine
(`packages/protocol/src/mount.ts`). It holds no policy: the engine judges each request.

## Per OS

| OS | What | Built by | Shipped |
| :- | :- | :- | :- |
| Linux | `src/`: a Rust launcher. It is the outermost stage of the runtime's sandbox hook. It makes its own user and mount namespace, serves FUSE onto the point's handle (`fuse.host-mount`, source `host-mount:<mountId>`), then runs bubblewrap behind it. | `cargo build --release --locked` (`scripts/build-packages.ts`, `MOUNT_BUILD`) | deb and rpm, root-owned at `/opt/<product>/resources/daemon/moss-mount`, with its own AppArmor entry. The AppImage carries the file, but nothing in an AppImage is root-owned, so it is refused at run time. |
| macOS | `macos/`: one Go binary. It runs a loopback NFSv3 server of its own (go-nfs, patched in `macos/third_party/`) and fmounts onto the point's handle. `moss-mount --unmount` is the engine's own checked unmount. | `go build -mod=readonly -trimpath` with cgo (`scripts/release/build.ts`, `MOUNT_MAC_BUILD`). Go is pinned by `macos/go.mod`. | beside `moss-core` in the app's `daemon/` folder. Signed with the hardened runtime (`scripts/mount-helper-signature.sh`). |
| Windows | `src/windows/`: the same crate's Windows half. It serves a WinFsp volume in the bot's scratch folder, runs as the person's own account and admits the leased sandbox accounts' commands (`packages/core/src/mount/windows-mounts.ts`, `docs/design/windows-mount.md`). | `cargo build --release --locked` (`MOUNT_BUILD`) on Windows (`scripts/release/build.ts`) | `moss-mount.exe` beside `moss-core.exe` in the app's `daemon/` folder, with WinFsp's own installer, unmodified (`scripts/release/winfsp-msi.ts`), which sandbox setup installs |

Every crate and Go module in the binaries, with its licence: `CRATES.md`.

## Testing

Nothing here is mounted on a developer's Mac. Every end-to-end row runs on GitHub's runners:
- `.github/workflows/fs-mount-helper.yml`: Linux under both fences on Ubuntu 24.04 and 26.04, and macOS 15 and 26.
- `.github/workflows/fedora-mount.yml`: Fedora, with SELinux enforcing.

The scripts those workflows run are in `ci/` and `macos/ci/`. The unit tests are `cargo test` (Linux) and `go vet` (macOS).

## What it may touch

- the point it is given, opened through no link and checked against `--expect`;
- the mount link's socket or descriptors;
- on Linux, its own namespace and the bubblewrap it runs.

It never reads the engine's home, a credential or the person's files outside the mount.
