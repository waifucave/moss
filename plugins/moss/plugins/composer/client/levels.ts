// MOSS's approval levels (lane B's `LEVELS`; spec §9.1, "The levels are read only, ask, ask for risky actions (the
// default), accept edits, and fully automatic"), in order from the most careful.
import { CHAT_LEVEL_WORDS } from "@waifucave/moss-plugin-sdk/choice-menu";
import { S } from "./strings";
import type { ComposerLevelOption } from "./types";

export const LEVEL_IDS = ["read-only", "ask", "ask-risky", "accept-edits", "automatic"] as const;
export type LevelId = (typeof LEVEL_IDS)[number];

/** The default: ask for risky actions, with the safety reviewer. */
export const DEFAULT_LEVEL: LevelId = "ask-risky";

export const MOSS_LEVELS: ComposerLevelOption[] = LEVEL_IDS.map((id) => ({ id, label: S.levels[id].label, detail: S.levels[id].detail }));

/** Plan, before the levels where the session's agent has that mode: it looks around and writes a plan, and goes on once the person starts it. */
export const PLAN_LEVEL: ComposerLevelOption = { id: "plan", label: S.levelPlan.label, detail: S.levelPlan.detail };

/** A chat's: "edits allowed" does there what "ask when needed" does, so it stands in that one's place only where it is the level. */
export const chatLevels = (level: string): ComposerLevelOption[] => LEVEL_IDS.filter((id) => id !== (level === "accept-edits" ? "ask-risky" : "accept-edits"))
  .map((id) => ({ id, label: CHAT_LEVEL_WORDS[id]!.label, detail: S.chatLevels[id] }));
