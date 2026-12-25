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
| Drawing a card so that no plugin can read or press it | `apps/desktop/src/main/sealed.ts`, `apps/moss/src/main/sealed.ts` |
| How a plugin styles and places one | [the SDK's cards page](../../packages/plugin-sdk/docs/cards.md) |

Paths without a folder are under `packages/core/src`.

## The five levels

Each environment has a level, and a coding session can have its own. From strictest to widest (`LEVELS`, `packages/protocol/src/common.ts`):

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

These offer no saved "always", except the app's.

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
