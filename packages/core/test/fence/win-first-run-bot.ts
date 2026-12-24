// The bot of the first-run rows (win-first-run.e2e.test.ts) and its tools. Run as a program it is the other app: one Bash command of the same
// bot in a process of its own, its answer on stdout, exit 0 when the command ran.
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { windowsShellTools } from "../../src/fence/win-shell-tools";

const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
export const moss = join(home, ".moss-first-run");
const BOT = "alpha";
export const scratch = join(moss, "scratch", BOT);
export const botRoot = join(moss, "bots", BOT);
const CALLER = { kind: "session", sessionId: "first-run-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;

export function botTools(): Record<string, CoreToolDef> {
  const fence = new MossFence({ home, mossHome: moss });
  const spawner = fencedSpawner({ fence });
  return Object.fromEntries(windowsShellTools({
    spawner, caller: CALLER, kind: "bot", cwd: () => scratch, userHome: home, temp: fence.temp, mossHome: moss,
    sandbox: () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fence.forCaller(CALLER).policy(), { mossHome: moss, userHome: home, level: undefined, windows: true, ownFolders: [scratch, botRoot], pathFolders: [] }), { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" }),
  }).map((t) => [t.name, t]));
}

if (import.meta.main) {
  const r = await botTools().Bash!.run({ command: process.argv[2], timeout: 60_000 }, undefined);
  console.log(r.text);
  process.exit(r.isError ? 1 : 0);
}
