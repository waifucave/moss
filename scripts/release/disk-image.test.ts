import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachDmg, BUSY_WAITS, createDmg, detachDmg, diskImageState, diskutilAttachCommand, hdiutilAttachCommand, runWhileBusy, whileBusy, whileBusyCommand, type Runner } from "./disk-image";

/** A runner that answers by the command's tool, and keeps what it was asked. */
function runner(works: Record<string, boolean>, asked: string[][]): Runner {
  return (cmd) => {
    asked.push(cmd);
    const key = cmd[0] === "diskutil" ? `diskutil ${cmd[1]}` : `hdiutil ${cmd[1]}`;
    return works[key] === true ? { ok: true, why: "" } : { ok: false, why: `${cmd[0]} exit 1: ${key} refused` };
  };
}

describe("mounting a dmg (scripts/release/disk-image.ts)", () => {
  test("a new device at the mount point counts even when diskutil exits nonzero", () => {
    const asked: string[][] = [];
    expect(attachDmg("/d/a.dmg", "/m", runner({}, asked), () => asked.length ? 42 : 1)).toEqual({ ok: true, why: "", tool: "diskutil" });
    expect(asked).toEqual([diskutilAttachCommand("/d/a.dmg", "/m")]);
  });

  test("diskutil image attach, read-only, not browsable, at the mount point; hdiutil only as the fallback", () => {
    expect(diskutilAttachCommand("/d/a.dmg", "/m")).toEqual(["diskutil", "image", "attach", "--mountOptions", "nobrowse", "--readOnly", "--mountPoint", "/m", "/d/a.dmg"]);
    expect(hdiutilAttachCommand("/d/a.dmg", "/m")).toEqual(["hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", "/m", "/d/a.dmg"]);
  });

  test("where diskutil image mounts it, hdiutil is never asked", () => {
    const asked: string[][] = [];
    expect(attachDmg("/d/a.dmg", "/m", runner({ "diskutil image": true }, asked))).toEqual({ ok: true, why: "", tool: "diskutil" });
    expect(asked.map((c) => c[0])).toEqual(["diskutil"]);
  });

  test("where diskutil image is missing or refuses, hdiutil mounts it and says so", () => {
    const asked: string[][] = [];
    expect(attachDmg("/d/a.dmg", "/m", runner({ "hdiutil attach": true }, asked))).toEqual({ ok: true, why: "", tool: "hdiutil" });
    expect(asked.map((c) => c[0])).toEqual(["diskutil", "hdiutil"]);
  });

  test("an image neither opens answers with hdiutil's own words", () => {
    const asked: string[][] = [];
    expect(attachDmg("/d/a.dmg", "/m", runner({}, asked))).toEqual({ ok: false, why: "hdiutil exit 1: hdiutil attach refused", tool: "hdiutil" });
  });

  test("a detach is diskutil eject, then hdiutil detach, then hdiutil detach -force", () => {
    for (const [works, expected] of [
      [{ "diskutil eject": true }, ["diskutil eject /m"]],
      [{ "hdiutil detach": true }, ["diskutil eject /m", "hdiutil detach /m"]],
      [{}, ["diskutil eject /m", "hdiutil detach /m", "hdiutil detach /m -force"]],
    ] as const) {
      const asked: string[][] = [];
      detachDmg("/m", runner(works, asked));
      expect(asked.map((c) => c.join(" "))).toEqual([...expected]);
    }
  });

  test("a forced detach (the scan's) goes from the eject straight to hdiutil detach -force", () => {
    const asked: string[][] = [];
    expect(detachDmg("/m", runner({}, asked), { force: true }).ok).toBe(false);
    expect(asked.map((c) => c.join(" "))).toEqual(["diskutil eject /m", "hdiutil detach /m -force"]);
  });

  test("a refused detach whose volume is gone from the mount point did let go; one still there did not", () => {
    const at = (mounted: boolean) => (path: string) => (path === "/w/m" && mounted ? 42 : 1);
    expect(detachDmg("/w/m", runner({}, []), {}, at(false))).toEqual({ ok: true, why: "" });
    expect(detachDmg("/w/m", runner({}, []), {}, at(true)).ok).toBe(false);
  });

  test("the command line entry (for scripts/try/verify.sh) answers a usage line and exit 1 when it is asked nothing it knows", () => {
    const r = spawnSync(process.execPath, [`${import.meta.dir}/disk-image.ts`, "frobnicate"], { encoding: "utf8" });
    expect([r.status, r.stderr.trim()]).toEqual([1, "usage: disk-image.ts attach <dmg> <mountpoint> | detach <mountpoint> | ask <hdiutil arguments> | run <command>"]);
  });
});

