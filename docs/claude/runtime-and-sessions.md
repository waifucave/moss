# Runtime and sessions

*Read this before you touch how a session starts, resumes or ends, the embedded runtime, a switch of model, or anything that reads a session's log.*

## What runs a session

Every session of MOSS's own runs on the agent SDK's runtime **inside the engine**: one Bun Worker per session, no program of its own (`runtime-sdk/embedded.ts`). This is so for a bot, a side thread, MOSS's own coding agent and the older kinds of session alike.

| Session | Its driver |
|---|---|
| A bot's conversation, a side thread | `runtime-sdk/turn-loop/driver.ts` |
| MOSS's own coding agent | `agents/moss-code/backend.ts`, spoken to over ACP like any agent, but in memory |
| Another maker's agent (Claude Code, Codex and others) | `agents/driver.ts` over ACP; its program is a process of its own |
| The older `code`, `dispatch` and `chat` | `runtime-sdk/session-driver.ts` |

The first three are hosted by `sessions/durable-host.ts`: [bots-and-routines.md](bots-and-routines.md) has its rules, [dispatch-and-messaging.md](dispatch-and-messaging.md) how messages join a turn. **From here on this page is about the older kinds**, except "The embedded runtime" and "The logs", which hold for all. The CLI's terminal interface and `moss -p` use them. Paths are under `packages/core/src`.

`cowork` is a fourth name the protocol knows and nothing can run: `session.create` refuses it, and a stored session of that kind, or of one a newer engine wrote, is refused and never read as `code` (`sessions/session-mode.ts`, [cowork.md](cowork.md)).

## The embedded runtime

- `create.ts`'s `spawnHookFor(mode)` is the only place that decides how a session's runtime starts. It never falls back to a separate program: if the embedded runtime can't be used, the session is refused with `embedded_runtime_unavailable`.
- The Worker's entry, `packages/cli/src/embedded-worker.ts`, is a second entry of `compile:core`. The compiled binary reaches it by the plain string `"./embedded-worker.ts"`; a `new URL(…)` hangs there. It imports only its own bundle, built from `packages/cli/src/embedded-worker.source.ts` (`packages/cli/test/compile-core.test.ts` holds this).
- The runtime, its wrapper and the versions pinned in `runtime-sdk/versions.ts` must agree, at the engine's start and at every session's.
- A workflow of such a session runs in the engine's own binary as `__runtime-workflow-worker --bridge`, inside the system's sandbox, which is its only boundary.

## Shutdown and replaced drivers

- `daemon.stop()` first calls the driver table's `beginShutdown()`: create/resume refuse `daemon_shutting_down`, an opening incarnation refuses just before it would spawn (`spawnRefusal`) — no child outlives the daemon.
- A `MossSession.end()` landing mid-open makes that open spawn nothing; a send that joined it is refused `session_replaced`, nothing appended; the caller waits only 2 × `MOSS_SESSION_END_GRACE_MS` (120 ms).
- Every send door retries such a send ONCE on the next driver (`runtime-sdk/session-replaced.ts`'s `withReplacementRetry`: `session.send`, `session.steer`, SendMessage delivery in `agent/session-messaging.ts`). If it still escapes: RPC `ERR.RETRY` (-32007, `data: {code: "session_replaced", retryable: true}`), never `INTERNAL`; SendMessage `unavailable` + `retryable: true`; the TUI notes it and restores the composer text. `packages/core/test/e2e/spawn-during-stop-e2e.test.ts` pins it.

## Two outside programs

- **`winter`**, the runtime as a program of its own, starts no session any more. `runtime-sdk/executable.ts` still finds it, and some tests and `moss doctor` use it. `bun run build:winter` builds it from a checkout of `clover-sdk` beside this one, at the pinned tag.
- **`ant`** (`resolveAntExecutable` in `runtime-sdk/bundle-layout.ts`) signs in to and out of the Anthropic Console, and renews that sign-in. Nothing else uses it.

No session reads the secret store. It asks the engine for each credential over its control channel (`runtime-sdk/host-credentials.ts`): [providers-and-credentials.md](./providers-and-credentials.md).

## Which runtime a session runs on

- `create.ts`'s `selectRuntimeFor` builds one `SelectionInput` (mode, model, catalog family listing, credential presence); `selectRuntime` (`runtime-sdk/host`) picks the row, and every model family gets the one runtime there is; `session-driver.ts`'s `decideRuntime` refuses any other `runtimeKind` (`runtime_selection_refused`, `reason: "runtime-unavailable"`).
- Refusals are `MossLegRefusal`s forwarded as the RPC error's `data.code`: `winter_executable_unavailable`, `runtime_selection_refused`, `legacy_session_migration_refused` (both +`data.reason`), `session_cwd_unavailable` (every incarnation checks the stored cwd FIRST — `sessionCwdRefusal`, top of `optionsFor` — and names the path), `daemon_shutting_down`, `session_replaced`. **Never a silent fallback** to another provider, model or directory.
- **Legacy adoption**: a `runtimeKind: "claude-agent"` record is adopted at its next resume by `session-driver.ts`'s `adoptLegacyRecord` (synchronous — `ensure()` never awaits): `rekeyForCanonicalCwd` moves its transcript to the present folder key, then `runtimeKind`/`selection`/`authRef` are rewritten; provider, model and auth family carry over; the runtime reads claude's entries. Refused `legacy_session_migration_refused` (nothing moved) for `reason` `claude-oauth`, `repair-required`, `transcript-move-refused` or `transcript-collision` (record left `repair-required`); `moss doctor --repair adopt-legacy-session` clears it. `leg.ts`'s `sessionLegOf` answers `"official"` until adopted.
- Boot root recovery (`runtime-state/root-recovery.ts`) and Migration C phase 2 still reconcile leftover official working copies and `claude-resume-*` roots; nothing creates new ones. **The per-user temp folder is listed at most once per home** (`runtime-state/claude-resume-scan.ts`: 3 s / 2M entries; marker `<home>/migration/claude-resume-scan.json`); later boots re-check only recorded roots and the marker's `pending` paths BY PATH, same `known`/quarantine/24 h rules. It stays on the first boot's path: the staging reconcile must precede Migration C's re-key and any session.

## Switching model mid-session

- `session.setModel` → `runtime-sdk/handoff.ts`'s `planAndApplySwitch`: a fresh `selectRuntimeFor`, then `reviewSwitch` for a change crossing FAMILIES. Lossy → `handoff_confirmation_required` (warnings + what stays portable); `confirmLossy: true` is one-shot, never stored. Unreviewable (review throws, or the directory row is missing after `materializeDirectoryRow`'s one retry) → a prompt, never a silent apply or refusal.
- Applied → the record is patched (`selection`/`providerId`/`modelRef`/`authRef`); `ipc/server.ts` refuses to write `meta.model` unless the record names the decided selection. A PROVIDER change evicts the live child at its next idle boundary; a running turn is never interrupted. A legacy record is adopted first; its refusal is the switch's. No cross-runtime move exists; `runtimes.handoff.crossRuntime` is inert.

