// The engine never looks into a live folder itself (src/fence/live-folder.ts, lane MNM): a live folder's files are served
// by this engine, so its own look there waits on itself. Known by path, walked around, and never removed with a bot.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveWithinAny } from "../../src/agent/paths";
import { canonicalPath, linksOnTheWay } from "../../src/fence/canonical";
import { InLiveFolder, inLiveFolder, removeOwnFolder } from "../../src/fence/live-folder";
import { LiveMounts, liveMounts } from "../../src/fence/live-mounts";
import { assertDaemonPathAccess } from "../../src/runtime-sdk/daemon-path-fence";

const dirs: string[] = [];
afterEach(() => {
  for (const p of liveMounts.points()) liveMounts.remove(p);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A bot's scratch folder with `home/Beta` standing for a live folder (a plain folder here: what the rows need is that
 *  the engine never touches what is under it). */
function scratch(): { root: string; point: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "live-folder-")));
  dirs.push(root);
  const point = join(root, "home", "Beta");
  mkdirSync(join(point, "project"), { recursive: true });
  writeFileSync(join(point, "project", "tools.md"), "Beta's file\n");
  return { root, point };
}

describe("a live folder is known by its path", () => {
  test("absolute, relative to the scratch folder, through a link, and nothing else", () => {
    const { root, point } = scratch();
    liveMounts.add({ point, computer: "Beta", session: "s1" });
    symlinkSync(join(root, "home"), join(root, "via"));
    expect(inLiveFolder(join(point, "project", "tools.md"))).toBe(true);
    expect(inLiveFolder(point)).toBe(true);
    expect(inLiveFolder("home/Beta/project/tools.md", root)).toBe(true);
    expect(inLiveFolder(join(root, "via", "Beta", "x"))).toBe(true);
    expect(inLiveFolder(join(root, "home", "Betamax", "x"))).toBe(false);
    expect(inLiveFolder(join(root, "notes.md"))).toBe(false);
    expect(inLiveFolder("notes.md", root)).toBe(false);
  });

  test("on Windows, home\\<Environment>\\… relative to the scratch folder, in any case", () => {
    const m = new LiveMounts();
    m.add({ point: "C:\\s\\bot\\home\\Studio", computer: "Studio", session: "s1" });
    expect(inLiveFolder("home\\studio\\a.txt", "C:\\s\\bot", m, "windows")).toBe(true);
    expect(inLiveFolder("home\\Other\\a.txt", "C:\\s\\bot", m, "windows")).toBe(false);
  });

  test("with no live folder, nothing is one", () => {
    const { root } = scratch();
    expect(inLiveFolder("home/Beta/project/tools.md", root)).toBe(false);
  });
});

describe("the engine's own file calls leave a live folder alone", () => {
  test("the daemon's path check refuses a live folder's file before any disk call; others pass", () => {
    const { root, point } = scratch();
    liveMounts.add({ point, computer: "Beta", session: "s1" });
    expect(() => assertDaemonPathAccess(join(root, "moss-home"), join(point, "project", "tools.md"), "/")).toThrow(InLiveFolder);
    expect(() => assertDaemonPathAccess(join(root, "moss-home"), "home/Beta/project/tools.md", root)).toThrow(InLiveFolder);
    expect(() => assertDaemonPathAccess(join(root, "moss-home"), join(root, "notes.md"), "/")).not.toThrow();
  });

  test("a file tool's path in a live folder isn't resolved on this disk (the diff and diagnostics hooks skip it)", () => {
    const { root, point } = scratch();
    liveMounts.add({ point, computer: "Beta", session: "s1" });
    expect(() => resolveWithinAny([root], "home/Beta/project/tools.md")).toThrow(InLiveFolder);
    expect(resolveWithinAny([root], "notes.md")).toBe(join(root, "notes.md"));
  });

  test("the fence's walks stop before the point: a link there is not followed", () => {
    const { root } = scratch();
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere);
    const point = join(root, "home", "Gamma");
    symlinkSync(elsewhere, point);
    expect(canonicalPath(join(point, "a.txt"))).toBe(join(elsewhere, "a.txt"));
    expect(linksOnTheWay(join(point, "a.txt"))).toEqual([point]);
    liveMounts.add({ point, computer: "Gamma", session: "s1" });
    expect(canonicalPath(join(point, "a.txt"))).toBe(join(point, "a.txt"));
    expect(linksOnTheWay(join(point, "a.txt"))).toEqual([]);
  });
});

describe("removing a bot's folder", () => {
  test("deleting a bot whose live folder is still mounted leaves the other environment's files untouched", () => {
    const { root, point } = scratch();
    writeFileSync(join(root, "notes.md"), "the bot's own\n");
    mkdirSync(join(root, "work", "deep"), { recursive: true });
    writeFileSync(join(root, "work", "deep", "a.txt"), "x");
    liveMounts.add({ point, computer: "Beta", session: "s1" });
    const lines: string[] = [];
    removeOwnFolder(root, (l) => lines.push(l));
    expect(readFileSync(join(point, "project", "tools.md"), "utf8")).toBe("Beta's file\n");
    expect([existsSync(join(root, "notes.md")), existsSync(join(root, "work"))]).toEqual([false, false]);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain(point);
  });

  test("with nothing mounted, the whole folder goes; a link in it is removed, never followed", () => {
    const { root } = scratch();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "live-folder-outside-")));
    dirs.push(outside);
    writeFileSync(join(outside, "keep.txt"), "kept");
    symlinkSync(outside, join(root, "link"));
    const lines: string[] = [];
    removeOwnFolder(root, (l) => lines.push(l));
    expect([existsSync(root), readFileSync(join(outside, "keep.txt"), "utf8"), lines]).toEqual([false, "kept", []]);
  });
});
