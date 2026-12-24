import { createHash } from "node:crypto";

/** The id of the session a start makes, from the id the start goes by between two environments (`Lives.once`). Nothing else has to be kept of the start:
 *  one that is asked for again, also after the engine ended in the middle of it, finds the session, or makes it under the same id. */
export const startedId = (once: string): string => `agent_${createHash("sha256").update(`start ${once}`).digest("base64url").slice(0, 12)}`;
