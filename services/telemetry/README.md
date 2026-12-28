# MOSS telemetry

The service is undeployed. An empty `TELEMETRY_URL` in `packages/core/src/telemetry.ts` disables the controls, collection and timer. MOSS never probes the service to find out if it is live. Each environment keeps its three choices independently. Phones control the selected environment.

The engine counts completed tool calls, selected engine failures and engine starts only for enabled categories. At 12-hour intervals it can send a nonempty array to `POST /v1/counts`. See [the common validator and field list](../shared/telemetry.ts). Preview reads the pending array on demand. The terminal prints the same JSON with `moss settings choices telemetry.preview`. No disk queue, account, installation identifier or retry. Disabling a category drops the whole pending batch and aborts a send in progress. This cannot recall a request already received.

## What survives

D1 adds each count to one row per UTC day and set of dimensions. A daily trigger keeps today and 29 preceding days. D1 gives exact sums, explicit expiry and a private SQL read path. Analytics Engine sampling would complicate low-frequency counts. There is no mapping back to a person to support individual deletion. D1's [recovery history](https://developers.cloudflare.com/d1/platform/limits/) can retain earlier sums for another 7 days on Free or 30 on Paid. Reapply the expiry query after any restore.

The edge sees the source address to deliver HTTP. Only a minute-specific digest of the address (IPv6 grouped by /64) goes to the [rate limiter](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), approximately six requests per minute per location. Shared networks can lose reports. The Worker logs nothing, stores no address or digest, accepts at most 4 KiB and 32 rows, and returns no received content. There is no authentication or unique-user count. Treat results as voluntary, approximate diagnostics.

## Monthly estimate in USD

Assume one always-running environment per participant, two nonempty batches per day for 30 days, six metrics per batch, 4 ms CPU per request, and less than 1 GB of storage. The estimates use the [Workers](https://developers.cloudflare.com/workers/platform/pricing/) and [D1](https://developers.cloudflare.com/d1/platform/pricing/) rates and assume the account's allowances are otherwise unused. The CPU and batch size are assumptions.

| Participants | Requests | D1 additions | CPU ms | Estimate |
| --- | ---: | ---: | ---: | --- |
| 1,000 | 60,000 | 360,000 | 240,000 | $0 on Free |
| 100,000 | 6,000,000 | 36,000,000 | 24,000,000 | $5 on Paid, $0 extra if already subscribed |

The smaller case uses 2,000 requests and about 12,000 writes per day. Paid includes 10 million monthly requests, 30 million CPU ms and 50 million writes. Allow headroom for expiry, reads and abuse. At 32 rows every time, the larger case reaches 192 million additions, about $142 more for writes alone. Monitor billed rows, CPU and dropped requests.

## Owner deployment

Use the repository's pinned Wrangler from this folder under an authorized Cloudflare account. No application secrets or public reports endpoint are needed.

1. Check that the custom domain is free, the rate limit namespace is unused, and Workers logs, request tracing, Logpush and any zone-level collection retaining addresses or bodies are off for this endpoint. Verify the provider's own handling before enabling the app.
2. Run `../../node_modules/.bin/wrangler d1 create moss-telemetry`. Put the database ID in the production binding in `wrangler.jsonc`. Keep preview URLs and observability off.
3. Run `../../node_modules/.bin/wrangler d1 execute moss-telemetry --env production --remote --file schema.sql`, then `../../node_modules/.bin/wrangler deploy --env production`. Verify the daily trigger and that invalid input returns 400. Check the sums using a synthetic batch on a separate test database first.
4. Only after verification, set the one app constant to `https://telemetry.waifucave.com/v1/counts`, update the availability wording in the privacy guide, and ship the reviewed build. No existing choice is turned on by this step.

Read the last 30 UTC days with the operator's Cloudflare access.

```sh
../../node_modules/.bin/wrangler d1 execute moss-telemetry --env production --remote --command "SELECT metric, sum(total) AS n FROM sums WHERE day >= date('now','-29 days') GROUP BY metric ORDER BY n DESC"
```
