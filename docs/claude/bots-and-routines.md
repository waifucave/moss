# Bots and routines

*Read this before you touch a bot, its memory, its conversation, its side threads, or a routine.*

A bot is the engine's own data, not a plugin. It has one conversation that never ends, instructions, a memory it writes itself, and a face made from its name. Only MOSS shows bots; MOSS Code has none. All bots have the same tools. The one difference is that the default bot, MOSS (its id is still `alpha`), may change settings.

## Where things are

| Part | Where |
|---|---|
| A bot's record and its files | `packages/core/src/bots/records.ts` (the header lists every path and who may write it), `bots/paths.ts` |
| The service that keeps every bot running | `bots/service.ts` |
| The turns: one kept runtime per conversation | `runtime-sdk/turn-loop/driver.ts` |
| The system prompt | `runtime-sdk/turn-loop/prompt.ts`, with the memory part from `bots/prompt.ts` |
| Tools: messages, listing agents, making and editing a bot | `bots/tools.ts`, `bots/records-tools.ts`, `bots/edit-bot.ts` |
| Sessions on disk | `sessions/durable-host.ts`, `sessions/event-log.ts` |
| When a conversation is compacted | `sessions/compaction.ts` |
| Routines | `routines/`, with `engine.ts` in the middle |
| MOSS Code's routines | `code-routines/service.ts` (the same engine over other files) |

Paths without a folder are under `packages/core/src`.

On disk, under the home: `bots/<bot>/` (`bot.json`, `instructions/instructions.md`, `memory/`, `agents/`), `transcripts/<bot>/`, `scratch/<bot>/` for its working files, `routines/<bot>/<name>.md`. A `/` in a bot's id is written `--`.

## How it works

- **The log is the truth.** A session is an append-only file of events. A record is written before the state it changes, so a restart finds everything again. A turn that was running is recorded as interrupted, and what was waiting runs next.
- **A bot's conversation never fails.** A failed turn is recorded with its reason, and the next message goes on.
- **The person interrupts, others join in.** A message from the person stops the step at once. One from another bot, an agent or a routine folds into the running turn.
- **The engine owns the system prompt.** A bot changes only its own instructions. The prompt is rebuilt at the first turn, after each compaction and when the model's cache has run out, not at every turn.
- **A bot's chat releases its runtime after 15 idle minutes.** The clock starts when the last turn, background task, routine copy or compaction ends. The next message resumes the saved conversation with the same prompt while its cache lives. Changes that would reopen a running chat, such as edited instructions or read rules, still apply at once. The local model keeps its conversation in memory and stays open.
- **Memory is a folder**, `home/memory/` to the bot. It reads and writes it with its ordinary file tools; there is no memory tool. `MEMORY.md` is the index that goes into the prompt. No other bot's session reaches it.
- **Bots run on the main environment.** The others keep copies of their records, memories and conversations, and take over when the main is off ([devices-and-environments.md](devices-and-environments.md)). A bot moves between turns, never in the middle of one.
- **A question doesn't block a bot.** The card stays open, also across a restart, and the answer reaches the bot as a message. A coding agent does wait for its answer.
- **The pause switch** holds everything the bots do: new turns, routines, the next tool call, their agents. A running call goes on to its end, except a computer use call, which ends at once wherever it runs; the bot reads that it was paused once it is let go again (`turn-loop/held-acts.ts`). The person's own coding sessions go on.

## Routines

The engine wakes no bot by a schedule of its own (the owner, 2026-12-29). A new bot begins once (`bots/own-work.ts`); after that it wakes for messages, for what it started and for its routines, which it sets itself: its instructions say so (`ROUTINES_LINE` in `turn-loop/prompt.ts`).

A routine is a Markdown file: its triggers and settings in the frontmatter, its instructions in the body. The environment that holds the file runs it, and a change to the file counts at once.

