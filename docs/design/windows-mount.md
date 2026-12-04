# The cross-computer mount on Windows (WinFsp)

Status: wired into the engine (`packages/core/src/mount/windows-mounts.ts`) and on wherever WinFsp is installed; where it
isn't, a bot is told once what to install. The helper's rows run on GitHub's Windows runners
(`.github/workflows/wm-win-mount-rows.yml`). `WINFSP_BLOCK` in `packages/core/src/fence/win-winfsp.ts` stays off.

## The shape

- **The helper** (`native/mount/src/windows`, `moss-mount.exe`) serves another computer's folder as a WinFsp volume. It
  runs as the person's own account (the engine's), never as a sandbox account. WinFsp's own DLL is loaded by full path
  from the folder WinFsp's installer records; no WinFsp code is compiled into MOSS, and WinFsp's installer is used
  unmodified.
- **The point** is a junction at `<scratch>\home\<Computer>`. The helper opens the scratch folder and then `home`
  relative to it, following no link, and checks that each is a plain folder owned by the person and is the very folder
  the engine made (volume serial and file id). It keeps `home` open with no delete sharing, then creates the point
  relative to it with a protected access list of its own. The point goes when the helper ends.
- **Who may open** is a lease on a sandbox account (below, The lease). The engine names the live leases. The helper
  refuses any other opener at its first callback, before any lookup or any traffic to the other computer. Every handle
  remembers its lease, and once the lease is dropped every later request on that handle is refused.
- **What every file shows** is one descriptor made by the helper: owner SYSTEM, the leased accounts only, read or
  modify. A change to it is refused. Data and file information are not cached by the kernel, so every request reaches
  the helper.
