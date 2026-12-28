// The move row of the `computers` unit (move-session-step.ts): its place in the unit and the table. The engines run in CI's
// `computers` unit; the move itself is covered in packages/core/src/agents/tests/moves.test.ts.
import { expect, test } from "bun:test";
import { ENV_SHELL_STEPS } from "./env-shell-step";
import { KEYS_SYNC_STEPS } from "./keys-sync-step";
import { PACKAGED_COMPUTERS_STEPS } from "./mount-step";
import { MOVE_SESSION_STEP, MOVE_SESSION_STEPS } from "./move-session-step";
import { SESSION_LEVEL_STEP } from "./session-level-step";
import { units } from "./shards";
import { FULL_STEPS } from "./steps";
import { KEEP_STEPS } from "./upgrade-kept-step";

test("it runs after the shell rows and before the key rows, whose last unpairs Beta; in the table it is just before the session level's row, the files', the card answers', the Settings window's, the context card's, the chat's, the talk's, the agent's terminal's, the held card's, the reply command's, the half-answered question's, the text size's, the update row's and the kept rows, so no row before it changes its number", () => {
  const rows = units().find((u) => u.id === "computers")!.rows;
  const at = rows.indexOf(MOVE_SESSION_STEP);
  expect([rows[at - 1], rows[at + MOVE_SESSION_STEPS.length]]).toEqual([ENV_SHELL_STEPS.at(-1)!, KEYS_SYNC_STEPS[0]]);
  expect(FULL_STEPS.indexOf(MOVE_SESSION_STEP)).toBe(FULL_STEPS.indexOf(KEEP_STEPS[0]!) - MOVE_SESSION_STEPS.length - 13);
  expect(FULL_STEPS[FULL_STEPS.indexOf(MOVE_SESSION_STEP) + MOVE_SESSION_STEPS.length]).toBe(SESSION_LEVEL_STEP);
  expect(FULL_STEPS.filter((x) => x === MOVE_SESSION_STEP)).toHaveLength(1);
  expect((PACKAGED_COMPUTERS_STEPS as readonly string[]).includes(MOVE_SESSION_STEP)).toBe(false);
});
