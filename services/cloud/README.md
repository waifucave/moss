# MOSS Cloud

The model MOSS offers by itself: somebody with no key and no subscription signs in to a MOSS account and starts, free, up to a daily allowance. What it answers on is a setting. [PROTOCOL.md](PROTOCOL.md) says how it works; this page is for whoever runs it. Nothing here is deployed by a build or a test.

## Before anything: whose model it is

The upstream is whoever serves the model. **Its terms have to allow passing it on to other people.** Until one that does is set, leave the list on and name only yourself. The upstream has to speak the OpenAI chat dialect with streaming.

## Setting it up

Everything goes into the env file the other services use (`docs/services-deploy.md`, mode 600, outside the repository):

1. `MOSS_CLOUD_UPSTREAM_URL` (its base address, without `/chat/completions`), `MOSS_CLOUD_UPSTREAM_MODEL` (the model's id there) and `MOSS_CLOUD_UPSTREAM_KEY`. If it has a header for keeping a conversation together, `MOSS_CLOUD_SESSION_HEADER` (its documentation on prompt caching names it).
2. Its prices, if they differ from the ones in `wrangler.jsonc`: `MOSS_CLOUD_PRICE_INPUT`, `_CACHED`, `_OUTPUT`, in dollars per million tokens. Everything is counted by them: too low, and the real bill is higher than the ceiling.
3. `MOSS_CLOUD_STATUS_KEY`: `scripts/pinned-bun scripts/services/deploy.ts --generate MOSS_CLOUD_STATUS_KEY --out <new file>` makes one.
4. `MOSS_CLOUD_ACCOUNTS` and `MOSS_CLOUD_OWNERS`: your own account's id (the user id in the sign-in project's list of users).
5. `MOSS_SUPABASE_SERVICE_ROLE_KEY`, if it isn't there yet: the sign-in project's service-role key, from its settings page, API section. **It is a secret** that can do everything in that project; only the account service gets it, to delete a person's sign-in when they delete their account. Without it no account can be deleted, and so nothing of theirs here either.
6. The dry run, which names every setting that is missing, then the deploy. The account service goes first, since it hands out the tokens for this one:

   ```sh
   scripts/pinned-bun scripts/services/deploy.ts --env-file ~/moss-services.env --only accounts,cloud
   scripts/pinned-bun scripts/services/deploy.ts --env-file ~/moss-services.env --only accounts,cloud --deploy
   ```

   The second shows the plan and asks for the typed confirmation, as for the other services. An ordinary deploy without `--only` never includes this one.
7. A ceiling at the upstream too, where it has one (a spending limit, or a prepaid amount). This is the one no bill passes: the ceiling here counts what the upstream says it used, at the prices set here, and reckons a request that is still running by its size.

## The first test: is the input cached?

Most of a message's cost is reading the conversation again. An upstream that remembers what it read (prompt caching) charges a small part for it; without that a message costs about four times as much and a coding task six times, and the day's allowance is gone after a handful of messages. So look at this first:

1. Write ten or so messages to a bot on MOSS Cloud, a minute or less apart.
2. Look at the status:

   ```sh
   read -rs KEY; curl -s -H @- https://cloud.<domain>/v1/status <<<"authorization: Bearer $KEY"
   ```

3. `lastRequests.inputCachedPercent` is the part of the input that was cached. The first request of a conversation has none; from the second on it should be high:
   - **70 or more:** it works. The numbers below hold.
   - **Below 30, or null with `withoutCachedFigure` high:** the upstream doesn't cache, doesn't say so, or loses the conversation between requests. In this order: set `MOSS_CLOUD_SESSION_HEADER` if it has such a header; look at its bill to see whether it charged less than the full price (then only its figure is missing, and this service counts too much, never too little); take another seller; or make the allowance smaller, `MOSS_CLOUD_DAY_DOLLARS`, since the month's ceiling would otherwise serve far fewer people.
   - **`withoutUsage` above 0** for answers that ended whole: the upstream sends no usage in its stream. Those are reckoned from what went through (`counted: "reckoned here"`), on the high side.

## What the status shows

`GET /v1/status` with the status key: amounts only, never who or what.

- `month` and `day`: how much of the ceiling is used, in percent and dollars, and when it is new. `warning` is true from 80 % of the month on. The accounts of `MOSS_CLOUD_OWNERS` see the same on MOSS's Usage page ("everyone, this month"), where MOSS's own alarm for plans can be set to 80 %.
- `person`: what one person has today, and whether it is `reduced` because many came.
- `lastRequests`: the last 50 answers' tokens, as above.
- `lastUpstreamTrouble`: when the upstream last refused, with its HTTP status. 401 or 403 is the key, 402 its bill, 429 its own limit.

## The numbers

Settings in `wrangler.jsonc`; the first two also in the env file (`MOSS_CLOUD_MONTH_DOLLARS`, `MOSS_CLOUD_DAY_DOLLARS`). A change applies with the next deploy.

| Setting | Now | What it does |
| :- | :- | :- |
| `MONTH_FOR_ALL` | 20 dollars | the most everybody together uses in a month; then it rests until the next, and says so |
| `DAY_SPREAD` | 1.5 | a day's ceiling is this many times an even part of what is left: 0.97 dollars on the first of a month of 31 days, 0.56 on the 21st if every day before was used up |
| `DAY_PER_PERSON` | 0.05 dollars | about 25 messages with a bot, or nearly two coding tasks |
| `DAY_PER_PERSON_LEAST`, `SHARE_SPREAD` | 0.01, 2 | when many come: up to 38 people a day the whole allowance, 60 about two thirds, 100 two fifths, from about 190 a fifth |
| `TURN_GRACE` | 0.01 dollars | how far a turn already at work may go over |
| `REQUESTS_PER_MINUTE`, `REQUESTS_AT_ONCE` | 30, 6 | per account |
| `MAX_INPUT_TOKENS`, `MAX_OUTPUT_TOKENS`, `MAX_EFFORT` | 262,144, 16,384, medium | per request |

20 dollars carry about 13 people who use up their allowance every day, or about 40 who write 20 messages on 12 days of the month. These rest on measured sizes of MOSS's requests and on assumptions about how long conversations are; the status shows the real ones.

## Opening it to everybody

Only once the upstream's terms allow it: set `MOSS_CLOUD_ACCESS=everyone`, empty `MOSS_CLOUD_ACCOUNTS`, and deploy `--only cloud` again. The word has to be exactly that; anything else keeps the list. To close it again, take the line out and deploy.

## Changing the upstream

Change its lines in the env file and deploy with `--rotate MOSS_CLOUD_UPSTREAM_KEY` (a secret already there is otherwise left as it is). The privacy page of the docs says that the messages go through this service to the model's provider and aren't kept here; whether the provider keeps them is its own terms' to say, so read them.
