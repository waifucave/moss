// The cards Settings' own changes raise (a device added or removed, the main computer, a level, a plugin removed, a sign-out), placed
// over the page's body: a person confirms what they started where they started it, and Settings stays open while the card waits.
// What the card says is the core's: this page places its sealed frames (the title, the words, the buttons) and reads none of it.
// It places only what the person started (`personsCard`), also from a terminal or a phone while this page is open; an agent's or a bot's request is
// the window's or the island's, never this page's.
import { useState } from "react";
import type { CardMeta } from "@waifucave/moss-plugin-sdk";
import { Card as CardRoot, CardApprove, CardDeny, CardField, CardPage, useApprovals } from "@waifucave/moss-plugin-sdk/ui";
import { personsCard } from "@waifucave/moss-plugin-sdk/card-starter";
import { IconChevron } from "./icons";
import { S } from "./strings";

/** The sealed card and its frames (the SDK's). */
const Card = Object.assign(CardRoot, { Field: CardField, Approve: CardApprove, Deny: CardDeny, Page: CardPage });

/** Whether this page places the card: what the person started; a change says its subject. */
export function isOwnChange(c: Pick<CardMeta, "kind" | "origin" | "subject" | "session" | "bot" | "wantedByOther">): boolean {
  return personsCard(c) && (c.kind !== "change" || c.subject !== undefined);
}

/** What a plugin's card says once more in technical words: the core puts there only what its list above says plainly, so it is a press away. Its frame is
 *  there from the start (the card shows once every frame of it is ready), and a card with no such words has no press for them. */
function MoreWords() {
  const [open, setOpen] = useState(false);
  return (
    <div className="cl-settings__card-more">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{S.pluginOpen}<IconChevron /></button>
      <div data-open={open || undefined}><Card.Field name="detail" /></div>
    </div>
  );
}

/** One card. A card with boxes is its whole page from the start, and Review turns any other into it, here in its place: nothing opens a window. */
function OneCard({ c }: { c: CardMeta }) {
  const [whole, setWhole] = useState(c.boxes === true);
  if (whole) return <Card id={c.id} onReview={null}><div className="cl-settings__card cl-settings__card--whole" data-subject={c.subject ?? c.kind}><Card.Page /></div></Card>;
  return (
    <Card id={c.id} onReview={() => setWhole(true)}>
      {/* The shape of a session's permission card: the question on a strip of its own, what it is about under it, the answers at its foot. */}
      <div className="cl-settings__card" data-subject={c.subject ?? c.kind}>
        {/* The question is never cut: it takes the lines it needs (no `lines`). */}
        <div className="cl-settings__card-head"><Card.Field name="title" /></div>
        <div className="cl-settings__card-body">
          {/* A device's add card draws its rows with its words (one frame). Every other card's rows say which one it is about (the title never
              carries a name): a plugin's stand first in `source`, a device's in `detail`. */}
          {c.subject === "device-add" ? <Card.Field name="what" />
            : c.subject === "device-revoke" ? <><Card.Field name="detail" lines={8} /><Card.Field name="what" /></>
            : <><Card.Field name="source" lines={6} /><Card.Field name="what" />{c.kind === "plugin-ok" ? null : <Card.Field name="detail" lines={8} />}</>}
          {c.subject === "device-add" ? null : <Card.Field name="reason" lines={2} />}
          {c.kind === "plugin-ok" ? <MoreWords /> : null}
        </div>
        {/* No key presses an answer here: the app gives a key to an agent's request alone, and most of these can't be taken back. */}
        <div className="cl-settings__card-buttons">
          {[...c.options.filter((o) => o.kind === "deny"), ...c.options.filter((o) => o.kind !== "deny")].map((o) => (o.kind === "approve" ? <Card.Approve key={o.id} option={o.id} look="compact" /> : <Card.Deny key={o.id} option={o.id} look="compact" />))}
        </div>
      </div>
    </Card>
  );
}

/** `asked`: the card whose row behind the bell the person pressed. `only`: these cards, whenever they came (the window's, with no Settings open). `here`: those placed in
 *  this window; one placed in another window is asked there, and in one place. */
export function SettingsCards({ asked, only, here }: { asked?: string; only?: readonly string[]; here?: readonly string[] } = {}) {
  const { cards } = useApprovals();
  // A plugin or a sign-in that waited already when the person opened Settings doesn't cover it, unless they came for it: the window has it at its top, and the bell.
  const [openedAt] = useState(() => Date.now());
  const mine = only !== undefined ? cards.filter((c) => only.includes(c.id) && personsCard(c)) : cards.filter((c) => here?.includes(c.id) !== false && ((c.id === asked && personsCard(c)) || (isOwnChange(c) && (c.kind === "change" || c.issuedAt >= openedAt))));
  // One question at a time, so that its answers are always in sight: the newest, or the one the person came for once they have. The others keep their place and are
  // asked next.
  const [came, setCame] = useState({ card: asked, at: openedAt });
  if (came.card !== asked) setCame({ card: asked, at: Date.now() });
  if (mine.length === 0) return null;
  const since = (c: CardMeta) => (c.id === asked ? Math.max(c.issuedAt, came.at) : c.issuedAt);
  const front = mine.reduce((a, b) => (since(b) >= since(a) ? b : a)).id;
  return (
    <section className="cl-settings__cards" aria-label={S.cardsLabel} data-settings-cards>
      {mine.map((c) => (
        <div key={c.id} className="cl-settings__turn" hidden={c.id !== front}><OneCard c={c} /></div>
      ))}
    </section>
  );
}
