// An attached session's file tools take absolute paths on the attached computer, `disk/<Computer>/…` in the tree: the path forms, and
// what the holder does with one: served to another computer's call only, judged as a command there is (its fence, its rules).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { personReadRules } from "../../src/fence/person-reads";
import { splitTreePath } from "../../src/contracts/tree";
import { diskReal, toDiskTreePath } from "../../src/tree/tree";
import { LocalHolder } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";

describe("the disk path forms", () => {
  test("a path on a POSIX environment's disk", () => {
    expect(toDiskTreePath("Beta", "macos", "/etc/hosts")).toBe("disk/Beta/etc/hosts");
    expect(toDiskTreePath("Beta", "linux", "/")).toBe("disk/Beta");
    expect(toDiskTreePath("Beta", "linux", "/var/log/")).toBe("disk/Beta/var/log");
    expect(diskReal("macos", "etc/hosts")).toBe("/etc/hosts");
    expect(diskReal("linux", "")).toBe("/");
    expect(toDiskTreePath("Beta", "macos", "relative/x")).toBeNull();
    expect(toDiskTreePath("Beta", "macos", "/a/../b")).toBeNull();
  });

  test("a path on a Windows environment's disk starts with its drive letter", () => {
    expect(toDiskTreePath("Beta", "windows", "C:\\Users\\x\\a.txt")).toBe("disk/Beta/C/Users/x/a.txt");
    expect(toDiskTreePath("Beta", "windows", "d:\\")).toBe("disk/Beta/D");
    expect(diskReal("windows", "C/Users/x/a.txt")).toBe("C:\\Users\\x\\a.txt");
    expect(diskReal("windows", "c")).toBe("C:\\");
    expect(diskReal("windows", "Users/x")).toBeUndefined();
    expect(toDiskTreePath("Beta", "windows", "\\\\host\\share\\a")).toBeNull();
    // A drive-relative path (`C:foo`, `C:`) is relative to a folder, not a place on the disk: refused, never turned into `C:\foo`.
    expect(toDiskTreePath("Beta", "windows", "C:foo")).toBeNull();
    expect(toDiskTreePath("Beta", "windows", "C:")).toBeNull();
  });

  test("the tree knows `disk` as an area", () => {
    expect(splitTreePath("disk/Beta/etc/hosts")).toEqual({ area: "disk", name: "Beta", rest: "etc/hosts" });
    expect(splitTreePath("disk/Beta/etc/../hosts")).toBeNull();
  });
});

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const refusal = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { code?: string; message?: string });

function setup(o: { rules?: string[]; /** Holds a session of another environment to its folders whatever the level (`ClusterOptions.held`). */ held?: boolean } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-disk-area-")));
  temps.push(base);
  const home = join(base, "u");
  const mossHome = join(home, ".moss");
  mkdirSync(join(home, ".ssh"), { recursive: true });
  mkdirSync(mossHome, { recursive: true });
  mkdirSync(join(base, "outside"), { recursive: true });
  writeFileSync(join(base, "outside", "a.txt"), "outside the home");
  writeFileSync(join(home, ".ssh", "id"), "secret");
  writeFileSync(join(home, "own.txt"), "in the home");
  mkdirSync(join(home, "proj", ".git", "hooks"), { recursive: true });
  mkdirSync(join(home, "work"), { recursive: true });
  writeFileSync(join(home, "work", "a.txt"), "ruled out");
  writeFileSync(join(mossHome, "settings.json"), "{}");
  const h = new LocalHolder({
    clock: { now: () => Date.now() }, name: () => "Studio", home, os: hostOs(), mossHome, fence: new MossFence({ home, mossHome }), level: () => "automatic", fileIdKey: new Uint8Array(32).fill(7),
    ...(o.held === true ? { opensOn: () => "windows" as const } : {}),
    ...(o.rules === undefined ? {} : { personReads: () => personReadRules({ user: o.rules!, userHome: home, sdkHome: join(mossHome, "sdk") }) }),
  });
  const disk = (real: string) => toDiskTreePath("Studio", hostOs(), real)!;
  const peer: Caller = { kind: "peer", device: "dev_a", sessionId: "s_a" };
  return { h, base, home, disk, peer };
}

