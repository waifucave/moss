# MOSS Cloud, wire format v1

MOSS Cloud is a model MOSS offers by itself: free, with an allowance that is new each day. This service takes the model requests of signed-in MOSS accounts, passes them to the upstream set for it with a key only it holds, streams the answer back and counts what it used. (It is no cloud computer: those are environments of the person's own, spec §9.)

This file is the contract between the service (`services/cloud/`) and MOSS (`plugins/moss/plugins/model-moss-cloud`).

## Calls

| Request | Who | Answer |
| :- | :- | :- |
| `POST /v1/chat/completions` | a device's account token | the OpenAI chat dialect, as a stream |
| `GET /v1/allowance` | a device's account token | `{"model","usedPercent","resetsAt","reduced","everyone"?}` |
| `DELETE /v1/account` | the account service's erase token alone | 204: the account's amounts are gone |
| `GET /v1/status` | `STATUS_KEY` | what everybody together used (README.md) |

An account token is the account service's (`services/accounts/PROTOCOL.md`), minted for this service's own host and living 5 minutes. The allowance counts per account, over all its devices.

**Who is served.** Only the accounts of `ALLOWED_ACCOUNTS`, until `ACCESS` is `everyone` in so many letters. An empty list serves nobody. Everybody else is 403 `not_served`.

## A request

Only these fields are read, and the request that goes on is built anew from them, so nothing else a client writes reaches the upstream:

- `model`: the one model served, by the name `MODEL` gives it. Any other is 404 `model_not_found`. What it is called at the upstream is the service's own setting.
- `messages`: `system` (`developer` counts as one), `user`, `assistant` with `tool_calls`, `tool`. Content is text, or parts of text and pictures. A picture is a `data:` URL of a PNG, JPEG, WebP or GIF; a link is refused, so the upstream fetches nothing on anybody's word.
- `tools` (functions only) and `tool_choice`.
- `reasoning_effort`, at most `MAX_EFFORT`; with none, that one. `max_completion_tokens` or `max_tokens`, at most `MAX_OUTPUT_TOKENS`.
- `stream` has to be `true`.

The parts keep their order and their text: the upstream's cache of what it read already works on the unchanged beginning of a request. The header `x-moss-session` names the conversation; where the upstream has a header to keep a conversation's requests together (`UPSTREAM_SESSION_HEADER`), it gets a number made from it and the account, which says nothing of either.

The answer's pieces carry the text, the thinking, the tool calls and the tokens used. The upstream's own name for the model, its price and whatever else it adds are left out. An answer that breaks off at the upstream ends with `data: {"error":{"code":"upstream_error",…}}`.

## Refusals

`{"error":{"type","code","message"}}`, always in this service's own words: an upstream's text may quote the request, so it is passed on nowhere and written down nowhere.

| Status | Code | What it means | Asked again? |
| :- | :- | :- | :- |
| 400 | `bad_request`, `context_length_exceeded` | the second makes MOSS shorten the conversation | no |
| 401 | `unauthorized` | no account token, or one that has ended | once, with a new one |
| 403 | `not_served` | the account isn't on the list | no |
| 404 | `model_not_found`, `not_found` | | no |
| 410 | `account_deleted` | | no |
| 413 | `request_too_large` | more than 24 MiB | no |
| 429 | `rate_limited` | too many at once or in a minute; `retry-after` says how long | yes, by the runtime itself |
| 429 | `usage_limit_reached` | the person's day is used up | at `resets_at` |
| 429 | `usage_limit_exceeded` | everybody's day or month is used up | at `resets_at` |
| 502, 503 | `upstream_error`, `model_unavailable`, `not_configured` | | 5xx: yes |

`resets_at` (seconds since 1970) and `resets_in_seconds` come with both `usage_limit_` codes.

## Counting

Amounts are whole billionths of a dollar; the prices are settings. A person is never told an amount of money, only a part of their day.

1. A request sets its worst case aside, first with everybody's object, then with the account's: its input as if read anew, and the most it may answer. Requests at the same moment are taken one after the other.
2. It is settled with what the upstream says it used. A figure for the cache that is missing counts as none read before. An answer without any (broken off, stopped by the person, or an upstream that never says) is reckoned from what went through at the prices set, never as nothing: everybody's amount takes its input at the full price, the person's at what their input usually costs.
3. A refused request costs nothing.
4. One that is never settled (a Worker that ended) counts as what was set aside once it can't be running any more.

**A person's day** is `DAY_PER_PERSON`. A request begins while anything is left, so the last one may go over by itself; a turn in the middle of its tools may go on for `TURN_GRACE` more. A day begins at 00:00 UTC.

**Everybody's month** is `MONTH_FOR_ALL`: a request begins only where its worst case, as reckoned by its size, still fits. One that turns out dearer than that can take the last requests of a month a little over. **Everybody's day** is an even part of what is left of the month, `DAY_SPREAD` times: below 2 the month lasts to its last day even when every day is used up.

**When many come**, each has less rather than the first ones all of it: `SHARE_SPREAD` times an even part of the day's ceiling among today's people so far or yesterday's, whichever are more, never less than `DAY_PER_PERSON_LEAST`. `reduced` says so.

## What is kept

By a hash of the account's id: the day and the amounts, for 60 days at most. For everybody together: the day's amounts and how many people came, and of the last 50 answers their tokens, with no account. No message, no answer, no file name, no conversation's name, in no log and in no error. Deleting the MOSS account deletes its amounts at once.
