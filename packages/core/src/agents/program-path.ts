// The path an adapter is handed for the person's own agent program. Only `CLAUDE_CODE_EXECUTABLE` is changed: on Windows an
// npm-installed `claude` is a `.cmd` shim, and the Claude adapter spawns that path itself on MOSS's Bun, which refuses a `.cmd`
// (EINVAL; see process/spawn-plan.ts), so it is handed what the shim runs (npm's shim names its target as
// `"%dp0%\node_modules\<pkg>\<file>" %*`): a native `.exe` or the `.js` entry. Every other variable, `CODEX_PATH` included,
// gets the path found as it is (measured on Windows CI: the real Codex adapter starts npm's `.cmd` shim, and the shim's launcher
// sets up the PATH and environment of the tools it vendors), unless the shim can't start from there: npm's names its own folder
// without quotes, where an "&" or a "^" is read. That one is refused.
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { findOnPath, isFile } from "../platform/find-program";
import { cmdReadsPath } from "./process/spawn-plan";

/** What npm's shim would read in its own folder's name (an "!" and a "%" it doesn't). */
const SHIM_READS = /[&^]/;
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

/** npm's own `.cmd` (cmd-shim 8), whole, but for the program it is for: a script on node, or a program of its own. */
const HEAD = ["@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", ""].join("\r\n");
const ON_NODE = [
  "", 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\',
].join("\r\n");
function npmEntry(text: string): { entry: string; onNode: boolean } | undefined {
  for (const [before, after, onNode] of [[HEAD + ON_NODE, '" %*\r\n', true], [`${HEAD}"%dp0%\\`, '"   %*\r\n', false]] as const) {
    if (!text.startsWith(before) || !text.endsWith(after)) continue;
    const entry = text.slice(before.length, text.length - after.length);
    if (/^[^"%\r\n]+$/.test(entry) && (onNode || /\.exe$/i.test(entry))) return { entry, onNode };
  }
  return undefined;
}

/** What to start for a program the person has, before its arguments (`spawnPlan` then says how): the program, or, where `cmd.exe` would read something of
 *  a `.cmd`'s path as its own (an account called "R&D"), what npm's shim runs, without the shim: its `.exe`, or its script on the `node.exe` beside the
 *  shim, else on the PATH's. Only for npm's text as npm writes it: a `.cmd` with a line of somebody's own stays what it is, and `spawnPlan` refuses it there. */
export async function programStart(command: string, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform): Promise<[string, ...string[]]> {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(command) || !cmdReadsPath(command)) return [command];
  const npm = npmEntry(await readFile(command, "utf8").catch(() => ""));
  if (npm === undefined) return [command];
  const target = resolve(dirname(command), npm.entry.split("\\").join("/"));
  if (!(await isFile(target))) return [command];
  if (!npm.onNode) return [target];
  const beside = join(dirname(command), "node.exe");
  const path = Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1];
  const node = (await isFile(beside)) ? beside : await findOnPath("node", path, { windows: true, extensions: [".exe"] });
  return node === undefined ? [command] : [node, target];
}

/** What to hand the adapter for the program MOSS found at `found`. Off Windows, or for anything but a `.cmd`/`.bat`,
 *  the found path as it is. */
export async function startablePath(program: string, envName: string, found: string, platform: NodeJS.Platform = process.platform): Promise<StartablePath> {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(found) || (!SHIM_UNSAFE.has(envName) && !SHIM_READS.test(found))) return { ok: true, path: found };
  let text: string;
  try {
    text = await readFile(found, "utf8");
  } catch {
    return { ok: false, reason: `${found} can't be read to see what it runs` };
  }
  const target = shimTargetOf(text, dirname(found));
  if (target === undefined || !(await isFile(target))) return { ok: false, reason: `${found} is a shim MOSS can't see the program behind, and ${envName} must name something the agent's adapter can start` };
  if ((SHIM_UNSAFE.has(envName) ? /\.(exe|js|mjs|cjs)$/i : /\.exe$/i).test(target)) return { ok: true, path: target };
  if (!SHIM_UNSAFE.has(envName)) return { ok: false, reason: `${found} can't be started by the agent's adapter: its folder's name holds a character Windows' command prompt reads as its own` };
  return { ok: false, reason: `${found} runs ${target}, which the agent's adapter can't start (${envName})` };
}
