// Why a file tool's call of one of MOSS's own agents may not run under the session's fence, by where each path really is: the deny
// rules match a path as written, so a link from the root into a denied folder would pass them. Shared by MOSS's coding agent
// (`moss-code/backend.ts`) and the in-process one (`runtime-sdk/turn-loop/subagent-backend.ts`).
import { isAbsolute } from "node:path";
import { holdsMemory, homeReach, reachesInside, reallyInside } from "./memory";

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "NotebookRead"]);
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** The fixed folder an absolute glob pattern starts in (`/a/b/**` is `/a/b`), or undefined for a relative one. */
function globRoot(pattern: string): string | undefined {
  if (!isAbsolute(pattern)) return undefined;
  const parts = pattern.split(/[\\/]/);
  const fixed: string[] = [];
  for (const part of parts) {
    if (/[*?[{]/.test(part)) break;
    fixed.push(part);
  }
  return fixed.join("/") || "/";
}

/** Why a file tool's call may not run under the fence, or undefined: a read or search reaching a read-denied folder
 *  (inside it, or a search from a folder that holds one), a write into a write-denied one, each as it really is.
 *  `memory`: the session's own memory folder in the MOSS home, open to it. */
export function fileToolRefusal(input: { tool_name?: unknown; tool_input?: unknown }, fence: { denyRead: readonly string[]; denyWrite: readonly string[]; ownScratch?: string }, root: string, memory?: string): string | undefined {
  const name = typeof input.tool_name === "string" ? input.tool_name : "";
  const args = (input.tool_input ?? {}) as Record<string, unknown>;
  if (!READ_TOOLS.has(name) && !WRITE_TOOLS.has(name)) return undefined;
  const paths: { path: string; search: boolean }[] = [];
  for (const key of ["file_path", "notebook_path", "path"]) {
    if (typeof args[key] === "string" && args[key] !== "") paths.push({ path: args[key] as string, search: name === "Glob" || name === "Grep" });
  }
  if ((name === "Glob" || name === "Grep") && paths.length === 0) paths.push({ path: root, search: true });
  // Glob's pattern, and Grep's `glob`, may be absolute: their fixed folder is searched (Grep's `pattern` is a regex).
  const globs = [name === "Glob" ? args["pattern"] : undefined, name === "Grep" ? args["glob"] : undefined];
  for (const g of globs) {
    const at = typeof g === "string" ? globRoot(g) : undefined;
    if (at !== undefined) paths.push({ path: at, search: true });
  }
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
