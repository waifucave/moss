# Usage and cost

*Read this before you touch what MOSS counts, what it says a turn cost, a plan's limits and alarms, or a source of usage.*

MOSS shows tokens and cost for its own turns, and for the person's own Codex, Claude Code and OpenCode. For Codex, Claude Code and Antigravity it also shows how full their plans are. All of it is local. MOSS asks no provider, and never reads another program's sign-in: each program reports itself, through its own command or its own session files.

## Where things are

| Part | Where |
|---|---|
| MOSS's own turns, one row for each model and turn, with the bot and the session | `packages/core/src/usage/counter.ts`, `ledger.ts` (`<home>/usage/moss.db`) |
| What the other programs used, and turns of the older kinds of session | `usage/db.ts` (`<home>/usage/usage.db`), `usage/service.ts` |
| How fast the bots' models answer | `usage/answer-speed.ts` (the measuring), `usage/ledger.ts` (the table `answers`) |
| Prices | `usage/pricing.ts`; what costs the person nothing, `usage/free.ts` |
| Plan readings: how old, how stale | `usage/plan.ts` |
| Calling the sources, and checking what they answer | `usage/sources.ts`, `usage/wiring.ts` |
| The four readers | `plugins/usage-codex`, `plugins/usage-claude-code`, `plugins/usage-antigravity`, `plugins/usage-opencode` |
| What a reader builds against | `packages/plugin-sdk/src/usage-source` |
| The page | `plugins/moss/plugins/usage` |
| The calls | `packages/protocol/src/usage.ts` (`usage.rows`, `usage.plans`, `usage.summary`); the older ones in `methods.ts` |

## A source is a plugin

The engine knows no program by name. A source is an entry of the point `usage.sources` whose handler offers `plan` (how full), `ingest` (records), or both. Each reader is a plugin of its own, so each has its own card, which names the program it runs and the folders it reads (`host.outside` in its `moss.json`), and its own switch. Anyone can add another the same way; `packages/core/test/usage/sixth-source.test.ts` does. `no-reader.test.ts` fails if a program's name, folder or output appears in `packages/core/src/usage/`.

