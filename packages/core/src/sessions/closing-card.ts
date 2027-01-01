// The card an agent leaves as it ends its turn (its `WrapUp` tool): where things stand, and where the person has something to decide one
// question with a few short answers. A record in the session's own log, so it is there after a restart, goes along when the session moves, and
// is seen from every environment and phone.
//
// * **It shows once the turn has ended well.** Its agent still writes its closing words after the call; a turn that failed or was stopped leaves none.
// * **It is open until** the person writes (a press on an answer is their message), puts it away, or a new turn begins. Then nothing of it is
//   left in the conversation but those closing words.
// * **With a question the session needs the person**, as with `AskUserQuestion`: `needsYou.questions` counts it. Nobody waits on it, so nothing is lost.
import { CLOSING_ANSWER_MAX, CLOSING_ANSWERS_MAX, CLOSING_ASK_MAX, CLOSING_RECAP_MAX, UNSHOWN_CHAR, type SessionView } from "@waifucave/moss-protocol";
import { z } from "zod";
import type { SessionRecord } from "../contracts/session-host";

export const CLOSING_CARD_EVENT = "closing_card";
/** The person put it away. */
export const CLOSING_CARD_AWAY_EVENT = "closing_card_away";

export type ClosingCard = NonNullable<SessionView["closing"]>;
/** The card a session holds, from its agent's call on; `shows` once that turn is over. */
export interface HeldClosing { seq: number; card: ClosingCard; shows: boolean }

/** Words on one line, without what never shows: an answer is sent in the person's name, so it is what they read. */
const line = (max: number) => z.string().transform((s) => s.replace(new RegExp(UNSHOWN_CHAR, "gu"), " ").replace(/\s+/g, " ").trim()).pipe(z.string().min(1).max(max));
const Input = z.object({
  recap: line(CLOSING_RECAP_MAX),
  ask: line(CLOSING_ASK_MAX).optional(),
  actions: z.array(line(CLOSING_ANSWER_MAX)).max(CLOSING_ANSWERS_MAX).optional(),
});

/** What the agent gave the tool, or why it isn't taken. */
export function readClosing(raw: unknown): Omit<ClosingCard, "id"> | { refused: string } {
  const read = Input.safeParse(raw);
  if (!read.success) {
    const at = String(read.error.issues[0]?.path[0] ?? "recap");
    return { refused: at === "ask" ? `\`ask\` is one question of at most ${CLOSING_ASK_MAX} characters.`
      : at === "actions" ? `\`actions\` are at most ${CLOSING_ANSWERS_MAX} short answers of at most ${CLOSING_ANSWER_MAX} characters each.`
      : `\`recap\` is two or three plain sentences, at most ${CLOSING_RECAP_MAX} characters.` };
  }
  const { recap, ask, actions = [] } = read.data;
  if (actions.length > 0 && ask === undefined) return { refused: "`actions` are the answers to a question: give the question in `ask`, or leave them out." };
  if (new Set(actions).size !== actions.length) return { refused: "Two of the `actions` are the same." };
  return { recap, ...(ask === undefined ? {} : { ask }), ...(actions.length === 0 ? {} : { actions }) };
}

/** What a session holds after one more record of its log. */
export function closingAfter(held: HeldClosing | undefined, r: SessionRecord): HeldClosing | undefined {
  switch (r.type) {
    case "input":
      return r.input.from === "user" ? undefined : held;
    case "turn_started":
      return undefined;
    case "turn_ended":
      return held === undefined || held.shows ? held : r.end.reason === "end_turn" ? { ...held, shows: true } : undefined;
    case "status":
      return r.status === "stopped" || r.status === "failed" ? undefined : held;
    case "driver": {
      if (r.event.type === CLOSING_CARD_AWAY_EVENT) return held?.card.id === r.event["id"] ? undefined : held;
      if (r.event.type !== CLOSING_CARD_EVENT || typeof r.event["id"] !== "string") return held;
      // (A log may come from elsewhere.)
      const read = readClosing(r.event);
      return "refused" in read ? held : { seq: r.seq, card: { id: r.event["id"].slice(0, 64), ...read }, shows: false };
    }
  }
}
