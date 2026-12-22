// The engine's live mounts (src/fence/live-mounts.ts, lane XC's slice c): no walker the engine depends on enters one,
// and a file tool given a mount's real path goes to the computer that holds it.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRunLaterPlaces } from "../../src/approvals/ordinary-paths";
import { LiveMounts, liveFolderOf, liveMounts } from "../../src/fence/live-mounts";
import { TreeRouter } from "../../src/tree/route";
import { hostOs } from "../../src/tree/names";

const dirs: string[] = [];
afterEach(() => {
  for (const p of liveMounts.points()) liveMounts.remove(p);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("live mounts", () => {
  test("a tree path for a path under a mount; nothing for a sibling or a relative path", () => {
    const m = new LiveMounts();
    m.add({ point: "/s/bot/home/Studio", computer: "Studio", session: "s1" });
    expect(m.treePathOf("/s/bot/home/Studio", "linux")).toBe("home/Studio");
    expect(m.treePathOf("/s/bot/home/Studio/a/b.txt", "linux")).toBe("home/Studio/a/b.txt");
    expect(m.treePathOf("/s/bot/home/StudioX/a", "linux")).toBeUndefined();
    expect(m.treePathOf("home/Studio/a", "linux")).toBeUndefined();
    const r0 = m.revision;
    m.remove("/s/bot/home/Studio");
    expect([m.revision > r0, m.points()]).toEqual([true, []]);
  });

  test("a path that reaches a mount through a link, or (macOS) in another case, is still its tree path; nothing under the mount is looked at", () => {
    if (process.platform === "win32") return;
    const root = realpathSync(mkdtempSync(join(tmpdir(), "live-mounts-")));
    dirs.push(root);
    const point = join(root, "scratch", "home", "Studio");
    mkdirSync(point, { recursive: true });
    symlinkSync(join(root, "scratch", "home"), join(root, "via"));
    const m = new LiveMounts();
    m.add({ point, computer: "Studio", session: "s1" });
    const seen: string[] = [];
    const fs = { lstat: (p: string) => (seen.push(p), (require("node:fs") as typeof import("node:fs")).lstatSync(p)), readlink: (p: string) => (require("node:fs") as typeof import("node:fs")).readlinkSync(p) };
    expect(m.treePathOf(join(root, "via", "Studio", "a", "b.txt"), hostOs(), fs)).toBe("home/Studio/a/b.txt");
    expect(seen.some((p) => p.startsWith(point))).toBe(false);
    if (hostOs() === "macos") {
      expect(m.treePathOf(join(root, "scratch", "HOME", "studio", "x"), "macos")).toBe("home/Studio/x");
      expect(m.isPoint(join(root, "scratch", "home", "STUDIO"), "macos")).toBe(true);
    }
    expect(m.isPoint(join(root, "scratch", "home", "STUDIO"), "linux")).toBe(false);
    expect(m.treePathOf(join(root, "scratch", "other.txt"), hostOs())).toBeUndefined();
  });

  test("the repository-config scan never enters a live mount point (a repo inside it is not looked at); without the mount, it is", () => {
    if (process.platform === "win32") return;
    const root = realpathSync(mkdtempSync(join(tmpdir(), "live-mounts-")));
    dirs.push(root);
    const point = join(root, "home", "Studio");
    mkdirSync(join(point, "repo", ".git"), { recursive: true });
    writeFileSync(join(point, "repo", ".git", "config"), "[core]\n\thooksPath = hooks-here\n");
    mkdirSync(join(root, "mine", ".git"), { recursive: true });
    writeFileSync(join(root, "mine", ".git", "config"), "[core]\n\thooksPath = hooks-here\n");
    const o = { home: root, os: hostOs() };
    const before = gitRunLaterPlaces(root, o).places;
    expect(before.some((p) => p.startsWith(point))).toBe(true);
    liveMounts.add({ point, computer: "Studio", session: "s1" });
    const after = gitRunLaterPlaces(root, o);
    expect(after.places.some((p) => p.startsWith(point))).toBe(false);
    expect(after.places.some((p) => p.startsWith(join(root, "mine")))).toBe(true);
    expect(gitRunLaterPlaces(join(point, "repo"), o).places).toEqual([]);
  });

  test("the router maps a file tool's mount path to the tree path and sends it to that environment", () => {
    const r = new TreeRouter({
      directory: {
        self: () => "Alpha",
        get: (n) => (n === "Alpha" || n === "Studio" ? { name: n, aliases: [], online: true, level: "ask-risky" as never } : undefined),
      },
      resolve: (p) => ({ computer: p.split("/")[1]!, path: `/real/${p}` }),
      mountTreePath: (p) => (p.startsWith("/s/bot/home/Studio/") ? `home/Studio/${p.slice("/s/bot/home/Studio/".length)}` : undefined),
    }, { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" }, { shell: "by-folder" });
    expect(r.route("Read", { file_path: "/s/bot/home/Studio/notes.md" })).toEqual({ kind: "other", computer: "Studio", online: true });
    expect(r.route("Read", { file_path: "/s/bot/mine.md" })).toEqual({ kind: "local" });
  });
});

describe("liveFolderOf: whose live folder a path is in, by its text", () => {
  test("a path in <scratch>/home/<Environment>, absolute or relative to the scratch folder, on each system's spelling", () => {
    expect(liveFolderOf("/s/bot/home/Studio/a/b.txt", ["/s/bot"], "linux", ["Studio"])).toBe("Studio");
    expect(liveFolderOf("/s/bot/home/Studio", ["/s/bot"], "linux", ["Studio"])).toBe("Studio");
    expect(liveFolderOf("home/Studio/a", ["/s/bot"], "linux", ["Studio"])).toBe("Studio");
    expect(liveFolderOf("/S/BOT/HOME/studio/a", ["/s/bot"], "macos", ["Studio"])).toBe("Studio"); // APFS compares names without case
    expect(liveFolderOf("/S/BOT/home/studio/a", ["/s/bot"], "linux", ["Studio"])).toBeUndefined(); // ext4 does not
    expect(liveFolderOf("C:\\Moss\\scratch\\luna\\home\\Beta\\project", ["C:\\Moss\\scratch\\luna"], "windows", ["Beta"])).toBe("Beta");
    expect(liveFolderOf("c:/moss/SCRATCH/luna/home/beta/project", ["C:\\Moss\\scratch\\luna"], "windows", ["Beta"])).toBe("Beta");
    expect(liveFolderOf("home\\Beta\\project", ["C:\\Moss\\scratch\\luna"], "windows", ["Beta"])).toBe("Beta");
    expect(liveFolderOf("home/Beta/project", ["C:\\Moss\\scratch\\luna"], "windows", ["Beta"])).toBe("Beta");
  });

  test("the scratch folder as it really is counts too; `..` is resolved by text", () => {
    expect(liveFolderOf("/real/s/bot/home/Studio/x", ["/link/bot", "/real/s/bot"], "linux", ["Studio"])).toBe("Studio");
    expect(liveFolderOf("/s/bot/home/Studio/../../x", ["/s/bot"], "linux", ["Studio"])).toBeUndefined();
    expect(liveFolderOf("home/../home/Studio/x", ["/s/bot"], "linux", ["Studio"])).toBe("Studio");
  });

  test("nothing for a path elsewhere, the home folder itself, a name that is no environment, or ~ and drive-relative forms", () => {
    const at = (p: string, os: "linux" | "windows" = "linux") => liveFolderOf(p, [os === "windows" ? "C:\\s\\bot" : "/s/bot"], os, ["Studio", "Beta"]);
    expect(at("/s/bot/notes.md")).toBeUndefined();
    expect(at("/s/bot/home")).toBeUndefined();
    expect(at("/s/bot/home/")).toBeUndefined();
    expect(at("/s/bot/home/Other/x")).toBeUndefined();
    expect(at("/s/bot/homeStudio/x")).toBeUndefined();
    expect(at("/s/other/home/Studio/x")).toBeUndefined();
    expect(at("~/home/Studio/x")).toBeUndefined();
    expect(at("D:x", "windows")).toBeUndefined();
    expect(at("notes.md")).toBeUndefined();
  });
});
