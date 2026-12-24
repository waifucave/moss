// The upgrade pair's rows for what a person's data holds beyond a conversation (must-never-break 4: "An update keeps
// sessions, bots, memory, schedules, settings and pairings"): a bot's memory, a bot's schedule and a pairing with a second
// engine. Each has two halves. The OLD half (a --keep-state run of the earlier build, FULL_STEPS, its rows in
// state.ts OLD_HALF_STATE_STEPS) leaves the state and says what it left in state.json; the NEW half (the --upgrade-from
// run of this build, UPGRADE_STEPS) finds it. Kept apart from run.ts (which starts a run when loaded) so the verdicts
// can be unit-tested.

/** A full run that isn't the old half of the pair leaves none of this state: its rows say so (the BOT_RECORDS_STEP way). */
export const KEEP_ONLY_NOTE = "not run: only the upgrade pair's old half (--keep-state) leaves this state for the next build";

// ── the old half (FULL_STEPS) ─────────────────────────────────────────────────────────────────────────────────────
export const KEEP_MEMORY_STEP = "for the upgrade: the default bot writes a note into its memory (home/memory) with Write, and the note is in its memory folder on disk";
export const KEEP_ROUTINE_STEP = "for the upgrade: MOSS's Routine tool makes a routine on a schedule, and routine.list shows it active with its next run";
export const KEEP_PAIR_STEP = "for the upgrade: the engine pairs with a second engine (its own throwaway home and keychain, on the same build), both list each other, and the bot reads a file of the other's through the link";
export const KEEP_CHAT_STEP = "for the upgrade: a chat of the person's own in MOSS Code gets a reply";
export const KEEP_OPENSKY_STEP = "for the upgrade: computer use is there: OpenSky's server lists its tools";
export const KEEP_STEPS = [KEEP_MEMORY_STEP, KEEP_ROUTINE_STEP, KEEP_PAIR_STEP, KEEP_CHAT_STEP, KEEP_OPENSKY_STEP] as const;

// ── the new half (UPGRADE_STEPS) ──────────────────────────────────────────────────────────────────────────────────
export const UPGRADE_MEMORY_STEP = "a bot's memory the old build wrote is kept: its note is in the bot's memory folder byte for byte, and the bot reads it back through home/memory in a turn";
export const UPGRADE_ROUTINE_STEP = "a routine the old build scheduled is kept: routine.list lists it unchanged (its name, its schedule, active), and its schedule fires it on this build within its window";
export const UPGRADE_PAIR_STEP = "a pairing the old build made is kept: the peer (still on the old build) is listed as paired with no new pairing card on either side, a call over the link answers, and neither engine distrusts the device key the old build signed";
export const UPGRADE_CHAT_STEP = "a chat the old build held is kept: it is listed as a chat with its old turn, and answers a new message";
export const UPGRADE_OPENSKY_STEP = "computer use comes through the update: OpenSky's server lists its tools on this build";
export const UPGRADE_KEPT_STEPS = [UPGRADE_MEMORY_STEP, UPGRADE_ROUTINE_STEP, UPGRADE_PAIR_STEP, UPGRADE_CHAT_STEP, UPGRADE_OPENSKY_STEP] as const;

/** The chat rows on an old build from before chats: judged from that build's own protocol, never from a call that failed. */
export const CHAT_NO_SEAM = "not run: the old build has no chats in MOSS Code (its agent.start takes no chat)";

