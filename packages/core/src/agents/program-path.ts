// The path an adapter is handed for the person's own agent program. Only `CLAUDE_CODE_EXECUTABLE` is changed: on Windows an
// npm-installed `claude` is a `.cmd` shim, and the Claude adapter spawns that path itself on MOSS's Bun, which refuses a `.cmd`
// (EINVAL; see process/spawn-plan.ts), so it is handed what the shim runs (npm's shim names its target as
// `"%dp0%\node_modules\<pkg>\<file>" %*`): a native `.exe` or the `.js` entry. Every other variable, `CODEX_PATH` included,
// gets the path found as it is (measured on Windows CI: the real Codex adapter starts npm's `.cmd` shim, and the shim's launcher
// sets up the PATH and environment of the tools it vendors).
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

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

/** What to hand the adapter for the program MOSS found at `found`. Off Windows, or for anything but a `.cmd`/`.bat`,
 *  the found path as it is. */
export function startablePath(program: string, envName: string, found: string, platform: NodeJS.Platform = process.platform): StartablePath {
  if (platform !== "win32" || !SHIM_UNSAFE.has(envName) || !/\.(cmd|bat)$/i.test(found)) return { ok: true, path: found };
  let text: string;
  try {
    text = readFileSync(found, "utf8");
  } catch {
    return { ok: false, reason: `${found} can't be read to see what it runs` };
  }
  const target = shimTargetOf(text, dirname(found));
  if (target === undefined || !existsSync(target)) return { ok: false, reason: `${found} is a shim MOSS can't see the program behind, and ${envName} must name something the agent's adapter can start` };
  if (/\.(exe|js|mjs|cjs)$/i.test(target)) return { ok: true, path: target };
  return { ok: false, reason: `${found} runs ${target}, which the agent's adapter can't start (${envName})` };
}
