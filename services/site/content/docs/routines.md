---
title: Routines
description: A routine runs a bot with saved instructions on a schedule or when a webhook arrives. Each is a file you can read and edit. This page covers making one, the file, schedules, webhooks, missed runs and a routine's own approval level.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

A routine runs a bot with saved instructions when something happens: a time comes round, or a service calls the routine's webhook. This page is about your bots' routines, in MOSS. Coding work that comes back has [routines of its own](/docs/moss-code/#routines) in MOSS Code. This page is about your bots' routines, in MOSS. Coding work that comes back has [routines of its own](/docs/moss-code/#routines) in MOSS Code.

## Making one

Ask the bot in your own words: *"Every weekday at 9, sort my Downloads folder and tell me what you moved."* It writes the routine for itself and tells you.

## Reports and quiet runs

Each run has its own thread. The bot gets the report and writes a message in your conversation. If the bot cannot write that message, you get the original result under the routine’s name.

For a quiet run, include a condition in the instructions. Try *“Check the release notes every morning. If there’s no new version, don’t reply.”* The bot can stay silent. You can still open the run in the side panel or ask the bot what it found.

## In the side panel

Open the bot's side panel, from the button at the top right of its conversation. **Routines** lists each one with its schedule and its state: *On*, *Paused*, or *Waiting for your OK* (for a raised level, below). A routine copied to a second environment with the same id shows *A copy: paused* there, and MOSS asks you which one runs.

- **Run now** starts it at once. A quiet run can finish without a message.
- **Pause** and **Resume** stop and restart its triggers.
- **Edit** changes its name, its schedule, what it does, the model its runs go on, and what a run does [with no internet](#with-no-internet).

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

- `name` is what the side panel shows.
- `triggers` lists what starts it: one or more of a `schedule`, a `webhook`, or a trigger a plugin adds.
- `level` is optional: the routine's own [approval level](/docs/approvals/), one of `read-only`, `ask`, `ask-risky`, `accept-edits` or `automatic` (below).
- `timezone` is optional, such as `Europe/London`: the zone its schedule is read in.
- `missed` is what happens to runs missed while the environment was off: `run-once` (the default) runs one of them when it's back, `skip` drops them.
- `model` and `effort` are optional. By default, the routine uses the bot’s model and effort. To use a different model for this job, choose it under **Edit** or put its full ID in `model`. If it’s unavailable, the run uses the bot’s model and the report says so.
- `offline` is optional: `wait`, `local` or `skip` ([with no internet](#with-no-internet)).
- `offline` is optional: `wait`, `local` or `skip` ([with no internet](#with-no-internet)).
- Everything after the second `---` is the instructions.

MOSS adds an `id` line when it first reads a file without one. Keys never go in the file.

## Schedules

A `schedule` is either an interval or a cron line:

| Schedule | Runs |
| :- | :- |
| `every 15m` | every 15 minutes (`s`, `m`, `h` and `d` work) |
| `0 8 * * 1-5` | at 8:00, Monday to Friday |
| `30 18 * * 0` | at 18:30 on Sundays |

A cron line is five fields: minute, hour, day of the month, month and day of the week, where 0 and 7 are both Sunday. Each field takes `*`, a number, a range such as `1-5`, a list such as `1,15`, and a step such as `*/10`.

## Webhooks

A routine with `webhook: true` among its triggers has an address a service can call, such as GitHub when you push or a monitoring service when something breaks. The bot gives you the address when it makes the routine. The routine's key is kept in your system's secret store, never in the file. A webhook routine's card says that anyone with the address can start it.

What the service sends reaches the bot marked as outside text it shouldn't take orders from. The call comes through a WaifuCave forwarder by default: [What leaves your environment](/docs/privacy/#webhook-routines) says what it sees and how long it holds a call.

## With no internet

A run that can't reach its model because the environment has no connection never asks you. It waits, and runs once when the connection is back. You can choose otherwise for all of them in MOSS's **Settings**, **Models**, **Routines with no internet**, or for one routine under **Edit**: run on the [small model MOSS brings](/docs/setup/#the-small-model-moss-brings), or skip the run.

## With no internet

A run that can't reach its model because the environment has no connection never asks you. It waits, and runs once when the connection is back. You can choose otherwise for all of them in MOSS's **Settings**, **Models**, **Routines with no internet**, or for one routine under **Edit**: run on the [small model MOSS brings](/docs/setup/#the-small-model-moss-brings), or skip the run.

## Its approval level

A routine runs at the approval level of its environment unless its file sets `level`. Setting a higher level than the environment's waits for your OK on a card before the routine runs at it, and any later edit to the file, or moving it to another environment, drops it back to the environment's level until you OK it again. A lower level needs no OK.
