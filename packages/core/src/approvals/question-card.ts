// The card about a question of macOS a bot needs answered ("“claude” is an app downloaded from the Internet. Are you sure you want to open it?"), where the
// bot's conversation is (approvals/system-question.ts). It shows at every level, Fully automatic too, until "Always allow" for that one bot.
//
// * **Whose words are whose.** The title and the sentence are MOSS's own. What the bot says it needs it for stands after its name, and the routine's or task's, in quotes (`reason`); what
//   macOS asks stands after "macOS:" (`detail`), with the buttons as macOS names them, told apart by their ids (`QUESTION_BUTTON_ID`): no client translates
//   those, and none of them is drawn as the one to press. The bot's wish is named in the sentence and nowhere else.
// * **One card, one answer.** A button of macOS answers this question alone. "Always allow" is the person's word for this bot (system-question.ts) and no
//   answer to the question: the card comes again without it, and they pick the button for this one.
// * **When it couldn't be pressed** a small card says so, with nothing to choose on it.
import { APP_ACCESS_QUESTION } from "@waifucave/moss-protocol";
import type { ApprovalDecision } from "../contracts/approval-broker";
import { accessRowId } from "./app-access";
import type { MossApprovalRequest } from "./broker";
import { plainOf } from "./strings";
import type { UnlockAsker } from "./unlock-card";

/** How a press ended, as MOSS Screen says it (OpenSky's driver runs in it): `stands`: pressed once, and macOS took no press from a program. `unsaid`: no
 *  answer came back. With every other one but `pressed` nothing was pressed. */
export const QUESTION_ENDS = ["pressed", "stands", "changed", "gone", "covered", "locked", "unsaid"] as const;
export type QuestionEnd = (typeof QUESTION_ENDS)[number];
export const questionEndOf = (v: unknown): QuestionEnd => QUESTION_ENDS.find((e) => e === v) ?? "unsaid";

/** What the card is drawn from, on the environment of the conversation. */
export interface QuestionCard {
  ask: string;
  words: string;
  buttons: string[];
  wants: string;
  why: string;
  /** The routine or the task that asks, where it isn't the conversation itself. */
  by?: string;
  /** "Always allow" was just given: the same question again, for its own answer. */
  given?: true;
  /** This bot has "Always allow" already, and something else began its turn: the card doesn't offer it again. */
  may?: true;
  /** What became of the answer, where it wasn't pressed or the question stayed: nothing is asked any more. */
  end?: Exclude<QuestionEnd, "pressed">;
}

/** One line, nothing hidden in it. */
const line = (s: string): string => plainOf(s.toWellFormed().replace(/\s+/g, " ")).trim();

const ENDED: Record<NonNullable<QuestionCard["end"]>, (on: string) => [title: string, line: string]> = {
  stands: (on) => ["Press it at the Mac", `macOS wants this pressed at the Mac itself. The question is still on ${on}'s screen.`],
  changed: (on) => ["Nothing was pressed", `macOS's question on ${on} changed in the meantime.`],
  gone: (on) => ["Nothing was pressed", `macOS's question on ${on} is no longer open.`],
  covered: (on) => ["Nothing was pressed", `Something lies over macOS's question on ${on}.`],
  locked: (on) => ["Nothing was pressed", `${on} is locked, with macOS's question behind the lock.`],
  unsaid: (on) => ["Look at the Mac", `MOSS can't tell whether the answer was pressed on ${on}.`],
};

/** `on`: the environment with the question; `computer`: the one whose card this is. */
export function questionRequest(q: QuestionCard, who: UnlockAsker, computer: string, on: string): MossApprovalRequest {
  const place = plainOf(on), named = plainOf(who.named), asks = line(q.words);
  const ended = q.end === undefined ? undefined : ENDED[q.end](place);
  const title = ended?.[0] ?? `Answer macOS on ${place}?`;
  return {
    kind: "tool", session: who.session, ...(who.bot === undefined ? {} : { bot: who.bot }), origin: who.waits ? "user" : "bot", computers: [computer],
    effect: "screen", cardAlways: true, evenUnasked: true,
    access: { kind: "foreground", row: accessRowId(APP_ACCESS_QUESTION), name: place, title, on: place },
    fields: {
      ...(ended === undefined ? { reason: { type: "text", text: `${named}${q.by === undefined ? "" : ` · ${line(q.by)}`}: “${line(q.why)}”` } } : {}), detail: { type: "text", text: `macOS: ${asks}` },
      computer: { type: "text", text: plainOf(computer) },
    },
    options: ended !== undefined ? [{ id: "ok", kind: "deny", label: "OK" }] : [
      ...q.buttons.map((label, n) => ({ id: `b${n}`, kind: "approve", label } as const)),
      ...(q.given === true || q.may === true ? [] : [{ id: "always", kind: "approve", label: "Always allow" } as const]),
      { id: "no", kind: "deny", label: "Not now" },
    ],
    words: {
      title, labels: { reason: "Why", detail: "macOS asks" },
      ...(ended !== undefined ? { line: ended[1] } : q.given === true ? { line: `${named} may answer macOS on ${place} from now on. Choose the answer to this question yourself.` }
        : { line: `${named} wants the answer “${line(q.wants)}”.`, ...(q.may === true ? {} : { always: `Always allow counts for ${named} on ${place}. MOSS can then open programs and give them access to this Mac without asking you.` }) }),
    },
  };
}

export type QuestionAnswer = { button: number } | "always" | "no";
/** The person's own answer, or undefined when the card ended without one. */
export function questionAnswerOf(d: ApprovalDecision, buttons: number): QuestionAnswer | undefined {
  if (d.by !== "card") return undefined;
  if (!d.allowed) return d.optionId === "no" ? "no" : undefined;
  if (d.optionId === "always") return "always";
  const button = Number(/^b([0-5])$/.exec(d.optionId ?? "")?.[1] ?? Number.NaN);
  return button < buttons ? { button } : undefined;
}
