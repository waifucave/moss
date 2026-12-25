# A live folder for another computer's files in a bot's shell: the facts

Lane FS, 2026-11-30. A probe, not a design. The owner's model: another computer's files appear only in the bot's
own environment, at `<scratch>/home/<Computer>/…` on the computer the bot lives on; nothing is mounted on the peer;
`cd home/<Computer>/x` still means "run there". This file records what GitHub's runners showed for each
mechanism, and marks every fact that rests on documentation or memory instead.

**How it was probed.** Workflow `.github/workflows/fs-mount-probe.yml`, code in `spikes/fs-mount-probe/`. Each job
creates a standard account (`fsprobe`) on the runner:
- on macOS, `sysadminctl -addUser` without `-admin` (`dseditgroup` says it is not in `admin`);
- on Linux, `useradd`, with no sudo;
- on Windows, `net user /add`, with no Administrators group and Medium integrity.

Every server, mount and workload runs as that account. The runner's own admin rights are used only to look, to
freeze or kill the stand-in server, and where a run is labelled as such. The stand-in "other computer" is a folder on
a separate volume: a RAM disk on macOS, a tmpfs on Linux, `D:` on Windows. So the runner's own disk (`/` or `C:`)
shows only what the mechanism itself keeps. The server answers every request after an artificial delay
(0 / 20 / 150 ms), which stands for the link's round trip.

A **frozen server** is `SIGSTOP` on the process the kernel talks to, or `NtSuspendProcess` on Windows: the process
stays alive, its socket or device stays open, and it never answers. **That is a stalled or hung helper, not a silent
link.** A helper that keeps its own deadline answers the kernel with an error before the client gives up (S6's
helper failed calls 1.5 s after a silent link), so a real build bounds a silent link by its helper's deadline. That
deadline must stay under the client's own timeout (`timeo` on macOS). The figures below are what the OS does when the
helper itself stops answering: the engine or helper hangs, or a helper waits out a 16 s link silence without
answering.

Runs: 46417599511 (first), 46419735117 (second, the full set), 46422715458 (third, quick), 46424829402 (fourth, quick:
refusals, the FUSE request timeout, a WinFsp freeze in another session). The jobs' `[probe]` lines are quoted
below. The macOS runner was macOS 26.7.2 (25G332), arm64.
Earlier facts from spike S6 (runs of 2026-11-05, [report](../archive/research/2026-11-05-s6-mounts.md)) are cited as "S6", not re-run.

## macOS (macos-26 runner)

### NFSv3 on loopback, mounted by the user (`mount_nfs`)
The server is S6's patched go-nfs, serving the far folder on `127.0.0.1:<ephemeral>` with a one-time export path
that admits one MOUNT. Mount options: `soft,intr,timeo=20,retrans=2,deadtimeout=10,dumbtimer,locallocks,nobrowse,
noresvport,noexec,nosuid,nodev,rdirplus,actimeo=1` ("SAFE"), and the macOS default hard mount for comparison.

- **Rule 1: no admin.** The standard account (uid 502, not in `admin`, no sudo) mounted on a folder it owns in
  35–50 ms. The mount line reads `(nfs, nodev, noexec, nosuid, nobrowse, mounted by fsprobe)`. It also mounted
  without `noresvport` here (exit 0), where S6, as the runner, needed it.
- **The privacy consent is UNPROVEN.** The runner image's system TCC database already holds
  `kTCCServiceSystemPolicyNetworkVolumes` allows for `/bin/bash` and `com.apple.Terminal` (auth_value 2). So "no
  dialog on the runner" proves nothing. A fresh ad-hoc binary run by the GUI user read its own NFS mount, and tccd
  logged nothing. Whether MOSS.app (or a command it starts) meets the "access files on a network volume" prompt on a
  real Mac is a **live-gate item**. That the prompt exists for apps since macOS 15 is from memory, not run.
- **Rule 2: who sees it.**
  - **Another user read the files by path** (the runner: `ls <mount>` listed them), and so did root. The probe's
    stand-in server takes any caller's uid (AUTH_SYS), and the actor's home let others traverse. A server that
    checks the caller's uid was not tried. Without one, the only gate is the folders above the mount point, which
    must be 0700 and the user's alone (S6's appendix A rule).
  - **Finder lists it as a disk:** AppleScript's `name of every disk` included `Studio`, even with `nobrowse`. Per
    `mount(8)`, `nobrowse` keeps it off the Desktop and the sidebar; that part was not seen, since the runner has no
    screen capture.
  - `df` lists it, to every user. `/Volumes` doesn't. Spotlight: "Indexing and searching disabled". `diskutil`
    doesn't know it.
  - Any local process can connect to the export's port. The one-time path held: another user's second MOUNT of the
    same path got `Permission denied`.
  - **No way was found to make it visible only inside the bot's sandbox.** A mount on macOS is global. The honest
    best is "hidden from the Desktop and the sidebar, reachable by path by the user's own programs, and by others
    only if the folders above allow it".
- **Seatbelt** (`sandbox-exec`):
  - Under `(deny network*)` a command still read and wrote the mount: the NFS traffic is the kernel's. The same
    command could not connect to the export's port.
  - A path rule on the mount point is enforced (`Operation not permitted` for a read deny and for a write deny).
  - `(deny default)` with `file-read*` allowed read it too. So no new Seatbelt rule is needed for a command to use
    the mount, and the usual path rules govern it.
