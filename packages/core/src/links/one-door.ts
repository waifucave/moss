// The one door between the person's environments (the owner's rulings of 2026-12-23 and 24: one engine, no second way beside it). A call from an app, a
// phone or a page names a thing; where that thing lives is looked up here, and only here:
//
// * **It lives here**, or the call is about this device: its handler runs.
// * **It lives on another of the person's environments**: the call goes there as it is, and that environment's own handler runs it, with that
//   environment's checks (`actHere`, sessions/kept-there.ts). The handler here never runs, and doesn't know.
//
// Which calls those are is said once, in the protocol (`LIVES`, packages/protocol/src/lives.ts): a new call needs a line there, and nothing here.
// Only the person's own call is carried: a plugin's, a bot's or a paired computer's runs here, under its own rules.
import { carried, SESSIONS_METHODS, type Caller } from "@waifucave/moss-protocol";
import { toMethodError } from "../rpc/handler";
import { isPhoneCaller, requirePairedPhone, type PhoneMay } from "../rpc/phone-door";
import { offersFromThere } from "../sessions/composer-offers";
import type { KeptThere } from "../sessions/kept-there";

const M = SESSIONS_METHODS;
type User = Extract<Caller, { kind: "user" }>;

export interface OneDoorOptions {
  /** Which of the person's environments keeps a session, once the sessions are up. */
  there(): Pick<KeptThere, "acts" | "act" | "settled"> | undefined;
  phoneMay?: PhoneMay;
}

/** What is shown here of an answer from there, where the two differ by where the person sits. */
const SHOWN: Readonly<Record<string, (answer: unknown, caller: User, phoneMay: PhoneMay | undefined) => unknown>> = {
  // Its pictures and files go there from here.
  [M.sessionComposerOffers.name]: offersFromThere,
  // Its sign-in runs in that environment's browser, which a press here can't open: it stands as waiting, with no button.
  [M.sessionConnectors.name]: (answer) => {
    const read = answer as { items?: { canSignIn?: true }[] };
    return read.items === undefined ? read : { ...read, items: read.items.map(({ canSignIn: _there, ...item }) => item) };
  },
};

export class OneDoor {
  constructor(private readonly o: OneDoorOptions) {}

  /** `here` runs the call's own handler on this environment. */
  async through(method: string, params: unknown, caller: Caller, here: () => Promise<unknown> | unknown): Promise<unknown> {
    const lives = caller.kind === "user" ? carried(method) : undefined, there = this.o.there();
    const id = lives === undefined ? undefined : (params as Record<string, unknown> | undefined)?.[lives.key];
    if (caller.kind !== "user" || lives === undefined || there === undefined || typeof id !== "string") return here();
    // (One that is being handed over this moment: where it is afterwards.)
    await there.settled(id);
    const keeper = there.acts(id);
    if (keeper === undefined) return here();
    try {
      const phone = isPhoneCaller(caller);
      // A phone is told what it may choose by its composer; that environment holds it to the same.
      if (phone && method === M.sessionSetConfig.name) requirePairedPhone(caller, this.o.phoneMay, "change a session's mode");
      const answer = await there.act(keeper, { method, params: params as Record<string, unknown>, ...(phone ? { phone: true as const } : {}) });
      return SHOWN[method]?.(answer, caller, this.o.phoneMay) ?? answer;
    } catch (err) {
      // Away or older: what is known here.
      if (lives.elseHere === true) return here();
      throw toMethodError(err);
    }
  }
}
