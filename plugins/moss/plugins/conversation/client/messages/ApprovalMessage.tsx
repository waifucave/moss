// An approval card. Its words are core data this plugin shows but cannot read (spec §5.5): the view
// places the core's sealed frames — every field a card may have and one button per option — and adds
// only its own words around them (the outcome). Nothing here may sit over a sealed frame or fade,
// filter or shrink it, or the core stops counting clicks on it; the stylesheet test holds that line.
// Each sealed part sits in an element of the view's own, which carries the layout; the parts get no
// classes. A field the card doesn't have draws nothing, and its holder collapses. A tool card reads as the
// island's does: the app's composed line and preview (`summary`, `preview`) and what "Always allow" would
// store, never the call's raw input (`detail`, the owner's rule: no card shows raw JSON); the other kinds
// place their own fields. A `change` card (the manager's start of an agent) says who and where in `source` and keeps the rest, as
// the core's own rows, in `detail`: that one field is placed behind the same control, bounded to a few lines (the frame offers
// the rest). No other kind places `detail`: a tool card's holds the call's raw input.
import type { CardFieldProps } from "@waifucave/moss-plugin-sdk";
import { Card as CardRoot, CardApprove, CardDeny, CardField } from "@waifucave/moss-plugin-sdk/ui";

/** The sealed card and its frames (the SDK's). */
const Card = Object.assign(CardRoot, { Field: CardField, Approve: CardApprove, Deny: CardDeny });

/** A sealed field's name. */
type SealedField = CardFieldProps["name"];
import { useId, useState, type ReactElement } from "react";
import type { MessageContext } from "../context";
import { IconCheck, IconClock, IconCross, IconDash, IconShield } from "../icons";
import { S } from "../strings";
import type { ApprovalItem, ApprovalOption } from "../types";

function outcome(item: ApprovalItem): { text: string; icon: ReactElement } {
  const on = item.answeredOn ? ` ${S.answeredOn(item.answeredOn)}` : "";
  switch (item.state) {
    case "approved":
      return { text: `${S.approvalApproved}${on}`, icon: <IconCheck /> };
    case "denied":
      return { text: `${S.approvalDenied}${on}`, icon: <IconCross /> };
    case "expired":
      return { text: S.approvalExpired, icon: <IconClock /> };
    case "cancelled":
      return { text: S.approvalCancelled, icon: <IconDash /> };
    case "withdrawn":
      return { text: item.withdrawnBy === "interrupt" ? S.approvalWithdrawnInterrupt : S.approvalWithdrawn, icon: <IconDash /> };
    case "pending":
      return { text: S.approvalPending, icon: <IconShield /> };
  }
}

function Slot({ name, lines }: { name: SealedField; lines?: number }) {
  return (
    <div className="cl-conv-approval__field" data-slot={name}>
      <Card.Field name={name} lines={lines} />
    </div>
  );
}

/** One sealed button per option: the deny options first, then an "always" approve, then the plain
 *  approve, so the one-time OK sits last, where the eye ends. With no options known, the first of
 *  each kind. */
function Buttons({ options, lead }: { options: readonly ApprovalOption[] | undefined; lead?: ReactElement | null }) {
  if (!options || options.length === 0) {
    return (
      <div className="cl-conv-approval__buttons">
        {lead}
        <span className="cl-conv-approval__button">
          <Card.Deny />
        </span>
        <span className="cl-conv-approval__button">
          <Card.Approve />
        </span>
      </div>
    );
  }
  const ordered = [
    ...options.filter((o) => o.kind === "deny"),
    ...options.filter((o) => o.kind === "approve" && o.remember === "always"),
    ...options.filter((o) => o.kind === "approve" && o.remember !== "always"),
  ];
  return (
    <div className="cl-conv-approval__buttons">
      {lead}
      {ordered.map((o) => (
        <span key={o.id} className="cl-conv-approval__button" data-kind={o.kind} data-always={o.remember === "always" || undefined}>
          {o.kind === "approve" ? <Card.Approve option={o.id} /> : <Card.Deny option={o.id} />}
        </span>
      ))}
    </div>
  );
}

/** A card the app says in a line and a preview of its own (each app's card-summary.ts): a bot's tool call, and a coding agent's
 *  (`agent-permission`, which has the same shape). Its fields sit behind one control. */
/** The most lines of a start card's `detail` shown at once. */
const DETAIL_LINES = 12;

const summarised = (kind: ApprovalItem["cardKind"]): boolean => (kind ?? "tool") === "tool" || kind === "agent-permission";

export function ApprovalMessage({ item }: { item: ApprovalItem; ctx: MessageContext }) {
  const [all, setAll] = useState(false);
  const moreId = useId();
  if (item.state !== "pending") {
    const { text, icon } = outcome(item);
    return (
      <section className="cl-conv-approval" data-kind="approval" data-state={item.state}>
        {/* The outcome is the conversation's own words, so it stands outside the sealed card: an answered card is no
            longer pending, and the app draws no frame for it (its title shows only while the core still knows it). */}
        <div className="cl-conv-approval__resolved">
          <span className="cl-conv-approval__outcome">
            {icon}
            {text}
          </span>
          <Card id={item.cardId}>
            <div className="cl-conv-approval__resolved-title">
              <Card.Field name="title" lines={1} />
            </div>
          </Card>
        </div>
      </section>
    );
  }
  const tool = summarised(item.cardKind);
  // The core's rows for a start card's rest, one press away (never a tool call's input).
  const withDetail = item.cardKind === "change";
  return (
    <section
      className="cl-conv-approval"
      data-kind="approval"
      data-card={item.cardKind ?? "tool"}
      data-state="pending"
      aria-label={S.approvalPending}
    >
      <Card id={item.cardId}>
        <div className="cl-conv-approval__card">
          {/* The card's words scroll in their own box when the card is capped; the buttons below stay at its foot. */}
          <div className="cl-conv-approval__body">
          <div className="cl-conv-approval__head">
            <IconShield />
            <div className="cl-conv-approval__title">
              <Card.Field name="title" />
            </div>
          </div>
          {tool ? (
            <>
              <Slot name="summary" />
              <Slot name="preview" />
              {/* The rest of what the card holds, one press away (never the call's raw input: that stays in the app's own card). */}
              {all ? (
                <div className="cl-conv-approval__more" id={moreId}>
                  <Slot name="source" />
                  <Slot name="what" />
                  <Slot name="paths" />
                  <Slot name="command" />
                </div>
              ) : null}
            </>
          ) : (
            <>
              <Slot name="source" />
              <Slot name="what" />
              <Slot name="host" />
              <Slot name="command" />
              <Slot name="paths" />
              {withDetail && all ? (
                <div className="cl-conv-approval__more" id={moreId}>
                  <Slot name="detail" lines={DETAIL_LINES} />
                </div>
              ) : null}
            </>
          )}
          <div className="cl-conv-approval__facts">
            <Slot name="computer" />
            <Slot name="risk" />
          </div>
          <Slot name="reason" />
          <Slot name="always" />
          <Slot name="expires" />
          </div>
          <Buttons
            options={item.options}
            lead={tool || withDetail ? (
              // On the buttons' own row, at its start: the card stays as tall as it was.
              <button type="button" className="cl-conv-link-button cl-conv-approval__show-all" aria-expanded={all} aria-controls={all ? moreId : undefined} onClick={() => setAll((v) => !v)}>
                {all ? S.showLess : S.approvalShowAll}
              </button>
            ) : null}
          />
        </div>
      </Card>
    </section>
  );
}
