---
title: Routines
description: A routine runs a bot with saved instructions on a schedule or when a webhook arrives. Each is a file you can read and edit. This page covers making one, the file, schedules, webhooks, missed runs and a routine's own approval level.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

A routine runs a bot with saved instructions when something happens: a time comes round, or a service calls the routine's webhook.

## Making one

Ask the bot in your own words: *"Every weekday at 9, sort my Downloads folder and tell me what you moved."* It writes the routine for itself and tells you.

Each run happens in a side thread of the bot, so it never gets in the way of your conversation. When it's done, its short report goes to the bot as a notification only the bot sees — not to you — and the bot tells you about it in its own words, briefly. Losing detail in that telling isn't a problem: the report stays in the bot's context, so it can answer from it if you ask. Only if the bot can't write it up — its conversation stopped, or its reply failed — do you get the raw result, titled with the routine's name, as before.

A routine can also stay quiet. If a run finds nothing you need to know, there is nothing to tell: put that wish in its instructions ("If nothing new was found, don't reply at all"), and the bot ends its turn with no message — nothing appears in the conversation, and no line says "nothing new". The run is still there to open from the side panel, and the bot keeps the report in its context, so it can still answer "did the watch run today?".

If a run fails, the bot is told it failed and why, and tells you plainly.

## In the side panel

Open the bot's side panel, from the button at the top right of its conversation. **Routines** lists each one with its schedule and its state: *On*, *Paused*, or *Waiting for your OK* (for a raised level, below). A routine copied to a second environment with the same id shows *A copy: paused* there, and MOSS asks you which one runs.

- **Run now** starts it at once. The bot tells you about it in the conversation when it's done.
- **Pause** and **Resume** stop and restart its triggers.
- **Edit** changes its name, its schedule, what it does and the model its runs go on.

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
- `model` is optional: the model its runs go on — a stronger or a weaker one than the bot's own, if you (or the bot, when it makes the routine) would rather this job ran on it. `effort` goes with it. Without them, runs use the bot's own model and effort. If the named model isn't available when a run starts, the run falls back to the bot's own model and the bot's report to you says so in a line.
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

## Its approval level

A routine runs at the approval level of its environment unless its file sets `level`. Setting a higher level than the environment's waits for your OK on a card before the routine runs at it, and any later edit to the file, or moving it to another environment, drops it back to the environment's level until you OK it again. A lower level needs no OK.
