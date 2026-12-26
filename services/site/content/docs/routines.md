---
title: Routines
description: A routine runs a bot with saved instructions on a schedule, when a web page changes or when a webhook arrives. Each is a file you can read and edit. This page covers making one, ones that run once, the ones a bot makes by itself, the file, schedules, webhooks, missed runs and a routine's own approval level.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

A routine runs a bot with saved instructions when something happens: a time comes round, a web page changes, or a service calls the routine's webhook. This page is about your bots' routines, in MOSS. Coding work that comes back has [routines of its own](/docs/moss-code/#routines) in MOSS Code.

## Making one

Ask the bot in your own words: *"Every weekday at 9, sort my Downloads folder and tell me what you moved."* It writes the routine for itself and tells you.

*"Remind me in 20 minutes"* or *"Look on Monday at 9 whether it's in stock"* makes one that runs once. It's gone from the list when it has run. If the environment was off or asleep at that moment, it runs as soon as it's back, and says that it's late.

## Ones your bot makes by itself

A bot also makes routines without being asked, when something comes back or is worth another look: a price, a delivery, a date you mentioned. It tells you in a few words, and the list says why it made each one and how many of its runs brought something. It has five of these at most, and removes them when they have no use any more. It never changes or removes one you asked for unless you say so. If the thing it was for is gone, it may pause it, and you read in the conversation that it did and why.

To stop this, turn off **Starts things by itself** on the bot's page. The routines it made by itself then don't run either.

## What a run knows

A run starts as a copy of your conversation as it is at that moment, so you can say *"keep an eye on that"*. What the run does stays in its own thread, and only its report comes back to the bot. For work that needs nothing from your conversation the bot can leave it out, which costs less when a run finds nothing. The bot decides, and you can tell it which you want. Routines from before December 26 run without the conversation, until they are changed.

## Reports and quiet runs

Each run has its own thread. The bot gets the report and writes a message in your conversation. If the bot cannot write that message, you get the original result under the routine’s name.

For a quiet run, include a condition in the instructions. Try *“Check the release notes every morning. If there’s no new version, don’t reply.”* The run then says that there is nothing to report, and the conversation doesn't hear of it. You can still open the run in the strip on the right or ask the bot what it found.

## In the strip on the right

Open the strip with the button at the top right of the bot's conversation. **Routines** lists each one with its schedule and its state: *On*, *Paused*, or *Waiting for your OK* (for a raised level, below). A routine copied to a second environment with the same id shows *A copy: paused* there, and MOSS asks you which one runs.

- **Run now** starts it at once. A quiet run can finish without a message.
- **Pause** and **Resume** stop and restart its triggers.
- **Edit** changes its name, its schedule, what it does, the model its runs go on, and what a run does [with no internet](#with-no-internet). **Remove**, at its foot, takes the routine away for good after asking (on a phone it's in the same menu as Edit). What its runs did stays.

## A routine is a file

Each routine is a Markdown file on the environment that runs it, in `~/.moss/routines/` under a folder named for its bot. The bot can edit it, and so can you, with any editor: MOSS notices a new, changed or deleted file at once.

```markdown
---
name: Morning brief
triggers:
  - schedule: "0 8 * * 1-5"
missed: run-once
model: anthropic/claude-sonnet-5-5
---
Read my inbox and post a short brief.
```

- `name` is what the strip on the right shows.
- `triggers` lists what starts it: one or more of a `schedule`, a `webhook`, or a trigger a plugin adds.
- `level` is optional: the routine's own [approval level](/docs/approvals/), one of `read-only`, `ask`, `ask-risky`, `accept-edits` or `automatic` (below).
- `timezone` is optional, such as `Europe/London`: the zone its schedule is read in.
- `missed` is what happens to runs missed while the environment was off: `run-once` (the default) runs one of them when it's back, `skip` drops them.
- `model` and `effort` are optional. By default, the routine uses the bot’s model and effort. To use a different model for this job, choose it under **Edit** or put its full ID in `model`. If it’s unavailable, the run uses the bot’s model and the report says so.
- `chat` is `true` when each run starts as a copy of your conversation. Without it, a run knows the instructions alone.
- `own` is there when the bot made it by itself, and says why.
- `offline` is optional: `wait`, `local` or `skip` ([with no internet](#with-no-internet)).
- Everything after the second `---` is the instructions.

MOSS adds an `id` line when it first reads a file without one. Keys never go in the file.

## Schedules

A `schedule` is an interval, a cron line or one moment:

| Schedule | Runs |
| :- | :- |
| `at 2026-12-27 09:00` | once, at that time |
| `every 15m` | every 15 minutes (`s`, `m`, `h` and `d` work) |
| `0 8 * * 1-5` | at 8:00, Monday to Friday |
| `30 18 * * 0` | at 18:30 on Sundays |

A cron line is five fields: minute, hour, day of the month, month and day of the week, where 0 and 7 are both Sunday. Each field takes `*`, a number, a range such as `1-5`, a list such as `1,15`, and a step such as `*/10`.

## When a web page changes

Ask *"Tell me when the Porto concert has tickets again"* and your bot can watch the page. MOSS usually looks every 15 minutes without using an AI model. When the part that matters changes, the bot wakes, compares the old and new text and writes to you if tickets are back.

```markdown
---
name: Porto concert
triggers:
  - type: page
    url: https://tickets.example.com/porto
    part: Tickets
    every: 30m
---
Tell me when there are tickets.
```

- `part` is optional: words copied from the page. A heading stands for all that is under it, any other words for their line and the four after it. If the words disappear, that counts as a change too. Without `part`, MOSS watches the whole page and learns what changes by itself, such as a clock or an advert.
- `every` is optional: `15m` when left out, `10m` at the closest, `1d` at most.

Some sites load the ticket list only after the page opens. If scripts supply the page's text or the words you chose, MOSS uses the built-in browser on the environment that holds the routine. It checks these pages at most every 30 minutes, one at a time. On battery it waits, then checks once when power is back.

MOSS checks the page while the bot makes the routine and tells it how often it will look. It needs a public page without a sign-in. If the page needs scripts and the built-in browser is unavailable, the bot hears why it can't set up the watch. A page that can't be read later wakes the bot once after six hours, or after a day for a lost connection. One environment watches up to 30 pages, and only while it's on.

## Webhooks

A routine with `webhook: true` among its triggers has an address a service can call, such as GitHub when you push or a monitoring service when something breaks. The bot gives you the address when it makes the routine. The routine's key is kept in your system's secret store, never in the file. A webhook routine's card says that anyone with the address can start it.

Calls that come while a run is still going aren't lost: one more run starts when it ends, with all of them in order.

What the service sends reaches the bot marked as outside text it shouldn't take orders from. The call comes through a WaifuCave forwarder by default: [What leaves your environment](/docs/privacy/#webhook-routines) says what it sees and how long it holds a call.

## With no internet

A run that can't reach its model because the environment has no connection never asks you. It waits, and runs once when the connection is back. You can choose otherwise for all of them in MOSS's **Settings**, **Models**, **Routines with no internet**, or for one routine under **Edit**: run on the [small model MOSS brings](/docs/setup/#the-small-model-moss-brings), or skip the run.

## Its approval level

A routine runs at the approval level of its environment unless its file sets `level`. Setting a higher level than the environment's waits for your OK on a card before the routine runs at it, and any later edit to the file, or moving it to another environment, drops it back to the environment's level until you OK it again. A lower level needs no OK.
