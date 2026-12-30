// The sessions of the person's other environments whose tools run here (a session attached to this environment: OpenSky's `js`
// drives this environment's built-in browser for it), as far as their tabs need them: which bot each one is, so its tabs are
// the bot's own here as at home (its sign-ins, its hold and give-back), and which environment keeps it, so it is told there.
//
// * A bot's conversation and a coding session have a copy here (sync/session-records.ts), which says both. An agent's session
//   (`agent_…`) is never copied: its own environment is asked, once, before its first call runs here (`access.who`, the
//   question app-access-link.ts asks for a card).
// * An environment that can't say (an older MOSS) leaves the session its own tabs, as before.
import type { Caller } from "@waifucave/moss-protocol";

export interface Visitor {
  device: string;
  bot?: string;
  /** A coding session, also one a bot started. */
  coding?: true;
  /** A private chat there. */
  private?: true;
}

/** How many are remembered; the one that called longest ago goes first. */
export const VISITORS_MAX = 500;

export class VisitingSessions {
  readonly #by = new Map<string, Visitor>();
  constructor(private readonly o: {
    /** This environment has the session, or a copy of it. */
    known(session: string): boolean;
    /** Asks the environment that keeps the session who it is; undefined: it can't say. */
    who(device: string, session: string): Promise<{ bot?: string; waits?: boolean; private?: true } | undefined>;
  }) {}

  /** A call of `as` for `session` is about to run here. Never rejects. */
  async meet(as: Caller, session: string | undefined): Promise<void> {
    if (as.kind !== "peer" || session === undefined || session === "" || this.o.known(session)) return;
    const was = this.#by.get(session);
    let who: Visitor | undefined = was?.device === as.device ? was : undefined;
    if (who === undefined) {
      const said = await this.o.who(as.device, session).catch(() => undefined);
      if (said === undefined) return;
      who = { device: as.device, ...(said.bot === undefined ? {} : { bot: said.bot }), ...(said.waits === true ? { coding: true as const } : {}), ...(said.private === true ? { private: true as const } : {}) };
    }
    this.#by.delete(session);
    this.#by.set(session, who);
    if (this.#by.size > VISITORS_MAX) this.#by.delete(this.#by.keys().next().value!);
  }

  get(session: string): Visitor | undefined {
    return this.#by.get(session);
  }
}
