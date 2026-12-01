# fs-mount-probe (lane FS)

A facts-first probe, not product code: what it takes to give a bot's shell commands a real, live folder for
another computer's files (`<scratch>/home/<Computer>/…`), on macOS, Linux and Windows. The findings are in
[docs/research/cross-computer-mount-facts.md](../../docs/research/cross-computer-mount-facts.md).

Everything here runs only on GitHub's runners (`.github/workflows/fs-mount-probe.yml`, on a push to
`lane/fs-mount-probe`). `probe/lib.ts` and `probe/windows.ps1` refuse to start unless `GITHUB_ACTIONS=true`
and `MOSS_FS_MOUNT_PROBE=1`. Nothing is mounted, served or installed on a developer's machine.

- `go/`: the stand-in "other computer" servers. `nfsd` (NFSv3 on loopback, S6's patched go-nfs, a one-time
  export path that admits one MOUNT), `davd` (WebDAV, logs Range requests), `fused` (go-fuse loopback, through
  fusermount3 or by mount(2) inside a user namespace), `fsread` (a fresh binary for the macOS consent check).
  Each serves a plain folder with an adjustable delay per operation and counts what crossed.
- `projfs/`: a ProjFS provider in Rust with the calls declared by hand (no crates).
- `probe/posix.ts`: the macOS and Linux harness. It runs as the runner and drives every mount and workload
  as a standard account the job creates; sudo is used only to look, to freeze or kill the server, and on
  Linux for one labelled run with the AppArmor user-namespace restriction lifted.
- `probe/windows.ps1`: the Windows harness; a standard account stands in for a pool account.
- `probe/semantics.sh`, `probe/bench.py`: fact 4 (what commands need) and fact 5 (cost).

Commit-message switches: `[fsp-skip-macos]`, `[fsp-skip-linux]`, `[fsp-skip-windows]`, `[fsp-quick]`
(skips the cost sweep, WebDAV and the hard-mount freeze).