describe("the holder serves a disk path to another environment's call, as it judges a command there", () => {
  test("a file outside the home folder is read, listed and stat'd", async () => {
    const { h, base, disk, peer } = setup();
    const file = disk(join(base, "outside", "a.txt"));
    expect(await h.read(file, { as: peer, encoding: "utf8" })).toEqual({ encoding: "utf8", text: "outside the home" });
    expect((await h.stat(file, { as: peer }))?.type).toBe("file");
    expect((await h.list(disk(join(base, "outside")), { as: peer })).map((e) => e.path.split("/").at(-1))).toEqual(["a.txt"]);
  });

  test("its own fence and read rules apply: a secret place under the home is refused with the reason, by the disk path as by the home one", async () => {
    const { h, home, disk, peer } = setup();
    const viaDisk = await refusal(h.read(disk(join(home, ".ssh", "id")), { as: peer, encoding: "utf8" }));
    expect(viaDisk?.code).toBe("fenced");
    expect(viaDisk?.message ?? "").not.toMatch(/outside .* home/);
    const viaHome = await refusal(h.read("home/Studio/.ssh/id", { as: peer, encoding: "utf8" }));
    expect(viaHome?.code).toBe("fenced");
  });

  test("a path in the home folder given as a disk path is the same file", async () => {
    const { h, home, disk, peer } = setup();
    expect(await h.read(disk(join(home, "own.txt")), { as: peer, encoding: "utf8" })).toEqual(await h.read("home/Studio/own.txt", { as: peer, encoding: "utf8" }));
  });

  test("nobody but another environment's call gets a disk path: the user, the core, a session and a plugin are told it isn't in the tree", async () => {
    const { h, base, disk } = setup();
    const file = disk(join(base, "outside", "a.txt"));
    for (const as of [{ kind: "user" }, { kind: "core" }, { kind: "session", sessionId: "s", sessionKind: "bot", bot: "b" }, { kind: "plugin", pluginId: "x/y" }] as Caller[]) {
      const e = await refusal(h.read(file, { as, encoding: "utf8" }));
      expect([as.kind, e?.code]).toEqual([as.kind, "invalid"]);
    }
  });

  test("the same for a move (a disk path as the source, and as the target), a glob and a grep with a disk folder: a user and a session are told it isn't in the tree, never `fenced`", async () => {
    const { h, base, disk } = setup();
    const outside = disk(join(base, "outside", "a.txt"));
    const folder = disk(join(base, "outside"));
    for (const as of [{ kind: "user" }, { kind: "session", sessionId: "s", sessionKind: "bot", bot: "b" }] as Caller[]) {
      const rows: [string, Promise<unknown>][] = [
        ["move from", h.move(outside, "home/Studio/moved.txt", { as })],
        ["move to", h.move("home/Studio/own.txt", disk(join(base, "outside", "to.txt")), { as })],
        ["glob", h.glob("*.txt", { as, cwd: folder })],
        ["grep", h.grep("x", { as, cwd: folder })],
      ];
      for (const [what, call] of rows) {
        const e = await refusal(call);
        expect([as.kind, what, e?.code]).toEqual([as.kind, what, "invalid"]);
        expect(e?.message ?? "").toContain("isn't in the folder tree");
      }
    }
  });

  test("another environment's name, a Windows path with no drive and a climb are refused", async () => {
    const { h, base, disk, peer } = setup();
    expect((await refusal(h.read(disk(join(base, "outside", "a.txt")).replace("disk/Studio", "disk/Elsewhere"), { as: peer, encoding: "utf8" })))?.code).toBe("not_found");
    expect((await refusal(h.read("disk/Studio/a/../b", { as: peer, encoding: "utf8" })))?.code).toBe("invalid");
  });

  test("a write outside the home at fully automatic goes through where the fence allows it, as a write inside the home does", async () => {
    // The level is fully automatic here and in the call, and the test holder has no `peerEditRoots`: the judge passes the write, so the
    // bytes land. (At accept edits a write outside the shell's roots always asks; the fence's own refusals below stay at every level.)
    const { h, base, disk, peer } = setup();
    const file = join(base, "outside", "b.txt");
    await h.write(disk(file), { encoding: "utf8", text: "x" }, { as: peer, level: "automatic" });
    expect(readFileSync(file, "utf8")).toBe("x");
  });

  test("a write to a run-later place is refused with the fence's reason, by the disk path as by the home one", async () => {
    const { h, home, disk, peer } = setup({ held: true });
    const viaDisk = await refusal(h.write(disk(join(home, "proj", ".git", "hooks", "pre-commit")), { encoding: "utf8", text: "#!/bin/sh\n" }, { as: peer, level: "automatic" }));
    const viaHome = await refusal(h.write("home/Studio/proj/.git/hooks/pre-commit", { encoding: "utf8", text: "#!/bin/sh\n" }, { as: peer, level: "automatic" }));
    expect(viaDisk?.code).toBe("fenced");
    expect(viaDisk?.code).toBe(viaHome?.code);
    expect(viaDisk?.message ?? "").not.toMatch(/outside .* home/);
  });

  test("a read of MOSS's own home is refused", async () => {
    const { h, home, disk, peer } = setup();
    const e = await refusal(h.read(disk(join(home, ".moss", "settings.json")), { as: peer, encoding: "utf8" }));
    const viaHome = await refusal(h.read("home/Studio/.moss/settings.json", { as: peer, encoding: "utf8" }));
    expect(e?.code).toBe("fenced");
    expect(e?.code).toBe(viaHome?.code);
  });

  test("a read the person's read-deny rule forbids is refused with the rule's reason, by the disk path too", async () => {
    const { h, home, disk, peer } = setup({ rules: ["Read(~/work/**)"] });
    const e = await refusal(h.read(disk(join(home, "work", "a.txt")), { as: peer, encoding: "utf8" }));
    expect(e?.code).toBe("fenced");
    expect(e?.message ?? "").toMatch(/read rule|rule/i);
  });
});

