# MOSS telemetry

The service is undeployed. An empty `TELEMETRY_URL` in `packages/core/src/telemetry.ts` disables the controls, collection and timer. MOSS never probes the service to find out if it is live. Each environment keeps its four choices independently. Phones control the selected environment.

The engine counts completed tool calls, selected engine failures, engine starts and how fast the bots' models answered only for enabled categories. At 12-hour intervals it can send a nonempty array to `POST /v1/counts`. See [the common validator and field list](../shared/telemetry.ts). The models a report may name are [a generated list](../shared/telemetry-models.ts) of MOSS's own catalog. A Worker older than the app counts a newer model as `other` until it is deployed again. Preview reads the pending array on demand. The terminal prints the same JSON with `moss settings choices telemetry.preview`. No disk queue, account, installation identifier or retry. Disabling a category drops the whole pending batch and aborts a send in progress. This cannot recall a request already received.

## What survives

D1 adds each count to one row per UTC day and set of dimensions. A daily trigger keeps today and 29 preceding days. D1 gives exact sums, explicit expiry and a private SQL read path. Analytics Engine sampling would complicate low-frequency counts. There is no mapping back to a person to support individual deletion. D1's [recovery history](https://developers.cloudflare.com/d1/platform/limits/) can retain earlier sums for another 7 days on Free or 30 on Paid. Reapply the expiry query after any restore.

The edge sees the source address to deliver HTTP. Only a minute-specific digest of the address (IPv6 grouped by /64) goes to the [rate limiter](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), approximately six requests per minute per location. Shared networks can lose reports. The Worker logs nothing, stores no address or digest, accepts at most 8 KiB and 32 rows, and returns no received content. There is no authentication or unique-user count. Treat results as voluntary, approximate diagnostics.

## Monthly estimate in USD

Assume one always-running environment per participant, two nonempty batches per day for 30 days, six metrics per batch, 4 ms CPU per request, and less than 1 GB of storage. The estimates use the [Workers](https://developers.cloudflare.com/workers/platform/pricing/) and [D1](https://developers.cloudflare.com/d1/platform/pricing/) rates and assume the account's allowances are otherwise unused. The CPU and batch size are assumptions.

| Participants | Requests | D1 additions | CPU ms | Estimate |
| --- | ---: | ---: | ---: | --- |
| 1,000 | 60,000 | 360,000 | 240,000 | $0 on Free |
| 100,000 | 6,000,000 | 36,000,000 | 24,000,000 | $5 on Paid, $0 extra if already subscribed |

The smaller case uses 2,000 requests and about 12,000 writes per day. Paid includes 10 million monthly requests, 30 million CPU ms and 50 million writes. Allow headroom for expiry, reads and abuse. At 32 rows every time, the larger case reaches 192 million additions, about $142 more for writes alone. Monitor billed rows, CPU and dropped requests.

## Owner deployment

Install the workspace packages as described in [CONTRIBUTING.md](../../CONTRIBUTING.md). From `services/telemetry`, use `../../node_modules/.bin/wrangler login` and check the intended account with `../../node_modules/.bin/wrangler whoami`. No application secrets or public reports endpoint are needed.

1. Check that the custom domain is free, the rate limit namespace is unused, and Workers logs, request tracing, Logpush and any zone-level collection retaining addresses or bodies are off for this endpoint. Verify the provider's own handling before enabling the app.
2. Check the schema and a synthetic batch first. In this folder, run `../../scripts/pinned-bun test ./test/worker.test.ts` against the in-memory database. Then run `../../node_modules/.bin/wrangler d1 create moss-telemetry`. Put the database ID in the production binding in `wrangler.jsonc`. Keep preview URLs and observability off.
3. Run `../../node_modules/.bin/wrangler d1 execute moss-telemetry --env production --remote --file schema.sql`, then `../../node_modules/.bin/wrangler deploy --env production`. Check the daily trigger at midnight UTC in the dashboard. Run `curl -sS -o /dev/null -w '%{http_code}\n' -H 'content-type: application/json' --data '[]' https://telemetry.waifucave.com/v1/counts`. Expect 400 for the empty batch. This checks routing and validation only. Check the sums on a separate test database before enabling reporting.
4. Only after verification, set the one app constant to `https://telemetry.waifucave.com/v1/counts`, update the availability wording in the privacy guide, and ship the reviewed build. No existing choice is turned on by this step.

Read the last 30 UTC days with the operator's Cloudflare access.

```sh
../../node_modules/.bin/wrangler d1 execute moss-telemetry --env production --remote --command "SELECT metric, sum(total) AS n FROM sums WHERE day >= date('now','-29 days') GROUP BY metric ORDER BY n DESC"
```
