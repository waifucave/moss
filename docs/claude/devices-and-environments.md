# Devices and environments

*Read this before you touch pairing, the links between devices, the main environment, or anything that works on another computer.*

**One group.** All of a person's computers and phones belong together. A device paired with any one of them is known to all. One that is removed, or leaves, is out everywhere.

**An environment** is a computer that runs MOSS. People read "environment" everywhere; the code mostly says `computer`. Sessions, projects, routines and files on one environment can be seen and used from the others.

**The main environment** runs the bots. If it goes off, another one takes over, and it gets them back when it returns.

What is deployed and what still needs checking on real machines is in [devices-map.md](../devices-map.md).

## Where things are

| Part | Where |
|---|---|
| Pairing: the code, the QR, the four words | `packages/core/src/links/pairing.ts` |
| Who belongs: signed statements every member keeps | `devices/belong.ts`, `links/one-group.ts` |
| The list of devices and their public keys | `devices/registry.ts` (`<home>/devices/registry.json`) |
| One lasting link per pair of devices | `links/transport.ts`, over the `moss-link` program (`native/link`, iroh) |
| Phones and browsers on that link | `links/remote-clients.ts` |
| **Where a call belongs** | `links/one-door.ts`, from the table in `packages/protocol/src/lives.ts` |
| Which computer runs the bots | `lease/` |
| Files and commands on another computer | `tree/` (`home/<Computer>/…`), `computers/` |
| Another computer's files as a real folder in a command | `mount/`, `native/mount` |
| What is kept the same everywhere: settings, keys, memory, plugins | `sync/` |
| Sent files, kept on the main environment | `sessions/library/`, `sessions/kept-files/` |
| The services | `services/handshake`, `accounts`, `relay`, `push`, each with a `PROTOCOL.md` or README |

Paths without a folder are under `packages/core/src`.

## How it works

- **Pairing.** One device shows a code or a QR; the other takes it. Both show the same four words. The person confirms on the one that showed the code, and only there: the one that joins (an app, a terminal, a phone, by a scan or by the code's link) asks nothing, says which environment it joins, and can cancel until that confirm. The words are drawn only by the engine's own card or in the person's own terminal, never by a page or a plugin.
- **A phone's two apps.** MOSS and MOSS Code on one phone are one device with two keys; the person pairs one of them, and the other comes in by that one's introduction (`links/phone-app.ts`, `native/phone-core/src/companion.rs`). The app that is paired signs, with its link key and its answer key, a one-time key made for the other app, and leaves it in a store only the two apps can open. The other app asks with it on a connection of its own (`moss/phone-app/1`), gets an offer that only its key can use, and pairs as any device does, with nobody asked. The request has two forms:
  - `[parent, app, one-time key, link signature, answer signature, answer key, binding]`, over `moss/phone-grant/1`: the phone hasn't got the other app here yet.
  - The same with an eighth part, `replaces`, over `moss/phone-grant/2`, which signs that part too: the other app is paired again, in place of the key it has here. The engine takes it only while `replaces` is that key, so it works once, and is worth nothing after a use or once either app or the phone is out. The app that is paired learns that key from `otherApp` in the answer to `device.environments`. An engine without the second form refuses it.
  - The new key is in and written down before the earlier one goes out (`#takesPlace`, by `replacesPhone`, so every member hears it and the phone stays one in the list). When anything fails before that, the earlier one stays; an engine that ended in the middle sorts it out as it starts (`cutExchange`). The app that introduces is never touched.
- **Links.** The link proves the device by its key. Everything else about a call is checked by the environment that receives it, never taken from what the caller says about itself. Two versions of MOSS that differ agree on what both know through the features each names in its hello.
- **The one door.** A person's call names a thing: a session, a project, a routine, a bot, an environment. The door looks up where that thing lives. If it is here, the call runs here; if not, it goes there as it is and runs with that environment's own checks. A list is asked of every environment that can answer, and the ones that couldn't are named in it.
- **The lease.** The main holds a lease and renews it. An environment without the lease refuses to act for a bot, so two never run one bot at once.
- **Approvals follow the files.** Work on another environment is judged there, at the stricter of the two levels ([permission-cards.md](permission-cards.md)).
- **A change to a file there says what was read.** `tree.write` carries `was`, and the environment that has the file looks again right before it writes: what changed while a card waited is refused, not written over.
- **A patch to another environment is one call** (`tree.patch`, `tree/patch.ts`, `LocalHolder.patch`): every file is let through as its own write or removal is, all are judged once on one card that names each of them, and all are written or none. What stood there is kept in `run/tree-patches/` until the last one is written, and put back when a write fails or when an engine that stopped in the middle starts again (`tree/patch-journal.ts`). That happens only over a file that is exactly as the patch left it, and a record whose patch is over says so on the disk before it is removed; until it is settled no call from another environment is let in. A lost link says that it may have been done; the same patch sent again finds out. Where the MOSS there is older, a script is told to update it, and a coding agent's patch goes file by file.

- **A background command there outlives a lost link.** `tool.run` with `background` and `keep` (sent only to an environment whose hello names `LINK_FEATURE_KEPT_COMMANDS`) goes on when the link drops. That environment keeps the newest 4 MB of its output and its end (`tree/kept-commands.ts`), and the caller reads on with `tool.follow` once it is back (`TreeTools.follow`), so the end is told once. A stop asked meanwhile is done as soon as it is back. After 12 hours out of reach the caller is told that how it ended can't be said. A caller whose link is up and that doesn't read on (its engine started again and forgot it) is waited for two minutes, then the command is ended.
  - `exec_command` of a coding agent goes this way by itself. A bot's and MOSS's own agent's `Bash` with `run_in_background`, and their `Monitor`, are kept by the engine (`tree/far-commands.ts`): the end, and a watch's lines, wake the session as those of a local one do, also after a restart of the engine here.
  - Kept in memory there: when the MOSS that runs the command starts again, the command ends with it, and the caller is told.

## What to watch for

- **A new method needs its line in `lives.ts`**: what it is about, and whether it writes. That one line makes it work from every environment and phone. A method without one fails a test. Don't build a second way beside the door; the few that remain serve environments with an older MOSS only.
- **Another environment may be off, slow or older.** Say so in words in the answer. Never leave something out silently and never wait without a limit.
- **Never make the engine wait on another computer's files.** A synchronous file call that lands in a mounted folder can stop the whole engine.
- **Which device called comes from the link**, not from the call's parameters.
- What crosses between two versions of MOSS is hard to change later: a message on the link, a record that syncs, a stored format. Add; don't alter.
- Strings such as `clover/link/1` are on the wire and keep their old name.
- Tests with two engines: `packages/test-harness`, `links/tests/daemon-two-engines.test.ts`, and the `computers` part of the acceptance run (`scripts/acceptance/computers-step.ts`).
