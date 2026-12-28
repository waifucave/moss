// The shell-choice rows of the `computers` unit (env-shell-step.ts): their list and place in the table and the
// unit, and the rows' bodies over a fake Beta. The engines themselves run in CI's `computers` unit.
import { expect, test } from "bun:test";
import { COMPUTERS_BOTH_RESTART_STEP, COMPUTERS_LAST_STEPS, type Seen } from "./computers-step";
import {
  ENV_SHELL_BASH_STEP, ENV_SHELL_NO_BASH_STEP, ENV_SHELL_PS_REFUSED_STEP, ENV_SHELL_PS_STEP, ENV_SHELL_STEPS,
  envShellBashStep, envShellNoBashStep, envShellPsRefusedStep, envShellPsStep, type EnvShellDeps,
} from "./env-shell-step";
import { KEYS_ARRIVE_STEP, KEYS_SYNC_STEPS } from "./keys-sync-step";
import { MOUNT_STEPS } from "./mount-step";
import { MOVE_SESSION_STEPS } from "./move-session-step";
import { units } from "./shards";
import { FULL_STEPS, stepNumber } from "./steps";
import { KEEP_STEPS } from "./upgrade-kept-step";
import { SCROLL_BARS_STEP } from "./scroll-bars-step";
import { COMPUTERS_STEPS } from "./computers-step";

test("the shell rows run in the unit after the restart row and before the move and key rows, and in the table just before the move row, the session level's, the files', the card answers', the Settings window's, the context card's, the chat's, the talk's, the agent's terminal's, the held card's, the reply command's, the half-answered question's, the text size's, the update row's and the kept rows; no earlier row changes its number", () => {
  expect([...ENV_SHELL_STEPS]).toEqual([ENV_SHELL_BASH_STEP, ENV_SHELL_PS_STEP, ENV_SHELL_PS_REFUSED_STEP, ENV_SHELL_NO_BASH_STEP]);
  const rows = units().find((u) => u.id === "computers")!.rows;
  const at = rows.indexOf(COMPUTERS_BOTH_RESTART_STEP);
  expect(rows.slice(at + 1, at + 1 + ENV_SHELL_STEPS.length)).toEqual([...ENV_SHELL_STEPS]);
  expect(rows.slice(at + 1 + ENV_SHELL_STEPS.length)).toEqual([...MOVE_SESSION_STEPS, ...KEYS_SYNC_STEPS]);
  expect(rows.slice(0, at + 1)).toEqual([...COMPUTERS_STEPS, ...MOUNT_STEPS, ...COMPUTERS_LAST_STEPS]);
  expect(rows.at(-1)).toBe(KEYS_SYNC_STEPS.at(-1));
  const numbers = ENV_SHELL_STEPS.map((s) => stepNumber(FULL_STEPS, s));
  expect(numbers).toEqual(ENV_SHELL_STEPS.map((s) => FULL_STEPS.indexOf(s) + 1));
  expect(numbers[0]).toBe(stepNumber(FULL_STEPS, SCROLL_BARS_STEP) + 1);
  expect(numbers.slice(1).map((n, i) => n - numbers[i]!)).toEqual([1, 1, 1]);
  expect(FULL_STEPS.indexOf(ENV_SHELL_NO_BASH_STEP)).toBe(FULL_STEPS.indexOf(KEEP_STEPS[0]!) - MOVE_SESSION_STEPS.length - 14);
  for (const s of ENV_SHELL_STEPS) expect(FULL_STEPS.filter((x) => x === s)).toHaveLength(1);
});

// ── a fake Beta: a Bash line runs, the PowerShell choice runs only on Windows ──
function world(o: { platform?: string; hiddenRuns?: boolean } = {}) {
  const calls: Record<string, unknown>[] = [];
  const d: EnvShellDeps = {
    platform: o.platform ?? "win32",
    bash: async (input) => {
      calls.push(input);
      const command = String(input.command);
      if (input.shell === "powershell" && d.platform !== "win32") return { text: "Error: refused: PowerShell runs only on a Windows environment; this one is macOS", isError: true };
      const marker = /echo (\S+)|Write-Output (\S+)|"(\S+)"/.exec(command);
      const word = command.includes("moss-no-bash-row") && o.hiddenRuns === false ? undefined : (marker?.[1] ?? marker?.[2] ?? marker?.[3] ?? "moss-ps-row");
      return { text: word === undefined ? "Write-Output: command not found" : `${word}\n`, isError: word === undefined };
    },
    hideGitBash: async (fn) => { calls.push({ hidden: true }); await fn(); calls.push({ hidden: false }); },
    fail: (detail) => { throw new Error(detail); },
  };
  return { d, calls };
}

test("a Bash line with the choice runs and its marker comes back", async () => {
  const { d, calls } = world();
  expect(await envShellBashStep(d)).toContain("moss-bash-row");
  expect(calls[0]).toMatchObject({ shell: "bash" });
});

test("a PowerShell line with the choice runs on Windows and is refused elsewhere, in the row's own words", async () => {
  const win = world({ platform: "win32" });
  expect(await envShellPsStep(win.d)).toContain("moss-ps-row");
  expect(win.calls[0]).toMatchObject({ shell: "powershell" });
  const mac = world({ platform: "darwin" });
  expect(await envShellPsStep(mac.d)).toContain("was refused on Beta");
});

test("the refusal row: one plain line off Windows, not refused on Windows", async () => {
  const mac = world({ platform: "linux" });
  expect(await envShellPsRefusedStep(mac.d)).toContain("one plain line");
  const win = world({ platform: "win32" });
  const withNote: EnvShellDeps = {
    ...win.d,
    bash: async () => ({ text: "moss-ps-refused-row\nmoss: ran in PowerShell (no Git Bash here)\n", isError: false }),
  };
  expect(await envShellPsRefusedStep(withNote)).toContain("not refused");
});

test("with no Git Bash the command runs in PowerShell and says so; off Windows the row says where it is proven", async () => {
  const win = world({ platform: "win32" });
  const saying: EnvShellDeps = {
    ...win.d,
    bash: async (input) => {
      expect(input.shell).toBeUndefined();
      return { text: "moss-no-bash-row\nmoss: ran in PowerShell (no Git Bash here)\n", isError: false };
    },
  };
  expect(await envShellNoBashStep(saying)).toContain("ran in PowerShell");
  const silent: EnvShellDeps = { ...win.d, bash: async () => ({ text: "moss-no-bash-row\n", isError: false }) };
  await expect(envShellNoBashStep(silent)).rejects.toThrow("doesn't say it ran in PowerShell");
  const refused: EnvShellDeps = { ...win.d, bash: async () => ({ text: "Error: refused: Git for Windows' bash isn't installed", isError: true }) };
  await expect(envShellNoBashStep(refused)).rejects.toThrow("didn't run in PowerShell");
  expect(await envShellNoBashStep(world({ platform: "linux" }).d)).toContain("not Windows");
});
