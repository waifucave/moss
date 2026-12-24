# MOSS Cloud

The model MOSS offers by itself: somebody with no key and no subscription signs in to a MOSS account and starts, free, up to a daily allowance. It answers on Claude Haiku 5.5. [PROTOCOL.md](PROTOCOL.md) says how it works; this page is for whoever runs it. Nothing here is deployed by a build or a test.

## Before anything: whose key it is

The upstream is Anthropic's API, or anything that speaks its messages dialect; the address, the model's id there and the key are settings. One account pays for everybody, so:

- **The key and the credit stay here.** The key belongs only in the deploy's secret: not in MOSS, not on a device, not in a file of the repository. Nobody is ever given it, or a part of the credit; all requests go through this service.
- **It stays free.** A credit that comes with a plan is for its holder's own applications, not for sale: no paid tier on it.
- **The upstream's usage policy and its list of supported regions hold for the people who use MOSS Cloud too.** The docs' setup page says so; keep it there.

## Setting it up

1. At the upstream: a **workspace of its own** for this service, a key made in it, and a **spend limit on that workspace** a little above the month's ceiling here (190 dollars for the 180 below). Auto-reload of credit **off**. That limit is the one no bill passes: the ceiling here counts what the upstream says it used, at the prices set here, and reckons a request that is still running by its size.
2. Everything else goes into the env file the other services use (`docs/services-deploy.md`, mode 600, outside the repository): `MOSS_CLOUD_UPSTREAM_URL` (`https://api.anthropic.com`, without `/v1/messages`), `MOSS_CLOUD_UPSTREAM_MODEL` (`claude-haiku-5-5`) and `MOSS_CLOUD_UPSTREAM_KEY`.
3. `MOSS_CLOUD_MONTH_STARTS_ON`: the day of the month on which the upstream's credit is new, 1 to 28. The month here then begins with it.
4. `MOSS_CLOUD_STATUS_KEY`: `scripts/pinned-bun scripts/services/deploy.ts --generate MOSS_CLOUD_STATUS_KEY --out <new file>` makes one.
5. `MOSS_CLOUD_ACCOUNTS` and `MOSS_CLOUD_OWNERS`: your own account's id (the user id in the sign-in project's list of users).
6. `MOSS_SUPABASE_SERVICE_ROLE_KEY`, if it isn't there yet: the sign-in project's service-role key, from its settings page, API section. **It is a secret** that can do everything in that project; only the account service gets it, to delete a person's sign-in when they delete their account. Without it no account can be deleted, and so nothing of theirs here either.
7. The dry run, which names every setting that is missing, then the deploy. The account service goes first, since it hands out the tokens for this one:

   ```sh
   scripts/pinned-bun scripts/services/deploy.ts --env-file ~/moss-services.env --only accounts,cloud
   scripts/pinned-bun scripts/services/deploy.ts --env-file ~/moss-services.env --only accounts,cloud --deploy
   ```

   The second shows the plan and asks for the typed confirmation, as for the other services. An ordinary deploy without `--only` never includes this one.
8. Try it with the dev copy of MOSS (`bun run dev:copy`), which has MOSS Cloud already. A release doesn't show it until the `availability` lines come out of `plugins/moss/plugins/model-moss-cloud/moss.json`, so that nobody meets a button that leads nowhere.

## The first test: is the input cached?

Most of a message's cost is reading the conversation again. The upstream charges a tenth for what it kept; without that a message costs two to four times as much. So look at this first:

1. Write ten or so messages to a bot on MOSS Cloud, some of them a quarter of an hour apart.
2. Look at the status:

   ```sh
   read -rs KEY; curl -s -H @- https://cloud.<domain>/v1/status <<<"authorization: Bearer $KEY"
   ```

3. `lastRequests.inputCachedPercent` is the part of the input it had read already. The first request of a conversation has none; from the second on it should be high. **80 or more:** it works, and the numbers below hold. **Much less:** something at the beginning of MOSS's requests changes from one to the next; `lastRequests.each` shows which ones were kept anew (`keptTokens`).
4. `lastRequests.longest` stays below 97,000, and `withoutUsage` at 0 for answers that ended whole.

## What the status shows

