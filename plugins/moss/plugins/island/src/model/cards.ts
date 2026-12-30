// What a card asks, as the island draws it.
//
// The one change from the Swift island: in MOSS an approval is SEALED (spec §5.5). The island hears a
// pending card's id and its computer, never its text, and places the core's sealed parts — the fields
// and the approve and deny buttons — wherever its layout wants them. So an approval or a link request
// carries no words here: the words arrive inside sealed frames (`SealedCardKit`). A question is not a
// security boundary (`AskUserQuestion`, spec §5.5), so its text and options are the island's to show.

import { t } from "../strings";

export type CardKind = "approval" | "link" | "question";

/** Optional face trait pins from the bot's record. */
export interface CardFacePins {
  shape?: string;
  color?: string;
  eyes?: string;
  material?: string; temper?: string;
}

/** The bot (or agent) a card belongs to, when the island knows it. */
export interface CardSource {
  id: string;
  name: string;
  face?: CardFacePins;
}

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface Question {
  question: string;
  /** A short tag for the question, shown in its header. */
  header?: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

interface CardBase {
  /** The card's id: what the core and the sealed parts know it by. */
  id: string;
  source?: CardSource;
  /** The computer the request runs on (what `approvals.watch` tells a plugin besides the id). */
  computer?: string;
  /** The environment that takes its answer, while it can't be reached from here. */
  away?: string;
  /** Epoch ms. */
  issuedAt?: number;
}

export interface ApprovalCard extends CardBase {
  kind: "approval";
  /** It asks whether an app, or the mouse and keyboard, may be used: the small card, its other answers behind "More options". */
  access?: "app" | "foreground";
  /** A tool call (not a plugin's OK or a provider's): the app says it in a line and a preview, which the card places. */
  tool?: boolean;
  /** A coding agent's card: the agent's session, which the card can open. */
  session?: string;
  /** Its question is the sealed title, its sentence goes under it, and its answers are said in words (the no-internet card). */
  titled?: true;
  /** Its answers' ids and kinds; absent, one approve and one deny. */
  options?: readonly CardOptionMeta[];
}

/** A link to open (lane B's `elicitation` card kind). */
export interface LinkCard extends CardBase {
  kind: "link";
  options?: readonly CardOptionMeta[];
}
/** A sealed card's answer, as `approvals.watch` lists it (`CardMeta.options`): its id and kind, never its label. */
export interface CardOptionMeta {
  id: string;
  kind: "approve" | "deny";
  /** The "always allow" answer: its sealed label says so. */
  remember?: "always";
  /** One of the answers behind "More options". */
  more?: true;
}

/** A sealed button to place: which answer, and how it looks. */
export interface SealedButtonPlan {
  approve: boolean;
  /** The option's id; absent, the first option of its kind. */
  option?: string;
  look: "label" | "check" | "cross" | "open";
}

/** An access card's buttons, each on its own sealed label, in the engine's order: the ones in view, and the ones behind "More options". */
export function accessButtons(card: { options?: readonly CardOptionMeta[] }): { shown: SealedButtonPlan[]; more: SealedButtonPlan[] } {
  const plan = (o: CardOptionMeta): SealedButtonPlan => ({ approve: o.kind === "approve", option: o.id, look: "label" });
  const options = card.options ?? [];
  return { shown: options.filter((o) => o.more !== true).map(plan), more: options.filter((o) => o.more === true).map(plan) };
}

/**
 * One sealed button per option (lane B: one `<Card.Approve option>` per approve option, one `<Card.Deny option>` per
 * deny option), in this order: an "always" answer on its own sealed label, then ✕, then ✓ (↗ for a link) at the
 * trailing end. A card that lists no options gets the first of each kind.
 */
export function sealedButtons(card: { kind: "approval" | "link"; titled?: true; options?: readonly CardOptionMeta[] }): SealedButtonPlan[] {
  if (card.titled === true) return (["deny", "approve"] as const).flatMap((kind) => (card.options ?? []).filter((o) => o.kind === kind).map((o) => ({ approve: kind === "approve", option: o.id, look: "label" as const })));
  const accept: SealedButtonPlan["look"] = card.kind === "link" ? "open" : "check";
  const options = card.options ?? [];
  if (options.length === 0) return [{ approve: false, look: "cross" }, { approve: true, look: accept }];
  // No two buttons on a card look the same: more than one plain approve (a ✓ each) is drawn as its own label, never as identical glyphs. The one order for such a card is the
  // protocol's `orderCardOptions` (apps/desktop/test/card-order.test.ts holds this copy to it): every other approve, then ✕, then the primary (the first plain approve, the
  // narrow answer) LAST, at the trailing end where the reflex press lands. The core draws the others quiet.
  const plain = options.filter((o) => o.kind === "approve" && o.remember !== "always");
  if (plain.length > 1) {
    const primary = plain[0]!;
    return [
      ...options.filter((o) => o.kind === "approve" && o !== primary).map((o) => ({ approve: true, option: o.id, look: "label" as const })),
      ...options.filter((o) => o.kind === "deny").map((o) => ({ approve: false, option: o.id, look: "cross" as const })),
      { approve: true, option: primary.id, look: "label" as const },
    ];
  }
  return [
    ...options.filter((o) => o.kind === "approve" && o.remember === "always").map((o) => ({ approve: true, option: o.id, look: "label" as const })),
    ...options.filter((o) => o.kind === "deny").map((o) => ({ approve: false, option: o.id, look: "cross" as const })),
    ...plain.map((o) => ({ approve: true, option: o.id, look: accept })),
  ];
}


export interface QuestionCard extends CardBase {
  kind: "question";
  questions: Question[];
}

export type IslandCard = ApprovalCard | LinkCard | QuestionCard;

/** Every card compacts by itself after a while; nothing in 1.111.1 counts down on its own. */
/** How long a card stays up, untouched, before it folds into the strip (seconds). A card someone has to read (a tool call's
 *  diff or command, a question with options) gets time to be read; a short one folds sooner. Any touch starts it again,
 *  and a hovered card never folds (`IslandQueue`). */
export function readSeconds(card: IslandCard): number {
  if (card.kind === "question") return 20;
  if (card.kind === "approval" && card.tool === true) return 25;
  return 12;
}

export function selfCompacts(_card: IslandCard): boolean {
  return true;
}

export function isSealed(card: IslandCard): card is ApprovalCard | LinkCard {
  return card.kind !== "question";
}

/** Who is asking, in words the island may say: the bot's name, else nothing (the sealed source says it). */
export function sourceLabel(card: IslandCard): string | null {
  const name = card.source?.name.trim();
  return name ? name : null;
}

/** A question card's header line: who asks. */
export function questionHeader(card: QuestionCard): string {
  const who = sourceLabel(card);
  return who ? t("moss.island.asks", { name: who }) : t("moss.island.aQuestion");
}

/** "2 of 3" on a card with several questions. */
export function questionPosition(index: number, count: number): string | null {
  return count > 1 ? t("moss.island.position", { index: index + 1, count }) : null;
}

const KIND_WORD: Record<CardKind, string> = { approval: "moss.island.approval", link: "moss.island.link", question: "moss.island.question" };

/**
 * The waiting pill's one short line: what kind of card, and whose. Only what the island may know — a
 * sealed card's own words stay in its frames, which a pill this small does not place.
 */
export function waitingLine(card: IslandCard): string {
  const who = sourceLabel(card);
  const kind = t(KIND_WORD[card.kind]);
  return who ? `${kind} · ${who}` : kind;
}

/** What a screen reader hears for the ✕ and the ✓. */
export function answerLabels(card: IslandCard): { refuse: string; accept: string } {
  switch (card.kind) {
    case "link":
      return { refuse: t("moss.island.declineLink"), accept: t("moss.island.openLink") };
    case "approval":
      return { refuse: t("moss.island.deny"), accept: t("moss.island.allowOnce") };
    case "question":
      return { refuse: t("moss.island.previous"), accept: t("moss.island.send") };
  }
}

/** Whether a question has an answer: an option chosen, or words typed. */
export function questionAnswered(selected: readonly number[] | undefined, other: string | undefined): boolean {
  return (other?.trim().length ?? 0) > 0 || (selected?.length ?? 0) > 0;
}

export interface QuestionDraft {
  /** The question showing. */
  visible: number;
  selections: Record<number, number[]>;
  others: Record<number, string>;
}

export const emptyDraft = (): QuestionDraft => ({ visible: 0, selections: {}, others: {} });

/** A click on an option: a single-choice question takes it (and drops typed words); a multiple one toggles it. */
export function chooseOption(draft: QuestionDraft, question: Question, index: number, option: number): QuestionDraft {
  if (question.multiSelect) {
    const set = new Set(draft.selections[index] ?? []);
    if (set.has(option)) set.delete(option);
    else set.add(option);
    return { ...draft, selections: { ...draft.selections, [index]: [...set].sort((a, b) => a - b) } };
  }
  const others = { ...draft.others };
  delete others[index];
  return { ...draft, selections: { ...draft.selections, [index]: [option] }, others };
}

/** Typed words: on a single-choice question they replace the chosen option. */
export function typeOther(draft: QuestionDraft, question: Question, index: number, text: string): QuestionDraft {
  const selections = { ...draft.selections };
  if (!question.multiSelect && text.trim().length > 0) delete selections[index];
  return { ...draft, selections, others: { ...draft.others, [index]: text } };
}

/** The answers, keyed by question text: the chosen labels (joined), or the typed words. */
export function questionAnswers(questions: readonly Question[], draft: QuestionDraft): Record<string, string> {
  const out: Record<string, string> = {};
  questions.forEach((q, i) => {
    const other = draft.others[i]?.trim();
    const chosen = (draft.selections[i] ?? []).map((o) => q.options[o]?.label).filter((l): l is string => Boolean(l));
    const parts = [...chosen, ...(other ? [other] : [])];
    if (parts.length > 0) out[q.question] = parts.join(", ");
  });
  return out;
}

export function draftComplete(questions: readonly Question[], draft: QuestionDraft): boolean {
  return questions.every((_, i) => questionAnswered(draft.selections[i], draft.others[i]));
}
