// The `computers` unit in two parts, for the Windows job alone (ci.yml `computers-windows`, one runner for each): there one pair of engines
// took 37 minutes over all its rows. On a Mac and on Linux the unit runs whole. A part starts its own two engines, runs the two rows every
// other row stands on (the bot's own folder made before pairing, and the pairing), then its own rows in the unit's order; every other row is
// in exactly one part. Part a ends once Alpha's engine has restarted after its key rows; part b begins at the folder rows, which make all
// they need on Beta's disk themselves.
import {
  COMPUTERS_BASH_STEP, COMPUTERS_CARD_NO_STEP, COMPUTERS_CARD_STEP, COMPUTERS_LAST_STEPS, COMPUTERS_LOST_STEP, COMPUTERS_MOVE_STEP, COMPUTERS_PAIR_STEP, COMPUTERS_READ_STEP,
  COMPUTERS_REFUSED_STEP, COMPUTERS_REINSTALL_STEP, COMPUTERS_ROTATE_STEP, COMPUTERS_ROUTE_STEP, COMPUTERS_STEPS, COMPUTERS_WRITE_STEP,
} from "./computers-step";
import { ENV_SHELL_STEPS } from "./env-shell-step";
import { KEYS_SYNC_STEPS } from "./keys-sync-step";
import {
  MOUNT_BIG_STEP, MOUNT_CD_STEP, MOUNT_FILES_STEP, MOUNT_NONE_STEP, MOUNT_PORTS_STEP, MOUNT_RESTART_STEP, MOUNT_SLOW_STEP, MOUNT_STEPS, MOUNT_TOOLS_STEP,
} from "./mount-step";
import { MOVE_SESSION_STEPS } from "./move-session-step";

/** Every row of the unit's source form, in its table's order. */
export const COMPUTERS_UNIT_STEPS: readonly string[] = [...COMPUTERS_STEPS, ...MOUNT_STEPS, ...COMPUTERS_LAST_STEPS, ...ENV_SHELL_STEPS, ...MOVE_SESSION_STEPS, ...KEYS_SYNC_STEPS];

export const COMPUTERS_PARTS = ["a", "b"] as const;
export type ComputersPart = (typeof COMPUTERS_PARTS)[number];

/** What every part starts with: the rows after them need the bot's own folder and the pair. */
export const COMPUTERS_PART_START: readonly string[] = [MOUNT_NONE_STEP, COMPUTERS_PAIR_STEP];

const PART_A: readonly string[] = [
  COMPUTERS_READ_STEP, COMPUTERS_WRITE_STEP, COMPUTERS_BASH_STEP, COMPUTERS_REFUSED_STEP, COMPUTERS_MOVE_STEP,
  MOUNT_FILES_STEP, MOUNT_TOOLS_STEP, MOUNT_SLOW_STEP, MOUNT_BIG_STEP, MOUNT_PORTS_STEP, MOUNT_CD_STEP,
  COMPUTERS_ROUTE_STEP, COMPUTERS_CARD_STEP, COMPUTERS_CARD_NO_STEP, COMPUTERS_ROTATE_STEP, COMPUTERS_LOST_STEP, COMPUTERS_REINSTALL_STEP, MOUNT_RESTART_STEP,
];

/** The rows of one part, in the unit's order. */
export function rowsOfComputersPart(part: ComputersPart): readonly string[] {
  return COMPUTERS_UNIT_STEPS.filter((s) => COMPUTERS_PART_START.includes(s) || PART_A.includes(s) === (part === "a"));
}

/** The part this run takes (MOSS_ACCEPT_COMPUTERS_PART), or undefined for the whole unit. A word that names no part is a mistake, never the whole unit. */
export function computersPart(env: NodeJS.ProcessEnv = process.env): ComputersPart | undefined {
  const said = env.MOSS_ACCEPT_COMPUTERS_PART ?? "";
  if (said === "") return undefined;
  const part = COMPUTERS_PARTS.find((p) => p === said);
  if (part === undefined) throw new Error(`MOSS_ACCEPT_COMPUTERS_PART is "${said}": the computers unit's parts are ${COMPUTERS_PARTS.join(" and ")}`);
  return part;
}

/** The unit's rows in this run: the part's, or all. */
export const computersRows = (env: NodeJS.ProcessEnv = process.env): readonly string[] => { const p = computersPart(env); return p === undefined ? COMPUTERS_UNIT_STEPS : rowsOfComputersPart(p); };
