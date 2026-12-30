// An approval card. Its words are core data this plugin shows but cannot read (spec §5.5): the view
// places the core's sealed frames — every field a card may have and one button per option — and adds
// only its own words around them (the outcome). Nothing here may sit over a sealed frame or fade,
// filter or shrink it, or the core stops counting clicks on it; the stylesheet test holds that line.
// Each sealed part sits in an element of the view's own, which carries the layout; the parts get no
// classes. A field the card doesn't have draws nothing, and its holder collapses. A tool card reads as
// the app's own does: the app's composed line and preview (`summary`, `preview`) and what "Always allow" would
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
import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import type { MessageContext } from "../context";
import { IconCheck, IconChevron, IconClock, IconCross, IconDash, IconShield } from "../icons";
import { S } from "../strings";
import { useWholeCard } from "../card-whole";
import { CardAnswers } from "./CardAnswers";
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

function Slot({ name, lines, onCut }: { name: SealedField; lines?: number; onCut?: (cut: boolean) => void }) {
  return (
    <div className="cl-conv-approval__field" data-slot={name}>
      <Card.Field name={name} lines={lines} {...(onCut ? { onCut } : {})} />
    </div>
  );
}

/** One sealed button per option: the deny options first, then an "always" approve, then the plain
 *  approve, so the one-time OK sits last, where the eye ends. With no options known, the first of
 *  each kind. */
function Buttons({ options, lead, asGiven }: { options: readonly ApprovalOption[] | undefined; lead?: ReactElement | null; /** The engine's own order. */ asGiven?: boolean }) {
  if (!options || options.length === 0) {
    return (
      <div className="cl-conv-approval__buttons">
        {lead}
        <span className="cl-conv-approval__answers">
          <span className="cl-conv-approval__button" data-kind="deny">
            <Card.Deny />
          </span>
          <span className="cl-conv-approval__button" data-kind="approve">
            <Card.Approve />
          </span>
        </span>
      </div>
    );
  }
  const ordered = asGiven ? options : [
    ...options.filter((o) => o.kind === "deny"),
    ...options.filter((o) => o.kind === "approve" && o.remember === "always"),
    ...options.filter((o) => o.kind === "approve" && o.remember !== "always"),
  ];
  return (
    <div className="cl-conv-approval__buttons">
      {lead}
      {/* The answers stay together: in a narrow card the whole row of them goes under what shows the rest. */}
      <span className="cl-conv-approval__answers">
        {ordered.map((o) => (
          <span key={o.id} className="cl-conv-approval__button" data-kind={o.kind} data-always={o.remember === "always" || undefined}>
            {o.kind === "approve" ? <Card.Approve option={o.id} /> : <Card.Deny option={o.id} />}
          </span>
        ))}
      </span>
    </div>
  );
}

/** A card the app says in a line and a preview of its own (each app's card-summary.ts): a bot's tool call, and a coding agent's
 *  (`agent-permission`, which has the same shape). Its fields sit behind one control. */
/** The most lines of a tool card's reason shown at once: it gives way before what is run does. The whole of it is one press away. */
const REASON_LINES = 3;
/** A folded card's subject: one line in its frame (a command, the start of a change). */
const SUBJECT_LINES = 2;
/** The most lines of a start card's `detail` shown at once. */
const DETAIL_LINES = 12;

const summarised = (kind: ApprovalItem["cardKind"]): boolean => (kind ?? "tool") === "tool" || kind === "agent-permission";

/** Before the answers: the environment that takes them can't be reached now. */
function Away({ item }: { item: ApprovalItem }) {
  return item.away === undefined ? null : <p className="cl-conv-approval__away" role="status">{S.approvalAway(item.away)}</p>;
}

