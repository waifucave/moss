import { DEFAULT_LEVEL, type Caller, type Level, type SessionKind } from "@waifucave/moss-protocol";
import { z } from "zod";
import { botLevel } from "../bots/level";

/** Private link metadata. No public method or model tool accepts this field. */
export const SessionActor = z.enum(["bot", "coding"]);
export type SessionActor = z.infer<typeof SessionActor>;

export function sessionActor(kind: SessionKind, bot?: string): SessionActor {
  return kind === "bot" || kind === "side-thread" || (kind === "agent" && bot !== undefined) ? "bot" : "coding";
}

export function actorField(as: Caller): { actor?: SessionActor } {
  return as.kind === "session" ? { actor: sessionActor(as.sessionKind, as.bot) } : {};
}

/** Only an engine advertising split levels can interpret the bot choice on its end. */
export function targetLevel(c: { level: Level; botLevel?: Level }, actor?: SessionActor): Level {
  return actor === "bot" ? c.botLevel ?? c.level : c.level;
}

/** Never project the caller's cap. Older senders have no actor and keep the original judgement. */
export function holderLevel(as: Caller, own: Level | undefined, actor?: SessionActor): Level {
  if (actor === "bot" && as.kind === "peer" && as.sessionId !== undefined) return botLevel(own);
  return own ?? DEFAULT_LEVEL;
}
