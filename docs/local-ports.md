# Local ports for a bot's commands

The owner's decision of 2 December 2026: a bot's shell commands may use localhost ports, always, with no card and no setting. A tool often talks to itself over a localhost port (Gradle's daemon and its client, a dev server and `curl`, a test runner that starts a server, a language server, a browser's debugging port), and a thing a bot legitimately needs and cannot do inside the sandbox is a bug.

Everything else stays as it was: a command still reaches no other host, no name lookup, no UDP out, no broadcast and no Unix socket on the file system. Abstract Unix sockets (a name with no file, `@name`) belong to the network namespace, so on Linux a session's commands share those as they share loopback; another session's, and the computer's own, are not there.

## What opens, on each system

| System | A command may | What of the person's it can reach |
|---|---|---|
| Linux | use the loopback of ONE private network namespace per session (a bot's conversation, a side thread, a coding session): a server started by one command is reached by the next command of that session, and two sessions have separate namespaces, so the same port never collides | **nothing**: the namespace holds `lo` and no other interface, so none of the computer's own listeners and none of its addresses are there |
| macOS | not opened. A tool that needs a localhost port asks to run outside the sandbox, on the existing approval card (`dangerouslyDisableSandbox`) | |
| Windows | not opened here. A tool that needs a localhost port asks to run outside the sandbox, on the existing approval card | |

On Linux MOSS holds the namespace (`fence/session-network.ts`): one bubblewrap keeps a user and a network namespace for the session (its shell prints its own pid on a pipe the engine owns; the engine checks that pid is its own holder's descendant before it opens anything, and keeps no file or folder a command could write), and each command is started through `nsenter` into them before the runtime's own bubblewrap, which then makes no network namespace of its own (`launcher.networkNamespace: "joined"` in the agent runtime). The runtime ends a command with exit 125, before its first word, if its shell is in the engine's own namespace or sees an interface other than `lo`. A computer without bubblewrap or `nsenter`, and an agent runtime older than `LOCAL_PORTS_RUNTIME_MIN`, keep a namespace for each command as before.

## Who gets it

A bot's own conversation, each of its side threads and routines, and a coding session's shell (MOSS Code), on Linux. Each has a namespace of ITS OWN, kept under its own session id: a side thread does not share its parent's. The ids cannot meet: a bot's main conversation is `b_<bot>` (`mainSessionIdFor`, `sessions/ids.ts:28-31`, derived from the bot's id alone), every other session's id is minted with a prefix per kind and six random bytes (`mintSessionId`, `sessions/ids.ts:21-23`: `t_` side threads and routines, `a_` agents, `c_` coding; the store's own `s_<12 hex>`, `sessions/store.ts:561`), and the store refuses a second row with an id it holds. As a last guard the engine never gives two live sessions one namespace: it refuses a namespace whose inode another live session holds. Not another computer's command run here, and not plugin processes (they keep their own fence and loopback proxy). A bot's background agents keep a network namespace for each command.

## What a server leaves behind

The namespace lasts for the session, but the processes in it do not: a command's processes end with it (the sandbox gives each command its own process namespace, and it goes when the command's shell does). So:

- A server started by a background command (`run_in_background`) stays up while that command runs, and the session's other commands reach it.
- A helper a tool leaves running after its command ends (Gradle's daemon, a language server) is gone with that command, and the next command's client starts it again. It works, it is only slower, because the helper starts cold each time.
- A tool that starts its own helper and talks to it within one command works as it is.

Keeping such a helper alive between commands would need the session to hold a process namespace as well and every command to join it, instead of the sandbox's own: that is a change to the agent runtime's guarantee that nothing a command starts outlives it, and it is not part of this change.

## Which agent runtime

The runtime must support the joined namespace (`LOCAL_PORTS_RUNTIME_MIN`, 0.0.104). On an older one, or without bubblewrap or `nsenter`, or where joining is refused, a session keeps a namespace for each command and says so once in the engine's log.

## In the shipped engine

The call that finds the namespace's owner (`ioctl` with `NS_GET_USERNS`, through `bun:ffi`) is run by the compiled engine's own `__ffi-probe` (`ns-owner:` line) in the build job on linux-x64 and linux-arm64. A system whose C library is not glibc's (musl) is tried by name too; where the call cannot be made the session simply has no shared namespace and each command keeps its own, as above.

The `ns-owner:` line is printed by `build:daemon --smoke`, which the `linux-x64 (workspaces, daemon, app)` and `linux-arm64 (workspaces, daemon, app)` jobs run; the `sealed core` jobs only run the door loop (`scripts/verify-sealed-core.ts`: `--version` under every door) and print no probe lines, so the line is not in their logs.

## How long the namespace lasts

THE INVARIANT: no descriptor of a session's namespace closes while any runtime that received its number can still spawn. It holds by construction. A hold on the namespace is taken when it is opened (that is when its descriptor numbers go into the runtime's options), and it has exactly two ways back, each decided in ONE place per driver (`test/fence/local-network-release-sites.test.ts` keeps it so): the exit of the runtime process the open started, or the open itself settling with no process ever created. A stop, an end, an eviction, `endAll`, a release or a reopen close runtimes and give nothing back. The namespace is made on the first hold and stopped when the last is given back. A command still running keeps the namespace itself until it ends.

What "the runtime's process has exited" is: the embedded Worker's `exited`, which settles only when the Worker has closed (`runtime/src/embedded-host.ts` 190-208), never earlier. The SDK's message iterator is NOT that moment: it ends first (single-shot prompts return after the terminal result, `sdk/src/query.ts` ~1797; an abort throws `AbortError` without waiting for the process, ~1820), so nothing is let go on the iterator or on `inc.pump`. An aborted Worker is hard-ended by the host itself: `kill()` posts the abort and arms `terminate()` after the kill grace (1500 ms; `embedded-host.ts` 293-310, `terminate()` 212-221), so a runtime abandoned on a reopen does not stay alive past it, and a new incarnation of a session also kills its predecessor and does not start until it has closed (`runtime-sdk/embedded.ts` 455-461). Code sessions run on the same Worker (`runtime-sdk/create.ts` 13-17 and 426). The SDK calls the spawn hook synchronously inside `query()` (`sdk/src/query.ts` 1239), so wrapping that hook is "immediately before the child starts"; a query whose abort signal is already set never calls it (no process: the open gives the hold back). The hold cannot literally be taken at that moment, because the namespace is made (asynchronously) before the options are built; it is taken at the open and handed to the process there.

An open that never settles keeps the namespace held, and a runtime that never exits does too: a leak, never a closed number under a runtime that is live or about to be.

## The stage checks what it joins, and the numbers stay taken

The launcher's outer stage is `/bin/sh -c '<check>; exec nsenter …'` (`networkStageArgv`), with absolute paths only (no PATH is read) and nothing of any command's text in the script. It reads, through the very descriptors it inherited (`readlink /proc/self/fd/N`), what they are, and exits 125 unless they are the user and network namespaces whose inode numbers the engine recorded when it opened them; then it `exec`s `nsenter` through the same descriptors in the same process, so there is no gap between the check and the join. A mount command's copies use the same stage, and the engine runs this very stage once, with the real shell and a minimal environment, before it keeps a namespace for a session.

What the check can do: it refuses a closed number, a file that is not a namespace, and ANOTHER LIVE namespace under the session's number. What it cannot do: tell a namespace whose inode number was REUSED. The kernel hands out the lowest free number, so a destroyed namespace's number is very likely given to the next namespace made (`session-network.linux.test.ts` prints the measurement), and a stale stage that names it would pass. The invariant therefore rests on the holds (above), not on this check. As a second line, a namespace that has been stopped does not have its two descriptors closed: `/dev/null` is put on both numbers in place (`dup2`) and the numbers stay reserved, so no other namespace can ever be given a number a stale runtime might still name, and a stale stage reads `/dev/null`, fails its check and exits 125. The last 256 pairs (512 descriptors) are kept; the oldest beyond that is really closed (256 pairs is far more than a session's lifetime of stale numbers needs, and still well inside a typical descriptor limit); an engine that ends frees them all. If `dup2` cannot be called the numbers are left as they were, open and never closed.

## With a live folder (the mount engine)

A bot's command that has a live folder mounted gets a launcher of its own per command (`mount/command-sandbox.ts`). That answer carries BOTH outer stages: the session's network stage first, with copies of its descriptors made for that command (the runtime closes every stage descriptor of a per-command launcher after the spawn, and the session's own must stay open), then the mount's stage, and `networkNamespace: "joined"`. The network stage comes first because the mount stage makes its own user namespace, which only works from inside the one the network stage joined. A command without a live folder keeps the session's launcher as it is, and a computer with no session namespace (another system, an older runtime, no `nsenter`) gets the mount's launcher alone, as before. Each copy is checked against the identity (device and inode) the engine recorded for that descriptor when it opened it (kept beside the launcher in the engine, never given to the runtime): a number that was closed and reused by something else is refused, and so is a session launcher that holds anything but the one network stage. If the session's stage cannot be handed to a command, that command keeps its mount alone and a namespace of its own, and the engine's log says so once.