- **Rule 3: failure.**
  - **SAFE, server frozen:**
    - Blocked `cat` and `stat` failed with `Operation timed out` at 11.6–11.8 s, and `ls` at 16.2–16.9 s.
    - A new `stat` hung for the first 16 s, then failed fast.
    - `ls -l` of the mount's parent and `df <mount>` hung at 1–3 s and answered at 6 s in 2.7 s.
    - **`df` by ANOTHER user hung for 6–10 s.**
    - The kernel logged `nfs server …: dead` and **took the mount away by itself about 22 s in** (`deadtimeout=10`).
      After that every call failed at once ("not currently mounted").
    - So against a ~16 s silent link, SAFE gives errors after 12–17 s, and the mount is gone by about 22 s.
  - **SAFE, server killed:** the same timeline. Before the kill, the kernel had already removed the mount.
    `diskutil unmount force` then answered "Unmount failed" (nothing to unmount).
  - **The macOS default (a hard mount), frozen 30 s then killed:**
    - The blocked `cat`, `stat` and `ls` were still blocked 5 s after the server died.
    - `df` by the other user hung for all 30 s. The user's own `df` and `df <mount>` hung on and off.
    - **The user's own plain `umount` freed it, 2.06 s after the kill**, and then every blocked caller returned
      (39–40 s).
    - No process was left in `U`. In the SAFE kill run one system process (`provjobd`, the runner's job agent) was in
      `U` at the end; that it was this mount is not proven.
  - The `mount_nfs(8)` man page says an unresponsive mount is "included in a dialog presented to the user" unless
    `mutejukebox` applies (documentation). No dialog could be seen on a runner.
- **Rule 4: semantics (SAFE).**
  - **Passed:** write, append, truncate, `O_EXCL`, rename and rename over a name, mkdir -p, delete, `é 日本` names,
    the 300 KB binary both ways, stat (size 5, mode 640, mtime 2020-01-02 kept on the far disk), fcntl and flock
    (local, `locallocks`), sqlite3, mmap write-through, fsync.
  - **Symlinks** are stored as text on the far disk and followed by the client on its own disk (`lnk-out` read the
    Mac's `/etc/hosts`).
  - `noexec` refused `./run.sh` and a binary. Without it, `./x.sh` ran.
  - **Failed, all server-side (go-nfs), so a real server must do better:**
    - `git commit`: "error when closing loose object file: Permission denied". git writes objects into a file it
      created 0444, and the server opens it again for each WRITE.
    - A hard link: "RPC struct is bad" (go-nfs's LINK).
    - rmdir of a non-empty folder: EIO, not ENOTEMPTY.
    - An xattr: EPERM.
- **Changed behind the mount's back.**
  - With `actimeo=1`: a new size after 522 ms, new content after 0 ms, a new name after 116 ms, a removed name after
    929 ms.
  - With `noac`: 0–1 ms, except a removed name, which wasn't seen within 10 s. The client's cache of the folder's
    listing outlived it.
  - S6 measured the other settings (29–69 ms with holder-pushed events).
- **Storage: PASSES.**

  | Step | Served by the far computer | Local disk |
  | :- | :- | :- |
  | 1 MiB from the middle | exactly 1,048,576 bytes | +0 MB |
  | the whole 200 MB | 208.7 MB | +0 MB |
  | grep over 2,000 files | 35 KB | +3 MB |
  | a 200 MB write | 209,715,200 bytes, streamed | +4 MB |
  | after unmount | | +5 MB |

  These deltas are within the runner's own churn: the only new files over 1 MiB were the runner's bazel cache and a
  unified-log file. macOS's NFS client keeps no disk cache; what it keeps is the unified buffer cache, in memory.
- **Rule 5: cost (SAFE, `actimeo=1`)**, cold / warm ms. The numbers in brackets are the server's own calls (go-nfs
  opens the file again for each READ).

  | Workload | Local | +0 ms | +20 ms | +150 ms |
  | :- | -: | -: | -: | -: |
  | stat | 0 | 0.6 / 0 | 115 / 0 | 759 / 163 |
  | readdir of 1,000 + lstat each | 9 / 2 | 28 / 4 | 548 / 25 | over 180,000 |
  | read 1 MiB | 1 / 0.2 | 6 / 0.2 | 245 / 0.3 | 1,879 / 0.5 |
  | `grep -r`, 2,000 files | 209 / 59 | 1,077 / 72 | over 180,000 | over 180,000 |
  | `git status`, 200 files | 102 / 10 | 101 / 52 | 24,281 / 7,937 | over 180,000 |

  - macOS's client makes many more calls than Linux FUSE for the same work: about 2,100 for this `git status`.
  - At 150 ms even a 1,000-entry listing did not finish in 3 minutes. readdirplus helped less here than on Linux.
  - S6 measured larger repos with holder-pushed caching: a warm `git status` at +20 ms took 0.6–0.8 s on a
    3,800-file repo.

### WebDAV (`mount_webdav`): FAILS the storage rule
- **Rule 1:** it mounted as the standard user (`-S`, no dialog; `mounted by fsprobe`).
- **Storage:**
  - A 1 MiB read from the middle fetched the range (`Range: bytes=104857600-105906175`) and then **a whole-file
    GET** (10 MB sent before the reader closed).
  - **Reading the 200 MB file end to end put 200 MB on the local disk.** No file over 1 MiB was visible, so it is an
    unlinked cache file of `webdavfs_agent`.
  - **A 200 MB write was sent as one PUT at close** (the server got 209,715,966 bytes in one request). The write
    step added only +3 MB on top of the 200 MB read cache still held, so where the client staged the write was not
    shown.
  - After unmount, +35 MB was still accounted. Most of the cache goes at unmount. Its exact lifetime and bound were not
    measured, and no option to turn it off is known.
- **Semantics:**
  - Failed: rename over a name (EINVAL), symlinks and hard links (ENOTSUP), fcntl locks, `git init` ("could not
    write config file … Invalid argument").
  - Modes became 700. AppleDouble `._b.txt` files landed on the far disk.
- **Failure:** server frozen, then killed at 30 s.
  - A new `stat` and `ls -l` of the parent hung for 30 s. `df` didn't hang.
  - `webdavfs_agent` logged "WebDAV server still not responding…".
  - After the kill, the mount had removed itself, and the blocked reader got "No such file or directory" (33 s).

### FSKit: FAILS rule 1 (documentation and S6, not re-run)
A file system module needs a team-signed app extension with the FSKit Module capability. On a runner the module
answers "Module … is disabled!" until the person turns it on in System Settings (S6, runner output). S6 also
reproduced FSKit padding short reads with bytes the file doesn't have, and showing no change the holder makes, on
macOS 26.6.2 and 27.0.1. Apple DTS: "FSKit isn't currently at a place where it can properly support a network file
system." macFUSE with its kernel extension or its FSKit backend needs an install and an approval: rule 1 fails.

## Linux (ubuntu-24.04 and ubuntu-26.04 runners, kernel 7.0.0-1020-azure)

Two ways to mount were probed, both with go-fuse's loopback over the far folder:
- **A, a private namespace.** `unshare -Urm` gives the bot's command a user + mount namespace of its own, and FUSE
  is mounted there by `mount(2)`. No fusermount3 is used, and only that namespace has the mount.
- **C, the host's fusermount3.** The setuid `fusermount3` mounts it in the user's normal mount namespace.

### Rule 1: who may mount
- **A fails on stock Ubuntu: the AppArmor restriction stops it.** Both images ship
  `kernel.apparmor_restrict_unprivileged_userns=1`. Under it a standard user's `unshare -Urm` fails with
  `write failed /proc/self/uid_map: Operation not permitted` (both runners).
  - On 26.04 the distribution's bwrap (its own AppArmor profile) gets a user namespace (`bwrap --unshare-user …
    id -u` → 1002), and even `CapEff 0x200000` (CAP_SYS_ADMIN) with `--cap-add`. Its FUSE `mount(2)` is still
    refused: `operation not permitted`.
  - On 24.04, apt's bwrap gets no user namespace at all: `bwrap: setting up uid map: Permission denied`.
  - So A needs **one elevated step at setup**: an AppArmor profile, installed by root with the package (as Chrome and
    Electron apps ship), that grants `userns` and `mount fstype=fuse` to MOSS's own helper. That is my reading of
    AppArmor, not run: the probe did not install a profile.
  - With the restriction lifted by sudo (a LABELLED run, `linux.userns.LABEL`), A mounts as the standard user with no
    fusermount3 and no fuse3 package (`rule1WithoutRestriction=mounted`).
  - **MOSS already installs an AppArmor profile** with its deb and rpm (`packaging/linux/apparmor-profile`: `userns,`
    with `flags=(unconfined)`, for the app's executable and the host's). One more entry for the mount helper's
    executable would ride the same root step the package install already takes, so no new kind of elevated step is
    added. That the entry allows a FUSE mount inside the namespace is my reading of AppArmor, not run.
- **C works as the standard user with no admin**, through fusermount3 (`linux.host.rule1`). fuse3 was already on
  both images (`/usr/bin/fusermount3`). Elsewhere the package is a dependency (S6). `/dev/fuse` is `crw-rw-rw-`.

### Rule 2: who can see it
- **A: no other process sees the mount in the normal namespace.** For the same user the mount point is an empty
  folder, and `/proc/self/mountinfo`, `/proc/mounts` and `df` count 0 FUSE mounts (run 3, grepped by type
  `fuse.fsprobe`).
  - **But a process of the same user reaches it through `/proc/<server pid>/root/<mount>`**
    (`outsideSameUserViaProcRoot` listed the files). The owner of a user namespace holds every capability in it,
    so this can't be closed against the person's own processes.
  - Another user and root got `Permission denied` there (FUSE without `allow_other`).
  - So the honest best on Linux is **"hidden, but reachable by path through /proc by the person's own programs"**.
- **C: every process of the user sees it by path.** `/proc/mounts` shows it to every user, the runner included.
  Another user and root get `Permission denied` (no `allow_other`).
- **Inside the runtime's bwrap** (its exact flags: `--unshare-user --disable-userns --unshare-net --cap-drop ALL
  --ro-bind / / --bind <scratch>`):
  - C's mount is carried: read and write passed (`bwrapSeesIt`).
  - From A's namespace, the read passed and every write got `Permission denied`. Run 3's `bwrapWriteDiag` shows
    this is not bwrap: a plain `touch` in the namespace, as its root (uid 0, the files shown as owned by 0), was
    refused the same way. The cause, in the probe's server or in the kernel's checks for a mount owned by a user
    namespace, is not isolated. **Writes through A are unproven.**
  - **Settled on 2026-12-01** (lane/fs-mount-helper; runs 46754750250, 46755442801, 46756236195; ubuntu-24.04 and
    26.04, the restriction left at 1 throughout).
    - **The EACCES has two causes, both in owner ids, and both are fixed in the helper.** The kernel refuses a write
      into a folder whose owner it can't map into the mount's user namespace. The namespace maps one id.
      - **Cause 1.** The far folder's group was root, which the server reported as overflow 65534: `root
        1002:65534`. A create there got EACCES, and in a folder owned by the user it passed (`write.noOverride`).
        **Fix:** the helper reports every node as owned by the namespace's own ids (`-owner`). A real helper does this
        by construction, since the holder's `FileStat` carries no owner.
      - **Cause 2.** With the user mapped to itself, the kernel's root inode starts with owner 0, which that namespace
        can't name, until a GETATTR replaces it. A create at the mount root got EACCES with no stat before it
        (`diag.self.launcherOnly`).
        - **Fix:** the launcher stats the mount root once it is mounted (`-statroot`).
        - **Result, the two fixes together:** creates at the mount root and in a folder passed (`fix.selfStatRoot`).
          So did an offset write, truncate, rename, an exclusive create that refuses an existing name, mkdir and delete
          (`write.shapes`).
    - **The map is the user to itself, not to 0.** In the root map, MOSS's fence (bwrap with no `--unshare-user`, run as
      the namespace's root) left the command `CapEff 000001ffffffffff`. Only the bwrap AppArmor stack stopped those
      capabilities from being used, and a system without that profile has nothing in its place. In the self map the
      launcher holds CAP_SYS_ADMIN as an ambient capability for the mount only, and clears it on every thread before it
      starts anything. Under both fences the command then had `CapEff 0` and `NoNewPrivs 1`, its `umount` of the mount
      was refused, and it read and wrote the mount (`fix.selfStatRoot.mossFence` and `runtimeFence`).
    - **The AppArmor entry.** With none, the launcher's `clone(CLONE_NEWUSER)` got `permission denied` (`noProfile`).
      - With `profile … <launcher> flags=(unconfined) { userns, }` (the shape of MOSS's Electron entry), it mounted
        and served on both images.
      - Under it, the bwrap the launcher starts takes bwrap's own profile: `moss-bwrap//&moss-unpriv-bwrap` on 24.04,
        where the packages' script installed it; Ubuntu's `bwrap//&unpriv_bwrap` on 26.04.
    - **What the unconfined entry passes down.** A program the launcher starts DIRECTLY inherits the entry, and gets a
      user namespace with every capability (`leak.directChildUserns`: `CapEff 000001ffffffffff`). Under bwrap that is
      closed (`leak.underBwrapUserns`: `unshare … Operation not permitted`). So the launcher must start nothing but
      bwrap.
      - A confined entry that may start only bwrap (`probe/fsprobe-mount-c.apparmor`) loaded, but its launcher's
        namespace clone was refused, and the kernel log showed no denial to read. That entry is unfinished: it goes to
        the launcher slice, with the security reviewer.

### Rule 3: failure (the server frozen 30 s under blocked readers, then resumed or killed)
- **C, observed every 1–6 s for 30 s:**
  - Hung over 4 s: a new `stat` in the mount; `ls -l` of the folder that holds the mount (an lstat of the mount
    root); `df` by the same user; `find ~` (walks into the mount).
  - Not hung: plain `ls` of that folder (13–18 ms); `df` by another user and by root (9–23 ms). FUSE refuses them
    before asking the server.
  - Blocked readers waited the whole 33 s and finished normally on resume. None was left in D state.
- **A, the same freeze:**
  - Hung: a `stat` inside the namespace, and the `/proc/<pid>/root` path.
  - Not hung, all outside the namespace: `df`, `ls -l` of the parent, `stat` of the mount point (15–19 ms each).
  - This is the property that makes A safe for the person's own programs: they can't trip over it unless they go
    through /proc.
- **Linux FUSE's request timeout exists on this kernel but is off.** The runner showed
  `/proc/sys/fs/fuse/default_request_timeout=0` and `max_request_timeout=0`. Only root can set them, and the setting
  covers the whole system. With them at 0, a frozen server holds its callers for as long as it is frozen. Run 4 sets
  them to 10 s (labelled, `linux.host.requestTimeout`). A reader blocked on the frozen server then got `Software caused
connection abort` after 15.2 s, and the timeout aborts the **whole connection**: every later call got `Transport
endpoint is not connected`, and the dead mount stayed listed until unmounted. So root can bound a hang, at the
price of the mount, which the helper must then remount.
- **The way out, by the unprivileged user:** `fusermount3 -u -z` (lazy) while frozen took 19–20 ms, and after it `df`
  answered at once. The `/sys/fs/fuse/connections/<n>/abort` file is owned by the mounting user (`--w------- fsprobe`).
  For A, the namespace and its mount go away with its last process.
- **The server killed under a read in flight** (C, 2 s delay per request): the reader got `Software caused connection
  abort` at once. Every later operation got `Transport endpoint is not connected` (10 ms). The dead mount stays listed
  until `fusermount3 -u` (it worked, as the user). A behaved the same, with `ECONNABORTED` at the kill.

### Rule 4: semantics (C, `noexec,nosuid,nodev`)
- **All passed:** write, append, truncate, `O_EXCL`, rename and rename over a name, mkdir -p, rmdir of a non-empty
  folder refused, delete, names with spaces and `é 日本`, a 300 KB binary byte for byte both ways, chmod +x, hard
  links (nlink 2 on the far disk), `fcntl` and `flock` locks, sqlite3 (CLI and Python), `git init/add/commit`, mmap
  write-through, fsync.
- **Symlinks** are made as text on the far disk (`readlink` there: `/etc/hosts`). The CLIENT follows them on its own
  disk: `lnk-out` read this computer's `/etc/hosts`. So a link's target is judged by the local sandbox, never by the
  server.
- **`noexec` holds:** `./run.sh` and a copied binary give `Permission denied` (126). `sh run.sh` still runs, as it
  does anywhere. Without `noexec`, `./x.sh` ran.
- **Changes made behind the mount's back showed at once** (0 ms for a new size, new content, a new name, a removed
  name), with both a 1 s and a 0 s kernel cache. Why go-fuse's loopback showed them sooner than the 1 s cache allows
  wasn't isolated. A real server sets this itself (S6's `cached` policy pushes invalidations).

### Storage (the coordinator's rule): PASSES
On a fresh mount, the local disk's free space didn't move (0 MB at every step), and no new file over 1 MiB appeared
in `/tmp`, `/var/tmp`, `/var/cache`, the user's home or `/root`.

| Step | What crossed the link |
| :- | :- |
| 1 MiB from the middle of a 200 MB file | 1.13 MiB, 9 reads: no whole-file fetch |
| the whole 200 MB file | exactly 209,715,200 bytes, 1,600 reads |
| `grep -r` over 2,000 files | 8 MB |
| a 200 MB write | 209,715,200 bytes, 1,600 writes, streamed to the far disk |

After unmount, the delta was 0 MB. What the kernel keeps is page cache, in memory only.

### Rule 5: cost
C, go-fuse loopback, the stock 1 s kernel cache, the delay applied to every request; cold / warm ms (FUSE requests).

| Workload | Local | +0 ms | +20 ms | +150 ms |
| :- | -: | -: | -: | -: |
| stat | 0 | 0.1 / 0 | 20 / 0 (1) | 150 / 0 (1) |
| readdir of 1,000 + lstat each | 3 | 9–12 | 171–174 (8, readdirplus) | 1,210–1,366 (8) |
| read 1 MiB | 0.5–0.8 | 1.6 | 142 (10) | 1,053 (10) |
| `grep -r` over 2,000 files | 10 | 170–280 (4,066) | 113,500 (5,605) | over 180,000 |
| `git status`, 200 files | 3 | 6–16 (73–302) | 2,200–6,400 (109–317) | 54,000 (720) |

What these say:
- Cost is requests × round trip.
- readdirplus makes a listing cheap: 1,000 entries take 8 requests.
- Each small file costs an open and a read, about 2.8 requests per file in grep. Over 20 ms that is 114 s for 2,000
  files.
- The 1 s cache expires during a slow run, so warm ≈ cold.
- S6's holder-pushed `cached` policy (long cache, invalidations from the holder's watch, a folder's subtree fetched in
  bulk) brought warm runs to local speed and a cold `git status` of 3,800 files to 0.96 s at +20 ms (S6, Linux).
  Batching small files' contents with the tree (S6's untried "M2" idea) is what would help grep.

