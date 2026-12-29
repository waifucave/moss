// The path an adapter is handed for the person's own agent program. Only `CLAUDE_CODE_EXECUTABLE` is changed: on Windows an
// npm-installed `claude` is a `.cmd` shim, and the Claude adapter spawns that path itself on MOSS's Bun, which refuses a `.cmd`
// (EINVAL; see process/spawn-plan.ts), so it is handed what the shim runs (npm's shim names its target as
// `"%dp0%\node_modules\<pkg>\<file>" %*`): a native `.exe` or the `.js` entry. Every other variable, `CODEX_PATH` included,
// gets the path found as it is (measured on Windows CI: the real Codex adapter starts npm's `.cmd` shim, and the shim's launcher
// sets up the PATH and environment of the tools it vendors), unless `cmd.exe` would read something of that path as its own
// (`cmdReadsPath`): the shim then doesn't start, and it is refused.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cmdReadsPath, spawnPlan } from "./process/spawn-plan";

/** The variables whose adapter cannot start a `.cmd` shim. */
const SHIM_UNSAFE: ReadonlySet<string> = new Set(["CLAUDE_CODE_EXECUTABLE"]);
export type StartablePath = { ok: true; path: string } | { ok: false; reason: string };

/** The file npm's `.cmd` shim runs, from the shim's text (`%dp0%` or `%~dp0` is the shim's own folder). */
export function shimTargetOf(text: string, shimDir: string): string | undefined {
  let rel: string | undefined;
  for (const m of text.matchAll(/"%~?dp0%?\\([^"\r\n]+)"/gi)) {
    const p = m[1]!;
    if (/^node(\.exe)?$/i.test(p)) continue; // the shim's own `node.exe` beside it, not the program
    rel = p;
  }
  return rel === undefined ? undefined : resolve(shimDir, rel.split("\\").join("/"));
}

/** How a program the person has is started (`spawnPlan`), also where `cmd.exe` would read something of its path as its own (an account called "R&D"):
 *  then what npm's shim runs is started without the shim, as the shim would: its `.exe`, or its script on the `node.exe` beside the shim, else on
 *  the PATH's. A `.cmd` that isn't npm's own text is refused there, by `spawnPlan`'s sentence. */
export function programPlan(command: string, args: readonly string[], env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform): ReturnType<typeof spawnPlan> {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(command) && cmdReadsPath(command)) {
    const direct = npmShimStart(command, env);
    if (direct !== undefined) return { file: direct[0]!, args: [...direct.slice(1), ...args], verbatim: false };
  }
  return spawnPlan(command, args, platform);
}

/** The program and first argument npm's shim at `shim` starts, or undefined: not npm's text, or one of the files isn't there. */
function npmShimStart(shim: string, env: Readonly<Record<string, string | undefined>>): string[] | undefined {
  let text: string;
  try { text = readFileSync(shim, "utf8"); } catch { return undefined; }
  // npm's last line: the target alone, or on `%_prog%` with nothing between the two (a script's own `#!` options would stand there).
  const last = text.trimEnd().split(/\r?\n/).at(-1) ?? "";
  const alone = /^"%dp0%\\[^"]+\.exe"\s+%\*$/i.test(last), onNode = /& "%_prog%"\s+"%dp0%\\[^"]+" %\*$/.test(last) && /^\s*SET "_prog=node"$/im.test(text);
  // Variables a shim sets for its program would be lost.
  const sets = [...text.matchAll(/^\s*@?SET\s+"?([A-Za-z_][\w]*)=/gim)].some((m) => !["dp0", "_prog", "pathext"].includes(m[1]!.toLowerCase()));
  const target = shimTargetOf(text, dirname(shim));
  if ((!alone && !onNode) || sets || target === undefined || !existsSync(target)) return undefined;
  if (alone) return [target];
  const beside = join(dirname(shim), "node.exe");
  const path = Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1];
  const node = existsSync(beside) ? beside : Bun.which("node", { PATH: path ?? "" });
  return node !== null && /\.exe$/i.test(node) ? [node, target] : undefined;
}

/** What to hand the adapter for the program MOSS found at `found`. Off Windows, or for anything but a `.cmd`/`.bat`,
 *  the found path as it is. */
export function startablePath(program: string, envName: string, found: string, platform: NodeJS.Platform = process.platform): StartablePath {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(found) || (!SHIM_UNSAFE.has(envName) && !cmdReadsPath(found))) return { ok: true, path: found };
  let text: string;
  try {
    text = readFileSync(found, "utf8");
  } catch {
    return { ok: false, reason: `${found} can't be read to see what it runs` };
  }
  const target = shimTargetOf(text, dirname(found));
  if (target === undefined || !existsSync(target)) return { ok: false, reason: `${found} is a shim MOSS can't see the program behind, and ${envName} must name something the agent's adapter can start` };
  if ((SHIM_UNSAFE.has(envName) ? /\.(exe|js|mjs|cjs)$/i : /\.exe$/i).test(target)) return { ok: true, path: target };
  if (!SHIM_UNSAFE.has(envName)) return { ok: false, reason: `${found} can't be started by the agent's adapter: its folder's name holds a character Windows' command prompt reads as its own` };
  return { ok: false, reason: `${found} runs ${target}, which the agent's adapter can't start (${envName})` };
}
