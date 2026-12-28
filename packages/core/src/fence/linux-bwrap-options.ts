// bwrap.xml: --args reads NUL-separated options and closes the descriptor. In bubblewrap.c
// parse_args_recurse counts both these and the entire command line against MAX_ARGS (9,000).
// Multiple --args on a single invocation share that limit.
import { mkdir, open, readdir, readlink, symlink, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { GLOB_MASK_CAP, type bwrapPlan } from "./linux-bwrap";

const MAX_ARGS = 9_000;
const tooMany = "This command needs more read-rule mounts than the Linux sandbox can set up. Nothing ran.";
type Plan = ReturnType<typeof bwrapPlan>;

// A read-only projects/ tree with thousands of hidden folders: one private directory of
// empty names instead of a separate tmpfs mount and remount for each. Bind the unaffected
// children back from disk, with all their contents. Never copy a file or change its source.
// Only trees already bound read-only as a whole are eligible (bwrapPlan).
export async function projectOptions(plan: Plan, dir: string): Promise<string[] | string> {
  const masks = plan.projectMasks;
  if (!masks || masks.folders.length <= GLOB_MASK_CAP) return plan.args;
  const masked = new Set(masks.folders);
  const args = plan.args.slice(0, masks.at).concat(plan.args.slice(masks.end));
  for (const [root, index] of [...masks.roots].sort((a, b) => b[1] - a[1])) {
    const entries = await readdir(root, { withFileTypes: true });
    const extra: string[] = [];
    const view = join(dir, "view-" + index);
    for (const e of entries) {
      const p = join(root, e.name);
      if (masked.has(p) || e.isSymbolicLink()) continue;
      if (!e.isDirectory() && !e.isFile()) return "The Linux sandbox could not prepare a special file beside a protected folder. Nothing ran.";
      extra.push("--ro-bind", p, p);
      if (args.length + extra.length + 16 > MAX_ARGS) return tooMany;
    }
    await mkdir(view, { mode: 0o700 });
    for (let i = 0; i < entries.length; i += 32) {
      const made = await Promise.allSettled(entries.slice(i, i + 32).map(async e => {
        const path = join(root, e.name), target = join(view, e.name);
        if (masked.has(path) || e.isDirectory()) await mkdir(target, { mode: 0o700 });
        else if (e.isSymbolicLink()) await symlink(await readlink(path), target);
        else await writeFile(target, "", { mode: 0o600, flag: "wx" });
      }));
      if (made.some(r => r.status === "rejected")) return "The Linux sandbox could not prepare all the protected folders. Nothing ran.";
    }
    args.splice(index, 3, "--ro-bind", view, root, ...extra);
  }
  return args;
}

/** Pass only options, never the command, on an unlinked, read-only descriptor.
 *  Reserve room for --args FD, optional --as-pid-1, the bus relay, shell and command. */
export async function bwrapOptions(plan: Plan, dir: string, bwrap: string, broker: boolean, handles: FileHandle[]): Promise<{ argv: string[] } | { reason: string }> {
  const prefix = broker ? [bwrap, "--as-pid-1"] : [bwrap];
  try {
    const args = await projectOptions(plan, dir);
    if (typeof args === "string") return { reason: args };
    if (args.length + 16 > MAX_ARGS) return { reason: tooMany };
    if (args.some(a => a.includes("\0"))) return { reason: "The Linux sandbox received an invalid path. Nothing ran." };
    if (args.length < 512 && args.reduce((n, a) => n + Buffer.byteLength(a) + 1, 0) < 64 * 1024) return { argv: prefix.concat(args) };
    const file = join(dir, "args");
    await writeFile(file, args.join("\0") + "\0", { mode: 0o600, flag: "wx" });
    handles.push(await open(file, "r"));
    await unlink(file);
    return { argv: [...prefix, "--args", broker ? "6" : "4"] };
  } catch {
    return { reason: "The Linux sandbox could not prepare the read rules for this command. Nothing ran." };
  }
}