import { hereHintOf } from "../../src/agents/moss-code/routing";
import { shownLocallyAs } from "../../src/tree/tools";

describe("a picture or a PDF on the attached environment's disk is shown, as a Read shows one locally", () => {
  test("its disk path is a tree path whose extension says what it is", () => {
    expect(shownLocallyAs("disk/Beta/var/shots/a.png")).toBe("an image");
    expect(shownLocallyAs("disk/Beta/var/docs/a.pdf")).toBe("a PDF");
    expect(shownLocallyAs("disk/Beta/etc/hosts")).toBeUndefined();
  });
});

describe("a MOSS Code session's read miss on the attached environment is told where this environment holds the path", () => {
  test("a path this environment holds in its home is named by its tree path; a missing one, a secret place and a path outside the home are not", async () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-here-hint-")));
    temps.push(base);
    const home = join(base, "alpha");
    mkdirSync(join(home, ".ssh"), { recursive: true });
    writeFileSync(join(home, "x.txt"), "x");
    writeFileSync(join(home, ".ssh", "id"), "k");
    writeFileSync(join(base, "elsewhere.txt"), "y");
    const tree = {
      directory: { self: () => "Alpha", get: (n: string) => (n === "Alpha" ? { name: "Alpha", aliases: [], online: true, level: "automatic", home } : undefined) },
      toTreePath: (_c: string, real: string) => (real === home ? "home/Alpha" : real.startsWith(`${home}${hostOs() === "windows" ? "\\" : "/"}`) ? `home/Alpha/${real.slice(home.length + 1).replace(/\\/g, "/")}` : null),
    } as never;
    expect(await hereHintOf(join(home, "x.txt"), tree, hostOs())).toBe("home/Alpha/x.txt");
    expect(await hereHintOf(join(home, "nope.txt"), tree, hostOs())).toBeUndefined();
    expect(await hereHintOf(join(home, ".ssh", "id"), tree, hostOs())).toBeUndefined();
    expect(await hereHintOf(join(base, "elsewhere.txt"), tree, hostOs())).toBeUndefined();
    expect(await hereHintOf("relative.txt", tree, hostOs())).toBeUndefined();
  });
});

import { ContractError } from "../../src/contracts/common";
import { OLDER_HOLDER_DISK } from "../../src/tree/tools";
import { Cluster } from "./cluster-support";

