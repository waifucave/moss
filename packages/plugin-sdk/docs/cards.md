# Cards: styling and placing approval cards

An approval card asks the user to say yes or no to something an agent wants to do. The core hands a card to the app as **sealed** fields (the words) and
**sealed** Approve and Deny buttons. A plugin can style a card and place it, and it never sees a word of it. That is the whole security boundary: the
user decides by what the sealed frames say, and only a press the app saw itself, on a button that is visible and uncovered, is an answer.

## What a plugin can do

| You want | You do | You need |
|---|---|---|
| Give the cards your look | put `card.*` tokens in a theme the user picks | nothing: a theme is data |
| Put a card of your own tools where your page wants it | place it with `<Card>` from `@waifucave/moss-plugin-sdk/ui` | `approvals` in the manifest's `capabilities` |
| Know which cards wait (ids, places, options, never text) | `useApprovals()`, or `api.approvals.pending()` / `api.approvals.watch(fn)` in a component | `approvals` |
| Know about, and place, every card (a plugin's OK, a change from Settings, any bot's), not only your own tools' | the same calls | `approvals` and `approvals.all` (its OK card says it shows all the user's cards) |
| Send text it chooses as the user (to any bot, session or `pill.target`) on any real click or key press in its window, or once within 30 s after a press it held and released there (hold-to-talk) | `useUserSend()` | `user.send` (its OK card says so; a warning) |
| Draw the pending cards in a surface of your own while MOSS's window is not in front | `window.cards: true` on your `app.surface` entry | `approvals` and `approvals.all` |

### 1. Styling: the `card.*` tokens

A card wears the `card.*` tokens of the part that shows it, and a theme the user picked sets them. The names are these (all in the theme schema, with
defaults for both appearances):

`card.background`, `card.text`, `card.muted`, `card.rim`, `card.radius`, `card.padding`, `card.approve.background`, `card.approve.text`,
`card.deny.background`, `card.deny.text`, `card.button.radius`, `card.font.family`, `card.font.size`.

Sealed frames take only these names: any other token is ignored, so a theme cannot restyle the words into something unreadable by another route.

The island and the pill (the app's own surfaces) wear the app's `island.*` and `pill.*` tokens. A card shown there looks like the app's.

### 2. Placing: the card kit

```tsx
import { Card, useApprovals } from "@waifucave/moss-plugin-sdk/ui";

export function SideCard() {
  const { cards } = useApprovals();            // the pending cards your own tools' calls raised, as ids and places
  const mine = cards.find((c) => c.kind === "tool");
  if (mine === undefined) return null;
  return (
    <Card id={mine.id}>
      <Card.Field name="summary" />            {/* the one sealed line: what is being asked */}
      <Card.Approve />                         {/* the first approve option, its own sealed label */}
      <Card.Deny />
    </Card>
  );
}
```

Declare it in a spot your plugin fills (a page, a side area), and give the plugin `"capabilities": ["approvals"]`. The elements:

- `<Card id>` holds the frames and takes `tokens` (`card.*` only) and a `className` for the layout of the holder.
- `<Card.Field name>` is one sealed field. A field the card does not have draws nothing and takes no room.
- `<Card.Approve>` and `<Card.Deny>` are sealed buttons: `option` picks one by id (an "always" option, say), and `look` may be `label`, or a glyph
  (`check` on an approve, `cross` on a deny).

You place frames and size the boxes around them; you cannot read, change, screenshot or script what is inside.

### Whose cards you hear and place

With `approvals` alone, a plugin hears and places only the cards **a call to one of its own tools raised**, in any session or bot's turn. The core sends
`card_pending` to your plugin only for those, `card.pending` lists only those, and the app refuses to place a frame of any other card: one a core tool
raised, another plugin's, a plugin's OK or a change from Settings. With `approvals.all` as well, it hears and places every card.

## When an answer counts

A press is taken only if the app saw it: a real pointer or key press, while the whole button is on screen, at 24 by 24 CSS pixels or more, and
nothing covers it. So:

- No `filter`, no `opacity` below 1, and no `transform` other than a move or an enlargement on a frame or anything around it. A frame so styled counts as
  hidden, and a press on it is not an answer.
- No rotation, and nothing placed over the button.
- A page that is not showing (another tab, a collapsed column) reports its frames hidden. Put the card where the user sees it.
- A press while the app is acting for the user (Computer Use) does not count, and nor does a second press.

## The 2-second fallback

If, within 2 seconds of a card's being raised, no plugin shows both an Approve and a Deny button visibly, the app draws its own small card window with
the same sealed words, so a plugin that hides, covers or forgets a card cannot leave the user unable to answer, or an agent stuck. The fallback is
per card. It is the app's, and a plugin cannot style or suppress it.

## Which cards you can place

| Card | Where it can be placed |
|---|---|
| A call to one of your own tools | a part of yours, with `approvals` |
| Any other: another tool's call, an agent's permission, a plugin's OK, a change from Settings, a confirm | a part of yours, with `approvals` and `approvals.all` |

MOSS Code's own conversation, the island, the pill and the fallback show cards too.

## Questions are not cards

A question an agent asks (`AskUserQuestion`) is an ordinary cell in the conversation, with its own words, readable like any message by a plugin that can
read the conversation. Only approvals, the things the user must decide with a sealed answer, are cards. Style a question the way you style a message.
