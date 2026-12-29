# MOSS Cloud

The model MOSS offers by itself: somebody with no key and no subscription signs in to a MOSS account and starts, free, up to a daily allowance. It answers on Claude Haiku 5.5. [PROTOCOL.md](PROTOCOL.md) says how it works; this page is for whoever runs it. Nothing here is deployed by a build or a test.

## The steps

About ten minutes, where the account service is deployed already ([docs/services-deploy.md](../../docs/services-deploy.md); its sign-in with Discord or Google is what people use here). `~/moss-services.env` is the env file of all the services: mode 600, outside the repository. Every command is typed at the top of a checkout that has this folder and its packages installed; a block can be pasted whole.

1. **At Anthropic** ([platform.claude.com](https://platform.claude.com)):
   - Settings, Workspaces, **Create workspace**: one only for this.
   - Spend limits, Workspace limits: choose that workspace, **Set limit**, 190 dollars.
   - API keys: make a key **in that workspace**. It is shown once.
   - Billing: **auto-reload off**. Note the day of the month your credit is new.

2. **Your account's id**, at Supabase: the sign-in project, Authentication, Users, your row, **User UID**. It is the account MOSS shows under Settings, Account. With both Discord and Google used there can be two rows.

3. **The env file.** Keep one active line per name. The last occurrence wins, and a nonempty exported variable overrides the file.

   If you used `--generate all` for the other services, keep the existing `MOSS_CLOUD_PERSON_KEY` and `MOSS_CLOUD_STATUS_KEY`. If both are missing, generate just those two in a new private file. If only one is missing, name just that one.

   ```sh
   scripts/pinned-bun scripts/services/deploy.ts --generate MOSS_CLOUD_PERSON_KEY,MOSS_CLOUD_STATUS_KEY --out ~/moss-cloud.env
   ```

   Open `nano ~/moss-services.env`. If you generated a file, use Control-R and enter its path to insert it on a blank line. Keep the two values unquoted on separate lines. Fill in these six settings too, removing the leading `#` on any template lines you use.

   ```text
   MOSS_CLOUD_UPSTREAM_URL=https://api.anthropic.com
   MOSS_CLOUD_UPSTREAM_MODEL=claude-haiku-5-5
   MOSS_CLOUD_UPSTREAM_KEY=
   MOSS_CLOUD_MONTH_STARTS_ON=
   MOSS_CLOUD_ACCOUNTS=
   MOSS_CLOUD_OWNERS=
   ```

   Fill the four blanks with the key from step 1, the day from step 1 (1 to 28), and the id from step 2 twice. `ACCOUNTS` lists who can use the model. `OWNERS` lists who sees everybody's month. Save with Control-O and Return, then exit with Control-X. If you made `~/moss-cloud.env`, remove it after checking that both values were saved.

4. **The dry run.** It packages the Workers locally. Look for `every required name is set` and `set` beside all eight `MOSS_CLOUD_` names above:

   ```sh
   scripts/pinned-bun scripts/services/deploy.ts --env-file ~/moss-services.env --only accounts,cloud --strict
   ```

5. **The deploy**, with this machine's own `wrangler login`:

   ```sh
   scripts/pinned-bun scripts/services/deploy.ts --env-file ~/moss-services.env --only accounts,cloud --deploy --wrangler-login
   ```

   It shows its plan, two services, and asks for `deploy` and the last four signs of the Cloudflare account. Then `deployed accounts`, `deployed cloud (secrets put: UPSTREAM_KEY, PERSON_KEY, STATUS_KEY)` and `done.` If the initial secret list check fails, nothing was deployed. Check permissions and renew an expired login (`services/cloud/node_modules/.bin/wrangler login`, then the same command again). With an API token in the env file instead of the login, leave `--wrangler-login` out.

6. **Is it there?** This asks the status. A new address can take some minutes; until then curl says it can't resolve the host or that there is no secure connection.

   ```sh
   curl -sS -H @- https://cloud.waifucave.com/v1/status <<<"authorization: Bearer $(sed -n 's/^MOSS_CLOUD_STATUS_KEY=//p' ~/moss-services.env | tail -1)"
   ```

   Check for `ready: true`, `access: "list"` and the expected account count. A new service shows zero usage and nonzero ceilings. If `ready` is false, fix the setting named by `missing` before testing.

7. **Try it** in MOSS Dev (`bun run dev:copy`), which has MOSS Cloud already: Settings, Keys and sign-ins, Add a provider, MOSS Cloud, **Use MOSS Cloud** (signed out: **Sign in with** what you used in step 2). The row then shows your name and what is left of today. With other providers your default model stays as it is, so choose **Claude Haiku 5.5** of MOSS Cloud under one bot's Model and write to it. Then the first test below.

An ordinary deploy without `--only` never includes this service.

`MOSS_SUPABASE_SERVICE_ROLE_KEY` isn't needed for this: it switches on the deletion of an account, which comes with the opening below. Without it a deletion is refused before anything is deleted.

## What has to stay so

- **The key and the credit stay here.** All requests go through this service; the key is in the deploy's secret alone, never in MOSS, on a device or in the repository.
- **It stays free.** A credit that comes with a plan is for its holder's own applications and not for sale: no paid tier on it.
- **The upstream's usage policy and its list of supported regions hold for the people who use MOSS Cloud too.** The docs' setup page says so; keep it there.
- **The spend limit there is the one no bill passes.** The ceiling here counts what the upstream says it used, at the prices set here, and reckons a request that is still running by its size.

## The first test: is the input cached?

Most of a message's cost is reading the conversation again. The upstream charges a tenth for what it kept; without that a message costs two to four times as much. So look at this first:

1. Write ten or so messages to a bot on MOSS Cloud, some of them a quarter of an hour apart.
2. Look at the status again (step 6 above).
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

In this order, so that nobody meets a button that leads nowhere:

1. The deletion of an account works, since the privacy page says that what this service counted goes with it: `MOSS_SUPABASE_SERVICE_ROLE_KEY` in the env file (Supabase, the project's settings, API keys), and the deploy of step 5 again. Its plan says for which services a deletion then waits: exactly those that run. `hooks.` and `push.` need not run for it. When one of them comes later it is deployed together with accounts (`--only accounts,forwarder`; the deploy refuses it alone), and deletions reach it from then on; of an account deleted before it holds nothing, since that account can't use any service any more. Try it once with an account made for that.
2. `MOSS_CLOUD_ACCESS=everyone`, `MOSS_CLOUD_ACCOUNTS=` empty, and the deploy with `--only cloud`. The word has to be exactly that; anything else keeps the list. To close it again, take the line out and deploy.
3. A release without the `availability` block in `plugins/moss/plugins/model-moss-cloud/moss.json`: from then on every MOSS shows it. The rows that name what is parked go with it (`PARKED_PLUGINS` in `scripts/services/manifest.ts`, the list in `packages/core/src/registry/tests/bundled-stage.test.ts`).

## Changing the upstream

Change its lines in the env file and deploy with `--only cloud --rotate MOSS_CLOUD_UPSTREAM_KEY` (a secret already there is otherwise left as it is). Another model also has other prices (`PRICE_*` in `wrangler.jsonc`; everything is counted by them: too low, and the real bill is higher than the ceiling), another name (`MODEL`, and the row in `plugins/moss/plugins/model-moss-cloud/catalog.json`) and its own terms: they have to allow serving other people with it. The privacy page of the docs says that the messages go through this service to the model's provider and aren't kept here; what the provider keeps is its own terms' to say.
