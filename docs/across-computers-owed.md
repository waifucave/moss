# Across computers: what still needs a deployed service or real hardware

Begun on 25 November 2026. A bot works on all of the person's paired computers as one folder tree (`home/<Computer>/…`,
`home/memory/`, `bots/<bot>/…`). What is proven, and how, is in
`packages/core/test/runtime-sdk/turn-loop/tree-handoff.e2e.test.ts`, `packages/core/src/links/tests/daemon-two-engines.test.ts`
and the `computers` acceptance unit (`scripts/acceptance/computers-step.ts`). This file lists what those proofs cannot
reach, because it needs something that isn't in a test run.

## Git on another environment

A bot can commit in a repository on another paired environment. In attached mode, attach to the
environment with the repository and run Git there using that environment’s paths. In by-folder mode,
a leading `cd home/<Environment>/…` runs the command there. A local command that sees the repository
through a live folder does not have the same access to Git’s files.

The stricter of the two approval levels applies. At Ask if risky and Accept edits an ordinary Git
commit in a project can run immediately in Bash. PowerShell commits and other commands outside the
ordinary list go to the receiving environment’s reviewer and its usual card if needed. At Fully automatic on both it
runs as the person there. Ask and Read only keep their existing restrictions. Git uses the identity
and signing setup on the receiving environment. If Git needs a sign-in or an interactive signing
prompt, complete it on that environment.

`packages/core/test/computers/peer-open.test.ts` checks the resulting commit in a real repository
using two environments on an in-memory link. This does not exercise two physical devices.

## Needs a deployed service

- **The lease's handshake service.** Which computer may act for a bot (the lease, `links/handshake*.ts`) is settled
  through the handshake service between computers that aren't on one network. The two-engine rows
  (`packages/core/src/links/tests/daemon-two-engines.test.ts`, in the link job on Linux and macOS) run the service's own
  Worker code on loopback through its node harness (`services/handshake/test/node/harness.ts`). There a lease is taken,
  renewed and handed over through it. The main keeps the bots while it is still linked to the other computer and the
  service stops answering, and it stops and says why, in one sentence, when it reaches neither. A peer that is off,
  a main that restarts and a main that comes back after the other took over (the bots move back between turns) are
  covered too. Pairing a fresh computer leaves the bots where they ran, and Make main moves them, with and without the
  service.

  A pair with no handshake service (an engine that names none) keeps its lease in memory only. The main that restarts
  is the main again with nothing pressed, and a person's later choice of the other computer still wins
  (`lease/tests/no-handshake-restart.test.ts`). A computer lets the bots go only after the one taking them says it can
  run them (`link.lease.ready`), and that one starts only on `link.lease.take`, so the two never run them at once
  (`lease/tests/ready-before-letting-go.test.ts`). When both have started, the computer whose home was set up first
  keeps them, then the lower device id.

  Owed: a lease taken and handed over through the deployed service between two computers on different networks, on a
  real line. The harness runs the same code on one machine.
- **The short pairing code.** The typed code (40 bits naming a rendezvous slot, 80 bits of secret,
  `links/pairing.ts`) waits in a slot the service holds. The proofs pair with the QR, which carries the host's key and
  addresses itself, so the code's round trip through a deployed rendezvous is unproven.
