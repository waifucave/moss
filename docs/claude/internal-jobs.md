# Internal jobs

*Read this before you touch what the engine asks a model for on its own: titles, the safety reviewer, memory upkeep, the session cleaner. Paths are under `packages/core/src`.*

## The four jobs

- The daemon's OWN model calls, never a session or runtime child: `titles.model`, `reviewer.model`, `pins.dream`, `pins.cleaner` (`INTERNAL_JOB_ROLES`, `packages/core/src/settings.ts`).
- One seam: `packages/core/src/providers/internal-router.ts`'s `resolve(role, settings)` → a call or a typed `InternalRefusal`; `agent/titles.ts`, `agent/reviewer.ts`, `agent/dreamer.ts` and `sessions/cleaner.ts` skip their run on a refusal. A failed cleaner judgment waits `CLEANER_RETRY_BACKOFF_MS` (30 min).
- `agent/compactor.ts` is vestigial (built only by its test and `packages/core/scripts/capture-projector-goldens.ts`); `session.compact` answers `not_supported_on_winter_leg`.

## Eligibility — `internalEligibleProviderIds()` (settings.ts)

Catalog-derived, never a hand list: (1) `permittedProviders()`'s floor; (2) not in `CLAUDE_FIRST_PARTY_PROVIDER_IDS` (only `cc`); (3) a slot in `credentialInventory()`; (4) an adapter family in `providers/internal-adapters.ts`'s table (vertex/xai-oauth are out — its header says why; Bedrock and Claude on Google Cloud run on their installed plugin, `SIGNING_ADAPTERS`). `anthropic` and `console` ARE eligible: `buildInternalProvider` (`providers/internal-provider.ts`) names `connection.providerId` + the slot's locator ([providers-and-credentials](./providers-and-credentials.md)). Exclusion is by provider ID, never adapter family.

## Which model — `internalRoleEffectiveTag` (settings.ts), what the rule is

An internal job runs on a model the person chose for that kind of work and never on a costlier one than the light model of the default model's family: (1) an explicit pin, reported verbatim even when unrunnable (its reason rides `problem`); (2) else `internalRoleLight`: the light model of `settings.provider.model`'s family (`FAMILY_LIGHT_MODELS`) as the default's OWN provider serves it, when that provider is eligible and credentialed; (3) else NOTHING: the job does not run, the refusal is `no-default-model` ("no light model of your default model's family can be had... pick a model for this job in Settings › Models"), said once in the log (`sayOnce` in `internal-router.ts`). All four roles (titles, dreamer, cleaner, the bash safety reviewer and plugin Review) follow it. Never the default model, never another provider than the default's (no preference order, no `codex-oauth`/`openai` head). A title of a session (`lightOf`) uses its own provider's light model, or is refused when the model is one the catalog knows; a model it doesn't know (an outside agent's own name) is the job's own answer, the default's family. A light model the endpoint then says it doesn't serve is a failed job (logged once), not a call on the default. `cc` answers no rung.

The light models are listed per family in `FAMILY_LIGHT_MODELS` (`family-defaults.ts`). Muse's is Muse Ember 1.0, which the catalog rates weak, so on Meta the command safety reviewer runs on a weak model. That was chosen: each family's light model does the titles and the command safety check.

The reviewer (the command safety check and the plugin Review) is a safety gate and has one more rung: where the default's family has no light model on the default's own provider it runs on the DEFAULT MODEL ITSELF on that provider (`internalRoleOwnDefault`, said once in the log); where even that cannot run (the provider holds no key, the default is not in the catalog) the hook ASKS on a card and the plugin Review says no review could be run. `allow()` stays only for a home with no provider at all (`ReviewerNoRunnableModel.structural`, the reason `no-internal-credential`). It never crosses to another provider.

## Labels of a session's work

