# Permission cards

*Read this before you touch approval levels, a card, who may answer it, or a saved rule.*

Everything that needs the person's yes goes through one place, the approval broker. It answers at once when the level, a saved rule or the safety reviewer allows. Otherwise it shows a card and waits for the first answer from any of the person's devices.

## Where things are

| Part | Where |
|---|---|
| The rules, each numbered and explained | `packages/core/src/contracts/approval-broker.ts` |
| The broker | `packages/core/src/approvals/broker.ts` |
| What a card is, its hash and what a signed answer covers | `packages/protocol/src/approvals.ts` |
| The words on a card | `approvals/card-words.ts`, `approvals/strings.ts` |
| Which window draws it | `surfaces/card-router.ts` |
| "Always" answers | `approvals/rule-store.ts` (`<home>/rules/saved-rules.json`) |
| What the person set for each tool | `approvals/tool-permissions.ts`, `approvals/tool-settings.ts` |
| Which apps a bot may use | `approvals/app-access.ts` |
| Unlocking a locked Mac: the card, and who needs none | `approvals/unlock-card.ts`, `approvals/screen-lock.ts`, `approvals/unlock-always.ts` |
| A question of macOS a bot needs answered | `approvals/question-card.ts`, `approvals/system-question.ts`, `approvals/unlock-always.ts` (`<home>/rules/question-always.json`) |
| Drawing a card so that no plugin can read or press it | `apps/desktop/src/main/sealed.ts`, `apps/moss/src/main/sealed.ts` |
| How a plugin styles and places one | [the SDK's cards page](../../packages/plugin-sdk/docs/cards.md) |

Paths without a folder are under `packages/core/src`.

## Approval levels

Bots use Ask if risky or Fully automatic. The bot service reads older values as Ask if risky without changing the environment record. Neither bot level uses a command sandbox. Only the person can approve a raise.

Coding sessions keep all five levels. From strictest to widest (`LEVELS`, `packages/protocol/src/common.ts`):

| Level | What runs without a card |
|---|---|
| `read-only` | Reading. Everything else is refused, saved rules included |
| `ask` | Reading |
| `ask-risky`, the default | Reading, and work held inside the sandbox. The safety reviewer judges the rest and asks when unsure. Deleting, buying and using the screen always ask |
| `accept-edits` | The same, and every edit and move of files |
| `automatic` | Everything, but the cards below |

Work that touches two environments is judged at the stricter of their levels.

## Always a card, at every level

- A sensitive change: a new device, a removed one, a higher level, another main environment.
- A plugin's OK, a sign-in link, the use of the person's own browser.
- A path the fence protects. Writing where a file would run later outside the sandbox (shell start files, login items) is refused without a card.
- An app a bot hasn't used before, until the person picks "Always allow".
- Unlocking a locked Mac, until the person picks "Always allow" on that bot's or session's card. It counts for that one alone; Settings only takes it away.
- A question of macOS that a bot needs answered, until the person picks "Always allow" on that bot's card. Bots only, a coding session never. It counts for that one alone; Settings only takes it away.

These offer no saved "always", except the app's, the unlocking's and the question's.

## A question of macOS

"“claude” is an app downloaded from the Internet. Are you sure you want to open it?", "“X” would like to access the camera." A bot reads it, calls `cua.systemQuestion(...)` with the button it needs and why, and goes on. Nothing is pressed by that.

- **The card** says which bot, why in its own words, and apart from that what macOS asks with its buttons as macOS names them. They stand together, none of them drawn as the one to press; "Always allow" and "Not now" are MOSS's own, quiet, and a little apart. A tap presses that button once. "Not now" holds for that question until the person writes to the bot again.
- **A routine's run, a copy at a task, a turn the bot began by itself** bring it too. The card stands in the bot's own conversation, names the routine or the task and has the same answers, "Always allow" too. It outlives the run: pressed later, it goes through the same looks, and the bot's conversation hears what became of it. One card for one question of a bot: a later run that meets the same question is told that the person has it. The Unlock card does the same, for as long as the screen is locked; its "Not now" holds for such work until the person writes or the screen was open once. These two are the only cards such a turn shows (`evenUnasked` in `approvals/broker.ts`; why it shows no other: `bots/unasked.ts`).
- **Before the press** OpenSky's driver, which runs in MOSS Screen, looks again: the same window, program, words and buttons, with nothing over the button. Otherwise nothing is pressed and a card says so.
- **"Always allow"** is for that one bot, its routines and copies included. It answers no question: the card is back without it, for the present one. From then on the bot chooses the button itself, with the same look and the same one press. In a turn a message from outside began, in which the person said nothing, the card comes all the same.
- **Never**, with "Always allow" either: a question with something to type in, one for Touch ID, MOSS's own permissions, and anything a coding session wants. Those keep OpenSky's refusal.
- **The transcript** has it in words: what macOS asked and which button.

**What macOS keeps for the person at the Mac.** Apple publishes no list of the questions that take no press from a program. What its documents say:

- Apps the person allowed under Accessibility may press for them ([WWDC 2019, session 701](https://developer.apple.com/videos/play/wwdc2019/701/)). MOSS Screen is one. Some authorization dialogs find such presses out and refuse them ([WWDC 2018, session 702](https://developer.apple.com/videos/play/wwdc2018/702/)); which ones isn't said.
- Accessibility, Screen Recording, Input Monitoring and Full Disk Access are switched on in System Settings. Their questions only lead there ([Apple Platform Security](https://support.apple.com/guide/security/secddd1d86a6/web), [screen recording](https://support.apple.com/guide/mac-help/mchld6aa7d23/mac)).
- An app macOS couldn't check opens only with "Open Anyway" under Privacy & Security, in System Settings ([Apple Support](https://support.apple.com/en-us/102445)). Its question has "Done" and "Move to Trash".
- System and kernel extensions need an administrator ([deployment guide](https://support.apple.com/guide/deployment/depa5fb8376f/web)).

Any other question is pressed once. If it still stands, a card says "macOS wants this pressed at the Mac itself", and nothing else is tried. On GitHub's Macs (macOS 15 and 26) the contacts question took "Allow" and "Don't Allow", and the one about an unchecked download "Done" (OpenSky's `scripts/crash-alert/run.mjs`). "Open" on a checked download isn't shown yet.

## What each tool may do

Every tool of a plugin or a connector can be set to Always allow, Ask or Always block (`tool.permissions`, `tool.setPermission`; stored in `settings.mcp.toolPermissions`, one store for all). Always block holds at every level, and whoever tried is told.

A **connector** is a service MOSS reaches over MCP: a server at an address, one added from a link or a configuration, or an app of this Mac (`isConnectorServer`, `approvals/connector-tools.ts`). Its tools differ from those of a plugin that brings its own program:

- **Start values.** A tool its server marks `readOnlyHint: true` starts at Always allow, any other at Ask. Until the person sets a tool, it follows its mark, so a tool whose mark changes changes with it.
- **Ask is a card** at every level below `automatic`. The safety reviewer doesn't decide in its place (`asksPerson`, the broker). For a plugin's own tool, Ask leaves it to the level.
- **New.** A tool that appears after a connector's first listing is marked until the person sets something. What a connector first listed is kept per environment (`mcp.toolsListed`) and never synced.
- **No marks.** Many servers mark none of their tools. MOSS guesses nothing from a name: all of them start at Ask, the row says `unmarked`, and the page says why in one line, beside the choice for the whole group.
- **Two groups.** Each row carries `readOnly`, so a page draws "Read only" and "Can change things" without working anything out.

An agent changes these only with the person's yes on a card, whatever the value (`settings-list/tool-change.ts`): the default bot through `SettingsAction`, a coding session through its `Settings` tool.

## How an answer counts

- An answer comes from the engine's own frame in one of the desktop apps, or is signed by a device of the person's with its answer key. A phone always signs. The first answer wins.
- A signature covers the card's hash, so a card that says something else is refused. The hash is computed again from the card's content on every side; the vectors in `packages/protocol/generated/moss/fixtures` hold all of them to the same bytes.
- A plugin that places cards learns that one is waiting and where. It never gets the text, and it can't press the button.
- A card that comes from the person's own message waits as long as it takes. One from a turn they didn't start is denied after ten minutes. When the person interrupts, the step's cards go.

## What to watch for

- **Don't ask in a second place.** A new kind of question is a request to the broker, with an effect the level table knows (`levelDecision`).
- **A new sensitive change** needs its subject in `ChangeSubject` and its words. A call another environment may ask for needs the same card built on both sides, or it fails.
- **Card words are a contract between versions.** A card that binds a call between two environments is built by each of them. That is why those still say "Approve" where others say "Allow" (`BOUND_OPTIONS`): change the words only when no older MOSS is left.
- **Keep them short and readable:** what will happen, to what, for whom. Never raw JSON.
- The safety reviewer sees what the card shows and nothing more. With no model to ask, the person is asked.
- The broker's conformance suite runs against the real broker and the fake: `packages/core/src/contracts/conformance`.
