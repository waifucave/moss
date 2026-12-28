import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bwrapOptions, MAX_PROJECT_MASKS, optionGroups } from "../../src/fence/linux-bwrap-options";

test("one options descriptor after the filter and any relay pipes, with no file left behind", async () => {
  const dir = await mkdtemp(join(tmpdir(), "moss-options-"));
  const handles: FileHandle[] = [];
  try {
    const args = Array.from({ length: 1_000 }, (_, i) => ["--ro-bind", "/dev/null", "/file with spaces/" + i]).flat();
    for (const broker of [false, true]) {
      expect(await bwrapOptions({ args, held: [] }, dir, "/usr/bin/bwrap", broker, handles)).toEqual({
        argv: ["/usr/bin/bwrap", ...(broker ? ["--as-pid-1"] : []), "--args", broker ? "6" : "4"],
      });
      expect(await handles.at(-1)!.readFile("utf8")).toEqual(args.join("\0") + "\0");
      expect(await readdir(dir)).toEqual([]);
    }
    expect(await bwrapOptions({ args: [...args, "bad\0name"], held: [] }, dir, "bwrap", false, handles)).toHaveProperty("reason");
  } finally { await Promise.all(handles.map(h => h.close())); await rm(dir, { recursive: true, force: true }); }
});

test("each bubblewrap is below its total argument limit and all folder masks reach it", () => {
  const folders = Array.from({ length: MAX_PROJECT_MASKS }, (_, i) => "/h/projects/" + i);
  const root = ["--ro-bind", "/h/projects", "/h/projects"];
  const tail = ["--seccomp", "3", "--chdir", "/work"];
  const args = [...root, ...folders.flatMap(d => ["--tmpfs", d, "--remount-ro", d]), ...tail];
  const groups = optionGroups({ args, projectMasks: { at: root.length, folders } });
  if (typeof groups === "string") throw new Error(groups);
  expect(groups.at(-1)).toEqual([...root, ...tail]);
  expect(groups.slice(0, -1).flatMap(g => g.filter((_, i) => g[i - 1] === "--tmpfs"))).toEqual(folders);
  for (const g of groups) expect(g.length + groups.length * 3 + 16).toBeLessThan(9_000);
  expect(optionGroups({ args, projectMasks: { at: root.length, folders: [...folders, "/h/projects/extra"] } })).toContain("read-rule mounts");
  expect(optionGroups({ args })).toContain("read-rule mounts");
  expect(optionGroups({ args: root })).toEqual([]);
});
