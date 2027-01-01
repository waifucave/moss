// The card that asks the person to unlock an environment's screen, where the conversation that needs it is: "Unlock Delta?", with a field for its password.
// It shows at every level, until "Always allow" for that one bot or session (unlock-always.ts).
//
// * **Unlock once** needs the password every time. It is used for this one unlocking and never kept.
// * **Always allow** needs it the first time; from then on that Mac's MOSS Screen keeps it, and where it keeps one already (`kept`) the field can stay empty.
// * The password has a door of its own (`unlock.enter`) and is in no part of the card, its answer or an event. It goes to the Mac it opens and nowhere else:
//   sealed to that Mac's own key by the phone it was typed on, or by the environment whose window it was typed in when that is another one. Whether it is kept
//   is the answer's to say, never that door's: a switch an older app still draws (`keep`) changes nothing.
// * An environment whose MOSS is older takes no "Always allow": its question doesn't name it, and the card has the two answers it knows.
import { randomBytes } from "node:crypto";
import { APP_ACCESS_UNLOCK, SETTINGS_LIST_METHODS as methods } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { sealToBoxKey, type BoxKey } from "../identity/box-key";
import { fromBase64Url, utf8 } from "../identity/bytes";
import { handler, requireUser, type MethodContext } from "../rpc/handler";
import { requirePairedPhone, type PhoneMay } from "../rpc/phone-door";
import { accessRowId } from "./app-access";
import type { MossApprovalBroker, MossApprovalRequest } from "./broker";
import type { ApprovalDecision } from "../contracts/approval-broker";
import { plainOf } from "./strings";

/** Why the card stands there again, as it says itself. */
export const UNLOCK_NOTES = {
  /** The kept one, tried without a card or on "Always allow". */
  changed: (on: string) => `The password kept on ${on} is no longer right. Nothing was typed. Enter it again.`,
  wrong: (on: string) => `That isn't ${on}'s password. Nothing was typed.`,
  unexpected: (on: string) => `${on}'s lock screen didn't look as expected, so nothing was typed. Unlock it yourself.`,
  stayed: (on: string) => `${on} stayed locked. Unlock it yourself.`,
  missing: (on: string) => `Enter ${on}'s password in MOSS on an environment or a phone.`,
} as const;
export type UnlockNote = keyof typeof UNLOCK_NOTES;
export const isUnlockNote = (v: unknown): v is UnlockNote => typeof v === "string" && Object.hasOwn(UNLOCK_NOTES, v);

/** What is asked, as the locked environment says it. `ask`: its name between two environments, and what a sealed password is bound to. */
export interface UnlockQuestion {
  ask: string;
  /** Whether the card has a field. (An older environment leaves it out while it keeps a password.) */
  field: boolean;
  key: string;
  note?: UnlockNote;
  /** That environment takes "Always allow". */
  always?: true;
  /** It keeps a password: "Always allow" needs none typed. */
  kept?: true;
  /** The routine or the task that needs it, where it isn't the conversation itself. */
  by?: string;
}
export const newAsk = (): string => randomBytes(12).toString("hex");

const INFO = "moss unlock v1";
export const sealPassword = (key: string, ask: string, password: string): string => {
  const to = fromBase64Url(key);
  if (to?.length !== 32) throw new ContractError("invalid", "that environment has no key to seal to");
  return sealToBoxKey(to, utf8(ask), utf8(password), INFO);
};
export const openPassword = (box: BoxKey, ask: string, sealed: string): string | undefined => {
  const open = box.open(sealed, utf8(ask), INFO);
  return open === undefined ? undefined : new TextDecoder().decode(open);
};

/** Who needs the screen, by the name the person knows. */
export interface UnlockAsker { session: string; bot?: string; agent?: string; waits: boolean; named: string }

/** How far its "Always allow" reaches: this one alone. */
const unlockReach = (who: UnlockAsker, place: string): string => `Always allow counts for ${who.bot === undefined ? "this session" : plainOf(who.named)} on ${place}.`;