- **The relays.** With `relay: "disabled"` and no lookup, the sidecars reach each other only on loopback, and only
  while one of them keeps running: where a peer is then lives only in a running sidecar (the QR's address, a dial
  that came in). Each engine now also keeps, per paired computer, the direct addresses its authenticated links were seen
  on (`<home>/devices/addresses.json`, at most 4 a computer, newest first; `links/known-addresses.ts`) and dials them at
  its start, so after both engines restart they find each other again while the addresses hold (a changed LAN address
  is not covered). The unit rows over the in-memory wire (`links/tests/known-addresses.test.ts`) and the real link
  process (`links/tests/sidecar.test.ts`) prove the recording; the `computers` unit's last row restarts both engines. A connection
  through the n0 relays (or MOSS's own), and the fallback to a relay when no direct path opens, is unproven here.
- **The memory mailbox through a deployed relay** (step 5's part 3, 5b). A memory change for a computer that is off is
  kept as sealed mail by the one relay plugin that is on (sync/relay-mailbox.ts): sealed to that computer's box key,
  signed with the sender's link key, 30 days at most. It is proven on the in-memory relay only. A real relay
  (relay-cloudflare in the person's own Cloudflare account) keeping and handing back that mail is unproven until one is
  deployed. With no relay on, which is the default, memory reaches a computer that was off over its link once it's
  back. With two on, none is used and the person is told.

## Needs real hardware

- **Two machines on a real network.** Every proof runs both engines on one machine. A call to another computer across a
  real LAN, with its latency and its drops (a link that goes and comes back mid-call, a computer that sleeps), is
  unproven; "computer offline" is proven only for an engine stopped on the same machine.

  **The two-Mac check** (`scripts/xc/two-mac-check.ts`) is the run that closes this item once it has been run
  between two Macs. It pairs one engine on each Mac (the same user on both, driven from one Mac over ssh with
  BatchMode). It then checks that:
  - a bot's command runs on the other Mac;
  - a command writes its folder there after the holder's card;
  - the engine ended mid-command gives a clear error in time;
  - the next call works once the engine is back;
  - and it measures the latency of a call and of a streamed command.

  Its default mode (`--via ssh`) keeps both links on loopback and carries their datagrams over the ssh connection's
  forwards, so no engine listens on the network and neither firewall is asked. A forwarded run closes the latency, a
  lost link (the engine ended, and the forward itself dropped) and two real machines. The link's own listener across a
  real network stays open until a `--direct` run (each link on its Mac's Tailscale address), which is refused while
  either firewall is on. The report's first line says which mode ran.

  Keychains:
  - On the second Mac the run makes no keychain at all and runs no `security` command. Its engine keeps its secrets and
    its device key in files in its temp home, removed with it.
  - On the Mac that drives it, the run makes one throwaway keychain file, as the acceptance run does. That adds one entry
    to the user's keychain search list. The list is read before the run and put back exactly as the first step of every
    cleanup (a failure or a signal too). It is then checked against the saved list, and the result is printed.
  - The login keychain itself is never read, added to or deleted from.

  `--peer localhost-sim` runs the same steps on one Mac, where the engines dial each other directly: the forwards are
  not in their path there, and the shims and a dropped forward are proven only by `scripts/xc/udp-over-tcp.test.ts`,
  with a loopback TCP relay standing in for ssh. What no mode can close:
  - a computer that sleeps (no step puts a Mac to sleep);
  - two different routers: a path between two Macs on one LAN is not the hole punching of the next item;
  - the n0 or MOSS relays: the run uses no relay and no lookup.
- **Two NATs.** Two computers each behind its own NAT, reaching each other by hole punching or a relay: unproven.
- **A phone signing a holder's card.** In the proofs, a holder's card (a write at the holder's default level, a transfer
  between two computers) is answered in one of two ways: by a test phone key, or by the harness signing as MOSS does
  (MOSS's own program key, registered as the app registers it). A real phone that shows the card and signs the answer
  with its own key, checked by the holder, is unproven. The two-Mac check answers the holder's card as MOSS on the other
  Mac, so it doesn't close this item either.
- **Two Windows machines.** The `computers` unit runs on macOS and Linux, and on Windows with both engines on one
  runner (the `computers-windows` choice of a dispatched run, `scripts/ci/lane start --only computers-windows`; it
  isn't part of a push's run). Two Windows computers on a real network are unproven, as in the first item.

## Owed in the code

- **A program key's rotation between computers.** The holder keeps the first answer key it takes for each of another
  computer's programs (MOSS, MOSS Code where it has no single key, the host). A different key is not taken. Answers
  signed with it are refused in words that say so, and pairing again doesn't help, because the device id is unchanged.
  When a key changes:
  - The key stays the same across app updates and reinstalls in a packaged app on macOS, Windows and Linux with the
    Secret Service. It is in Electron's safeStorage in the app's user data, which an update or a reinstall keeps.
  - It changes when that user data or its OS store item is deleted. The engine's own table on that computer then
    refuses the new key too, until the person answers a hand-over card there.
  - An unpackaged, headless or test run, and Linux with no Secret Service, keep the key in memory only: a new key on
    every start, which that computer's own table already refuses after the first.

  Built: a key rotated with its hand-over reaches the paired computers with no card; a new key with no
  hand-over waits on a card on the HOLDER ("Studio's MOSS has a new key: accept it?") with the key's four words,
  answered there by the person, never by the computer presenting the key. What is still owed here is the item below:
  on Linux and Windows a program key proves less to begin with.
- **A program key on Linux and Windows.** The `app` role isn't verified there yet: no signature check, only the app
  token and the caller check, which shuts out a sandboxed process or one the daemon started. So a program key there
  proves "a process running as you that registered first", not the signed app. This is the open before-release item.
  On macOS the app role takes only a peer signed with the team's Developer ID for one named program, and the hello's
  surface must be that program.
- **A lost key on this computer, from the terminal, on Linux and Windows.** When an app's key here is lost, its new
  key waits on a card on this computer. The card is answered by another of the person's devices' own keys, or on
  macOS also by the signed app's own press (`surfaces/rpc.ts` `device.programKey.reset`).
  `moss device key reset <program>` sends the person to that card wherever it can be answered. On Linux and Windows
  with nothing else to answer it (no phone, no MOSS Code key, no other computer), the terminal takes the new key
  itself, or opens a 10-minute window for one registration, and the card becomes an OK-only notice. There it rests
  on the CLI caller check alone: the person's own terminal, outside the sandbox and not under a process the daemon
  started. That is no weaker than the item above (the app role has no signature check there, so any first key
  already proves only "a process running as you"), and it tightens with that item.
- **A sandboxed command writing its folder on another environment** (step 3b). The folder grants and limits below
  apply when the command runs in a sandbox. At Ask if risky, Accept edits and Fully automatic, a session’s
  command runs as the person on that environment when both levels permit it.
  - Linux (done, on agent runtime 0.0.91's `./sandbox` entry): MOSS's own
    bubblewrap held a run-later place by its path at the command's start, so `mv proj proj-old && mkdir -p
    proj/.git/hooks` could put a planted repo at the held path . A call given its
    folder now runs under the agent runtime's own sandbox, the one a local bot's Bash gets
    (fence/peer-folder-linux.ts): the walk that fails closed, and the quarantine that checks identity. Today's peer
    floor carries over: no network, the per-call temp root, the secret places and the MOSS home denied. A
    temp-only call still runs under MOSS's fence. At the command's end the call's two roots are swept
    (`sweepRoots`): a new repository or run-later name it made there is moved aside whole, never deleted, and a folder
    the sweep couldn't fully read is said to the bot (the person should look). The holder's notice for the person
    there (`holderNotice`, one per folder per hour) reaches only the daemon's log until the engine has a notice the
    apps show, which would also serve the "two relays" one.
  - The Linux limit, for a LOCAL bot too (backlog, after the first release): bubblewrap can't refuse a name that
    doesn't exist yet, so a local bot's sandboxed command can make a new repository with hooks in a folder it writes
    (macOS refuses the write). The sweep isn't used there: after the fact it can't tell the command's new files from
    the person's, and a command at Fully automatic runs without that sandbox. A proper fix needs who made each file: an
    overlay upper layer for the write roots, or seccomp user notification on the creating calls.
  - Windows (`docs/windows-peer-folder.md` §7): built (Linux's rule checked by identity, the grant forgotten when
    idle, at the stop or at the next start), proven by unit tests and the `computers` unit's folder rows on the Windows job;
    the person learns of an unchecked folder from the holder's notice in the apps (`peer-folder-unchecked`,
    `peer-folder-not-moved`) and clears it on a card from the unchecked folder's notice in either app on that Windows
    environment or from their terminal (`moss device folders clear <folder>`); a restart of the
    engine takes the grant back. What it moves aside is said in a notice too (`peer-folder-moved-aside`, where it went).

## A known limit: a folder a bot's shell makes in `scratch/`

The engine is the only maker of the entries in `scratch/` and `scratch/_/` (a bot's with its record, a session's with the
session), each with the `home/` the live folders go in. The file tools refuse a write that would make a new top-level folder
there. A bot's SHELL is not held the same way: it can make a folder in `scratch/_/` (a write root of its command), and the
runtime has no deny for "no new entries here" yet (it needs an entry-changes deny in the runtime's per-command settings).
What such a folder gets is nothing: the engine draws its denies and mounts from its own records, never from the disk, so a
folder a bot made has no deny and no mount, and a mount is never made into it. Its only effect is holding a name: a new bot
is given the next id when its scratch folder's name is taken, and a session whose folder is held is told so in plain words
by the mount's refusal (a person clears the folder).
