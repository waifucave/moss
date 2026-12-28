import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bwrapOptions, projectOptions } from "../../src/fence/linux-bwrap-options";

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

test("one read-only view keeps empty masked folders and binds each unaffected entry back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "moss-view-"));
  const projects = join(dir, "projects");
  const folders = Array.from({ length: 1_001 }, (_, i) => join(projects, "held " + i));
  const root = ["--ro-bind", projects, projects];
  const tail = ["--seccomp", "3", "--chdir", "/work"];
  const args = [...root, ...folders.flatMap(d => ["--tmpfs", d, "--remount-ro", d]), ...tail];
  const handles: FileHandle[] = [];
  try {
    await mkdir(projects);
    const other = join(projects, "other");
    await mkdir(other);
    await writeFile(join(other, "kept"), "data");
    for (let i = 0; i < folders.length; i += 32) await Promise.all(folders.slice(i, i + 32).map(d => mkdir(d)));
    await writeFile(join(folders[0]!, "masked"), "dummy");
    const plan = { args, held: [], projectMasks: { at: root.length, end: args.length - tail.length, folders, roots: new Map([[projects, 0]]) } };
    const view = join(dir, "view-0");
    expect(await projectOptions(plan, dir)).toEqual(["--ro-bind", view, projects, "--ro-bind", other, other, ...tail]);
    expect((await readdir(view)).length).toBe(1_002);
    expect(await readdir(join(view, "held 0"))).toEqual([]);
    expect(await readdir(join(view, "held 1000"))).toEqual([]);
    expect(await readdir(folders[0]!)).toEqual(["masked"]);
    expect(await readdir(other)).toEqual(["kept"]);
    expect(await bwrapOptions({ args: Array(9_000).fill("a"), held: [] }, dir, "bwrap", false, handles)).toMatchObject({ reason: expect.stringContaining("read-rule mounts") });
    expect(await bwrapOptions({ args: root, held: [] }, dir, "bwrap", false, handles)).toEqual({ argv: ["bwrap", ...root] });
    expect(handles).toHaveLength(0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