/** The tools OpenSky's server listed last, from an engine's log; undefined until it has listed any. */
export function openSkyListed(log: string): string[] | undefined {
  const last = [...log.matchAll(/\[plugins\] plugin MCP moss\/opensky\/opensky: listed \d+ tool\(s\): ([^\n(]+)/g)].at(-1)?.[1];
  const tools = last?.split(",").map((t) => t.trim()).filter((t) => t !== "") ?? [];
  return tools.length > 0 ? tools : undefined;
}

/** The memory note's file in the bot's memory folder (`home/memory/<file>` in its tree, `<home>/bots/<bot>/memory/<file>` on disk). */
export const MEMORY_NOTE_FILE = "upgrade-kept.md";
/** The note: a nonce only this run has, and characters outside ASCII, so "byte for byte" means more than its letters. */
export const memoryNote = (nonce: string): string => `# Kept over the upgrade\n\nmemory-nonce ${nonce}\nCafé, naïve, 日本語, ✓\n`;

/** The routine the old half leaves. Its period bounds the new half's wait for a fire; every 2 min fires a few times at
 *  most during the new half's other rows (a side thread's reply, no tool call), which their checks don't read. */
export const KEPT_ROUTINE_NAME = "Kept over the upgrade";
export const KEPT_ROUTINE_SCHEDULE = "every 2m";
export const KEPT_ROUTINE_PERIOD_MS = 120_000;
/** The routine's instructions: a tag only its own side thread's turn can make the fake answer with (routineTag's form). */
export const keptRoutineTag = (nonce: string): string => `ACCEPTANCE-TAG-KEPT${nonce.toUpperCase().replace(/[^A-Z0-9]/g, "")}`;

/** The peer engine's computer name, and the old half's own engine's while it is paired. */
export const PEER_NAME = "Beta";
export const SELF_NAME = "Alpha";
/** The file on the peer's disk the bot reads through the link, in each half. */
export const PEER_FILE = "kept-link/notes.md";

export interface ListedRoutine { id: string; name: string; file?: string; state: string; triggers: { type: string; summary: string }[]; nextRunAt?: number }

/** Why the routine the new build lists isn't the one the old build left (by its id): its name, its schedule's summary
 *  and active. Undefined when it is unchanged. */
export function keptRoutineWrong(listed: readonly ListedRoutine[], kept: { id: string; name: string; schedule: string }): string | undefined {
  const r = listed.find((x) => x.id === kept.id);
  if (r === undefined) return `routine.list doesn't list ${kept.id} (it lists ${listed.map((x) => `${x.id} "${x.name}"`).join(", ") || "none"})`;
  if (r.name !== kept.name) return `its name is "${r.name}", not "${kept.name}"`;
  if (r.state !== "active") return `it is ${r.state}, not active`;
  const sched = r.triggers.filter((t) => t.type === "schedule").map((t) => t.summary);
  if (sched.length !== 1 || sched[0] !== kept.schedule) return `its schedule reads ${JSON.stringify(sched)}, the old build's read ${JSON.stringify(kept.schedule)}`;
  return undefined;
}

/** The cards a device's trust raises (packages/protocol/src/approvals.ts): adding a device, revoking one. None may wait
 *  after an upgrade on either side of a pairing the old build made. */
export const DEVICE_TRUST_CHANGES: readonly string[] = ["device-add", "device-revoke"];
export function pairingCards(cards: readonly { kind: string; change?: string }[]): string[] {
  return cards.filter((c) => c.kind === "change" && c.change !== undefined && DEVICE_TRUST_CHANGES.includes(c.change)).map((c) => `a ${c.change} card`);
}

/** The old half's pairing needs the old build's acceptance daemon to take the link seam (its loopback link sidecar, port and
 *  computer name): an old build without it is not run, never a failure. Judged from that daemon script's own text. */
export const NO_LINK_SEAM = "not run: the old build has no link seam (its acceptance daemon takes no MOSS_ACCEPTANCE_LINK_BIN, _PORT and _COMPUTER_NAME)";
export function linkSeamProblem(daemonSource: string): string | undefined {
  return ["MOSS_ACCEPTANCE_LINK_BIN", "MOSS_ACCEPTANCE_LINK_PORT", "MOSS_ACCEPTANCE_COMPUTER_NAME"].every((v) => daemonSource.includes(v)) ? undefined : NO_LINK_SEAM;
}

/** The new half's pairing row before it starts anything: not run when the old half made no pairing; a FAIL when it did and
 *  this half has no link binary to reach it with (the kept pairing would go unchecked). Undefined when the row can run. */
export function keptPairGate(o: { peerKept: boolean; peerMissing?: string; linkWhy?: string }): { status: "BLOCKED" | "FAIL"; detail: string } | undefined {
  if (!o.peerKept) return { status: "BLOCKED", detail: `not run: ${o.peerMissing ?? "the old half left no pairing (it never reached that row, or its harness is from before the row)"}` };
  if (o.linkWhy !== undefined) return { status: "FAIL", detail: `the old half paired a peer but the new half has no link binary: ${o.linkWhy}` };
  return undefined;
}
