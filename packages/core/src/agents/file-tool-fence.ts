// Why a file tool's call of one of MOSS's own agents may not run under the session's fence, by where each path really is: the deny
// rules match a path as written, so a link from the root into a denied folder would pass them. Shared by MOSS's coding agent
// (`moss-code/backend.ts`) and the in-process one (`runtime-sdk/turn-loop/subagent-backend.ts`).
import { isAbsolute, join } from "node:path";
import { holdsMemory, homeReach, reachesInside, reallyInside } from "./memory";

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "NotebookRead"]);
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** The fixed folder an absolute glob pattern starts in (`/a/b/**` is `/a/b`), or undefined for a relative one. */
function globRoot(pattern: string): string | undefined {
  return isAbsolute(pattern) ? fixedPart(pattern) || "/" : undefined;
}

function fixedPart(pattern: string): string {
  const parts = pattern.split(/[\\/]/);
  const fixed: string[] = [];
  for (const part of parts) {
    if (/[*?[{]/.test(part)) break;
    fixed.push(part);
  }
  return fixed.join("/");
}

/** The paths a file tool's call names, as written: a search's folder (the session's, when it names none) and the fixed folder its pattern
 *  starts in. `[]` for any other tool. `relative`: a relative pattern's too, from the folder it is searched in (`../**` leads out of it). */
export function filePathsOf(input: { tool_name?: unknown; tool_input?: unknown }, root: string, o: { relative?: boolean } = {}): { path: string; search: boolean }[] {
  const name = typeof input.tool_name === "string" ? input.tool_name : "";
  const args = (input.tool_input ?? {}) as Record<string, unknown>;
  if (!READ_TOOLS.has(name) && !WRITE_TOOLS.has(name)) return [];
  const search = name === "Glob" || name === "Grep";
  const paths: { path: string; search: boolean }[] = [];
  for (const key of ["file_path", "notebook_path", "path"]) {
    if (typeof args[key] === "string" && args[key] !== "") paths.push({ path: args[key] as string, search });
  }
  if (search && paths.length === 0) paths.push({ path: root, search: true });
  const base = paths[0]?.path ?? root;
  // Glob's pattern, and Grep's `glob`, may be absolute: their fixed folder is searched (Grep's `pattern` is a regex).
  const globs = [name === "Glob" ? args["pattern"] : undefined, name === "Grep" ? args["glob"] : undefined];
  for (const g of globs) {
    if (typeof g !== "string") continue;
    const at = globRoot(g) ?? (o.relative === true ? join(base, fixedPart(g)) : undefined);
    if (at !== undefined) paths.push({ path: at, search: true });
  }
  return paths;
}

/** Why a file tool's call may not run under the fence, or undefined: a read or search reaching a read-denied folder
 *  (inside it, or a search from a folder that holds one), a write into a write-denied one, each as it really is.
 *  `memory`: the session's own memory folder in the MOSS home, open to it. */
export function fileToolRefusal(input: { tool_name?: unknown; tool_input?: unknown }, fence: { denyRead: readonly string[]; denyWrite: readonly string[]; ownScratch?: string }, root: string, memory?: string): string | undefined {
  const name = typeof input.tool_name === "string" ? input.tool_name : "";
  const paths = filePathsOf(input, root);
  const denied = WRITE_TOOLS.has(name) ? fence.denyWrite : fence.denyRead;
  for (const { path, search } of paths) {
    for (const folder of denied) {
      if (folder.includes("*")) continue; // a pattern item: its whole folder is denied by name too
      // The bot's own work folder, as the session's root: carved out of the denial that holds it (`withHomeDenied`).
      if (fence.ownScratch !== undefined && reachesInside(fence.ownScratch, folder) && reallyInside(path, fence.ownScratch, root)) continue;
      if (memory !== undefined && holdsMemory(folder, memory) && reallyInside(path, memory, root)) continue;
      const reach = homeReach(folder, path, root);
      if (reach === "inside" || (search && reach === "holds")) return `${name} was not run: ${path} reaches a folder agents may not touch.`;
    }
  }
  return undefined;
}