- The engine checks everything a source answers, prices the records and stores them in one transaction, together with the source's own progress.
- It keeps each plan's last good reading, so a program that fails or is slow doesn't empty the page. The reading keeps its own time, and says when it is stale.
- `usage.plans` keeps apart what runs now (`readings`) from the last known windows that are over (`last`) and the programs never read (`unread`). Whatever decides by a plan (a bot's own work, the side bar's ring, the composer's note) reads `readings` alone; the page shows the other two as words, with the time and without a bar.
- A source's log lines are written once while they stay the same, again when they change, and once more when the plan is read again. Codex's refusals name the method, its error code and, for the known cases, what it was about; never its own text.
- Sources are called only by an engine on the person's own home. A test has none unless it names them; both test preloads switch them off.
- A program that ran out of time may ask for a pause (`retryAfterMs`; Antigravity: an hour). The pause ends early when the links' network watch sees a wake or a new address (`networkBack`): then it is asked once at the next read.
- **A program that runs out of time three times in a row is asked less often** (`platform/background-pause.ts`): twice its usual pace, then twice that each time, at most an hour. It counts for a plan's reader and for one of records. `usage.plans` says it (`waits`, `slow`, with the time of the next try), the page shows it in the program's place, and the person's opening of the page (`opened`, sent by its first read alone) ends the wait at once. Whatever reads again by itself never sends `opened`.
- **A program macOS still has to ask the person about isn't started** (`platform/first-open.ts`): it would bring macOS's window up over whatever is on the screen and hang behind it. The engine refuses such a start in `outside.run` where nobody asked for it, the source answers `not-opened`, and the page says what to do. The mark is only read, never changed, and looked at afresh each time, so the next round reads the usage once the person has opened it.
- Reading happens when someone looks, not all the time. The page reads again once a minute while it is open; a read that fails takes nothing away. Plans are also read every half hour, and more often while an alarm is set.

How each program is read, with its traps, is at the top of its reader: Codex's running totals, OpenCode's days, Claude Code's `stats-cache.json` for days whose transcripts are gone. How this was first built, in much more detail and partly overtaken: [the older page](../archive/old-app/usage.md).

## Service costs reported by a plugin

A plugin host calls `api.recordCost?.({ id, label, session, costUsd })` once per operation. The id belongs to this plugin. Use a short service label, never message text. Omit the price when it is unknown. Add `reported: true` where the amount is the provider's own word; without it the person reads "Estimated cost". A known free service can report zero. A bot id without a session names its main conversation. The ledger derives the bot from the session, and keeps only the day and amount for private chats. These calls grant no access to usage history.

Usage shows charges under each bot or session. A service can have both priced and unpriced uses in a period. Voice takes a live conversation's final cost, even when it arrives after Stop. A recording or a reply without a price stays unpriced. The runtime's speech plugin handlers currently return just the words or audio, even where the underlying runtime knows the price.

## The numbers

- `input` never includes cache reads and writes. They have columns of their own, because the savings matter. The totals (`usage.summary`, the Usage page) count what was written to a cache as input, since the model read it for the first time and it is paid for; what it read again from the cache is left out.
- `reasoning` is part of the output for the sources that report it, and is never added to a total.
- **What MOSS reckons is called "Estimated cost", what the provider or the program itself said is called "Cost"**, and of both the sum says "Partly estimated" and each amount which it is. Every list of rows and sums carries it as one number, `reportedUsd`: the part of `costUsd` that was reported. Without it all of the amount is estimated, so an engine or a row from before is told that way. The words are chosen from it in `costBasis` (`plugins/usage/src/model/usage.ts`) and, for the phones, `CostBasis` (`UsageLines.swift`, `UsageLines.kt`). A price for a unit, named before something is done, is a price and not a cost.
- **What a turn used and cost comes from the runtime's results** (`usage/turn-cost.ts`), by model and with its helpers. `modelUsage` adds up over a runtime's life, so a turn's part is the difference. The runtime puts the catalog's price on a model that is billed by use (`costBasis` `list`, an estimate for the person) and takes the provider's own word in its place where there is one (`reported`, or another word and the provider's part as `reportedCostUSD`). Bots with their routines, side threads and forks, MOSS's coding agent and the in-process agents record it as `turn_usage`; other agent programs are counted by their turn's end and have no cost. A compaction inside a turn is in that turn's result. One the host asks for gives its use in `compact()`'s answer (`Compacted.spent`), as a new runtime follows it; until the runtime tells it there, that one isn't counted.
- **What comes with a plan has no amount** ("In your plan", `inPlan`): a model whose provider the catalog marks `subscription`, or a session of an agent program whose plan was read with a window still good (`UsageService.onPlan`). It is no missing price, so a sum beside it is whole. Rows counted before MOSS kept this stay "not priced".
- **In `usage.db` a cost says where it comes from** (`cost_basis`): `list`, the catalog's price; `estimate`, what a subscription's tokens would cost at list price; `reported`, the program's own figure; `unknown`. Only an official price in the catalog counts. There is no guess.
- **Free is a cost of 0, not a missing one** (`usage/free.ts`): MOSS Cloud, a model server on the person's own computer and the small model MOSS runs. The page says "Free", and beside paid use only the paid sum. Free use beside a model without a price has no cost: "not priced".
- The same holds for a day: a free morning and an evening without a price are "not priced". Whether a sum is only part of the cost is told by the models of the period, whatever the page is grouped by.
- **Open:** AI Horde, NVIDIA and uncloseai are marked free in the catalog, and nobody has checked what they really charge. Until then they have no price.
- A row read twice counts once: each has a unique `dedupe` key. Only two kinds of row are ever replaced: estimates made from Claude Code's statistics, and OpenCode's days.
- In `usage.db` MOSS's own rows carry the source `winter`. That is stored data; leave it.

