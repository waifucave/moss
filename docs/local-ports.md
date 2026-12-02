# Local ports for a bot's commands

The owner's decision of 2 December 2026: a bot's shell commands may use localhost ports, always, with no card and no setting. A tool often talks to itself over `127.0.0.1` (Gradle's daemon and its client, a dev server and `curl`, a test runner that starts a server, a language server, a browser's debugging port), and a thing a bot legitimately needs and cannot do inside the sandbox is a bug.

Everything else stays as it was: a command still reaches no other address, no other host's port, no name lookup, no UDP out, no broadcast and no Unix socket. A bot's shell has no way to the outside on any system; opening loopback changes nothing about that.

## What opens, on each system

| System | A command may | Between commands | What of the person's it can reach |
|---|---|---|---|
| macOS | bind and connect on `127.0.0.1` and `::1`, any port | the same computer's loopback: a server one command started is there for the next | **anything of the person's listening on localhost** (a database, a dev server, a model server). Seatbelt cannot scope loopback to the bot's own listeners |
| Linux | the same, in one private network namespace per bot session (loopback only) | the session's: a server started by one command is reached by the next one of that session; two sessions have separate namespaces, so the same port never collides | **nothing**: the namespace holds `lo` and no other interface, so none of the host's listeners and none of its addresses are there |
| Windows | not yet: the pool accounts' network filters let only the proxy range through | to be done with the filters' loopback permit (see below) | on Windows, once opened, anything of the person's listening on localhost, as on a Mac |

The runtime's setting is `sandbox.network.allowLocalBinding` (host only: a settings file's `network` is dropped). On Linux the host also joins the session's namespace before each command (`launcher.networkNamespace: "joined"`); the runtime refuses a command that is not in a namespace other than the engine's with `lo` alone.

## Who gets it

A bot's own conversation, its side threads and routines, and its children (`botSandboxSettings` with `localPorts`). Not another computer's command run here, not plugin processes (they keep their own fence and loopback proxy), and not Windows yet. A coding session's shell (MOSS Code) is drawn by `sandboxConfigFor` and has no network at all today; it is unchanged.

## What a server leaves behind

A command's processes end with it on Linux (the command's own process namespace goes when its shell does), so a background daemon is started by a background command (`run_in_background`), which keeps the shell, and with it the daemon, alive. On macOS a process a command leaves running is handed to the session as a background task. A tool that starts its own daemon and talks to it within one command works on both.
