// WHO STARTED WHAT A CARD ASKS ABOUT, which decides where it shows on a computer and nothing else (who may answer it, what it says and whether one is needed
// are the broker's). The owner, 2026-12-16 and 2026-12-29: what the person started (a plugin added, updated or removed, a setting, a level, a device, an account, a sign-in, a deletion; in an app, in
// a terminal, on a phone or by their own message to a bot) shows in the app and behind its bell, and never in a window of its own.
//
// Read from what every card carries (its kind, what started the turn, whose session it is), never from a list of subjects: a card of a kind or an origin that
// isn't known here is the person's. No imports, so every window can use it.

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

/** The ids of a bot's side threads (a routine's run) begin so: the engine's notices leave those out (`SESSION_ID_PREFIX`). */
const SIDE_THREAD = "t_";

/** Whether the engine's own notices say that this card waits (`CoreNotices` for a bot's conversation, `DeskNotices` for a coding session or an agent), and
 *  their press opens it. An app says it for the others: what the person started outside a bot's conversation, a routine's run in a side thread, and what no
 *  session asks. A card has one notification. */
export function notifierTells(c: CardStart): boolean {
  return noticesTell({ ...(c.session !== undefined ? { session: c.session } : {}), ...(c.bot !== undefined ? { bot: c.bot } : {}), own: personsCard(c) });
}
/** The same, of what the router knows of a card (`RoutedCard`). */
export function noticesTell(c: { session?: string; bot?: string; own?: boolean }): boolean {
  if (c.session === undefined || c.session.startsWith(SIDE_THREAD)) return false;
  return c.bot !== undefined || c.own !== true;
}
