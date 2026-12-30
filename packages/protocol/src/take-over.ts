// What the person already set up in another coding agent on this environment (Claude Code, Codex, OpenCode), for MOSS to take over: looked at only
// when they press for it, and each thing taken only when they ticked it. Nothing is changed at the other agent.
import { z } from "zod";
import { NOT_A_SETTING } from "./chat-reach";
import { CardId, Level } from "./common";
import { defineMethod } from "./rpc";
import { utf16 } from "./strings";

export const OtherAgent = z.enum(["claude-code", "codex", "opencode"]);
export type OtherAgent = z.infer<typeof OtherAgent>;

/** One thing that can be taken over. `id` stands for it as it was when looked at: one changed since is not taken. */
export const TakeOverItem = z.object({
  id: utf16(80, 1),
  /** `command`: it becomes a skill. */
  kind: z.enum(["instructions", "connector", "rule", "skill", "command", "agent"]),
  name: utf16(200, 1),
  /** What it runs or reaches, its first words, or what it is for. */
  about: utf16(2000).optional(),
  /** A connector whose keys stay where they are: MOSS asks for them. */
  asksForKey: z.literal(true).optional(),
  /** It is here already. */
  here: z.literal(true).optional(),
});
export type TakeOverItem = z.infer<typeof TakeOverItem>;

/** Something found that MOSS leaves where it is, with why. A rule that refuses or asks stands first: it doesn't hold here. */
export const NotTakenOver = z.object({ kind: z.enum(["deny", "ask", "other"]), what: utf16(400, 1), why: utf16(400, 1) });
export type NotTakenOver = z.infer<typeof NotTakenOver>;

export const OtherAgentFound = z.object({
  agent: OtherAgent,
  items: z.array(TakeOverItem).max(1000),
  not: z.array(NotTakenOver).max(1000),
  /** How much that agent may do without asking, in its own word, and MOSS's nearest level. The person sets it. */
  mode: z.object({ was: utf16(64, 1), near: Level.optional() }).optional(),
});
export type OtherAgentFound = z.infer<typeof OtherAgentFound>;

export const TAKE_OVER_METHODS = {
  takeOverLook: defineMethod({
    name: "others.look", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true, chat: NOT_A_SETTING.programs,
    params: z.object({}), result: z.object({ found: z.array(OtherAgentFound).max(3) }),
    doc: "Reads, once, the settings files Claude Code, Codex and OpenCode document for this person on this environment, and says what MOSS can take over. Keys are never in the answer.",
  }),
  takeOverTake: defineMethod({
    name: "others.take", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true, chat: NOT_A_SETTING.programs,
    params: z.object({ ids: z.array(utf16(80, 1)).min(1).max(200) }),
    result: z.object({ done: z.array(z.object({ id: utf16(80, 1), ok: z.boolean(), /** It waits for the person's yes on this card. */ card: CardId.optional(), why: utf16(400).optional() })).max(200) }),
    doc: "Takes over the things with these ids, as `others.look` gave them. A connector, a skill, a command and an agent each wait for a yes on a card of their own.",
  }),
} as const;
