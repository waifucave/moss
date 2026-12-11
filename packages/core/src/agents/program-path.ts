// The path an adapter is handed for the person's own agent program (`CODEX_PATH`, `CLAUDE_CODE_EXECUTABLE`). On Windows an
// npm-installed CLI is a `.cmd` shim, and the adapter (a vendor SDK running on MOSS's Bun) spawns that path itself:
// Bun refuses a `.cmd` (EINVAL; see process/spawn-plan.ts). MOSS's own `--version` probe goes through `spawnPlan`, so the
// program is found and identified, then could not be started. So the adapter is handed what the shim runs: npm's shim
// names its target as `"%dp0%\node_modules\<pkg>\<file>" %*`. A native `.exe` is handed as it is; a `.js` entry only to an
// adapter that runs a `.js` with a JS runtime (the Claude SDK does), else the native binary the package carries (codex's
// vendored `codex.exe`, nested in or beside the package). Nothing else is ever a `.cmd`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** The adapters' variables that take a `.js` entry as well as a native binary. */
const JS_ENTRY_OK: ReadonlySet<string> = new Set(["CLAUDE_CODE_EXECUTABLE"]);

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

/** `<program>.exe` inside a package folder, or in the platform package npm installs beside or under it (a few levels). */
function nativeOf(pkgDir: string, program: string): string | undefined {
  const want = `${program}.exe`.toLowerCase();
  const roots = [pkgDir];
  try {
    const parent = dirname(pkgDir);
    for (const n of readdirSync(parent)) if (n !== basename(pkgDir) && n.startsWith(`${basename(pkgDir)}-`)) roots.push(join(parent, n));
  } catch {
    // no siblings to read
  }
  let seen = 0;
  const walk = (dir: string, depth: number): string | undefined => {
    if (depth > 7 || seen++ > 4000) return undefined;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return undefined;
    }
    for (const n of names) if (n.toLowerCase() === want && statSync(join(dir, n), { throwIfNoEntry: false })?.isFile()) return join(dir, n);
    for (const n of names) {
      const p = join(dir, n);
      if (statSync(p, { throwIfNoEntry: false })?.isDirectory()) {
        const hit = walk(p, depth + 1);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  for (const r of roots) {
    const hit = walk(r, 0);
    if (hit) return hit;
  }
  return undefined;
}

/** What to hand the adapter for the program MOSS found at `found`. Off Windows, or for anything but a `.cmd`/`.bat`,
 *  the found path as it is. */
export function startablePath(program: string, envName: string, found: string, platform: NodeJS.Platform = process.platform): StartablePath {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(found)) return { ok: true, path: found };
  let text: string;
  try {
    text = readFileSync(found, "utf8");
  } catch {
    return { ok: false, reason: `${found} can't be read to see what it runs` };
  }
  const target = shimTargetOf(text, dirname(found));
  if (target === undefined || !existsSync(target)) return { ok: false, reason: `${found} is a shim MOSS can't see the program behind, and ${envName} must name something the agent's adapter can start` };
  if (/\.exe$/i.test(target)) return { ok: true, path: target };
  if (/\.(js|mjs|cjs)$/i.test(target)) {
    // The package folder: the nearest one with a package.json above the entry.
    let pkg = dirname(target);
    while (!existsSync(join(pkg, "package.json")) && dirname(pkg) !== pkg && dirname(pkg).length >= dirname(found).length) pkg = dirname(pkg);
    const native = nativeOf(pkg, program);
    if (native !== undefined) return { ok: true, path: native };
    if (JS_ENTRY_OK.has(envName)) return { ok: true, path: target };
  }
  return { ok: false, reason: `${found} runs ${target}, which the agent's adapter can't start (it spawns ${envName} itself, and needs a native ${program}.exe)` };
}
