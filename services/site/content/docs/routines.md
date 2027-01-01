---
title: Routines
description: A routine runs a bot with saved instructions on a schedule, when a web page changes, before an appointment or when a webhook arrives. Each is a file you can read and edit. This page covers making one, ones that run once, the ones a bot makes by itself, the file, schedules, webhooks, missed runs and a routine's approval level.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

A routine runs a bot with saved instructions when something happens: a time comes round, a web page changes, or a service calls the routine's webhook. This page is about your bots' routines, in MOSS. Coding work that comes back has [routines of its own](/docs/moss-code/#routines) in MOSS Code.

## Making one

Ask the bot in your own words: *"Every weekday at 9, sort my Downloads folder and tell me what you moved."* It writes the routine for itself and tells you.

*"Remind me in 20 minutes"* or *"Look on Monday at 9 whether it's in stock"* makes one that runs once. It's gone from the list when it has run.

## Ones your bot makes by itself

A bot also makes routines without being asked, for what is worth watching or doing again: a price, a delivery, a date you mentioned. They are how it does something by itself; MOSS doesn't wake it at any other time. It tells you in a few words, and the list says how many of its runs brought something. It has twenty of these at most. It also changes a routine that could do better, and deletes one that has no use any more, the ones you asked for among them. The list always shows how they are now.

To stop this, tell the bot, or turn off **Sets routines by itself** under **Routines** in its settings. It then sets one only when you ask. Those it made on its own time, with no message of yours, wait until you turn it on again, and the list says why. One it made while you talked goes on: the list says who made each routine and when, and you can pause or remove any of them there.

## What a run knows

The bot decides where a routine runs, and you can tell it which you want:

- **In the chat**: when it's time, the routine wakes the bot in your conversation, and it writes to you if there is something to say. Good for a reminder.
- **On the side, knows the chat**: a run starts as a copy of your conversation as it is at that moment, so you can say *"keep an eye on that"*.
- **On the side, starts fresh**: a run knows the routine's instructions and nothing else. It costs less when it finds nothing, which suits frequent checks.

What a run on the side does stays in its own thread, and only its report comes back to the bot.

## Reports and quiet runs

Each run has its own thread. The bot gets the report and decides whether it is worth a message to you. When the bot can't work at that moment, because its plan is used up for example, it has the report the next time it does. The list says how many of its runs brought something.

For a quiet run, include a condition in the instructions. Try *“Check the release notes every morning. If there’s no new version, don’t reply.”* The run then says that there is nothing to report, and the conversation doesn't hear of it. You can still ask the bot what it found.

## In the strip on the right

Open the strip with the button at the top right of a conversation. **Routines** has the routines of all your bots, each with when it runs, or *Paused*. A one-time routine that didn't run says why. If you copy a routine's file, its `id` line comes along: one of the two runs, and the other shows *A copy: paused*. Delete that one, or take out its `id` line to make it a routine of its own.

Press one to open it, or the **+** beside a bot's name to make a new one yourself.

- **Run now** starts it at once. A quiet run can finish without a message.
- **Pause** and **Resume** stop and restart its triggers.
- Its name, when it runs, what it does and where it runs can be changed there. **Remove**, at the foot, takes the routine away for good after asking. What its runs did stays.

## Where they run

Your bots' routines run on your [main environment](/docs/computers/#the-main-environment). One that's on another goes there by itself, and when you choose another main environment they follow. A copy of the file stays behind as a backup. While the main environment is off, its routines wait there, and the bot hears [what didn't run](#skipped-runs). A routine with a webhook stays where it is, since the service that calls it has its address and key.

## A routine is a file

Each routine is a Markdown file on the environment that runs it, in `~/.moss/routines/` under a folder named for its bot. The bot can edit it, and so can you, with any editor: MOSS notices a new, changed or deleted file at once.

```markdown
---
name: Morning brief
triggers:
  - schedule: "0 8 * * 1-5"
thread: fork
---
Read my inbox and post a short brief.
```

- `name` is what the strip on the right shows.
- `triggers` lists what starts it: one or more of a `schedule`, a `webhook`, or a trigger a plugin adds.
- `thread` says where it runs: `main` wakes the bot in your conversation, `fork` starts it beside as a copy of your conversation, `new` with the instructions alone.
- Everything after the second `---` is the instructions.

A run always uses its bot's own model and effort, so it can reuse what that model has already read. It also has the bot's approval level, and its schedule is in your time zone. An older file with a `timezone` or a lower `level` keeps them until it is changed. A `model`, `effort`, `missed`, `offline` or a higher `level` in it is ignored.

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
- `browser: bot` is for a page you have to sign in to. Sign in once in the bot's built-in browser on the environment that holds the routine. In the routine's form this is the switch **Use the bot’s sign-in**. If the page asks for a new sign-in later, the bot hears it at once.

Some sites load the ticket list only after the page opens. If scripts supply the page's text or the words you chose, or the page needs your sign-in, MOSS uses the built-in browser on the environment that holds the routine. It checks these pages at most every 30 minutes, one at a time. On battery it waits, then checks once when power is back.

MOSS checks the page while the bot makes the routine and tells it how often it will look. Without `browser: bot` it needs a public page. If the page needs scripts and the built-in browser is unavailable, the bot hears why it can't set up the watch. A page that can't be read later wakes the bot once after six hours, or after a day for a lost connection. One environment watches up to 30 pages, and only while it's on.

## When a message comes

Ask *"Tell me when Anna writes"* and your bot can wait for a mail or a Slack message. It needs the *Google* or *Slack* connector, turned on and signed in. MOSS looks by itself without using an AI model, and the bot wakes only when something new is there, with the messages themselves. What it waits for can be changed later in the routine's form, on your environment or phone.

```markdown
---
name: Anna's mails
triggers:
  - type: gmail
    from: anna@example.com
---
Tell me in one line what she wants.
```

- **Gmail** (`type: gmail`): `from`, words in the `subject`, or a `label`, one of them at least; together all must fit. MOSS looks every 15 minutes, `every: 10m` at the closest. Google allows only so many looks a day, so several of these look less often.
- **Slack** (`type: slack`): `in` is one channel or one person, by name (`#general`, `Anna Example`), link or id; MOSS finds whom a name means when you save, and says so if there are several or none. In a channel, `from` names one person and `words` the words a message must have. MOSS looks every 2 minutes, `every: 1m` at the closest; many of these look less often. Slack may slow down your sign-in, or your workspace, if it is read too often. With one more key of your Slack app, Slack tells MOSS at once, and `in` may be left out to wait for a person or words anywhere you can read. The steps are under **Settings**, **Plugins**, *Slack*, and you can add the key at any time; the routine's form says which way is on. Replies inside a thread aren't seen.

What you send yourself never starts a run. If you sign out or the sign-in ends, the bot hears it once, and after you sign in again it goes on from where it stopped. In Settings, under Tools, the connector's reading tools have to stay at **Always allow**.

## Before an appointment

Ask *"Remind me before each meeting"*. It needs *Apple Calendar* connected, on a Mac. The bot wakes ten minutes before each appointment, with its title, place, people and notes.

```markdown
---
name: Meetings
triggers:
  - type: calendar
    before: 15m
    calendar: Work
---
Tell me what it is about and who comes.
```

`before` is how long before it begins: `10m` unless you say otherwise, `0m` as it begins, `7d` at most. `words` takes only those with these words in the title, the place or the notes, and `calendar` one calendar, by name. macOS tells MOSS when something changes, so an appointment you add, move or delete counts at once, from your iPhone too.

Whole-day, cancelled and declined appointments start nothing. If your Mac sleeps until more than five minutes after one began, nothing comes for it.

A routine can't wait for mail in Apple Mail: each look would open the app. For Gmail there is the *Google* connector above.

## Webhooks

> WaifuCave's forwarder, which brings these calls to you, isn't running yet. Until it is, the bot says that there is no address.

A routine with `webhook: true` among its triggers has an address a service can call, such as GitHub when you push or a monitoring service when something breaks. The bot gives you the address when it makes the routine, and the routine's form shows it. On your environment, choose **Copy with key** to copy the address and key the service needs. Whoever has that can start the routine; copying it again makes a new key, and the earlier one stops working. The routine's key is kept in your system's secret store, never in the file.

Calls that come while a run is still going wait: one more run starts when it ends, with all of them in order. Up to 20 can wait. After that the earliest are left out, and the bot is told how many.

What the service sends reaches the bot marked as outside text it shouldn't take orders from. The call comes through a WaifuCave forwarder by default: [What leaves your environment](/docs/privacy/#webhook-routines) says what it sees and how long it holds a call.

## Skipped runs

A routine is due, but the environment was off or asleep, MOSS wasn't running, there was no internet, or the plan was used up. That run is skipped. Once the bot can work again it hears in one go which routines didn't run, how often and why. It then decides what still matters: it does it now, leaves it, or tells you. A few minutes' delay skips nothing.

With the [small model MOSS brings](/docs/setup/#the-small-model-moss-brings) your routines can go on without internet: in MOSS's **Settings**, **Models**, **Routines with no internet**, choose **Run on the local model**.

## Its approval level

A routine can only lower its environment’s [approval level](/docs/approvals/). On a **Fully automatic** environment, put `level: ask-risky` in the routine file to run it at **Ask if risky**. A routine cannot raise the level. Older choices are read as **Ask if risky**.
