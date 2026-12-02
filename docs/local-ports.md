# Local ports for a bot's commands

The owner's decision of 2 December 2026: a bot's shell commands may use localhost ports, always, with no card and no setting. A tool often talks to itself over a localhost port (Gradle's daemon and its client, a dev server and `curl`, a test runner that starts a server, a language server, a browser's debugging port), and a thing a bot legitimately needs and cannot do inside the sandbox is a bug.

Everything else stays as it was: a command still reaches no other host, no name lookup, no UDP out, no broadcast and no Unix socket.

## What opens, on each system

| System | A command may | What of the person's it can reach |
|---|---|---|
| Linux | use the loopback of ONE private network namespace per bot session: a server started by one command is reached by the next command of that session, and two sessions have separate namespaces, so the same port never collides | **nothing**: the namespace holds `lo` and no other interface, so none of the computer's own listeners and none of its addresses are there |
| macOS | not opened. A tool that needs a localhost port asks to run outside the sandbox, on the existing approval card (`dangerouslyDisableSandbox`) | |
| Windows | not opened here. A tool that needs a localhost port asks to run outside the sandbox, on the existing approval card | |

On Linux MOSS holds the namespace (`fence/session-network.ts`): one bubblewrap keeps a user and a network namespace for the session, and each command is started through `nsenter` into them before the runtime's own bubblewrap, which then makes no network namespace of its own (`launcher.networkNamespace: "joined"` in the agent runtime). The runtime ends a command with exit 125, before its first word, if its shell is in the engine's own namespace or sees an interface other than `lo`. A computer without bubblewrap or `nsenter`, and an agent runtime older than `LOCAL_PORTS_RUNTIME_MIN`, keep a namespace for each command as before.

## Who gets it

A bot's own conversation and its side threads, on Linux. Not another computer's command run here, not plugin processes (they keep their own fence and loopback proxy), not a bot's background agents and not a coding session's shell (MOSS Code): those keep a network namespace for each command.

## What a server leaves behind

A command's processes end with it (the command's own process namespace goes when its shell does), so a background daemon is started by a background command (`run_in_background`), which keeps the shell, and with it the daemon, alive. A tool that starts its own daemon and talks to it within one command works.