## The logs

- A session is an append-only JSONL of `SessionEvent`s (`seq`/`sessionId`); clients replay it, and the engine sends live events to the ones attached. A bot's or an agent's log is another file with the same rule, written by `sessions/event-log.ts`: a record is on disk before the state it changes. `reasoning_item.itemJson` (provider `encrypted_content`) is opaque: the JSONL is its only sink — never log it, never put it in a model-readable transcript.
- What the runtime tells the person by itself (`system/informational`, level `warning`) is a `continuity_warning` of the kind `runtime_notice`, a line of its own in every window. What it finds at each start is said once, and its words on file rules never (Windows: one for each of MOSS's hundreds; `agents/runtime-warnings.ts`).
- Leaving a `query()` in the middle of a turn stops the turn (since runtime 0.0.167). Whoever has seen enough and wants the turn to go on reads to the end.
- Durable per-session facts (backend transcript id, provider, runtime kind, selection) live in `runtime-state.db`; every incarnation re-reads credential, model and connection.

## Tool results arrive per call

- A round's concurrency-safe calls run at once (`MAX_TOOL_CONCURRENCY` 10): `Read`/`Glob`/`Grep`/`LSP`/`WebFetch`/`WebSearch`/`Search`/`Agent`, read-only-classified `Bash`, any MCP tool listed `readOnlyHint: true`; anything else is a barrier.
- **Lanes** (`McpSdkServerConfig.toolLanes` ← `CapabilityToolFacts.lane`, `capabilities/names.ts`): a tool that holds one thing nobody else may use at the same time (the screen) has one: beside everything else, one at a time within the lane, across the whole SESSION, subagents included (`EngineOptions.toolLaneTails`). A call takes its lane only after its checks and card, and keeps it until its work has stopped: an interrupt sends `control_cancel_request` and the SDK aborts the tool's signal (`callTool(name, args, {signal})`, combined with the incarnation's in `capabilities/server.ts`); the lane frees when the host answers the cancel or after a short grace.
- `SpawnSession` is concurrency-safe WITHOUT being read-only (`concurrentTools` ← `CapabilityToolFacts.concurrent`, no `readOnlyHint`); `ListSessions` is read-only (`readOnly` → `readOnlyHint: true`); the rest are serial. Connector permissions never read a capability tool's hint.
- **Several cards can be open at once**: bridge and broker key every card by `callId`; the TUI queues a second behind the one on screen (`TuiState.queuedCards`, re-keyed so it never inherits typed input); `moss -p` shows ONE at a time (`packages/cli/src/shell-cards.ts`): a typed answer always goes to the card on screen.
- Each call's result is its own `user` frame the moment it finishes (after PostToolUse hooks, so `fileDiff` is attached first), so `tool_result`s land in COMPLETION order. **Every consumer must fold by `callId`**; the projector drops a second `tool_result` per call per turn (`projector/index.ts`). The model still gets one tool message per round, in call order. Crash window: the runtime records a round's results once, after the last call, so a child dying mid-round can leave `tool_result`s on the log the resumed model never saw.
- A push made mid-turn is FOLDED into the running turn: [dispatch-and-messaging.md](./dispatch-and-messaging.md).
