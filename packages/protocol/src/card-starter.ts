// WHO STARTED WHAT A CARD ASKS ABOUT, which decides where it shows on a computer and nothing else (who may answer it, what it says and whether one is needed
// are the broker's). The owner, 2026-12-16 and 2026-12-29: the island, over whatever app is in front, is for what an agent, a bot, a routine or a session asks
// in its own work. What the person started (a plugin added, updated or removed, a setting, a level, a device, an account, a sign-in, a deletion; in an app, in
// a terminal, on a phone or by their own message to a bot) shows in the app and behind its bell, and never in a window of its own.
//
// Read from what every card carries (its kind, what started the turn, whose session it is), never from a list of subjects: a card of a kind or an origin that
// isn't known here is the person's, so a new one can't open a window over another app by default. No imports, so every window can use it.

/** What is read of a card: the card itself, or its meta. */
export interface CardStart { kind: string; origin?: string | undefined; session?: string | undefined; bot?: string | undefined; /** Somebody else wanted it (`CardMeta.wantedByOther`). */ wantedByOther?: boolean | undefined }

/** Turns nobody's message started. */
const THEIR_TURN: ReadonlySet<string> = new Set(["bot", "routine", "task-notification", "agent"]);
/** Asked by a session for what it does: a command, a file, an app, a browser. */
const OF_WORK: ReadonlySet<string> = new Set(["tool", "agent-permission", "person-browser"]);
/** The same when a session asks; from the person's own page or terminal it is theirs (a plugin page's question, a link's sign-in, a paste). */
const OF_EITHER: ReadonlySet<string> = new Set(["confirm", "elicitation"]);
/** About MOSS itself: the session's when it asks in a turn the person didn't start. */
const OF_MOSS: ReadonlySet<string> = new Set(["change", "plugin-ok"]);

/** Whether the person started what this card asks about. */
export function personsCard(c: CardStart): boolean {
  if (OF_WORK.has(c.kind)) return false;
  const theirs = c.origin !== undefined && THEIR_TURN.has(c.origin), inSession = c.session !== undefined || c.bot !== undefined;
  if (OF_EITHER.has(c.kind)) return !theirs && !inSession;
  if (OF_MOSS.has(c.kind)) return !theirs && c.wantedByOther !== true && !(inSession && (c.origin === "plugin" || c.origin === "peer"));
  return true;
}

/** Whether the notifier says that this card waits, under its bot's name, and its press opens that conversation (`CoreNotices`, for a card in a bot's own
 *  conversation). An app that tells of the person's own cards leaves it to that one: a card has one notification. */
export function notifierTells(c: CardStart): boolean {
  return c.bot !== undefined && c.session !== undefined;
}
