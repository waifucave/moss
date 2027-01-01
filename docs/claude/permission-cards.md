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

These offer no saved "always", except the app's and the unlocking's.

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
