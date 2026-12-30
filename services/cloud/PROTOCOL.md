# MOSS Cloud, wire format v1

MOSS Cloud is a model MOSS offers by itself: free, with an allowance that is new each day. This service takes the model requests of signed-in MOSS accounts, passes them to the upstream set for it with a key only it holds, streams the answer back and counts what it used. (It is no cloud computer: those are environments of the person's own, spec §9.)

This file is the contract between the service (`services/cloud/`) and MOSS (`plugins/moss/plugins/model-moss-cloud`).

## Calls

| Request | Who | Answer |
| :- | :- | :- |
| `POST /v1/messages` | a device's account token | the Anthropic messages dialect, as a stream |
| `GET /v1/allowance` | a device's account token | `{"model","usedPercent","resetsAt","reduced","everyone"?}` |
| `DELETE /v1/account` | the account service's erase token alone | 204: the account's amounts are gone |
| `DELETE /v1/devices/<id>` | the account service's revoke token for that device alone | 204: a device the person removed; its tokens are refused |
| `GET /v1/status` | `STATUS_KEY` | what everybody together used (README.md) |

An account token is the account service's (`services/accounts/PROTOCOL.md`), minted for this service's own host and living 5 minutes. The allowance counts per account, over all its devices.

**Who is served.** Only the accounts of `ALLOWED_ACCOUNTS`, until `ACCESS` is `everyone` in so many letters. An empty list serves nobody. Everybody else is 403 `not_served`.

## A request

Only these fields are read, and the request that goes on is built anew from them, so nothing else a client writes reaches the upstream:

- `model`: the one model served, by the name `MODEL` gives it. Any other is 404 `model_not_found`. What it is called at the upstream is the service's own setting.
- `system`: text, or parts of text. `messages`: `user` with text, pictures and `tool_result`s (text, pictures and `tool_reference`s), `assistant` with text, `tool_use`, and its own `thinking` and `redacted_thinking`, which go back as they came. A picture is in the request itself, as base64 of a PNG, JPEG, WebP or GIF; a link is refused, so the upstream fetches nothing on anybody's word.
- `tools` that MOSS runs itself (with `defer_loading`), and `tool_choice`. The upstream's own tools are refused: they cost extra.
- `thinking`: the model thinks as much as it sees fit (`adaptive`, with `display`), or `disabled`. `output_config.effort`, at most `MAX_EFFORT`; with none, that one. `max_tokens`, at most `MAX_OUTPUT_TOKENS`.
- `cache_control` where MOSS sets it, for five minutes or an hour.
- `stream` has to be `true`.

The parts keep their order and their text: the upstream's cache of what it read already works on the unchanged beginning of a request. No header of the client's goes on. The upstream gets one number per account (`metadata.user_id`), so that one person's misuse is told apart from everybody else's: made from the account's id with a secret only this service has (`PERSON_KEY`) and cut short, it stays the same and says nothing about who it is.

The answer's events pass as they come, under the model's name here. One that breaks off at the upstream ends with an `error` event in this service's own words.

## How long a conversation may be

A request longer than 100,000 tokens, all of it counted, costs five times as much at the upstream. So none is sent that is longer than `MAX_INPUT_TOKENS`, 97,000:

- One that can't be longer (a token for two bytes, 4,800 for a picture) goes on. One that must be (a token for six bytes) is refused. Between the two the upstream is asked to count it, which costs nothing (`/v1/messages/count_tokens`); where it doesn't say, a token for three bytes and a tenth more is taken.
- The refusal is `context_length_exceeded` with the words the runtime knows (`prompt is too long: …`): it makes the conversation shorter and asks again.
- MOSS is told a context window of 68,000 (`plugins/moss/plugins/model-moss-cloud/catalog.json`), so it does that by itself long before: at 0.92 of it, 62,560 tokens, with the instructions and tools in them. The largest single tool result, 100,000 characters or about 33,000 tokens, still fits on top.
- One that turns out longer after all is counted at the price it had.

## Refusals

`{"error":{"type","code","message"}}`, always in this service's own words: an upstream's text may quote the request, so it is passed on nowhere and written down nowhere.

| Status | Code | What it means | Asked again? |
| :- | :- | :- | :- |
| 400 | `bad_request`, `context_length_exceeded` | the second makes MOSS shorten the conversation | once, shorter |
| 401 | `unauthorized` | no account token, one that has ended, or one of a device the person removed | once, with a new one |
| 403 | `not_served` | the account isn't on the list | no |
| 404 | `model_not_found`, `not_found` | | no |
| 410 | `account_deleted` | | no |
| 413 | `request_too_large` | more than 24 MiB | no |
| 429 | `rate_limited` | too many at once or in a minute; `retry-after` says how long | yes, by the runtime itself |
| 429 | `usage_limit_reached` | the person's day is used up | at `resets_at` |
| 429 | `usage_limit_exceeded` | everybody's day or month is used up, or the upstream's own amount for this service | at `resets_at` |
| 503 | `auth_unavailable` | the account service's keys can't be had now, so the token couldn't be checked; `retry-after` says how long | yes |
| 502, 503 | `upstream_error`, `model_unavailable`, `not_configured` | | 5xx: yes |

`resets_at` (seconds since 1970) and `resets_in_seconds` come with both `usage_limit_` codes.

## Counting

Amounts are whole billionths of a dollar; the prices are settings. A person is never told an amount of money, only a part of their day.

1. A request sets its worst case aside, first with everybody's object, then with the account's: its input as if read anew and kept, and the most it may answer. Requests at the same moment are taken one after the other.
2. It is settled with what the upstream says it used, each part at its price: input read anew, input kept for five minutes or an hour, input it had kept, and output with the thinking in it. The upstream says what it read when it begins and what it wrote when it ends. One that breaks off is reckoned for the rest from what went through, at least as much as so fast a model writes in that time, never as nothing; where even its input isn't known, everybody's amount takes it at the full price, the person's at what their input usually costs.
3. A refused request costs nothing.
4. One that is never settled (a Worker that ended) counts as what was set aside once it can't be running any more.

**A person's day** is `DAY_PER_PERSON`. A request begins while anything is left, so the last one may go over by itself; a turn in the middle of its tools may go on for `TURN_GRACE` more. A day begins at 00:00 UTC.

**Everybody's month** is `MONTH_FOR_ALL` and begins on day `MONTH_STARTS_ON`, when the upstream's own credit is new: a request begins only where its worst case, as reckoned by its size, still fits. One that turns out dearer than that can take the last requests of a month a little over. **Everybody's day** is an even part of what is left of the month, `DAY_SPREAD` times: below 2 the month lasts to its last day even when every day is used up.

**When many come**, each has less rather than the first ones all of it: `SHARE_SPREAD` times an even part of the day's ceiling among today's people so far or yesterday's, whichever are more, never less than `DAY_PER_PERSON_LEAST`. `reduced` says so.

## What is kept

By a hash of the account's id: the day and the amounts, for 60 days at most. For everybody together: the day's amounts and how many people came, and of the last 50 answers their tokens, with no account. No message, no answer, no file name, no conversation's name, in no log and in no error. Deleting the MOSS account deletes its amounts at once. Of a device the person removed: its id and the time, for a day or two, until no token of it can be good any more.