export function ApprovalMessage({ item, ctx }: { item: ApprovalItem; ctx: MessageContext }) {
  const [all, setAll] = useState(false);
  // Something of what is approved is not in sight: the reason is cut, the preview is shortened, or part of the command or of a warning lies outside the
  // words' box (a low window, or the words above it). Only then "Show everything" stands beside the buttons.
  const [cutReason, setCutReason] = useState(false);
  const [cutPreview, setCutPreview] = useState(false);
  const [outside, setOutside] = useState(false);
  const cut = cutReason || cutPreview || outside;
  const whole = useWholeCard(item.cardId, item.state === "pending");
  const arriving = whole.arriving ? { "data-arriving": "", "aria-busy": true, style: { height: whole.room } } as const : {};
  const moreId = useId();
  // The same container rules that show the open button decide when the sealed title gets one line.
  const openRef = useRef<HTMLButtonElement>(null);
  const [folded, setFolded] = useState(false);
  // A capped card's words scroll in their own box; while more of them lie above or below the box, it says so (`data-more`), and the
  // stylesheet fades that edge. A card whose words fit never has the mark.
  // The box itself, not a ref: the card is drawn once the list of waiting cards is read, which can be after this first stands, and it is watched from
  // then on.
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = body;
    if (!el) return;
    // A capped card's words end on a whole field, never through the middle of a line: the box takes the height its room gives it, then is cut back
    // to the foot of the last field that fits whole (the first field is always shown; a box that would hold under two lines is left as it is).
    const snap = () => {
      el.style.maxHeight = "";
      const room = el.clientHeight;
      const over = el.scrollHeight > room + 1;
      // Where not everything has room, what is run comes first, then a warning, then the rest (the stylesheet's order): nobody answers without having
      // seen what about. The sum of the heights is the same in either order, so this never goes back and forth.
      el.toggleAttribute("data-tight", over);
      if (!over) return;
      const top = el.getBoundingClientRect().top;
      const lh = (Number.parseFloat(getComputedStyle(el).fontSize) || 14) * 1.38;
      let end = 0;
      let first = true;
      for (const r of Array.from(el.children, (child) => child.getBoundingClientRect()).sort((a, b) => a.top - b.top)) {
        if (r.height === 0) continue;
        const bottom = r.bottom - top + el.scrollTop;
        if (first) { end = Math.min(bottom, room); first = false; continue; }
        if (bottom > room + 0.5) break;
        end = bottom;
      }
      const border = el.offsetHeight - el.clientHeight;
      if (end >= 2 * lh && end < room - 0.5) el.style.maxHeight = `${Math.ceil(end) + border}px`;
    };
    const update = () => {
      const above = el.scrollTop > 1;
      const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      const more = above && below ? "both" : below ? "below" : above ? "above" : "";
      if (more === "") el.removeAttribute("data-more");
      else el.setAttribute("data-more", more);
      // As the box stands before anyone scrolls it, so the link doesn't come and go under the pointer. The link takes room itself: it goes again only
      // once all of it fits with the link there, so the two never take turns.
      const from = el.getBoundingClientRect().top + el.clientTop - el.scrollTop;
      setOutside(Array.from(el.querySelectorAll(':scope > :is([data-slot="preview"], [data-slot="risk"])'), (slot) => slot.getBoundingClientRect())
        .some((r) => r.height > 0 && (r.top - from < -1 || r.bottom - from > el.clientHeight + 1)));
    };
    snap();
    update();
    el.addEventListener("scroll", update, { passive: true });
    let watcher: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      // The box itself (a window resize) and what is in it (a sealed frame sizing itself as it loads).
      const open = openRef.current;
      watcher = new ResizeObserver(() => {
        snap();
        update();
        if (open) setFolded(open.offsetHeight > 0);
      });
      watcher.observe(el);
      if (open) watcher.observe(open);
      for (const child of Array.from(el.children)) watcher.observe(child);
    }
    return () => {
      el.removeEventListener("scroll", update);
      watcher?.disconnect();
    };
  }, [body, all, item.state]);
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
  // Whether an app may be used: the app's icon, the question and its note in one sealed frame, "Always allow", and the other answers one press away.
  if (item.access) {
    const options = item.options ?? [];
    return (
      <section className="cl-conv-approval" data-kind="approval" data-card={item.cardKind ?? "tool"} data-access={item.access} data-state="pending" aria-label={S.approvalPending} ref={whole.section} {...arriving}>
        {whole.hold(<Card id={item.cardId}>
          <div className="cl-conv-approval__card">
            <div className="cl-conv-approval__head">
              <div className="cl-conv-approval__title">
                <Card.Field name={folded ? "title" : "summary"} lines={folded ? 1 : undefined} />
              </div>
            </div>
            <Away item={item} />
            <Buttons
              asGiven
              options={options.filter((o) => !o.more)}
              lead={<>
                <button ref={openRef} type="button" className="cl-conv-link-button cl-conv-approval__open" data-open-card>
                  {S.approvalOpen}
                </button>
                {options.some((o) => o.more) ? (
                  <button type="button" className="cl-conv-link-button cl-conv-approval__show-all" aria-expanded={all} aria-controls={all ? moreId : undefined} onClick={() => setAll((v) => !v)}>
                    {S.approvalMoreOptions}
                    <span className="cl-conv-chevron" aria-hidden="true"><IconChevron /></span>
                  </button>
                ) : null}
              </>}
            />
            {all ? <div id={moreId}><Buttons asGiven options={options.filter((o) => o.more)} /></div> : null}
          </div>
        </Card>)}
      </section>
    );
  }
  const tool = summarised(item.cardKind);
  // The core's rows for a start card's rest, one press away (never a tool call's input). The no-internet card and a connector's sign-in
  // have none: they are whole as they are.
  const withDetail = item.cardKind === "change" && item.subject !== "local-model" && item.subject !== "default-model" && item.subject !== "connector-sign-in";
  return (
    <section
      className="cl-conv-approval"
      data-kind="approval"
      data-card={item.cardKind ?? "tool"}
      data-state="pending"
      aria-label={S.approvalPending}
      ref={whole.section}
      {...arriving}
    >
      {whole.hold(<Card id={item.cardId}>
        <div className="cl-conv-approval__card">
          {/* A capped card is its title row, its words (the only part that scrolls) and its buttons, so the title and the buttons stay in view. */}
          <div className="cl-conv-approval__head">
            <IconShield />
            <div className="cl-conv-approval__title">
              {/* A tool card asks one question, which says who, what and where; folded it is the same question on one line. */}
              <Card.Field name={tool ? "summary" : "title"} lines={folded ? 1 : undefined} />
            </div>
          </div>
          {/* Folded with its answers still in sight, a card shows the start of what they are about. */}
          {folded ? (
            <div className="cl-conv-approval__subject">
              {tool ? <Card.Field name="preview" lines={SUBJECT_LINES} /> : <Card.Field name={item.cardKind === "elicitation" ? "host" : "what"} lines={SUBJECT_LINES} />}
            </div>
          ) : null}
          <div className="cl-conv-approval__body" ref={setBody}>
          {tool ? (
            <>
              {/* What the agent says the step is for, in its own words; why it is asked, and a warning where the card has one, stand over what is run:
                  neither is ever behind the control. What "Always allow" would keep is said on its own row of the menu. */}
              <Slot name="step" lines={2} />
              <Slot name="reason" lines={all ? undefined : REASON_LINES} onCut={setCutReason} />
              <Slot name="risk" />
              <Slot name="preview" onCut={setCutPreview} />
              {/* A card that is denied when nobody answers says when; that it waits, the card itself says. */}
              {item.expiresAt !== undefined ? <Slot name="expires" /> : null}
              {/* The rest of what the card holds, one press away (never the call's raw input: that stays in the app's own card). */}
              {all ? (
                <div className="cl-conv-approval__more" id={moreId}>
                  <Slot name="source" />
                  <Slot name="what" />
                  <Slot name="host" />
                  <Slot name="paths" />
                  <Slot name="command" />
                  <Slot name="computer" />
                  {item.expiresAt === undefined ? <Slot name="expires" /> : null}
                </div>
              ) : null}
            </>
          ) : (
            <>
              <Slot name="source" />
              <Slot name="what" />
              <Slot name="host" />
              <Slot name="reason" />
              <Slot name="command" />
              <Slot name="paths" />
              {withDetail && all ? (
                <div className="cl-conv-approval__more" id={moreId}>
                  <Slot name="detail" lines={DETAIL_LINES} />
                </div>
              ) : null}
              <div className="cl-conv-approval__facts">
                <Slot name="computer" />
                <Slot name="risk" />
              </div>
              <Slot name="always" />
              <Slot name="expires" />
            </>
          )}
          </div>
          <Away item={item} />
          {tool ? (
            <CardAnswers item={item} session={ctx.session} first={ctx.keyCard === item.cardId} folded={folded} more={!all && !cut} onMore={() => setAll(true)} lead={<>
              <button ref={openRef} type="button" className="cl-conv-link-button cl-conv-approval__open" data-open-card>
                {S.approvalOpen}
              </button>
              {(tool && (all || cut)) || withDetail ? (
                <button type="button" className="cl-conv-link-button cl-conv-approval__show-all" aria-expanded={all} aria-controls={all ? moreId : undefined} {...(all ? {} : { "aria-label": S.approvalShowAll, title: S.approvalShowAll })} onClick={() => setAll((v) => !v)}>
                  {all ? S.showLess : S.approvalShowAllShort}
                </button>
              ) : null}
            </>} />
          ) : (
            <Buttons options={item.options} lead={<>
              <button ref={openRef} type="button" className="cl-conv-link-button cl-conv-approval__open" data-open-card>
                {S.approvalOpen}
              </button>
              {(tool && (all || cut)) || withDetail ? (
                <button type="button" className="cl-conv-link-button cl-conv-approval__show-all" aria-expanded={all} aria-controls={all ? moreId : undefined} {...(all ? {} : { "aria-label": S.approvalShowAll, title: S.approvalShowAll })} onClick={() => setAll((v) => !v)}>
                  {all ? S.showLess : S.approvalShowAllShort}
                </button>
              ) : null}
            </>} />
          )}
        </div>
      </Card>)}
    </section>
  );
}
