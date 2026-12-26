# Usage and cost

*Read this before you touch what MOSS counts, what it says a turn cost, a plan's limits and alarms, or a source of usage.*

MOSS shows tokens and cost for its own turns, and for the person's own Codex, Claude Code and OpenCode. For Codex, Claude Code and Antigravity it also shows how full their plans are. All of it is local. MOSS asks no provider, and never reads another program's sign-in: each program reports itself, through its own command or its own session files.

## Where things are

| Part | Where |
|---|---|
| MOSS's own turns, one row for each model and turn, with the bot and the session | `packages/core/src/usage/counter.ts`, `ledger.ts` (`<home>/usage/moss.db`) |
| What the other programs used, and turns of the older kinds of session | `usage/db.ts` (`<home>/usage/usage.db`), `usage/service.ts` |
| Prices | `usage/pricing.ts`; what costs the person nothing, `usage/free.ts` |
| Plan readings: how old, how stale | `usage/plan.ts` |
| Calling the sources, and checking what they answer | `usage/sources.ts`, `usage/wiring.ts` |
| The four readers | `plugins/usage-codex`, `plugins/usage-claude-code`, `plugins/usage-antigravity`, `plugins/usage-opencode` |
| What a reader builds against | `packages/plugin-sdk/src/usage-source` |
| The page and the island's tab | `plugins/moss/plugins/usage` |
| The calls | `packages/protocol/src/usage.ts` (`usage.rows`, `usage.plans`, `usage.summary`); the older ones in `methods.ts` |

## A source is a plugin

The engine knows no program by name. A source is an entry of the point `usage.sources` whose handler offers `plan` (how full), `ingest` (records), or both. Each reader is a plugin of its own, so each has its own card, which names the program it runs and the folders it reads (`host.outside` in its `moss.json`), and its own switch. Anyone can add another the same way; `packages/core/test/usage/sixth-source.test.ts` does. `no-reader.test.ts` fails if a program's name, folder or output appears in `packages/core/src/usage/`.

- The engine checks everything a source answers, prices the records and stores them in one transaction, together with the source's own progress.
- It keeps each plan's last good reading, so a program that fails or is slow doesn't empty the page. The reading keeps its own time, and says when it is stale.
- Sources are called only by an engine on the person's own home. A test has none unless it names them; both test preloads switch them off.
- Reading happens when someone looks, not all the time. Plans are also read every half hour, and more often while an alarm is set.

How each program is read, with its traps, is at the top of its reader: Codex's running totals, OpenCode's days, Claude Code's `stats-cache.json` for days whose transcripts are gone. How this was first built, in much more detail and partly overtaken: [the older page](../archive/old-app/usage.md).

## The numbers

- `input` never includes cache reads and writes. They have columns of their own, because the savings matter. The totals (`usage.summary`, the Usage page) count what was written to a cache as input, since the model read it for the first time and it is paid for; what it read again from the cache is left out.
- `reasoning` is part of the output for the sources that report it, and is never added to a total.
- **A cost says where it comes from** (`cost_basis`): `list`, the catalog's price; `estimate`, what a subscription's tokens would cost at list price; `reported`, the program's own figure; `unknown`. Only an official price in the catalog counts. There is no guess.
- **Free is a cost of 0, not a missing one** (`usage/free.ts`): MOSS Cloud, a model server on the person's own computer and the small model MOSS runs. The page says "Free", and beside paid use only the paid sum. Free use beside a model without a price has no cost: "not priced".
- **Open:** AI Horde, NVIDIA and uncloseai are marked free in the catalog, and nobody has checked what they really charge. Until then they have no price.
- A row read twice counts once: each has a unique `dedupe` key. Only two kinds of row are ever replaced: estimates made from Claude Code's statistics, and OpenCode's days.
- In `usage.db` MOSS's own rows carry the source `winter`. That is stored data; leave it.

### Amazon Bedrock

On 2026-12-26 all 18 Bedrock rows in the pinned provider catalog (0.0.156) lack `pricing`. Usage can show their token counts only. The SDK's `packages/provider-catalog/PROVENANCE.md` deliberately leaves reseller rows unpriced. A price for the same model bought directly from its maker would describe a different bill.

The missing entries belong in the SDK's `packages/provider-catalog/overlay/pricing.json`. Each needs [Amazon Bedrock pricing](https://aws.amazon.com/bedrock/pricing/) for the matching model, inference profile and region. Record standard input and output USD per million tokens, applicable cache rates and any context tiers in `value`, with `source: "official-doc"`, the table and scope in `sourceRef`, `confidence` and the date checked in `observedAt`. Where a single rate can't describe the available regions, keep the cost unknown until the catalog and the usage row can distinguish them.

```text
bedrock/amazon.nova-lite-v1:0
bedrock/amazon.nova-micro-v1:0
bedrock/amazon.nova-premier-v1:0
bedrock/amazon.nova-pro-v1:0
bedrock/anthropic.claude-3-5-sonnet-20241022-v2:0
bedrock/anthropic.claude-haiku-4-5
bedrock/anthropic.claude-opus-4-6
bedrock/anthropic.claude-opus-4-7
bedrock/anthropic.claude-sonnet-4-5
bedrock/anthropic.claude-sonnet-4-6
bedrock/global.anthropic.claude-fable-5-2
bedrock/global.anthropic.claude-haiku-5-5
bedrock/global.anthropic.claude-opus-5-5
bedrock/global.anthropic.claude-opus-5-6
bedrock/global.anthropic.claude-sonnet-5-5
bedrock/global.anthropic.claude-sonnet-5-6
bedrock/openai.gpt-oss-120b-1:0
bedrock/us.amazon.nova-2-lite-v1:0
```

## Plan alarms

An alarm belongs to one window of one plan and a percentage. It fires once, on the first fresh reading that reaches it, never on an older or stale one. The fired row stays until a client acknowledges it, so a restart loses none. Setting and listing them are still calls of the older protocol (`usage.alarms.*`).

## What to watch for

- `usage.db` has a schema number of its own (`USAGE_DB_SCHEMA_VERSION`), apart from the engine's database.
- A source's text and paths can name the person's projects. Store a hash, never the path; log fixed words, never what a program printed.
- `settings.usage` switches each program off, live. Off means nothing of it is read and nothing is run.
- The old sources of a test are real plugin handlers with fake programs: `packages/core/test/usage/sources-harness.ts`.
