// The shell a coding session's settings-file command hooks run in, named to the agent runtime (`Options.hookShellPath`, from runtime 0.0.105). On Windows it is Git for
// Windows' bash from its two fixed places (`windowsHookShell`: the shell MOSS's own hooks and the Bash tool use, never found through the PATH). Where there is none, or on
// another system, or on a runtime that doesn't take the option, nothing is named and the runtime's own default stands.
import { windowsHookShell, type RunShell } from "../fence/spawn";
import { HOOK_SHELL_RUNTIME_MIN, runtimeAtLeast } from "./versions";

export function hookShellPathFor(o: {
  runtime: string;
  platform?: NodeJS.Platform;
  windows?: () => { shell: RunShell; argv: (command: string) => string[] };
}): string | undefined {
  if ((o.platform ?? process.platform) !== "win32" || !runtimeAtLeast(o.runtime, HOOK_SHELL_RUNTIME_MIN)) return undefined;
  const w = (o.windows ?? windowsHookShell)();
  return w.shell === "git-bash" ? w.argv("")[0] : undefined;
}
