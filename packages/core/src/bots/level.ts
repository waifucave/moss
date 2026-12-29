import type { Level } from "@waifucave/moss-protocol";

export const BOT_LEVELS = ["ask-risky", "automatic"] as const;
export type BotLevel = typeof BOT_LEVELS[number];

/** The environment also supplies the default for coding sessions. Leave its saved value alone. */
export function botLevel(saved: unknown, routine?: Level): BotLevel {
  return saved === "automatic" && (routine === undefined || routine === "automatic") ? "automatic" : "ask-risky";
}