## Windows (windows-2025 runner: Server 2025 Datacenter, build 26100)

### ProjFS: FAILS the storage rule
- **Rule 1:**
  - `Client-ProjFS` was **already Enabled on the runner image**, so `Enable-WindowsOptionalFeature` was a no-op
    (4 s, `RestartNeeded: False`). Enabling it on a machine where it is off needs admin, and whether that needs a
    restart is not measured.
  - The PrjFlt filter was loaded.
  - **A provider started as the standard user (Medium integrity) and served reads** (`mark-root` and `start` hr=0).
  - Class: one elevated step at setup (the optional feature, where it is off).
- **Rule 2, who sees it:** the root is a plain NTFS folder. Another account (the runner) read the standard user's
  projected files through it (`hi`, 8 entries) while that provider ran. Anything with NTFS access sees and hydrates
  it: Explorer, indexers, other programs. **It can't be limited to the bot's sandbox.**
- **Storage, measured:**

  | Step | What ProjFS asked the provider for | What stayed on C: |
  | :- | :- | :- |
  | read 1 MiB from the middle of 200 MB | the whole file: `offset=0 length=209715200` | +200 MB; the file became `placeholder\|hydrated`, 209,715,200 bytes allocated |
  | grep over 2,000 small files | every file whole | each file hydrated (+128 MB in that step) |
  | write 200 MB into the root | nothing | stays local only (`state=8 full`); the far disk never got it (`Test-Path` False) |

  At the end, 529 MB stayed on C: (400 MB of it logical). It stays until the provider or the person deletes the
  root, and no option turns hydration off: a placeholder's contents are cached to disk by design (Microsoft's
  "Cache State in the Virtualization Root", documentation).
