// How an act is judged in a turn the bot began by itself (which turns those are: `bots/unasked.ts`).
import type { Level } from "@waifucave/moss-protocol";

/** The level a turn is judged at. */
export const judgedAt = (level: Level | undefined, unasked: () => boolean): Level | undefined => (level === "automatic" && unasked() ? "ask-risky" : level);
/** What a refused call of such a turn tells the bot. */
export const ASK_IN_WORDS = "nobody asked for this turn, and this needs the person's yes. Don't try it another way: do the rest, then ask them in your message, and do it when they answered";
