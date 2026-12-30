// The island's strip from the pending cards' metas (lane E's wrapper maps them; the island draws them): what the
// core may show a plugin, in the island's own card shape. Elicitation draws as a link, every other sealed kind as an
// approval (a tool call, and a coding agent's, which has the same shape, in the app's line and preview), with ids, computers and option kinds but never words. Empty options fall back to the island's own
// approve-and-deny pair. Question text stays with the core (a question for B), so only sealed kinds map.
//
// No imports at all: a pending card's meta is read structurally (what `useApprovals()` hands a part), so a copy of the island
// installed from a folder builds with the SDK alone.
/** What a pending card's meta carries that the strip reads. */
export interface CardMeta {
  id: string;
  kind: string;
  /** What started the turn it came from; absent in a meta that doesn't say. */
  origin?: string;
  /** Somebody else than the person wanted it. */
  wantedByOther?: true;
  subject?: string;
  /** The session it belongs to; absent when that session isn't one of this environment's. */
  session?: string;
  bot?: string;
  computer: string | null;
  /** The environment that takes its answer, while it can't be reached from here. */
  away?: string;
  issuedAt: number;
  /** It asks whether an app, or the mouse and keyboard, may be used. */
  access?: "app" | "foreground";
  options: readonly { id: string; kind: "approve" | "deny"; remember?: "always"; more?: true }[];
}

export interface StripBotInfo {
  id: string;
  name: string;
  face?: { shape?: string; color?: string; eyes?: string; material?: string; temper?: string };
}

/** A pending card as the island draws it: a subset of the island's `IslandCard`, kept in sync by the layer build. */
export type IslandStripCard =
  | { id: string; kind: "approval"; tool?: boolean; titled?: true; session?: string; access?: "app" | "foreground"; source?: StripBotInfo; computer?: string; away?: string; issuedAt?: number; options?: readonly { id: string; kind: "approve" | "deny"; remember?: "always"; more?: true }[] }
  | { id: string; kind: "link"; source?: StripBotInfo; computer?: string; away?: string; issuedAt?: number; options?: readonly { id: string; kind: "approve" | "deny"; remember?: "always" }[] };

const THEIR_TURN = ["bot", "routine", "task-notification", "agent"], OF_WORK = ["tool", "agent-permission", "person-browser"], OF_EITHER = ["confirm", "elicitation"], OF_MOSS = ["change", "plugin-ok"];

/** Whether the person started what a card asks about: a plugin, a setting, a device. Those show in the app, never here. (The protocol's own rule, `personsCard`,
 *  copied: this file has no imports. test/starter-agreement.test.ts holds the two together.) */
export function personsCard(c: { kind: string; origin?: string; session?: string; bot?: string; wantedByOther?: true }): boolean {
  if (OF_WORK.includes(c.kind)) return false;
  const theirs = c.origin !== undefined && THEIR_TURN.includes(c.origin), inSession = c.session !== undefined || c.bot !== undefined;
  if (OF_EITHER.includes(c.kind)) return !theirs && !inSession;
  if (OF_MOSS.includes(c.kind)) return !theirs && c.wantedByOther !== true && !(inSession && (c.origin === "plugin" || c.origin === "peer"));
  return true;
}

/** The island's strip from the pending cards' metas. */
export function islandCards(cards: readonly CardMeta[], bots: readonly StripBotInfo[] = []): IslandStripCard[] {
  return cards.filter((c) => !personsCard(c)).map((c) => {
    const options = c.options.length > 0
      ? { options: c.options.map((o) => ({ id: o.id, kind: o.kind, ...(o.remember !== undefined ? { remember: o.remember } : {}), ...(o.more !== undefined ? { more: o.more } : {}) })) }
      : {};
    const matched = c.bot !== undefined ? bots.find((b) => b.id === c.bot) : undefined;
    const source: StripBotInfo | undefined = matched ?? (c.bot !== undefined ? { id: c.bot, name: c.bot } : undefined);
    const base = {
      id: c.id,
      ...(source !== undefined ? { source } : {}),
      ...(c.computer !== null ? { computer: c.computer } : {}),
      ...(c.away !== undefined ? { away: c.away } : {}),
      issuedAt: c.issuedAt,
      ...options,
    };
    if (c.kind === "elicitation") return { ...base, kind: "link" as const };
    return { ...base, kind: "approval" as const, ...(c.kind === "tool" || c.kind === "agent-permission" ? { tool: true } : {}), ...(c.kind === "agent-permission" && c.session !== undefined ? { session: c.session } : {}), ...(c.kind === "plugin-ok" || (c.kind === "change" && (c.subject === "local-model" || c.subject === "default-model")) ? { titled: true as const } : {}), ...(c.access !== undefined ? { access: c.access } : {}) };
  });
}