- **Live?** No:
  - A file read once stayed **stale**: "first version" after the far file changed.
  - Only a file never opened showed the new content.
  - Only the provider's own `PrjUpdateFileIfNeeded` refreshed it ("second version" afterwards).
- **Provider gone:**
  - A file never read became "does not exist".
  - A file already read stays readable from the local copy: all 209,715,200 bytes, with the provider stopped
    (run 3). A second full read asked the provider for nothing.
- **Rule 3 (one file's callback hung):**
  - Other files, listings and `GetDrives` answered in about 0.3 s throughout.
  - The reader of that one file waited until the provider was killed, then got "The provider that supports file
    system virtualization is temporarily unavailable" (26 s).
  - Containment is good. The data model fails the owner's rule.

### WinFsp: a third-party kernel driver
- **Rule 1:** the MSI installed as admin in 3 s, with exit code 0 and no reboot. After that, a **standard user
  mounted** memfs both as a drive letter and as a network volume. Class: one elevated step at setup, which installs
  a GPLv3 (FLOSS exception) kernel driver (S6 has the licence notes).
- **Rule 2, which logon session sees it** (the standard user started by `CreateProcessWithLogonW`, as srt-win starts
  a pool account's command):
  - **A drive letter is per logon session.** `Y:` was there for the standard user and `False` in the runner's session.
    This is the same mechanism srt-win's patch 0005 already meets, where a pool account can't use the user's mapped
    drive.
  - **A network volume is global.** `\\fsprobe\share` was readable from the runner's session ("y"), and `net use`
    there listed it under `WinFsp.Np`.
  - So a pool account's mount can be kept out of the person's Explorer as a drive letter in its own session. A UNC
    volume is visible to everyone that the volume's security descriptor lets in.
- **Rule 3 (memfs suspended 30 s):**
  - Hung over 5 s: `type X:\f.txt`; .NET `DriveInfo.GetDrives()` free space; and **every new PowerShell process,
    whatever it did** (a `Get-ChildItem C:\` hung), because a PowerShell start enumerates every drive
    (`InitializeDefaultDrives`).
  - Not hung: `cmd.exe` `dir C:\`, `vol C:`, `net use`, and reading another drive (40–430 ms).
  - When the process was killed, the volume vanished and the blocked reader failed ("A drive with the name 'X' does
    not exist").
  - This drive was mounted in the runner's own session, the one that hung. **Run 4 froze a drive letter (`Q:`)
    mounted in the standard user's own logon session** (a pool account's layout) and watched the runner's session for
    25 s:
    - `Q:` was not visible there (`if exist Q:\` → no).
    - New PowerShell processes started and listed `C:\` in 263–268 ms.
    - `cmd` was fine.
    - So the drive-enumeration hang stays inside the session that has the drive. The `DriveInfo` observer of that
      run failed to parse (a quoting slip), so it is not counted.
  - WinFsp's own IRP timeout was not reached in 30 s. From memory it defaults to minutes, configurable per volume; not
    run here.
- **Storage and cost: not re-measured here.** S6 measured WinFsp: no disk cache of its own, it re-reads a file's
  contents at each open, and a warm `git status` took 2.5 s at +20 ms.

### The built-in redirectors: FAIL rule 1
- On Server 2025, `Install-WindowsFeature WebDAV-Redirector` and `NFS-Client` both answered
  `SuccessRestartRequired`. That is admin plus a reboot (runner). The WebClient service doesn't exist before that.
- WebClient (WebDAV) has been deprecated since November 2023 (Microsoft's deprecated-features list, documentation).
- From third-party documentation, not Microsoft's: the NFS client exists on Windows 11 Pro, Enterprise and Education,
  not on Home.
- Not probed further.

## 7. Sandbox fit, from the code (lane-int/moss 29ee5f1eb, agent runtime 0.0.92)

Read, not run. Each point names where it is decided.

**The holder's judging is per request and reusable, but it is shaped for whole-file tool calls.**
`LocalHolder` (`tree/holder.ts`) judges each call on its own: it resolves the path on its own disk (`#resolve`), checks
the fence twice, as written and folded (`#fenced`), applies the peer floor (`peerWriteRefusal` and `peerReadRefusal`
in `fence/peer-floor.ts`: every `.git`, the shells' start files, `.vscode`, `.claude`, credential files and the secret
places), and then judges a change at the stricter of the two levels (`#judge` → `judgePeer`, `tree/judge.ts`). A file
server on the bot's computer would turn each kernel request into one `tree.*` call through `RemoteHolder`
(`tree/remote.ts`) and the link's `tree.*` service (`tree/service.ts`). So the holder still judges every request
through the same code. The interface is missing these:

| What a file server needs | Today's `tree.*` | Gap |
| :- | :- | :- |
| lookup / getattr | `tree.stat` → `FileStat {type, size, modifiedAt, executable}` | no inode, no nlink, no mode bits, no owner, no ctime or atime; git's index and NFS file handles need a stable file id |
| readdir(plus) | `tree.list` (attributes included) | fine; no cookie or paging for a large folder |
| read at an offset | `tree.read` with `offset`, `length` ≤ 16 MiB | fine |
| write at an offset, append | `tree.write` replaces the WHOLE file (it truncates to 0, writes, then calls `datasync`; ≤ 16 MiB) | missing: a write at an offset, and an open handle. Every NFS WRITE of 32 KiB–1 MiB would rewrite and fsync the whole file |
| truncate, chmod, utimes (SETATTR) | none (`executable` on `tree.write` only) | missing |
| create exclusive, mknod | none | missing (`O_EXCL` semantics) |
| rename over an existing name | `tree.move` | its replace semantics need checking against POSIX `rename` |
| hard link | none | missing; the S6 rule and the Windows peer-folder probe treat hard links as an escape to refuse |
| symlink, readlink | `tree.symlink`, `tree.readlink` | fine; links that leave the area read as "refused" (holder rule) |
| fsync, statfs | none | `tree.write` already syncs; statfs must be answered locally |
| locks | none | must be local-only (macOS `locallocks`; FUSE without `EnableLocks`) or refused |

**A card can't be raised in the middle of a file operation, and today's answer binds content.** At `ask-risky` a
peer's change runs the holder's reviewer (a model call) on each write (`judgePeer`: `review` → `reviewer(...)`),
and where the level asks, it needs a signed answer bound to that exact call. For `tree.write` the binding includes
the data (`treeCallBinding("tree.write", { path, data })`). A kernel request can't wait for a model or a person: NFS
times out at `timeo` and FUSE holds the caller. So a mount needs a grant settled before the command starts, as
`RequestAccess` settles one for a peer's command today (`computers/fenced-executor.ts`: "by the person's yes to the
holder's card, as a one-call RequestAccess grant"). That means a new kind of holder grant: "writes under folder F, for
this command, until it ends", judged once with the level, the reviewer or the card. Every later request is then
checked against that grant, the fence and the peer floor alone. What a write gets without a grant is the server's
choice: EROFS (a read-only mount, or each write refused) or EACCES. The bot learns of it only through its command's
stderr. Run 4 showed both ways on macOS NFS: a far-side refusal reaches the command as `Permission denied`, and a
read-only mount as `Read-only file system`, with reads still working. Linux FUSE with `ro` answers `Read-only file
system` too. Linux's far-side refusal was not obtained: a dead mount stacked under it answered ENOTCONN, a probe
artifact. The engine can add a line to the tool result naming the grant to ask for.

**Walkers that would enter a mount under the scratch folder.** The mount point `<scratch>/home/<Computer>` sits inside
a write root. On Linux, `sandboxSettingsOf` makes each bot's scratch folder a write root (`fence/sandbox-settings.ts`,
the `writeKeep` loop over `open.scratch`).
- **The agent runtime's per-command walk** (`expandPatternsChecked`, runtime `sandbox/linux-bwrap.ts`; budget
  `PATTERN_WALK_PER_COMMAND` = 400,000 entries / 3 s) walks every write root. It skips only `node_modules`, by name.
  It has no mount-boundary (`st_dev`) check, and the settings MOSS passes (`filesystem: {allowWrite, denyWrite,
  allowRead, denyRead, …}`, SDK `protocol/config.ts`) have no skip list. So today the walk would descend into every
  mount. Over a slow link it would run out its budget and drop the scratch folder from the write roots (fail closed).
  Over a frozen server its synchronous `readdir` would block, and the 3 s cap is checked only between reads.
  Deciding "never descend into a mount root" needs a change in the runtime (clover-sdk): a `st_dev` change or a
  listed set of mount roots.
- **MOSS's own repo-config scan** (`configNamed` → `gitRunLaterPlaces`, `fence/sandbox-settings.ts`; 6,000 folders,
  6 deep) walks the same roots synchronously in the engine. It would enter the mount too, and on a frozen server it
  would block the engine's thread.