`session.labels` (`sessions/work-labels.ts`) gives a background command, an agent or a step its agent gave no words for a label of two to five words, on the same light model as titles (`mossLabelWriter`, `agent/titles.ts`), with two limits titles don't have: only on the provider of the session's own model (no label for an outside agent's session, or with titles pinned to another provider), and at most 20 requests an hour in a session and 60 in all, one at a time. A window asks for the lines it shows; the engine reads the words from its own records, answers at once with what it has, and keeps a step's label in `labels.json` beside the session (a task's in memory, as the task is). Words that are short already, work older than half an hour and titles turned off make no request.

`coding.statusLabels` is a separate, opt-in setting on each environment. After a successful turn of MOSS's coding agent, `sessions/status-labels.ts` asks the same provider's light model to classify the end of the reply. The whole environment shares 60 requests per rolling hour. Private chats, side chats and sessions with a label of the person's own are left alone. The queue holds only session ids and record numbers. A suggested label lives on the row in memory and travels with the list, never in the person's own saved labels. Starting another turn or turning the setting off clears it.

## Effort

`internalWireEffortFor` (internal-provider.ts) maps a role's effort onto the row it will call, since the SDK's `mapEffort` refuses one outside the row's vocabulary. `"none"`: no vocabulary → nothing sent; the row lists `"none"` → sent; a reasoning row without a `"none"` tier → its LOWEST declared tier (`REASONING_EFFORTS`), never dropped (dropping lets the provider's higher default apply). Else `internalEffortNoEscalationFor` (`runtime-sdk/provider-selection.ts`): the row's `defaultEffort` only when no heavier than asked, otherwise dropped. Never UP.

## Quota

One `QuotaManager` per provider (`InternalRouter.quotaFor`) — a Codex 429's hour-scale retry-after must not stall another vendor; counters are never a cross-vendor sum. `InternalRouter.quota` is always the `codex-oauth` ledger, read once at boot by `daemon.ts` for the `quota.state` RPC.

## Live view + self-heal

`providers/internal-view.ts` holds the ONE mutable fact (which eligible providers hold material): seeded from the boot probe, refreshed inside `credential.set`/`remove`/`list` before they return; the wire (`settings.modelRoles`), the default-tag readers and the dispatcher derive from it synchronously; per-provider `Provider`s are cached on `view.generation()` + base URL. One log line per change, never per call. `moss login`/`logout` write `codex-oauth:default` in-process, so the CLI pokes a live daemon via `credential.list` and the router self-heals with `view.refreshSoon()` (coalesced, ≤ 1 probe per `REFRESH_SOON_MIN_MS` = 30 s) on `no-internal-credential` (never `no-default-model`), on any `auth`-classified failure of the four, and once per dreamer tick.

## Role problems — `providers/internal-role-problems.ts`

Derived per read, never persisted: `provider-unsupported`, `no-credential` (pin on an eligible, empty slot), `no-internal-credential` (nothing eligible credentialed), `no-default-model` (credentialed, no model the engine will pick by itself — fix is a pin), `model-not-in-catalog` (pin on a retired row; judged after eligibility, before credential). A structural problem wins over a `<home>/runtimes/role-health.json` note. `setModelRole` refuses an internal role's tag only on permanent facts (ineligible provider, `blocked` row, no chat/responses endpoint); a key not yet stored is a `problem`, not a refusal.

## The bash safety reviewer

- Never off over a pin mistake: a `reviewer.model` pin that is `provider-unsupported`/`no-credential`/`model-not-in-catalog` runs on the unpinned default (`resolve`'s `fallbackToDefault`, enforced on the role — the other three stay inert on a refused pin); `problem` keeps the pin's reason + `— reviewing on <tag> meanwhile`.
- Two ways (`settings.reviewer.way`, the row `model.reviewer.way`, this environment's own; the chat model when absent): with `decisions` a command goes first to the decision model of the reviewer's own provider (`providers/internal-decisions.ts`: a built row of the runtime's `DECISION_MODELS` with a fixed address, a stored API key, no `baseUrl` of the person's). It is asked the chat reviewer's instructions without their JSON ending, with "safe" and the risks they name as the choices: both are written from `agent/review-risks.ts`, so a risk is changed there alone. Only a sure answer counts (`SURE`, `agent/review-decision.ts`); unsure, refused, failed or a key that can't ask goes to the chat model, inside the one time limit. Files and other tools are the chat model's.
- The reason goes to the card (`fields.risk`, "Why it asks"), never to a log or an error: a model's sentence stands in `The reviewer wrote: “…”`, a picked risk is MOSS's own line (`says`), which needs its Japanese in `packages/app-release/src/locales` and the phones' tables. Another environment's own card has no reason yet: the answer binds that card, which its holder rebuilds.
- `moss reviewer compare packages/core/test/agent/reviewer-commands.json` asks both ways about invented commands and runs none (`reviewer.compare`, the person's terminal only).
- Hook: `bashReviewerHook` (`runtime-sdk/hooks.ts`; `PreToolUse` on `Bash`, `auto` only, `settings.reviewer.enabled`). A structural no-model (`ReviewerNoRunnableModel`: `no-internal-credential`/`no-default-model`) ALLOWS a sandboxed call, as such a home always got (an escape records no clearance, so the bridge still cards it — [tool-surface](./tool-surface.md)), one log line per state change; a transient failure (timeout, bad verdict, abort) → `ask`; `unsafe` → deny.
- Two pre-checks skip the review for a SANDBOXED call, never an escape: `bashLooksSafe` (`agent/reviewer.ts`) — a `settings.reviewer.allow` entry (whole command or first word) with no shell metacharacter, else no `SECRET_PATH` hit AND `isBashCommandReadOnly` (`runtime-sdk/bash-read-only.ts`, PORTED from the agent SDK with its test in `test/runtime-sdk/`; keep in step) — and `plainOpenUrls`: exactly one `open` with only `-a <name | installed .app path>`/`-b <bundle id>` (once), `-g`/`-j`/`-n`/`-F` and http(s) URLs, no host on the live dangerous-domain floor.
- Progress: transient `tool_review_progress {callId, phase: started|ended, verdict?: safe|unsafe|escalated}` on the call's thread (`sessions/call-threads.ts`); one `ended` per `started`, `escalated` on error/timeout/abort, no verdict when no model, nothing for a pre-allowed command. Not `tool_review` (the retired persisted record).
- `REVIEW_INSTRUCTION` names what the sandbox stops (writes outside cwd, network) and aims at the rest — destructive changes inside cwd, killing processes, `osascript`/`open` of a file/`launchctl`, running a file the agent just wrote, printing secrets; build/test/lint/read/search and opening an app or page are safe. Escapes: `UNSANDBOXED_REVIEW_INSTRUCTION` — [tool-surface](./tool-surface.md).

## Gate, policies, memory, subagents

- A call the gate cannot allow: a card in code and dispatch via `canUseTool` (`runtime-sdk/approval-bridge.ts`; dispatch respects its policy since 2026-10-17), a typed deny in chat, except a connector action ([mcp](./mcp.md)). Policies `plan | dont-ask | ask | accept-edits | auto | bypass` (`ApprovalPolicy`, protocol `methods.ts`) + chat's immutable `chat` (`agent/gate.ts`).
- Memory is a MEMDIR of markdown (`agent/memory-dir.ts`); no memory tool. Subagents: no wall-clock timeout, a resettable progress-stall window (`CHILD_STALL_TIMEOUT_MS` 600 s; `settings.subagents.stallTimeoutMs` hot, `null`/`0` off).