describe("a busy disk image is asked again, and only that", () => {
  const busy = { ok: false, why: "hdiutil exit 1: hdiutil: create failed - Resource busy" }, done = { ok: true, why: "" };
  /** What the answers come to, the waits taken and what the log says. */
  const ask = (answers: { ok: boolean; why: string }[], o: { waits?: number[]; holds?: () => string } = {}) => {
    const waited: number[] = [], log: string[] = [];
    let n = 0;
    const r = whileBusy("making a.dmg", () => answers[Math.min(n++, answers.length - 1)]!, { waits: [1_000, 2_000, 4_000], ...o, wait: (ms) => waited.push(ms), log: (l) => log.push(l) });
    return { r, waited, log };
  };

  test("busy twice, then done: three tries, each said", () => {
    expect(ask([busy, busy, done], { holds: () => "who holds it" })).toEqual({
      r: { ...done, tries: 3 }, waited: [1_000, 2_000],
      log: [`disk image: making a.dmg: "${busy.why}" (try 1); asked again in 1 s; now:\nwho holds it`, `disk image: making a.dmg: "${busy.why}" (try 2); asked again in 2 s`, "disk image: making a.dmg: done on try 3"],
    });
  });

  test("busy to the end: every wait taken, and it fails with the last answer", () => {
    const { r, waited, log } = ask([busy]);
    expect([r, waited]).toEqual([{ ...busy, tries: 4 }, [1_000, 2_000, 4_000]]);
    expect(log.at(-1)).toBe(`disk image: making a.dmg: still "${busy.why}" on try 4`);
  });

  test("the service's other word for it counts too; any other answer ends it at once, with nothing said, after a busy one as well", () => {
    const other = { ok: false, why: "hdiutil exit 1: hdiutil: create failed - No space left on device" };
    expect(ask([{ ok: false, why: "hdiutil exit 1: hdiutil: attach failed - Resource temporarily unavailable" }, done]).r.tries).toBe(2);
    expect(ask([other])).toEqual({ r: { ...other, tries: 1 }, waited: [], log: [] });
    expect(ask([busy, other]).r).toEqual({ ...other, tries: 2 });
    expect(ask([done])).toEqual({ r: { ...done, tries: 1 }, waited: [], log: [] });
  });

  // Run 49056933650: eleven minutes into a fresh runner the service still attached the simulator runtimes' images, and 15 s of waits ran out.
  test("by default the waits outlast a minute, and stay bounded", () => {
    const total = BUSY_WAITS.reduce((a, b) => a + b, 0);
    expect([total >= 60_000, total <= 120_000]).toEqual([true, true]);
  });

  test("an image is made anew: what is left of a refused try goes first", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-disk-image-")), out = join(dir, "a.dmg");
    try {
      writeFileSync(out, "half");
      let there: boolean | undefined;
      const asked: string[][] = [];
      expect(createDmg("/s", out, "MOSS Code", (cmd) => { there = existsSync(out); asked.push(cmd); return done; })).toMatchObject({ ok: true });
      expect([there, asked]).toEqual([false, [["hdiutil", "create", "-srcfolder", "/s", "-format", "UDZO", "-volname", "MOSS Code", out]]]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // (electron-builder's own words, of the installer job of run 51828730111.)
  test.skipIf(process.platform === "win32")("a packaging step whose tool couldn't let go of its image is made again, at most twice; one that failed for anything else is not", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-disk-image-")), n = join(dir, "n");
    const step = (body: string) => ["/bin/sh", "-c", `echo x >> "${n}"; ${body}`];
    const tries = () => { const k = readFileSync(n, "utf8").length / 2; rmSync(n); return k; };
    const words = `echo 'dmgbuild.core.DMGError: Unable to detach device cleanly: hdiutil: couldn'"'"'t eject "disk33" - Resource busy' >&2`;
    const o = { wait: () => {}, log: () => {} };
    try {
      expect([runWhileBusy(step(`[ $(wc -l < "${n}") -ge 2 ] || { ${words}; exit 3; }`), o), tries()]).toEqual([0, 2]);
      expect([runWhileBusy(step(`${words}; exit 3`), o), tries()]).toEqual([3, 3]);
      expect([runWhileBusy(step("echo 'connect: Resource busy' >&2; exit 4"), o), tries()]).toEqual([4, 1]);
      const r = spawnSync(whileBusyCommand(["x"])[0]!, whileBusyCommand(step("echo out; exit 5")).slice(1), { encoding: "utf8" });
      expect([r.status, r.stdout.trim(), tries()]).toEqual([5, "out", 1]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  test("what holds it is said by name, age and number only", () => {
    const out = diskImageState("image-path      : /tmp/x/MOSS-Code-1.0.0.dmg\n/dev/disk4s1  Apple_HFS  /tmp/x/m\n", [
      " 321 05:12 /System/Library/PrivateFrameworks/DiskImages.framework/Resources/diskimages-helper", "  77 00:01 hdiutil", " 500 01:00 /bin/zsh secret"].join("\n"), "p10\ncditto\np11\ncditto\np12\ncnode\n");
    for (const said of ["image-path      : /tmp/x/MOSS-Code-1.0.0.dmg", "diskimages-helper (pid 321, running 05:12)", "hdiutil (pid 77, running 00:01)", "  ditto (2)", "  node"]) expect(out).toContain(said);
    expect(out).not.toContain("zsh");
    expect(diskImageState("", "")).toBe("hdiutil info:\n  (nothing)\ndisk-image processes:\n  (none)\nfiles open on their volumes:\n  (none seen)");
  });
});