`GET /v1/status` with the status key: amounts only, never who or what.

- `month` and `day`: how much of the ceiling is used, in percent and dollars, and when it is new. `warning` is true from 80 % of the month on. The accounts of `MOSS_CLOUD_OWNERS` see the same on MOSS's Usage page ("everyone, this month"), where MOSS's own alarm for plans can be set to 80 %.
- `person`: what one person has today, and whether it is `reduced` because many came.
- `lastRequests`: the last 50 answers' tokens, as above.
- `lastUpstreamTrouble`: when the upstream last refused, with its HTTP status. 401 or 403 is the key, 429 its own limit. With `why`, its own amount for this service is used up (the credit, or the workspace's limit): everybody is then told that it rests until the month is new.

## The numbers

Settings in `wrangler.jsonc`; the first three also in the env file (`MOSS_CLOUD_MONTH_DOLLARS`, `MOSS_CLOUD_MONTH_STARTS_ON`, `MOSS_CLOUD_DAY_DOLLARS`). A change applies with the next deploy.

| Setting | Now | What it does |
| :- | :- | :- |
| `MONTH_FOR_ALL` | 180 dollars | the most everybody together uses in a month; then it rests until the next, and says so |
| `MONTH_STARTS_ON` | 1 | the day a month begins |
| `DAY_PER_PERSON` | 0.15 dollars | about 50 messages with a bot over a day, or 3 coding tasks of 40 steps |
| `DAY_SPREAD` | 1.5 | a day's ceiling is this many times an even part of what is left: 8.71 dollars on the first of a month of 31 days |
| `DAY_PER_PERSON_LEAST`, `SHARE_SPREAD` | 0.03, 2 | when many come: up to 116 people a day the whole allowance, 200 a bit over half, 400 under a third, from about 580 a fifth |
| `TURN_GRACE` | 0.03 dollars | how far a turn already at work may go over |
| `REQUESTS_PER_MINUTE`, `REQUESTS_AT_ONCE` | 30, 6 | per account |
| `MAX_INPUT_TOKENS` | 97,000 | per request: from 100,001 on the upstream charges five times as much for all of it. The rest is room for its own small additions |
| `MAX_OUTPUT_TOKENS`, `MAX_EFFORT` | 16,384, high | per request, thinking counted in |

What these rest on, at the prices of 24 December 2026 (0.10 dollars per million tokens read, 0.20 kept for an hour, 0.01 read again, 0.50 written) and MOSS's own requests as measured (58 KB for a bot's first one with its tools, 43 KB for a coding session's, a token for three bytes); how long conversations are, 900 tokens written per answer and 1.6 requests per message are assumptions:

| | kept for an hour | kept for five minutes |
| :- | :- | :- |
| 20 messages with a bot, half of them after a pause of some minutes | 0.058 | 0.084 |
| 20 messages one after the other | 0.039 | 0.035 |
| a coding task of 40 steps without a pause | 0.046 | 0.040 |
| the same with one pause | 0.046 | 0.047 |

So MOSS asks for the hour everywhere: it costs a seventh more where somebody works without a stop and a third less where they write now and then, which is how people talk to a bot. A title is 0.0001 dollars, a safety check of a command 0.0002, a bot's own look at what is new 0.008.

180 dollars carry about 38 people who use up their allowance every day, or about 250 who write 20 messages on 12 days of the month.

## Opening it to everybody

Set `MOSS_CLOUD_ACCESS=everyone`, empty `MOSS_CLOUD_ACCOUNTS`, and deploy `--only cloud` again. The word has to be exactly that; anything else keeps the list. To close it again, take the line out and deploy.

## Changing the upstream

Change its lines in the env file and deploy with `--rotate MOSS_CLOUD_UPSTREAM_KEY` (a secret already there is otherwise left as it is). Another model also has other prices (`PRICE_*` in `wrangler.jsonc`; everything is counted by them: too low, and the real bill is higher than the ceiling), another name (`MODEL`, and the row in `plugins/moss/plugins/model-moss-cloud/catalog.json`) and its own terms: they have to allow serving other people with it. The privacy page of the docs says that the messages go through this service to the model's provider and aren't kept here; what the provider keeps is its own terms' to say.
