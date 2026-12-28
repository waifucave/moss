// bwrap.xml: --args reads NUL-separated options and closes the descriptor. In bubblewrap.c
// parse_args_recurse counts both these and the entire command line against MAX_ARGS (9,000).
// Multiple --args on a single invocation share that limit.
import { open, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { bwrapPlan } from "./linux-bwrap";

const MAX_ARGS = 9_000;
const PER_STAGE = 4_400;
// Leave space for the system's own mounts and the recursive binds of / and the writable roots.
export const MAX_PROJECT_MASKS = 20_000;
const tooMany = "This command needs more read-rule mounts than the Linux sandbox can set up. Nothing ran.";

/** Before the ordinary sandbox is made, each preparatory bubblewrap adds only empty
 *  folders. The next one inherits them by recursive bind. The ordinary sandbox then
 *  binds their containing trees read-only, including every empty mount. Only that last
 *  invocation runs the command, with the original namespaces, filters and broker. */
export function optionGroups(plan: Pick<ReturnType<typeof bwrapPlan>, "args" | "projectMasks">): string[][] | string {
  const { args, projectMasks } = plan;
  const groups: string[][] = [];
  let final = args;
  if (projectMasks && projectMasks.folders.length > 1000) {
    const { at, folders } = projectMasks;
    if (folders.length > MAX_PROJECT_MASKS) return tooMany;
    for (let i = 0; i < folders.length; i += PER_STAGE) {
      const group = ["--die-with-parent", "--dev-bind", "/", "/"];
      for (const d of folders.slice(i, i + PER_STAGE)) group.push("--tmpfs", d);
      groups.push(group);
    }
    final = args.slice(0, at).concat(args.slice(at + 4 * folders.length));
  }
  // Includes --args FD, optional --as-pid-1, the bus relay, shell and command.
  if (final.length + 16 > MAX_ARGS) return tooMany;
  if (groups.length === 0 && final.length < 512 && final.reduce((n, a) => n + Buffer.byteLength(a) + 1, 0) < 64 * 1024) return [];
  groups.push(final);
  return groups;
}

/** Only options go into these files. Each is unlinked before spawn, with a read-only
 *  handle at offset zero. The caller owns even a partially prepared list on error. */
export async function bwrapOptions(plan: ReturnType<typeof bwrapPlan>, dir: string, bwrap: string, broker: boolean, handles: FileHandle[]): Promise<{ argv: string[] } | { reason: string }> {
  const groups = optionGroups(plan);
  if (typeof groups === "string") return { reason: groups };
  const last = broker ? [bwrap, "--as-pid-1"] : [bwrap];
  if (!groups.length) return { argv: last.concat(plan.args) };
  const argv: string[] = [];
  try {
    for (const [i, group] of groups.entries()) {
      if (group.some(a => a.includes("\0"))) return { reason: "The Linux sandbox received an invalid path. Nothing ran." };
      const file = join(dir, "args-" + i);
      await writeFile(file, group.join("\0") + "\0", { mode: 0o600, flag: "wx" });
      handles.push(await open(file, "r"));
      await unlink(file);
      argv.push(...(i === groups.length - 1 ? last : [bwrap]), "--args", String((broker ? 6 : 4) + i));
    }
  } catch {
    return { reason: "The Linux sandbox could not prepare the read rules for this command. Nothing ran." };
  }
  return { argv };
}
