// The in-process agents' sandbox (MOSS's coding agent and lane A's `moss` subagents). They run on the embedded
// runtime with its sandbox required: Seatbelt's on macOS, bubblewrap's on Linux (the runtime names bwrap when it is
// missing, so a Linux machine with it works). Elsewhere (Windows) the runtime refuses every sandboxed tool call
// ("refusing to silently run unsandboxed"); the backends say so at detection instead, so a delegation there, on this
// computer or for another one, is refused up front with the reason, not left to fail call by call. The in-process agents
// on Windows are the exception (lane WS8, lane W8): their Bash and PowerShell are MOSS's, under the fence's Windows leg.
import { existsSync } from "node:fs";
import type { AgentDetection } from "../../contracts/agent-backend";
import { BwrapCheck, type BwrapState } from "../../fence/linux-host-checks";
import { runsFromAppImage, usernsRefusal } from "../../fence/linux-userns-hint";

const SEATBELT = "/usr/bin/sandbox-exec";

/** Linux: bubblewrap is installed and can make its namespaces here (the check fenced-process.ts runs for a fenced command, from the same places).
 *  The embedded runtime's own sandbox on Linux is bubblewrap's: with it missing or blocked (Ubuntu's AppArmor can turn user namespaces off) the runtime
 *  refuses each sandboxed tool call and never runs one unsandboxed, so this only tells the person up front, as it does on macOS. Asked at each use:
 *  a bubblewrap installed since, or the AppArmor advice followed, is found without restarting MOSS (a failed check stands for 30 s). */
const bwrapCheck = new BwrapCheck();

/** Whether the embedded runtime's sandbox can run here. On Linux the check runs beside the engine's event loop, and whoever asks waits for it. */
export async function inProcessSandboxReady(): Promise<boolean> {
  if (process.platform === "linux") return (await bwrapCheck.look()).ok;
  return process.platform === "darwin" && existsSync(SEATBELT);
}

/** Linux: what to tell a person whose bubblewrap isn't there or can't make its namespaces. Not installed: to install it. Blocked: MOSS's own hint
 *  (`usernsRefusal`: Ubuntu's restriction and the profile that allows it, or bubblewrap's own words). */
export function linuxSandboxReason(id: string, state: BwrapState): string {
  if (state.ok) return `${id} runs in a sandbox (bubblewrap) that isn't available here right now`;
  if (state.missing) return `${id} runs its commands in a sandbox that needs bubblewrap, and it isn't installed on this environment: install the bubblewrap package (on Ubuntu or Debian, sudo apt install bubblewrap; on Fedora, sudo dnf install bubblewrap), then try again. MOSS looks again by itself, so no restart is needed`;
  // An AppImage is told by the app's environment, or by the marker in a home the process names (never a guessed one).
  const mossHome = process.env.MOSS_HOME;
  const appImage = (process.env.APPIMAGE ?? "") !== "" || (mossHome !== undefined && runsFromAppImage(mossHome));
  return `${id} runs its commands in a sandbox (bubblewrap) that can't start here. ${usernsRefusal({ said: state.said, mossHome: mossHome ?? "", appImage })}`;
}

/** An in-process backend's detection where its sandbox can't run: not available, with the reason. `os` is where it is (the
 *  machine's, unless a caller says otherwise). */
export function notAvailableHere(id: string, version?: string, linux?: BwrapState, os: NodeJS.Platform = process.platform): AgentDetection {
  const where = os === "linux" ? "on Linux" : os === "win32" ? "on Windows" : os === "darwin" ? "on this Mac (its sandbox-exec is missing)" : `on ${os}`;
  // Windows (lane WS8): MOSS's coding agent and the `moss` subagent (lane W8) run their commands under MOSS's own fence there
  // (the daemon's `windowsShell` and `sandboxReady`), which needs `moss-core sandbox setup`.
  const reason = os === "win32" && (id === "moss-code" || id === "moss")
    ? `${id} runs its commands under MOSS's sandbox, which isn't set up on this environment yet: open MOSS's Settings and press the setup button under Bash for bots`
    : os === "linux"
      ? linuxSandboxReason(id, linux ?? bwrapCheck.state())
      : `${id} runs in the embedded runtime's sandbox, which is macOS-only for now: it isn't available ${where} yet`;
  return {
    installed: false, identityOk: true, versionOk: true, sandboxed: false, ...(version === undefined ? {} : { version }),
    reason,
  };
}

/** Why a session can't work here for want of its sandbox, and both ways on; undefined where one is there, or where the session has none (`open`: by its own level).
 *  Whether the agent is available at all goes by the environment's level (`detect`); this goes by the session's. `always`: it keeps its sandbox at every level (a
 *  chat), so raising the level is no way on. */
export function sandboxMissing(id: string, o: { open: boolean; ready: boolean; always?: boolean; linux?: BwrapState; os?: NodeJS.Platform }): string | undefined {
  if (o.open || o.ready) return undefined;
  const why = notAvailableHere(id, undefined, o.linux, o.os).reason!;
  return o.always === true ? why : `${why.replace(/\.$/, "")}. Or raise the level to "Ask before risky actions" or higher: there its commands run without a sandbox.`;
}
