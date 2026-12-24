// The `computers` unit in three parts, for the Windows job alone (ci.yml `computers-windows`, one runner for each): there one pair of engines
// took 21 to 37 minutes over all its rows. On a Mac and on Linux the unit runs whole. A part starts its own two engines, runs the two rows
// every other row stands on (the bot's own folder made before pairing, and the pairing), then its own rows in the unit's order; every other row
// is in exactly one part, and rows that need what an earlier one left are in that one's part:
//   a   the live folder's first use, then the two long rows about a slow other computer (each 3 to 5 minutes of waiting on purpose)
//   b   a bot on the other computer: files, commands, cards, the keys and Alpha's restart after them, the folder rows, what a live folder lets a bot write
//   c   git on the other computer, the link's drop, the other computer off, both started again, and the rows after that restart
import { COMPUTERS_LAST_STEPS, COMPUTERS_OFFLINE_STEP, COMPUTERS_PAIR_STEP, COMPUTERS_STEPS } from "./computers-step";
import { ENV_SHELL_STEPS } from "./env-shell-step";
import { KEYS_SYNC_STEPS } from "./keys-sync-step";
import {
  MOUNT_BIG_STEP, MOUNT_DROP_STEP, MOUNT_FILES_STEP, MOUNT_GIT_ROUTED_STEP, MOUNT_NONE_STEP, MOUNT_OFF_STEP, MOUNT_SLOW_STEP, MOUNT_STEPS, MOUNT_TOOLS_STEP,
} from "./mount-step";
import { MOVE_SESSION_STEPS } from "./move-session-step";
import { ENGINE_NO_LIVE_OPEN_STEP } from "./sync-open-trace";

/** Every row of the unit's source form, in its table's order. */
export const COMPUTERS_UNIT_STEPS: readonly string[] = [...COMPUTERS_STEPS, ...MOUNT_STEPS, ...COMPUTERS_LAST_STEPS, ...ENV_SHELL_STEPS, ...MOVE_SESSION_STEPS, ...KEYS_SYNC_STEPS];

export const COMPUTERS_PARTS = ["a", "b", "c"] as const;
export type ComputersPart = (typeof COMPUTERS_PARTS)[number];

/** What every part starts with: the rows after them need the bot's own folder and the pair. */
export const COMPUTERS_PART_START: readonly string[] = [MOUNT_NONE_STEP, COMPUTERS_PAIR_STEP];

/** Parts a and c by their rows; every other row of the unit is part b's, a new one included. */
const NAMED: Readonly<Record<"a" | "c", readonly string[]>> = {
  a: [MOUNT_FILES_STEP, MOUNT_TOOLS_STEP, MOUNT_SLOW_STEP, MOUNT_BIG_STEP],
  c: [
    MOUNT_GIT_ROUTED_STEP, MOUNT_DROP_STEP, COMPUTERS_OFFLINE_STEP, MOUNT_OFF_STEP, ENGINE_NO_LIVE_OPEN_STEP, ...COMPUTERS_LAST_STEPS,
    ...ENV_SHELL_STEPS, ...MOVE_SESSION_STEPS, ...KEYS_SYNC_STEPS,
  ],
};
const partOf = (row: string): ComputersPart => (NAMED.a.includes(row) ? "a" : NAMED.c.includes(row) ? "c" : "b");

/** The rows of one part, in the unit's order. */
export function rowsOfComputersPart(part: ComputersPart): readonly string[] {
  return COMPUTERS_UNIT_STEPS.filter((s) => COMPUTERS_PART_START.includes(s) || partOf(s) === part);
}

/** The part this run takes (MOSS_ACCEPT_COMPUTERS_PART), or undefined for the whole unit. A word that names no part is a mistake, never the whole unit. */
export function computersPart(env: NodeJS.ProcessEnv = process.env): ComputersPart | undefined {
  const said = env.MOSS_ACCEPT_COMPUTERS_PART ?? "";
  if (said === "") return undefined;
  const part = COMPUTERS_PARTS.find((p) => p === said);
  if (part === undefined) throw new Error(`MOSS_ACCEPT_COMPUTERS_PART is "${said}": the computers unit's parts are ${COMPUTERS_PARTS.join(", ")}`);
  return part;
}

/** The unit's rows in this run: the part's, or all. */
export const computersRows = (env: NodeJS.ProcessEnv = process.env): readonly string[] => { const p = computersPart(env); return p === undefined ? COMPUTERS_UNIT_STEPS : rowsOfComputersPart(p); };
