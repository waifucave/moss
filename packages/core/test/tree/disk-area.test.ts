// An attached session's file tools take absolute paths on the attached computer, `disk/<Computer>/…` in the tree: the path forms, and
// what the holder does with one: served to another computer's call only, judged as a command there is (its fence, its rules).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { splitTreePath } from "../../src/contracts/tree";
import { diskReal, toDiskTreePath } from "../../src/tree/tree";
import { LocalHolder } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";

describe("the disk path forms", () => {
  test("a path on a POSIX computer's disk", () => {
    expect(toDiskTreePath("Beta", "macos", "/etc/hosts")).toBe("disk/Beta/etc/hosts");
    expect(toDiskTreePath("Beta", "linux", "/")).toBe("disk/Beta");
    expect(toDiskTreePath("Beta", "linux", "/var/log/")).toBe("disk/Beta/var/log");
    expect(diskReal("macos", "etc/hosts")).toBe("/etc/hosts");
    expect(diskReal("linux", "")).toBe("/");
    expect(toDiskTreePath("Beta", "macos", "relative/x")).toBeNull();
    expect(toDiskTreePath("Beta", "macos", "/a/../b")).toBeNull();
  });

  test("a path on a Windows computer's disk starts with its drive letter", () => {
    expect(toDiskTreePath("Beta", "windows", "C:\\Users\\x\\a.txt")).toBe("disk/Beta/C/Users/x/a.txt");
    expect(toDiskTreePath("Beta", "windows", "d:\\")).toBe("disk/Beta/D");
    expect(diskReal("windows", "C/Users/x/a.txt")).toBe("C:\\Users\\x\\a.txt");
    expect(diskReal("windows", "c")).toBe("C:\\");
    expect(diskReal("windows", "Users/x")).toBeUndefined();
    expect(toDiskTreePath("Beta", "windows", "\\\\host\\share\\a")).toBeNull();
  });

  test("the tree knows `disk` as an area", () => {
    expect(splitTreePath("disk/Beta/etc/hosts")).toEqual({ area: "disk", name: "Beta", rest: "etc/hosts" });
    expect(splitTreePath("disk/Beta/etc/../hosts")).toBeNull();
  });
});

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const refusal = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { code?: string; message?: string });

function setup() {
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
  const h = new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Studio", home, os: hostOs(), mossHome, fence: new MossFence({ home, mossHome }), level: () => "automatic", fileIdKey: new Uint8Array(32).fill(7) });
  const disk = (real: string) => toDiskTreePath("Studio", hostOs(), real)!;
  const peer: Caller = { kind: "peer", device: "dev_a", sessionId: "s_a" };
  return { h, base, home, disk, peer };
}

describe("the holder serves a disk path to another computer's call, as it judges a command there", () => {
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

  test("nobody but another computer's call gets a disk path: the user, the core, a session and a plugin are told it isn't in the tree", async () => {
    const { h, base, disk } = setup();
    const file = disk(join(base, "outside", "a.txt"));
    for (const as of [{ kind: "user" }, { kind: "core" }, { kind: "session", sessionId: "s", sessionKind: "bot", bot: "b" }, { kind: "plugin", pluginId: "x/y" }] as Caller[]) {
      const e = await refusal(h.read(file, { as, encoding: "utf8" }));
      expect([as.kind, e?.code]).toEqual([as.kind, "invalid"]);
    }
  });

  test("another computer's name, a Windows path with no drive and a climb are refused", async () => {
    const { h, base, disk, peer } = setup();
    expect((await refusal(h.read(disk(join(base, "outside", "a.txt")).replace("disk/Studio", "disk/Elsewhere"), { as: peer, encoding: "utf8" })))?.code).toBe("not_found");
    expect((await refusal(h.read("disk/Studio/a/../b", { as: peer, encoding: "utf8" })))?.code).toBe("invalid");
  });

  test("a write to a place outside the home is judged by the holder's own rules: it works or is refused with a reason, never with the old 'outside the home' line", async () => {
    const { h, base, disk, peer } = setup();
    const file = join(base, "outside", "b.txt");
    const e = await refusal(h.write(disk(file), { encoding: "utf8", text: "x" }, { as: peer, level: "automatic" }));
    if (e === undefined) expect(readFileSync(file, "utf8")).toBe("x");
    else expect((e.message ?? "").length).toBeGreaterThan(0);
    expect(e?.message ?? "").not.toMatch(/outside .* home/);
  });
});

import { hereHintOf } from "../../src/agents/moss-code/routing";
import { shownLocallyAs } from "../../src/tree/tools";

describe("a picture or a PDF on the attached computer's disk is shown, as a Read shows one locally", () => {
  test("its disk path is a tree path whose extension says what it is", () => {
    expect(shownLocallyAs("disk/Beta/var/shots/a.png")).toBe("an image");
    expect(shownLocallyAs("disk/Beta/var/docs/a.pdf")).toBe("a PDF");
    expect(shownLocallyAs("disk/Beta/etc/hosts")).toBeUndefined();
  });
});

describe("a MOSS Code session's read miss on the attached computer is told where this computer holds the path", () => {
  test("a path this computer holds in its home is named by its tree path; a missing one, a secret place and a path outside the home are not", async () => {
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

describe("a holder too old for disk paths", () => {
  test("it answers `invalid` as its link service did for a path shape it doesn't know: the caller names the computer and both ways out", async () => {
    const cluster = new Cluster();
    try {
      const studio = await cluster.add("Studio");
      const laptop = await cluster.add("Laptop1");
      for (const n of ["Studio", "Laptop1"]) await cluster.get(n).node.registry.setLevel(n, "automatic", { via: "terminal" });
      await cluster.join();
      // The older holder's own answer: its parameter check refused the path (code `invalid`, whatever the other words).
      for (const method of ["tree.read", "tree.stat", "tree.glob", "tree.grep", "tree.list"]) {
        cluster.net.endpoint(laptop.device).handle(method, () => { throw new ContractError("invalid", `${method}: Invalid`); });
      }
      const ctx = { session: "s_alpha", sessionKind: "bot" as const, callId: "c1", cwd: "home/Studio" };
      const r = await studio.node.tools.run("Read", { file_path: "disk/Laptop1/etc/hosts" }, ctx);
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
});