### How fast a model answers

- **Each request of a bot's model is timed alone**, from the frames its driver reads anyway (`AnswerMeter`): from the first token to the last for the speed, from the sending to the first word for the wait. Tools, cards, a pause and a failed try lie outside. Side threads, routines and forks run on the same driver, so they count. A MOSS coding agent that a bot sent off counts too (`agents/moss-code/backend.ts` reads the same frames); a person's coding session doesn't. Not counted, because their frames don't say enough: the in-process agents (`subagent-backend.ts` asks its runtime for no stream, so no frame says when a word came; it would take `includePartialMessages`, a frame for every piece of text), and a helper inside the bot's own run (its stream is dropped before the bot's driver, and what does arrive has the provider's name for the model, not the catalog's; it would take `forwardSubagentText` and the helper's catalog model on its frames).
- **The tokens are the provider's count, thinking included.** What that means for each family is at the top of `answer-speed.ts`. Hidden thinking that is counted apart is taken off. Without a count, or where the two can't be told apart, there is no speed, only the wait.
- An answer under 50 tokens isn't kept. One that came within a quarter of a second has no speed.
- One small row for each answer, written after the turn's end with the tool counts: day, model, speed, wait. No bot, session or time. Rows older than 28 days go, and of one model all but the latest 1,000.
- `usage.summary` by model carries the medians as `speed`, of the last 28 days whatever the period. No tool of a bot reads usage today.
- The switch **How fast models answer** (Settings, Telemetry) reports ranges, and names only models of `services/shared/telemetry-models.ts`. After an SDK update, `model-plugins/generate.ts --write` brings that list up to date with the model plugins.

### Amazon Bedrock

The catalog includes, since agent runtime 0.0.161, prices for Claude's geographic profiles, including `us.` and `eu.`. Where global routing is available, a commercial geographic or single-Region request costs 10% more than the global rate. GovCloud's regional rate is 20% above global. Haiku 5.5 has a higher rate above 100,000 prompt tokens. See [AWS pricing](https://aws.amazon.com/bedrock/pricing/).

Usage shows tokens only for Claude 3.5 Sonnet v2, which AWS no longer prices. Nova and gpt-oss-120b still use Northern Virginia's rate, which can understate cost elsewhere.

### Claude on Google Cloud

The catalog holds the price of the place `global`, and the engine works with the price of the place chosen in Settings (`runtime-sdk/model-plugins/google-cloud.ts`, `withGoogleChoice`): every other place costs 10% more. It is the price at the moment a turn is counted, so a later change of place doesn't change what was counted. A model the place doesn't have is `blocked` in the catalog in use. See [Google's prices](https://cloud.google.com/vertex-ai/generative-ai/pricing).

## Plan alarms

An alarm belongs to one window of one plan and a percentage. It fires once, on the first fresh reading that reaches it, never on an older or stale one. The fired row stays until a client acknowledges it, so a restart loses none. Setting and listing them are still calls of the older protocol (`usage.alarms.*`).

## What to watch for

- `usage.db` has a schema number of its own (`USAGE_DB_SCHEMA_VERSION`), apart from the engine's database.
- A source's text and paths can name the person's projects. Store a hash, never the path; log fixed words, never what a program printed.
- `settings.usage` switches each program off, live. Off means nothing of it is read and nothing is run.
- MOSS Code on the phones shows the plans by the page's rules, written again for each (`PlanRows.swift`, `PlanRows.kt`; the amounts in `UsageLines.swift`, `UsageLines.kt`): a change of the page's `planRows`, `quietRows`, `breakdown`, `dayBars` or `totals`, or a new split or period, changes them too. The bars are the system's own on Apple and drawn by hand on Android. MOSS itself has no Usage page, on the desktop or the phones.
- The old sources of a test are real plugin handlers with fake programs: `packages/core/test/usage/sources-harness.ts`.
