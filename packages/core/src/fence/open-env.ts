// What a command that runs with no sandbox (`open-level.ts`) has in its environment beside the session's own few: the names the person's signed-in tools are
// found by (their user name, the ssh agent, on Linux the session bus and its keyring, the desktop). Names only from this list: whatever else the engine was
// started with stays the engine's.
import { BASE_ENV_ALLOW } from "../agents/process/launch";

const MORE: readonly string[] = ["SSH_AUTH_SOCK", "GH_CONFIG_DIR"];

export function openEnv(from: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(from)) {
    if (typeof value === "string" && value !== "" && (BASE_ENV_ALLOW.includes(name) || MORE.includes(name) || name.startsWith("LC_"))) out[name] = value;
  }
  return out;
}
