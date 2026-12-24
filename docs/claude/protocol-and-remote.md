# The protocol, and what a phone sees

*Read this before you add or change a method, an event or one of its fields, or what a phone or another computer may call or hear.*

There are two protocols on the same socket ([architecture.md](architecture.md)). A hello that names protocol version 1 or later speaks MOSS's own; one that names none speaks the older one.

## MOSS's own

Each area is one file in `packages/protocol/src` (`sessions.ts`, `devices.ts`, `approvals.ts` and so on), and `moss.ts` gathers them. A method is a `defineMethod`, an event a `defineEvent` (`rpc.ts` explains every field).

**To add a method:**

1. Define it in its area's file: `params`, `result`, `doc`, and `roles`, the roles that may call it. Nothing else opens it: the allow lists are derived from `roles`.
2. Say whose call it is. `userOnly` refuses a bot, an agent and a plugin. `windowOnly` takes it from the person's window alone. `change` makes it a card where the person didn't make it themselves. `chat` says how MOSS's own agent does the same when asked, or why it can't.
3. Say where the thing it is about lives, in `lives.ts`. That makes it work from every environment ([devices-and-environments.md](devices-and-environments.md)).
4. Serve it: a handler of its area in `packages/core/src` (`ipc/moss.ts` mounts them).
5. Run `pnpm protocol:generate` and commit `packages/protocol/generated/`.

**To add an event:** `defineEvent` with its `roles`, a `fixture`, and `transient: true` if it must never be stored. Then the same step 5.

**A plugin** calls a method only with the capability the method names (`capability`). Its own API is another list: `packages/plugin-sdk/src/catalogs/api-calls.ts`.

**What goes wrong:**

- **A new field fails no check.** Look for everyone who writes the event or answers the method, and ask what a reader does when the field is missing. Older phones and computers will send and get messages without it.
- `roleParams` gives a role a narrower form of the parameters. Use it instead of checking the role in a handler.
- What a phone may call is pinned: `packages/protocol/test/remote-start.test.ts`, and in words in [phone-doors.md](../phone-doors.md).
- A phone's link ends a frame over 1 MiB. Bound every string and list an answer can hold.
- `reasoning_item`, a model's raw reasoning, goes into the session's log and to the person's other computers, and to nobody else. `sessions/history.test.ts` pins that.

## The older protocol

`methods.ts` (requests) and `events.ts` (`SessionEvent`), served by `packages/core/src/ipc/server.ts`. The CLI's terminal interface, `moss -p` and the sessions they make use it. `SessionEvent` is also the shape in which a session's log is stored and replayed, so a change there touches old logs.

**To change a `SessionEvent`, in this order:**

1. The schema in `packages/protocol/src/events.ts`.
2. A fixture in `packages/protocol/scripts/generate.ts`.
3. `pnpm protocol:generate`.
4. Both maps in `packages/core/src/projector/event-coverage.ts`. Core's type check fails until they name it.

- A transient event (one that is never stored) also goes in `TRANSIENT_EVENT_TYPES`. Forgotten there, no remote client ever sees it, and no test says so. It carries the log's last `seq`, so a client must not count it as progress.
- `session.history` and the live stream to a remote client are two allow lists (`HISTORY_EVENT_TYPES` in `sessions/history.ts`, `REMOTE_STREAM_EVENT_TYPES` in `sessions/remote-stream.ts`). A new type needs its strings bounded (`capEvent`).
- `REMOTE_ALLOWED_METHODS` (`ipc/server.ts`) and its test, `packages/core/test/ipc/remote-allowlist-parity.test.ts`, change together.
- `cowork` is a kind of session the protocol knows and the engine refuses ([cowork.md](cowork.md)).

## Thinking, as people see it

`packages/core/src/projector/thinking.ts` turns a runtime's reasoning frames into a live `thinking_delta` and one stored `thinking_block`. Its title is derived once, in the engine, by fixed rules (`projector/thinking-title.ts`), and never by a model. `packages/core/test/projector/fixtures/thinking-titles.json` pins the rules. In the older protocol, a remote client gets the titles and not the text.