- **The file tools.** A `Glob` or `Grep` with no path searches the start folder, which is the scratch folder, and
  would walk the mounts too.
- **The sweep** (`sweepRoots`, Linux peer-folder calls only, `fence/peer-folder-linux.ts`) walks a peer call's roots.
  It doesn't involve a local bot's scratch.

The rule that follows: no process that the engine depends on may ever touch a mount, and every walker must stop at a
mount root. The S6 report reached the same rule for the server ("a FUSE server must never run in a process that may
itself touch the mount").

**Seatbelt on macOS.** The bot's Bash profile denies all network (`(deny network*)` under `(deny default)`, in the
runtime's profile and in `fence/macos-profile.ts`). The NFS client's traffic is the kernel's, not the process's. The
probe ran `sandbox-exec` with each of these (macOS above):
- Under `(deny network*)`, a command still reads and writes the mount, and can't connect to the export's port.
- Path rules on the mount are enforced.
- `(deny default)` with `file-read*` allowed reads it.

So the network deny needs no exception. The write roots and denies must name the mount's path as for any folder:
under Seatbelt, `<scratch>/home/<Computer>/…` is inside the scratch write root. Writes the holder must refuse are
refused at the holder, not by Seatbelt.

## 6. Lifecycle

- **Only the main computer ever mounts** (the coordinator's fact, confirmed in the code). `BotService.botsRunHere()`
  returns the bots only when `gate.main.runsHere()` (`bots/service.ts:433-434`). A computer that isn't main refuses a
  turn for its own bot (`bots/rpc.ts:365`, `not_main`). So the mounts live on the main computer, one per other paired
  computer, and a non-main computer only serves.
  - **When the person makes another computer main, the old main's mounts must be gone before, or as, its bots stop
    there.** That means unmount, or let the namespace die, at the hand-over. The new main mounts when its bots'
    first command needs one.
  - The old main then becomes a computer the new main mounts. A stale mount left on the old main would keep pointing
    at a server whose engine no longer runs the bots. Linux (C) showed what that looks like: the mount stays listed
    and every call gets `Transport endpoint is not connected` until the user's `fusermount3 -u`. On macOS a hard
    mount blocks its callers until `umount`.
- **When to mount, measured:**
  - Mounting costs 35–50 ms on macOS.
  - On Linux (A) a namespace is per command by nature: it is born with the command and ends with it. This matches
    "mount at the command's start, nothing left after it".
  - On macOS and Linux (C) a mount is global to the user. It is better held for the session, with one per other
    computer, than made per command.
- **Ending:**
  - macOS: the user's `umount` (40 ms; 2.06 s for a dead hard mount, which also freed its blocked callers).
  - Linux C: `fusermount3 -u`, or `-u -z` while frozen (19–20 ms).
  - Linux A: nothing. The mount goes with the namespace's last process.
  - WinFsp: the volume goes with its process.
  - ProjFS: the root stays on disk with every hydrated file, until something deletes it.
- **After a crash of the engine:**
  - macOS SAFE: the kernel removed the dead mount by itself about 22 s after the server stopped answering
    (`deadtimeout`).
  - macOS hard: the mount stays, and its callers block until the user's `umount`. No admin is needed.
  - Linux C: the mount stays listed, with ENOTCONN, until `fusermount3 -u` (as the user).
  - Linux A: nothing is left once the command's processes are gone.
  - So the next start can find its own mounts in the mount table (`mount` and `/proc/self/mountinfo` list the
    mounting user) and clear them without admin rights.
- **After a power loss:** nothing persists on any of these. They are not in fstab. ProjFS is the exception: its
  root folder and hydrated files remain on disk. This is from how they work, not run (a runner can't be power-cycled).

## The verdict per OS

| OS | Mechanism | Rule 1 class | Who sees it | Frozen 30 s / killed | Live? | Local disk | Cost (+20 ms) | Unproven |
| :- | :- | :- | :- | :- | :- | :- | :- | :- |
| macOS | NFSv3 loopback, SAFE options | no admin | every program of the user by path; other users unless the folders above are 0700; `df` lists it; Finder's disk list (not its sidebar, per `nobrowse`) | errors at 12–17 s; another user's `df` hung 6–10 s; the kernel removed the mount at about 22 s / the same | yes (`actimeo=1`: 0.1–0.9 s; `noac`: about 0, except removals) | passes: 0–5 MB, no cache folder | git status 24 s, grep over 180 s | the network-volume consent prompt for an app; a dialog on a real Mac |
| macOS | NFSv3 hard (default) | no admin | as above | every caller blocked until `umount`; another user's `df` hung the whole time | yes | passes | as above | |
| macOS | WebDAV | no admin | as NFS | `stat` hung 30 s; the mount removed itself | cache | **fails**: +200 MB read, write spooled | not run | cache bound and lifetime |
| macOS | FSKit | **fails**: System Settings switch, signed extension | | | S6: no | | | |
| Linux | FUSE in a private user + mount namespace | **one elevated step at setup**: an AppArmor entry, riding the profile MOSS's package already installs; no admin where the restriction is off | only the command's namespace; the user's own programs through `/proc/<pid>/root`; not other users or root | inside: hung until resumed; outside: nothing hung / ECONNABORTED at once | yes (reads) | passes (C's numbers; same kernel client) | as C | writes settled 2026-12-01 (owner override + root stat, self map); a confined AppArmor entry (the unconfined one works but passes a capable userns to anything the launcher starts directly) |
| Linux | FUSE through fusermount3 | no admin | every program of the user; `/proc/mounts` lists it to all; not other users or root | the user's `df`, `ls -l` and `find ~` hung; other users fine; lazy unmount 20 ms / ENOTCONN, `fusermount3 -u`; with root's `fs.fuse` timeout at 10 s, the reader got ECONNABORTED at 15 s and the whole mount died | yes | passes: 0 MB | git status 2.2–6.4 s, grep 114 s | |
| Windows | ProjFS | one elevated step (the optional feature, where it is off; on by default on the runner) | everything with NTFS access, Explorer included | one hung file blocks only its reader; killed: "provider … unavailable" | **no**: stale after the first read | **fails**: a 1 MiB read hydrated all 200 MB, kept until deleted | not run | |
| Windows | WinFsp | one elevated step (a kernel driver MSI) | drive letter: its logon session only; UNC volume: every session | in the session that has the drive, every new PowerShell process hung (drive enumeration), as did `type` and `DriveInfo`, while `cmd` was fine; with the drive in a pool session, the person's session was unaffected / the volume vanished | yes (S6) | none of its own (S6) | S6: git status 2.5 s | the IRP timeout |
| Windows | WebDAV and NFS redirectors | **fails**: admin and a reboot | | | | | | |

## What follows

**The one mechanism per OS that could be built on.**
- **Linux: FUSE in a private user + mount namespace per command (A).**
  - It is the only mechanism found on any OS where the owner's "only in the bots' environment" holds against
    unrelated programs: nothing outside the command's namespace saw it or hung on it, and it ends with the command.
  - Its residual: the person's own programs can reach it through `/proc/<pid>/root`, and only the person's.
  - It needs MOSS's package to install an AppArmor profile on Ubuntu, where unprivileged user namespaces are
    restricted (both images).
  - Fallback: C through fusermount3. It is simpler, but every program of the user sees it, and the user's own
    `df` and `find ~` hang while it is frozen.
- **macOS: NFSv3 on loopback with SAFE options, from a Go or Rust helper** (S6's go-nfs work carries over). The
  helper must answer every call within its own deadline, under the client's `timeo`, so that a silent link becomes
  an error and not a frozen mount.
  - It is the only kernel-extension-free, approval-free mount that passed storage.
  - Honest limits: it is global, so reachable by path by the person's programs, and listed by `df` and Finder's disk
    list. Other users are kept out only by 0700 folders above it.
  - A frozen server stalls other programs' `df` for seconds. Against a 16 s silent link it errors at 12–17 s and is
    torn down by the kernel at about 22 s, so the engine must remount.
  - The network-volume consent prompt on a real Mac is the open risk.
- **Windows: none passes all rules.**
  - ProjFS is approval-free and contained under a hang, but it is hydrate-and-cache by design (fails storage and
    liveness).
  - WinFsp is live, but it needs a kernel-driver install, and a frozen server hangs every new PowerShell on the
    computer.
  - The built-in redirectors need a reboot, and WebClient is deprecated.
  - If one must be chosen, WinFsp with a drive letter mounted inside the pool account's own logon session is
    invisible to the person's session, live, and its freeze left the person's session unaffected (run 4). It costs
    one elevated install of a third-party kernel driver; MOSS setup is already elevated once.

**What stays impossible.**
- On macOS and Windows a mount can't be made visible only inside the bot's sandbox. At best it is "hidden, but
  reachable by the person's own programs by path". On Windows a per-logon-session drive letter comes closest.
- On Linux the owner's rule can be met except for `/proc/<pid>/root`, which the person's own processes can always
  use.
- On every OS a frozen server blocks the bot's own callers for as long as the client waits. On macOS and with
  Linux C it also blocks other programs that stat the mount.

**Rough size of a real build** (an estimate, not measured):
- **New components:**
  - **A file-server helper per OS**, a separate process and never the engine: Go (S6's code is a start) or Rust
    beside `native/link`. go-fuse for Linux, an NFSv3 server for macOS, WinFsp's API for Windows. It holds no
    policy: it turns each kernel request into a `tree.*` call over a local socket to the engine.
  - **The holder's missing calls** (§7 table): an offset write, setattr, link (or refuse it), create-exclusive, a
    stable file id in `FileStat`.
  - **A pre-settled "writes under F for this command" grant on the holder**, judged once.
  - **A mount-root stop in every walker:** the runtime's walk (clover-sdk), `configNamed`, Glob and Grep.
  - **Linux:** the namespace launcher in front of bwrap, and the AppArmor profile in the deb and rpm packages.
  - **macOS:** the 0700 mount root and the remount on the kernel's dead-mount teardown.
  - **Windows:** a WinFsp install step and per-pool-account mounts.
  - Order of size: a few thousand lines per OS, plus the holder's additions.
- **To be reviewed as a sandbox boundary:**
  - the helper's request translation, since every request must reach the holder's judge;
  - the grant's scope;
  - the export's authentication on macOS (the one-time path, a single MOUNT, 0700);
  - the namespace launcher and the AppArmor profile on Linux;
  - WinFsp's security descriptor and its session scoping on Windows.

**Where this file relies on documentation or memory, not a runner:**
- FSKit's switch and corruption (S6 runner output and Apple's forums).
- macOS's network-volume consent prompt (memory). The mount_nfs unresponsive dialog (man page).
- `nobrowse` and the Finder sidebar (man page).
- ProjFS's cache states (Microsoft documentation).
- Enabling ProjFS from off (not run: on by default on the runner).
- WebClient's deprecation (Microsoft documentation). The NFS client's Windows 11 editions (third-party
  documentation).
- WinFsp's IRP timeout and licence (memory and S6).
- That the AppArmor profile would allow the namespace mount (reading, not run).
- Power-loss behaviour (how they work).
- Not probed at all:
  - shutdown with a frozen mount;
  - Explorer, Finder's sidebar and the Desktop (no screen on a runner);
  - whether a blocked reader on macOS can be killed;
  - distributions other than Ubuntu;
  - a real Windows 11 client;
  - a real link between two machines.
- Not obtained:
  - Linux's "kill a blocked reader" (the read finished before the kill in all three runs);
  - Linux's far-side refusal (a probe artifact).
- The build size (an estimate).