/** `on`: the locked environment; `computer`: the one whose card this is. */
export function unlockRequest(q: UnlockQuestion, who: UnlockAsker, computer: string, on: string): MossApprovalRequest {
  const place = plainOf(on), title = `Unlock ${place}?`;
  return {
    kind: "tool", session: who.session, ...(who.bot === undefined ? {} : { bot: who.bot }), origin: who.waits ? "user" : "bot", computers: [computer],
    effect: "screen", cardAlways: true, evenUnasked: true,
    access: { kind: "foreground", row: accessRowId(APP_ACCESS_UNLOCK), name: place, title, on: place, ...(who.agent === undefined ? {} : { who: who.agent }) },
    fields: { ...(q.note !== undefined ? { reason: { type: "text", text: UNLOCK_NOTES[q.note](place) } } : q.by !== undefined ? { reason: { type: "text", text: `${plainOf(who.named)} · ${plainOf(q.by)}` } } : {}), computer: { type: "text", text: plainOf(computer) } },
    options: [
      { id: "unlock", kind: "approve", label: q.field ? "Unlock once" : "Unlock" }, ...(q.always === true ? [{ id: "always", kind: "approve", label: "Always allow" } as const] : []),
      { id: "no", kind: "deny", label: "Not now" },
    ],
    words: { title, ...(q.always === true ? { always: unlockReach(who, place) } : {}), says: `needs ${place}'s screen, and it is locked. MOSS types your password and locks ${place} again when ${plainOf(who.named)} is done` },
  };
}

export type UnlockAnswer = "once" | "always" | "no";
/** The person's own answer, or undefined when the card ended without one. */
export const unlockAnswerOf = (d: ApprovalDecision): UnlockAnswer | undefined =>
  d.by !== "card" ? undefined : !d.allowed ? (d.optionId === "no" ? "no" : undefined) : d.optionId === "unlock" ? "once" : d.optionId === "always" ? "always" : undefined;

/** Where a password typed on a card goes: this environment's own MOSS Screen, or sealed to another's. */
export interface UnlockDoor {
  computer: string;
  question: UnlockQuestion;
  enter(password: { typed: string } | { sealed: string }): Promise<{ ok: boolean; note?: UnlockNote }>;
}

/** The unlock cards that show here, by their card. */
export class UnlockCards {
  readonly #doors = new Map<string, UnlockDoor>();
  readonly #broker: () => Pick<MossApprovalBroker, "raiseHeld" | "withdrawHeld"> | undefined;
  constructor(broker: () => Pick<MossApprovalBroker, "raiseHeld" | "withdrawHeld"> | undefined) { this.#broker = broker; }

  /** The card's id, or undefined when none can be shown now. `answered` hears the person's answer once, or undefined when the card ended without. */
  show(request: MossApprovalRequest, door: UnlockDoor, answered: (how: UnlockAnswer | undefined) => void): string | undefined {
    let id: string | undefined;
    id = this.#broker()?.raiseHeld(request, (d) => { if (id !== undefined) this.#doors.delete(id); answered(unlockAnswerOf(d)); });
    if (id !== undefined) this.#doors.set(id, door);
    return id;
  }
  withdraw(cardId: string): void {
    this.#doors.delete(cardId);
    this.#broker()?.withdrawHeld({ cardId });
  }

  methods(phoneMay: PhoneMay) {
    const guard = (ctx: MethodContext): void => {
      const user = requireUser(ctx, "unlock a screen");
      if (user.client !== "app" && user.client !== "ios" && user.client !== "android") throw new ContractError("refused", "Use the card.");
      requirePairedPhone(user, phoneMay, "unlock a screen");
    };
    return {
      [methods.unlockAbout.name]: handler(methods.unlockAbout, ({ card }, ctx) => {
        guard(ctx);
        const d = this.#doors.get(card);
        return { card: d === undefined ? null : { computer: d.computer, field: d.question.field, ask: d.question.ask, key: d.question.key, ...(d.question.kept === true ? { kept: true as const } : {}) } };
      }),
      [methods.unlockEnter.name]: handler(methods.unlockEnter, async ({ card, password, sealed }, ctx) => {
        guard(ctx);
        const d = this.#doors.get(card);
        if (d === undefined) return { ok: false, say: "This card is over. Nothing was typed." };
        const given = password !== undefined ? { typed: password } : sealed !== undefined ? { sealed } : undefined;
        if (given === undefined) throw new ContractError("invalid", "no password was sent");
        try {
          const r = await d.enter(given);
          return r.ok ? { ok: true } : { ok: false, say: UNLOCK_NOTES[r.note ?? "wrong"](d.computer) };
        } catch { return { ok: false, say: `${d.computer} can't be reached now. Nothing was typed.` }; }
      }),
    };
  }
}