- A run works in a **side thread**: a session of its own, with the bot's instructions and memory. Its result goes to the bot, which writes it up for the person in its own words.
- The optional `timeZone` and `deviceTimeZone` strings in settings.json are IANA names and sync independently. The first is a pin, removed by choosing Automatic. The second follows the last device used for input. Until either is available, the previous local clock applies. A file with its own `timezone` keeps it.
- Changing zones re-arms existing cron schedules at the same local hour. An interval keeps its duration and a one-time reminder stored as a UTC instant keeps that instant. No routine file needs rewriting. The optional `cronSlots` map in scheduler state records the schedule, zone and local date and time already accounted for as a UTC-encoded wall-clock value. A move west skips those slots, and a move east reports any newly missed slots for the day.
- Bots skip runs missed while the engine or environment was off. Once the bot can work again, it gets one notification listing the skipped runs and decides what still matters. A delay of up to five minutes counts as on time.
- A deliberate pause is silent. On resume, repeating schedules keep their original timing. A one-time reminder whose time passed during the pause stays listed for rescheduling.
- MOSS Code routines follow the file's `missed` setting for downtime. The default is `run-once`, with `skip` available.
- A routine can have an approval level of its own. One above its environment's level waits for the person's OK, and one that a routine makes never gets more than that routine has.
- A plugin's trigger looks by itself, without a model: a page (`trigger-page`), a Slack message and a mail (in `slack` and `google`, over the SDK's `message-watch`). It starts a run only for what is new. Where the person added their Slack app's key, Slack tells MOSS itself (`slack/src/line.ts`, Socket Mode): its events are hints alone, each message is read again with the person's own sign-in, one of the person's environments holds the connection for all (`share.ts`), and the look stays as the way without it.
- A webhook trigger comes in through `services/forwarder`. Its key stays in the secret store and never reaches the model.

## A task for a copy of the bot

`Fork` (`bots/fork-tool.ts`, `BotService.fork`) opens a side thread with `backend: "fork"` that begins as a copy of the conversation, by the routines' own way (`turn-loop/copied-chat.ts`).

- **Where it is cut.** The runtime keeps a step's answers only when all its calls are over. The copy waits for that (`CopyPoint`) and is cut after the step with the call (`agents/saved-fork.ts`), so its first request is the conversation's next one. `fork.e2e.test.ts` compares the two.
- **Its end is told once**, by one delivery id (`#oweFork` in `sessions/durable-host.ts`), whether it was done, stopped, failed or cut off.
- **Refuse, don't remove.** What a copy may not do is refused when it is called. A tool missing from its list would empty the cache.

## What to watch for

- **A change to a bot's stored files or prompt touches every existing bot.** Read what is there in the old form too; the one-time moves are in `bots/move.ts` and `bots/default-bot-refresh.ts`.
- **Who may write what is a rule, not a habit.** The core reads files a bot can write (its `MEMORY.md`, its instructions) as plain files of its own folder only, never through a link, and with a size limit.
- **How long a chat stays cached is its model's own time** (`sessions/cache-life.ts`, from the SDK catalog's `promptCache`): an hour on Claude, which a bot's chat asks for; thirty minutes on GPT; what the maker states elsewhere. A chat over 100,000 tokens is shortened just before that time is up, and on no clock where the maker states none. Coding sessions and subagents keep the maker's default. A copy of a chat asks for the chat's own time (`botChatCacheLife`).
- **What a bot is told is general:** one thought, no recipe, no worked case, no order of steps, and each thing once (rows in `test/runtime-sdk/turn-loop/units.test.ts` read the whole built text). That it sees a task through stands in `THROUGH_LINE` alone.
- Prompt text costs every turn, and changing it empties the model's cache. Keep it short.
- A bot's settings page, the settings list and `EditBot` show the same fields under the same ids (`settings-list/`). Add a field once, there.
- Timers use the injected clock (`contracts/clock.ts`), so tests don't wait.
- Tests sit beside the code: `bots/tests/`, `routines/tests/`, `sessions/tests/`.
