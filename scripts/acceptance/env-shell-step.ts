// The `computers` unit's shell-choice rows: a bot on Alpha runs a Bash line on Beta (the other engine, a second
// engine on the same runner) with a per-call `shell` choice. On a Windows runner Beta is the Windows environment:
// a Bash line runs in Git Bash, a PowerShell line with the choice runs, and with no Git Bash the command runs in
// PowerShell and says so. On a Mac or Linux runner Beta is that environment, and the PowerShell choice is refused
// there. The bodies are here and take the run's doors as `EnvShellDeps`; run.ts supplies them and calls the steps,
// after the restart row and before the key rows (the last of which unpairs Beta).
import type { Seen } from "./computers-step";

export const ENV_SHELL_BASH_STEP = "environments: a Bash line runs on the other environment with the shell choice given (Git Bash on Windows): its output";
export const ENV_SHELL_PS_STEP = "environments: a PowerShell line with shell \"powershell\" runs on a Windows environment: its output; on a Mac or Linux environment the choice is refused";
export const ENV_SHELL_PS_REFUSED_STEP = "environments: shell \"powershell\" on a Mac or Linux environment is refused in one plain line (on Windows it is not refused)";
export const ENV_SHELL_NO_BASH_STEP = "environments: on a Windows environment with no Git Bash, a command with no choice runs in PowerShell instead of being refused, and the answer says it ran in PowerShell";

/** The unit's shell-choice rows, in the order they run. */
export const ENV_SHELL_STEPS = [ENV_SHELL_BASH_STEP, ENV_SHELL_PS_STEP, ENV_SHELL_PS_REFUSED_STEP, ENV_SHELL_NO_BASH_STEP] as const;

/** What the run gives these rows: a Bash call on Beta through the bot (the fake provider's `ACCEPTANCE-CALL`), the
 *  runner's platform (both engines are on it), hiding Git Bash on it for one call, and failing. */
export interface EnvShellDeps {
  platform: string;
  bash(input: Record<string, unknown>): Promise<Seen | undefined>;
  /** Runs `fn` while this runner's Git Bash `bash.exe` is renamed away (the registry and the standard places then
   *  find none), putting it back after, whatever `fn` did. Fails the row when no Git Bash was there to hide. */
  hideGitBash(fn: () => Promise<void>): Promise<void>;
  fail(detail: string): never;
}

const REFUSAL = "PowerShell runs only on a Windows environment";

/** A Bash line on Beta, the shell choice given: its marker comes back, not an error. */
export async function envShellBashStep(d: EnvShellDeps): Promise<string> {
  const r = await d.bash({ command: "cd home/Beta/project && echo moss-bash-row", shell: "bash" });
  if (r === undefined) d.fail("the bot was given no result");
  if (r.isError || !r.text.includes("moss-bash-row")) d.fail(`the Bash line didn't run on Beta (isError ${r.isError}: ${r.text.slice(0, 300)})`);
  return `a Bash line with shell "bash" ran on Beta: moss-bash-row`;
}

/** A PowerShell line on Beta with the choice: on Windows it runs (a variable and a cmdlet, PowerShell's own);
 *  elsewhere the choice itself is refused. */
export async function envShellPsStep(d: EnvShellDeps): Promise<string> {
  const r = await d.bash({ command: 'cd home/Beta/project && $x = "moss-ps-row"; Write-Output $x', shell: "powershell" });
  if (r === undefined) d.fail("the bot was given no result");
  if (d.platform === "win32") {
    if (r.isError || !r.text.includes("moss-ps-row")) d.fail(`the PowerShell line didn't run on the Windows environment (isError ${r.isError}: ${r.text.slice(0, 300)})`);
    return `a PowerShell line with shell "powershell" ran on Beta (Windows): moss-ps-row`;
  }
  if (!r.isError || !r.text.includes(REFUSAL)) d.fail(`the PowerShell choice wasn't refused on this ${d.platform} environment (isError ${r.isError}: ${r.text.slice(0, 300)})`);
  return `on this ${d.platform} runner the PowerShell choice was refused on Beta: ${REFUSAL}`;
}

/** The refusal, as its own row: one plain line naming the rule, on a Mac or Linux environment. On Windows the same
 *  call is not refused (Beta is Windows here; the refusal is proven by the Mac and Linux runners' runs of this row). */
export async function envShellPsRefusedStep(d: EnvShellDeps): Promise<string> {
  const r = await d.bash({ command: "cd home/Beta/project && Write-Output moss-ps-refused-row", shell: "powershell" });
  if (r === undefined) d.fail("the bot was given no result");
  if (d.platform === "win32") {
    if (r.isError || !r.text.includes("moss-ps-refused-row")) d.fail(`on Windows the PowerShell choice was refused or lost (isError ${r.isError}: ${r.text.slice(0, 300)})`);
    return "this runner is Windows and Beta is its Windows environment, so the choice was not refused; the refusal is this row's result on the Mac and Linux runners";
  }
  const said = r.text.split("\n").filter((l) => l.includes(REFUSAL));
  if (!r.isError || said.length !== 1) d.fail(`the PowerShell choice on this ${d.platform} environment wasn't refused in one plain line (isError ${r.isError}: ${r.text.slice(0, 300)})`);
  return `shell "powershell" on the ${d.platform} environment was refused in one plain line: ${REFUSAL}`;
}

/** No Git Bash on the Windows environment: a command with no choice runs in PowerShell instead of being refused,
 *  and Beta's answer says so in one line. (On a Mac or Linux runner there is no Git Bash to hide and no fallback
 *  to prove; the row says so.) */
export async function envShellNoBashStep(d: EnvShellDeps): Promise<string> {
  if (d.platform !== "win32") return `this runner is ${d.platform}, not Windows: the no-Git-Bash fallback is this row's result on the Windows runners`;
  let seen: Seen | undefined;
  await d.hideGitBash(async () => {
    seen = await d.bash({ command: "cd home/Beta/project && Write-Output moss-no-bash-row" });
  });
  const r = seen;
  if (r === undefined) d.fail("the bot was given no result");
  if (r.isError || !r.text.includes("moss-no-bash-row")) d.fail(`with no Git Bash the command didn't run in PowerShell (isError ${r.isError}: ${r.text.slice(0, 300)})`);
  if (!r.text.includes("ran in PowerShell")) d.fail(`with no Git Bash the answer doesn't say it ran in PowerShell (${r.text.slice(0, 300)})`);
  return "with no Git Bash on Beta, a command with no choice ran in PowerShell: moss-no-bash-row, and the answer says it ran in PowerShell";
}