- **WinFsp's devices and driver.** `sandbox setup` (elevated) writes two things where WinFsp is installed, recording
  first what was there:
  - a deny for MOSS's sandbox group, first in the descriptor Windows gives WinFsp's control devices whenever the driver
    makes them (the `Security` value of WinFsp's device class), so every load starts with it;
  - the same deny first in the descriptor of WinFsp's driver service.

  Both name only MOSS's sandbox group, so the person and other WinFsp products keep working as before. `sandbox
  remove` puts back exactly what was recorded, byte for byte. Setup changes nothing when the class value is neither
  WinFsp's own nor MOSS's (another product or an administrator set it); bots then get no live folders on that
  computer, and the reason is said.
- **The repair.** Setup also registers a standing task that runs as SYSTEM and does one thing: put MOSS's two denies
  back as setup would (a WinFsp update or reinstall can lose them), still leaving a foreign value alone. The person may
  start it; MOSS's sandbox accounts may not start, change or replace it or its script. `sandbox remove` deletes it
  first.
- **The engine's check** is effective: whether a sandbox account's token is granted any right on WinFsp's loaded control
  devices, may start or change WinFsp's driver service, or may have WinFsp's launcher start a file system that runs as
  anyone but its caller. It is not about whose value is set: a value another product or an administrator set that keeps
  the sandbox accounts out counts as safe. When the check fails, the engine starts the repair once, waits a bounded
  time, and checks again. If it still fails, every sandboxed command on that computer is refused, with one sentence that
  names the cause and the fix. Where WinFsp isn't installed nothing is checked and nothing is refused. A separate answer
  says whether live folders can work (whether the person may make a volume).

- **What is kept, and for how long.** Windows keeps no file information, descriptor or listing of the volume (WinFsp's
  timeouts are 0) and caches no data for a handle (each one is opened without caching). What it may still keep is the
  pages of a file that a mapped view brought in, after the view and even the handles are gone. On the engine's
  `mount.invalidate` (a change on the holder, or a change to the person's read rules there), the helper names the paths
  to WinFsp, whose driver purges each file's cached data and drops what it kept of it; for `all`, every path opened in
  the mount (at most 65,536). Whatever happens, the helper does the same for all of them every `watchedMaxMs` (300 s),
  and re-reads a folder's listing that is older than that. The next read then reaches the holder and is judged again.
  While an invalidation is pending, renames are refused (try again); once it has found WinFsp's lock taken, new opens
  are refused too until it is done, so no flood of renames or opens holds it off.

- **Leases.** The helper takes only `<account SID>/*` or `<account SID>/<logon SID>` keys whose account half is an
  account's own SID (`S-1-5-21-<a>-<b>-<c>-<rid>`, never a well-known or built-in group) and whose logon half is
  `S-1-5-5-<x>-<y>`. The engine takes the account SID from the install marker's member for the principal it leased,
  never from anything else.

- **The helper's own process** is hardened when a mount starts: no code made at run time, no legacy extension points,
  images only from the system's own disks (never remote, never low-integrity), strict handle checks, system fonts
  only, and a job of its own that lets it start no process and caps its memory at 1 GiB.

## Limits

- **A mapped view keeps what it already read.** When a lease is dropped, its handles are refused at their next use,
  and so is a page of a mapped view that the system must fetch. But bytes a process already has in memory, a page of a
  view it has already read included, cannot be recalled.
- **A WinFsp upgrade may lose the deny.** An install gives the driver service a new name, and an update may rewrite
  what setup wrote. The engine's check then fails closed until setup runs again and the deny is back.
- **Paths through the point.** A program that asks for the final path of a file inside the mount gets error 1005: the
  junction leads to a volume Windows doesn't list. Tools that need it can't resolve paths there.

- **A rebranded WinFsp.** A product built from WinFsp's source under its own name has its own device class and its own
  driver service name. MOSS neither stamps nor detects it: only WinFsp itself is covered.
- **Another product's WinFsp drive.** A drive another WinFsp program has already mounted (an rclone or SSHFS-Win drive,
  say) is reached under that program's own permissions. MOSS's read rules and deny stamps are entries in NTFS access
  lists and don't hold there: a sandbox account reaches whatever that drive lets it.

- **WinFsp's network provider comes first.** WinFsp's installer puts its network provider first in Windows' list
  (measured: `WinFsp.Np,RDPNP,P9NP,LanmanWorkstation`), so every network name the computer looks up is offered to it
  first. MOSS makes no network volume; this is WinFsp's own install.
- **Windows Defender sees what a bot opens.** When a bot's command opens a file in a live folder, Defender may scan it
  like any other file, and with automatic sample submission on, Windows may send such a file to Microsoft.

- **How each sandbox account is judged.** For every account in the install marker, two ways, the most granted counting:
  the access list walked in order for a token holding the account, the sandbox group and every well-known group a local
  logon may carry; and a real access check (Authz, from the account's SID), which counts every group the account is in.
  An entry that isn't a plain allow or deny makes the list unjudged, which fails closed. Where the helper can't be run,
  the services' key is read instead, and only an explicit "no match" there counts as WinFsp absent.

- **Programs that walk into a live folder** (Explorer, the search indexer, thumbnailers, recent-files lists, backup
  tools) are not leases: they are refused at once, and nothing of the other computer is fetched for them.
- **While any process maps a file, its kept pages stay.** Windows can't purge the pages of a file some process still
  has mapped, so after a rule change another process that holds a handle opened before it can map those pages too,
  until every view of the file is let go (measured: the purge goes through once no view is left).
- **A write through a mapped view can be lost without notice.** Windows writes a mapped page back later; if by then the
  other computer refuses the write (a rule changed, or the command has ended), the command was already told it
  succeeded. Measured: a view's dirty pages after access was refused fail their flush ("Access to the path is
  denied"), and the other computer's copy is unchanged.
- **A page that is gone ends the reader.** Once access to a file is refused and its kept pages are purged, a process
  that reads that file through a mapped view gets an in-page error, which ends most programs (measured: .NET exits
  with `System.ExecutionEngineException: In page error`, exit 0xc0000006), the same for a section another process
  shares.
- **No timeout for a stuck helper.** WinFsp's own request timeout did not complete a request the helper never answered:
  a read waited more than 100 s (measured with the helper's process suspended). The engine's heartbeat, which ends a
  helper that stops answering (and with it its volume), is what must end such a wait.
- **More than 32 at the other computer, briefly.** The engine frees a request's slot at its own deadline, while the
  other computer may still be working on it, so the other computer can see more than 32 of a mount's requests at once
  for as long as those run on.
- **A delete-on-close removes nothing.** A file opened to be deleted when closed (`FILE_DELETE_ON_CLOSE`) stays on the
  other computer: measured, WinFsp passes no delete to the helper for it (cleanup comes without its delete flag, and
  no delete check is asked). A plain delete, and a delete marked on an open handle, are carried out.
- **A Windows in another language counts WinFsp as present** where the helper can't be run: only reg.exe's English
  "no match" counts as absent, so the check then runs (and fails closed without the helper). The safe side.

## Packaging requirement: the helper beside the engine

The engine's check runs the helper, `moss-mount.exe`, and looks for it beside the running engine: in the protected copy's
folder, `%ProgramFiles%\MOSS Sandbox\<the person's SID>\`, next to `moss-core.exe` (only SYSTEM and administrators write
there). MOSS's installer must put it there. Where WinFsp is installed and the helper isn't, every bot command is
refused, and the person sees:

> Bash was refused: a fenced process can't be started here: WinFsp is on this computer and MOSS can't check that its
> sandbox accounts are kept out of it (MOSS's WinFsp check isn't installed); reinstall MOSS

Where WinFsp isn't installed, nothing is checked and nothing is refused, so the missing helper changes nothing there.

## Before the block is switched on

- MOSS's installer puts `moss-mount.exe` beside `moss-core.exe` in the protected copy (above).
- A Windows security review of the block has answered: above all the standing SYSTEM task, its script, its record and
  every folder above them.
- `WINFSP_BLOCK` in `packages/core/src/fence/win-winfsp.ts` is turned on in the same change that makes the sentence in
  `services/site/content/docs/sandbox.md` true for released builds.
- A mount that names leases refuses a change request that names no opener.
- `--clear-leftover` runs ONLY when the engine is about to mount and its own mount is blocked by something at the point:
  never at the engine's start, never on a timer.
- The engine drops a name from the other computer that isn't valid UTF-16 before it reaches the helper (the helper fails
  a listing that carries one as an I/O error, at once, rather than hide just that name).
- The engine's mounts on Windows read the check's live-folders answer before offering a mount; where it says not
  possible, they say why.

## The lease

A bot command runs as the sandbox account the fence leased for it alone, and for the command's life that account is
leased on the bot's live folders (`<account SID>/*`), sent to the helper and in force before the command starts. When the
command has ended the lease is taken off again before the fence lets the account go.

## The design review's list

The mount is wired with item 1 left off (`WINFSP_BLOCK` stays off); the rest is held by the helper and the wiring.

1. WinFsp's block is on in its reviewed form: the presence check always runs the helper; the per-account access check
   fails closed on anything it can't judge; the class value is written at setup; the repair task as it is; WinFsp
   present and not blocked refuses every sandboxed command.
2. Lease identity: the account's lease is in force (`mount.callersApplied`) before its command starts and is taken off
   before the fence lets the account go; on a mount that names leases the engine refuses a change without `as`; the
   helper checks the lease at cleanup too.
3. A live leftover process keeps its account out of the pool until it is gone (a row of the fence's). Observed: a
   sandboxed command starts nothing outside its job through WMI, scheduled tasks or services.
4. The point: `--clear-leftover` runs only on the engine's own mount path when its point is blocked; the rows count
   each try as the mount at the right place or a clean refusal; the removal uses the handle that was checked.
5. Availability: at most `MOUNT_INFLIGHT` (32) requests in flight, held by the helper (refused past it, never waited
   for on a dispatcher thread) and by the engine (EAGAIN); no request served on a dispatcher thread when a thread
   can't be made; a helper-wide budget for kept listings, refused cleanly past it; ONE HELPER PER BOT AND COMPUTER (a
   helper never serves several bots' leases).
6. Resync: an invalidation is retried until it is done, and renames wait for it; the helper's own listings are
   dropped on an invalidation; the purge reaches every file that may still have kept pages.
7. Hardening: the ENGINE makes the helper's job (killed with the engine, no breakaway, one process) and starts the
   helper inside it; the helper inherits only its standard input and output.
8. Disclosures: Defender's sample submission; WinFsp's network provider first; walkers refused; a page a view has
   mapped stays readable until the view is let go; a mapped write can fail without notice.
9. Rows on a real Windows runner, green and failing their job on any failed expectation: R1 to R12 and R2b, the
   strengthened R5, R6 beyond 48 requests, the resync rows; and what WinFsp's 60 s request timeout and its purge of
   dirty pages do.

Also: the engine drops names that aren't valid UTF-16 before they reach the helper; `--clear-leftover` is the only
place the person's helper removes anything in a bot-writable folder (a junction the person owns, only); the helper
beside the engine in the protected copy; WinFsp as packaged (its open-source exception; credit and a link; its
installer unmodified).