describe("a current holder's own refusals for a disk path pass through unchanged", () => {
  test("an Edit that finds no old_string and a Read of a folder keep their own messages, never 'needs a newer MOSS'", async () => {
    const cluster = new Cluster();
    try {
      const studio = await cluster.add("Studio");
      const laptop = await cluster.add("Laptop1");
      for (const n of ["Studio", "Laptop1"]) await cluster.get(n).node.registry.setLevel(n, "automatic", { via: "terminal" });
      await cluster.join();
      const dir = join(dirname(laptop.home), "disk-pass");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "f.txt"), "abc");
      const disk = (real: string) => toDiskTreePath("Laptop1", hostOs(), real)!;
      const ctx = { session: "s_alpha", sessionKind: "bot" as const, callId: "c1", cwd: "home/Studio" };
      const edit = await studio.node.tools.run("Edit", { file_path: disk(join(dir, "f.txt")), old_string: "zzz", new_string: "y" }, ctx);
      expect(edit.isError).toBe(true);
      const editMessage = (edit.output as { message?: string }).message ?? String(edit.output);
      expect(editMessage).not.toContain("needs a newer MOSS");
      expect(editMessage.length).toBeGreaterThan(0);
      const folder = await studio.node.tools.run("Read", { file_path: disk(dir) }, { ...ctx, callId: "c2" });
      expect(folder.isError).toBe(true);
      const folderMessage = (folder.output as { message?: string }).message ?? String(folder.output);
      expect(folderMessage).toContain("is a folder");
      expect(folderMessage).not.toContain("needs a newer MOSS");
    } finally {
      cluster.close();
    }
  });
});

describe("a holder too old for disk paths", () => {
  test("it answers `invalid` as its link service did for a path shape it doesn't know: the caller names the environment and both ways out", async () => {
    const cluster = new Cluster();
    try {
      const studio = await cluster.add("Studio");
      const laptop = await cluster.add("Laptop1");
      for (const n of ["Studio", "Laptop1"]) await cluster.get(n).node.registry.setLevel(n, "automatic", { via: "terminal" });
      await cluster.join();
      // The older holder's own answer: its parameter check refused the path (code `invalid`, whatever the other words).
      for (const method of ["tree.read", "tree.stat", "tree.glob", "tree.grep", "tree.list"]) {
        cluster.net.endpoint(laptop.device).handle(method, () => { throw new ContractError("invalid", `${method}: Invalid string: must match pattern /^(home|bots)(\\/|$)/`); });
      }
      const ctx = { session: "s_alpha", sessionKind: "bot" as const, callId: "c1", cwd: "home/Studio" };
      // The path in the holder's own OS form (a Windows holder's disk path starts with its drive letter: the caller refuses another shape before it asks).
      const r = await studio.node.tools.run("Read", { file_path: hostOs() === "windows" ? "disk/Laptop1/C/etc/hosts" : "disk/Laptop1/etc/hosts" }, ctx);
      expect(r.isError).toBe(true);
      expect((r.output as { message: string }).message).toBe(OLDER_HOLDER_DISK("Laptop1"));
      expect(OLDER_HOLDER_DISK("Laptop1")).toBe("Laptop1 needs a newer MOSS to open files outside its home: update MOSS on Laptop1, or read it with a command in your shell, which runs on Laptop1.");
      // The same refusal for a path in the home folder is not that sentence: only a disk path says it.
      const home = await studio.node.tools.run("Read", { file_path: "home/Laptop1/x.txt" }, { ...ctx, callId: "c2" });
      expect((home.output as { message: string }).message).not.toContain("needs a newer MOSS");
    } finally {
      cluster.close();
    }
  });

  test("a command whose folder is a disk path, asked of an older holder: `tool.run` refused for the path's shape says the same, and a refusal that isn't about the path's shape keeps its own words", async () => {
    const cluster = new Cluster();
    try {
      const studio = await cluster.add("Studio");
      const laptop = await cluster.add("Laptop1");
      for (const n of ["Studio", "Laptop1"]) await cluster.get(n).node.registry.setLevel(n, "automatic", { via: "terminal" });
      await cluster.join();
      let answer = `tool.run: Invalid string: must match pattern /^(home|bots)(\\/|$)/`;
      cluster.net.endpoint(laptop.device).handle("tool.run", () => { throw new ContractError("invalid", answer); });
      const folder = hostOs() === "windows" ? "disk/Laptop1/C/srv" : "disk/Laptop1/srv";
      const r = await studio.node.tools.run("Bash", { command: "ls" }, { session: "s_alpha", sessionKind: "bot" as const, callId: "c1", cwd: folder });
      expect(r.isError).toBe(true);
      expect((r.output as { message: string }).message).toBe(OLDER_HOLDER_DISK("Laptop1"));
      // Any other `invalid` for the same command keeps its own message.
      answer = "tool.run: the command is empty";
      const other = await studio.node.tools.run("Bash", { command: "ls" }, { session: "s_alpha", sessionKind: "bot" as const, callId: "c2", cwd: folder });
      expect((other.output as { message: string }).message).toBe("tool.run: the command is empty");
    } finally {
      cluster.close();
    }
  });
});
